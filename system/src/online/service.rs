//! The accounts at work: signing in, bringing calendars and contacts, and sending what was changed
//! here. It runs in the process of Mail (mail/service.rs), which sees no files but its own.

use super::accounts::{self, Account, Place, Secret};
use super::dav::{self, Collection, Sent, What};
use super::http::{Client, Pass, Url, REFUSED};
use super::store::{self, Book};
use super::{notes, oauth, random};
use crate::mail::service::Service;
use crate::run::Answer;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type Out = Arc<dyn Fn(Value) + Send + Sync>;

/// So many texts are read before the file is written again.
const AT_ONCE: usize = 500;
/// Several changes often come together, as when somebody types and corrects.
const SOON: Duration = Duration::from_millis(1500);

#[derive(Clone, Default)]
struct State {
    problem: Option<String>,
    /// The password does not work any more. Asking again and again would lock the account.
    refused: bool,
    last: Option<u64>,
}

pub struct Online {
    accounts: Mutex<Vec<Account>>,
    states: Mutex<HashMap<String, State>>,
    /// Only one talks to the servers of an account at a time.
    lines: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    mail: OnceLock<Weak<Service>>,
    out: Out,
    /// Counts the visits to a website. Only the last one is waited for.
    visits: AtomicU64,
    waits: AtomicU64,
    nudges: AtomicU64,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

fn text<'a>(about: &'a Value, key: &str) -> &'a str {
    about[key].as_str().unwrap_or_default()
}

fn is_refusal(reason: &str) -> bool {
    reason.starts_with(REFUSED) || reason.contains(oauth::ENDED) || reason.starts_with(crate::mail::imap::REFUSED)
}

pub(super) fn pass(account: &Account) -> Answer<Pass> {
    Ok(match &account.secret {
        Secret::Password(password) => Pass::Password { user: account.user.clone(), password: password.clone() },
        Secret::Website { .. } => Pass::Token(oauth::token(&account.id)?),
    })
}

impl Online {
    pub fn start(accounts: Vec<Account>, out: Out) -> Arc<Online> {
        if !accounts.is_empty() && !accounts::has_strange() {
            store::tidy(&accounts.iter().map(|account| account.id.as_str()).collect::<Vec<_>>());
        }
        let online = Arc::new(Online {
            accounts: Mutex::new(accounts),
            states: Mutex::default(),
            lines: Mutex::default(),
            mail: OnceLock::new(),
            out,
            visits: AtomicU64::new(0),
            waits: AtomicU64::new(0),
            nudges: AtomicU64::new(0),
        });
        let weak = Arc::downgrade(&online);
        oauth::on_renew(Box::new(move |id| weak.upgrade().ok_or(oauth::ENDED)?.renew(id)));
        online
    }

    pub fn join(&self, mail: &Arc<Service>) {
        let _ = self.mail.set(Arc::downgrade(mail));
    }

    fn mail(&self) -> Answer<Arc<Service>> {
        self.mail.get().and_then(Weak::upgrade).ok_or("umails is not ready".into())
    }

    pub fn is_empty(&self) -> bool {
        self.accounts.lock().unwrap().is_empty() && self.waits.load(Ordering::SeqCst) == 0
    }

    fn tell(&self, news: Value) {
        (self.out)(json!({ "online": news }));
    }

    fn find(&self, id: &str) -> Answer<Account> {
        self.accounts.lock().unwrap().iter().find(|account| account.id == id).cloned().ok_or("Unknown account".into())
    }

    /// Keeps an account in the place of the one with its id.
    fn keep(&self, account: Account) -> Answer<()> {
        let mut list = self.accounts.lock().unwrap();
        let mut next = list.clone();
        match next.iter_mut().find(|own| own.id == account.id) {
            Some(own) => *own = account,
            None => next.push(account),
        }
        accounts::save(&next)?;
        *list = next;
        Ok(())
    }

    /// Changes an account that is still there, and nothing else of it.
    fn change(&self, id: &str, work: impl FnOnce(&mut Account)) -> Answer<Account> {
        let mut list = self.accounts.lock().unwrap();
        let mut next = list.clone();
        let account = next.iter_mut().find(|own| own.id == id).ok_or("Unknown account")?;
        work(account);
        let account = account.clone();
        accounts::save(&next)?;
        *list = next;
        Ok(account)
    }

