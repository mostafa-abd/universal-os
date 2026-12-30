//! A pointer of our own, which other pointers cannot be told from. The number keys move it, and
//! it clicks by itself where the real pointer rests, for people who can move but not press.
//!
//! The compositor tells when nothing has happened for a while. That it was our own click which
//! happened last is known from the time.

use crate::run::Answer;
use crate::wayland::Arg::{New, Number};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use serde_json::Value;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The numbers of the buttons in Linux.
const LEFT: u32 = 0x110;
const RIGHT: u32 = 0x111;
const MIDDLE: u32 = 0x112;
const GONE: &str = "The pointer cannot be moved here";
/// Keys that repeat come at least so often.
const TOGETHER: Duration = Duration::from_millis(160);
/// A rest that ends so soon after our own click was made by it.
const ECHO: Duration = Duration::from_millis(120);

struct State {
    seat: u32,
    pointers: u32,
    notifier: u32,
    own: u32,
    button: u32,
    is_held: bool,
    last: Option<Instant>,
    speed: f64,
    /// What to do where the pointer rests, after how many milliseconds, and the timer for it.
    rest: Option<(u64, Rest)>,
    timer: u32,
    clicked: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Rest {
    Left,
    Right,
    Double,
    /// The first rest takes hold, the second one lets go.
    Drag,
}

struct Hand {
    wayland: Wayland,
    state: Mutex<State>,
    news: Condvar,
    start: Instant,
}

/// Connected when it is needed for the first time.
fn hand() -> Answer<&'static Arc<Hand>> {
    static HAND: OnceLock<Option<Arc<Hand>>> = OnceLock::new();
    let connect = || {
        let state = State {
            seat: 0, pointers: 0, notifier: 0, own: 0, button: LEFT, is_held: false, last: None, speed: 0.0, rest: None, timer: 0, clicked: None,
        };
        let wayland = Wayland::connect().ok()?;
        let hand = Arc::new(Hand { wayland, state: Mutex::new(state), news: Condvar::new(), start: Instant::now() });
        let listener = Arc::clone(&hand);
        std::thread::spawn(move || listener.wayland.listen(|object, opcode, args| listener.heard(object, opcode, args)));
        let is_waiting = |state: &mut State| state.seat == 0 || state.pointers == 0;
        let (mut state, _) = hand.news.wait_timeout_while(hand.state.lock().unwrap(), Duration::from_secs(2), is_waiting).unwrap();
        if is_waiting(&mut *state) {
            return None;
        }
        state.own = hand.wayland.send(state.pointers, 0, &[Number(state.seat), New]);
        drop(state);
        Some(hand)
    };
    HAND.get_or_init(connect).as_ref().ok_or_else(|| GONE.into())
}

/// How far a key moves the pointer: slowly at first, so that small things can be reached.
fn faster(speed: f64, is_repeated: bool) -> f64 {
    if is_repeated { (speed * 1.13).min(42.0) } else { 4.0 }
}

impl Hand {
    fn time(&self) -> u32 {
        self.start.elapsed().as_millis() as u32
    }

    fn move_by(&self, state: &State, across: f64, down: f64) {
        let fixed = |value: f64| Number((value * 256.0) as i32 as u32);
        self.wayland.send(state.own, 0, &[Number(self.time()), fixed(across), fixed(down)]);
        self.wayland.send(state.own, 4, &[]);
    }

    fn button(&self, state: &State, button: u32, down: bool) {
        self.wayland.send(state.own, 2, &[Number(self.time()), Number(button), Number(down.into())]);
        self.wayland.send(state.own, 4, &[]);
    }

    fn click(&self, state: &State, button: u32) {
        self.button(state, button, true);
        // Some apps miss a click that is over at once.
        std::thread::sleep(Duration::from_millis(12));
        self.button(state, button, false);
    }

    fn heard(&self, object: u32, opcode: u16, args: &[u8]) {
        let mut state = self.state.lock().unwrap();
        if (object, opcode) == (REGISTRY, 0) {
            let (name, interface) = (number(args, 0), read_text(args, 4));
            match interface.as_str() {
                "wl_seat" if state.seat == 0 => state.seat = self.wayland.bind(name, &interface, 1),
                "zwlr_virtual_pointer_manager_v1" => state.pointers = self.wayland.bind(name, &interface, 1),
                "ext_idle_notifier_v1" => state.notifier = self.wayland.bind(name, &interface, 1),
                _ => {}
            }
            self.news.notify_all();
        } else if object != 0 && object == state.timer && opcode == 0 {
            self.rested(&mut state);
        }
    }

