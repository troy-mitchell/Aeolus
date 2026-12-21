# Client language resources

English interface strings are stable keys and fallback text. Keep Simplified
Chinese translations in zh-CN.json. Translate presentation labels before
layout, never message bodies, identifiers or wire values. Both clients
and interactive setup consume this file. Run tests/language.test.ts,
tests/setup-interactive.test.ts and the Rust rendering tests.