    /// Nothing is sent or brought any more.
    #[cfg(test)]
    pub fn stop(&self) {
        let ids: Vec<String> = self.accounts.lock().unwrap().iter().map(|account| account.id.clone()).collect();
        for id in ids {
            let line = self.line(&id);
            let _line = line.lock().unwrap_or_else(|broken| broken.into_inner());
            self.accounts.lock().unwrap().retain(|account| account.id != id);
        }
    }

    fn renew(&self, id: &str) -> Answer<(String, u64)> {
        let account = self.find(id)?;
        let Secret::Website { provider, refresh } = &account.secret else { return Err("Unknown account".into()) };
        let (access, life, next) = oauth::renew(provider, refresh)?;
        if let Some(next) = next.filter(|next| next != refresh) {
            // Only this part, because the account may have changed while the provider answered.
            self.change(id, |now| now.secret = Secret::Website { provider: provider.clone(), refresh: next })?;
        }
        Ok((access, life))
    }

    pub fn answer(self: &Arc<Self>, ask: &str, about: &Value) -> Answer<Value> {
        let id = text(about, "account");
        match ask {
            "online.accounts" => Ok(self.show()),
            "online.add" => self.add(about),
            "online.probe" => {
                let server = Url::parse(text(about, "server"))?;
                Ok(dav::is_there(&mut Client::new(Pass::None), &server, What::from(text(about, "what"))?).into())
            }
            "online.visit" => self.visit(about),
            "online.leave" => {
                self.visits.fetch_add(1, Ordering::SeqCst);
                Ok(Value::Null)
            }
            "online.use" => self.switch(id, text(about, "what"), about["on"] == true, about["sure"] == true),
            "online.remove" => self.remove(id, about["sure"] == true),
            "online.books" => self.books(What::from(text(about, "what"))?),
            "online.put" => {
                self.find(id)?;
                let place = store::put(id, text(about, "book"), about["place"].as_str(), text(about, "uid"), text(about, "text"))?;
                self.nudge(id);
                Ok(json!({ "place": place }))
            }
            "online.delete" => {
                self.find(id)?;
                store::delete(id, text(about, "book"), text(about, "place"))?;
                self.nudge(id);
                Ok(Value::Null)
            }
            "online.sync" => {
                let ids: Vec<String> = self.accounts.lock().unwrap().iter().map(|account| account.id.clone()).filter(|own| id.is_empty() || own == id).collect();
                for id in ids {
                    let is_refused = self.states.lock().unwrap().get(&id).is_some_and(|state| state.refused);
                    if !(is_refused && about["automatic"] == true) {
                        self.sync(&id);
                    }
                }
                Ok(Value::Null)
            }
            "online.notes" => Ok(self.with_notes().and_then(|account| notes::show(&account)).into()),
            "online.put-note" | "online.delete-note" => {
                if !self.find(id)?.is_on(notes::WHAT) {
                    return Err(notes::CHANGED.into());
                }
                if ask == "online.put-note" { notes::put(id, about)? } else { notes::delete(id, about)? }
                self.nudge(id);
                Ok(Value::Null)
            }
            "online.use-notes" => self.use_notes(id, text(about, "way"), about["sure"] == true),
            _ => Err("Unknown request".into()),
        }
    }

    fn with_notes(&self) -> Option<Account> {
        self.accounts.lock().unwrap().iter().find(|account| account.is_on(notes::WHAT)).cloned()
    }

    /// Notes go through one account at most. Without a name they stay on this computer from now on.
    fn use_notes(self: &Arc<Self>, id: &str, way: &str, sure: bool) -> Answer<Value> {
        let old = self.with_notes();
        if old.as_ref().is_some_and(|old| old.id == id && old.notes.as_deref() == Some(way)) {
            return Ok(Value::Null);
        }
        if !id.is_empty() {
            notes::check(&self.find(id)?, way)?;
        }
        if let Some(old) = old {
            self.send_first(&old.id, Some(notes::WHAT), sure)?;
            self.change(&old.id, |account| account.switch(notes::WHAT, false))?;
            let line = self.line(&old.id);
            let _line = line.lock().unwrap_or_else(|broken| broken.into_inner());
            store::forget_all(&old.id, Some(notes::WHAT));
        }
        if !id.is_empty() {
            self.change(id, |account| {
                account.notes = Some(way.to_owned());
                account.switch(notes::WHAT, true);
            })?;
            notes::prepare(id, way)?;
            self.sync_later(id, Duration::ZERO);
        }
        self.tell(json!({ "changed": notes::WHAT, "account": id }));
        Ok(Value::Null)
    }

