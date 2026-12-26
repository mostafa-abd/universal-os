//! What a linked device tells, and what can be asked of it: battery, notifications, messages,
//! calls, contacts, music and the clipboard. All of it stays in memory and is gone afterwards.

use super::hub::{Hub, Notice};
use super::link::Link;
use super::packet::{kind, number, text};
use super::people::{self, name_of, plain_number, Person};
use super::store::Linked;
use crate::mail::letter::clean;
use crate::run::Answer;
use crate::search::fold::Fold;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

const MOST_NOTICES: usize = 60;
const MOST_THREADS: usize = 500;
/// Messages of one conversation that stay in memory.
const MOST_MESSAGES: usize = 1000;
/// Messages that are asked for at once.
const PAGE: u64 = 60;
const LONGEST_TEXT: usize = 20_000;
/// Conversations that a search shows.
const MOST_FOUND: usize = 60;
/// The apps that show text messages on Android, by the names of their packages.
const TEXT_APPS: &[&str] = &[
    "com.android.messaging", "com.android.mms", "com.coloros.mms", "com.google.android.apps.messaging", "com.moez.QKSMS",
    "com.microsoft.android.smsorganizer", "com.oneplus.mms", "com.samsung.android.messaging", "com.simplemobiletools.smsmessenger",
    "com.sonyericsson.conversations", "com.textra", "dev.octoshrimpy.quik", "org.fossify.messages", "xyz.klinker.messenger",
];

#[derive(Default)]
pub struct Talk {
    battery: Value,
    /// Newest last.
    notices: Vec<Value>,
    /// By the number of the conversation, then by time and number of the message.
    threads: BTreeMap<u64, BTreeMap<(u64, u64), Value>>,
    pub people: Vec<Person>,
    /// What plays on the device, by the name of the player.
    players: BTreeMap<String, Value>,
    call: Value,
    /// The last calls, newest first.
    pub history: Vec<Value>,
    /// Why messages of a phone do not come, in words for the user.
    pub trouble: Option<String>,
    /// Whether the phone was asked for its conversations. It tells about new ones from then on.
    asked: bool,
    /// The newest message of each conversation that somebody has looked at here. The phone does not
    /// want to know that, so it goes on calling them unread.
    seen: BTreeMap<u64, u64>,
}

/// Several lines, without signs that control something.
fn long_text(value: &Value) -> String {
    let keep = |letter: &char| *letter == '\n' || !letter.is_control();
    value.as_str().unwrap_or_default().chars().filter(keep).take(LONGEST_TEXT).collect::<String>().trim_end().to_owned()
}

/// Some versions send "true".
fn flag(value: &Value) -> bool {
    value.as_bool().unwrap_or(value == "true")
}

/// Android names a notification "0|package|number|tag|user".
fn is_from_text_app(id: &str) -> bool {
    id.split('|').nth(1).is_some_and(|package| TEXT_APPS.contains(&package))
}

impl Talk {
    /// Whether the last message of a conversation still waits for somebody.
    fn is_unread(&self, id: u64, last: &Value) -> bool {
        last["read"] == false && last["out"] == false && last["date"].as_u64() > self.seen.get(&id).copied()
    }

    /// The short form, which is part of the state of the whole.
    pub fn view(&self) -> Value {
        let unread = self.threads.iter().filter(|(id, thread)| thread.values().next_back().is_some_and(|last| self.is_unread(**id, last))).count();
        // The one that plays, or the one that has a title.
        let playing = self.players.values().max_by_key(|player| (player["playing"] == true, player["title"] != ""));
        json!({
            "battery": self.battery, "notices": self.notices.len(), "unread": unread, "call": self.call,
            "media": playing.filter(|player| player["title"] != ""), "people": self.people.len(), "trouble": self.trouble,
        })
    }

    /// Whether a message with this number is known.
    pub fn has(&self, id: u64) -> bool {
        self.threads.values().any(|messages| messages.keys().any(|(_, other)| *other == id))
    }

    pub fn name(&self, number: &str) -> String {
        name_of(&self.people, number).unwrap_or(number).to_owned()
    }

    /// Whom a message came from or went to.
    fn people_of(&self, message: &Value) -> Vec<Value> {
        let numbers = message["people"].as_array().into_iter().flatten().filter_map(Value::as_str);
        numbers.map(|number| json!({ "number": number, "name": self.name(number) })).collect()
    }

    fn threads(&self) -> Value {
        let mut list: Vec<Value> = self.threads.iter().filter_map(|(id, thread)| {
            let last = thread.values().next_back()?;
            Some(json!({
                "id": id.to_string(), "people": self.people_of(last), "text": last["text"], "date": last["date"], "out": last["out"], "read": !self.is_unread(*id, last),
                "files": last["files"].as_array().map_or(0, Vec::len),
            }))
        }).collect();
        list.sort_by_key(|thread| std::cmp::Reverse(thread["date"].as_u64()));
        list.into()
    }

    fn thread(&self, id: u64) -> Value {
        let thread = self.threads.get(&id);
        thread.into_iter().flat_map(BTreeMap::values).map(|message| {
            let mut message = message.clone();
            // In a group, everybody else has a name above what they wrote.
            let from = message["people"][0].as_str().map(|number| self.name(number));
            message["from"] = from.into();
            message
        }).collect()
    }

