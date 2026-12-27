//! The resource saver. The app in front gets more of the processor and the disk than the others.
//! One that nobody can see gets less, and after a while it is stopped where it is ("frozen") and
//! gives back a part of its memory. It is awake again before anybody notices.
//!
//! The page tells which windows can be seen, because the desktops are its work. Everything else is
//! decided here, and each doubt keeps an app awake: see checks.rs. The desktop itself, sound and
//! messages are never touched. One thread does the work, and it waits while there is nothing to do.

mod checks;
pub mod full;
mod listen;
pub mod scopes;

use crate::run::Answer;
use crate::{android, cgroup, owner};
use checks::{Held, Round, Use};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

const PLAIN: u32 = 100;
const FRONT: u32 = 300;
/// A window that is only covered for a moment stays as it was.
const SOON: Duration = Duration::from_secs(10);
/// A new app opens its window, and then more programs.
const SETTLE: Duration = Duration::from_millis(400);
/// A sleeping app is awake for a moment this often. It reads what the compositor and others have
/// sent, its clocks go on, and it can say that it has something to do.
const AIR_EVERY: Duration = Duration::from_secs(10 * 60);
const AIR: Duration = Duration::from_secs(1);
/// While apps sleep, this often is looked whether the computer needs more of their memory.
const PRESS_EVERY: Duration = Duration::from_secs(60);
/// While somebody waits for sleep, this often is looked whether memory runs low.
const MEASURE_EVERY: Duration = Duration::from_secs(15);
const PRESSED: f64 = 0.8;
const STEP: u64 = 16 << 20;
/// An app that could not sleep is asked again later and later, up to this many times the first pause.
const LONGEST_PAUSE: u32 = 5;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Level {
    #[default]
    Off,
    Balanced,
    Strong,
}

pub struct Rules {
    /// How long nobody has seen the app.
    after: Duration,
    /// How long it is watched before.
    look: Duration,
    /// Of the processor and the disk while it is hidden and awake.
    weight: u32,
    /// With more than this part of one core it has something to do.
    busy: f64,
    /// Bytes of the disk, the same.
    moved: u64,
    /// The part of its memory that it gives back.
    gives: f64,
}

impl Level {
    fn rules(self) -> Option<Rules> {
        let seconds = Duration::from_secs;
        match self {
            Level::Off => None,
            Level::Balanced => Some(Rules { after: seconds(180), look: seconds(60), weight: 25, busy: 0.1, moved: 1 << 20, gives: 0.3 }),
            Level::Strong => Some(Rules { after: seconds(45), look: seconds(30), weight: 10, busy: 0.3, moved: 4 << 20, gives: 0.7 }),
        }
    }