    fn show(&self) -> Value {
        let states = self.states.lock().unwrap().clone();
        let list = self.accounts.lock().unwrap().clone();
        list.iter().map(|account| {
            let mut shown = account.show();
            let state = states.get(&account.id).cloned().unwrap_or_default();
            shown["problem"] = state.problem.into();
            shown["last"] = state.last.into();
            shown["waiting"] = self.waiting(&account.id, None).into();
            shown
        }).collect()
    }

    fn waiting(&self, id: &str, what: Option<&str>) -> usize {
        store::names(id).iter().filter_map(|name| store::load(id, name)).filter(|book| what.is_none_or(|what| book.0["what"] == what)).map(|book| book.waiting()).sum()
    }

    /* ---------- Adding ---------- */

    /// Tries everything that the account could be used for, and keeps what works. `about` can be a
    /// new account, or one that is signed in to again. Answers with { id, works, problems }.
    fn add(self: &Arc<Self>, about: &Value) -> Answer<Value> {
        let mut value = about.clone();
        for what in What::BOTH {
            if let Some(server) = about[what.name()].as_str().filter(|server| !server.trim().is_empty()) {
                value[what.name()] = json!({ "server": server });
            }
        }
        let old = self.find(text(about, "id")).ok();
        // Only this process says that an account needs no password.
        value["website"] = Value::Null;
        value["uses"] = Value::Null;
        if old.is_none() {
            value["id"] = self.new_id(about).into();
        }
        self.take(Account::read(&value)?, old)
    }

    /// Accounts are called by their address. One without mail can have the same user name.
    fn new_id(&self, about: &Value) -> String {
        let list = self.accounts.lock().unwrap();
        let address = text(about, "address").trim();
        let server = What::BOTH.iter().find_map(|what| about[what.name()].as_str()).and_then(|server| Url::parse(server).ok());
        let base = match server {
            Some(server) if !about["imap"].is_object() => format!("{} on {}", text(about, "user").trim(), server.host),
            _ => address.to_owned(),
        };
        let is_used = |id: &str| list.iter().any(|own| own.id == id);
        // The same mail account again is the same account.
        if !is_used(&base) || base == address {
            return base;
        }
        (2..).map(|count| format!("{base} {count}")).find(|id| !is_used(id)).expect("there are more numbers than accounts")
    }

    fn take(self: &Arc<Self>, mut account: Account, old: Option<Account>) -> Answer<Value> {
        let old = old.or_else(|| self.find(&account.id).ok());
        let mut works = Vec::new();
        let mut problems = serde_json::Map::new();
        if let Some(letters) = account.for_mail() {
            match Service::check(&letters) {
                Ok(()) => works.push("mail"),
                Err(reason) => drop(problems.insert("mail".into(), reason.into())),
            }
        }
        for what in What::BOTH {
            let Some(place) = account.place(what).cloned() else { continue };
            let result = pass(&account).and_then(|pass| dav::homes(&mut Client::new(pass), &Url::parse(&place.server)?, what));
            match result {
                Ok(homes) => {
                    *account.place_mut(what) = Some(Place { homes, ..place });
                    works.push(what.name());
                }
                Err(reason) => drop(problems.insert(what.name().into(), reason.into())),
            }
        }
        if works.is_empty() {
            let first = ["mail", "calendar", "contacts"].iter().find_map(|what| problems.get(*what)?.as_str());
            return Err(first.unwrap_or("No service was found for this account").to_owned());
        }
        // What does not work is not offered, but what worked before and has only a bad day stays.
        if !works.contains(&"mail") {
            account.mail = old.as_ref().and_then(|old| old.mail.clone());
        }
        for what in What::BOTH.into_iter().filter(|what| !works.contains(&what.name())) {
            *account.place_mut(what) = old.as_ref().and_then(|old| old.place(what).cloned());
        }
        for what in ["mail", "calendar", "contacts"] {
            let was_offered = old.as_ref().is_some_and(|old| old.can(what));
            let on = if was_offered { old.as_ref().is_some_and(|old| old.is_on(what)) } else { works.contains(&what) };
            account.switch(what, on && account.can(what));
        }
        if let Some(old) = &old {
            account.notes.clone_from(&old.notes);
            account.switch(notes::WHAT, old.is_on(notes::WHAT) && notes::ways(&account).contains(&old.notes.as_deref().unwrap_or_default()));
        }
        let id = account.id.clone();
        self.keep(account.clone())?;
        self.states.lock().unwrap().remove(&id);
        if let Some(letters) = account.for_mail().filter(|_| account.is_on("mail")) {
            self.mail()?.keep(letters)?;
        }
        self.sync_later(&id, Duration::ZERO);
        Ok(json!({ "id": id, "works": works, "problems": problems }))
    }