    /// The newest message with all these words in each conversation, among those that are known here.
    fn find(&self, words: &str) -> Value {
        let fold = Fold::new();
        let words: Vec<String> = fold.text(words).split_whitespace().map(str::to_owned).collect();
        if words.is_empty() {
            return json!([]);
        }
        let mut found: Vec<Value> = self.threads.iter().filter_map(|(id, thread)| {
            let has = |message: &&Value| {
                let text = fold.text(message["text"].as_str().unwrap_or_default());
                words.iter().all(|word| text.contains(word))
            };
            let message = thread.values().rev().find(has)?;
            Some(json!({ "thread": id.to_string(), "text": message["text"], "date": message["date"], "out": message["out"] }))
        }).collect();
        found.sort_by_key(|message| std::cmp::Reverse(message["date"].as_u64()));
        found.truncate(MOST_FOUND);
        found.into()
    }

    /// Somebody looks at this conversation now.
    fn see(&mut self, id: u64) -> bool {
        let Some(last) = self.threads.get(&id).and_then(|thread| thread.values().next_back()) else { return false };
        let is_news = self.is_unread(id, last);
        if let Some(date) = last["date"].as_u64() {
            self.seen.insert(id, date);
        }
        is_news
    }

    /// The conversation that a notification of the phone is about: by its words, or by who wrote.
    fn thread_of_notice(&self, notice: &Value) -> Option<u64> {
        let (title, text) = (notice["title"].as_str().unwrap_or_default(), notice["text"].as_str().unwrap_or_default());
        let newest = || self.threads.iter().filter_map(|(id, thread)| Some((*id, thread.values().next_back()?)));
        let has_words = |(_, last): &(u64, &Value)| last["out"] == false && last["text"].as_str().is_some_and(|words| !words.is_empty() && text.contains(words));
        let is_from = |(_, last): &(u64, &Value)| match last["people"].as_array().map(Vec::as_slice) {
            Some([number]) => number.as_str().is_some_and(|number| !title.is_empty() && self.name(number) == title),
            _ => false,
        };
        // Two people can write the same short word.
        let both = newest().find(|entry| has_words(entry) && is_from(entry));
        both.or_else(|| newest().find(has_words)).or_else(|| newest().find(is_from)).map(|(id, _)| id)
    }

    /// What a message of the system leads to: a conversation of the messages, or nothing.
    fn text_behind(&self, what: &str, name: &str) -> Option<Value> {
        let notice = self.notices.iter().find(|notice| what == "note" && notice["id"] == name && notice["texts"] == true);
        let thread = match what {
            "sms" => name.parse().ok(),
            _ => self.thread_of_notice(notice?),
        };
        let last = thread.and_then(|id| self.threads.get(&id)?.values().next_back());
        let mut about = json!({ "thread": thread.map(|id| id.to_string()), "people": last.map(|last| self.people_of(last)), "text": last.map(|last| &last["text"]) });
        if let Some(notice) = notice {
            (about["title"], about["text"]) = (notice["title"].clone(), notice["text"].clone());
            // The app of the phone answers in its own way then, also where no SMS is meant.
            if notice["reply"].is_string() {
                about["notice"] = name.into();
            }
        }
        Some(about)
    }

    /// The notifications, the newest first. One about a text says whom it is from, where that is known.
    fn notices(&self) -> Value {
        self.notices.iter().rev().map(|notice| {
            let mut notice = notice.clone();
            if notice["texts"] == true {
                let last = self.thread_of_notice(&notice).and_then(|id| self.threads.get(&id)?.values().next_back());
                notice["people"] = last.map(|last| self.people_of(last)).into();
            }
            notice
        }).collect()
    }

    /// Forgets the conversation that has been quiet for the longest time, if it is older than this.
    fn leave_oldest(&mut self, date: u64) -> bool {
        let newest = |thread: &BTreeMap<(u64, u64), Value>| thread.keys().next_back().map_or(0, |(date, _)| *date);
        let oldest = self.threads.iter().map(|(id, thread)| (newest(thread), *id)).min().filter(|(last, _)| *last < date);
        oldest.and_then(|(_, id)| self.threads.remove(&id)).is_some()
    }

