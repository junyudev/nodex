//! Reads the words in the Library's pictures while nobody waits for them.
//!
//! The reading happens in a program of its own, one picture at a time. Core only keeps the
//! answers, each in its own short write, and the program ends when nothing is left to read, which
//! returns its memory.
use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use nodex_core::library::{PictureReading, TextLine};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use super::*;

pub(crate) const CONNECTION: &str = "picture-reading";
pub(crate) const REQUEST: &str = "read-pictures";

const READER_ENV: &str = "NODEX_PICTURE_READER_EXECUTABLE";
const READER_NAME: &str = "nodex-picture-reader";

/// The reader ends itself when it is stuck. This only guards against one that does not, and leaves
/// it the time macOS can take to prepare both models.
const PATIENCE: Duration = Duration::from_secs(2 * 60 * 60);
/// A dense page answers with about 100 KB.
const MAX_ANSWER_BYTES: u64 = 16 * 1024 * 1024;
/// A picture that ends the reader twice would do it again. The next Core tries it once more.
const TRIES: u32 = 2;
/// Three pictures in a row that failed on every try are the reader's fault and not the pictures'.
const FAILURES_IN_A_ROW: u32 = 3 * TRIES;
const PAUSE: Duration = Duration::from_secs(10 * 60);
/// A new picture comes with several commits.
const SETTLE: Duration = Duration::from_secs(1);
/// On battery, a backlog of older pictures waits for power.
const RECENT: chrono::TimeDelta = chrono::TimeDelta::hours(24);
const POWER_CHECK: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize)]
struct Request<'a> {
    path: &'a Path,
}

#[derive(Deserialize)]
struct Answer {
    lines: Option<Vec<Line>>,
    #[serde(default)]
    unreadable: bool,
}

#[derive(Deserialize)]
struct Line {
    text: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The program that reads for this Core. macOS is the only system with one so far.
fn reader_executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os(READER_ENV).filter(|path| !path.is_empty()) {
        return Some(PathBuf::from(path)).filter(|path| path.is_absolute() && path.is_file());
    }
    if !cfg!(target_os = "macos") {
        return None;
    }
    let core = std::env::current_exe().ok()?.canonicalize().ok()?;
    Some(core.with_file_name(READER_NAME)).filter(|path| path.is_file())
}