    /// Opens the door for the website and answers with { page }. What comes of it is told later.
    fn visit(self: &Arc<Self>, about: &Value) -> Answer<Value> {
        let provider = oauth::provider(text(about, "provider"))?;
        let visit = oauth::Visit::new(provider)?;
        let page = visit.page(text(about, "address"));
        let name = crate::mail::accounts::line_of(&about["name"], 100)?;
        let count = self.visits.fetch_add(1, Ordering::SeqCst) + 1;
        self.waits.fetch_add(1, Ordering::SeqCst);
        let online = Arc::clone(self);
        std::thread::spawn(move || {
            let goes_on = || online.visits.load(Ordering::SeqCst) == count;
            let result = visit.wait(goes_on).and_then(|signed| online.signed(provider.id, &name, signed));
            if goes_on() {
                online.tell(match result {
                    Ok(done) => json!({ "signed": done }),
                    Err(reason) => json!({ "signed": { "problem": reason } }),
                });
            }
            online.waits.fetch_sub(1, Ordering::SeqCst);
        });
        Ok(json!({ "page": page }))
    }

    fn signed(self: &Arc<Self>, provider: &str, name: &str, signed: oauth::Signed) -> Answer<Value> {
        let mut value = oauth::servers(provider, &signed.address);
        let old = self.accounts.lock().unwrap().iter().find(|own| own.address == signed.address && own.mail.is_some()).cloned();
        let id = old.as_ref().map_or(signed.address.clone(), |old| old.id.clone());
        for (key, part) in [("id", id.clone()), ("kind", provider.into()), ("address", signed.address), ("website", provider.into()), ("refresh", signed.refresh)] {
            value[key] = part.into();
        }
        value["name"] = if name.is_empty() { old.as_ref().map(|old| old.name.clone()).unwrap_or_default() } else { name.to_owned() }.into();
        oauth::keep(&id, signed.access, signed.life);
        self.take(Account::read(&value)?, old)
    }

    /* ---------- Switches ---------- */

    /// Changes that were not sent would be gone with what is here.
    fn send_first(&self, id: &str, what: Option<&str>, sure: bool) -> Answer<()> {
        if sure || self.waiting(id, what) == 0 {
            return Ok(());
        }
        self.sync(id);
        match self.waiting(id, what) {
            0 => Ok(()),
            _ => Err("unsent".into()),
        }
    }

    fn switch(self: &Arc<Self>, id: &str, what: &str, on: bool, sure: bool) -> Answer<Value> {
        let account = self.find(id)?;
        if !account.can(what) || what == notes::WHAT {
            return Err("This account does not have that".into());
        }
        let kind = What::from(what).ok();
        if let Some(kind) = kind.filter(|_| !on) {
            self.send_first(id, Some(kind.name()), sure)?;
        }
        let account = self.change(id, |account| account.switch(what, on))?;
        match kind {
            Some(_) if on => self.sync_later(id, Duration::ZERO),
            Some(kind) => {
                let line = self.line(id);
                let _line = line.lock().unwrap_or_else(|broken| broken.into_inner());
                store::forget_all(id, Some(kind.name()));
                self.tell(json!({ "changed": what, "account": id }));
            }
            None if on => self.mail()?.keep(account.for_mail().ok_or("Unknown account")?)?,
            None => self.mail()?.remove(&account.address)?,
        }
        Ok(Value::Null)
    }

    fn remove(&self, id: &str, sure: bool) -> Answer<Value> {
        let account = self.find(id)?;
        self.send_first(id, None, sure)?;
        if account.is_on("mail") {
            self.mail()?.remove(&account.address)?;
        }
        {
            let mut list = self.accounts.lock().unwrap();
            let next: Vec<Account> = list.iter().filter(|own| own.id != id).cloned().collect();
            accounts::save(&next)?;
            *list = next;
        }
        self.states.lock().unwrap().remove(id);
        oauth::forget(id);
        let line = self.line(id);
        let _line = line.lock().unwrap_or_else(|broken| broken.into_inner());
        store::forget_all(id, None);
        for what in What::BOTH {
            self.tell(json!({ "changed": what.name(), "account": id }));
        }
        if account.is_on(notes::WHAT) {
            self.tell(json!({ "changed": notes::WHAT, "account": id }));
        }
        Ok(Value::Null)
    }