    /// Takes over messages and returns those that are new and not from the user.
    pub fn add_messages(&mut self, list: &Value) -> Vec<Value> {
        let mut new = Vec::new();
        for message in list.as_array().into_iter().flatten() {
            let (Some(thread), Some(date)) = (number(&message["thread_id"]), number(&message["date"])) else { continue };
            if !self.threads.contains_key(&thread) && self.threads.len() >= MOST_THREADS && !self.leave_oldest(date) {
                continue;
            }
            let id = number(&message["_id"]).unwrap_or(0);
            let people: Vec<String> = message["addresses"].as_array().into_iter().flatten().take(50).map(|address| text(&address["address"], 200)).collect();
            let files: Vec<Value> = message["attachments"].as_array().into_iter().flatten().take(20).map(|file| {
                let picture = file["encoded_thumbnail"].as_str().filter(|data| data.len() < 200_000 && data.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+/=".contains(&byte)));
                json!({
                    "part": number(&file["part_id"]), "name": text(&file["unique_identifier"], 200), "kind": text(&file["mime_type"], 60),
                    "picture": picture.map(|data| format!("data:image/jpeg;base64,{data}")),
                })
            }).collect();
            // 1 came in, 2 was sent, and the others are on their way or failed.
            let way = number(&message["type"]).unwrap_or(1);
            let entry = json!({
                "id": format!("{date}-{id}"), "people": people, "text": long_text(&message["body"]), "date": date, "out": way != 1,
                "failed": way == 5, "waits": way == 4 || way == 6, "read": number(&message["read"]) != Some(0), "files": files,
            });
            let messages = self.threads.entry(thread).or_default();
            let is_newest = messages.keys().next_back().is_none_or(|(last, _)| *last < date);
            let is_known = messages.insert((date, id), entry.clone()).is_some();
            if is_newest && !is_known && way == 1 && entry["read"] == false {
                let mut entry = entry;
                entry["thread"] = thread.to_string().into();
                new.push(entry);
            }
            while messages.len() > MOST_MESSAGES {
                messages.pop_first();
            }
        }
        new
    }

    /// A message that was sent from here and now comes back from the phone, with its own number.
    pub fn forget_own(&mut self, thread: u64, words: &str, date: u64) {
        if let Some(messages) = self.threads.get_mut(&thread) {
            messages.retain(|(time, id), message| *id != 0 || message["out"] != true || message["text"] != words || time.abs_diff(date) > 600_000);
        }
    }

    /// Takes over a notification. Returns whether the user has to hear about it.
    /// `has_texts` says that this device also passes its messages on.
    fn add_notice(&mut self, body: &Value, has_texts: bool) -> Option<Value> {
        let id = name_of_notice(&body["id"]);
        let old = self.notices.iter().position(|notice| notice["id"] == id.as_str()).map(|at| self.notices.remove(at));
        if id.is_empty() || flag(&body["isCancel"]) {
            return None;
        }
        let actions: Vec<String> = body["actions"].as_array().into_iter().flatten().map(|action| text(action, 60)).filter(|action| !action.is_empty()).take(4).collect();
        let app = text(&body["appName"], 60);
        let (title, long) = (text(&body["title"], 200), long_text(&body["text"]));
        // Old versions only have both in one line.
        let long = if title.is_empty() && long.is_empty() { long_text(&body["ticker"]) } else { long };
        let reply = body["requestReplyId"].as_str().filter(|id| !id.is_empty() && id.len() < 200);
        let notice = json!({
            "id": id, "app": app, "title": title, "text": long, "time": number(&body["time"]), "actions": actions, "reply": reply,
            "clear": flag(&body["isClearable"]), "texts": has_texts && is_from_text_app(&id), "icon": old.as_ref().map(|old| old["icon"].clone()),
        });
        let is_new = old.is_none_or(|old| old["text"] != notice["text"] || old["title"] != notice["title"]);
        self.notices.push(notice.clone());
        if self.notices.len() > MOST_NOTICES {
            self.notices.remove(0);
        }
        (is_new && !flag(&body["silent"]) && !(title.is_empty() && notice["text"] == "")).then_some(notice)
    }

    fn add_media(&mut self, body: &Value) -> Vec<String> {
        if let Some(list) = body["playerList"].as_array() {
            let names: Vec<String> = list.iter().filter_map(Value::as_str).take(20).map(str::to_owned).collect();
            self.players.retain(|name, _| names.contains(name));
            return names;
        }
        let Some(name) = body["player"].as_str().filter(|name| name.len() < 200 && self.players.len() < 20) else { return Vec::new() };
        let player = self.players.entry(name.to_owned()).or_insert_with(|| json!({ "player": name, "title": "", "artist": "", "album": "", "playing": false }));
        for (key, theirs) in [("title", "title"), ("artist", "artist"), ("album", "album")] {
            if body[theirs].is_string() {
                player[key] = text(&body[theirs], 200).into();
            }
        }
        if !body["isPlaying"].is_null() {
            player["playing"] = flag(&body["isPlaying"]).into();
        }
        for key in ["pos", "length", "volume"] {
            if let Some(value) = number(&body[key]) {
                player[key] = value.into();
            }
        }
        Vec::new()
    }
}

/// Phones use a text, and computers a number.
fn name_of_notice(id: &Value) -> String {
    id.as_u64().map_or_else(|| text(id, 400), |id| id.to_string())
}

/// The key of a message of the system about a notification of a phone.
fn key(device: &str, id: &str) -> String {
    format!("note:{device}:{id}")
}

impl Hub {
    pub fn with_talk<T>(&self, id: &str, work: impl FnOnce(&mut Talk) -> T) -> T {
        work(self.talks.lock().unwrap().entry(id.to_owned()).or_default())
    }

    /// Asks a device for what it only tells when it is asked.
    pub fn begin_talk(&self, id: &str) {
        let Some(device) = self.linked(id).filter(|device| device.bluetooth.is_none()) else { return };
        let ask = |ability: &str, kind: &str, body: Value| device.may(ability) && self.send(id, ability, kind, body).is_ok();
        ask("notifications", "notification.request", json!({ "request": true }));
        ask("contacts", "contacts.request_all_uids_timestamps", json!({}));
        ask("media", "mpris.request", json!({ "requestPlayerList": true }));
        if ask("messages", "sms.request_conversations", json!({})) {
            self.with_talk(id, |talk| talk.asked = true);
        }
    }

