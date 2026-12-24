//! Full-screen presentation with region scrolling and cell-level repairs.
use aeolus_tui::view::{Drawn, ReaderViewport};
use ratatui::backend::{Backend, CrosstermBackend};
use ratatui::buffer::{Buffer, Cell, CellWidth};
use ratatui::layout::Position;
use ratatui::{Frame, Terminal};
use std::borrow::Cow;
use std::io::{self, Write};
use unicode_width::UnicodeWidthStr;

pub(super) struct Screen {
    terminal: Terminal<CrosstermBackend<io::Stdout>>,
    previous: Buffer,
    viewport: Option<ReaderViewport>,
    caret: Option<Position>,
    enhanced: bool,
    output: Vec<u8>,
}

// Request synchronized updates (DEC private mode 2026) on the same
// terminal families as region scrolling. Older implementations can
// ignore the private mode and display the ordinary commands inside it.
const BEGIN_UPDATE: &[u8] = b"\x1b[?2026h";
const END_UPDATE: &[u8] = b"\x1b[?2026l";

// The caret in INSERT is the terminal's own cursor. Select a steady bar
// (DECSCUSR 6). On exit, 0 returns to the shape the user configured.
const HIDE_CARET: &[u8] = b"\x1b[?25l";
const SHOW_CARET: &[u8] = b"\x1b[?25h";
const BAR_CARET: &[u8] = b"\x1b[6 q";
const DEFAULT_CARET: &[u8] = b"\x1b[0 q";

fn supports_regions(term: &str) -> bool {
    matches!(
        term.split('-').next(),
        Some("xterm" | "screen" | "tmux" | "alacritty" | "foot" | "kitty" | "wezterm")
    )
}

pub(super) fn init() -> io::Result<Screen> {
    use ratatui::crossterm::terminal::{EnterAlternateScreen, enable_raw_mode};
    let enhanced = std::env::var("TERM").is_ok_and(|term| supports_regions(&term));
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if enhanced {
            reset_update(&mut io::stdout());
        }
        restore();
        hook(info);
    }));
    enable_raw_mode()?;
    let start = || {
        ratatui::crossterm::execute!(io::stdout(), EnterAlternateScreen)?;
        let mut terminal = Terminal::new(CrosstermBackend::new(io::stdout()))?;
        // NORMAL and VISUAL paint their cursor into the cell grid. Only
        // INSERT shows the terminal's cursor.
        terminal.hide_cursor()?;
        Ok(Screen {
            terminal,
            previous: Buffer::default(),
            viewport: None,
            caret: None,
            enhanced,
            output: Vec::with_capacity(8192),
        })
    };
    start().inspect_err(|_| restore())
}

/// Leave the terminal as the user had it. Every exit has to come through
/// here, because `ratatui::restore` ignores the cursor's shape and visibility.
pub(super) fn restore() {
    let mut out = io::stdout();
    let _ = out.write_all(&[DEFAULT_CARET, SHOW_CARET].concat());
    let _ = out.flush();
    ratatui::restore();
}

impl Screen {
    pub(super) fn draw(&mut self, render: impl FnOnce(&mut Frame) -> Drawn) -> io::Result<()> {
        // Ratatui's standard draw compares against an immutable prior frame.
        // Use its manual frame API so the comparison surface can move with
        // the terminal. Swap the two cell grids instead of cloning the screen.
        self.terminal.autoresize()?;
        let next = render(&mut self.terminal.get_frame());
        let current = self.terminal.current_buffer_mut();
        encode(
            &mut self.output,
            &mut self.previous,
            current,
            self.viewport.as_ref().zip(next.reader.as_ref()),
            (self.caret, next.caret),
            self.enhanced,
        )?;
        std::mem::swap(current, &mut self.previous);
        current.reset();
        self.viewport = next.reader;
        self.caret = next.caret;
        present(self.terminal.backend_mut(), &self.output)
    }
}