    /// When memory runs low, an app sleeps earlier and gives back more. What keeps it awake stays
    /// as strict as before, so no work is stopped for that.
    fn rules_now(self, is_low: bool) -> Option<Rules> {
        let rules = self.rules()?;
        if !is_low || self != Level::Balanced {
            return Some(rules);
        }
        let seconds = Duration::from_secs;
        Some(Rules { after: seconds(45), look: seconds(30), moved: rules.moved / 2, gives: 0.7, ..rules })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Seen {
    Hidden,
    Seen,
    Front,
}

struct Sleep {
    since: Instant,
    /// When it gets air the next time.
    air: Instant,
    /// When its memory was looked at last. None after it gave all that it can.
    pressed: Option<Instant>,
    before: Held,
    /// The part of a core that it used before.
    busy: f64,
}

struct App {
    seen: Seen,
    /// It asks something, or has text that is not saved.
    careful: bool,
    since: Instant,
    /// When its processes are to be gathered in groups of their own.
    gather: Option<Instant>,
    groups: Vec<String>,
    weight: u32,
    look: Option<(Instant, Use)>,
    pause: u32,
    asleep: Option<Sleep>,
    /// Why it could not sleep.
    why: Option<&'static str>,
    /// Grows with every change, so what was found out before it does not count any more.
    turn: u64,
}

impl App {
    fn new(seen: Seen, now: Instant) -> Self {
        App { seen, careful: false, since: now, gather: Some(now + SETTLE), groups: Vec::new(), weight: PLAIN, look: None, pause: 1, asleep: None, why: None, turn: 0 }
    }

    /// Begins to wait anew.
    fn start_over(&mut self, now: Instant) {
        (self.since, self.look, self.pause, self.why, self.turn) = (now, None, 1, None, self.turn + 1);
    }
}

struct Window {
    app: String,
    seen: Seen,
    careful: bool,
}

struct Room {
    level: Level,
    /// The user chose these to stay awake.
    never: BTreeSet<String>,
    windows: BTreeMap<u32, Window>,
    /// The window with the keys, as the compositor says.
    active: Option<u32>,
    apps: BTreeMap<String, App>,
    /// The screen is locked, or somebody else has theirs on the display.
    is_away: bool,
    /// Until then nobody falls asleep.
    hold: Option<Instant>,
    /// Memory runs low, and when that was looked at last.
    is_low: bool,
    measured: Option<Instant>,
    /// Who copied last, and who marked something last.
    copied: [Option<String>; 2],
    /// Seconds of the processor that apps did not use in earlier sleeps.
    spared: f64,
    told: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Step {
    Gather,
    Weigh(u32),
    Look,
    Check,
    Air,
    Press,
}

static ROOM: Mutex<Room> = Mutex::new(Room {
    level: Level::Off, never: BTreeSet::new(), windows: BTreeMap::new(), active: None, apps: BTreeMap::new(), is_away: false, hold: None,
    is_low: false, measured: None, copied: [None, None], spared: 0.0, told: Vec::new(),
});
static NEWS: Condvar = Condvar::new();
static TELL: OnceLock<Box<dyn Fn(Value) + Send + Sync>> = OnceLock::new();
static STARTS: OnceLock<Option<&'static listen::Starts>> = OnceLock::new();

impl Room {
    fn is_hidden(&self, app: &App) -> bool {
        self.is_away || app.seen == Seen::Hidden
    }

    /// What keeps an app awake whatever it does.
    fn keeps(&self, name: &str, app: &App) -> Option<&'static str> {
        if self.never.contains(name) {
            Some("chosen")
        } else if checks::waits(name) {
            Some("messages")
        } else if app.careful {
            Some("unsaved")
        } else if self.copied.iter().flatten().any(|one| one == name) {
            Some("copied")
        } else {
            None
        }
    }

    /// The next thing to do for an app, and when.
    fn plan(&self, name: &str, app: &App) -> Option<(Instant, Step)> {
        if let Some(at) = app.gather {
            return Some((at, Step::Gather));
        }
        let mut plans = Vec::new();
        let rules = self.level.rules_now(self.is_low).filter(|_| self.is_hidden(app));
        let weight = match (&rules, app.seen) {
            (Some(rules), _) => rules.weight,
            (None, Seen::Front) if self.level != Level::Off && !self.is_away => FRONT,
            _ => PLAIN,
        };
        if weight != app.weight {
            plans.push((if rules.is_some() { app.since + SOON } else { app.since }, Step::Weigh(weight)));
        }
        if let Some(rules) = rules.filter(|_| !app.groups.is_empty()) {
            if let Some(sleep) = &app.asleep {
                plans.push((sleep.air, Step::Air));
                plans.extend(sleep.pressed.map(|at| (at + PRESS_EVERY, Step::Press)));
            } else if self.keeps(name, app).is_none() {
                let (at, step) = match app.look {
                    None => (app.since + (rules.after - rules.look), Step::Look),
                    Some((at, _)) => (at + rules.look * app.pause, Step::Check),
                };
                plans.push((self.hold.map_or(at, |hold| at.max(hold)), step));
            }
        }
        plans.into_iter().min_by_key(|(at, _)| *at)
    }

    fn next(&self) -> Option<(Instant, String, Step)> {
        let plans = self.apps.iter().filter_map(|(name, app)| self.plan(name, app).map(|(at, step)| (at, name, step)));
        plans.min_by_key(|(at, ..)| *at).map(|(at, name, step)| (at, name.clone(), step))
    }

    /// When to look at the memory again. Only while somebody could sleep earlier because of it.
    fn measure_at(&self, now: Instant) -> Option<Instant> {
        let waits = |(name, app): (&String, &App)| self.is_hidden(app) && app.asleep.is_none() && !app.groups.is_empty() && self.keeps(name, app).is_none();
        (self.level == Level::Balanced && self.apps.iter().any(waits)).then(|| self.measured.map_or(now, |at| at + MEASURE_EVERY))
    }

    fn sleeping(&self) -> Vec<String> {
        self.apps.iter().filter(|(_, app)| app.asleep.is_some()).map(|(name, _)| name.clone()).collect()
    }

    /// Wakes an app at once. It has to wait the whole time again before it may sleep.
    fn wake(&mut self, name: &str, now: Instant) {
        let Some(app) = self.apps.get_mut(name) else { return };
        app.start_over(now);
        if let Some(sleep) = app.asleep.take() {
            freeze(name, &app.groups, false);
            self.spared += sleep.busy * (now - sleep.since).as_secs_f64();
            let weight = if app.seen == Seen::Front { FRONT } else { PLAIN };
            weigh(name, &app.groups, weight);
            app.weight = weight;
        }
    }

    fn wake_all(&mut self, now: Instant) {
        for name in self.sleeping() {
            self.wake(&name, now);
        }
    }

    /// Takes over which windows there are.
    fn settle(&mut self, windows: BTreeMap<u32, Window>, now: Instant) {
        self.windows = windows;
        let mut there: BTreeMap<String, (Seen, bool)> = BTreeMap::new();
        for window in self.windows.values() {
            let app = there.entry(window.app.clone()).or_insert((Seen::Hidden, false));
            *app = (app.0.max(window.seen), app.1 || window.careful);
        }
        // Without a window nobody could wake it by hand.
        for name in self.apps.keys().filter(|name| !there.contains_key(*name)).cloned().collect::<Vec<_>>() {
            self.wake(&name, now);
            self.apps.remove(&name);
        }
        for (name, (seen, careful)) in there {
            let app = self.apps.entry(name.clone()).or_insert_with(|| App::new(seen, now));
            let is_other = app.seen != seen;
            let begins_to_care = careful && !app.careful;
            (app.seen, app.careful) = (seen, careful);
            if is_other {
                app.start_over(now);
            }
            if app.asleep.is_some() && (begins_to_care || (seen != Seen::Hidden && !self.is_away)) {
                self.wake(&name, now);
            }
        }
    }

    fn set_away(&mut self, is_away: bool, now: Instant) {
        if std::mem::replace(&mut self.is_away, is_away) == is_away {
            return;
        }
        for name in self.apps.iter().filter(|(_, app)| app.seen != Seen::Hidden).map(|(name, _)| name.clone()).collect::<Vec<_>>() {
            if is_away {
                self.apps.get_mut(&name).expect("it was just there").start_over(now);
            } else {
                self.wake(&name, now);
            }
        }
    }
}

/* ---------- The groups in the kernel ---------- */

/// Android belongs to root, so a helper does it.
const ANDROID: &str = "android";

fn freeze(name: &str, groups: &[String], sleeps: bool) -> bool {
    if name == ANDROID {
        freeze_android(sleeps);
        return true;
    }
    let done = groups.iter().map(|path| cgroup::write(path, "cgroup.freeze", if sleeps { "1" } else { "0" })).collect::<Vec<_>>();
    // Half an app must not sleep, because the other half would wait for it.
    if sleeps && done.contains(&false) {
        for path in groups {
            cgroup::write(path, "cgroup.freeze", "0");
        }
        return false;
    }
    true
}

/// A helper can take its time, and nobody waits for it here. The last wish counts.
fn freeze_android(sleeps: bool) {
    static WISH: AtomicBool = AtomicBool::new(false);
    static ONE_BY_ONE: Mutex<bool> = Mutex::new(false);
    WISH.store(sleeps, Ordering::SeqCst);
    std::thread::spawn(|| {
        let mut is_asleep = ONE_BY_ONE.lock().unwrap();
        let wish = WISH.load(Ordering::SeqCst);
        if wish == *is_asleep {
            return;
        }
        let done = android::rest(wish);
        *is_asleep = wish && done.is_ok();
        drop(is_asleep);
        if wish && done.is_err() {
            wake(ANDROID);
        }
    });
}

fn weigh(name: &str, groups: &[String], weight: u32) {
    if name == ANDROID {
        return;
    }
    for path in groups {
        cgroup::write(path, "cpu.weight", &weight.to_string());
        // Which of the two there is depends on the way the kernel shares the disk.
        for file in ["io.weight", "io.bfq.weight"] {
            cgroup::write(path, file, &weight.to_string());
        }
    }
}

/// Lets the kernel put a part of the memory of a sleeping app into zram, in small steps, so an app
/// that wakes does not wait for the rest.
fn press(name: &str, turn: u64, part: f64) {
    let groups = match ROOM.lock().unwrap().apps.get(name) {
        Some(app) if name != ANDROID => app.groups.clone(),
        _ => return,
    };
    let sleeps = || ROOM.lock().unwrap().apps.get(name).is_some_and(|app| app.turn == turn && app.asleep.is_some());
    for path in groups {
        let mut left = (cgroup::read(&path, "memory.current").trim().parse::<u64>().unwrap_or(0) as f64 * part) as u64;
        while left > 0 && checks::has_swap() && sleeps() {
            let now = left.min(STEP);
            // The kernel says no when it found less than that.
            if !cgroup::write(&path, "memory.reclaim", &now.to_string()) {
                break;
            }
            left -= now;
        }
    }
}

/* ---------- The thread ---------- */

fn tell(mut room: MutexGuard<Room>) {
    let sleeping = room.sleeping();
    if sleeping == room.told {
        return;
    }
    room.told.clone_from(&sleeping);
    let groups: Vec<(String, Vec<String>)> = sleeping.iter().map(|name| (name.clone(), room.apps[name].groups.clone())).collect();
    drop(room);
    if let Some(tell) = TELL.get() {
        tell(json!({ "sleeping": sleeping }));
    }
    // Listening costs a moment, and whoever wakes an app does not wait for that.
    static ONE_BY_ONE: Mutex<()> = Mutex::new(());
    std::thread::spawn(move || {
        let _turn = ONE_BY_ONE.lock().unwrap();
        // Another change may have come first.
        if ROOM.lock().unwrap().told != sleeping {
            return;
        }
        listen::follow(&groups, wake);
        if let Some(Some(starts)) = STARTS.get() {
            starts.follow(&groups);
        }
    });
}

/// Does one step for an app. What takes time is done while others can go on.
fn act(name: &str, step: Step, turn: u64) {
    let begin = Instant::now();
    let groups = match ROOM.lock().unwrap().apps.get(name) {
        Some(app) => app.groups.clone(),
        None => return,
    };
    match step {
        Step::Gather => {
            let groups = scopes::of(name);
            full::remember(name, &groups);
            if let Some(app) = ROOM.lock().unwrap().apps.get_mut(name) {
                // One that shares its place with others stays as it is. Before it could sleep, this
                // is tried again.
                (app.gather, app.groups, app.weight) = (None, groups, PLAIN);
            }
        }
        Step::Weigh(weight) => {
            let mut room = ROOM.lock().unwrap();
            if let Some(app) = room.apps.get_mut(name) {
                weigh(name, &app.groups, weight);
                app.weight = weight;
            }
        }
        Step::Look => {
            let used = checks::used(&groups);
            if let Some(app) = ROOM.lock().unwrap().apps.get_mut(name).filter(|app| app.turn == turn) {
                app.look = Some((begin, used));
            }
        }
        Step::Check => fall_asleep(name, turn),
        Step::Air => {
            {
                let mut room = ROOM.lock().unwrap();
                let Some(app) = room.apps.get_mut(name).filter(|app| app.turn == turn) else { return };
                freeze(name, &app.groups, false);
                if let Some(sleep) = &mut app.asleep {
                    sleep.air = begin + AIR_EVERY;
                }
            }
            std::thread::sleep(AIR);
            let Some(rules) = ROOM.lock().unwrap().level.rules() else { return };
            let now = (begin, Use::default());
            let reason = Round::look().reason(name, &groups, now, now, &rules);
            let mut room = ROOM.lock().unwrap();
            let Some(app) = room.apps.get_mut(name).filter(|app| app.turn == turn && app.asleep.is_some()) else { return };
            if reason.is_some() || !freeze(name, &app.groups, true) {
                room.wake(name, Instant::now());
                if let Some(app) = room.apps.get_mut(name) {
                    app.why = reason;
                }
                tell(room);
            }
        }
        Step::Press => {
            let is_short = checks::is_short();
            if is_short {
                press(name, turn, PRESSED);
            }
            if let Some(sleep) = ROOM.lock().unwrap().apps.get_mut(name).and_then(|app| app.asleep.as_mut()) {
                sleep.pressed = (!is_short).then_some(begin);
            }
        }
    }
}

fn fall_asleep(name: &str, turn: u64) {
    let (level, rules, before) = {
        let room = ROOM.lock().unwrap();
        let Some(app) = room.apps.get(name).filter(|app| app.turn == turn) else { return };
        (room.level, room.level.rules_now(room.is_low), app.look)
    };
    let (Some(rules), Some(before)) = (rules, before) else { return };
    // It can have started more programs since the first time.
    let groups = scopes::of(name);
    let now = (Instant::now(), checks::used(&groups));
    let reason = if groups.is_empty() { Some("shared") } else { Round::look().reason(name, &groups, before, now, &rules) };
    let held = checks::held(&groups);

    let mut room = ROOM.lock().unwrap();
    // Everything can be different by now.
    let may = room.apps.get(name).is_some_and(|app| app.turn == turn && room.is_hidden(app) && room.keeps(name, app).is_none()) && room.level == level && room.hold.is_none_or(|hold| hold <= Instant::now());
    let Some(app) = room.apps.get_mut(name).filter(|_| may) else { return };
    app.groups = groups;
    if reason.is_some() || !freeze(name, &app.groups, true) {
        (app.why, app.look, app.pause) = (reason, Some(now), (app.pause + 1).min(LONGEST_PAUSE));
        return;
    }
    let time = Instant::now();
    (app.why, app.look) = (None, None);
    app.asleep = Some(Sleep { since: time, air: time + AIR_EVERY, pressed: Some(time), before: held, busy: checks::busy(before, now) });
    tell(room);
    press(name, turn, if checks::is_short() { PRESSED } else { rules.gives });
}

/// Runs as long as the bridge does. `news` hears which apps sleep, each time that changes.
pub fn keep(news: impl Fn(Value) + Send + Sync + 'static) {
    let _ = TELL.set(Box::new(news));
    // A bridge before this one can have ended while apps slept.
    thaw();
    let _ = STARTS.set(listen::Starts::watch(wake));
    std::thread::spawn(|| {
        if let Err(error) = listen::copies(copied) {
            eprintln!("Nobody knows which app copied something: {error}");
        }
    });
    std::thread::spawn(watch_console);
    loop {
        let (name, step, turn) = {
            let mut room = ROOM.lock().unwrap();
            loop {
                let now = Instant::now();
                let mut measure = room.measure_at(now);
                if measure.is_some_and(|at| at <= now) {
                    (room.is_low, room.measured) = (checks::is_low(room.is_low), Some(now));
                    measure = Some(now + MEASURE_EVERY);
                }
                let until = |at: Instant| measure.map_or(at, |measure| at.min(measure)).saturating_duration_since(now);
                match room.next() {
                    Some((at, name, step)) if at <= now => {
                        let turn = room.apps[&name].turn;
                        break (name, step, turn);
                    }
                    Some((at, ..)) => room = NEWS.wait_timeout(room, until(at)).unwrap().0,
                    None if measure.is_some() => room = NEWS.wait_timeout(room, MEASURE_EVERY).unwrap().0,
                    None => room = NEWS.wait(room).unwrap(),
                }
            }
        };
        act(&name, step, turn);
    }
}

/// The kernel tells when another console comes on the display.
fn watch_console() {
    let Ok(file) = fs::File::open("/sys/class/tty/tty0/active") else { return };
    loop {
        let mut one = libc::pollfd { fd: file.as_raw_fd(), events: libc::POLLPRI | libc::POLLERR, revents: 0 };
        let mut text = [0; 16];
        // Reading it again is what arms the next news.
        let _ = std::os::unix::fs::FileExt::read_at(&file, &mut text, 0);
        look_away();
        if unsafe { libc::poll(&mut one, 1, -1) } < 0 && std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
            return;
        }
    }
}

/// The app that has the keys now made the copy.
fn copied(is_marked: bool) {
    let mut room = ROOM.lock().unwrap();
    let front = room.active.and_then(|id| room.windows.get(&id)).map(|window| window.app.clone());
    room.copied[usize::from(is_marked)] = front;
    drop(room);
    NEWS.notify_all();
}

/// Ends the sleep of everything that belongs to the user, whoever began it.
fn thaw() {
    let user = unsafe { libc::getuid() };
    for path in cgroup::frozen(&format!("/user.slice/user-{user}.slice/user@{user}.service")) {
        cgroup::write(&path, "cgroup.freeze", "0");
    }
    if !cgroup::frozen("/lxc.payload.waydroid").is_empty() {
        let _ = android::rest(false);
    }
}

/* ---------- What others tell ---------- */

/// The screen was locked or unlocked, or another person has the display.
pub fn look_away() {
    let is_away = owner::is_locked() || !owner::is_shown();
    let mut room = ROOM.lock().unwrap();
    room.set_away(is_away, Instant::now());
    tell(room);
    NEWS.notify_all();
}

/// Wakes an app before it is needed. "" is every app, and "wine" is all from Windows.
pub fn wake(name: &str) {
    let mut room = ROOM.lock().unwrap();
    let now = Instant::now();
    let is_meant = |one: &String| name.is_empty() || one == name || (name == "wine" && one.starts_with("wine:"));
    let names: Vec<String> = room.apps.keys().filter(|one| is_meant(one)).cloned().collect();
    for one in names {
        room.wake(&one, now);
    }
    tell(room);
    NEWS.notify_all();
}

/// Wakes everything, and nobody falls asleep for some time: the computer sleeps or turns off.
pub fn hold(time: Duration) {
    let mut room = ROOM.lock().unwrap();
    let now = Instant::now();
    room.hold = Some(now + time);
    room.wake_all(now);
    tell(room);
}

/// Everybody who sleeps hears about something new, such as another size of the screen.
pub fn air() {
    let mut room = ROOM.lock().unwrap();
    let now = Instant::now();
    for sleep in room.apps.values_mut().filter_map(|app| app.asleep.as_mut()) {
        sleep.air = now;
    }
    drop(room);
    NEWS.notify_all();
}

/// The compositor gave a window the keys, whoever asked it to.
pub fn seen(list: &Value) {
    let mut room = ROOM.lock().unwrap();
    let active = list.as_array().into_iter().flatten().find(|window| window["active"] == true && window["minimized"] != true);
    room.active = active.and_then(|window| window["id"].as_u64()).map(|id| id as u32);
    let name = room.active.and_then(|id| room.windows.get(&id)).map(|window| window.app.clone());
    if let Some(name) = name.filter(|name| room.sleeping().contains(name)) {
        room.wake(&name, Instant::now());
    }
    tell(room);
}

/// The name that an app of the page has here, see `processes::look_at`.
fn name_of(id: &str) -> String {
    if id.contains('.') { format!("flatpak:{id}") } else { id.to_owned() }
}

/// Wakes the app that the page is about to ask something of. Nothing waits for one that sleeps.
pub fn before(name: &str, args: &[Value]) {
    if ROOM.lock().unwrap().told.is_empty() {
        return;
    }
    let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
    let window = |value: Option<&Value>| {
        let id = value.and_then(Value::as_u64).unwrap_or(0) as u32;
        let app = ROOM.lock().unwrap().windows.get(&id).map(|window| window.app.clone());
        app.iter().for_each(|app| wake(app));
    };
    match name {
        // Putting one away or behind the others needs nothing from it.
        "windows.act" if text(1) == "minimize" => {}
        "windows.act" | "windows.place" | "windows.zone" => window(args.first()),
        "windows.back" | "windows.beside" => args.first().and_then(Value::as_array).into_iter().flatten().for_each(|id| window(Some(id))),
        "clipboard.paste" | "clipboard.write" => window(args.get(1)),
        "clipboard.plain" => window(args.first()),
        "apps.launch" | "apps.end" | "apps.remove" | "office.open" => wake(&name_of(text(0))),
        "web.open" | "web.launch" | "web.remove" => wake("browser"),
        "files.terminal" | "terminal.again" => wake("terminal"),
        // It is not known yet which app this will be.
        "files.open" | "programs.start" | "notices.act" | "playing.act" | "processes.end" | "apps.update" => wake(""),
        "power.off" | "power.restart" | "power.sleep" => hold(Duration::from_secs(60)),
        "wine.status" | "wine.list" | "android.status" | "android.list" | "player.state" => {}
        _ if name.starts_with("wine.") => wake("wine"),
        _ if name.starts_with("android.") => wake(ANDROID),
        _ if name.starts_with("player.") => wake("player"),
        _ => {}
    }
}

/* ---------- What the page asks ---------- */

fn words(value: &Value) -> impl Iterator<Item = String> + '_ {
    value.as_array().into_iter().flatten().filter_map(Value::as_str).filter(|name| name.len() < 300).take(500).map(str::to_owned)
}

