//! What the console is doing with a message that has no answer yet. The
//! daemon tells it at GET /v1/live, beside the snapshot. All of it stays in
//! memory and is gone with the answer. client/live.js has the same rules for
//! the app. Both read their cases from tests/fixtures/console-work.json.
use crate::{i18n::tr, shell::items, transcript::sanitize};
use ratatui::{layout::Position, prelude::Buffer};
use serde_json::Value;
use std::{
    cell::RefCell,
    collections::HashMap,
    time::{Duration, Instant},
};

/// Between two reads, and the longest pause after failures.
const PAUSE: Duration = Duration::from_millis(500);
const LONGEST: Duration = Duration::from_secs(5);
/// Characters of a text before its beginning is cut off, and what remains.
const MOST: usize = 4000;
const REST: usize = 2000;
/// This much has to agree before two ends of a text count as one text.
const SHARED: usize = 32;

/// The last record of one console turn.
#[derive(Default)]
pub(crate) struct Turn {
    phase: String,
    since: Option<u64>,
    seq: u64,
    text: String,
    tokens: u64,
}

/// What a block of the console shows.
pub(crate) struct Work<'a> {
    pub(crate) label: &'static str,
    /// Its turn has not begun, so the sign stands still.
    pub(crate) waits: bool,
    /// Untrusted plain text, of which the last two lines are drawn.
    pub(crate) text: &'a str,
    /// Stands in place of a text.
    pub(crate) count: Option<String>,
    pub(crate) since: Option<u64>,
}

pub(crate) fn unanswered(status: &Value) -> bool {
    matches!(status.as_str(), Some("queued" | "running"))
}

fn step(phase: &str) -> &'static str {
    match phase {
        "received" => tr("Console · Received"),
        "history" => tr("Console · Tidying history"),
        "thinking" => tr("Console · Thinking"),
        "reading" => tr("Console · Reading"),
        "dispatching" => tr("Console · Dispatching"),
        _ => tr("Console · Working"),
    }
}

/// The step of a message without its turn, such as a folded one.
pub(crate) fn receipt(status: &str) -> &'static str {
    step(if status == "queued" { "received" } else { "" })
}

fn count(tokens: u64) -> Option<String> {
    // It is an estimate. More digits would only flicker.
    let unit = match tokens {
        0 => return None,
        1..100 => 1,
        100..1000 => 10,
        _ => 100,
    };
    let digits = tokens
        .saturating_add(unit / 2)
        .div_euclid(unit)
        .saturating_mul(unit)
        .to_string();
    let mut number = String::new();
    for (i, digit) in digits.char_indices() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            number.push(',');
        }
        number.push(digit);
    }
    Some(tr("about {count} tokens of thinking").replace("{count}", &number))
}

/// `sent` is when the user wrote the message. An older daemon has no turn.
pub(crate) fn work<'a>(status: &str, sent: Option<u64>, turn: Option<&'a Turn>) -> Work<'a> {
    let label = turn.map_or_else(|| receipt(status), |t| step(&t.phase));
    let text = turn.map_or("", |t| t.text.as_str());
    Work {
        label,
        waits: status == "queued" && turn.is_none_or(|t| t.phase == "received"),
        text,
        count: turn
            .filter(|_| text.is_empty())
            .and_then(|t| count(t.tokens)),
        // A daemon that has restarted counts from its start. The user does not.
        since: sent.or_else(|| turn?.since),
    }
}

/// Characters that take no cell and can reorder or hide the others.
fn unseen(c: char) -> bool {
    (c.is_control() && !c.is_whitespace())
        || matches!(c, '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}'
            | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}')
}

/// The daemon has left out everything that is no text. Do not rely on it.
fn plain(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for line in text.split('\n') {
        // sanitize() removes the sequences and needs their first character.
        let line: String = line
            .replace('\u{9b}', "\x1b[")
            .chars()
            .filter(|&c| matches!(c, '\x1b' | '\x07') || !unseen(c))
            .collect();
        let line = sanitize(&line);
        if line.is_empty() {
            continue;
        }
        if !result.is_empty() {
            result.push('\n');
        }
        result.push_str(&line);
    }
    result
}

