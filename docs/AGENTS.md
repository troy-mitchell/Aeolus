# Public documentation

Keep navigation in the [README](../README.md), user procedures in guide,
system ownership in ARCHITECTURE.md, contracts in specs and contributor
procedures in development. Keep command details in [PROBES](PROBES.md).

- Describe shipped behavior in present tense.
- Document tested upgrade and downgrade paths in [maintenance](guide/maintenance.md).
  Distinguish reader and writer support from the schema revision. Keep
  contributor rules in the [compatibility policy](development/compatibility.md).
- Check defaults, paths, model IDs, options and failure behavior against the implementation.
- Use English and synthetic examples. Remove internal project references, personal paths, account details and private service names.
- Review every affected client's permissions when documenting the trust boundary. Distinguish console isolation from project execution.
- Keep the public guide usable without internal design history. Link to the canonical rule instead of copying long tables.
- Review the applicable AGENTS.md whenever a boundary or verification procedure changes.

## Overview documents

| Document | Owns |
| --- | --- |
| [README](../README.md) | Positioning, pictures, installation, main features and the open TODO |
| [PLAN.md](PLAN.md) | Scope of the current version and its limits |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Clients, processes and the trust boundary |
| [Getting started](guide/getting-started.md) | First steps on every client |

A change that adds or removes a client, a platform, a way to install or a
main feature updates all four in the same change.

The README TODO lists only open work. Remove an item in the change that
ships it and describe the behavior in its guide.

README pictures live in `docs/images/`. They show only the invented English
data of [pictures.mjs](../app/tests/pictures.mjs), never a real conversation,
account, host or path. Look at each picture before committing it. Retake
them when a visible change makes them misleading.

## Verification

Resolve relative links and anchors from each file. Check examples against
the parser or command help and compare key bindings to terminal tests.
Review the rendered hierarchy and avoid executing paid examples.

See the [related guide](../docs/development/contributing.md) and [repository rules](../AGENTS.md).