/// The desktop is no app, and nothing that the page says makes it one.
fn is_app(name: &str) -> bool {
    !name.is_empty() && name.len() < 300 && !["desktop", "system", "other"].contains(&name)
}

fn read_windows(list: &Value) -> BTreeMap<u32, Window> {
    let windows = list.as_array().into_iter().flatten().take(1000);
    windows.filter_map(|one| {
        let app = one["app"].as_str().filter(|name| is_app(name))?.to_owned();
        let seen = match one["seen"].as_str()? {
            "front" => Seen::Front,
            "hidden" => Seen::Hidden,
            _ => Seen::Seen,
        };
        Some((one["id"].as_u64()? as u32, Window { app, seen, careful: one["careful"] == true }))
    }).collect()
}

/// `{ level: "off", "balanced" or "strong", never: ["browser"] }`
fn set(wish: &Value) -> Answer<Value> {
    let level = match wish["level"].as_str() {
        Some("off") => Level::Off,
        Some("balanced") => Level::Balanced,
        Some("strong") => Level::Strong,
        _ => return Err("Unknown request".into()),
    };
    let mut room = ROOM.lock().unwrap();
    let now = Instant::now();
    room.never = words(&wish["never"]).collect();
    if room.level != level {
        room.level = level;
        room.wake_all(now);
    }
    for name in room.sleeping() {
        if room.never.contains(&name) {
            room.wake(&name, now);
        }
    }
    tell(room);
    NEWS.notify_all();
    Ok(Value::Null)
}