fn encode(
    output: &mut Vec<u8>,
    previous: &mut Buffer,
    current: &Buffer,
    viewports: Option<(&ReaderViewport, &ReaderViewport)>,
    (from, to): (Option<Position>, Option<Position>),
    enhanced: bool,
) -> io::Result<()> {
    output.clear();
    // A single write can span several PTY reads. Enclose both the
    // scroll and the repairs, including ordinary sidebar cell diffs.
    if enhanced {
        output.extend_from_slice(BEGIN_UPDATE);
    }
    let prefix = output.len();
    // Painting moves the cursor through every changed cell.
    if from.is_some() {
        output.extend_from_slice(HIDE_CARET);
    }
    let hidden = output.len();
    if previous.area != current.area {
        *previous = Buffer::empty(current.area);
    } else if enhanced && let Some((old, new)) = viewports {
        shift(output, previous, current, old, new)?;
    }
    paint(
        &mut CrosstermBackend::new(&mut *output),
        updates(previous, current),
    )?;
    let painted = output.len() > hidden;
    if let Some(at) = to {
        if !painted {
            // Nothing to hide from. A move alone must not flicker.
            output.truncate(prefix);
        }
        if painted || from != to {
            if from.is_none() {
                output.extend_from_slice(BAR_CARET);
            }
            write!(output, "\x1b[{};{}H", at.y + 1, at.x + 1)?;
            output.extend_from_slice(SHOW_CARET);
        }
    }
    if output.len() == prefix {
        output.clear();
    } else if enhanced {
        output.extend_from_slice(END_UPDATE);
    }
    Ok(())
}

fn reset_update(writer: &mut impl Write) {
    // A short write may have left both margins and synchronization active.
    let _ = writer.write_all(b"\x1b[r");
    let _ = writer.write_all(END_UPDATE);
    let _ = writer.flush();
}

fn present(writer: &mut impl Write, output: &[u8]) -> io::Result<()> {
    if output.is_empty() {
        return Ok(());
    }
    writer
        .write_all(output)
        .and_then(|_| writer.flush())
        .inspect_err(|_| {
            if output.starts_with(BEGIN_UPDATE) {
                reset_update(writer);
            }
        })
}

// Vertical margins move whole rows. Even in a single write, a terminal
// can display the displaced background before a later repair reaches it.
// Only move rows owned entirely by this reader.
fn shift(
    backend: &mut impl Write,
    previous: &mut Buffer,
    current: &Buffer,
    prior: &ReaderViewport,
    next: &ReaderViewport,
) -> io::Result<()> {
    let area = prior.area;
    let (from, to) = (prior.top, next.top);
    let amount = from.abs_diff(to);
    if area.x != current.area.x
        || area.width != current.area.width
        || area != next.area
        || prior.subject != next.subject
        || amount == 0
        || amount > usize::from(area.height) / 2
    {
        return Ok(());
    }
    let width = usize::from(current.area.width);
    let rows = area.top()..area.bottom();
    let cells = usize::from(rows.start) * width..usize::from(rows.end) * width;
    let old = &mut previous.content[cells.clone()];
    let new = &current.content[cells];
    let by = amount * width;
    let split = old.len() - by;
    let (moved, target) = if to > from {
        (&old[by..], &new[..split])
    } else {
        (&old[..split], &new[by..])
    };
    // A jump, an unrelated redraw or repeated rows can be cheaper as a
    // normal diff. Charge a full row for each newly exposed line.
    let repairs = by + moved.iter().zip(target).filter(|(x, y)| x != y).count();
    if old
        .iter()
        .zip(new)
        .filter(|(x, y)| x != y)
        .nth(repairs)
        .is_none()
    {
        return Ok(());
    }
    // DECSTBM uses inclusive, one-based margins. Reset them before any
    // cursor addressing. SU / SD fill exposed rows with default cells.
    let direction = if to > from { 'S' } else { 'T' };
    write!(
        backend,
        "\x1b[{};{}r\x1b[{amount}{direction}\x1b[r",
        rows.start + 1,
        rows.end
    )?;
    if to > from {
        old.rotate_left(by);
        old[split..].fill(Cell::default());
    } else {
        old.rotate_right(by);
        old[..by].fill(Cell::default());
    }
    Ok(())
}