    /* ---------- What is here ---------- */

    fn books(&self, what: What) -> Answer<Value> {
        let list = self.accounts.lock().unwrap().clone();
        let mut books = Vec::new();
        for account in list.iter().filter(|account| account.is_on(what.name())) {
            for name in store::names(&account.id) {
                let Some(Book(mut book)) = store::load(&account.id, &name).filter(|book| book.0["what"] == what.name()) else { continue };
                let items = book["items"].as_object_mut().map(std::mem::take).unwrap_or_default();
                let items: Vec<Value> = items.into_iter().filter(|(_, item)| item["change"] != "delete").map(|(place, mut item)| {
                    json!({ "place": place, "text": item["text"].take(), "refused": item["refused"].take() })
                }).collect();
                books.push(json!({
                    "account": account.id, "address": if account.address.is_empty() { &account.id } else { &account.address }, "book": name,
                    "name": book["name"], "color": book["color"], "readOnly": book["readOnly"], "invites": book["invites"], "items": items,
                }));
            }
        }
        Ok(books.into())
    }

    fn nudge(self: &Arc<Self>, id: &str) {
        self.sync_later(id, SOON);
    }

    fn sync_later(self: &Arc<Self>, id: &str, pause: Duration) {
        let count = self.nudges.fetch_add(1, Ordering::SeqCst) + 1;
        let (online, id) = (Arc::clone(self), id.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(pause);
            // Another change came, and its thread sends both. Accounts can differ, so all are sent.
            if pause.is_zero() || online.nudges.load(Ordering::SeqCst) == count {
                online.sync(&id);
                if !pause.is_zero() {
                    let others: Vec<String> = online.accounts.lock().unwrap().iter().map(|own| own.id.clone()).filter(|own| *own != id).collect();
                    others.iter().filter(|own| online.waiting(own, None) > 0).for_each(|own| online.sync(own));
                }
            }
        });
    }

    fn line(&self, id: &str) -> Arc<Mutex<()>> {
        Arc::clone(self.lines.lock().unwrap().entry(id.to_owned()).or_default())
    }

    /// Sends and brings everything of an account, and tells the page about it.
    fn sync(&self, id: &str) {
        let line = self.line(id);
        let _line = line.lock().unwrap_or_else(|broken| broken.into_inner());
        let Ok(account) = self.find(id) else { return };
        if !account.is_on(notes::WHAT) && !What::BOTH.iter().any(|what| account.is_on(what.name())) {
            return;
        }
        self.tell(json!({ "busy": true, "account": id }));
        let result = self.exchange(&account);
        let mut state = State { last: Some(now()), ..State::default() };
        if let Err(reason) = result {
            let last = self.states.lock().unwrap().get(id).and_then(|state| state.last);
            state = State { refused: is_refusal(&reason), problem: Some(reason), last };
        }
        self.tell(json!({ "busy": false, "account": id, "problem": state.problem }));
        self.states.lock().unwrap().insert(id.to_owned(), state);
    }

    fn exchange(&self, account: &Account) -> Answer<()> {
        let mut trouble = None;
        if account.is_on(notes::WHAT) {
            match self.bring_notes(account) {
                Err(reason) if is_refusal(&reason) => return Err(reason),
                result => trouble = result.err(),
            }
        }
        if !What::BOTH.iter().any(|what| account.is_on(what.name())) {
            return trouble.map_or(Ok(()), Err);
        }
        let mut client = Client::new(pass(account)?);
        for what in What::BOTH.into_iter().filter(|what| account.is_on(what.name())) {
            match self.bring(&mut client, account, what) {
                Ok(()) => {}
                // The other kind would only hear the same.
                Err(reason) if is_refusal(&reason) => return Err(reason),
                Err(reason) => trouble = Some(reason),
            }
        }
        trouble.map_or(Ok(()), Err)
    }

    fn bring_notes(&self, account: &Account) -> Answer<()> {
        let done = notes::exchange(account).map_err(|reason| if is_refusal(&reason) { reason } else { format!("Notes: {reason}") })?;
        if done.changed {
            self.tell(json!({ "changed": notes::WHAT, "account": account.id }));
        }
        for title in done.conflicts {
            self.tell(json!({ "conflict": notes::WHAT, "account": account.id, "title": title, "deleted": true }));
        }
        done.refused.map_or(Ok(()), |reason| Err(format!("Some notes were not accepted: {reason}")))
    }

    fn bring(&self, client: &mut Client, account: &Account, what: What) -> Answer<()> {
        let place = account.place(what).ok_or("This account does not have that")?;
        let list_all = |client: &mut Client, homes: &[String]| -> Answer<Vec<Collection>> {
            let mut all: Vec<Collection> = Vec::new();
            for home in homes {
                for one in dav::collections(client, home, what)? {
                    if !all.iter().any(|own| own.url == one.url) {
                        all.push(one);
                    }
                }
            }
            Ok(all)
        };
        let known = if place.homes.is_empty() { Err("not known yet".to_owned()) } else { list_all(client, &place.homes) };
        let list = match known {
            Ok(list) => list,
            Err(reason) if is_refusal(&reason) => return Err(reason),
            // A server can move its calendars to another place.
            Err(_) => {
                let homes = dav::homes(client, &Url::parse(&place.server)?, what)?;
                let list = list_all(client, &homes)?;
                self.change(&account.id, |now| {
                    if let Some(own) = now.place_mut(what) {
                        own.homes = homes;
                    }
                })?;
                list
            }
        };
        let mut trouble = None;
        let mut there = Vec::new();
        // What moves from one to another has to go from the first before the second may have it.
        for one in &list {
            let name = store::know(&account.id, what, one)?;
            match self.send(client, account, what, one, &name, "delete") {
                Ok(refused) => trouble = refused.map(|reason| not_taken(one, &reason)).or(trouble),
                Err(reason) if is_refusal(&reason) => return Err(reason),
                Err(reason) => trouble = Some(reason),
            }
            there.push(name);
        }
        for (one, name) in list.iter().zip(&there) {
            match self.bring_one(client, account, what, one, name) {
                Ok(()) => {}
                Err(reason) if is_refusal(&reason) => return Err(reason),
                Err(reason) => trouble = Some(reason),
            }
        }
        for name in store::names(&account.id).into_iter().filter(|name| !there.contains(name)) {
            let Some(book) = store::load(&account.id, &name).filter(|book| book.0["what"] == what.name()) else { continue };
            if book.waiting() > 0 {
                trouble = Some(format!("“{}” is no longer on the server, and it has changes that were not sent", text(&book.0, "name")));
                continue;
            }
            store::forget(&account.id, &name);
            self.changed(account, what);
        }
        trouble.map_or(Ok(()), Err)
    }

    fn changed(&self, account: &Account, what: What) {
        self.tell(json!({ "changed": what.name(), "account": account.id }));
    }

    fn bring_one(&self, client: &mut Client, account: &Account, what: What, one: &Collection, name: &str) -> Answer<()> {
        let id = &account.id;
        let refused = self.send(client, account, what, one, name, "put")?;
        let mut book = store::load(id, name).ok_or("This no longer exists here")?;
        let (token, ctag) = (book.0["token"].as_str().map(str::to_owned), book.0["ctag"].as_str().map(str::to_owned));
        let is_first = book.0["whole"] != true;
        // After writing, some things have to be read again, because the server changed them.
        let mut wanted: Vec<String> = book.items().iter().filter(|(_, item)| item["mark"] == "" && item["change"].is_null()).map(|(place, _)| place.clone()).collect();
        drop(book);
        let mut next = (one.token.clone(), one.ctag.clone());
        let is_same = !is_first && ((token.is_some() && token == one.token) || (one.token.is_none() && ctag.is_some() && ctag == one.ctag));
        let mut has_news = is_first;
        if !is_same {
            let since = match (&token, is_first) {
                (Some(token), false) => dav::changes(client, &one.url, token)?,
                _ => None,
            };
            let (there, gone) = match since {
                Some(since) => {
                    next.0 = Some(since.token);
                    (since.there, Some(since.gone))
                }
                None => (dav::list(client, &one.url)?, None),
            };
            let before = store::load(id, name).map_or(0, |mut book| book.items().len());
            let (new, after) = store::change(id, name, |book| {
                let new = store::compare(book, &there, gone.as_deref());
                Ok((new, book.items().len()))
            })?;
            has_news |= after != before;
            wanted.extend(new);
        }
        wanted.sort();
        wanted.dedup();
        has_news |= !wanted.is_empty();
        let mut read = Vec::new();
        dav::texts(client, &one.url, what, &wanted, &mut |more| {
            read.extend(more);
            if read.len() < AT_ONCE {
                return Ok(());
            }
            let read = std::mem::take(&mut read);
            store::change(id, name, |book| {
                store::take(book, read);
                Ok(())
            })
        })?;
        if !is_same || !read.is_empty() {
            store::change(id, name, |book| {
                store::take(book, read);
                book.0["token"] = next.0.into();
                book.0["ctag"] = next.1.into();
                book.0["whole"] = true.into();
                Ok(())
            })?;
        }
        if has_news {
            self.changed(account, what);
        }
        refused.map_or(Ok(()), |reason| Err(not_taken(one, &reason)))
    }

    /* ---------- Sending ---------- */

    /// Sends the changes of one kind that wait in one book. Answers with the reason when the server
    /// never takes something.
    fn send(&self, client: &mut Client, account: &Account, what: What, one: &Collection, name: &str, kind: &str) -> Answer<Option<String>> {
        let id = &account.id;
        let Some(mut book) = store::load(id, name) else { return Ok(None) };
        let waiting: Vec<(String, Value)> = book.items().iter().filter(|(_, item)| item["change"] == kind).map(|(place, item)| (place.clone(), item.clone())).collect();
        drop(book);
        let mut refused = None;
        for (place, item) in waiting {
            let mark = item["mark"].as_str().filter(|mark| !mark.is_empty());
            let is_put = item["change"] == "put";
            let mut sent = if is_put {
                dav::put(client, &one.url, what, &place, mark, text(&item, "text"))?
            } else {
                dav::delete(client, &one.url, &place, mark.unwrap_or("*"))?
            };
            let mut theirs = None;
            if sent == Sent::Conflict {
                theirs = dav::text(client, &one.url, what, &place)?;
                match &theirs {
                    // It went out before, and only the answer was lost.
                    Some((mark, own)) if is_put && is_same(own, text(&item, "text")) => {
                        sent = Sent::Done { place: place.clone(), mark: Some(mark.clone()) };
                    }
                    // Somebody deleted what was changed here. The change counts more.
                    None if is_put => sent = dav::put(client, &one.url, what, &place, None, text(&item, "text"))?,
                    None => sent = Sent::Done { place: place.clone(), mark: None },
                    _ => {}
                }
            }
            if let Sent::Refused(reason) = &sent {
                refused = Some(reason.clone());
            }
            let is_conflict = sent == Sent::Conflict;
            store::change(id, name, |book| {
                settle(book, &place, &item, sent, theirs);
                Ok(())
            })?;
            if is_conflict {
                self.changed(account, what);
                self.tell(json!({ "conflict": what.name(), "account": id, "title": title_of(text(&item, "text")), "deleted": !is_put }));
            }
        }
        Ok(refused)
    }
}