    /// The device left. What it said stays for as long as this process runs.
    pub fn end_talk(&self, id: &str) {
        let notices = self.with_talk(id, |talk| {
            (talk.battery, talk.call, talk.asked) = (Value::Null, Value::Null, false);
            talk.players.clear();
            std::mem::take(&mut talk.notices)
        });
        self.drop_notices(id, &notices);
        self.desk.event(json!({ "left": id }));
        self.desk.untell(&format!("call:{id}"));
        self.changed();
    }

    fn drop_notices(&self, id: &str, notices: &[Value]) {
        for notice in notices {
            self.desk.untell(&key(id, notice["id"].as_str().unwrap_or_default()));
        }
    }

    /// Forgets what an ability brought, after it was turned off.
    pub fn stop_talk(&self, id: &str, ability: &str) {
        let notices = self.with_talk(id, |talk| match ability {
            "notifications" => std::mem::take(&mut talk.notices),
            "messages" => {
                talk.threads.clear();
                talk.seen.clear();
                Vec::new()
            }
            "contacts" => {
                talk.people.clear();
                Vec::new()
            }
            "media" => {
                talk.players.clear();
                Vec::new()
            }
            _ => Vec::new(),
        });
        self.drop_notices(id, &notices);
    }

    pub fn hear_talk(self: &Arc<Self>, device: &Linked, link: &Arc<Link>, packet: &Value) {
        let (id, body) = (device.id.as_str(), &packet["body"]);
        match kind(packet) {
            "battery" => {
                let battery = json!({ "charge": number(&body["currentCharge"]).filter(|charge| *charge <= 100), "charging": flag(&body["isCharging"]) });
                self.with_talk(id, |talk| talk.battery = battery);
            }
            "ping" => {
                let text = Some(text(&body["message"], 200)).filter(|text| !text.is_empty()).unwrap_or_else(|| "Ping!".into());
                self.desk.tell(Notice::new(format!("ping:{id}"), &device.name, text));
            }
            "notification" if device.may("notifications") => self.hear_notice(device, link, packet),
            "sms.messages" if device.may("messages") => {
                let new = self.with_talk(id, |talk| talk.add_messages(&body["messages"]));
                let threads: Map<String, Value> = body["messages"].as_array().into_iter().flatten().filter_map(|message| number(&message["thread_id"]))
                    .map(|thread| (thread.to_string(), Value::Bool(true))).collect();
                self.desk.event(json!({ "messages": { "device": id, "threads": threads.keys().collect::<Vec<_>>() } }));
                // The first answer is the newest message of every conversation, also when it is old.
                let now = super::packet::now().as_millis() as u64;
                for message in new.into_iter().filter(|message| message["date"].as_u64().is_some_and(|date| date + 120_000 > now)) {
                    self.tell_message(device, message);
                }
            }
            "sms.attachment_file" if device.may("messages") => self.receive(device.clone(), Arc::clone(link), packet.clone()),
            "telephony" if device.may("calls") => self.hear_call(device, body),
            "contacts.response_uids_timestamps" if device.may("contacts") => {
                let ids: Vec<&Value> = body["uids"].as_array().into_iter().flatten().take(10_000).collect();
                if !ids.is_empty() {
                    let _ = self.send(id, "contacts", "contacts.request_vcards_by_uid", json!({ "uids": ids }));
                }
            }
            "contacts.response_vcards" if device.may("contacts") => {
                let cards = body["uids"].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(|id| body[id].as_str());
                let mut found: Vec<Person> = cards.flat_map(people::read).collect();
                found.sort_by_key(|person| person.name.to_lowercase());
                self.with_talk(id, |talk| talk.people = found);
                self.desk.event(json!({ "messages": { "device": id, "threads": [] } }));
            }
            "mpris" if device.may("media") => {
                for player in self.with_talk(id, |talk| talk.add_media(body)) {
                    let _ = self.send(id, "media", "mpris.request", json!({ "player": player, "requestNowPlaying": true, "requestVolume": true }));
                }
            }
            "clipboard" if device.may("clipboard") => self.desk.event(json!({ "clip": { "device": id, "text": long_text(&body["content"]) } })),
            "findmyphone.request" if device.may("find") => {
                self.desk.event(json!({ "find": { "device": id, "name": device.name } }));
                self.desk.tell(Notice::new(format!("find:{id}"), "This computer is here", format!("{} is searching for it.", device.name)));
            }
            "share.request" if device.may("files") => self.hear_share(device, link, packet),
            "sftp" if device.may("browse") => self.hear_place(device, link, body),
            _ => return,
        }
        self.changed();
    }

