//! One phone frontier on Core's pinned listener. Only Core-issued proofs cross to the local Host.
use super::*;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use nodex_core::workspace::HostChatAction;
use nodex_core_contracts::{RemotePrincipal, team::*, workspace::SessionExecutionRequestKind};
use std::collections::{HashMap, VecDeque};
use tokio::sync::{Notify, mpsc};

const FRAME_BYTES: usize = 1024 * 1024;
const CHANNELS: usize = 32;
const QUEUED_EVENTS: usize = 256;
const REQUESTS: usize = 8;
const DEADLINE: Duration = Duration::from_secs(25);
const CHECK_RETRY: Duration = Duration::from_millis(100);
const STORE_BUSY: &str = "The Space is busy right now";

struct Invocation {
    credential: String,
    id: i64,
    method: String,
    params: serde_json::Value,
    created: Instant,
    delivered: bool,
}
struct Channel {
    principal: RemotePrincipal,
    credential: String,
    delivered: bool,
    output: mpsc::Sender<serde_json::Value>,
    requests: HashMap<i64, Invocation>,
}
#[derive(Default)]
struct Inner {
    channels: HashMap<String, Channel>,
    queue: VecDeque<PhoneHostEvent>,
}
#[derive(Default)]
pub(crate) struct PhoneBridge {
    inner: Mutex<Inner>,
    wake: Notify,
}
fn unavailable() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "The Space phone Host is unavailable",
    )
}
fn channel_id(event: &PhoneHostEvent) -> &str {
    match event {
        PhoneHostEvent::Open { channel_id, .. }
        | PhoneHostEvent::Request { channel_id, .. }
        | PhoneHostEvent::Close { channel_id } => channel_id,
    }
}
fn event_key(event: &PhoneHostEvent) -> (&str, u8, i64) {
    match event {
        PhoneHostEvent::Open { channel_id, .. } => (channel_id, 0, 0),
        PhoneHostEvent::Request { channel_id, id, .. } => (channel_id, 1, *id),
        PhoneHostEvent::Close { channel_id } => (channel_id, 2, 0),
    }
}
/// Whether the phone behind a request still belongs to a Member.
enum Standing {
    Entitled,
    Withdrawn,
}
/// Checks a phone and, for a request, its right to make it, on a thread that may wait.
async fn check_event(
    state: &Arc<ServerState>,
    principal: RemotePrincipal,
    event: &PhoneHostEvent,
) -> Result<Standing, CoreError> {
    let state = state.clone();
    let request = match event {
        PhoneHostEvent::Request { method, params, .. } => Some((method.clone(), params.clone())),
        _ => None,
    };
    remote::blocking(move || {
        if !state
            .membership
            .active(&principal)
            .map_err(apply_response_store_error)?
        {
            return Ok(Standing::Withdrawn);
        }
        if let Some((method, params)) = request {
            authorize_response(&state.workspace, &principal, &method, &params)?;
        }
        Ok(Standing::Entitled)
    })
    .await
}
fn answers_question(params: &serde_json::Value) -> bool {
    params
        .pointer("/response/kind")
        .and_then(|value| value.as_str())
        == Some("answers")
}

