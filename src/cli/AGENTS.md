# Command line

Own argument parsing, daemon discovery, readiness and terminal launch.
Keep task decisions in the daemon.

Follow [the setup rules](setup/AGENTS.md) for configuration changes.

- Preserve message text and explicit target IDs across transport.
- Keep version reporting usable outside a checkout without starting services.
- Require shutdown confirmation before starting a replacement daemon.
- Only the command line builds the browser client, in `daemon.ts` and before
  it spawns or becomes the daemon. Leave a healthy daemon alone. Keep the
  build out of the wait for health in `client.ts`, which gives a live process
  more time than one that has ended.
- Validate settings, listener and build of a restart while the old daemon
  serves. Failing there changes nothing. A first start only warns about a build.
- Judge the browser client in `served.ts` by the bytes of the listener. Bound
  each request, send no credential and print nothing that an answer contains.
- Keep stale socket handling separate from a slow or malformed response.
- Propagate terminal failures and preserve the selected socket.

## Verification

Run `node --test tests/cli.test.ts tests/version.test.ts tests/cli-readiness.test.ts tests/daemon-start.test.ts tests/web-command.test.ts`.
Include a missing daemon, failed readiness, a stuck shutdown and restart
with a live detached worker. Start a command line with the browser client
enabled only from a copy with a stub build, see `tests/web-checkout.ts`.
Review help against documented options.

See the [related guide](../../docs/guide/cli.md) and [repository rules](../../AGENTS.md).