fn not_taken(one: &Collection, reason: &str) -> String {
    format!("“{}” does not accept a change: {reason}", one.name)
}

/// Writes down what came of sending an item. It can have been changed again since then.
fn settle(book: &mut Book, place: &str, sent_item: &Value, sent: Sent, theirs: Option<(String, String)>) {
    let what = book.0["what"].as_str().unwrap_or_default().to_owned();
    let folder = place[..=place.rfind('/').unwrap_or(0)].to_owned();
    let items = book.items();
    let Some(now) = items.get(place).cloned() else { return };
    let is_newer = now["turn"] != sent_item["turn"];
    match sent {
        Sent::Done { mark, .. } if sent_item["change"] == "delete" => {
            // It is gone there. Somebody who took it back here meanwhile makes a new one of it.
            debug_assert!(mark.is_none());
            items.remove(place);
            if is_newer && now["change"] == "put" {
                let mut now = now;
                now["mark"] = Value::Null;
                items.insert(place.to_owned(), now);
            }
        }
        Sent::Done { place: new, mark } => {
            let mut item = now;
            item["mark"] = mark.unwrap_or_default().into();
            if !is_newer {
                item = json!({ "mark": item["mark"], "text": item["text"], "turn": item["turn"] });
            }
            items.remove(place);
            items.insert(new, item);
        }
        Sent::Refused(reason) => {
            let mut item = now;
            item["refused"] = reason.into();
            items.insert(place.to_owned(), item);
        }
        Sent::Conflict => {
            // Both stay: the one of the server at its place, and ours as something new.
            if now["change"] == "put" {
                let end = if what == "calendar" { "ics" } else { "vcf" };
                let copy = json!({ "mark": null, "text": as_copy(text(&now, "text")), "change": "put", "turn": 1 });
                items.insert(format!("{folder}{}.{end}", store::name_of(&random())), copy);
            }
            match theirs {
                Some((mark, text)) => drop(items.insert(place.to_owned(), json!({ "mark": mark, "text": text }))),
                None => drop(items.remove(place)),
            }
        }
    }
}

