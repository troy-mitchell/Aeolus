# Set up Aeolus

Use `aeolus doctor` to inspect local requirements. You need a **Fast
model** for the single console and at least one installed, signed-in
**architect** for project work. These roles have separate configuration.
Pi, other executors and the Web UI are optional. An installed command
alone does not establish that the account is signed in or has quota.

Only enable trusted clients. Architects can run commands and write files
with your account's permissions. See [the trust boundary](../ARCHITECTURE.md#trust-boundary).

## Non-interactive setup

Use an owned JSON plan, or `-` for standard input. Only use trusted
plans. Choosing a Pi executable runs its version and help commands in a
temporary home. The other client checks examine local prerequisites.
There are no model requests, quota refreshes or automatic logins.

```sh
aeolus setup --from plan.json --check
aeolus setup --from plan.json
aeolus doctor
```

Example for a signed-in Claude CLI and a Chat Completions endpoint on
loopback. Substitute a real model and service. For a remote endpoint
use HTTPS and supply `apiKeyEnv` with the name of an environment variable
available to the daemon. Do not put a key in the plan.

```json
{
  "language": "en",
  "architect": { "adapter": "claude", "enabled": ["claude"] },
  "fast": {
    "provider": "openai-compatible",
    "baseUrl": "http://127.0.0.1:8080/v1",
    "model": "example"
  },
  "web": { "enabled": false }
}
```

For native Fast use `{"provider":"codex","model":"gpt-5"}` with a
supported full model ID, the default signed-in profile and Bubblewrap.
See [configuration](configuration.md) for restrictions. The architect
section can include `models`, `efforts`, `priorities` and `autoHandoff`.
Existing session bindings do not change. Use `language` values `en` or
`zh-CN`. Later plans can update individual sections while retaining a
working Fast and default architect.

## Optional executors

A plan can register one new alias at a time. The example below selects
private Pi, creates settings in the alias profile, and generates assignments
with bounded effort. Add these fields to the plan above or apply them
after setting up the console.

```json
{
  "executor": {
    "adapter": "pi", "alias": "builder", "runtime": "managed",
    "provider": "example", "model": "example-model"
  },
  "delegation": {
    "mode": "balanced", "executor": "builder",
    "effortRange": { "min": "low", "standard": "medium", "max": "high" }
  }
}
```

`runtime` accepts `managed`, `system` when exactly one Pi is found, or an
absolute path. Setup pins the selected executable. Use a new alias to
change a binding. Finish [private Pi login](delegation.md#use-pi-coding-agent)
before assigning work. The personal Pi profile is never copied. For a
command executor supply `adapter: "command"`, an alias, an absolute
`command` and an `args` array. Leave out `effortRange`.

Omit `delegation` to leave assignments alone. `balanced` allows direct
work, `required` instructs the architect to delegate execution, `off`
disables the module, and `existing` enables the existing policy. The last
two modes take no other fields. Generated categories cover focused changes,
complex code, routine checks and documentation. Without a range the alias
keeps its native effort. Setup refuses to replace a hand-written or edited
`delegation.yaml`. Use [executor routing](executor-routing.md) to customize it.

## Applying settings

`--check` validates and previews file operations without applying them.
Setup preserves unrelated settings and stores private backups alongside
each changed file as `.bak-<id>`. It rechecks reviewed inputs and replaces
files individually, writing `config.json` last. A failed switch restores
earlier writes unless another process has edited them. For an interrupted
process check the backups and current files before clearing a stale
`.setup.lock` directory. Keep backups private. No daemon is restarted.
If a daemon is already running, finish active work before restarting it.
Never restore an older database to apply a settings change.