fn authorize_response(
    workspace: &ProjectWorkspaceModule,
    principal: &RemotePrincipal,
    method: &str,
    params: &serde_json::Value,
) -> Result<(), CoreError> {
    // A phone stops a chat's Run as its desktop does, by Core's one chat stewardship rule.
    if method == "chat.stop" {
        let text = |key| params.get(key).and_then(|v| v.as_str());
        let (Some(session), Some(run)) = (text("sessionId"), text("runId")) else {
            return Err(unauthorized("Stopping work requires its Session and Run"));
        };
        return workspace.authorize_host_chat(
            principal,
            HostChatAction::Stop {
                session,
                run: Some(run),
            },
        );
    }
    // A phone starts a chat as its desktop does: a new one, or the unstarted one its Member opened.
    if method == "chats.start" {
        let text = |key| params.get(key).and_then(|v| v.as_str());
        let (Some(session), Some(launch)) = (text("sessionId"), text("launchId")) else {
            return Err(unauthorized(
                "Starting a chat requires its Session and launch",
            ));
        };
        return workspace.authorize_host_chat(principal, HostChatAction::Start { session, launch });
    }
    if method != "chat.respond" {
        return Ok(());
    }
    let id = |key| {
        params
            .get(key)
            .and_then(|v| v.as_str())
            .ok_or_else(|| unauthorized("A phone response requires its Session and request"))
    };
    let run = match params.get("runId") {
        Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(run)) => Some(run.as_str()),
        _ => return Err(unauthorized("A phone response requires its original Run")),
    };
    workspace.authorize_host_response(
        principal,
        id("sessionId")?,
        run,
        id("requestId")?,
        answers_question(params).then_some(SessionExecutionRequestKind::Question),
    )
}
impl PhoneBridge {
    pub(crate) fn observation(&self, token: &str) -> bool {
        self.inner.lock().is_ok_and(|inner| {
            inner
                .channels
                .values()
                .any(|channel| constant_time_equal(channel.credential.as_bytes(), token.as_bytes()))
        })
    }
    pub(crate) fn retire_all(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            *inner = Inner::default();
        }
        self.wake.notify_waiters();
    }
    fn remove(&self, id: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.channels.remove(id);
            inner.queue.retain(|event| channel_id(event) != id);
            inner.queue.push_back(PhoneHostEvent::Close {
                channel_id: id.into(),
            });
        }
        self.wake.notify_one();
    }
    /// Open proofs are observation-only. Mutation proofs expire with their exact in-flight request.
    pub(crate) fn principal(
        &self,
        token: &str,
        workspace: &ProjectWorkspaceModule,
        read_only: bool,
    ) -> Result<RemotePrincipal, CoreError> {
        // The Store answers without this lock, so a slow read never holds up the other phones.
        let (principal, method, params) = {
            let inner = self
                .inner
                .lock()
                .map_err(|_| unauthorized("Phone invocation unavailable"))?;
            if read_only
                && let Some(channel) = inner.channels.values().find(|channel| {
                    channel.delivered
                        && constant_time_equal(channel.credential.as_bytes(), token.as_bytes())
                })
            {
                return Ok(channel.principal.clone());
            }
            inner
                .channels
                .values()
                .flat_map(|channel| {
                    channel
                        .requests
                        .values()
                        .map(move |request| (&channel.principal, request))
                })
                .find(|(_, request)| {
                    request.delivered
                        && request.created.elapsed() < DEADLINE
                        && constant_time_equal(request.credential.as_bytes(), token.as_bytes())
                })
                .map(|(principal, request)| {
                    (
                        principal.clone(),
                        request.method.clone(),
                        request.params.clone(),
                    )
                })
                .ok_or_else(|| unauthorized("Phone invocation has expired"))?
        };
        authorize_response(workspace, &principal, &method, &params)?;
        Ok(principal)
    }
    /// The oldest event still worth delivering, and whose phone it is about. A close needs no
    /// check. The event stays in the queue until `settle_event`.
    fn next_event(&self) -> Result<Option<(PhoneHostEvent, Option<RemotePrincipal>)>, ApiError> {
        let mut inner = self.inner.lock().map_err(|_| unavailable())?;
        while let Some(event) = inner.queue.front() {
            if matches!(event, PhoneHostEvent::Close { .. }) {
                return Ok(Some((event.clone(), None)));
            }
            let live = inner.channels.get(channel_id(event)).filter(|channel| {
                let PhoneHostEvent::Request { id, .. } = event else {
                    return true;
                };
                channel
                    .requests
                    .get(id)
                    .is_some_and(|request| request.created.elapsed() < DEADLINE)
            });
            if let Some(channel) = live {
                return Ok(Some((event.clone(), Some(channel.principal.clone()))));
            }
            inner.queue.pop_front();
        }
        Ok(None)
    }
    /// Takes a checked event out of the queue and says whether the host receives it.
    fn settle_event(
        &self,
        event: &PhoneHostEvent,
        checked: Result<Standing, CoreError>,
    ) -> Result<bool, ApiError> {
        let mut inner = self.inner.lock().map_err(|_| unavailable())?;
        if inner
            .queue
            .front()
            .is_none_or(|front| event_key(front) != event_key(event))
        {
            return Ok(false);
        }
        inner.queue.pop_front();
        if matches!(event, PhoneHostEvent::Close { .. }) {
            return Ok(true);
        }
        let Some(channel) = inner.channels.get_mut(channel_id(event)) else {
            return Ok(false);
        };
        let PhoneHostEvent::Request { id, .. } = event else {
            channel.delivered = matches!(checked, Ok(Standing::Entitled));
            return Ok(channel.delivered);
        };
        match checked {
            Ok(Standing::Entitled) => {
                let Some(request) = channel.requests.get_mut(id) else {
                    return Ok(false);
                };
                request.delivered = true;
                Ok(true)
            }
            Ok(Standing::Withdrawn) => Ok(false),
            Err(_) => {
                let _ = channel.output.try_send(error(
                    *id,
                    "rejected",
                    "This request is no longer yours",
                    false,
                ));
                channel.requests.remove(id);
                Ok(false)
            }
        }
    }
    /// The phone's own live `push.register` or `push.unregister` request, with its Device.
    fn push_request(&self, token: &str) -> Option<(RemotePrincipal, Option<PushRegistration>)> {
        let inner = self.inner.lock().ok()?;
        inner.channels.values().find_map(|channel| {
            channel.requests.values().find_map(|request| {
                if !request.delivered
                    || request.created.elapsed() >= DEADLINE
                    || !constant_time_equal(request.credential.as_bytes(), token.as_bytes())
                {
                    return None;
                }
                let registration = match request.method.as_str() {
                    "push.register" => Some(
                        serde_json::from_value::<PushRegistration>(request.params.clone()).ok()?,
                    ),
                    "push.unregister" => None,
                    _ => return None,
                };
                Some((channel.principal.clone(), registration))
            })
        })
    }
    pub(crate) fn authorizes_launch(&self, token: &str, session: &str, launch: &str) -> bool {
        self.any_live_request(token, |request| {
            request.method == "chats.start"
                && request.params.get("sessionId").and_then(|v| v.as_str()) == Some(session)
                && request.params.get("launchId").and_then(|v| v.as_str()) == Some(launch)
        })
    }
    pub(crate) fn authorizes_question_answer(
        &self,
        token: &str,
        answer: &host_bridge::QuestionAnswerDelivery<'_>,
    ) -> bool {
        self.any_live_request(token, |request| {
            request.method == "chat.respond"
                && answers_question(&request.params)
                && answer.matches(&request.params)
        })
    }
    pub(crate) fn authorizes_message(
        &self,
        token: &str,
        session: &str,
        message: &str,
        runtime_admission: bool,
    ) -> bool {
        self.any_live_request(token, |request| {
            if runtime_admission && request.method == "chat.respond" {
                return answers_question(&request.params)
                    && request.params.get("sessionId").and_then(|v| v.as_str()) == Some(session)
                    && request.params.get("submissionId").and_then(|v| v.as_str())
                        == Some(message);
            }
            matches!(request.method.as_str(), "chat.send" | "chats.start")
                && request.params.get("sessionId").and_then(|v| v.as_str()) == Some(session)
                && request.params.get("messageId").and_then(|v| v.as_str()) == Some(message)
        })
    }
    fn any_live_request(&self, token: &str, matches: impl Fn(&Invocation) -> bool) -> bool {
        let Ok(inner) = self.inner.lock() else {
            return false;
        };
        inner.channels.values().any(|channel| {
            channel.requests.values().any(|request| {
                request.delivered
                    && request.created.elapsed() < DEADLINE
                    && constant_time_equal(request.credential.as_bytes(), token.as_bytes())
                    && matches(request)
            })
        })
    }
}
struct Retire {
    state: Arc<ServerState>,
    id: String,
}
impl Drop for Retire {
    fn drop(&mut self) {
        self.state.phone_bridge.remove(&self.id);
    }
}