/// Who sleeps, and what that has saved since the desktop began.
fn state() -> Value {
    let room = ROOM.lock().unwrap();
    let now = Instant::now();
    let sleeping: Vec<(String, u64, f64, Vec<String>, Held)> = room.apps.iter().filter_map(|(name, app)| {
        let sleep = app.asleep.as_ref()?;
        let time = (now - sleep.since).as_secs_f64();
        Some((name.clone(), time as u64, sleep.busy * time, app.groups.clone(), sleep.before))
    }).collect();
    let awake: Vec<Value> = room.apps.iter().filter(|(_, app)| app.asleep.is_none() && room.is_hidden(app))
        .map(|(name, app)| json!({ "app": name, "why": room.keeps(name, app).or(app.why) })).collect();
    let spared = room.spared + sleeping.iter().map(|(_, _, spared, ..)| spared).sum::<f64>();
    let level = match room.level {
        Level::Off => "off",
        Level::Balanced => "balanced",
        Level::Strong => "strong",
    };
    drop(room);
    let squeeze = checks::squeeze();
    let mut memory = 0;
    let sleeping: Vec<Value> = sleeping.into_iter().map(|(name, time, _, groups, before)| {
        let saved = checks::saved(before, checks::held(&groups), squeeze);
        memory += saved;
        json!({ "app": name, "seconds": time, "memory": saved })
    }).collect();
    json!({ "level": level, "sleeping": sleeping, "awake": awake, "memory": memory, "seconds": spared.round() })
}