    /// The pointer, and everything else, has been still for the chosen time.
    fn rested(&self, state: &mut State) {
        let Some((time, rest)) = state.rest else { return };
        let echo = Duration::from_millis(time) + ECHO;
        if state.clicked.is_some_and(|clicked| clicked.elapsed() < echo) {
            return;
        }
        match rest {
            Rest::Left => self.click(state, LEFT),
            Rest::Right => self.click(state, RIGHT),
            Rest::Double => {
                self.click(state, LEFT);
                std::thread::sleep(Duration::from_millis(60));
                self.click(state, LEFT);
            }
            Rest::Drag => {
                state.is_held = !state.is_held;
                self.button(state, LEFT, state.is_held);
            }
        }
        // As in other systems, only the next click is another one.
        if rest != Rest::Left && !state.is_held {
            state.rest = Some((time, Rest::Left));
        }
        state.clicked = Some(Instant::now());
    }
}

/// Lets go and takes hold again at the same place, while the user goes on holding the button. For
/// the page this is a new press, and so files that it holds can leave it (see drag.rs). The small
/// way there and back is what makes it a drag. `inward` says on which side there is room.
pub fn again(inward: f64) -> Answer<Value> {
    let hand = hand()?;
    let state = hand.state.lock().unwrap();
    hand.button(&state, LEFT, false);
    hand.button(&state, LEFT, true);
    for step in [4.0, 4.0, 4.0, 4.0, -8.0, -8.0] {
        std::thread::sleep(Duration::from_millis(10));
        hand.move_by(&state, step * inward.signum(), 0.0);
    }
    Ok(Value::Null)
}

/// Lets go, when the user did that before `again` took hold.
pub fn let_go() -> Answer<Value> {
    let hand = hand()?;
    let state = hand.state.lock().unwrap();
    hand.button(&state, LEFT, false);
    Ok(Value::Null)
}

/// The smallest way there and back. Only when the pointer moves does the compositor look what lies
/// under it now, and tell the page that it is not the page any more.
pub fn nudge() -> Answer<Value> {
    let hand = hand()?;
    let state = hand.state.lock().unwrap();
    for step in [1.0, -1.0] {
        hand.move_by(&state, step, 0.0);
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(Value::Null)
}

/// The work of a number key.
pub fn act(what: &str) -> Answer<()> {
    let hand = hand()?;
    let mut state = hand.state.lock().unwrap();
    let to = |part: &str| what.split('-').any(|word| word == part);
    match what {
        "click" => hand.click(&state, state.button),
        "menu" => hand.click(&state, RIGHT),
        "double" => {
            hand.click(&state, state.button);
            std::thread::sleep(Duration::from_millis(60));
            hand.click(&state, state.button);
        }
        "hold" | "drop" => {
            state.is_held = what == "hold";
            hand.button(&state, state.button, state.is_held);
        }
        "use-left" => state.button = LEFT,
        "use-middle" => state.button = MIDDLE,
        "use-right" => state.button = RIGHT,
        _ => {
            let is_repeated = state.last.is_some_and(|last| last.elapsed() < TOGETHER);
            state.last = Some(Instant::now());
            state.speed = faster(state.speed, is_repeated);
            let way = |less: &str, more: &str| f64::from(i8::from(to(more)) - i8::from(to(less))) * state.speed;
            hand.move_by(&state, way("left", "right"), way("up", "down"));
        }
    }
    Ok(())
}

/// Clicks where the pointer rests, after so many milliseconds. Without a time it stops.
pub fn wait(time: Option<u64>, what: &str) -> Answer<Value> {
    let rest = match what {
        "left" => Rest::Left,
        "right" => Rest::Right,
        "double" => Rest::Double,
        "drag" => Rest::Drag,
        _ => return Err("Unknown request".into()),
    };
    if time.is_some_and(|time| !(300..=5000).contains(&time)) {
        return Err("Unknown request".into());
    }
    let hand = hand()?;
    let mut state = hand.state.lock().unwrap();
    if state.notifier == 0 {
        return Err(GONE.into());
    }
    if state.is_held {
        state.is_held = false;
        hand.button(&state, LEFT, false);
    }
    if state.timer != 0 && state.rest.map(|(time, _)| time) != time {
        hand.wayland.send(state.timer, 0, &[]);
        state.timer = 0;
    }
    state.rest = time.map(|time| (time, rest));
    if let Some(time) = time.filter(|_| state.timer == 0) {
        state.timer = hand.wayland.send(state.notifier, 1, &[New, Number(time as u32), Number(state.seat)]);
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_key_gets_faster_and_a_new_one_begins_slowly() {
        let mut speed = faster(30.0, false);
        assert_eq!(speed, 4.0);
        for _ in 0..40 {
            speed = faster(speed, true);
        }
        assert_eq!(speed, 42.0);
    }

    #[test]
    fn only_known_times_and_clicks_are_taken() {
        assert!(wait(Some(1000), "left; rm").is_err() && wait(Some(20), "left").is_err());
    }
}
