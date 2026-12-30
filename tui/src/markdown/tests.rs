use unicode_width::UnicodeWidthChar;

use super::wrap::NO_LINE_START;
use super::*;

fn text(lines: &[Line<'static>]) -> Vec<String> {
    lines
        .iter()
        .map(|line| {
            line.spans
                .iter()
                .map(|span| span.content.as_ref())
                .collect()
        })
        .collect()
}

#[test]
fn markdown_styles_headings_inline_markup_lists_quotes_and_links() {
    let theme = Theme::default();
    let lines = render(
        "# Heading\n\n- Has `code`, *italic* and [link](https://example.com)\n\n> quote",
        80,
        &theme,
    );
    let heading = lines
        .iter()
        .find(|line| line.spans.iter().any(|span| span.content == "Heading"))
        .unwrap();
    assert!(heading.spans.iter().any(|span| {
        span.style.fg == Some(theme.accent) && span.style.add_modifier.contains(Modifier::BOLD)
    }));
    let all_spans = lines.iter().flat_map(|line| &line.spans);
    assert!(all_spans.clone().any(|span| {
        span.content == "code"
            && span.style.fg == Some(theme.info)
            && span.style.bg == Some(theme.surface)
    }));
    assert!(all_spans.clone().any(|span| {
        span.content == "italic" && span.style.add_modifier.contains(Modifier::ITALIC)
    }));
    assert!(all_spans.clone().any(|span| {
        span.content == "link" && span.style.add_modifier.contains(Modifier::UNDERLINED)
    }));
    let rendered = text(&lines).join("\n");
    assert!(rendered.contains("• Has"));
    assert!(rendered.contains("▎ quote"));
}

#[test]
fn fenced_code_has_a_dim_language_tag_and_surface_background() {
    let theme = Theme::default();
    let lines = render("```c\nint answer = 42;\n```", 24, &theme);
    let rendered = text(&lines);
    assert!(rendered[0].starts_with(" c "));
    assert!(lines[0].spans[0].style.add_modifier.contains(Modifier::DIM));
    assert_eq!(lines[0].spans[0].style.fg, Some(theme.muted));
    assert!(lines.iter().skip(1).all(|line| {
        line.spans
            .iter()
            .all(|span| span.style.bg == Some(theme.surface))
    }));
}

#[test]
fn never_starts_a_line_with_closing_punctuation() {
    for width in 4..20 {
        for line in wrap_plain(
            "Check the index and date range before counting results. Keep failures in the list.",
            width,
        ) {
            let first = line.chars().next().unwrap();
            assert!(!NO_LINE_START.contains(first), "width {width}: {line:?}");
            assert!(UnicodeWidthStr::width(line.as_str()) <= width);
        }
    }
}

#[test]
fn wraps_wide_text_and_breaks_long_words_without_exceeding_width() {
    let theme = Theme::default();
    let wide_text = render("🍏🍐🍊🍋🍉", 4, &theme);
    assert_eq!(text(&wide_text), ["🍏🍐", "🍊🍋", "🍉"]);
    assert!(wide_text.iter().all(|line| line.width() <= 4));

    let words = render("alpha abcdefghij beta", 5, &theme);
    assert_eq!(text(&words), ["alpha", "abcde", "fghij", "beta"]);
    assert!(words.iter().all(|line| line.width() <= 5));
}

#[test]
fn wide_symbols_wrap_after_a_word() {
    let theme = Theme::default();
    let text_input = "nightly 🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀";
    for width in [20, 28, 36, 48] {
        let lines = render(text_input, width, &theme);
        let rendered = text(&lines);
        assert!(
            rendered[0].starts_with("nightly 🚀"),
            "width {width}: nightly must not be alone on line 1: {rendered:?}"
        );
        assert!(
            rendered.len() >= 2,
            "width {width}: expected wrapping: {rendered:?}"
        );
        assert!(
            lines.iter().all(|line| line.width() <= width),
            "width {width}: a line exceeded width: {rendered:?}"
        );
    }
}

#[test]
fn zero_and_one_column_rendering_are_safe() {
    let theme = Theme::default();
    assert_eq!(render("content", 0, &theme).len(), 1);
    let lines = render("> ✓\n\n```x\nab\n```", 1, &theme);
    assert!(!lines.is_empty());
}

fn assert_within_width(lines: &[Line<'static>], width: usize) {
    let rendered = text(lines);
    for (index, line) in lines.iter().enumerate() {
        assert!(
            line.width() <= width,
            "width {width}, line {index} ({} cols > {width}): {:?}",
            line.width(),
            rendered[index],
        );
    }
}

#[test]
fn table_natural_fit_styles_header_rule_and_separators() {
    let theme = Theme::default();
    let md = "\
| Name | State | Note |
| --- | --- | --- |
| alpha | ok | ready |
| beta-2 | wip | pending |";
    let lines = render(md, 80, &theme);
    assert_within_width(&lines, 80);
    let rendered = text(&lines);
    assert_eq!(
        rendered,
        [
            " Name   │ State │ Note    ",
            "────────┼───────┼─────────",
            " alpha  │ ok    │ ready   ",
            " beta-2 │ wip   │ pending ",
        ]
    );
    // Header cells are bold.
    assert!(
        lines[0]
            .spans
            .iter()
            .any(|span| span.content == "Name" && span.style.add_modifier.contains(Modifier::BOLD))
    );
    // Column separators and header rule use theme.muted.
    assert!(
        lines[0]
            .spans
            .iter()
            .filter(|span| span.content == "│")
            .all(|span| span.style.fg == Some(theme.muted))
    );
    assert!(
        lines[1]
            .spans
            .iter()
            .all(|span| span.style.fg == Some(theme.muted))
    );
}

#[test]
fn table_shrinks_widest_column_and_wraps_wide_text_with_punctuation() {
    let theme = Theme::default();
    let md = "\
| series | Target | Notes |
| --- | --- | --- |
| timer-fix | main of core/storage, abc123def456 | Merged |";
    let width = 46;
    let lines = render(md, width, &theme);
    assert_within_width(&lines, width);
    let rendered = text(&lines);
    // Fits as a grid (not list fallback), with the widest column wrapped across multiple lines.
    assert!(rendered[1].contains('┼'), "expected grid: {rendered:?}");
    assert!(
        rendered.len() >= 4,
        "expected wrapped multi-line body row: {rendered:?}"
    );
    // Kinsoku: closing punctuation must not start a wrapped line inside the column.
    for line in &rendered[2..] {
        for cell in line.split('│') {
            if let Some(first) = cell.trim().chars().next() {
                assert!(
                    !NO_LINE_START.contains(first),
                    "cell started with closing punctuation: {cell:?} in {rendered:?}"
                );
            }
        }
    }
    // Every body line keeps aligned column separators.
    let sep_positions = |s: &str| {
        let mut pos = 0;
        let mut out = Vec::new();
        for ch in s.chars() {
            if ch == '│' || ch == '┼' {
                out.push(pos);
            }
            pos += UnicodeWidthChar::width(ch).unwrap_or(0);
        }
        out
    };
    let expected_seps = sep_positions(&rendered[1]);
    assert_eq!(expected_seps.len(), 2);
    for line in &rendered {
        assert_eq!(
            sep_positions(line),
            expected_seps,
            "misaligned separators: {rendered:?}"
        );
    }
}

#[test]
fn table_applies_left_center_right_and_default_alignments() {
    let theme = Theme::default();
    let md = "\
| Left | Center | Right | Default |
| :--- | :----: | ----: | ------- |
| a | bb | ccc | d |";
    let lines = render(md, 80, &theme);
    assert_within_width(&lines, 80);
    let rendered = text(&lines);
    assert_eq!(
        rendered,
        [
            " Left │ Center │ Right │ Default ",
            "──────┼────────┼───────┼─────────",
            " a    │   bb   │   ccc │ d       ",
        ]
    );
}

#[test]
fn table_preserves_inline_code_and_markup_in_cells() {
    let theme = Theme::default();
    let md = "\
| Symbol | Detail |
| --- | --- |
| `foo_bar` | **bold** *em* ~~old~~ [doc](https://example.com) |";
    let lines = render(md, 80, &theme);
    assert_within_width(&lines, 80);
    let rendered = text(&lines);
    assert!(rendered[2].contains("foo_bar"));
    assert!(rendered[2].contains("bold em old doc"));

    let body_spans = &lines[2].spans;
    assert!(body_spans.iter().any(|span| {
        span.content == "foo_bar"
            && span.style.fg == Some(theme.info)
            && span.style.bg == Some(theme.surface)
    }));
    assert!(body_spans.iter().any(|span| {
        span.content == "bold" && span.style.add_modifier.contains(Modifier::BOLD)
    }));
    assert!(body_spans.iter().any(|span| {
        span.content == "em" && span.style.add_modifier.contains(Modifier::ITALIC)
    }));
    assert!(body_spans.iter().any(|span| {
        span.content == "old" && span.style.add_modifier.contains(Modifier::CROSSED_OUT)
    }));
    assert!(body_spans.iter().any(|span| {
        span.content == "doc" && span.style.add_modifier.contains(Modifier::UNDERLINED)
    }));
}

#[test]
fn table_handles_escaped_pipe_in_cell() {
    let theme = Theme::default();
    let md = "\
| Expr | Meaning |
| --- | --- |
| a \\| b | bitwise or |";
    let lines = render(md, 60, &theme);
    assert_within_width(&lines, 60);
    let rendered = text(&lines);
    assert_eq!(
        rendered,
        [
            " Expr  │ Meaning    ",
            "───────┼────────────",
            " a | b │ bitwise or ",
        ]
    );
}

#[test]
fn inline_mask_in_report_tables_keeps_the_literal_pipe() {
    let theme = Theme::default();
    let md = "| 字段 | 掩码 | 结果 |\n|---|---|---|\n| 控制 | `START \\| READY` | 正常 |";
    let lines = logical(md, 80, &theme);
    assert_within_width(&lines, 80);
    let body = text(&lines).join("\n");
    assert!(body.contains("START | READY"), "{body}");
    assert!(body.contains("正常"));
    assert!(!body.contains("\\|"));
}

#[test]
fn table_falls_back_to_list_at_narrow_width() {
    let theme = Theme::default();
    let md = "\
| series | Target | Notes |
| --- | --- | --- |
| timer-fix | main branch | Merged |
| log-fix | next branch | Pending |";
    let width = 20;
    let lines = render(md, width, &theme);
    assert_within_width(&lines, width);
    let rendered = text(&lines);
    assert_eq!(
        rendered,
        [
            "• timer-fix",
            "  Target: main",
            "  branch",
            "  Notes: Merged",
            "• log-fix",
            "  Target: next",
            "  branch",
            "  Notes: Pending",
        ]
    );
}

#[test]
fn table_indents_inside_list_items_and_block_quotes_with_blank_lines() {
    let theme = Theme::default();

    // Top-level table surrounded by paragraphs gets a blank line before and after.
    let top = render(
        "Before\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nAfter",
        40,
        &theme,
    );
    assert_within_width(&top, 40);
    assert_eq!(
        text(&top),
        ["Before", "", " A │ B ", "───┼───", " 1 │ 2 ", "", "After",]
    );

    // Inside a block quote.
    let quoted = render("> | A | B |\n> |---|---|\n> | 1 | 2 |", 40, &theme);
    assert_within_width(&quoted, 40);
    assert_eq!(text(&quoted), ["▎  A │ B ", "▎ ───┼───", "▎  1 │ 2 ",]);

    // Inside a list item after text.
    let in_list = render(
        "- Item\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |",
        40,
        &theme,
    );
    assert_within_width(&in_list, 40);
    assert_eq!(
        text(&in_list),
        ["• Item", "", "   A │ B ", "  ───┼───", "   1 │ 2 ",]
    );
}

#[test]
fn table_never_exceeds_given_width_across_widths() {
    let theme = Theme::default();
    let table_only_cases = [
        "| series | Target | Notes |\n| :--- | :---: | ---: |\n| `cache-refresh-fix` | tip of core/storage, abc123def456 | Already merged |",
        "> | First | Second | Third |\n> | --- | --- | --- |\n> | A detailed explanation | `code_token_name` | Result |",
        "- | Key | Value | Extra |\n  | --- | --- | --- |\n  | alpha | beta gamma delta | English text |",
    ];
    for md in table_only_cases {
        for width in 1..=90 {
            let lines = render(md, width, &theme);
            assert_within_width(&lines, width);
        }
    }
    let list_with_text = "- Notes\n\n  | Key | Value | Extra |\n  | --- | --- | --- |\n  | alpha | beta gamma delta | English text |";
    for width in 4..=90 {
        let lines = render(list_with_text, width, &theme);
        assert_within_width(&lines, width);
    }
}

#[test]
fn table_phase_one_keeps_identifiers_intact_while_prose_wraps() {
    let theme = Theme::default();
    let md = "\
| series | Target | Notes |
| --- | --- | --- |
| cache-refresh-fix | tip of core/storage, merged abc123def456 | Already merged into main |
| add-optional-cache-provider | staging branch, Waiting for the next release | Review the schema before publishing |";
    let width = 66;
    let lines = render(md, width, &theme);
    assert_within_width(&lines, width);
    let rendered = text(&lines);
    assert!(rendered[1].contains('┼'), "expected grid: {rendered:?}");
    assert!(
        rendered
            .iter()
            .any(|line| line.contains("cache-refresh-fix")),
        "identifier must not be broken: {rendered:?}"
    );
    assert!(
        rendered
            .iter()
            .any(|line| line.contains("add-optional-cache-provider")),
        "identifier must not be broken: {rendered:?}"
    );
    assert!(
        rendered.len() > 4,
        "expected prose columns to wrap: {rendered:?}"
    );
}

#[test]
fn table_rule_matches_header_width_and_separator_columns_when_shrunk() {
    let theme = Theme::default();
    let md = "\
| series | Target | Notes |
| --- | --- | --- |
| cache-refresh-fix | tip of core/storage, abc123def456 | Already merged into main branch |
| add-optional-cache-provider | staging branch, Waiting for release | Review the schema |";
    let sep_columns = |line: &str| {
        let mut col = 0;
        let mut positions = Vec::new();
        for ch in line.chars() {
            if ch == '│' || ch == '┼' {
                positions.push(col);
            }
            col += UnicodeWidthChar::width(ch).unwrap_or(0);
        }
        positions
    };

    // Test both phase 1 shrinking (66) and phase 2 shrinking (46).
    for width in [66, 46] {
        let lines = render(md, width, &theme);
        assert_within_width(&lines, width);
        let rendered = text(&lines);
        assert!(
            rendered[1].contains('┼'),
            "width {width}: expected grid: {rendered:?}"
        );
        assert_eq!(
            lines[1].width(),
            lines[0].width(),
            "width {width}: rule width must equal header width: {rendered:?}"
        );
        let rule_crossings = sep_columns(&rendered[1]);
        assert_eq!(rule_crossings.len(), 2);
        for (index, line) in rendered.iter().enumerate() {
            assert_eq!(
                sep_columns(line),
                rule_crossings,
                "width {width}, line {index}: separators misaligned with rule: {rendered:?}"
            );
        }
    }
}

#[test]
fn paragraph_breaks_ordered_lists_rules_and_html() {
    let theme = Theme::default();
    assert_eq!(text(&logical("long text", 4, &theme)), ["long text"]);
    assert_eq!(text(&render("", 30, &theme)), [""]);
    assert_eq!(
        text(&render(
            "first\nsecond  \nthird\n\n---\n\n3. one\n4. two",
            12,
            &theme
        )),
        ["first second", "third", "────────────", "3. one", "4. two"]
    );
    assert_eq!(
        text(&render("<div>Hello</div>", 30, &theme)),
        ["<div>Hello</div>"]
    );
    assert_eq!(
        text(&logical("    really_long_name()\n    next()", 4, &theme)),
        ["  really_long_name()", "  next()"]
    );
}

#[test]
fn header_only_and_empty_columns_in_a_quote() {
    let theme = Theme::default();
    let grid = render(
        "> before\n>\n> | 🦀 | |\n> |---|---|\n>\n> after",
        20,
        &theme,
    );
    assert_eq!(
        text(&grid),
        ["▎ before", "▎ ", "▎  🦀 │  ", "▎ ────┼──", "▎ ", "▎ after"]
    );
    assert_eq!(
        text(&render("| Key | Value |\n|---|---|", 7, &theme)),
        ["• Key", "  Value"]
    );
}

#[test]
fn wrapping_limits_and_double_width_characters() {
    assert!(wrap_plain_limited("text", 4, 0).is_empty());
    assert_eq!(wrap_plain_limited("text", 0, 1), [""]);
    assert_eq!(wrap_plain("a🦀", 2), ["a", "🦀"]);
    assert_eq!(wrap_plain("🦀abc", 4), ["🦀", "abc"]);
    assert_eq!(fit_columns(&[], &[], 10, true), None);
    assert_eq!(fit_columns(&[1], &[], 10, true), None);
    assert_eq!(fit_line_to_width(Line::from("🦀"), 1).width(), 0);
}

#[test]
fn optional_inline_styles_and_references() {
    let theme = Theme::default();
    let lines = Renderer::new(40, &theme).render_events(
        &mut [
            Event::TaskListMarker(true),
            Event::TaskListMarker(false),
            Event::Start(Tag::Superscript),
            Event::Text("2".into()),
            Event::End(TagEnd::Superscript),
            Event::Start(Tag::Subscript),
            Event::Text("n".into()),
            Event::End(TagEnd::Subscript),
            Event::InlineMath("x".into()),
            Event::FootnoteReference("note".into()),
        ]
        .into_iter(),
    );
    assert_eq!(text(&lines), ["☑ ☐ 2nx[note]"]);
    assert!(
        lines[0].spans[1]
            .style
            .add_modifier
            .contains(Modifier::BOLD)
    );
    assert!(lines[0].spans[2].style.add_modifier.contains(Modifier::DIM));
}

#[test]
fn incomplete_table_and_unmatched_closing_tags_leave_no_stale_state() {
    let theme = Theme::default();
    let lines = Renderer::new(40, &theme).render_events(
        &mut [
            Event::End(TagEnd::Strong),
            Event::Text("".into()),
            Event::End(TagEnd::CodeBlock),
            Event::End(TagEnd::Table),
            Event::Start(Tag::TableHead),
            Event::End(TagEnd::TableHead),
            Event::Start(Tag::TableRow),
            Event::Start(Tag::TableCell),
            Event::End(TagEnd::TableCell),
            Event::End(TagEnd::TableRow),
            Event::Start(Tag::Table(vec![])),
            Event::End(TagEnd::Table),
            Event::Start(Tag::Table(vec![Alignment::None])),
            Event::Start(Tag::TableHead),
            Event::Start(Tag::TableCell),
            Event::Text("one".into()),
            Event::HardBreak,
            Event::Text("two".into()),
            Event::End(TagEnd::TableCell),
            Event::End(TagEnd::TableHead),
            Event::End(TagEnd::Table),
            Event::Text("after".into()),
        ]
        .into_iter(),
    );
    assert_eq!(text(&lines), [" one two ", "─────────", "", "after"]);
    assert_eq!(
        lines.last().unwrap().spans[0].style,
        Style::new().fg(theme.fg)
    );
}

#[test]
fn empty_table_and_unmarked_entry_fit_narrow_views() {
    let theme = Theme::default();
    let mut renderer = Renderer::new(5, &theme);
    let mut first = true;
    renderer.render_table_list(&Table::new(Vec::new()), 5, &mut first);
    assert!(renderer.lines.is_empty());
    renderer.render_list_entry(
        "",
        &[Fragment {
            text: "check".into(),
            style: Style::default(),
        }],
        5,
        &mut first,
    );
    assert_eq!(text(&renderer.lines), ["check"]);
}

#[test]
fn replies_are_emphasized_beside_chinese_punctuation_as_in_the_other_clients() {
    let theme = Theme::default();
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/replies.json")).unwrap();
    let cases = cases.as_array().unwrap();
    assert!(cases.len() > 10);
    for case in cases {
        let source = case["source"].as_str().unwrap();
        let mut shown: Vec<(String, String)> = Vec::new();
        for span in logical(source, 80, &theme)
            .iter()
            .flat_map(|line| &line.spans)
        {
            let mut names = Vec::new();
            for (mark, name) in [
                (Modifier::BOLD, "strong"),
                (Modifier::ITALIC, "em"),
                (Modifier::CROSSED_OUT, "del"),
            ] {
                if span.style.add_modifier.contains(mark) {
                    names.push(name);
                }
            }
            if span.style.bg == Some(theme.surface) {
                names.push("code");
            }
            let names = names.join(" ");
            match shown.last_mut() {
                Some((text, last)) if *last == names => text.push_str(&span.content),
                _ => shown.push((span.content.to_string(), names)),
            }
        }
        assert_eq!(serde_json::json!(shown), case["parts"], "{source}");
    }
    // Code stays as written.
    let code = "字**“x”**字";
    let lines = logical(&format!("```\n{code}\n```"), 80, &theme);
    assert_eq!(text(&lines), [format!("  {code}")]);
}