pub fn call(name: &str, args: &[Value]) -> Answer<Value> {
    let first = args.first().unwrap_or(&Value::Null);
    match name {
        "rest.set" => set(first),
        "rest.windows" => {
            let mut room = ROOM.lock().unwrap();
            room.settle(read_windows(first), Instant::now());
            tell(room);
            NEWS.notify_all();
            Ok(Value::Null)
        }
        "rest.wake" => {
            wake(first.as_str().filter(|name| !name.is_empty()).ok_or("Unknown request")?);
            Ok(Value::Null)
        }
        "rest.state" => Ok(state()),
        _ => Err("Unknown request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room(level: Level) -> Room {
        Room { level, never: BTreeSet::new(), windows: BTreeMap::new(), active: None, apps: BTreeMap::new(), is_away: false, hold: None, is_low: false, measured: None, copied: [None, None], spared: 0.0, told: Vec::new() }
    }

    fn windows(list: &[(u32, &str, &str)]) -> BTreeMap<u32, Window> {
        read_windows(&list.iter().map(|(id, app, seen)| json!({ "id": id, "app": app, "seen": seen })).collect())
    }

    /// Does as if the app had been gathered. No such group exists, so nothing real is changed.
    fn gathered(room: &mut Room, name: &str) {
        let app = room.apps.get_mut(name).unwrap();
        (app.gather, app.groups) = (None, vec!["/uos-no-such-group".into()]);
    }

    fn asleep(room: &mut Room, name: &str, now: Instant) {
        room.apps.get_mut(name).unwrap().asleep = Some(Sleep { since: now, air: now + AIR_EVERY, pressed: Some(now), before: Held::default(), busy: 0.05 });
    }

    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn an_app_sleeps_only_after_nobody_saw_it_for_a_while() {
        let (mut room, now) = (room(Level::Balanced), Instant::now());
        room.settle(windows(&[(1, "browser", "front"), (2, "terminal", "seen")]), now);
        assert_eq!(room.next().unwrap(), (now + SETTLE, "browser".into(), Step::Gather));
        gathered(&mut room, "browser");
        gathered(&mut room, "terminal");
        assert_eq!(room.next().unwrap(), (now, "browser".into(), Step::Weigh(FRONT)));
        room.apps.get_mut("browser").unwrap().weight = FRONT;
        assert!(room.next().is_none(), "nothing runs while everything can be seen");

        let later = now + SECOND * 100;
        room.settle(windows(&[(1, "browser", "hidden"), (2, "terminal", "front")]), later);
        room.apps.get_mut("terminal").unwrap().weight = FRONT;
        assert_eq!(room.next().unwrap(), (later + SOON, "browser".into(), Step::Weigh(25)));
        room.apps.get_mut("browser").unwrap().weight = 25;
        assert_eq!(room.next().unwrap(), (later + SECOND * 120, "browser".into(), Step::Look));
        room.apps.get_mut("browser").unwrap().look = Some((later + SECOND * 120, Use::default()));
        assert_eq!(room.next().unwrap(), (later + SECOND * 180, "browser".into(), Step::Check));
        // Back in front before that: everything begins again.
        room.settle(windows(&[(1, "browser", "front"), (2, "terminal", "seen")]), later + SECOND * 130);
        assert!(room.apps["browser"].look.is_none());
    }

    #[test]
    fn low_memory_brings_sleep_earlier_and_stops_no_work() {
        let (mut room, now) = (room(Level::Balanced), Instant::now());
        room.settle(windows(&[(1, "browser", "front")]), now);
        gathered(&mut room, "browser");
        assert!(room.measure_at(now).is_none(), "nobody could sleep");
        room.settle(windows(&[(1, "browser", "hidden")]), now);
        assert_eq!(room.measure_at(now), Some(now));
        room.measured = Some(now);
        assert_eq!(room.measure_at(now), Some(now + MEASURE_EVERY));
        room.apps.get_mut("browser").unwrap().weight = 25;
        assert_eq!(room.next().unwrap().0, now + SECOND * 120);
        room.is_low = true;
        assert_eq!(room.next().unwrap(), (now + SECOND * 15, "browser".into(), Step::Look));
        room.apps.get_mut("browser").unwrap().look = Some((now + SECOND * 15, Use::default()));
        assert_eq!(room.next().unwrap(), (now + SECOND * 45, "browser".into(), Step::Check));
        let (usual, low) = (Level::Balanced.rules().unwrap(), Level::Balanced.rules_now(true).unwrap());
        assert!(low.busy <= usual.busy && low.moved <= usual.moved && low.gives > usual.gives);
        room.apps.get_mut("browser").unwrap().careful = true;
        assert!(room.next().is_none() && room.measure_at(now).is_none(), "what is not saved stays awake");
        assert!(Level::Off.rules_now(true).is_none());
    }

    #[test]
    fn a_sleeping_app_is_aired_and_wakes_when_it_is_seen() {
        let (mut room, now) = (room(Level::Strong), Instant::now());
        room.settle(windows(&[(1, "browser", "hidden"), (2, "browser", "hidden")]), now);
        gathered(&mut room, "browser");
        room.apps.get_mut("browser").unwrap().weight = 10;
        asleep(&mut room, "browser", now);
        assert_eq!(room.next().unwrap(), (now + PRESS_EVERY, "browser".into(), Step::Press));
        room.apps.get_mut("browser").unwrap().asleep.as_mut().unwrap().pressed = None;
        assert_eq!(room.next().unwrap(), (now + AIR_EVERY, "browser".into(), Step::Air));
        // One of its windows is enough.
        let turn = room.apps["browser"].turn;
        room.settle(windows(&[(1, "browser", "hidden"), (2, "browser", "seen")]), now + SECOND * 200);
        assert!(room.sleeping().is_empty() && room.apps["browser"].turn > turn);
        assert_eq!(room.spared, 10.0);
    }

    #[test]
    fn some_apps_never_sleep() {
        let (mut room, now) = (room(Level::Strong), Instant::now());
        let all = [(1, "browser", "hidden"), (2, "flatpak:org.telegram.desktop", "hidden"), (3, "terminal", "hidden"), (4, "writer", "hidden")];
        let mut list = windows(&all);
        list.get_mut(&4).unwrap().careful = true;
        room.settle(list, now);
        room.never.insert("terminal".into());
        room.copied[0] = Some("browser".into());
        for name in ["browser", "terminal", "writer", "flatpak:org.telegram.desktop"] {
            gathered(&mut room, name);
            room.apps.get_mut(name).unwrap().weight = 10;
        }
        assert!(room.next().is_none());
        let why = |name: &str| room.keeps(name, &room.apps[name]);
        assert_eq!(["browser", "terminal", "writer", "flatpak:org.telegram.desktop"].map(why), [Some("copied"), Some("chosen"), Some("unsaved"), Some("messages")]);
        // Somebody else copied something.
        room.copied[0] = None;
        assert_eq!(room.next().unwrap().1, "browser");
        // A question appears while it sleeps.
        asleep(&mut room, "browser", now);
        let mut list = windows(&all);
        list.get_mut(&1).unwrap().careful = true;
        room.settle(list, now);
        assert!(room.sleeping().is_empty());
    }

    #[test]
    fn off_means_that_nothing_is_different() {
        let (mut room, now) = (room(Level::Off), Instant::now());
        room.settle(windows(&[(1, "browser", "front"), (2, "terminal", "hidden")]), now);
        gathered(&mut room, "browser");
        gathered(&mut room, "terminal");
        assert!(room.next().is_none());
        room.apps.get_mut("terminal").unwrap().weight = 25;
        assert_eq!(room.next().unwrap().2, Step::Weigh(PLAIN));
    }

    #[test]
    fn behind_the_lock_everything_is_hidden() {
        let (mut room, now) = (room(Level::Balanced), Instant::now());
        room.settle(windows(&[(1, "browser", "front")]), now);
        gathered(&mut room, "browser");
        room.apps.get_mut("browser").unwrap().weight = 25;
        room.set_away(true, now + SECOND);
        assert_eq!(room.next().unwrap(), (now + SECOND * 121, "browser".into(), Step::Look));
        room.hold = Some(now + SECOND * 500);
        assert_eq!(room.next().unwrap().0, now + SECOND * 500);
        asleep(&mut room, "browser", now);
        room.set_away(false, now + SECOND * 600);
        assert!(room.sleeping().is_empty());
        // An app whose last window is gone is awake too, and forgotten.
        asleep(&mut room, "browser", now);
        room.settle(BTreeMap::new(), now);
        assert!(room.apps.is_empty());
    }

    #[test]
    fn the_page_cannot_name_the_desktop() {
        let list = json!([{ "id": 1, "app": "desktop", "seen": "hidden" }, { "id": 2, "app": "", "seen": "hidden" }, { "id": 3, "seen": "hidden" }, { "id": 4, "app": "browser", "seen": "?" }]);
        let found = read_windows(&list);
        assert!(found.len() == 1 && found[&4].seen == Seen::Seen);
        assert!(set(&json!({ "level": "full" })).is_err() && call("rest.wake", &[]).is_err() && call("rest.other", &[]).is_err());
        assert_eq!((name_of("org.gimp.GIMP"), name_of("writer")), ("flatpak:org.gimp.GIMP".into(), "writer".into()));
    }

    /// Needs root, so it only runs where the tests have that.
    #[test]
    fn the_kernel_stops_a_group_and_lets_it_go_on() {
        let path = format!("/uos-rest-{}", std::process::id());
        let folder = cgroup::folder(&path);
        if fs::create_dir(&folder).is_err() {
            return;
        }
        let mut child = std::process::Command::new("sh").args(["-c", "while :; do :; done"]).spawn().unwrap();
        cgroup::write(&path, "cgroup.procs", &child.id().to_string());
        let groups = [path.clone()];
        let spent = |wait: u64| {
            let before = checks::used(&groups).time;
            std::thread::sleep(Duration::from_millis(wait));
            checks::used(&groups).time - before
        };
        let busy = spent(200);
        let is_frozen = freeze("terminal", &groups, true);
        std::thread::sleep(Duration::from_millis(100));
        let (asleep, found) = (spent(200), cgroup::frozen(&path));
        freeze("terminal", &groups, false);
        let awake = spent(200);
        let left = cgroup::frozen(&path);
        // One group that is not there keeps the other one awake too.
        let half = freeze("terminal", &[path.clone(), format!("{path}-gone")], true);
        let after = cgroup::frozen(&path);
        let _ = child.kill();
        let _ = child.wait();
        std::thread::sleep(Duration::from_millis(50));
        let _ = fs::remove_dir(&folder);
        assert!(busy > 20_000 && is_frozen && asleep == 0 && awake > 20_000, "{busy} {asleep} {awake}");
        assert!(found == [path] && left.is_empty() && !half && after.is_empty());
    }
}
