# Client language resources

English interface strings are stable keys and fallback text. Keep Simplified
Chinese translations in zh-CN.json. Translate presentation labels before
layout, never message bodies, identifiers or wire values. Both clients
consume this file. Run tests/language.test.ts and the Rust rendering tests.