/// The byte offset of a character, or the end of the text.
fn offset(text: &str, chars: usize) -> usize {
    text.char_indices()
        .nth(chars)
        .map_or(text.len(), |(at, _)| at)
}

/// The daemon sends the end of a text. Continue what is shown with it, so
/// that the lines on the screen do not break anew each time.
fn roll(before: &str, next: &str) -> String {
    let start = &next[..offset(next, SHARED)];
    let mut text = next.to_owned();
    if before.chars().count() >= SHARED && next.chars().count() >= SHARED {
        let mut from = 0;
        while let Some(found) = before[from..].find(start) {
            let at = from + found;
            if next.starts_with(&before[at..]) {
                text = format!("{}{next}", &before[..at]);
                break;
            }
            from = at + offset(&before[at..], 1);
        }
    }
    let length = text.chars().count();
    if length <= MOST {
        return text;
    }
    let rest = &text[offset(&text, length - REST)..];
    let cut = rest
        .find('\n')
        .filter(|&at| at < rest.len() / 2)
        .or_else(|| rest.find(' '));
    rest[cut.map_or(0, |at| at + 1)..].to_owned()
}

/// The turns of the console, read while one of them can be seen: one request
/// at a time, about twice a second, less often after a failure. A failure
/// shows nothing, because the time in the block goes on without it.
#[derive(Default)]
pub(crate) struct Live {
    turns: HashMap<String, Turn>,
    /// The newest deletion in the snapshot.
    erased: Option<String>,
    asked: bool,
    /// The answer that is under way can be older than a deletion.
    outdated: bool,
    due: Option<Instant>,
    pause: Duration,
    /// The first cell of each line that the last frame drew for a block.
    drawn: RefCell<Vec<(Position, String)>>,
    seen: std::cell::Cell<bool>,
}

impl Live {
    pub(crate) fn turn(&self, id: &str) -> Option<&Turn> {
        self.turns.get(id)
    }
    /// A new snapshot has answered some of the messages.
    pub(crate) fn keep(&mut self, data: &Value) {
        if !self.turns.is_empty() {
            self.turns.retain(|id, _| pending(data, id));
        }
        let newest = items(&data["deleted"]).last();
        let newest = newest.and_then(|deleted| deleted["id"].as_str());
        if newest == self.erased.as_deref() {
            return;
        }
        // What a running turn thinks can quote a conversation that was just
        // deleted. The daemon says no more of it, but an answer that is under
        // way can be older. The next one has the other turns.
        self.erased = newest.map(str::to_owned);
        self.outdated = true;
        self.turns.clear();
    }
    /// Whether to ask the daemon now. The caller reports what came of it.
    fn ask(&mut self, now: Instant) -> bool {
        let ask = self.seen.get() && !self.asked && self.due.is_none_or(|due| due <= now);
        self.asked |= ask;
        self.outdated &= !ask;
        ask
    }
    fn receive(&mut self, data: &Value, result: Result<Value, String>, now: Instant) {
        self.asked = false;
        self.pause = match &result {
            Ok(_) => PAUSE,
            Err(_) => (self.pause.max(PAUSE) * 2).min(LONGEST),
        };
        self.due = Some(now + self.pause);
        if self.outdated {
            return;
        }
        for record in items(&result.unwrap_or_default()["turns"]) {
            // The snapshot decides which messages wait. An answer that is
            // late cannot bring one back.
            let (Some(id), Some(seq)) = (record["id"].as_str(), record["seq"].as_u64()) else {
                continue;
            };
            let last = self.turns.get(id);
            if !pending(data, id) || last.is_some_and(|last| seq <= last.seq) {
                continue;
            }
            let text = plain(record["text"].as_str().unwrap_or_default());
            let turn = Turn {
                phase: record["phase"].as_str().unwrap_or_default().to_owned(),
                since: record["since"].as_u64(),
                seq,
                text: roll(last.map_or("", |last| &last.text), &text),
                tokens: record["tokens"].as_u64().unwrap_or_default(),
            };
            self.turns.insert(id.to_owned(), turn);
        }
    }
    /// The reader has drawn a line of a block here.
    pub(crate) fn mark(&self, at: Position, buffer: &Buffer) {
        if let Some(cell) = buffer.cell(at) {
            let symbol = cell.symbol().to_owned();
            self.drawn.borrow_mut().push((at, symbol));
        }
    }
    /// After everything is drawn: a block can be seen unless a preview, a
    /// panel or a menu covers it.
    pub(crate) fn settle(&self, buffer: &Buffer) {
        self.seen.set(
            self.drawn
                .take()
                .iter()
                .any(|(at, symbol)| symbol != " " && buffer[*at].symbol() == symbol),
        );
    }
}