    fn hear_notice(self: &Arc<Self>, device: &Linked, link: &Arc<Link>, packet: &Value) {
        let (id, body) = (device.id.as_str(), &packet["body"]);
        let name = name_of_notice(&body["id"]);
        let news = self.with_talk(id, |talk| talk.add_notice(body, device.may("messages")));
        self.desk.event(json!({ "notices": { "device": id } }));
        if !packet["payloadTransferInfo"].is_null() {
            let (hub, device, link, packet, name) = (Arc::clone(self), device.clone(), Arc::clone(link), packet.clone(), name.clone());
            std::thread::spawn(move || {
                let Ok(icon) = hub.fetch_picture(&device, &link, &packet) else { return };
                hub.with_talk(&device.id, |talk| {
                    if let Some(notice) = talk.notices.iter_mut().find(|notice| notice["id"] == name.as_str()) {
                        notice["icon"] = icon.into();
                    }
                });
                hub.desk.event(json!({ "notices": { "device": device.id } }));
            });
        }
        let Some(notice) = news else {
            if flag(&body["isCancel"]) {
                self.desk.untell(&key(id, &name));
            }
            return;
        };
        let part = |key: &str| notice[key].as_str().unwrap_or_default().to_owned();
        let app = Some(part("app")).filter(|app| !app.is_empty()).unwrap_or_else(|| device.name.clone());
        let is_text = notice["texts"] == true;
        let title = match part("title") {
            title if title.is_empty() || title == app => app,
            title if is_text => title,
            title => format!("{title} – {app}"),
        };
        let mut told = Notice::new(key(id, &name), title, part("text")).with("open", "Show");
        told.is_text = is_text;
        if notice["reply"].is_string() {
            told = told.with("reply", "Reply");
        }
        for (at, action) in notice["actions"].as_array().into_iter().flatten().filter_map(Value::as_str).enumerate().take(2) {
            told = told.with(&format!("press-{at}"), action);
        }
        self.desk.tell(told);
    }