fn updates<'a>(
    previous: &'a Buffer,
    current: &'a Buffer,
) -> impl Iterator<Item = (u16, u16, &'a Cell)> {
    previous.diff_iter(current).flat_map(move |(x, y, cell)| {
        // A wide glyph can cover the start of the old one a column to
        // its right. The diff skips that start, so it misses the old
        // background on the newly exposed blank. Changed cells already
        // have their own update.
        let exposed = (current.area.right() - x > 2
            && cell.cell_width() == 2
            && previous[(x + 1, y)].cell_width() == 2
            && current[(x + 2, y)] == Cell::EMPTY
            && previous[(x + 2, y)] == Cell::EMPTY)
            .then(|| (x + 2, y, &current[(x + 2, y)]));
        std::iter::once((x, y, cell)).chain(exposed)
    })
}

fn paint<'a, W: Write>(
    backend: &mut CrosstermBackend<W>,
    content: impl Iterator<Item = (u16, u16, &'a Cell)>,
) -> io::Result<()> {
    let runs = packed(content);
    // Crossterm emits attribute resets even for an empty iterator.
    if runs.is_empty() {
        return Ok(());
    }
    backend.draw(runs.iter().map(|(x, y, cell)| (*x, *y, cell.as_ref())))
}

// Crossterm's backend expects the next symbol one column to the right.
// A wide glyph advances by two, causing an absolute cursor move for every
// following glyph. Join only contiguous, identically styled wide cells.
// Leave gaps, row boundaries, overlays and cursor cells exactly addressed.
fn packed<'a>(cells: impl Iterator<Item = (u16, u16, &'a Cell)>) -> Vec<(u16, u16, Cow<'a, Cell>)> {
    let mut cells = cells.peekable();
    let mut output = Vec::new();
    let mut symbols = String::new();
    let wide = |cell: &Cell| !cell.symbol().is_ascii() && cell.symbol().width() == 2;
    while let Some((x, y, cell)) = cells.next() {
        let mut run = Cow::Borrowed(cell);
        if wide(cell) {
            let mut next = x.saturating_add(2);
            symbols.clear();
            while let Some((_, _, other)) = cells.next_if(|&(col, row, other)| {
                col == next && row == y && other.style() == cell.style() && wide(other)
            }) {
                if symbols.is_empty() {
                    symbols.push_str(cell.symbol());
                }
                symbols.push_str(other.symbol());
                next = next.saturating_add(2);
            }
            if !symbols.is_empty() {
                run.to_mut().set_symbol(&symbols);
            }
        }
        output.push((x, y, run));
    }
    output
}

#[test]
fn adjacent_wide_cells_do_not_need_individual_cursor_moves() {
    let mut cell = Cell::default();
    cell.set_symbol("字");
    let mut out = Vec::new();
    let mut backend = CrosstermBackend::new(&mut out);
    paint(&mut backend, (0..80).map(|n| (n * 2, 0, &cell))).unwrap();
    let output = String::from_utf8(out).unwrap();
    assert!(output.contains(&"字".repeat(80)));
    assert_eq!(output.matches('H').count(), 1);
}

#[test]
fn wide_output_preserves_cursor_style_gaps_and_lines() {
    use ratatui::style::Color;
    let mut normal = Cell::default();
    normal.set_symbol("测");
    let mut cursor = normal.clone();
    cursor.set_bg(Color::Red);
    let mut narrow = Cell::default();
    narrow.set_symbol("a");
    let runs = packed(
        [
            (0, 0, &normal),
            (2, 0, &normal),
            (4, 0, &cursor),
            (6, 0, &normal),
            (10, 0, &normal),
            (12, 1, &normal),
            (14, 1, &narrow),
            (15, 1, &normal),
        ]
        .into_iter(),
    );
    let got = runs
        .iter()
        .map(|(x, y, c)| (*x, *y, c.symbol()))
        .collect::<Vec<_>>();
    assert_eq!(
        got,
        [
            (0, 0, "测测"),
            (4, 0, "测"),
            (6, 0, "测"),
            (10, 0, "测"),
            (12, 1, "测"),
            (14, 1, "a"),
            (15, 1, "测")
        ]
    );
    assert_eq!(runs[1].2.bg, Color::Red);
    assert_eq!(normal.symbol(), "测");
}