/* ---------- Texts ---------- */

/// The lines of a calendar or a card, put together again where they were folded.
fn lines(text: &str) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    for line in text.split('\n').map(|line| line.trim_end_matches('\r')) {
        match (line.strip_prefix([' ', '\t']), all.last_mut()) {
            (Some(more), Some(last)) => last.push_str(more),
            _ => all.push(line.to_owned()),
        }
    }
    all.retain(|line| !line.is_empty());
    all
}

fn key(line: &str) -> String {
    line.split([':', ';']).next().unwrap_or_default().to_ascii_uppercase()
}

/// Whether two texts say the same. Some lines only say when and by whom they were written.
fn is_same(one: &str, other: &str) -> bool {
    let plain = |text: &str| {
        let mut all = lines(text);
        all.retain(|line| !["DTSTAMP", "LAST-MODIFIED", "CREATED", "PRODID", "REV", "SEQUENCE"].contains(&key(line).as_str()));
        all.sort();
        all
    };
    plain(one) == plain(other)
}

/// The same thing with a name of its own, so that both can be on the server. The guests of an event
/// are not asked a second time.
fn as_copy(text: &str) -> String {
    let uid = format!("{}@universal-os", random());
    let kept = lines(text).into_iter().filter(|line| !["ATTENDEE", "ORGANIZER"].contains(&key(line).as_str()));
    kept.map(|line| fold(&if key(&line) == "UID" { format!("UID:{uid}") } else { line })).collect()
}