    /// The app that shows messages on the phone tells about them too, and there they can be
    /// answered at once. Only when it stays silent, the message itself is told.
    pub fn tell_message(self: &Arc<Self>, device: &Linked, message: Value) {
        let (hub, device) = (Arc::clone(self), device.clone());
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            let words = message["text"].as_str().unwrap_or_default().to_owned();
            let person = message["people"][0].as_str().unwrap_or_default().to_owned();
            let thread = number(&message["thread"]);
            let (is_told, name) = hub.with_talk(&device.id, |talk| {
                let has = |notice: &Value| !words.is_empty() && notice["text"].as_str().is_some_and(|text| text.contains(&words));
                // Somebody can have read it here in these seconds.
                let is_read = thread.is_some_and(|id| talk.threads.get(&id).and_then(|thread| thread.values().next_back()).is_some_and(|last| !talk.is_unread(id, last)));
                (is_read || talk.notices.iter().any(has), talk.name(&person))
            });
            if !is_told {
                let words = if words.is_empty() { "Sent a picture or a file".to_owned() } else { words };
                let key = format!("sms:{}:{}", device.id, message["thread"].as_str().unwrap_or_default());
                let mut told = Notice::new(key, name, words).with("open", "Show").with("reply", "Reply");
                told.is_text = true;
                hub.desk.tell(told);
            }
        });
    }

    /// Android says who calls. Taking the call needs Bluetooth, see calls.rs.
    fn hear_call(&self, device: &Linked, body: &Value) {
        let id = &device.id;
        let (event, ends) = (body["event"].as_str().unwrap_or_default(), flag(&body["isCancel"]));
        let number = text(&body["phoneNumber"], 60);
        let name = Some(text(&body["contactName"], 120)).filter(|name| !name.is_empty()).unwrap_or_else(|| number.clone());
        let name = if name.is_empty() { "Unknown number".to_owned() } else { name };
        let call = if ends || event == "missedCall" { Value::Null } else { json!({ "event": event, "name": name, "number": number }) };
        self.with_talk(id, |talk| talk.call = call);
        let key = format!("call:{id}");
        match event {
            "ringing" if !ends => {
                // The same call comes over Bluetooth, and there it can be answered.
                if !self.answers_calls(device) {
                    self.desk.tell(Notice::new(key, format!("{name} is calling"), format!("On {}", device.name)).with("mute", "Silence").urgent());
                }
            }
            "missedCall" => self.desk.tell(Notice::new(key, format!("Missed call from {name}"), format!("On {}", device.name)).with("open", "Show")),
            _ => self.desk.untell(&key),
        }
    }

    fn hear_share(self: &Arc<Self>, device: &Linked, link: &Arc<Link>, packet: &Value) {
        let body = &packet["body"];
        let key = format!("share:{}", device.id);
        if body["filename"].is_string() {
            self.receive(device.clone(), Arc::clone(link), packet.clone());
        } else if let Some(address) = body["url"].as_str().filter(|address| address.len() < 4000 && !address.chars().any(|letter| letter.is_control() || letter == ' ')) {
            // Only pages of the web are opened, and only after a click.
            if address.starts_with("https://") || address.starts_with("http://") {
                self.desk.event(json!({ "page": { "device": device.id, "name": device.name, "address": address } }));
                self.desk.tell(Notice::new(key, format!("A page from {}", device.name), address).with("open", "Open"));
            }
        } else if body["text"].is_string() {
            let words = long_text(&body["text"]);
            self.desk.event(json!({ "clip": { "device": device.id, "text": words } }));
            self.desk.tell(Notice::new(key, format!("Text from {}", device.name), format!("{}\nIt was copied to the clipboard.", clean(&words, 300))));
        }
    }

    /// The phone opened its files for this computer. The bridge shows them in Files.
    fn hear_place(&self, device: &Linked, link: &Link, body: &Value) {
        if let Some(reason) = body["errorMessage"].as_str() {
            return self.desk.event(json!({ "place": { "device": device.id, "name": device.name, "error": clean(reason, 300) } }));
        }
        let paths: Vec<&str> = body["multiPaths"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let names: Vec<String> = body["pathNames"].as_array().into_iter().flatten().map(|name| text(name, 60)).collect();
        self.desk.event(json!({ "place": {
            // Only this device itself, whatever address it says.
            "device": device.id, "name": device.name, "address": link.address.to_string(), "port": number(&body["port"]),
            "user": body["user"], "password": body["password"], "path": body["path"], "paths": paths, "names": names,
        } }));
    }

    /* ---------- What the page asks ---------- */

    pub fn threads(self: &Arc<Self>, id: &str) -> Answer<Value> {
        let device = self.linked(id).ok_or("This device is not linked")?;
        if let Some(address) = &device.bluetooth {
            self.refresh_texts(&device, address);
        } else if !self.with_talk(id, |talk| std::mem::replace(&mut talk.asked, true)) && self.send(id, "messages", "sms.request_conversations", json!({})).is_err() {
            self.with_talk(id, |talk| talk.asked = false);
        }
        Ok(self.with_talk(id, |talk| talk.threads()))
    }

    /// Looks through the messages that are here already.
    pub fn find_texts(&self, id: &str, words: &str) -> Answer<Value> {
        self.linked(id).filter(|device| device.may("messages")).ok_or("This device is not linked")?;
        Ok(self.with_talk(id, |talk| talk.find(&clean(words, 200))))
    }

    /// Somebody has read a conversation here, so its message on the screen is not needed any more.
    pub fn see_thread(&self, id: &str, thread: &Value) -> Answer<Value> {
        let thread = number(thread).ok_or("Unknown conversation")?;
        if self.with_talk(id, |talk| talk.see(thread)) {
            self.desk.untell(&format!("sms:{id}:{thread}"));
            self.changed();
        }
        Ok(Value::Null)
    }

    /// What is known of a conversation. More of it is on its way and is told as news.
    pub fn thread(&self, id: &str, thread: &Value, before: Option<u64>) -> Answer<Value> {
        let thread = number(thread).ok_or("Unknown conversation")?;
        if self.linked(id).is_some_and(|device| device.bluetooth.is_some()) {
            return Ok(json!({ "messages": self.with_talk(id, |talk| talk.thread(thread)), "near": self.has_texts(id) }));
        }
        let mut body = json!({ "threadID": thread, "numberToRequest": PAGE });
        if let Some(before) = before {
            body["rangeStartTimestamp"] = before.into();
        }
        let asked = self.send(id, "messages", "sms.request_conversation", body);
        Ok(json!({ "messages": self.with_talk(id, |talk| talk.thread(thread)), "near": asked.is_ok() }))
    }

    pub fn text(self: &Arc<Self>, id: &str, to: &Value, words: &str) -> Answer<Value> {
        let numbers: Vec<String> = to.as_array().into_iter().flatten().filter_map(Value::as_str).map(good_receiver).collect::<Answer<_>>()?;
        if numbers.is_empty() || numbers.len() > 20 {
            return Err("Who should receive this message?".into());
        }
        if words.trim().is_empty() || words.chars().count() > 5000 {
            return Err("This message is empty or too long".into());
        }
        if self.linked(id).is_some_and(|device| device.bluetooth.is_some()) {
            let [number] = numbers.as_slice() else { return Err("Over Bluetooth, a message can only be sent to one person".into()) };
            return self.send_text(id, number, words);
        }
        let numbers: Vec<Value> = numbers.into_iter().map(|number| json!({ "address": number })).collect();
        self.send(id, "messages", "sms.request", json!({ "version": 2, "sendSms": true, "addresses": numbers, "messageBody": words }))
    }

    /// Asks for a picture or a file of a message. It lands in Downloads.
    pub fn attached(&self, id: &str, part: &Value, name: &str) -> Answer<Value> {
        let part = number(part).ok_or("Unknown file")?;
        self.send(id, "messages", "sms.request_attachment", json!({ "part_id": part, "unique_identifier": clean(name, 200) }))
    }

    pub fn notices(&self, id: &str) -> Answer<Value> {
        self.linked(id).ok_or("This device is not linked")?;
        Ok(self.with_talk(id, |talk| talk.notices()))
    }

    fn notice(&self, id: &str, name: &str) -> Answer<Value> {
        let notice = self.with_talk(id, |talk| talk.notices.iter().find(|notice| notice["id"] == name).cloned());
        notice.ok_or("This notification no longer exists".into())
    }

    pub fn dismiss(&self, id: &str, name: &str) -> Answer<Value> {
        self.notice(id, name)?;
        self.send(id, "notifications", "notification.request", json!({ "cancel": name }))?;
        self.with_talk(id, |talk| talk.notices.retain(|notice| notice["id"] != name));
        self.desk.untell(&key(id, name));
        self.changed();
        Ok(Value::Null)
    }

    pub fn reply(&self, id: &str, name: &str, words: &str) -> Answer<Value> {
        let notice = self.notice(id, name)?;
        let reply = notice["reply"].as_str().ok_or("This notification cannot be answered from here")?;
        if words.trim().is_empty() || words.chars().count() > 5000 {
            return Err("This answer is empty or too long".into());
        }
        self.send(id, "notifications", "notification.reply", json!({ "requestReplyId": reply, "message": words }))
    }

    /// Presses a button that the notification itself has.
    pub fn press(&self, id: &str, name: &str, action: &str) -> Answer<Value> {
        let notice = self.notice(id, name)?;
        if !notice["actions"].as_array().is_some_and(|actions| actions.iter().any(|known| known == action)) {
            return Err("This button no longer exists".into());
        }
        self.send(id, "notifications", "notification.action", json!({ "key": name, "action": action }))
    }

    pub fn people(&self, id: &str) -> Answer<Value> {
        self.linked(id).ok_or("This device is not linked")?;
        Ok(self.with_talk(id, |talk| talk.people.iter().map(Person::view).collect()))
    }

    pub fn media(&self, id: &str, player: &str, action: &str) -> Answer<Value> {
        if !self.with_talk(id, |talk| talk.players.contains_key(player)) || !["PlayPause", "Next", "Previous"].contains(&action) {
            return Err("Nothing is playing on this device now".into());
        }
        self.send(id, "media", "mpris.request", json!({ "player": player, "action": action }))
    }

    /// The user pressed a button of a message of the system.
    pub fn pressed(self: &Arc<Self>, key: &str, action: &str) {
        if matches!(action, "yes" | "no") && self.answer(key, action == "yes").is_ok() {
            return;
        }
        let (what, rest) = key.split_once(':').unwrap_or((key, ""));
        let (id, name) = rest.split_once(':').unwrap_or((rest, ""));
        let result = match (what, action) {
            ("note", action) if action.starts_with("press-") => {
                let at = action["press-".len()..].parse::<usize>().unwrap_or(usize::MAX);
                self.notice(id, name).and_then(|notice| self.press(id, name, notice["actions"][at].as_str().unwrap_or_default()))
            }
            ("call", "mute") => self.send(id, "calls", "telephony.request_mute", json!({})),
            ("hands", action) => self.answer_call(action),
            // The page knows where each of them belongs.
            _ => {
                let text = self.with_talk(id, |talk| talk.text_behind(what, name));
                self.desk.event(json!({ "open": { "what": what, "device": id, "name": name, "action": action, "text": text } }));
                Ok(Value::Null)
            }
        };
        if let Err(reason) = result {
            self.desk.tell(Notice::new("failed", "The action failed", reason));
        }
    }
}

