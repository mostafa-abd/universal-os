//! Connects the shell of Universal OS with the computer.
//!
//! universal-os-bridge <page> <browser> [options of the browser]
//! universal-os-bridge --prepare: writes what was chosen for the keyboard, before the compositor starts
//! universal-os-bridge --keymap [names]: writes what each key of the keyboard gives
//! universal-os-bridge --labels: writes what stands on each key of a keymap that comes in
//! universal-os-bridge --key <name>: tells the running one about a key
//! universal-os-bridge --share-screen: asks whether an app may film the screen
//! universal-os-bridge --picker: gives apps the window of GTK for files, while no desktop runs that has one
//! universal-os-bridge --open <files or links>: opens them in the app of the shell that knows them
//! universal-os-bridge --open-with <app> <files or links>, --open-app <app>
//! universal-os-bridge --play <files>: plays them in the player
//! universal-os-bridge --mail: the process for Mail, which the running one starts
//! universal-os-bridge --phone: the process for phones and other devices, the same way
//!
//! It starts the browser that shows the page and answers what the page asks: files, apps,
//! networks, sound, power. It runs as the user and has no more rights than the user.

mod access;
mod accounts;
mod activity;
mod alias;
mod android;
mod android_apk;
#[allow(dead_code)]
mod android_facts;
mod app_files;
mod app_lock;
mod app_menu;
mod app_rights;
mod app_updates;
mod apps;
mod archives;
mod attributes;
mod backup;
mod battery;
mod base64;
mod browser;
mod bus;
mod buttons;
mod capture;
mod carry;
mod cgroup;
mod clean;
mod cleaner;
mod clipboard;
mod clock;
mod code_editor;
mod contacts;
mod correct;
mod crash;
mod curtain;
mod ddc;
#[allow(dead_code)]
mod deb;
mod defaults;
mod device;
mod disk_tools;
mod disks;
mod dnssd;
mod displays;
mod displays_plan;
mod downloads;
mod drag;
mod drawing;
mod driver_calls;
mod driver_tables;
#[allow(dead_code)]
mod drivers;
mod engine;
mod entries;
mod exe;
mod extra;
mod facts;
mod extras;
mod family;
mod files;
mod fit;
mod font_choice;
mod font_look;
mod fonts;
mod frames;
mod fresh;
mod glance;
mod hand;
mod handover;
#[allow(dead_code)]
mod hardware;
#[allow(dead_code)]
mod hive;
mod history;
mod icons;
mod idle;
mod junction;
mod key_light;
mod keyboard;
mod keys;
mod labels;
mod lock;
mod left_out;
mod long_name;
mod lookup;
mod looks;
mod mail;
mod main_file;
mod maps;
mod mixer;
mod monitor;
mod mouse;
mod moving;
mod notes;
mod network;
mod notices;
mod office;
mod office_place;
mod online;
mod other_apps;
mod overlay;
mod owner;
mod past;
mod pairing;
mod paste;
mod passwords;
mod pdf;
#[allow(dead_code)]
mod people;
mod phone;
mod picker;
mod picture;
mod picture_look;
mod picture_work;
mod pictures;
mod placing;
mod player;
mod playing;
mod pointer;
mod printing;
mod pointer_look;
mod processes;
mod packages;
mod programs;
mod profile;
mod properties;
mod publisher;
mod radios;
mod reader;
mod reason;
mod recent;
mod recovery_key;
mod remote;
mod report;
mod region;
mod replace;
mod rest;
mod run;
mod safe;
mod saved;
mod search;
mod servers;
mod save_places;
mod safety;
mod scanning;
#[allow(dead_code)]
mod sealed;
mod secrets;
mod screen_keyboard;
mod screen_text;
mod session;
mod sharing;
mod shortcut;
#[allow(dead_code)]
mod socket;
mod sound;
mod sound_check;
mod startup;
mod storage;
mod songs;
mod speech;
mod spelling;
mod store;
mod tags;
mod takes;
mod terminal;
mod text;
mod thumbs;
mod tone;
mod traces;
mod trouble;
mod transfer;
mod vault;
mod uses;
mod virtual_keyboard;
mod waking;
mod warden;
mod wayland;
mod web;
mod web_apps;
mod window_pictures;
mod windows;
mod windows_store;
mod wine;
mod xkb;

