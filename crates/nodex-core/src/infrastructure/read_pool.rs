//! Read connections and who may use them.
//!
//! A read waits only for its own deadline or cancellation. Nothing here has a shorter limit of its
//! own: on a stalled computer such a limit fails requests that would have finished.

use std::collections::{HashMap, VecDeque};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::ThreadId;
use std::time::{Duration, Instant};

use rusqlite::Connection;

use super::metrics::{DurationMetric, DurationMetricSnapshot};
use super::request_execution::{RequestOperation, current_request_operation};
use super::sqlite::{
    QueryCancellation, StoreError, StoreErrorCode, open_reader, query_interrupted,
};

/// The transport runs this many requests at once, and each of them reads through at most one
/// connection. An admitted request therefore always finds a connection free: requests queue for
/// admission, where their class and deadline decide, and never a second time in front of SQLite.
pub const REQUEST_READ_CONNECTIONS: usize = 4;
/// Live delivery, sign-in checks and everything else outside an admitted request shares these.
/// However many streams are open, they cannot take a connection an admitted request needs.
pub const SERVICE_READ_CONNECTIONS: usize = 2;

const CANCELLATION_POLL_INTERVAL: Duration = Duration::from_millis(50);
const SLOW_READ: Duration = Duration::from_secs(1);
const SLOW_READ_LOG_INTERVAL: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ReadCapacity {
    pub requests: usize,
    pub service: usize,
}