pub(crate) async fn upgrade(
    State(state): State<Arc<ServerState>>,
    principal: Option<Extension<RemotePrincipal>>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let Some(Extension(principal)) = principal else {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "A verified Member Device is required",
        ));
    };
    if !state.host_bridge.available() {
        return Err(unavailable());
    }
    let permits = state.remote.stream(&principal)?;
    let id = host_bridge::credential()?;
    let proof = host_bridge::credential()?;
    let (output, input) = mpsc::channel(8);
    let routes = state
        .remote
        .info
        .lock()
        .map_err(|_| unavailable())?
        .as_ref()
        .ok_or_else(unavailable)?
        .routes
        .clone();
    let reader = state.clone();
    let (space_name, space_kind) = tokio::task::spawn_blocking(move || {
        Ok::<_, StoreError>((reader.membership.name()?, reader.membership.kind()?))
    })
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    {
        let mut inner = state.phone_bridge.inner.lock().map_err(|_| unavailable())?;
        if inner.channels.len() >= CHANNELS || inner.queue.len() >= QUEUED_EVENTS {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Phone channel capacity reached",
            ));
        }
        inner.channels.insert(
            id.clone(),
            Channel {
                principal: principal.clone(),
                credential: proof.clone(),
                delivered: false,
                output,
                requests: HashMap::new(),
            },
        );
        inner.queue.push_back(PhoneHostEvent::Open {
            channel_id: id.clone(),
            credential: proof,
            space_id: principal.space_id.clone(),
            member_id: principal.member_id.clone(),
            device_id: principal.device_id.clone(),
            routes,
            space_name,
            space_kind,
        });
    }
    let retire = Retire {
        state: state.clone(),
        id: id.clone(),
    };
    state.phone_bridge.wake.notify_one();
    Ok(upgrade
        .max_frame_size(FRAME_BYTES)
        .max_message_size(FRAME_BYTES)
        .max_write_buffer_size(2 * FRAME_BYTES)
        .on_upgrade(move |socket| async move {
            let _retire = retire;
            let _permits = permits;
            serve(state, principal, id, socket, input).await;
        }))
}
async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = tokio::time::timeout(
        Duration::from_secs(1),
        socket.send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        }))),
    )
    .await;
}
async fn send(socket: &mut WebSocket, envelope: &serde_json::Value) -> bool {
    let Ok(text) = serde_json::to_string(envelope) else {
        return false;
    };
    matches!(
        tokio::time::timeout(
            Duration::from_secs(1),
            socket.send(Message::Text(text.into()))
        )
        .await,
        Ok(Ok(()))
    )
}
async fn serve(
    state: Arc<ServerState>,
    principal: RemotePrincipal,
    id: String,
    mut socket: WebSocket,
    mut output: mpsc::Receiver<serde_json::Value>,
) {
    let mut checks = tokio::time::interval(Duration::from_secs(1));
    // The upgrade ended its TLS connection's monitor; the open channel keeps the phone seen.
    let mut seen = remote::DeviceSeen::default();
    loop {
        tokio::select! {
            _ = state.lifecycle.wait_for_drain() => { close(&mut socket,1012,"Space restarting").await; break; }
            _ = checks.tick() => {
                if !remote::still_active(&state, &principal).await {
                    close(&mut socket,4401,"Renew the Device session").await; break;
                }
                seen.refresh(&state, &principal);
                if !state.host_bridge.available() || state.remote.info.lock().is_ok_and(|info|info.is_none()) {
                    close(&mut socket,1013,"Space Host unavailable").await; break;
                }
                let expired = {
                    let Ok(mut inner) = state.phone_bridge.inner.lock() else { break; };
                    let Some(channel) = inner.channels.get_mut(&id) else { break; };
                    let ids: Vec<i64> = channel.requests.values().filter(|r| r.created.elapsed() >= DEADLINE).map(|r|r.id).collect();
                    for request in &ids { channel.requests.remove(request); }
                    ids
                };
                for request in expired {
                    let envelope = error(request,"unavailable","The Space Host did not answer in time",true);
                    if state.remote.charge(&principal,0,envelope.to_string().len() as u64).is_err() || !send(&mut socket,&envelope).await { return; }
                }
            }
            value = output.recv() => {
                let Some(value) = value else { break; };
                if !remote::still_active(&state, &principal).await { close(&mut socket,4401,"Renew the Device session").await; break; }
                if state.remote.charge(&principal,0,value.to_string().len() as u64).is_err() {
                    close(&mut socket,1013,"Device or Member byte budget reached").await; break;
                }
                if !send(&mut socket,&value).await { break; }
            }
            value = socket.recv() => {
                let Some(Ok(Message::Text(text))) = value else { break; };
                if !remote::still_active(&state, &principal).await { close(&mut socket,4401,"Renew the Device session").await; break; }
                if state.remote.charge(&principal,1,text.len() as u64).is_err() {
                    close(&mut socket,1013,"Device or Member budget reached").await; break;
                }
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { break; };
                if value.get("t").and_then(|v|v.as_str()) == Some("ping") {
                    let pong=serde_json::json!({"t":"pong"});
                    if state.remote.charge(&principal,0,pong.to_string().len() as u64).is_err() || !send(&mut socket,&pong).await {break;}
                    continue;
                }
                let result = enqueue(&state, &principal, &id, value).await;
                if let Err((request, message)) = result {
                    if let Some(request) = request {
                        let busy=message == STORE_BUSY || message.contains("capacity") || message.contains("queue full");
                        let envelope=error(request,if busy {"unavailable"} else {"rejected"},message,busy);
                        if state.remote.charge(&principal,0,envelope.to_string().len() as u64).is_err() || !send(&mut socket,&envelope).await {break;}
                    } else { break; }
                }
            }
        }
    }
}
fn error(id: i64, code: &str, message: &str, retryable: bool) -> serde_json::Value {
    serde_json::json!({"t":"res","id":id,"ok":false,"e":{"code":code,"message":message,"retryable":retryable}})
}
async fn enqueue(
    state: &Arc<ServerState>,
    principal: &RemotePrincipal,
    id: &str,
    value: serde_json::Value,
) -> Result<(), (Option<i64>, &'static str)> {
    let request = value.get("id").and_then(|v| v.as_i64());
    let Some(request) = request else {
        return Err((None, "Invalid phone request"));
    };
    let Some(method) = value
        .get("m")
        .and_then(|v| v.as_str())
        .filter(|v| v.len() <= 64)
    else {
        return Err((Some(request), "Invalid method"));
    };
    if value.get("t").and_then(|v| v.as_str()) != Some("req") {
        return Err((Some(request), "Invalid envelope"));
    }
    let params = value.get("p").cloned().unwrap_or(serde_json::Value::Null);
    {
        let (state, principal) = (state.clone(), principal.clone());
        let (method, params) = (method.to_owned(), params.clone());
        remote::blocking(move || {
            authorize_response(&state.workspace, &principal, &method, &params)
        })
        .await
        .map_err(|error| {
            let refusal = if error.retryable {
                STORE_BUSY
            } else {
                "This request belongs to another Member or episode"
            };
            (Some(request), refusal)
        })?;
    }
    let credential =
        host_bridge::credential().map_err(|_| (Some(request), "Phone invocation unavailable"))?;
    let mut inner = state
        .phone_bridge
        .inner
        .lock()
        .map_err(|_| (Some(request), "Phone invocation unavailable"))?;
    if inner.queue.len() >= QUEUED_EVENTS {
        return Err((Some(request), "Phone queue full"));
    }
    let member_requests: usize = inner
        .channels
        .values()
        .filter(|channel| channel.principal.member_id == principal.member_id)
        .map(|channel| channel.requests.len())
        .sum();
    let total_requests: usize = inner
        .channels
        .values()
        .map(|channel| channel.requests.len())
        .sum();
    if member_requests >= 8 || total_requests >= 32 {
        return Err((Some(request), "Phone request queue full"));
    }
    let Some(channel) = inner.channels.get_mut(id) else {
        return Err((None, "Phone disconnected"));
    };
    if !channel.delivered
        || channel.requests.len() >= REQUESTS
        || channel.requests.contains_key(&request)
    {
        return Err((Some(request), "Phone request capacity or identity conflict"));
    }
    channel.requests.insert(
        request,
        Invocation {
            credential: credential.clone(),
            id: request,
            method: method.into(),
            params: params.clone(),
            created: Instant::now(),
            delivered: false,
        },
    );
    inner.queue.push_back(PhoneHostEvent::Request {
        channel_id: id.into(),
        credential,
        id: request,
        method: method.into(),
        params,
    });
    drop(inner);
    state.phone_bridge.wake.notify_one();
    Ok(())
}
pub(crate) async fn poll(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(lease): Json<HostLease>,
) -> Result<Json<Option<PhoneHostEvent>>, ApiError> {
    if remote.is_some() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "The local Host is required",
        ));
    }
    let until = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let notified = state.phone_bridge.wake.notified();
        state.host_bridge.check_lease(&lease.token)?;
        while let Some((event, principal)) = state.phone_bridge.next_event()? {
            let checked = match principal {
                Some(principal) => check_event(&state, principal, &event).await,
                None => Ok(Standing::Entitled),
            };
            if checked.as_ref().is_err_and(|error| error.retryable) {
                // The Store could not answer yet, so the event keeps its place until it expires.
                if tokio::time::Instant::now() >= until {
                    return Ok(Json(None));
                }
                tokio::time::sleep(CHECK_RETRY).await;
                continue;
            }
            if state.phone_bridge.settle_event(&event, checked)? {
                return Ok(Json(Some(event)));
            }
        }
        let idle = tokio::select! {
            woken = tokio::time::timeout_at(until, notified) => woken.is_err(),
            () = state.lifecycle.wait_for_drain() => true,
        };
        if idle {
            return Ok(Json(None));
        }
    }
}
pub(crate) async fn publish(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(input): Json<PhoneHostPublish>,
) -> Result<Json<bool>, ApiError> {
    if remote.is_some() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "The local Host is required",
        ));
    }
    state.host_bridge.check_lease(&input.token)?;
    if input.envelope.to_string().len() > FRAME_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Phone envelope exceeds its bound",
        ));
    }
    let principal = {
        let inner = state.phone_bridge.inner.lock().map_err(|_| unavailable())?;
        inner
            .channels
            .get(&input.channel_id)
            .filter(|channel| channel.delivered)
            .map(|channel| channel.principal.clone())
    };
    let Some(principal) = principal else {
        return Ok(Json(false));
    };
    if !remote::still_active(&state, &principal).await {
        return Ok(Json(false));
    }
    let mut inner = state.phone_bridge.inner.lock().map_err(|_| unavailable())?;
    let Some(channel) = inner.channels.get_mut(&input.channel_id) else {
        return Ok(Json(false));
    };
    if input.envelope.get("t").and_then(|v| v.as_str()) == Some("res") {
        let Some(id) = input.envelope.get("id").and_then(|v| v.as_i64()) else {
            return Ok(Json(false));
        };
        let Some(request) = channel.requests.remove(&id) else {
            return Ok(Json(false));
        };
        if !request.delivered || request.created.elapsed() >= DEADLINE {
            return Ok(Json(false));
        }
    }
    if channel.output.try_send(input.envelope).is_err() {
        // Overflow retires proofs and closes the socket; a partial stream cannot be resumed.
        inner.channels.remove(&input.channel_id);
        inner
            .queue
            .retain(|event| channel_id(event) != input.channel_id);
        inner.queue.push_back(PhoneHostEvent::Close {
            channel_id: input.channel_id,
        });
        state.phone_bridge.wake.notify_one();
        return Ok(Json(false));
    }
    Ok(Json(true))
}

