//! The block that stands below a message until the console has answered it.
//! It has the height of the smallest card of a turn, which takes its place.
use super::{Lines, now_ms, span_precise};
use crate::{
    live::{self, Live},
    markdown::wrap_plain_limited,
    theme::*,
    transcript::fit_spans,
};
use ratatui::prelude::*;
use serde_json::Value;

/// Rows of a block, and of a card that may follow it.
pub(crate) const ROWS: usize = 3;
/// One step of the sign in milliseconds, which is one turn of the main loop.
const STEP: u64 = 120;
const SIGNS: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/// Below this the time leaves no room for the step.
const NARROW: usize = 24;

/// A row without text that still takes part in the layout. An empty line
/// would count as the separator between two messages.
pub(super) fn blank() -> Line<'static> {
    Line::from(" ")
}

/// Where a block is in the transcript and what it needs to be drawn again.
pub(crate) struct Block {
    pub(crate) line: usize,
    exchange: String,
    status: String,
    sent: Option<u64>,
}

impl Block {
    /// Every row fits, so that a block never grows. The first cell of the
    /// reader is its margin.
    pub(crate) fn lines(&self, live: &Live, width: usize) -> [Line<'static>; ROWS] {
        let now = now_ms();
        let work = live::work(&self.status, self.sent, live.turn(&self.exchange));
        let (sign, color) = if work.waits {
            ("○", MUTED)
        } else {
            (SIGNS[(now / STEP) as usize % SIGNS.len()], WARN)
        };
        let time = work
            .since
            .filter(|_| width >= NARROW)
            .map(|since| span_precise(now.saturating_sub(since)))
            .unwrap_or_default();
        let room = width.saturating_sub(3 + time.len());
        let mut head = fit_spans(vec![format!("{sign} {}", work.label).fg(color)], room);
        let used: usize = head.iter().map(Span::width).sum();
        head.insert(0, "   ".into());
        if !time.is_empty() {
            head.push(" ".repeat(room.saturating_sub(used)).into());
            head.push(time.fg(MUTED));
        }
        let [first, second] = work.count.map_or_else(
            || tail(work.text, width.saturating_sub(5)),
            |count| [count, String::new()],
        );
        let line = |text: String| {
            if text.is_empty() {
                return blank();
            }
            let mut spans = fit_spans(vec![text.fg(MUTED)], width.saturating_sub(5));
            spans.insert(0, "     ".into());
            Line::from(spans)
        };
        [head.into(), line(first), line(second)]
    }
}

/// The last two rows of a text as the terminal wraps it. Every row begins at
/// the same word while the text grows, so older ones only move up.
fn tail(text: &str, width: usize) -> [String; 2] {
    let mut rows = wrap_plain_limited(text, width, usize::MAX);
    let last = rows.split_off(rows.len().saturating_sub(2));
    let mut last = last.into_iter();
    [
        last.next().unwrap_or_default(),
        last.next().unwrap_or_default(),
    ]
}