/// Dropping it ends the program.
struct Reader {
    _program: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Reader {
    fn start(executable: &Path) -> io::Result<Self> {
        let mut command = Command::new(executable);
        // Pictures are untrusted bytes, so the program that opens them gets none of Core's
        // environment beyond what the system frameworks look for.
        command
            .env_clear()
            .envs(["HOME", "TMPDIR"].into_iter().filter_map(|name| {
                std::env::var_os(name).map(|value| (OsStr::new(name).to_owned(), value))
            }))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut program = command.spawn()?;
        let missing = || io::Error::other("Picture reader has no standard streams");
        Ok(Self {
            input: program.stdin.take().ok_or_else(missing)?,
            output: BufReader::new(program.stdout.take().ok_or_else(missing)?),
            _program: program,
        })
    }

    async fn read(&mut self, path: &Path) -> io::Result<PictureReading> {
        let mut request = serde_json::to_vec(&Request { path })?;
        request.push(b'\n');
        let answer = tokio::time::timeout(PATIENCE, async {
            self.input.write_all(&request).await?;
            let mut answer = String::new();
            (&mut self.output)
                .take(MAX_ANSWER_BYTES)
                .read_line(&mut answer)
                .await?;
            io::Result::Ok(answer)
        })
        .await??;
        if answer.is_empty() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let answer: Answer = serde_json::from_str(&answer)?;
        match answer {
            Answer {
                unreadable: true, ..
            } => Ok(PictureReading::Unreadable),
            Answer {
                lines: Some(lines), ..
            } => Ok(PictureReading::Lines(
                lines
                    .into_iter()
                    .map(|line| TextLine {
                        text: line.text,
                        x: line.x,
                        y: line.y,
                        width: line.width,
                        height: line.height,
                    })
                    .collect(),
            )),
            _ => Err(io::Error::other("Picture reader answered without a result")),
        }
    }
}

/// What went wrong since this Core started. It is never stored as a picture without words: the
/// next Core tries again.
#[derive(Default)]
struct Failures {
    tries: HashMap<i64, u32>,
    in_a_row: u32,
}

impl Failures {
    fn given_up(&self) -> Vec<i64> {
        self.tries
            .iter()
            .filter_map(|(id, tries)| (*tries >= TRIES).then_some(*id))
            .collect()
    }
}

pub(crate) async fn run(state: Arc<ServerState>) {
    let Some(executable) = reader_executable() else {
        return;
    };
    let mut commits = state.event_sender.subscribe();
    let mut reader = None::<Reader>;
    let mut failures = Failures::default();
    state.library.set_picture_reader(true, 0);
    loop {
        let on_battery = nodex_platform::power::on_battery();
        let queued_since = on_battery.then(|| {
            (chrono::Utc::now() - RECENT).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        });
        let skipped = failures.given_up();
        let next = slice(&state, "library.next_waiting_picture", move |library| {
            library.next_waiting_picture(queued_since.as_deref(), &skipped)
        })
        .await;
        let picture = match next {
            Some(Some(picture)) => picture,
            Some(None) => {
                reader = None;
                let power = async {
                    if on_battery {
                        tokio::time::sleep(POWER_CHECK).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                };
                tokio::select! {
                    wake = commits.recv() => {
                        if matches!(wake, Err(broadcast::error::RecvError::Closed)) {
                            return;
                        }
                        tokio::time::sleep(SETTLE).await;
                        commits = commits.resubscribe();
                    }
                    () = power => {}
                }
                continue;
            }
            // The Store is busy.
            None => {
                tokio::time::sleep(SETTLE).await;
                continue;
            }
        };

        let started = std::time::Instant::now();
        let reading = async {
            let reader = match &mut reader {
                Some(reader) => reader,
                none => none.insert(Reader::start(&executable)?),
            };
            reader.read(&picture.path).await
        }
        .await;
        match reading {
            Ok(reading) => {
                failures.in_a_row = 0;
                failures.tries.remove(&picture.id);
                let id = picture.id;
                let read_ms = started.elapsed().as_millis() as u64;
                let kept = slice(&state, "library.publish_picture", move |library| {
                    library.publish_picture(id, reading)
                })
                .await;
                tracing::debug!(
                    subsystem = "picture_reading",
                    picture = picture.id,
                    read_ms,
                    total_ms = started.elapsed().as_millis() as u64,
                    kept = kept.is_some(),
                    "Picture was read"
                );
                if kept.is_none() {
                    // It still waits, so the next round reads it again.
                    tokio::time::sleep(SETTLE).await;
                }
            }
            Err(error) => {
                reader = None;
                failures.in_a_row += 1;
                *failures.tries.entry(picture.id).or_default() += 1;
                tracing::warn!(
                    subsystem = "picture_reading",
                    picture = picture.id,
                    elapsed_ms = started.elapsed().as_millis() as u64,
                    %error,
                    "Picture could not be read"
                );
            }
        }
        let working = failures.in_a_row < FAILURES_IN_A_ROW;
        state
            .library
            .set_picture_reader(working, failures.given_up().len());
        if !working {
            tokio::time::sleep(PAUSE).await;
        }
    }
}

async fn slice<T: Send + 'static>(
    state: &Arc<ServerState>,
    operation: &'static str,
    run: impl FnOnce(&LibraryModule) -> Result<T, CoreError> + Send + 'static,
) -> Option<T> {
    let mut headers = HeaderMap::new();
    headers.insert(
        request_execution::REQUEST_ID_HEADER,
        REQUEST.parse().expect("static request identity"),
    );
    let library = Arc::clone(state);
    completed_maintenance_slice(
        state
            .request_executor
            .execute(
                CONNECTION,
                &headers,
                RequestClass::Maintenance,
                operation,
                move || run(&library.library),
            )
            .await,
        "picture_reading",
        "Pictures will be read later",
    )
}