#[cfg(test)]
mod scroll_tests {
    use super::*;
    use ratatui::{
        layout::Rect,
        style::{Color, Style},
    };

    const OFF: (Option<Position>, Option<Position>) = (None, None);

    fn viewport(top: usize) -> ReaderViewport {
        ReaderViewport {
            subject: "subject".into(),
            area: Rect::new(0, 1, 40, 8),
            top,
        }
    }

    fn screen(top: usize) -> Buffer {
        let mut b = Buffer::empty(Rect::new(0, 0, 40, 10));
        b.set_string(0, 0, "Header", Style::default());
        b.set_string(0, 9, "Input", Style::default());
        for y in 1..9 {
            let n = top + usize::from(y);
            let text = char::from(b'a' + n as u8).to_string().repeat(32);
            b.set_string(0, y, y.to_string(), Style::default());
            b.set_string(
                2,
                y,
                format!("界{text}字"),
                Style::default().fg(Color::Cyan),
            );
            b.set_string(38, y, format!("|{y}"), Style::default());
        }
        b[(4, 2)].set_bg(Color::Red);
        b
    }

    #[test]
    fn updates_enclose_margins_and_repairs_but_skip_empty_frames() {
        let mut out = Vec::new();
        let after = screen(5);
        let pair = (viewport(4), viewport(5));
        let views = Some((&pair.0, &pair.1));
        encode(&mut out, &mut screen(4), &after, views, OFF, true).unwrap();
        assert!(out.starts_with(b"\x1b[?2026h\x1b[2;9r\x1b[1S\x1b[r"));
        assert!(out.ends_with(b"\x1b[0m\x1b[?2026l"));
        encode(&mut out, &mut screen(5), &after, None, OFF, true).unwrap();
        assert!(out.is_empty());

        // Ordinary commands are identical with synchronization disabled.
        // Changing pane width must not trigger a region scroll.
        let mut plain = Vec::new();
        encode(&mut plain, &mut screen(4), &after, views, OFF, false).unwrap();
        assert!(plain.starts_with(b"\x1b[2;"));
        let mut sidebar = viewport(5);
        sidebar.area.width -= 1;
        encode(
            &mut out,
            &mut screen(4),
            &after,
            Some((&pair.0, &sidebar)),
            OFF,
            true,
        )
        .unwrap();
        assert_eq!(out, [BEGIN_UPDATE, &plain, END_UPDATE].concat());
    }