impl Default for ReadCapacity {
    fn default() -> Self {
        Self {
            requests: REQUEST_READ_CONNECTIONS,
            service: SERVICE_READ_CONNECTIONS,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ReadPoolMetrics {
    /// Time reads waited for a connection.
    pub wait: DurationMetricSnapshot,
    /// Time reads kept one.
    pub hold: DurationMetricSnapshot,
}

#[derive(Default)]
pub(super) struct ReadPoolObserver {
    wait: DurationMetric,
    hold: DurationMetric,
    slow_waits: Mutex<LogPace>,
    slow_holds: Mutex<LogPace>,
}

impl ReadPoolObserver {
    pub(super) fn snapshot(&self) -> ReadPoolMetrics {
        ReadPoolMetrics {
            wait: self.wait.snapshot(),
            hold: self.hold.snapshot(),
        }
    }

    fn waited(&self, operation: Option<&RequestOperation>, waited: Duration, holders: &[String]) {
        self.wait.record(waited);
        if waited >= SLOW_READ
            && let Some(unreported) = LogPace::due(&self.slow_waits)
        {
            tracing::warn!(
                reader = %reader_name(operation),
                waitMs = millis(waited),
                holders = ?holders,
                unreported,
                "A read waited for a SQLite connection"
            );
        }
    }

    fn held(&self, holder: &Holder) {
        let held = holder.since.elapsed();
        self.hold.record(held);
        if held >= SLOW_READ
            && let Some(unreported) = LogPace::due(&self.slow_holds)
        {
            tracing::warn!(
                reader = %reader_name(holder.operation.as_ref()),
                heldMs = millis(held),
                unreported,
                "A read held its SQLite connection for a long time"
            );
        }
    }
}

/// A slow computer slows every read at once. One line per interval says so; the metrics count all.
#[derive(Default)]
struct LogPace {
    last: Option<Instant>,
    unreported: u64,
}

impl LogPace {
    fn due(pace: &Mutex<Self>) -> Option<u64> {
        let mut pace = pace.lock().ok()?;
        let now = Instant::now();
        if pace
            .last
            .is_some_and(|last| now.duration_since(last) < SLOW_READ_LOG_INTERVAL)
        {
            pace.unreported += 1;
            return None;
        }
        pace.last = Some(now);
        Some(std::mem::take(&mut pace.unreported))
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// The connections of one Store generation.
#[derive(Clone)]
pub(super) struct ReadPools {
    requests: Arc<ReadPool>,
    service: Arc<ReadPool>,
}

impl ReadPools {
    pub(super) fn new(
        path: &Path,
        capacity: ReadCapacity,
        observer: &Arc<ReadPoolObserver>,
    ) -> Self {
        let pool = |connections| Arc::new(ReadPool::new(path, connections, Arc::clone(observer)));
        Self {
            requests: pool(capacity.requests),
            service: pool(capacity.service),
        }
    }

    pub(super) fn checkout(
        &self,
        deadline: Instant,
        cancellation: &QueryCancellation,
    ) -> Result<ReadConnection, StoreError> {
        match current_request_operation() {
            Some(operation) => self
                .requests
                .checkout(Some(operation), deadline, cancellation),
            None => self.service.checkout(None, deadline, cancellation),
        }
    }
}

struct Holder {
    operation: Option<RequestOperation>,
    thread: ThreadId,
    since: Instant,
}

fn reader_name(operation: Option<&RequestOperation>) -> String {
    operation.map_or_else(|| "service".to_owned(), ToString::to_string)
}

#[derive(Default)]
struct ReadPoolState {
    idle: Vec<Connection>,
    total: usize,
    next_ticket: u64,
    /// Tickets in arrival order: a connection goes to whoever has waited longest.
    waiting: VecDeque<u64>,
    holders: HashMap<u64, Holder>,
}

struct ReadPool {
    path: PathBuf,
    max_connections: usize,
    state: Mutex<ReadPoolState>,
    changed: Condvar,
    observer: Arc<ReadPoolObserver>,
}

impl ReadPool {
    fn new(path: &Path, max_connections: usize, observer: Arc<ReadPoolObserver>) -> Self {
        Self {
            path: path.to_owned(),
            max_connections,
            state: Mutex::default(),
            changed: Condvar::new(),
            observer,
        }
    }

    fn checkout(
        self: &Arc<Self>,
        operation: Option<RequestOperation>,
        deadline: Instant,
        cancellation: &QueryCancellation,
    ) -> Result<ReadConnection, StoreError> {
        let started_at = Instant::now();
        let thread = std::thread::current().id();
        let mut state = self.state.lock().map_err(|_| poisoned())?;
        debug_assert!(
            state.holders.values().all(|holder| holder.thread != thread),
            "{} asked for a second read connection while holding one, which can deadlock the pool",
            reader_name(operation.as_ref())
        );
        let ticket = state.next_ticket;
        state.next_ticket += 1;
        state.waiting.push_back(ticket);
        let mut holders = Vec::new();
        let claimed = loop {
            if cancellation.is_cancelled() || Instant::now() >= deadline {
                break Err(query_interrupted(cancellation.is_cancelled()));
            }
            if state.waiting.front() == Some(&ticket) {
                if let Some(connection) = state.idle.pop() {
                    break Ok(Some(connection));
                }
                if state.total < self.max_connections {
                    state.total += 1;
                    break Ok(None);
                }
            }
            if holders.is_empty() && started_at.elapsed() >= SLOW_READ {
                holders = state
                    .holders
                    .values()
                    .map(|holder| {
                        format!(
                            "{} {}ms",
                            reader_name(holder.operation.as_ref()),
                            millis(holder.since.elapsed())
                        )
                    })
                    .collect();
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            state = self
                .changed
                .wait_timeout(state, remaining.min(CANCELLATION_POLL_INTERVAL))
                .map_err(|_| poisoned())?
                .0;
        };
        state.waiting.retain(|waiting| *waiting != ticket);
        if claimed.is_ok() {
            state.holders.insert(
                ticket,
                Holder {
                    operation: operation.clone(),
                    thread,
                    since: Instant::now(),
                },
            );
        }
        drop(state);
        // The next in line may be able to proceed now that this ticket has left it.
        self.changed.notify_all();
        self.observer
            .waited(operation.as_ref(), started_at.elapsed(), &holders);
        // The guard owns the place from here, so a failure to open gives it back.
        let mut checkout = ReadConnection {
            connection: claimed?,
            pool: Arc::clone(self),
            ticket,
        };
        if checkout.connection.is_none() {
            checkout.connection = Some(open_reader(&self.path)?);
        }
        Ok(checkout)
    }

    fn checkin(&self, ticket: u64, connection: Option<Connection>) {
        let holder = {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            match connection {
                Some(connection) => state.idle.push(connection),
                None => state.total = state.total.saturating_sub(1),
            }
            state.holders.remove(&ticket)
        };
        self.changed.notify_all();
        if let Some(holder) = holder {
            self.observer.held(&holder);
        }
    }
}

/// One borrowed connection. Every way of letting go of it, a panic included, gives its place back.
pub(super) struct ReadConnection {
    connection: Option<Connection>,
    pool: Arc<ReadPool>,
    ticket: u64,
}

impl Deref for ReadConnection {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.connection.as_ref().expect("borrowed read connection")
    }
}

impl DerefMut for ReadConnection {
    fn deref_mut(&mut self) -> &mut Connection {
        self.connection.as_mut().expect("borrowed read connection")
    }
}

impl Drop for ReadConnection {
    fn drop(&mut self) {
        // A connection with an open transaction or unknown hooks must never reach the next read.
        let reusable = self
            .connection
            .take()
            .filter(|_| !std::thread::panicking())
            .filter(|connection| {
                connection.is_autocommit()
                    || (connection.execute_batch("ROLLBACK").is_ok() && connection.is_autocommit())
            });
        self.pool.checkin(self.ticket, reusable);
    }
}

fn poisoned() -> StoreError {
    StoreError::new(
        StoreErrorCode::Internal,
        "SQLite read pool synchronization failed",
        false,
    )
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::thread;

    use nodex_platform::test_support::{TempDir, tempdir};

    use crate::infrastructure::request_execution::{
        RequestExecutionClass, RequestExecutionContext, within_request_execution,
    };

    use super::*;

    fn pools(capacity: ReadCapacity) -> (TempDir, ReadPools) {
        let directory = tempdir().expect("store");
        let path = directory.path().join("nodex.db");
        Connection::open(&path)
            .and_then(|connection| connection.execute_batch("CREATE TABLE probe(value INTEGER)"))
            .expect("database");
        let pools = ReadPools::new(&path, capacity, &Arc::default());
        (directory, pools)
    }

    fn checkout(pools: &ReadPools, budget: Duration) -> Result<ReadConnection, StoreError> {
        pools.checkout(Instant::now() + budget, &QueryCancellation::new())
    }

    fn as_request<T>(run: impl FnOnce() -> T) -> T {
        within_request_execution(
            RequestExecutionContext::new(
                "workspace.read",
                RequestExecutionClass::Interactive,
                QueryCancellation::new(),
                Instant::now() + Duration::from_secs(30),
            ),
            run,
        )
    }

    const LONG: Duration = Duration::from_secs(30);

    #[test]
    fn work_outside_requests_never_takes_their_connections() {
        let (_directory, pools) = pools(ReadCapacity {
            requests: 1,
            service: 1,
        });
        let service = checkout(&pools, LONG).expect("service connection");
        thread::scope(|scope| {
            scope
                .spawn(|| as_request(|| drop(checkout(&pools, LONG).expect("request connection"))))
                .join()
                .expect("request thread");
            let refused = scope
                .spawn(|| checkout(&pools, Duration::from_millis(20)).map(drop))
                .join()
                .expect("service thread");
            assert_eq!(
                refused.expect_err("service connections are taken").code,
                StoreErrorCode::DeadlineExceeded
            );
        });
        drop(service);
        assert!(checkout(&pools, LONG).is_ok());
    }

    #[test]
    fn a_connection_goes_to_whoever_waited_longest() {
        let (_directory, pools) = pools(ReadCapacity {
            requests: 1,
            service: 1,
        });
        let held = checkout(&pools, LONG).expect("first connection");
        let (order, served) = mpsc::channel();
        thread::scope(|scope| {
            for reader in 0..4 {
                let (order, pools) = (order.clone(), &pools);
                scope.spawn(move || {
                    let connection = checkout(pools, LONG).expect("queued connection");
                    order.send(reader).expect("order");
                    drop(connection);
                });
                while pools.service.state.lock().expect("pool").waiting.len() != reader + 1 {
                    thread::yield_now();
                }
            }
            drop(held);
        });
        drop(order);
        assert_eq!(served.iter().collect::<Vec<_>>(), [0, 1, 2, 3]);
    }

    #[test]
    fn a_panicking_read_gives_its_place_back() {
        let (_directory, pools) = pools(ReadCapacity {
            requests: 1,
            service: 1,
        });
        let panicked = thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _connection = checkout(&pools, LONG).expect("connection");
                    panic!("read failed");
                })
                .join()
        });
        assert!(panicked.is_err());
        let connection = checkout(&pools, Duration::from_secs(5)).expect("a free place");
        connection.execute_batch("BEGIN").expect("transaction");
        drop(connection);
        assert!(
            checkout(&pools, LONG)
                .expect("the same connection")
                .is_autocommit(),
            "an open transaction never reaches the next read"
        );
    }
}
