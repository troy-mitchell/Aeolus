# Public documentation

Keep navigation in the [README](../README.md), user procedures in guide,
system ownership in ARCHITECTURE.md, contracts in specs and contributor
procedures in development. Keep command details in [PROBES](PROBES.md).

- Describe shipped behavior in present tense. Keep unfinished features in the README TODO.
- Document tested upgrade and downgrade paths in [maintenance](guide/maintenance.md).
  Distinguish reader and writer support from the schema revision. Keep
  contributor rules in the [compatibility policy](development/compatibility.md).
- Check defaults, paths, model IDs, options and failure behavior against the implementation.
- Use English and synthetic examples. Remove internal project references, personal paths, account details and private service names.
- Review every affected client's permissions when documenting the trust boundary. Distinguish console isolation from project execution.
- Keep the public guide usable without internal design history. Link to the canonical rule instead of copying long tables.
- Review the applicable AGENTS.md whenever a boundary or verification procedure changes.

## Verification

Resolve relative links and anchors from each file. Check examples against
the parser or command help and compare key bindings to terminal tests.
Review the rendered hierarchy and avoid executing paid examples.

See the [related guide](../docs/development/contributing.md) and [repository rules](../AGENTS.md).
