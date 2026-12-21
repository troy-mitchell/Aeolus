//! Keep the cell diff intact and batch adjacent output only at the terminal.
use ratatui::backend::{Backend, ClearType, CrosstermBackend, WindowSize};
use ratatui::buffer::Cell;
use ratatui::layout::{Position, Size};
use std::borrow::Cow;
use std::io::{self, BufWriter, Write};
use unicode_width::UnicodeWidthStr;

pub(super) struct Output<W: Write>(CrosstermBackend<W>);

pub(super) fn init() -> io::Result<ratatui::Terminal<Output<BufWriter<io::Stdout>>>> {
    use ratatui::crossterm::terminal::{EnterAlternateScreen, enable_raw_mode};
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        ratatui::restore();
        hook(info);
    }));
    enable_raw_mode()?;
    let start = || {
        ratatui::crossterm::execute!(io::stdout(), EnterAlternateScreen)?;
        let writer = BufWriter::with_capacity(64 * 1024, io::stdout());
        ratatui::Terminal::new(Output(CrosstermBackend::new(writer)))
    };
    start().inspect_err(|_| ratatui::restore())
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

impl<W: Write> Backend for Output<W> {
    type Error = io::Error;
    fn draw<'a, I: Iterator<Item = (u16, u16, &'a Cell)>>(&mut self, content: I) -> io::Result<()> {
        let runs = packed(content);
        self.0
            .draw(runs.iter().map(|(x, y, cell)| (*x, *y, cell.as_ref())))
    }
    fn hide_cursor(&mut self) -> io::Result<()> {
        self.0.hide_cursor()
    }
    fn show_cursor(&mut self) -> io::Result<()> {
        self.0.show_cursor()
    }
    fn get_cursor_position(&mut self) -> io::Result<Position> {
        self.0.get_cursor_position()
    }
    fn set_cursor_position<P: Into<Position>>(&mut self, pos: P) -> io::Result<()> {
        self.0.set_cursor_position(pos)
    }
    fn clear(&mut self) -> io::Result<()> {
        self.0.clear()
    }
    fn clear_region(&mut self, region: ClearType) -> io::Result<()> {
        self.0.clear_region(region)
    }
    fn append_lines(&mut self, n: u16) -> io::Result<()> {
        self.0.append_lines(n)
    }
    fn size(&self) -> io::Result<Size> {
        self.0.size()
    }
    fn window_size(&mut self) -> io::Result<WindowSize> {
        self.0.window_size()
    }
    fn flush(&mut self) -> io::Result<()> {
        Backend::flush(&mut self.0)
    }
}

#[test]
fn adjacent_wide_cells_do_not_need_individual_cursor_moves() {
    let mut cell = Cell::default();
    cell.set_symbol("字");
    let mut out = Vec::new();
    let mut backend = Output(CrosstermBackend::new(&mut out));
    backend.draw((0..80).map(|n| (n * 2, 0, &cell))).unwrap();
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