/// A number, or the name of a sender such as a bank, which can be written to on some networks.
fn good_receiver(number: &str) -> Answer<String> {
    let number = clean(number, 60);
    let mail = number.contains('@') && !number.contains(' ');
    if plain_number(&number).len() < 2 && !mail { Err(format!("“{number}” is not a phone number")) } else { Ok(number) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(thread: u64, date: u64, way: u64, text: &str) -> Value {
        json!({ "thread_id": thread, "date": date, "type": way, "read": 0, "_id": date, "body": text, "addresses": [{ "address": "+49 171 234567" }], "event": 1 })
    }

    #[test]
    fn messages_become_conversations() {
        let mut talk = Talk { people: vec![Person { name: "Ana".into(), numbers: vec!["0171234567".into()], ..Person::default() }], ..Talk::default() };
        let new = talk.add_messages(&json!([message(1, 100, 1, "Hi"), message(2, 300, 1, "Bye"), message(1, 200, 2, "Hello")]));
        assert_eq!(new.len(), 2);
        let threads = talk.threads();
        assert_eq!((&threads[0]["text"], &threads[1]["text"], &threads[1]["people"][0]["name"]), (&json!("Bye"), &json!("Hello"), &json!("Ana")));
        assert_eq!(talk.view()["unread"], 1);
        // Older ones and known ones are no news.
        assert!(talk.add_messages(&json!([message(1, 50, 1, "Old"), message(2, 300, 1, "Bye")])).is_empty());
        let texts: Vec<Value> = talk.thread(1).as_array().unwrap().iter().map(|message| message["text"].clone()).collect();
        assert_eq!(texts, ["Old", "Hi", "Hello"]);
        assert_eq!(talk.thread(1)[0]["from"], "Ana");
    }

    #[test]
    fn notifications_come_and_go() {
        let mut talk = Talk::default();
        let body = json!({ "id": "0|chat|1", "appName": "Chat", "title": "Ana", "text": "Hi\u{202e}", "isClearable": true, "requestReplyId": "r", "actions": ["Like", ""], "time": "12" });
        let told = talk.add_notice(&body, true).unwrap();
        assert_eq!((&told["reply"], &told["actions"], &told["time"]), (&json!("r"), &json!(["Like"]), &json!(12)));
        assert!(talk.add_notice(&body, true).is_none(), "the same one again");
        assert_eq!((&told["texts"], talk.text_behind("note", "0|chat|1")), (&json!(false), None));
        let mut silent = body.clone();
        (silent["silent"], silent["text"]) = (true.into(), "More".into());
        assert!(talk.add_notice(&silent, true).is_none());
        assert_eq!((talk.notices.len(), &talk.notices[0]["text"]), (1, &json!("More")));
        assert!(talk.add_notice(&json!({ "id": "0|chat|1", "isCancel": "true" }), true).is_none());
        assert!(talk.notices.is_empty());
    }

    #[test]
    fn what_was_read_here_is_not_new_any_more() {
        let mut talk = Talk::default();
        talk.add_messages(&json!([message(1, 100, 1, "Hi"), message(2, 300, 2, "Bye")]));
        assert!(talk.see(1) && !talk.see(1) && !talk.see(2) && !talk.see(3));
        assert_eq!((&talk.view()["unread"], &talk.threads()[1]["read"]), (&json!(0), &json!(true)));
        // The phone goes on calling it unread, and a new one counts again.
        talk.add_messages(&json!([message(1, 100, 1, "Hi")]));
        assert_eq!(talk.view()["unread"], 0);
        talk.add_messages(&json!([message(1, 400, 1, "Hello?")]));
        assert_eq!((&talk.view()["unread"], &talk.threads()[0]["read"]), (&json!(1), &json!(false)));
    }

    #[test]
    fn somebody_new_is_heard_on_a_phone_with_many_conversations() {
        let mut talk = Talk::default();
        for thread in 0..MOST_THREADS as u64 {
            talk.add_messages(&json!([message(thread, 1000 + thread, 1, "Hi")]));
        }
        assert!(talk.add_messages(&json!([message(9000, 10, 1, "Very old")])).is_empty());
        assert_eq!(talk.add_messages(&json!([message(9001, 5000, 1, "It is me")])).len(), 1);
        assert!(talk.threads.len() == MOST_THREADS && talk.threads.contains_key(&9001) && !talk.threads.contains_key(&0));
    }

    #[test]
    fn messages_are_found_by_their_words() {
        let mut talk = Talk::default();
        talk.add_messages(&json!([message(1, 100, 1, "The Café is open"), message(1, 200, 2, "See you"), message(2, 300, 1, "أهلا بك"), message(3, 400, 5, "cafe closed")]));
        let found = |words: &str| talk.find(words).as_array().unwrap().iter().map(|one| one["thread"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(found("CAFE"), ["3", "1"]);
        assert_eq!(found("open cafe"), ["1"]);
        assert_eq!(found("اهلا"), ["2"]);
        assert!(found(" ").is_empty() && found("nothing").is_empty());
        assert_eq!((&talk.thread(3)[0]["failed"], &talk.thread(3)[0]["waits"]), (&json!(true), &json!(false)));
    }

    #[test]
    fn a_notification_of_the_text_app_leads_to_its_conversation() {
        let mut talk = Talk { people: vec![Person { name: "Ana".into(), numbers: vec!["0171234567".into()], ..Person::default() }], ..Talk::default() };
        let mut other = message(2, 300, 1, "Ok");
        other["addresses"] = json!([{ "address": "+49 30 99" }]);
        talk.add_messages(&json!([message(1, 100, 1, "Ok"), other]));
        let id = "0|com.google.android.apps.messaging|0|x|10";
        let notice = |title: &str, text: &str| json!({ "id": id, "appName": "Messages", "title": title, "text": text, "requestReplyId": "r" });
        assert_eq!(talk.add_notice(&notice("Ana", "Ok"), false).unwrap()["texts"], false, "the messages of this device are turned off");
        assert_eq!(talk.add_notice(&notice("Ana", "Ok, fine"), true).unwrap()["texts"], true);
        let about = talk.text_behind("note", id).unwrap();
        assert_eq!((&about["thread"], &about["notice"], &about["title"], &about["text"]), (&json!("1"), &json!(id), &json!("Ana"), &json!("Ok, fine")));
        talk.add_notice(&notice("Somebody", "Something else"), true);
        assert_eq!(talk.text_behind("note", id).unwrap()["thread"], Value::Null);
        assert_eq!(talk.notices()[0]["people"], Value::Null);
        talk.add_notice(&notice("Ana", "Ok, fine"), true);
        assert_eq!(talk.notices()[0]["people"], json!([{ "number": "+49 171 234567", "name": "Ana" }]));
        let about = talk.text_behind("sms", "2").unwrap();
        assert_eq!((&about["people"][0]["number"], &about["text"], &about["notice"]), (&json!("+49 30 99"), &json!("Ok"), &Value::Null));
        assert_eq!(talk.text_behind("call", "1"), None);
    }

    #[test]
    fn music_is_followed() {
        let mut talk = Talk::default();
        assert_eq!(talk.add_media(&json!({ "playerList": ["Songs", "Films"] })), ["Songs", "Films"]);
        talk.add_media(&json!({ "player": "Songs", "title": "One", "artist": "Ana", "isPlaying": true, "pos": 5, "length": 100 }));
        talk.add_media(&json!({ "player": "Films", "title": "Two", "isPlaying": false }));
        assert_eq!((&talk.view()["media"]["title"], &talk.view()["media"]["length"]), (&json!("One"), &json!(100)));
        talk.add_media(&json!({ "playerList": ["Films"] }));
        assert_eq!(talk.view()["media"]["title"], "Two");
    }

    #[test]
    fn only_numbers_get_messages() {
        assert_eq!(good_receiver(" +49 171 1 "), Ok("+49 171 1".into()));
        assert!(good_receiver("Bank").is_err() && good_receiver("").is_err());
    }
}
