# Executor accounts and routing

Use `delegation.yaml` beside `config.json` for executor policy. The
[delegation module](configuration.md#enable-built-in-modules) owns these
settings. The console and architect keep their own providers and limits.
Restart the daemon after changing account settings.

## Read an account

Add one entry per account. A single script can report several subscription
windows, balances and other counters. An account can stand alone for
display. Put this example in `delegation.yaml`.

```yaml
accounts:
  shared:
    command: ./quota/read
    refresh: 10m
    timeout: 10s
```

Make `quota/read` executable. This example returns synthetic values. Use a
trusted local program that queries your provider for real observations.

```sh
#!/bin/sh
cat <<'JSON'
{
  "version": 1,
  "items": [
    {"id":"premium","name":"Premium","type":"subscription","unit":"requests","remaining":120,"total":250,"resetAt":"2099-02-01T00:00:00Z"},
    {"id":"funds","name":"Balance","type":"balance","unit":"USD","remaining":12.75}
  ]
}
JSON
```

- Use unique item IDs. Identifiers start with an ASCII letter or digit,
  followed by letters, digits, underscores or hyphens, up to 64 characters.
  `type` accepts `subscription`, `balance`, `credits`, `requests`,
  `tokens` or `window`. Keep each item's unit stable.
- Return nonnegative numbers in the named unit. Optional `total` must cover
  `remaining`. Use an ISO 8601 timestamp with an explicit time zone for
  `resetAt`. The next check runs at reset or the refresh deadline.
- The daemon starts the executable directly from the configuration directory.
  It passes `{"version":1,"account":"shared"}` on stdin. Print one JSON object
  with 1 to 128 items on stdout, within 64 KiB. Exit zero on success.
  Unknown fields, malformed output and timeouts fail the entire observation.
- Commands run with your account permissions. They receive only the daemon's
  path, home, language, time zone and XDG configuration location when set.
  Keep credentials in your private credential store. Never print secrets.
- Durations are positive integers with `s`, `m`, `h` or `d`. The defaults
  are ten minutes between checks and a ten-second timeout. The maximum
  interval is 30 days and the maximum timeout is one minute.

## Inspect usage

Press `Space u` to see executor accounts below the architect cards. Each
account has its own update time. Items show remaining amounts in their
original units, with bars for known totals when space allows. Scroll with
`j/k`, use `g/G` for the top or bottom, and press Esc to close.

Press `r` or run `./bin/aeolus quota` to refresh manually. The daemon shares concurrent
lookups, reuses observations across restarts, and backs off after errors.
A failed check retains the last successful values and marks them stale.
An observation also expires after two refresh intervals. The daemon stores
validated values and timing in its private database. It discards diagnostics.
Disable delegation to stop executor queries.