/// Presentation can expose shared history without offering another Member's pending answer.
pub(crate) async fn response_entitlements(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(input): Json<PhoneResponseEntitlementRequest>,
) -> Result<Json<Vec<String>>, ApiError> {
    if remote.is_some() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "The local Host is required",
        ));
    }
    if input.credential.len() != 64
        || input.session_id.len() > 512
        || input.requests.len() > 32
        || input
            .requests
            .iter()
            .any(|r| r.request_id.len() > 512 || r.run_id.as_ref().is_some_and(|v| v.len() > 512))
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Phone entitlement query exceeds its bound",
        ));
    }
    if !state.host_bridge.available() {
        return Err(unavailable());
    }
    let entitled = remote::blocking(move || {
        let principal = state
            .phone_bridge
            .principal(&input.credential, &state.workspace, true)?;
        if !state
            .membership
            .active(&principal)
            .map_err(apply_response_store_error)?
        {
            return Ok(None);
        }
        let mut entitled = Vec::with_capacity(input.requests.len());
        for request in input.requests {
            match state.workspace.authorize_host_response(
                &principal,
                &input.session_id,
                request.run_id.as_deref(),
                &request.request_id,
                None,
            ) {
                Ok(()) => entitled.push(request.request_id),
                // Not knowing is no refusal: the phone would hide a question its Member can answer.
                Err(error) if error.retryable => return Err(error),
                Err(_) => {}
            }
        }
        Ok(Some(entitled))
    })
    .await
    .map_err(api_core_error)?;
    entitled.map(Json).ok_or_else(unavailable)
}

