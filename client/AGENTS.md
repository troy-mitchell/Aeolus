# Shared client logic

Plain ES modules that the browser and the mobile app both use. There is no
build step. The daemon serves every `client/*.js` file under `/client/`.

- Decide here what a client shows and offers. Take the state as a parameter
  and return plain data. Leave elements, focus, scrolling and dialogs to the
  caller.
- Use no DOM, React, storage, timers or requests. The caller passes them in.
  `tests/client-modules.test.ts` compiles these files without them.
- Import only other files of this directory, with a relative path.
- Take labels through `tr`, numbers through `number` and times through `date`
  from `text.js`. Keep identifiers and message bodies untranslated.
- Change a color in `theme.js` and in `web/style.css` together.
- List a new browser module as a `modulepreload` in `web/index.html`. The web
  test compares that list with the actual imports.
- An open conversation takes its rows from `transcript.js` and its composer
  from `compose.js`. `navigation.js` describes what surrounds it. Submit
  every request through `commands.js`, which repeats an unconfirmed one
  under its own ID.

## Verification

Run `node --test tests/client-*.test.ts tests/browser-*.test.ts` and the
[browser suite](../tests/browser.mjs). See the
[native client](../docs/specs/17-native-client.md) and
[repository rules](../AGENTS.md).