/// A line has at most 75 bytes, and a letter is never cut in two.
fn fold(line: &str) -> String {
    let mut out = String::with_capacity(line.len() + 8);
    let mut size = 0;
    for letter in line.chars() {
        if size + letter.len_utf8() > 74 {
            out.push_str("\r\n ");
            size = 1;
        }
        out.push(letter);
        size += letter.len_utf8();
    }
    out + "\r\n"
}

/// What an event or a person is called, for a message.
fn title_of(text: &str) -> String {
    let all = lines(text);
    let line = all.iter().find(|line| ["SUMMARY", "FN"].contains(&key(line).as_str()));
    let title = line.and_then(|line| line.split_once(':')).map(|(_, title)| title.replace("\\,", ",").replace("\\;", ";")).unwrap_or_default();
    title.chars().filter(|letter| !letter.is_control()).take(80).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const EVENT: &str = "BEGIN:VCALENDAR\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:old\r\n name\r\nDTSTAMP:1\r\nATTENDEE:mailto:a@b.c\r\nSUMMARY:Tea\\, cake\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    #[test]
    fn a_copy_has_a_name_of_its_own_and_no_guests() {
        let copy = as_copy(EVENT);
        assert!(!copy.contains("old") && !copy.contains("name") && !copy.contains("ATTENDEE") && copy.contains("@universal-os"));
        assert!(copy.starts_with("BEGIN:VCALENDAR\r\n") && copy.ends_with("END:VCALENDAR\r\n"));
        assert_eq!(title_of(EVENT), "Tea, cake");
        assert!(copy.lines().all(|line| line.len() <= 75));
    }

    #[test]
    fn the_time_of_writing_makes_no_difference() {
        assert!(is_same(EVENT, &EVENT.replace("DTSTAMP:1", "DTSTAMP:2").replace("\r\n name", "name").replace('\r', "")));
        assert!(!is_same(EVENT, &EVENT.replace("Tea", "Coffee")));
    }

    #[test]
    fn long_lines_are_folded_between_letters() {
        let line = "ä".repeat(100);
        let folded = fold(&line);
        assert!(folded.lines().all(|line| line.len() <= 75));
        assert_eq!(lines(&folded), [line]);
    }
}
