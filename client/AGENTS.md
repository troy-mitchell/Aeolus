# Shared client logic

Plain ES modules that the browser and the mobile app both use. There is no
build step. The daemon serves every `client/*.js` file under `/client/`.

- Decide here what a client shows and offers. Take the state as a parameter
  and return plain data. Leave elements, focus, scrolling and dialogs to the
  caller.
- Return rows in display order with a stable `key` and their final text. An
  action carries its confirmation and exact request. Pass the time as `now`,
  and report when a row has to change as `since`, `after` or `until`.
- Keep a form or a request in progress in a small object with explicit
  transitions, like `delegationSwitch()`. Repaint it from its `view()`.
- Use no DOM, React, storage, timers or requests. The caller passes them in.
  `tests/client-modules.test.ts` compiles these files without them.
- Import only other files of this directory, with a relative path.
- Take labels through `tr`, numbers through `number` and times through `date`
  from `text.js`. Keep identifiers and message bodies untranslated.
- Activity cards come from `run.js`, their live lines and subagents from
  `progress.js`, jobs from `job.js` and the details with their history from
  `activity.js`. `usage.js`, `decision.js`, `project.js` and `environment.js`
  serve one page or dialog each.
- Change a color in `theme.js` and in `web/style.css` together.
- List a new browser module as a `modulepreload` in `web/index.html`. The web
  test compares that list with the actual imports.

## Verification

Run `node --test tests/client-*.test.ts tests/browser-*.test.ts` and the
[browser suite](../tests/browser.mjs). See the
[native client](../docs/specs/17-native-client.md) and
[repository rules](../AGENTS.md).