fn pending(data: &Value, id: &str) -> bool {
    items(&data["exchanges"])
        .iter()
        .any(|x| x["id"] == id && unanswered(&x["status"]))
}

impl crate::shell::App {
    /// A block of the console is on the screen, so its sign and time move.
    pub fn working(&self) -> bool {
        self.live.seen.get() && !self.selecting()
    }
    /// Whether to read GET /v1/live now. An older daemon is not asked.
    pub fn poll_live(&mut self, now: Instant) -> bool {
        self.online
            && self.working()
            && items(&self.data["features"]["live"]).contains(&"turns".into())
            && self.live.ask(now)
    }
    pub fn receive_live(&mut self, result: Result<Value, String>, now: Instant) {
        self.live.receive(&self.data, result, now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../tests/fixtures/console-work.json")).unwrap()
    }
    fn waits(ids: &[&str]) -> Value {
        json!({"exchanges": ids.iter().map(|id| json!({"id":id,"status":"running"})).collect::<Vec<_>>()})
    }
    fn shown() -> Live {
        let live = Live::default();
        live.seen.set(true);
        live
    }
    fn record(id: &str, seq: u64, text: &str) -> Value {
        json!({"id":id,"seq":seq,"phase":"thinking","since":1,"at":1,"text":text})
    }

    #[test]
    fn the_terminal_says_the_same_as_the_app_about_a_turn() {
        let cases = cases();
        assert!(items(&cases["work"]).len() >= 20);
        for case in items(&cases["work"]) {
            let mut live = shown();
            let has = case["turn"].is_object();
            if has {
                let mut turn = case["turn"].clone();
                turn["id"] = json!("x");
                live.receive(&waits(&["x"]), Ok(json!({"turns":[turn]})), Instant::now());
            }
            assert_eq!(live.turn("x").is_some(), has);
            let shows = &case["shows"];
            let status = case["status"].as_str().unwrap();
            let work = work(status, case["at"].as_u64(), live.turn("x"));
            let name = &case["name"];
            assert_eq!(work.label, shows["label"], "{name}");
            assert_eq!(work.waits, shows["waits"], "{name}");
            assert_eq!(work.text, shows["text"], "{name}");
            assert_eq!(work.count.as_deref(), shows["count"].as_str(), "{name}");
            assert_eq!(work.since, shows["since"].as_u64(), "{name}");
        }
    }

    #[test]
    fn a_text_is_plain_and_continues_what_is_shown() {
        let cases = cases();
        assert!(items(&cases["roll"]).len() >= 7 && items(&cases["plain"]).len() >= 4);
        for case in items(&cases["roll"]) {
            let part = |key: &str| case[key].as_str().unwrap();
            assert_eq!(
                roll(part("before"), part("next")),
                part("shows"),
                "{}",
                case["name"]
            );
        }
        for case in items(&cases["plain"]) {
            assert_eq!(
                plain(case["text"].as_str().unwrap()),
                case["shows"],
                "{}",
                case["name"]
            );
        }
        // It never grows without a limit, whatever the script is.
        let words: String = (0..3000).map(|i| format!("词{i} ")).collect();
        let mut text = String::new();
        let all: Vec<char> = words.chars().collect();
        for end in (100..all.len()).step_by(150) {
            let window: String = all[end.saturating_sub(400)..end].iter().collect();
            text = roll(&text, &window);
            assert!(text.chars().count() <= MOST);
            assert!(text.chars().count() >= end.min(REST - 100));
            assert!(all[..end].iter().collect::<String>().ends_with(&text));
            assert!(text.starts_with('词'));
        }
    }

    #[test]
    fn one_request_at_a_time_and_only_for_a_block_that_can_be_seen() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let data = waits(&["x"]);
        let mut live = Live::default();
        assert!(!live.ask(at(0)));
        live.seen.set(true);
        assert!(live.ask(at(0)));
        // A slow answer delays the next request. There is never a second one.
        assert!(!live.ask(at(60_000)));
        live.receive(&data, Ok(json!({"turns":[]})), at(60_000));
        assert!(!live.ask(at(60_499)));
        assert!(live.ask(at(60_500)));
        let mut now = 60_500;
        for pause in [1000, 2000, 4000, 5000, 5000] {
            live.receive(&data, Err("unavailable".into()), at(now));
            assert!(!live.ask(at(now + pause - 1)), "{pause}");
            now += pause;
            assert!(live.ask(at(now)), "{pause}");
        }
        live.receive(&data, Ok(Value::Null), at(now));
        assert!(live.ask(at(now + 500)));
        live.receive(&data, Ok(Value::Null), at(now + 500));
        live.seen.set(false);
        assert!(!live.ask(at(now + 60_000)));
    }