use browser::Browser;
use buttons::PowerButton;
use displays::Displays;
use idle::{Idle, Times};
use run::Answer;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::process::{exit, Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use windows::Windows;

struct System {
    browser: Browser,
    windows: OnceLock<Windows>,
    displays: Option<Arc<Displays>>,
    idle: OnceLock<Arc<Idle>>,
}

impl System {
    fn windows(&self) -> Answer<&Windows> {
        self.windows.get().ok_or_else(|| "Windows cannot be managed here".into())
    }

    fn displays(&self) -> Answer<&Arc<Displays>> {
        self.displays.as_ref().ok_or_else(|| "The displays cannot be managed here".into())
    }

    /// The displays, the main one first.
    fn display_names(&self) -> Vec<String> {
        let view = self.displays.as_ref().map(|displays| displays.view()).unwrap_or_default();
        let names = view["displays"].as_array().into_iter().flatten().filter_map(|display| display["name"].as_str());
        let mut names: Vec<String> = names.map(str::to_owned).collect();
        names.sort_by_key(|name| view["choice"]["main"] != name.as_str());
        names
    }

    fn tell_status(&self) {
        self.browser.event("status", &device::status());
    }

    /// Does what the page asked. Everything it can ask is in this list.
    fn call(&self, name: &str, args: &[Value]) -> Answer<Value> {
        let text = |at: usize| args.get(at).and_then(Value::as_str).unwrap_or_default();
        let number = |at: usize| args.get(at).and_then(Value::as_u64).unwrap_or(0);
        let flag = |at: usize| args.get(at).and_then(Value::as_bool).unwrap_or(false);
        let progress = |value: Value| self.browser.event("progress", &value);
        app_lock::check(name, args)?;
        if matches!(name, "power.off" | "power.restart" | "people.leave") {
            profile::ends_as_wanted();
        }
        #[cfg(debug_assertions)]
        if name.starts_with("windows.") || name.starts_with("screen.") {
            eprintln!("asked: {name} {args:?}");
        }
        owner::pass(name)?;
        family::pass(name, args)?;
        rest::before(name, args);
        match name {
            "about" => device::about(),
            "status" => Ok(device::status()),
            "power.off" => {
                waking::forget();
                device::power("off")
            }
            "power.restart" => device::power("restart"),
            "power.prepare" => device::prepare_end(text(0)),
            "power.sleep" => sleep(),
            "paste" => {
                self.browser.paste();
                Ok(Value::Null)
            }
            "page.shown" => {
                curtain::open();
                Ok(Value::Null)
            }
            "page.again" => {
                self.browser.load_again();
                Ok(Value::Null)
            }

            "session.margins" => {
                let answer = session::set_margins(number(0), number(1))?;
                std::thread::spawn(|| {
                    // The compositor reads the file first.
                    std::thread::sleep(Duration::from_millis(150));
                    let _ = overlay::send(&json!({ "do": "arrange" }), &[]);
                });
                Ok(answer)
            }
            "session.dark" => {
                screen_keyboard::set_dark(flag(0));
                session::set_dark(flag(0))
            }
            "session.lock" => owner::lock(),
            "session.wallpaper" => lock::keep_picture(text(0)),
            "session.words" => lock::keep_words(args.first().unwrap_or(&Value::Null)),
            "session.note" => lock::keep_note(text(0)),
            "screen.picture" => session::picture(),
            "saved.write" => saved::write(text(0), text(1)),
            "saved.aside" => saved::aside(text(0), text(1)),
            "saved.list" => saved::list(),
            "saved.open" => saved::open(text(0), number(1)),
            "saved.sealNote" => saved::seal_note(text(0)),
            "saved.wallpaper" => saved::wallpaper(),
            "saved.lockPicture" => saved::lock_picture(),
            "saved.keepLockPicture" => saved::keep_lock_picture(text(0)),
            "saved.keepWallpaper" => saved::keep_wallpaper(text(0)),
            _ if name.starts_with("picker.") => picker::call(name, args),
            "publisher.of" => publisher::of(text(0)),
            _ if name.starts_with("programs.") => programs::call(name, args),
            _ if name.starts_with("packages.") => packages::call(name, args),
            "sharing.answer" => sharing::answer(args.first().unwrap_or(&Value::Null)),
            "sharing.stop" => {
                self.browser.event("sharing", &false.into());
                sharing::stop()
            }

            "cards.show" => show_card(args.first().unwrap_or(&Value::Null), &self.display_names()),
            "cards.hide" => {
                overlay::send_if_running(&json!({ "do": "close", "id": number(0) }));
                Ok(Value::Null)
            }
            "notices.act" => notices::act(number(0), text(1)),
            "notices.forget" => notices::forget(number(0), flag(1)),
            "notices.icon" => notices::icon(text(0)),
            "notices.count" => {
                lock::count_messages(number(0));
                Ok(Value::Null)
            }
            "capture.choose" => {
                let mode = Some(text(0)).filter(|mode| ["quick", "area", "window", "screen"].contains(mode)).ok_or("Unknown request")?;
                overlay::send(&json!({ "do": "stage", "mode": mode, "area": args.get(1) }), &[]).map(|()| Value::Null)
            }
            "capture.end" => {
                overlay::clear();
                Ok(Value::Null)
            }
            "capture.take" => capture::take(args.first().unwrap_or(&Value::Null), self.display_names()),
            "capture.record" => capture::record(args.first().unwrap_or(&Value::Null)),
            "capture.stop" => capture::stop(),
            "capture.state" => Ok(capture::state()),
            "capture.read" => capture::read(text(0)),
            "capture.save" => capture::save(text(0), text(1)),
            "capture.copy" => capture::copy(text(0)),
            "places.set" => save_places::set(args.first().unwrap_or(&Value::Null)),
            "places.list" => Ok(save_places::state()),
            "places.old" => Ok(save_places::count_old()),
            "places.moveOld" => save_places::move_old(),
            "places.sort" => downloads::set(flag(0)),
            "takes.allow" | "takes.close" => {
                let is_wanted = name == "takes.allow";
                self.browser.allow(is_wanted && flag(0), is_wanted && flag(1));
                Ok(Value::Null)
            }
            _ if name.starts_with("move.") => moving::call(name, args),
            _ if name.starts_with("passwords.") => passwords::call(name, args),
            _ if name.starts_with("takes.") => takes::call(name, args),
            "calendar.read" => contacts::read_file(text(0)),
            _ if name.starts_with("contacts.") => contacts::call(name, args),
            _ if name.starts_with("maps.") => maps::call(name, args),
            _ if name.starts_with("fonts.") => fonts::call(name, args),
            _ if name.starts_with("terminal.") => terminal::call(name, args),
            _ if name.starts_with("songs.") => songs::call(name, args),
            _ if name.starts_with("drawing.") => drawing::call(name, args),
            _ if name.starts_with("pictures.") => pictures::call(name, args),
            _ if name.starts_with("notes.") => notes::call(name, args),
            "clock.next" => waking::set(number(0)),
            "clock.ring" => {
                waking::ring(flag(0));
                lock::tell_alarm(flag(0));
                if let Some(idle) = self.idle.get().filter(|_| flag(0)) {
                    idle.wake();
                }
                Ok(Value::Null)
            }
            "capture.still" => screen_text::still(args.first().unwrap_or(&Value::Null)),
            "capture.words" => screen_text::read(args.first().unwrap_or(&Value::Null)),
            "capture.words.state" => Ok(screen_text::state()),
            "capture.words.get" => screen_text::get(progress),

            "display.brightness" => device::set_brightness(number(0)),
            "display.tone" => self.displays()?.set_tone(args.first().unwrap_or(&Value::Null)),
            "picture.look" => picture_look::set(args.first().unwrap_or(&Value::Null)),
            "display.flash" => Ok(self.displays()?.flash().into()),
            "display.profile" => self.displays()?.set_profile(text(0)),
            "display.profiles" => Ok(displays::profiles()),
            "display.text" => font_look::set(text(0), text(1)),
            "display.monitors" => {
                ddc::look();
                Ok(ddc::list())
            }
            "display.monitor" => ddc::set(Some(text(0)), number(1)),
            "displays.list" => Ok(self.displays()?.view()),
            "displays.try" => self.displays()?.try_out(args.first().unwrap_or(&Value::Null)),
            "displays.keep" => self.displays()?.keep(),
            "displays.back" => self.displays()?.go_back(),
            "pointer.list" => pointer::connected(),
            "pointer.set" => session::set_pointer(pointer::Pointer::read(args.first().unwrap_or(&Value::Null))?),
            "keyboard.state" => keyboard::state(),
            "keyboard.list" => keyboard::list(),
            "keyboard.set" => keyboard::set(args.first().unwrap_or(&Value::Null)),
            "keyboard.try" => keyboard::try_out(args.first().unwrap_or(&Value::Null)),
            "keyboard.english" => keyboard::english(),
            "keyboard.keep" => keyboard::keep(),
            "keyboard.back" => keyboard::back(),
            "keyboard.listen" => keyboard::listen(text(0)),
            "keyboard.switch" => keyboard::switch(args.first().and_then(Value::as_u64).map(|to| to as usize)),
            "idle.set" => {
                // Without a password there is nothing that a lock could protect.
                let times = |at: usize| {
                    let seconds = |key: &str| args.get(at).and_then(|times| times[key].as_u64());
                    Times { off: seconds("off").unwrap_or(0), lock: seconds("lock").filter(|_| owner::is_installed()), sleep: seconds("sleep").unwrap_or(0), saver: seconds("saver").unwrap_or(0) }
                };
                self.idle.get().ok_or("The displays cannot turn off automatically here")?.set([times(0), times(1)])
            }
            "buttons.list" => Ok(buttons::connected()),
            "buttons.set" => buttons::set(text(0), text(1)),
            "scan.list" => scanning::list(),
            "scan.start" => scanning::start(text(0), args.get(1).unwrap_or(&Value::Null), |step| self.browser.event("scan", &step)),
            "scan.stop" => scanning::stop(),
            "scan.waiting" => scanning::waiting(),
            "scan.save" => scanning::save(args.first().and_then(Value::as_str)),
            "scan.forget" => scanning::forget(),
            "sound.volume" => sound::set_volume(number(0)),
            "sound.list" => sound::list(),
            _ if name.starts_with("sound-check.") => self.changed(sound_check::call(name, args)),
            "sound.use" => self.changed(sound::choose(text(0))),
            "sound.input" => sound::set_input(number(0)),
            "sound.apps" => mixer::list(),
            "sound.app" => mixer::set(number(0), number(1)),
            _ if name.starts_with("family.") => family::call(name, args),
            _ if name.starts_with("access.") => access::call(name, args),
            _ if name.starts_with("people.") => accounts::call(name, args),
            _ if name.starts_with("speech.") => speech::call(name, args),
            _ if name.starts_with("time.") => clock::call(name, args),
            _ if name.starts_with("region.") => region::call(name, args),

            _ if name.starts_with("net.") => network::call(name, args, |step| self.browser.event("network", &step)),
            _ if name.starts_with("print.") => printing::call(name, args),
            "safety.state" => Ok(safety::state()),
            "safety.fingerprint" => safety::fingerprint(text(0)),
            "safety.origin" => safety::origin(text(0)),
            "safety.scan" => safety::scan(text(0)),
            "remote.state" => Ok(remote::state()),
            "remote.start" => remote::start(args.first().unwrap_or(&Value::Null)),
            "remote.stop" => remote::stop(),
            "remote.begin" => Ok(remote::begin()),
            "uses.now" => Ok(uses::now()),
            "files.reach" => app_files::list(),
            "files.set-reach" => app_files::set(text(0), text(1), text(2), args.get(3).unwrap_or(&Value::Null)),
            "rights.of" => app_rights::of(text(0), text(1)),
            "rights.set" => app_rights::set(text(0), text(1), text(2), args.get(3).unwrap_or(&Value::Null)),
            "storage.look" => storage::look(),
            // The user asked for it in Settings, with 7 to 365 days.
            "storage.tidy" => match number(0) {
                days @ 7..=365 => run::run("date", &["--date", &format!("{days} days ago"), "+%Y-%m-%d"], 5).map(|day| files::empty_before(day.trim(), days).into()),
                _ => Err("Unknown request".into()),
            },
            "storage.twins" => storage::twins(|step| self.browser.event("storage", &step)),
            "storage.stop" => {
                storage::stop();
                Ok(Value::Null)
            }
            "storage.disks" => disk_tools::list(),
            "storage.work" => disk_tools::work(text(0), args.get(1).unwrap_or(&Value::Null), |step| self.browser.event("disk", &step)),
            "battery.list" => Ok(battery::list()),
            "startup.list" => Ok(startup::list()),
            "startup.change" => startup::change(text(0), args.get(1).unwrap_or(&Value::Null)),
            "startup.begin" => Ok(startup::begin()),
            "computer.fit" => fit::look(),
            "computer.state" => warden::state(),
            "computer.ask" => warden::call(text(0), args.get(1).unwrap_or(&Value::Null), |step| self.browser.event("computer", &step)),

            "key-light.set" => key_light::set(number(0)),
            "wifi.on" => self.changed(device::set_wifi(flag(0))),
            "wifi.list" => device::list_networks(flag(0)),
            "wifi.join" => self.changed(device::join_network(text(0), text(1))),
            "wifi.leave" => self.changed(device::leave_network(text(0))),
            "wifi.forget" => self.changed(device::forget_network(text(0))),
            "radios.set" => self.changed(radios::set(args.first().unwrap_or(&Value::Null))),
            "bluetooth.on" => self.changed(device::set_bluetooth(flag(0))),
            "bluetooth.list" => device::list_devices(flag(0)),
            "bluetooth.use" => device::use_device(text(0), text(1), |about| self.browser.event("pairing", &about)),
            "bluetooth.answer" => pairing::answer(text(0), args.get(1).and_then(Value::as_str)),

            "install.disks" => {
                disks::make_way();
                owner::disks()
            }
            "install.key" => owner::install_key(),
            "install.start" => {
                disks::make_way();
                owner::install(args.first().unwrap_or(&Value::Null), |step| self.browser.event("install", &step))
            }
            "install.look" => {
                disks::make_way();
                owner::ask_installer("look", args.first())
            }
            "install.inside" => owner::ask_installer("inside", args.first()),
            "install.size" => owner::ask_installer("size", args.first()),
            "install.room" => owner::ask_installer("room", args.first()),
            "install.back" => {
                disks::make_way();
                owner::ask_installer("back", args.first())
            }
            "install.skip" => owner::skip_updates(),
            "install.watch" => owner::watch_install(|step| self.browser.event("install", &step)),
            "windows-old.state" => owner::old_windows("windows", None),
            "windows-old.open" => owner::old_windows("windows-open", args.first()),
            "windows-old.compare" => owner::old_windows("windows-compare", args.first()),
            "windows-old.erase" => owner::old_windows("windows-erase", args.first()),
            "windows-old.back" => owner::old_windows("windows-back", args.first()),
            "account.state" => owner::account(),
            "account.password" => owner::change_password(text(0), text(1)),
            "account.pin" => owner::set_pin(text(0), text(1)),
            "account.noPin" => owner::remove_pin(),
            "account.recover" => owner::recover(text(0), text(1)),
            "account.newKey" => owner::new_key(),
            "account.useKey" => owner::use_key(text(0), text(1)),
            "drivers.list" => driver_calls::list(),
            "drivers.find" => driver_calls::find(),
            "drivers.work" => driver_calls::work(),
            "drivers.fix" => driver_calls::fix(args.first().unwrap_or(&Value::Null)),
            "drivers.automatic" => driver_calls::set_automatic(flag(0)),
            "drivers.code" => driver_calls::new_code(),
            "drivers.firmware" => driver_calls::firmware(text(0)),
            "updates.state" => owner::updates(),
            "updates.start" => owner::update(),
            "updates.wait" => owner::wait_with_updates(text(0)),
            "updates.set" => owner::set_updates(text(0), flag(1)),
            "report.trouble" => report::trouble(),
            "report.make" => report::make(text(0), number(1)),
            "base.state" => owner::base(""),
            "base.change" => owner::base(text(0)),
            "updates.news" => owner::news(),
            "updates.back" => owner::go_back(text(0), text(1)),

            "files.list" => files::list(text(0), flag(1)),
            "files.about" => facts::about(args.first().unwrap_or(&Value::Null)),
            "files.size" => facts::size(text(0)),
            "files.space" => facts::space(text(0)),
            "files.page" => glance::page(text(0), number(1)),
            "files.words" => glance::words(text(0)),
            "files.font" => glance::font(text(0)),
            "files.thumb" => thumbs::thumb(text(0), flag(1)),
            "files.history" => history::list(),
            "files.opened" => history::opened(text(0)),
            "files.forget" => history::forget(),
            "search.start" => search::start(number(0), args.get(1).unwrap_or(&Value::Null), &|value| self.browser.event("search", &value)),
            "search.stop" => search::stop(number(0)),
            "backup.state" => Ok(backup::state()),
            "backup.found" => backup::found(text(0)),
            "backup.times" => backup::times(text(0), text(1), text(2)),
            "backup.start" => backup::start(text(0), text(1), text(2)),
            "backup.now" => backup::now_please(),
            "backup.stop" => backup::stop(),
            "backup.set" => backup::set(text(0), args.get(1).unwrap_or(&Value::Null)),
            "backup.leave" => backup::leave(),
            "backup.look" => backup::look(),
            "backup.bring" => backup::bring(text(0), text(1), text(2), number(3), flag(4), flag(5)),
            "backup.appsDone" => backup::forget_apps(),
            "reset.state" => owner::reset_state(),
            "reset.ask" => owner::reset(text(0), text(1)),
            "past.state" => past::state(),
            "past.set" => past::set(flag(0)),
            "past.keep" => past::keep(),
            "past.forget" => past::forget(text(0)),
            "past.of" => past::of(text(0)),
            "past.list" => past::list(number(0), text(1)),
            "past.look" => past::look(number(0), text(1)),
            "past.restore" => past::restore(number(0), text(1), text(2)),
            "files.collect" => files::collect(text(0), text(1)),
            "files.text" => files::read_text(text(0)),
            "files.picture" => files::read_picture(text(0)),
            "files.path" => files::full_path(text(0)).map(Value::from),
            "files.folder" => files::make_folder(text(0), text(1)),
            "files.new" => fresh::make(text(0), text(1), text(2)),
            "files.templates" => fresh::list(),
            "files.templatesFolder" => fresh::folder(),
            "files.fromTemplate" => fresh::from_template(text(0), text(1)),
            "files.rename" => files::rename(text(0), text(1)),
            "files.duplicate" => files::duplicate(text(0)),
            "files.copy" => files::copy(text(0), text(1)),
            "files.move" => files::move_into(text(0), text(1), text(2)),
            "files.plan" => transfer::plan(args.first().unwrap_or(&Value::Null), &|value| self.browser.event("transfer", &value)),
            "files.transfer" => transfer::run(args.first().unwrap_or(&Value::Null), &|value| self.browser.event("transfer", &value)),
            "files.pause" => transfer::pause(number(0), flag(1)),
            "files.stop" => transfer::stop(number(0)),
            "files.same" => transfer::same(text(0), text(1)),
            "files.copyPaths" => paste::copy_paths(args.first().unwrap_or(&Value::Null)),
            "files.toClipboard" => paste::copy_files(args.first().unwrap_or(&Value::Null), flag(1)),
            "files.fromClipboard" => paste::look(),
            "files.paste" => paste::make(text(0)),
            "files.turn" => picture_work::turn(text(0), text(1)),
            "files.convert" => picture_work::convert(text(0), text(1), text(2)),
            "files.pdf" => picture_work::make_pdf(args.first().unwrap_or(&Value::Null), text(1)),
            "files.terminal" => apps::terminal_in(text(0)),
            "files.measure" => properties::measure(number(0), args.get(1).unwrap_or(&Value::Null), &|value| self.browser.event("measured", &value)),
            "files.sums" => properties::sums(number(0), text(1), &|value| self.browser.event("measured", &value)),
            "files.properties" => properties::about(text(0)),
            "files.media" => properties::media(text(0)),
            "files.comment" => properties::set_comment(text(0), text(1)),
            "files.readOnly" => properties::set_read_only(text(0), text(1) == "on"),
            "files.rights" => properties::set_rights(text(0), text(1)),
            "files.spreadRights" => properties::spread_rights(text(0)),
            "files.tags" => tags::set(text(0), args.get(1).unwrap_or(&Value::Null)),
            "tags.list" => Ok(tags::list()),
            "tags.save" => tags::save(text(0), text(1), text(2)),
            "tags.remove" => tags::remove(text(0)),
            "files.look" => looks::set(text(0), text(1)),
            "looks.keep" => looks::keep(text(0)),
            "files.trash" => files::throw_away(text(0)),
            "files.trashed" => files::list_trash(),
            "files.putBack" => files::put_back(text(0), args.get(1).and_then(Value::as_u64)),
            "files.erase" => files::erase(text(0)),
            "files.eraseTrashed" => files::erase_trashed(text(0), args.get(1).and_then(Value::as_u64)),
            "files.emptyTrash" => files::empty_trash(),
            "files.open" => defaults::open(text(0), text(1)),
            "files.alias" => alias::make(text(0), text(1)),
            "files.launcher" => alias::make_launcher(text(0), text(1), text(2)),

            _ if name.starts_with("vault.") => vault::call(name, args),
            _ if name.starts_with("applock.") => app_lock::call(name, args),
            "recent.clear" => recent::clear(),

            "defaults.list" => defaults::list(),
            "defaults.apps" => defaults::apps(text(0)),
            "defaults.every" => defaults::every(),
            "defaults.search" => defaults::search(text(0)),
            "defaults.set" => defaults::set(text(0), text(1)),

            "office.status" => office::status(),
            "office.open" => office::launch(text(0), args.get(1).and_then(Value::as_str)),
            "office.recent" => office::recent(),
            "office.place" => session::set_document_place(office_place::read(args)?),

            "text.open" => text::open(text(0)),
            "text.save" => text::save(text(0), text(1), text(2)),
            "drag.ready" => drag::ready(&self.browser, args.first().unwrap_or(&Value::Null)),
            "drag.again" => hand::again(if flag(0) { 1.0 } else { -1.0 }),
            "drag.let" => hand::let_go(),
            "windows.nudge" => hand::nudge(),
            "drag.dropped" => drag::dropped(&self.browser, number(0)),
            "drag.take" => drag::take(number(0), text(1)),
            "drag.write" => drag::write(text(0), text(1), text(2)),
            "text.create" => text::create(text(0), text(1), text(2)),
            "text.keep" => text::keep(number(0), args.get(1).unwrap_or(&Value::Null)),
            "text.kept" => text::kept(),
            "text.forget" => text::forget(number(0)),

            "disks.list" => Ok(disks::list()),
            "disks.open" => disks::open(number(0)),
            "disks.unlock" => disks::unlock(number(0), text(1)),
            "disks.eject" => {
                backup::let_go(number(0));
                disks::eject(number(0))
            }
            "disks.image" => disks::open_image(text(0)),
            "disks.rename" => disks::rename(number(0), text(1)),

            "servers.list" => Ok(servers::list()),
            "servers.look" => Ok(servers::look_around()),
            "servers.connect" => servers::connect(args.first().unwrap_or(&Value::Null)),
            "servers.change" => servers::change_saved(number(0), args.get(1).unwrap_or(&Value::Null)),
            "servers.forget" => servers::forget(number(0)),
            "servers.get" => servers::get(&|value| self.browser.event("servers", &value)),
            "servers.signIn" => servers::sign_in(text(0), &|value| self.browser.event("servers", &value)),
            "servers.stop" => Ok(servers::stop()),

            "web.fetch" => web::fetch(text(0), args.get(1).unwrap_or(&Value::Null)),
            "web.open" => apps::open_page(text(0)),
            "web.swipe" => engine::set_swipe(flag(0)).map(|()| Value::Null).map_err(|error| error.to_string()),
            "web.launch" => web_apps::open(text(0), text(1), text(2)),
            "web.weigh" => web_apps::weigh(text(0)),
            "web.remove" => icons::forget(text(0)).and_then(|()| web_apps::remove(text(0))),
            "icons.keep" => icons::keep(text(0), args.get(1).unwrap_or(&Value::Null)),
            "icons.read" => icons::read(text(0)),

            "mail.accounts" | "mail.boxes" | "mail.list" | "mail.read" | "mail.picture"
            | "mail.save" | "mail.mark" | "mail.move" | "mail.erase" | "mail.draft" | "mail.send" | "mail.label" | "mail.folder"
            | "mail.empty" | "mail.source" | "mail.thread" | "mail.back" => {
                mail::call(name, args.first().unwrap_or(&Value::Null))
            }
            _ if name.starts_with("online.") => online::call(name, args.first().unwrap_or(&Value::Null)),
            _ if name.starts_with("phone.") => phone::call(name, args.first().unwrap_or(&Value::Null)),

            "archives.open" | "archives.list" | "archives.find" | "archives.names" | "archives.close" | "archives.extract" | "archives.look"
            | "archives.make" | "archives.stop" | "archives.rar" | "archives.getRar" | "archives.rarKey" => {
                archives::call(name, args, &|value| self.browser.event("archive", &value))
            }

            "apps.list" => apps::list(),
            "apps.launch" => apps::launch(text(0)),
            "apps.menu" => app_menu::read(text(0), text(1)),
            "apps.act" => app_menu::act(text(0), text(1)),
            "apps.install" => apps::install(text(0), progress),
            "apps.weigh" => apps::weigh(text(0)),
            "apps.remove" => apps::remove(text(0), flag(1)),
            "apps.update" => apps::update(text(0), progress),
            "store.plan" => store::plan(text(0)),
            "store.free" => store::free(),
            "store.details" => store::details(args.first().unwrap_or(&Value::Null)),
            "store.news" => store::news(),
            "store.catalogue" => store::catalogue(flag(0)),
            "store.bundle" => store::install_bundle(text(0), progress),
            "store.bundles" => store::bundles(),
            "apps.automatic" => app_updates::set(flag(0)),
            "apps.updated" => Ok(app_updates::state()),
            "apps.end" => apps::end(text(0)),

            "player.show" => player::show(),
            "player.queue" => player::queue(args.first().unwrap_or(&Value::Null), number(1), flag(2), args.get(3).unwrap_or(&Value::Null)),
            "player.repeat" => player::repeat(text(0)),
            "player.add" => player::add(args.first().unwrap_or(&Value::Null), flag(1)),
            "player.list" => player::change_list(text(0), number(1), number(2)),
            "player.run" => player::act(text(0)),
            "player.seek" => player::seek(args.first().and_then(Value::as_f64).unwrap_or(f64::NAN)),
            "player.volume" => player::volume(number(0)),
            "player.state" => Ok(player::state()),
            "playing.act" => playing::act(text(0)),

            "clean.look" => cleaner::look(),
            "clean.start" => cleaner::clean(args.first().unwrap_or(&Value::Null)),

            _ if name.starts_with("rest.") => rest::call(name, args),
            "processes.list" => processes::list(),
            "activity.look" => activity::look(),
            "activity.done" => activity::done(),
            "processes.end" => processes::end(number(0), number(1), flag(2)),
            "monitor.sources" => monitor::sources(),
            "monitor.set" => monitor::set(args.first().unwrap_or(&Value::Null)),

            "wine.status" => wine::status(),
            "wine.setup" => wine::setup(progress),
            "wine.look" => wine::look(text(0)),
            "wine.run" => wine::run_file(text(0), flag(1)),
            "wine.list" => wine::list(),
            "wine.search" => windows_store::search(text(0)),
            "wine.show" => windows_store::show(text(0)),
            "wine.versions" => windows_store::versions(args.first().unwrap_or(&Value::Null)),
            "wine.get" => windows_store::get(text(0), text(1), progress),
            "wine.launch" => wine::launch(text(0)),
            "wine.open" => wine::open(text(0), text(1)),
            "wine.stop" => wine::stop(text(0)),
            "wine.weigh" => wine::weigh(text(0)),
            "wine.remove" => wine::remove(text(0), flag(1), flag(2)),

            "android.status" => android::status(),
            "android.setup" => android::setup(flag(0), progress),
            "android.delete" => android::delete(),
            "android.look" => android::look(text(0)),
            "android.install" => android::install(text(0)),
            "android.list" => android::list(),
            "android.launch" => android::launch(text(0)),
            "android.link" => android::open_link(text(0)),
            "android.remove" => android::remove(text(0)),
            "android.play" => android::show_in_play(text(0)),
            "android.fdroid" => android::add_fdroid(),
            "android.number" => android::number(),
            "android.stop" => android::stop(),

            "windows.list" => Ok(self.windows()?.list()),
            "windows.act" => self.windows()?.act(number(0) as u32, text(1)).map(|()| Value::Null),
            "windows.zone" => placing::zone(self.windows()?, number(0) as u32),
            "windows.zones" => placing::all(self.windows()?),
            "windows.place" => self.moved(placing::place(self.windows()?, number(0) as u32, text(1))),
            "text.replace" => replace::set(args.first().unwrap_or(&Value::Null), args.get(1).unwrap_or(&Value::Null)),
            "text.words" => correct::file(text(0)).map(Value::from),
            _ if name.starts_with("spell.") => spelling::call(name, args),
            "word.look" => lookup::look(text(0)),
            "clipboard.keep" => clipboard::keep(flag(0)),
            "clipboard.list" => clipboard::list(),
            "clipboard.paste" => clipboard::paste(number(0) as u32, self.target(number(1)), flag(2)),
            "clipboard.put" => phone::clipboard::put(text(0)).map(|()| Value::Null),
            "clipboard.write" => clipboard::write(text(0), self.windows()?, number(1) as u32),
            "clipboard.plain" => clipboard::paste_plain(self.target(number(0))),
            "clipboard.pin" => clipboard::pin(number(0) as u32, flag(1)),
            "clipboard.remove" => clipboard::remove(number(0) as u32),
            "clipboard.clear" => clipboard::clear(),
            "windows.press" => Windows::press(text(0)).map(|()| Value::Null),
            "windows.fit" => {
                self.windows()?.fit();
                Ok(Value::Null)
            }
            "windows.front" => {
                self.windows()?.front();
                Ok(Value::Null)
            }
            "windows.pictures" => Ok(window_pictures::list(args.first().unwrap_or(&Value::Null))),
            "windows.places" => Ok(window_pictures::places(args.first().unwrap_or(&Value::Null))),
            "windows.spots" => windows::spots(flag(0), args.get(1).unwrap_or(&Value::Null)).map(|()| Value::Null),
            "windows.renew" => {
                window_pictures::renew();
                Ok(Value::Null)
            }
            "windows.pictured" => {
                window_pictures::allow(args.first().unwrap_or(&Value::Null));
                Ok(Value::Null)
            }
            "windows.desktop" if flag(0) => {
                self.windows()?.clear();
                Ok(Value::Null)
            }
            "windows.desktop" => Ok(self.windows()?.uncover()),
            "windows.back" | "windows.beside" => {
                let order: Vec<u32> = args.first().and_then(Value::as_array).into_iter().flatten()
                    .filter_map(|id| id.as_u64().map(|id| id as u32)).collect();
                if name == "windows.beside" {
                    return placing::beside(self.windows()?, &order, flag(1));
                }
                self.windows()?.back(&order, flag(1));
                Ok(Value::Null)
            }
            // The edges of the display where a full screen app hides the menu bar and the dock.
            "windows.edges" => {
                let sides: Vec<&str> = [(flag(0), "top"), (flag(1), "bottom")].into_iter().filter_map(|(on, side)| on.then_some(side)).collect();
                let request = json!({ "do": "edges", "sides": sides, "wait": number(2), "deep": number(3), "display": self.display_names().first() });
                if sides.is_empty() {
                    overlay::send_if_running(&request);
                } else {
                    overlay::send(&request, &[])?;
                }
                Ok(Value::Null)
            }
            _ => Err(format!("Unknown request: {name}")),
        }
    }

    fn changed(&self, result: Answer<Value>) -> Answer<Value> {
        self.tell_status();
        result
    }

    /// The window of a real app that something goes into. Without one it is for the page.
    fn target(&self, window: u64) -> Option<(&Windows, u32)> {
        self.windows.get().filter(|_| window != 0).map(|windows| (windows, window as u32))
    }

    /// The computer slept. The displays were often turned off before that, and opening the lid or the
    /// key that woke it is no sign of life for the compositor: they would stay black.
    fn woke(&self) {
        if let Some(idle) = self.idle.get().filter(|_| owner::is_shown()) {
            idle.wake();
        }
        online::woke();
    }

    /// The compositor does not tell whether a window stays on top.
    fn moved(&self, result: Answer<Value>) -> Answer<Value> {
        if let Some(windows) = self.windows.get() {
            self.browser.event("windows", &windows.list());
        }
        result
    }
}

/// What the timers of idle.rs need.
struct Room(Arc<System>);

impl idle::Room for Room {
    fn is_shown(&self) -> bool {
        owner::is_shown()
    }

    fn on_battery(&self) -> bool {
        device::battery()["state"] == "Discharging"
    }

    fn is_watching(&self) -> bool {
        // Nobody watches it behind the lock.
        if owner::is_locked() {
            return false;
        }
        let list = self.0.windows().map(Windows::list).unwrap_or_default();
        let is_full = |window: &Value| window["active"] == true && window["full"] == true;
        list.as_array().is_some_and(|list| list.iter().any(is_full)) && sound::is_playing()
    }

    fn is_playing(&self) -> bool {
        sound::is_playing()
    }

    fn paint(&self, black: bool) {
        self.0.browser.event("black", &black.into());
    }

    fn save(&self, on: bool) {
        self.0.browser.event("saver", &(on && !owner::is_locked()).into());
    }

    fn power(&self, on: bool) {
        if let Some(displays) = &self.0.displays {
            displays.sleep(!on);
        }
        monitor::pause(!on);
        online::pause(!on);
    }

    fn lock(&self) {
        if owner::is_locked() {
            return;
        }
        if let Err(reason) = owner::lock() {
            eprintln!("The screen was not locked: {reason}");
        }
    }

    fn sleep(&self) {
        if let Err(reason) = device::power("sleep") {
            eprintln!("The computer did not sleep: {reason}");
        }
    }
}

/// Shows what the page has drawn above all windows. The picture comes as text in "data".
fn show_card(card: &Value, displays: &[String]) -> Answer<Value> {
    let mut card = card.clone();
    let picture = card["data"].take().as_str().and_then(capture::decode).ok_or("This is not a picture")?;
    let parts = card.as_object_mut().ok_or("This is not a picture")?;
    parts.remove("data");
    // Only the bridge says which file a card stands for.
    parts.remove("file");
    parts.insert("do".into(), "card".into());
    // On the display with the menu bar.
    if let Some(main) = displays.first() {
        parts.entry("display").or_insert(main.as_str().into());
    }
    overlay::send(&card, &picture).map(|()| Value::Null)
}

/// With a password the screen is locked before the computer sleeps, not after.
fn sleep() -> Answer<Value> {
    if owner::is_installed() {
        owner::lock_for_sleep()?;
    }
    vault::close_for_lock();
    device::power("sleep")
}

/// The power button, when Settings gave it something else to do than turning the computer off.
fn press_power(system: &System) {
    match buttons::power_button() {
        PowerButton::Off => {}
        // On a locked screen nobody can answer.
        PowerButton::Ask if !owner::is_locked() => system.browser.event("key", &"power".into()),
        PowerButton::Ask | PowerButton::Sleep => {
            if let Err(reason) = sleep() {
                notices::say("This computer cannot sleep", &reason);
            }
        }
    }
}

/// Apps that D-Bus or systemd start later have to find the display too.
fn share_display() {
    let names = ["WAYLAND_DISPLAY", "DISPLAY", "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "XCURSOR_THEME", "GTK_USE_PORTAL", "QT_QPA_PLATFORMTHEME"];
    let _ = Command::new("dbus-update-activation-environment").arg("--systemd").args(names).args(region::KINDS).arg("LOCPATH").stderr(Stdio::null()).status();
    // What answers the apps loses its display with the desktop before this one. The bus has asked for
    // a new one in vain then, and for 25 seconds it does not ask again, while every app waits. So
    // they are started here. This needs no waiting: the bus keeps the questions until they are there.
    let services = ["xdg-desktop-portal-gtk.service", "xdg-desktop-portal-wlr.service", "xdg-desktop-portal.service"];
    let _ = Command::new("systemctl").args(["--user", "--no-block", "restart"]).args(services).stderr(Stdio::null()).status();
}

/// Tells the page about the battery now and then, and about networks as soon as they change.
fn watch(system: &Arc<System>) {
    let slow = Arc::clone(system);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(30));
        slow.tell_status();
    });
    let networks = Arc::clone(system);
    std::thread::spawn(move || loop {
        let child = Command::new("nmcli").arg("monitor").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
        if let Ok(mut child) = child {
            if let Some(output) = child.stdout.take() {
                for _ in BufReader::new(output).lines().map_while(Result::ok) {
                    networks.tell_status();
                }
            }
            let _ = child.wait();
        }
        std::thread::sleep(Duration::from_secs(10));
    });
}