fn local_host(remote: &Option<Extension<remote::RemotePeer>>) -> Result<(), ApiError> {
    if remote.is_some() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "The local Host is required",
        ));
    }
    Ok(())
}

async fn blocking<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, StoreError> + Send + 'static,
) -> Result<Json<T>, ApiError> {
    tokio::task::spawn_blocking(run)
        .await
        .map_err(|_| unavailable())?
        .map(Json)
        .map_err(remote::store_api)
}

/// A phone's registration is its own request, committed to its own Device; the Host relays it
/// but cannot choose the Device, handle or key.
pub(crate) async fn commit_push(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(input): Json<PhonePushCommit>,
) -> Result<Json<bool>, ApiError> {
    local_host(&remote)?;
    let (principal, registration) = state
        .phone_bridge
        .push_request(&input.credential)
        .ok_or_else(|| api_core_error(unauthorized("Phone invocation has expired")))?;
    if !remote::still_active(&state, &principal).await {
        return Err(api_core_error(unauthorized(
            "Remote membership has been revoked",
        )));
    }
    let membership = state.membership.for_principal(Some(principal));
    blocking(move || {
        membership.set_push_registration(registration)?;
        Ok(true)
    })
    .await
}

/// Recipients follow Core's entitlement: a request's answerer or a Run's requester, never a guess.
pub(crate) async fn push_recipients(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(input): Json<PhonePushRecipientsRequest>,
) -> Result<Json<Vec<PhonePushRecipient>>, ApiError> {
    local_host(&remote)?;
    state.host_bridge.check_lease(&input.token)?;
    let member = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            state
                .workspace
                .push_audience(input.session_id.as_deref(), &input.audience)
        })
        .await
        .map_err(|_| unavailable())?
        .map_err(api_core_error)?
    };
    let Some(member) = member else {
        return Ok(Json(vec![]));
    };
    let membership = state.membership.for_principal(None);
    blocking(move || membership.push_recipients(&member)).await
}

pub(crate) async fn forget_push(
    State(state): State<Arc<ServerState>>,
    remote: Option<Extension<remote::RemotePeer>>,
    Json(input): Json<PhonePushForget>,
) -> Result<Json<bool>, ApiError> {
    local_host(&remote)?;
    state.host_bridge.check_lease(&input.token)?;
    let membership = state.membership.for_principal(None);
    blocking(move || membership.forget_push_registration(input.device_id, input.handle)).await
}
