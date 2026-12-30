# Markdown rendering

Convert transcript content into styled terminal lines. Preserve the
[renderer license](LICENSE) and keep transport and input out of rendering.

- Measure display cells. Preserve wide characters and inline styles when wrapping.
- Handle widths zero and one, incomplete markup and long unbroken identifiers.
- Preserve code fences, nested indentation, escaped table delimiters and alignment.
- Use the narrow table fallback when columns cannot fit. Include indentation and separators in width calculations.
- Draw one line of public progress with `emphasis`, never with the full parser.
  It shares its cases with the other clients through `tests/fixtures/emphasis.json`.
- Pass a whole message through `loosen` before the full parser and remove its
  joiners from everything drawn. Change its cases in `tests/fixtures/replies.json`
  for every client.
- Show a message on one or two lines with `summary`, `flatten` or `headline`.
  Change their cases in `tests/fixtures/summaries.json` for every client.
- Keep rendering repeatable across partial updates and resize.

## Verification

Run `cargo test --locked --manifest-path tui/Cargo.toml markdown`.
Check styles and maximum display width across a range of sizes. Include
reader selection tests when rendered line boundaries change.

See the [related guide](../../../docs/specs/05-tui.md) and [repository rules](../../../AGENTS.md).