/// Every thread would get a pool of memory of its own, and a pool keeps what was used in it once.
/// With two pools, and large pieces given back at once, a bridge that did much stays small.
fn keep_little() {
    #[cfg(target_env = "gnu")]
    unsafe {
        const M_TRIM_THRESHOLD: libc::c_int = -1;
        const M_ARENA_MAX: libc::c_int = -8;
        libc::mallopt(M_ARENA_MAX, 2);
        libc::mallopt(M_TRIM_THRESHOLD, 128 * 1024);
    }
}

fn main() {
    keep_little();
    let mut args = std::env::args_os().skip(1);
    if std::env::args().nth(1).as_deref() == Some("--key") {
        let sent = session::send_key(&std::env::args().nth(2).unwrap_or_default());
        exit(sent.is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--play") {
        crash::watch("player");
        if let Err(reason) = player::main(&std::env::args().skip(2).collect::<Vec<_>>()) {
            eprintln!("Nothing plays: {reason}");
            exit(1);
        }
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--within") {
        let Err(reason) = app_files::within::main(&std::env::args_os().skip(2).collect::<Vec<_>>());
        eprintln!("The app did not start: {reason}");
        exit(1);
    }
    if std::env::args().nth(1).as_deref() == Some("--prepare") {
        let has_look = access::prepare();
        let prepared = keyboard::prepare();
        if let Err(reason) = &prepared {
            eprintln!("The keyboard of the image is used: {reason}");
        }
        exit((prepared.is_err() && !has_look).into());
    }
    if std::env::args().nth(1).as_deref() == Some("--keymap") {
        exit(xkb::main(&std::env::args().skip(2).collect::<Vec<_>>()).is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--labels") {
        exit(screen_keyboard::main().is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--share-screen") {
        exit(sharing::ask().is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--picker") {
        return picker::service::main();
    }
    if std::env::args().nth(1).is_some_and(|arg| arg.starts_with("--open")) {
        exit(handover::send(&std::env::args().skip(1).collect::<Vec<_>>()).is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some(handover::EXTENSION) {
        exit(handover::pass_link().is_err().into());
    }
    if std::env::args().nth(1).as_deref() == Some("--reader") {
        return reader::main();
    }
    if std::env::args().nth(1).as_deref() == Some("--mail") {
        crash::watch("mail");
        return mail::service::main();
    }
    if std::env::args().nth(1).as_deref() == Some("--phone") {
        crash::watch("phone");
        return phone::service::main();
    }
    let (Some(page), Some(program)) = (args.next().and_then(|page| page.into_string().ok()), args.next()) else {
        eprintln!("Use: universal-os-bridge <page> <browser> [options]");
        exit(2);
    };
    crash::watch("desktop");
    // First of all, because everything below takes time, and until then the screen is empty.
    curtain::close();
    region::prepare();
    files::prepare();
    backup::settle();
    save_places::prepare();
    network::for_this_program();
    printing::prepare();
    archives::prepare();
    engine::prepare();
    frames::prepare();
    owner::prepare();
    if !owner::is_locked() {
        secrets::move_old();
    }
    std::thread::spawn(secrets::service::listen);
    share_display();
    std::thread::spawn(app_files::prepare);
    std::thread::spawn(code_editor::prepare_all);
    // Before the browser, so the desktop opens with the right size on the right display.
    let displays = match Displays::connect() {
        Ok(displays) => {
            displays.settle();
            Some(displays)
        }
        Err(error) => {
            eprintln!("The displays are not known: {error}");
            None
        }
    };

    run::catch_apps(rest::scopes::catch);
    let options: Vec<_> = args.collect();
    profile::prepare(&options);
    let (browser, mut child, answers) = match Browser::start(page, program, options.clone()) {
        Ok(parts) => parts,
        Err(error) => {
            eprintln!("The browser did not start: {error}");
            exit(1);
        }
    };
    let desktop = child.id();
    std::thread::spawn(move || rest::full::keep_open(desktop));
    let system = Arc::new(System { browser, windows: OnceLock::new(), displays, idle: OnceLock::new() });
    let later = Arc::clone(&system);
    lock::on_later(move || later.browser.event("key", &"alarm-later".into()));
    if let Some(displays) = &system.displays {
        let system = Arc::clone(&system);
        displays.listen(move |view| {
            rest::air();
            system.browser.event("displays", &view);
        });
    }
    {
        // Monitors answer slowly, and nothing waits for them.
        let system = Arc::clone(&system);
        std::thread::spawn(move || {
            ddc::look();
            system.tell_status();
        });
    }
    match Idle::connect(Room(Arc::clone(&system))) {
        Ok(idle) => drop(system.idle.set(idle)),
        Err(error) => eprintln!("The displays do not turn off by themselves: {error}"),
    }

    // Connected before the browser has a window, so the first window is known to be the shell.
    match Windows::connect() {
        Ok(windows) => {
            let _ = system.windows.set(windows);
            let (system, pictured) = (Arc::clone(&system), Arc::clone(&system));
            std::thread::spawn(move || {
                let windows = system.windows.get().expect("it was set above");
                windows.listen(|list| {
                    // Before the page, because the user is there already.
                    rest::seen(&list);
                    window_pictures::seen(windows);
                    system.browser.event("windows", &list);
                });
            });
            std::thread::spawn(move || {
                let windows = pictured.windows.get().expect("it was set above");
                window_pictures::keep(windows, || pictured.idle.get().is_some_and(|idle| idle.is_resting()));
            });
        }
        Err(error) => eprintln!("The windows of apps are not known: {error}"),
    }
    watch(&system);
    std::thread::spawn(move || profile::watch(&options));
    let news = Arc::clone(&system);
    apps::listen(move || news.browser.event("apps", &json!({ "changed": true })));
    let news = Arc::clone(&system);
    owner::listen(move |locked| {
        rest::look_away();
        if locked {
            passwords::close();
            overlay::clear();
            vault::screen_locked();
        }
        news.browser.event("locked", &locked.into());
        if !locked {
            std::thread::spawn(secrets::move_old);
        }
    });
    let news = Arc::clone(&system);
    clipboard::listen(move || news.browser.event("clipboard", &Value::Null));
    let news = Arc::clone(&system);
    replace::listen(move |word| news.browser.event("word", &word.into()));
    let news = Arc::clone(&system);
    overlay::listen(move |value| news.browser.event("card", &value));
    let news = Arc::clone(&system);
    capture::listen(move |value| news.browser.event("recorded", &value));
    let news = Arc::clone(&system);
    std::thread::spawn(move || notices::listen(move |event, value| news.browser.event(event, &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || picker::service::listen(move |event, value| news.browser.event(event, &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || vault::prepare(move |value| news.browser.event("vault", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || disks::listen(move |value| news.browser.event("disks", &value)));
    std::thread::spawn(servers::start);
    let news = Arc::clone(&system);
    std::thread::spawn(move || moving::listen(|value| news.browser.event("move", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || wine::listen(|value| news.browser.event("wine", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || rest::keep(move |value| news.browser.event("rest", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || rest::full::listen(move |app| news.browser.event("full", &app.into())));
    let news = Arc::clone(&system);
    std::thread::spawn(move || rest::full::warn(move |app, bytes| news.browser.event("tight", &json!({ "app": app, "memory": bytes }))));
    let news = Arc::clone(&system);
    monitor::listen(move |value| news.browser.event("monitor", &value));
    // Data of web apps that were removed while the Browser was open.
    std::thread::spawn(web_apps::clear);
    let news = Arc::clone(&system);
    std::thread::spawn(move || app_updates::keep_new(|value| news.browser.event("updated", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || backup::keep(move |value| news.browser.event("backup", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || player::listen(|value| news.browser.event("player", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || playing::listen(|value| news.browser.event("playing", &value)));
    let news = Arc::clone(&system);
    let screen = Arc::clone(&system);
    remote::listen(move |value| screen.browser.event("remote", &value));
    std::thread::spawn(move || uses::listen(|value| news.browser.event("uses", &value)));
    let letters = Arc::clone(&system);
    std::thread::spawn(move || {
        mail::listen(|value| match value.get("online") {
            Some(news) => letters.browser.event("online", news),
            None => letters.browser.event("mail", &value),
        });
    });
    std::thread::spawn(online::keep);
    let devices = Arc::clone(&system);
    std::thread::spawn(move || phone::listen(|value| devices.browser.event("phone", &value)));
    let news = Arc::clone(&system);
    std::thread::spawn(move || {
        let windows = Arc::clone(&news);
        // Where windows are not known, Android stays, because one of its apps could be open.
        let has_window = move || {
            let list = windows.windows().map(Windows::list).unwrap_or(Value::Null);
            list.as_array().is_none_or(|list| list.iter().any(|window| android::is_window(window["app"].as_str().unwrap_or_default())))
        };
        android::listen(has_window, |value| news.browser.event("android", &value));
    });
    access::start();
    let news = Arc::clone(&system);
    screen_keyboard::start(move || news.browser.event("screen-keyboard", &Value::Null));
    let news = Arc::clone(&system);
    keyboard::start(move |event, value| news.browser.event(event, &value));
    radios::take_keys();
    let keys = Arc::clone(&system);
    std::thread::spawn(move || {
        let tell = |name: &str| {
            if name == "power" {
                press_power(&keys);
            } else if name == "lock" && owner::is_installed() {
                // Without the page, which could hang.
                if let Err(reason) = owner::lock() {
                    notices::say("The screen was not locked", &reason);
                }
            } else if placing::heard(name) {
                // Somebody waits for it.
            } else if let Some(app) = name.strip_prefix("wake-").filter(|app| !app.is_empty()) {
                rest::wake(app);
            } else if name == player::HELLO {
                player::hello();
            } else if key_light::act(name) || radios::kernel_did(name) {
                keys.tell_status();
            } else if let Some(what) = playing::key(name) {
                // On a locked screen too. Without anything that plays, the key does nothing.
                std::thread::spawn(move || playing::act(what));
            } else if access::act(name) || keyboard::act(name, owner::is_locked()) {
                // Done already, without the page.
            } else if let Some(filming) = name.strip_prefix("sharing-") {
                keys.browser.event("sharing", &(filming == "on").into());
            } else if owner::key_works(name) {
                keys.browser.event("key", &name.into());
                if matches!(name, "next-app" | "last-app") {
                    keyboard::follow_switch();
                }
            }
        };
        if let Err(error) = session::listen_for_keys(tell) {
            eprintln!("Keys for all apps do not work: {error}");
        }
    });

    let guest = Arc::clone(&system);
    std::thread::spawn(move || {
        if let Err(error) = handover::listen(|value| guest.browser.event("open", &value)) {
            eprintln!("Other programs cannot open files here: {error}");
        }
    });
    let guest = Arc::clone(&system);
    std::thread::spawn(move || {
        if let Err(error) = handover::listen_for_links(|value| guest.browser.event("open", &value)) {
            eprintln!("Links of web apps open in Brave: {error}");
        }
    });

    let asker = Arc::clone(&system);
    std::thread::spawn(move || {
        let displays = || match &asker.displays {
            Some(displays) if !owner::is_locked() => displays.view()["displays"].as_array().cloned().unwrap_or_default(),
            _ => Vec::new(),
        };
        if let Err(error) = sharing::listen(displays, |list| asker.browser.event("share", &list.into())) {
            eprintln!("Apps cannot ask for pictures of the screen: {error}");
        }
    });

    if owner::is_installed() {
        let system = Arc::clone(&system);
        std::thread::spawn(move || owner::lock_before_sleep(move || system.woke()));
        std::thread::spawn(owner::follow_keeper);
    }

    let caller = Arc::clone(&system);
    system.browser.listen(answers, |id, name, args| {
        let system = Arc::clone(&caller);
        std::thread::spawn(move || system.browser.answer(id, system.call(&name, &args)));
    });
    // Apps can only end by themselves while they are awake.
    rest::hold(Duration::from_secs(60));
    let _ = child.kill();
    let status = child.wait().map(|status| status.code().unwrap_or(1)).unwrap_or(1);
    exit(status);
}