/// Begin the block of an unanswered message and remember where it is.
pub(super) fn push(
    lines: &mut Lines,
    blocks: &mut Vec<Block>,
    live: &Live,
    width: usize,
    exchange: &Value,
    sent: Option<u64>,
) {
    let part = |key: &str| exchange[key].as_str().unwrap_or_default().to_owned();
    let block = Block {
        line: lines.len(),
        exchange: part("id"),
        status: part("status"),
        sent,
    };
    lines.extend(block.lines(live, width));
    blocks.push(block);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        shell::{App, Focus},
        transcript::{at_time, stage},
        view,
    };
    use ratatui::{
        Terminal,
        backend::TestBackend,
        crossterm::event::{KeyCode, KeyEvent, KeyModifiers},
    };
    use serde_json::json;
    use std::time::Instant;
    use unicode_width::UnicodeWidthStr;

    const NOW: u64 = 1_790_000_000_040;
    /// Wide characters, an accent of its own and a word longer than a row.
    const TEXT: &str = "Compare the reports of the import. 先比较两次运行的报告，再决定由哪个项目处理。 \
        The cafe\u{301} fixture is https://example.com/a/very/long/address/without/any/space/that/a/row/could/break/at/all/in/a/narrow/terminal \
        and stays plain **text**.\nThen decide which project owns the failing case.";

    /// Two requests, of which the console works on the first.
    fn asked() -> App {
        let mut a = App {
            online: true,
            ..Default::default()
        };
        a.open("main".into());
        a.focus = Focus::Read;
        a.update_snapshot(json!({
            "throughSeq":1,
            "features":{"live":["turns"]},
            "subjects":[{"id":"s","title":"Parser","adapter":"codex","cwd":"/project"}],
            "exchanges":[
                {"id":"x","text":"Check the parser","status":"running"},
                {"id":"y","text":"Which checks are open?","status":"done","kind":"status"}
            ],
            "entries":[
                {"id":"1","role":"You","subject":"main","run":"x","text":"Check the parser","at":NOW-14_000},
                {"id":"2","role":"You","subject":"main","run":"y","text":"Which checks are open?","at":NOW},
                {"id":"3","role":"Console","subject":"main","run":"y","text":"Only one."}
            ],
            "runs":[],
            "inbox":[],
            "timeline":[{"exchange":0,"entries":[]},{"exchange":1,"entries":[2]}]
        }));
        a
    }
    /// The next snapshot, with a change of the present one.
    fn change(a: &mut App, edit: impl FnOnce(&mut Value)) {
        let mut next = a.data.clone();
        next["throughSeq"] = json!(next["throughSeq"].as_u64().unwrap() + 1);
        edit(&mut next);
        a.update_snapshot(next);
    }
    fn dispatched(next: &mut Value) {
        next["exchanges"][0] = json!({"id":"x","text":"Check the parser","status":"done","kind":"dispatch","subject":"s","run":"r"});
        next["runs"] =
            json!([{"id":"r","subject":"s","architect":"codex","status":"running","started":NOW}]);
        next["entries"].as_array_mut().unwrap().push(json!(
            {"id":"4","role":"Console","subject":"main","run":"x","text":"Dispatched · Parser · Press Enter to view"}
        ));
        next["timeline"][0] = json!({"exchange":0,"run":0,"entries":[3]});
    }
    fn report(a: &mut App, seq: u64, record: Value) {
        let mut turn = json!({"id":"x","seq":seq,"since":NOW-1000,"at":NOW,"phase":"thinking"});
        for (key, value) in record.as_object().unwrap() {
            turn[key] = value.clone();
        }
        a.receive_live(Ok(json!({"turns":[turn]})), Instant::now());
    }
    fn draw(a: &App, width: u16, at: u64) -> Vec<String> {
        let mut t = Terminal::new(TestBackend::new(width, 30)).unwrap();
        at_time(at, || t.draw(|f| view::render(f, a)).unwrap());
        let cells = &t.backend().buffer().content;
        cells
            .chunks(width.into())
            .map(|row| row.iter().map(|c| c.symbol()).collect())
            .collect()
    }
    fn row(rows: &[String], text: &str) -> usize {
        rows.iter()
            .position(|row| row.contains(text))
            .unwrap_or_else(|| panic!("{text} in {rows:#?}"))
    }
    fn press(a: &mut App, keys: &str) {
        for key in keys.chars() {
            a.key(KeyEvent::new(KeyCode::Char(key), KeyModifiers::NONE));
        }
    }

    #[test]
    fn a_block_keeps_its_rows_while_the_text_grows() {
        for width in [26, 40, 80, 120] {
            let mut a = asked();
            let empty = draw(&a, width, NOW);
            let place = ["Console · ", "Which checks", "Only one."].map(|text| row(&empty, text));
            assert_eq!(place[1] - place[0], ROWS + 2, "{empty:#?}");
            assert!(empty[place[0]].contains("Working"));
            assert!(empty[place[0]].contains("14s") == (width > 26));
            let mut seq = 1;
            let mut check = |a: &mut App, record: Value| {
                seq += 1;
                report(a, seq, record);
                let (lines, _, blocks) = stage(a, usize::from(width) - 3);
                assert_eq!(blocks.len(), 1);
                for line in &lines[blocks[0].line..][..ROWS] {
                    assert!(line.width() <= usize::from(width) - 2, "{width}: {line}");
                }
                let rows = draw(a, width, NOW);
                assert_eq!(
                    ["Console · ", "Which checks", "Only one."].map(|text| row(&rows, text)),
                    place,
                    "{rows:#?}"
                );
                [1, 2].map(|i| rows[place[0] + i].replace(['│', ' '], ""))
            };
            for phase in ["received", "history", "reading", "dispatching", "other"] {
                assert_eq!(check(&mut a, json!({"phase":phase})), ["", ""]);
            }
            let tokens = check(&mut a, json!({"tokens":1234}));
            assert!(tokens[0].starts_with("about1,200tok"), "{tokens:?}");
            assert_eq!(tokens[1], "");
            assert_eq!(check(&mut a, json!({"text":"Read."})), ["Read.", ""]);
            // What was the last row moves up. It never breaks anew.
            let mut before: Option<[String; 2]> = None;
            let ends: Vec<_> = TEXT.char_indices().map(|(at, _)| at).collect();
            for end in ends.into_iter().skip(60).step_by(3) {
                let shown = check(&mut a, json!({"text":&TEXT[..end]}));
                if let Some(before) = before.filter(|b| b[0] != shown[0]) {
                    let room = usize::from(width) / 2;
                    assert!(
                        before[1].starts_with(&shown[0]) || shown[0].starts_with(&before[1]),
                        "{width}: {before:?} {shown:?} {room}"
                    );
                }
                before = Some(shown);
            }
            let last = check(&mut a, json!({"text":TEXT}));
            assert!(last.concat().ends_with("failingcase."), "{last:?}");
        }
    }

    #[test]
    fn the_card_of_a_turn_takes_the_place_of_the_block() {
        for width in [40, 80, 120] {
            let mut a = asked();
            report(&mut a, 1, json!({"phase":"dispatching","text":TEXT}));
            let before = draw(&a, width, NOW);
            change(&mut a, dispatched);
            let after = draw(&a, width, NOW);
            let card = row(&after, "Architect-Codex");
            assert_eq!(card, row(&before, "Console · Dispatching"));
            assert_eq!(row(&after, "Which checks"), row(&before, "Which checks"));
            assert!(!after.concat().contains("Dispatch"), "{after:#?}");
            assert!(!a.working() && a.live.turn("x").is_none());
            // Everything above and below is the same.
            let around = |rows: &[String]| {
                let mut rows = rows[..rows.len() - 1].to_vec();
                rows.remove(0);
                rows.drain(card - 1..card - 1 + ROWS);
                rows
            };
            assert_eq!(around(&after), around(&before));
        }
        // An answer ends the block in one step too.
        let mut a = asked();
        draw(&a, 80, NOW);
        change(&mut a, |next| {
            next["exchanges"][0]["status"] = json!("done");
            next["exchanges"][0]["kind"] = json!("failed");
            next["entries"].as_array_mut().unwrap().push(json!(
                {"id":"4","role":"Console","subject":"main","run":"x","text":"No model answered."}
            ));
            next["timeline"][0]["entries"] = json!([3]);
        });
        let rows = draw(&a, 80, NOW);
        assert!(rows.concat().contains("No model answered.") && rows.concat().contains("Failed"));
        assert!(!rows.concat().contains("Working") && !a.working());
    }

    #[test]
    fn the_question_about_an_archived_conversation_takes_the_place_of_the_block() {
        let question = concat!(
            "Do you mean this archived conversation? Nothing was sent.\n",
            "Parser\nProject · /project\nLast activity · 2026-01-02"
        );
        for width in [40, 80, 120] {
            let mut a = asked();
            report(&mut a, 1, json!({"text":TEXT}));
            let before = draw(&a, width, NOW);
            // Archived during the turn, which has read about it.
            change(&mut a, |next| {
                let mut s = next["subjects"][0].take();
                s["at"] = json!(NOW);
                next["archived"] = json!([s]);
                next["subjects"] = json!([]);
            });
            assert!(a.live.turn("x").is_some(), "the turn still works");
            change(&mut a, |next| {
                next["exchanges"][0]["status"] = json!("done");
                next["exchanges"][0]["kind"] = json!("choose");
                next["entries"].as_array_mut().unwrap().push(json!(
                    {"id":"4","role":"Console","subject":"main","run":"x","text":question}
                ));
                next["inbox"] = json!([{"id":"4","subject":"main","source":"x","questionId":"q",
                    "kind":"question","text":question,"form":{"choices":["Continue the old conversation"]}}]);
                next["timeline"][0]["entries"] = json!([3]);
            });
            let after = draw(&a, width, NOW);
            let block = row(&before, "Console · Thinking");
            let asks = row(&after, "Do you mean this");
            assert!(asks == block || asks == block + 1, "{after:#?}");
            let nothing_left = |a: &App, rows: &[String]| {
                assert!(!a.working() && a.live.turn("x").is_none());
                for old in ["Console · ", "failing case"] {
                    assert!(!rows.concat().contains(old), "{old}: {rows:#?}");
                }
            };
            nothing_left(&a, &after);
            // No model decides about the answer, so no block appears again.
            change(&mut a, |next| {
                next["exchanges"].as_array_mut().unwrap().push(json!(
                    {"id":"z","text":"Continue the old conversation","status":"done","kind":"dispatch"}
                ));
                next["inbox"] = json!([]);
                next["timeline"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"exchange":2,"entries":[]}));
            });
            let rows = draw(&a, width, NOW);
            row(&rows, "Continue the old conversation");
            nothing_left(&a, &rows);
        }
    }

    #[test]
    fn the_note_of_a_dispatch_is_left_out_only_when_the_turn_shows_its_work() {
        let shows = |edit: &dyn Fn(&mut Value)| {
            let mut a = asked();
            change(&mut a, |next| {
                dispatched(next);
                edit(next);
            });
            draw(&a, 100, NOW).concat().contains("Dispatched · Parser")
        };
        assert!(!shows(&|_| {}));
        // Its text does not matter, and another note of the turn stays.
        let mut a = asked();
        change(&mut a, |next| {
            dispatched(next);
            next["entries"][3]["text"] = json!("Passed on");
            next["entries"].as_array_mut().unwrap().push(json!(
                {"id":"5","role":"Error","subject":"main","run":"r","text":"Dispatched · Parser"}
            ));
            next["timeline"][0]["entries"] = json!([3, 4]);
        });
        let rows = draw(&a, 100, NOW).concat();
        assert!(!rows.contains("Passed on") && rows.contains("Dispatched · Parser"));
        // Nothing else tells where the request went.
        assert!(shows(&|next| next["timeline"][0]["run"] = Value::Null));
        assert!(shows(&|next| next["runs"][0]["parent"] = json!("other")));
        // The card of an earlier attempt or a reply of the project does.
        assert!(!shows(&|next| {
            next["timeline"][0]["run"] = Value::Null;
            next["timeline"][0]["previous"] = json!({"run":0,"segment":0});
        }));
        assert!(!shows(&|next| {
            next["timeline"][0]["run"] = Value::Null;
            next["timeline"][0]["entries"] = json!([3, 4]);
            next["entries"].as_array_mut().unwrap().push(json!(
                {"id":"5","role":"Architect","architect":"codex","subject":"s","run":"r","text":"Done"}
            ));
        }));
        // What the project got decides nothing. It can come from several
        // messages. After an adoption, of a saved request or of a part of the
        // message, the daemon marks the note that says which one was sent.
        for text in [
            "Check the parser",
            "An earlier request\nCheck the parser",
            "An earlier request",
            "the parser",
        ] {
            for marked in [false, true] {
                let note = shows(&|next| {
                    next["runs"][0]["text"] = json!(text);
                    if marked {
                        next["exchanges"][0]["previewsRequest"] = json!(true);
                    }
                });
                assert_eq!(note, marked, "{text}");
            }
        }
        // A message to a running turn, an answer, and a note that waits to be read.
        assert!(shows(&|next| next["exchanges"][0]["inputId"] = json!("i")));
        assert!(shows(&|next| next["exchanges"][0]["kind"] = json!("status")));
        assert!(shows(&|next| next["exchanges"][0]["run"] = Value::Null));
        assert!(shows(
            &|next| next["inbox"] = json!([{"id":"4","kind":"unread"}])
        ));
    }

    #[test]
    fn the_sign_follows_the_clock_and_nothing_else_is_drawn_again() {
        let mut a = asked();
        change(&mut a, |next| {
            next["exchanges"][1]["status"] = json!("queued");
            next["timeline"][1]["entries"] = json!([]);
        });
        report(&mut a, 1, json!({"text":"Read."}));
        let first = draw(&a, 80, NOW);
        let at = row(&first, "Console · Thinking");
        let waits = row(&first, "Console · Received");
        let sign =
            |rows: &[String], at: usize| rows[at].trim_matches(['│', '▎', ' ']).chars().next();
        assert_eq!(draw(&a, 80, NOW + STEP - 1), first);
        let mut signs = vec![];
        for i in 0..10 {
            let rows = draw(&a, 80, NOW + i * STEP);
            signs.push(sign(&rows, at).unwrap());
            assert_eq!(sign(&rows, waits), Some('○'));
            for (y, (now, before)) in rows.iter().zip(&first).enumerate() {
                assert!(
                    now == before || y == at || y == waits,
                    "{y}: {now} {before}"
                );
            }
        }
        signs.sort();
        signs.dedup();
        assert_eq!(signs.len(), SIGNS.len());
        assert!(first[at].contains("14s") && first[waits].contains("0s"));
        assert!(draw(&a, 80, NOW + 60_000)[at].contains("1m 14s"));
    }

    #[test]
    fn only_a_block_that_can_be_seen_moves_and_asks() {
        let asks = |a: &mut App| {
            draw(a, 80, NOW);
            // Free the only request again, whatever it was.
            let asks = a.poll_live(Instant::now());
            a.receive_live(
                Ok(Value::Null),
                Instant::now() - std::time::Duration::from_secs(1),
            );
            (a.working(), asks)
        };
        let mut a = asked();
        assert!(!a.working() && !a.poll_live(Instant::now()));
        assert_eq!(asks(&mut a), (true, true));
        // The help and the inbox cover it, a small menu does not.
        for key in ["h", "n"] {
            press(&mut a, " ");
            press(&mut a, key);
            assert!(!a.overlay.is_empty());
            assert_eq!(asks(&mut a), (false, false), "{key}");
            a.key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
        }
        press(&mut a, " ");
        assert_eq!(asks(&mut a), (true, true));
        a.key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
        // A selection holds still.
        press(&mut a, "v");
        let held = draw(&a, 80, NOW);
        assert_eq!(asks(&mut a), (false, false));
        assert_eq!(draw(&a, 80, NOW + 5 * STEP), held);
        a.key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
        assert_eq!(asks(&mut a), (true, true));
        // It goes on without a connection, but nobody is asked.
        a.online = false;
        assert_eq!(asks(&mut a), (true, false));
        a.online = true;
        a.data["features"] = json!({"send":["queue"]});
        assert_eq!(asks(&mut a), (true, false));
        a.data["features"] = json!({"live":["turns"]});
        // Folded, above the screen, or behind a project it is not there.
        a.console_folds.insert("exchange:x".into());
        a.revision += 1;
        let folded = draw(&a, 80, NOW);
        assert!(folded.concat().contains("Console · Working"), "{folded:#?}");
        assert_eq!(asks(&mut a), (false, false));
        a.console_folds.clear();
        a.revision += 1;
        assert_eq!(asks(&mut a), (true, true));
        change(&mut a, |next| {
            next["entries"][2]["text"] = json!("line\n\n".repeat(60));
        });
        assert_eq!(asks(&mut a), (false, false));
        press(&mut a, "gg");
        assert_eq!(asks(&mut a), (true, true));
        a.open("s".into());
        assert_eq!(asks(&mut a), (false, false));
        a.open("main".into());
        assert_eq!(asks(&mut a), (true, true));
        change(&mut a, dispatched);
        assert_eq!(asks(&mut a), (false, false));
    }

    #[test]
    fn rolling_text_moves_neither_the_reader_nor_the_cursor() {
        let mut a = asked();
        draw(&a, 80, NOW);
        // The cursor is on the last word of the second row.
        report(&mut a, 1, json!({"text":TEXT}));
        draw(&a, 80, NOW);
        press(&mut a, "ggjjjjj$");
        let reader = |a: &App| {
            let reader = a.draft().reader.borrow();
            (reader.message(), reader.painted_top)
        };
        let before = (reader(&a), draw(&a, 80, NOW));
        for (seq, text) in [(2, "Short."), (3, ""), (4, TEXT)] {
            report(&mut a, seq, json!({"id":"x","text":text}));
            draw(&a, 80, NOW);
            assert_eq!(reader(&a), before.0, "{text}");
        }
        assert!(TEXT.width() > 200);
    }
}