    #[test]
    fn interrupted_update_resets_margins_and_releases_the_display() {
        #[derive(Default)]
        struct Partial(Vec<u8>);
        impl Write for Partial {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                if bytes.starts_with(b"cells") {
                    return Err(io::Error::other("interrupted frame"));
                }
                let n = bytes.len().min(BEGIN_UPDATE.len());
                self.0.extend_from_slice(&bytes[..n]);
                Ok(n)
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let mut writer = Partial::default();
        let err = present(&mut writer, b"\x1b[?2026hcells\x1b[?2026l").unwrap_err();
        assert_eq!(err.to_string(), "interrupted frame");
        assert_eq!(writer.0, b"\x1b[?2026h\x1b[r\x1b[?2026l");
    }

    #[test]
    fn partial_width_scroll_updates_only_reader_cells() {
        for (x, width) in [(2, 36), (2, 38), (0, 38)] {
            let reader = |top| ReaderViewport {
                area: Rect::new(x, 1, width, 8),
                ..viewport(top)
            };
            for (from, to) in [(5, 4), (4, 6)] {
                let mut before = screen(from);
                let mut after = screen(to);
                for frame in [&mut before, &mut after] {
                    frame.set_string(0, 3, "界", Style::default().bg(Color::Blue));
                    frame.set_string(38, 6, "字", Style::default().bg(Color::Blue));
                }
                let original = before.clone();
                let mut bytes = vec![];
                let next = reader(to);
                shift(&mut bytes, &mut before, &after, &reader(from), &next).unwrap();
                assert!(bytes.is_empty(), "whole rows moved for a partial reader");
                assert_eq!(before, original);
                let changes: Vec<_> = updates(&original, &after).collect();
                assert!(!changes.is_empty());
                for (col, row, cell) in changes {
                    assert!(next.area.contains((col, row).into()));
                    before[(col, row)] = cell.clone();
                }
                assert_eq!(before, after);
            }
        }
    }

    #[test]
    fn overlapping_wide_glyphs_clear_the_exposed_background_once() {
        let mut previous = Buffer::empty(Rect::new(0, 0, 3, 2));
        previous.set_string(1, 0, "前", Style::default().bg(Color::Blue));
        previous.set_string(1, 1, "前", Style::default().bg(Color::Blue));
        let mut current = Buffer::empty(previous.area);
        current.set_string(0, 0, "后", Style::default());
        current.set_string(0, 1, "后x", Style::default());
        let changed = updates(&previous, &current)
            .map(|(x, y, c)| (x, y, c.symbol(), c.bg))
            .collect::<Vec<_>>();
        assert_eq!(
            changed,
            [
                (0, 0, "后", Color::Reset),
                (2, 0, " ", Color::Reset),
                (0, 1, "后", Color::Reset),
                (2, 1, "x", Color::Reset),
            ]
        );
        assert_eq!(updates(&current, &current).count(), 0);
    }

    #[test]
    fn scroll_repairs_cursor_and_stationary_columns_in_both_directions() {
        for (from, to, sequence) in [(2, 4, "2S"), (4, 3, "1T")] {
            let mut before = screen(from);
            let after = screen(to);
            let mut bytes = Vec::new();
            shift(
                &mut bytes,
                &mut before,
                &after,
                &viewport(from),
                &viewport(to),
            )
            .unwrap();
            assert_eq!(bytes, format!("\x1b[2;9r\x1b[{sequence}\x1b[r").as_bytes());
            let changes = before.diff(&after);
            let exposed = from.abs_diff(to);
            assert!(changes.len() <= 40 * exposed + 2 * 8 + 2);
            for &(x, y, cell) in &changes {
                assert!((1..9).contains(&y));
                before[(x, y)] = cell.clone();
            }
            assert_eq!(before, after);
        }
    }

    #[test]
    fn ordinary_diff_for_non_motion_resize_tab_jump_and_sparse_change() {
        let before = screen(4);
        let mut other = viewport(5);
        other.subject = "other".into();
        let mut resized = viewport(5);
        resized.area.width -= 1;
        for next in [
            viewport(4),
            viewport(15),
            other,
            resized,
            viewport(usize::MAX),
        ] {
            let mut bytes = vec![];
            let mut b = before.clone();
            shift(&mut bytes, &mut b, &screen(5), &viewport(4), &next).unwrap();
            assert!(bytes.is_empty());
            assert_eq!(b, before);
        }
        let mut sparse = before.clone();
        sparse[(6, 4)].set_symbol("Z");
        let mut bytes = vec![];
        let mut b = before.clone();
        shift(&mut bytes, &mut b, &sparse, &viewport(4), &viewport(5)).unwrap();
        assert!(bytes.is_empty());
        assert_eq!(b, before);
        assert!(supports_regions("tmux-256color") && supports_regions("xterm-kitty"));
        assert!(!supports_regions("dumb") && !supports_regions("") && !supports_regions("unknown"));
    }
}

#[cfg(test)]
mod caret_tests {
    use super::*;
    use ratatui::{layout::Rect, style::Style};

    fn grid(text: &str) -> Buffer {
        let mut b = Buffer::empty(Rect::new(0, 0, 12, 3));
        b.set_string(0, 1, text, Style::default());
        b
    }

    /// The bytes for one frame, without and with synchronized updates.
    fn frames(
        before: &str,
        after: &str,
        from: Option<(u16, u16)>,
        to: Option<(u16, u16)>,
    ) -> [String; 2] {
        let carets = (from.map(Position::from), to.map(Position::from));
        [false, true].map(|enhanced| {
            // A frame must not depend on what the reused buffer still holds.
            let mut out = b"stale".to_vec();
            let (mut previous, current) = (grid(before), grid(after));
            encode(&mut out, &mut previous, &current, None, carets, enhanced).unwrap();
            String::from_utf8(out).unwrap()
        })
    }