    #[test]
    fn a_late_record_and_a_record_of_another_message_change_nothing() {
        let mut live = shown();
        let now = Instant::now();
        let mut next = |data: &Value, records: Value| {
            live.keep(data);
            live.receive(data, Ok(json!({"turns":records})), now);
            ["x", "y", "z"].map(|id| live.turn(id).map(|t| t.text.clone()))
        };
        let some = |text: &str| Some(text.to_owned());
        let both = waits(&["x", "y"]);
        assert_eq!(
            next(&both, json!([record("x", 5, "a"), record("y", 6, "b")])),
            [some("a"), some("b"), None]
        );
        assert_eq!(
            next(
                &both,
                json!([
                    record("x", 5, "same"),
                    record("y", 4, "late"),
                    record("z", 9, "other"),
                    {"id":"x","seq":"9","text":"no order"},
                    null,
                ])
            ),
            [some("a"), some("b"), None]
        );
        assert_eq!(
            next(&waits(&["y"]), json!([record("x", 10, "c")])),
            [None, some("b"), None]
        );
    }

    #[test]
    fn a_deletion_ends_what_a_running_turn_thinks() {
        let now = Instant::now();
        let mut live = shown();
        let mut data = waits(&["x", "y"]);
        let text = |live: &Live| ["x", "y"].map(|id| live.turn(id).map(|t| t.text.clone()));
        let both = || Ok(json!({"turns":[record("x", 5, "quoted"), record("y", 6, "b")]}));
        let some = |text: &str| Some(text.to_owned());
        for (id, step) in [("one", 0), ("two", 1)] {
            let at = |ms: u64| now + Duration::from_millis(step * 10_000 + ms);
            assert!(live.ask(at(0)));
            live.receive(&data, both(), at(0));
            assert!(live.ask(at(500)));
            // The turns still wait, but the daemon says no more of them.
            data["deleted"] = json!([{"id":"earlier","at":1},{"id":id,"at":2}]);
            live.keep(&data);
            assert_eq!(text(&live), [None, None]);
            // An answer from before the deletion brings nothing back.
            live.receive(&data, both(), at(500));
            assert_eq!(text(&live), [None, None]);
            assert!(live.ask(at(1000)));
            live.receive(&data, Ok(json!({"turns":[record("y", 6, "b")]})), at(1000));
            // The same list says nothing new.
            live.keep(&data);
            assert_eq!(text(&live), [None, some("b")]);
        }
    }
}
