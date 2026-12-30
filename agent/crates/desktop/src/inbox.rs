//! What reaches a running desktop session from outside: the viewer's
//! messages ([`inbox`]) and the order to end ([`SessionEnd`]).
//!
//! They are apart on purpose. Disconnect at the machine, End now and a
//! closed socket must stop a viewer's input at once, however much of it is
//! waiting, so the order to end never queues behind it: whoever plays input
//! asks [`SessionEnd::reason`] before each message and between keystrokes.
//!
//! The queue is bounded. Moves of the pointer with nothing between them
//! become one, so a slow screen (a long text being typed) falls behind
//! without filling it; a viewer who fills it anyway ends their session.

use crate::control::{pointer_buttons, EndReason};
use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Messages that may wait for the session.
pub const MAX_QUEUED: usize = 1024;
/// Bytes that may wait: the largest clipboard (1 MiB) with every character
/// escaped in its JSON still fits.
pub const MAX_QUEUED_BYTES: usize = 8 * 1024 * 1024;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The order to end one session, shared by everyone who may give it. The
/// first reason stays.
#[derive(Debug, Clone, Default)]
pub struct SessionEnd(Arc<Mutex<Option<EndReason>>>);

impl SessionEnd {
    pub fn end(&self, reason: EndReason) {
        lock(&self.0).get_or_insert(reason);
    }

    /// Why the session must end, once it must.
    pub fn reason(&self) -> Option<EndReason> {
        *lock(&self.0)
    }

    pub fn is_set(&self) -> bool {
        self.reason().is_some()
    }
}

struct Queued {
    text: String,
    /// The buttons held, when this is a pointer message.
    pointer: Option<u8>,
}

#[derive(Default)]
struct State {
    queue: VecDeque<Queued>,
    bytes: usize,
    sender_gone: bool,
    receiver_gone: bool,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    arrived: Condvar,
}

/// The queue is full: the viewer sends faster than the screen can take.
#[derive(Debug, PartialEq, Eq)]
pub struct Full;

/// The socket's side of the queue.
pub struct InboxSender(Arc<Shared>);

/// The session's side.
pub struct Inbox(Arc<Shared>);

/// Why [`Inbox::receive`] has no message.
#[derive(Debug, PartialEq, Eq)]
pub enum Nothing {
    /// None came in time.
    Yet,
    /// The sender is gone and everything it sent was taken.
    Ever,
}

pub fn inbox() -> (InboxSender, Inbox) {
    let shared = Arc::new(Shared::default());
    (InboxSender(Arc::clone(&shared)), Inbox(shared))
}

impl InboxSender {
    /// Queues one text frame. A session that stopped listening takes it and
    /// keeps nothing.
    pub fn send(&self, text: String) -> Result<(), Full> {
        let pointer = pointer_buttons(&text);
        let mut state = lock(&self.0.state);
        if state.receiver_gone {
            return Ok(());
        }
        // Only the last of several moves matters, while the same buttons
        // are held: a press or release in between is a message of its own.
        if pointer.is_some()
            && state
                .queue
                .back()
                .is_some_and(|last| last.pointer == pointer)
        {
            if let Some(last) = state.queue.pop_back() {
                state.bytes -= last.text.len();
            }
        }
        if state.queue.len() >= MAX_QUEUED || text.len() > MAX_QUEUED_BYTES - state.bytes {
            return Err(Full);
        }
        state.bytes += text.len();
        state.queue.push_back(Queued { text, pointer });
        self.0.arrived.notify_one();
        Ok(())
    }
}

impl Drop for InboxSender {
    fn drop(&mut self) {
        lock(&self.0.state).sender_gone = true;
        self.0.arrived.notify_one();
    }
}

impl Inbox {
    /// The next text frame, waiting up to `wait` for it.
    pub fn receive(&self, wait: Duration) -> Result<String, Nothing> {
        let until = Instant::now() + wait;
        let mut state = lock(&self.0.state);
        loop {
            if let Some(next) = state.queue.pop_front() {
                state.bytes -= next.text.len();
                return Ok(next.text);
            }
            if state.sender_gone {
                return Err(Nothing::Ever);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(Nothing::Yet);
            }
            state = self
                .0
                .arrived
                .wait_timeout(state, left)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
    }
}

impl Drop for Inbox {
    fn drop(&mut self) {
        let mut state = lock(&self.0.state);
        state.receiver_gone = true;
        state.queue = VecDeque::new();
        state.bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOON: Duration = Duration::from_millis(5);

    fn pointer(x: u32, buttons: u8) -> String {
        format!(r#"{{"type":"pointer","x":{x},"y":1,"buttons":{buttons}}}"#)
    }

    #[test]
    fn as30_a_full_queue_refuses_by_count_and_by_bytes() {
        let (sender, inbox) = inbox();
        for _ in 0..MAX_QUEUED {
            sender.send("{}".into()).unwrap();
        }
        assert_eq!(sender.send("{}".into()), Err(Full));
        assert_eq!(inbox.receive(SOON).as_deref(), Ok("{}"));
        sender.send("{}".into()).unwrap();

        let (sender, inbox) = super::inbox();
        sender.send("x".repeat(MAX_QUEUED_BYTES)).unwrap();
        assert_eq!(sender.send("x".into()), Err(Full));
        inbox.receive(SOON).unwrap();
        sender.send("x".into()).unwrap();
        assert_eq!(sender.send("x".repeat(MAX_QUEUED_BYTES)), Err(Full));
    }

    #[test]
    fn as30_waiting_pointer_moves_become_one_but_presses_all_stay() {
        let (sender, inbox) = inbox();
        for x in 0..5000 {
            sender.send(pointer(x, 0)).unwrap();
        }
        sender.send(pointer(4999, 1)).unwrap();
        sender.send(pointer(6000, 1)).unwrap();
        sender.send(pointer(6000, 0)).unwrap();
        sender.send(r#"{"type":"release-all"}"#.into()).unwrap();
        sender.send(pointer(7000, 0)).unwrap();
        let got: Vec<String> = std::iter::from_fn(|| inbox.receive(SOON).ok()).collect();
        assert_eq!(
            got,
            [
                pointer(4999, 0),
                pointer(6000, 1),
                pointer(6000, 0),
                r#"{"type":"release-all"}"#.to_string(),
                pointer(7000, 0),
            ]
        );
    }

    #[test]
    fn as30_the_first_reason_to_end_stays_and_a_gone_side_is_noticed() {
        let end = SessionEnd::default();
        assert_eq!(end.reason(), None);
        end.clone().end(EndReason::DisconnectedAtMachine);
        end.end(EndReason::Closed);
        assert_eq!(end.reason(), Some(EndReason::DisconnectedAtMachine));

        let (sender, receiver) = inbox();
        assert_eq!(receiver.receive(SOON), Err(Nothing::Yet));
        sender.send("last".into()).unwrap();
        drop(sender);
        assert_eq!(receiver.receive(SOON).as_deref(), Ok("last"));
        assert_eq!(receiver.receive(SOON), Err(Nothing::Ever));

        let (sender, receiver) = inbox();
        drop(receiver);
        for _ in 0..=MAX_QUEUED {
            assert_eq!(sender.send("x".into()), Ok(()));
        }
    }
}
