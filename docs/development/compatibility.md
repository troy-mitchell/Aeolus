# State compatibility

Apply this policy when changing persistent data, configuration or the
meaning of an existing field. A routine upgrade should preserve the
user's work without a manual conversion or a new configuration file.
An older client must either operate safely or leave the state untouched.

These are review requirements for new changes. The
[maintenance guide](../guide/maintenance.md#database-versions-and-downgrades)
describes released behavior. The [roadmap](../../README.md#storage-compatibility)
tracks the remaining implementation work.

## Readers and writers

Backward compatibility lets newer code use older state. Forward
compatibility lets older code use newer state. Assess each direction
for the operations the release actually performs.

For each affected format, record three separate decisions in the change
description. Use released versions or fixture revisions that reviewers
can reproduce.

| Decision | Question to answer |
| --- | --- |
| Format revision | Which layout and record meanings does the change produce? |
| Minimum reader | What is the oldest implementation that can interpret visibility, pending work and the rest of this state correctly? |
| Minimum writer | What is the oldest implementation that can update this state without discarding information, repeating work or violating ownership? |

A reader can safely ignore a new display hint. A writer that replaces the
whole record may erase it. Test a read, an unrelated edit and a second
read by the newer version before claiming a safe round trip. A field
that hides a detached subject also changes what a reader may show.
Adding a column or a JSON field alone proves neither kind of compatibility.

If a release can read safely but cannot write, limit support to operations
that cannot modify state. Refuse startup for a process that needs write
access. If even a read would misinterpret state, reject both operations.

The v0.1.4 daemon uses a single SQLite `user_version` check. Starting it
requires write access, even when a client only wants status. It has no
read-only fallback. Respect the checks already shipped in older releases.
Never lower a version marker or bypass a guard to force a downgrade.

Introduce support for reading a new format before making it the default
for writes. Before storing information an older writer would lose, verify
that the older writer already rejects that format. A new compatibility
field cannot protect a release that never checks it.

## Choose the smallest compatible change

| Change | Review rule |
| --- | --- |
| Optional record field or setting | Preserve the previous behavior when the value is missing. Validate malformed values separately. Preserve unfamiliar data on writes or reject the write. |
| New table or index | Check older queries, inserts and restart behavior. Document the specific incompatibility before raising a shared access requirement. |
| Private module data | Evolve the module's own format independently when shared behavior is unchanged. Preserve it when disabled and verify re-enabling the module. |
| Derived data | Rebuild only from an authoritative source. A topic index is derived. Delivery receipts and outstanding reservations are authoritative. |
| Removal, changed units or changed meaning | Prefer a transition that reads both forms. Document the conversion, recovery path and affected readers and writers before dropping support. |

Review settings and files alongside SQLite. A change to a configuration
default, a worker receipt or a draft format can break an installation
without changing a table. Preserve explicit user choices. An unknown
permission, run state or delivery outcome cannot imply approval, success
or permission to retry.

## Ownership and failure

Core owns database access and transaction boundaries. Modules own the
meaning of their records. Keep independent format changes local. When
several modules share an invariant, identify one owner for the transition
and commit related records together. Disabling a module must preserve
the evidence needed to reconcile outstanding work.

1. Check compatibility before changing journal mode, creating tables,
   claiming ownership or starting recovery. Keep the check valid through
   acquisition of exclusive startup ownership. A rejected open must leave
   the original state and configuration unchanged.
2. Preserve supported upgrade paths, including direct upgrades that skip
   releases. Before destructive conversion, require a consistent,
   recoverable backup. Stop if it cannot be made. Keep backups as private
   as the original state.
3. Commit each conversion and its revision marker atomically. Roll back
   failed transactions. For files outside SQLite, specify how a restart
   detects partial work and resumes or restores it. Keep external actions
   out of migrations.
4. Reopen the result. Check identities, ordering and delivery evidence.
   Never restart an uncertain command, clear a draft or duplicate an inbox
   item just because the format changed.

## Review evidence

Name the affected records, their owner, the supported upgrade and downgrade
paths and any deliberate refusal. Include the relevant
[compatibility checks](testing.md#state-compatibility), observed outcomes
and gaps. Update the user guide and release notes when the supported
paths or required user actions change. Keep outstanding work in the README.
