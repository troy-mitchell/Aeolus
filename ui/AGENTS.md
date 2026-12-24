# Client language resources

English interface strings are stable keys and fallback text. Keep Simplified
Chinese translations in zh-CN.json. Translate presentation labels before
layout, never message bodies, identifiers or wire values. Every client
and interactive setup consume this file. Run tests/language.test.ts,
tests/setup-interactive.test.ts and the Rust rendering tests.

Give icons a short translated name. Never translate a stored icon key,
color key, model or title. Check both languages at phone width against the
[shared design](../docs/development/client-design.md).