    fn both(plain: &str) -> [String; 2] {
        [plain.to_owned(), format!("\x1b[?2026h{plain}\x1b[?2026l")]
    }

    #[test]
    fn a_new_caret_selects_the_bar_before_it_is_shown() {
        assert_eq!(
            frames("ab", "ab", None, Some((4, 2))),
            both("\x1b[6 q\x1b[3;5H\x1b[?25h")
        );
    }

    #[test]
    fn a_caret_moves_without_repainting_or_hiding() {
        assert_eq!(
            frames("ab", "ab", Some((4, 2)), Some((0, 0))),
            both("\x1b[1;1H\x1b[?25h")
        );
    }

    #[test]
    fn changed_cells_are_painted_while_the_caret_is_hidden() {
        let [cells, _] = frames("ab", "ax", None, None);
        assert!(cells.starts_with("\x1b[2;2H") && cells.contains('x'));
        assert!(!cells.contains("\x1b[?25") && !cells.contains(" q"));
        // Painting leaves the cursor behind the last cell, so an unmoved
        // caret has to be addressed again.
        for to in [(4, 2), (5, 2)] {
            assert_eq!(
                frames("ab", "ax", Some((4, 2)), Some(to)),
                both(&format!("\x1b[?25l{cells}\x1b[3;{}H\x1b[?25h", to.0 + 1))
            );
        }
        assert_eq!(
            frames("ab", "ax", None, Some((4, 2))),
            both(&format!("{cells}\x1b[6 q\x1b[3;5H\x1b[?25h"))
        );
        assert_eq!(
            frames("ab", "ax", Some((4, 2)), None),
            both(&format!("\x1b[?25l{cells}"))
        );
    }

    #[test]
    fn a_removed_caret_is_only_hidden() {
        assert_eq!(frames("ab", "ab", Some((4, 2)), None), both("\x1b[?25l"));
    }

    #[test]
    fn an_unchanged_frame_writes_nothing_with_or_without_a_caret() {
        for caret in [None, Some((4, 2))] {
            assert_eq!(frames("ab", "ab", caret, caret), ["", ""]);
        }
    }

    #[test]
    fn a_resized_screen_repaints_and_places_the_caret_again() {
        let at = Some(Position::new(1, 1));
        let mut out = Vec::new();
        let mut previous = Buffer::empty(Rect::new(0, 0, 20, 5));
        encode(&mut out, &mut previous, &grid("ab"), None, (at, at), true).unwrap();
        let text = String::from_utf8(out).unwrap();
        assert!(text.starts_with("\x1b[?2026h\x1b[?25l\x1b[2;1Hab"));
        assert!(text.ends_with("\x1b[2;2H\x1b[?25h\x1b[?2026l"));
    }

    #[test]
    fn a_region_scroll_runs_between_hiding_and_showing_the_caret() {
        let rows = |top: usize| {
            let mut b = Buffer::empty(Rect::new(0, 0, 12, 10));
            for y in 0..8 {
                let c = char::from(b'a' + (top + y) as u8).to_string();
                b.set_string(0, y as u16, c.repeat(12), Style::default());
            }
            b
        };
        let view = |top| ReaderViewport {
            subject: "s".into(),
            area: Rect::new(0, 0, 12, 8),
            top,
        };
        let (old, new) = (view(1), view(2));
        let at = Some(Position::new(3, 9));
        let mut out = Vec::new();
        encode(
            &mut out,
            &mut rows(1),
            &rows(2),
            Some((&old, &new)),
            (at, at),
            true,
        )
        .unwrap();
        let text = String::from_utf8(out).unwrap();
        assert!(text.starts_with("\x1b[?2026h\x1b[?25l\x1b[1;8r\x1b[1S\x1b[r"));
        assert!(text.ends_with("\x1b[10;4H\x1b[?25h\x1b[?2026l"));
    }
}
