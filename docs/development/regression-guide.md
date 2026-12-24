# Regression guide

Use these cases when changing a boundary. Each entry connects a failure
mechanism to an observable assertion. The mechanism describes what the test
guards against. For a new incident, record the reproducer, confirmed cause
or open question, required behavior and verification in the owning suite.

## Concurrent delegation

| Failure mechanism | Required observation | Check |
| --- | --- | --- |
| Turning off delegation starts a dependent task before integration | Submit the chain in reverse order. Drain real reviews, require evidence at each join, reject stale completion and preserve independent work after failure. | [Daemon](../../tests/conversation-delegation.test.ts), [graph](../../tests/parallel.test.ts) and [tool](../../tests/mcp.test.ts) |
| An exclusive check serializes independent edits | Hold both writers, integrate each outcome, then restart during the first of two checks sharing a resource. Compare worker counts, claims and peak against process markers. | [Runtime](../../tests/batch-runtime.test.ts) and [browser](../../tests/browser.mjs) |
| A nested target falls back to the enclosing directory | Discover a linked branch and run two workers there. Dirty a selected source before collection and verify neither the primary branch nor the parent directory receives edits. | [Runtime](../../tests/batch-runtime.test.ts) and [worktrees](../../tests/worktrees.test.ts) |
| A long assignment requires reading every page | Check endpoint excerpts and search for a literal hit after supplementary characters. Open the exact range and reject later, cancelled and foreign reads. | [Continuity](../../tests/continuity.test.ts) |
| A single job bypasses a batch limit | Hold the last slot in one project, delegate one task in another and restart. Check the reason, one launch after release and cancellation while queued. | [Worker admission](../../tests/batch-runtime.test.ts) and [browser](../../tests/browser.mjs) |
| A sibling returns during another review or a quota wait | Preserve the cursor, pending decision and each return exactly once. Reopen the database and review in arrival order. | [Parallel jobs](../../tests/parallel.test.ts) |
| A full disk or repeated allocation strands private resources | Simulate a low-space filesystem and a rejected journal write. Repeat checkout and release and check descriptors, private directories and branch registrations. | [Scratch](../../tests/scratch.test.ts) and [worktrees](../../tests/worktrees.test.ts) |
| A revision repeats unchanged work or starts after an unreviewed edit | Repeat a reworded assignment across restart, interleave another job, change a fallback workspace and move an integrated tip between receipt and collection. | [Batch revisions](../../tests/parallel.test.ts) and [worktrees](../../tests/worktrees.test.ts) |
| A quoted search recurses from an unnamed parent | Check remote commands with unknown working directories, escaped alternatives and roots with and without a trailing slash. Retain named sibling paths and patterns containing dots. | [Search scope](../../tests/command-scope.test.ts) |
| The right check receives the wrong evidence label | Verify that new and resumed executors and the tool schema describe the same coverage levels. Compare actual invocations, outcomes and metadata separately. | [Pi guidance](../../tests/pi-profiles.test.ts) and [verification](../../tests/executor-checks.test.ts) |
| Restoring an old timestamp leaves a mutated binary in use | Preserve an older source timestamp on restore. Confirm that an incremental build can skip recompilation. Require a targeted rebuild and verify it at review, including after restart. | [Launch and revision](../../tests/pi-profiles.test.ts), [lookup](../../tests/executor-checks.test.ts) and [review](../../tests/delegation.test.ts) |
| A prerequisite reports before integration | Inspect the exact commit. Keep dependent workers queued until all accepted tips are reachable. Preserve conflicts, locks and ignored files. | [Git worktrees](../../tests/worktrees.test.ts) |
| A worker restarts on the wrong checkout | Observe three distinct simultaneous process IDs, worktrees and writes across a daemon restart. Complete the join only after the partial review. | [Runtime](../../tests/batch-runtime.test.ts) |
| A stale control stops a different worker | Bind the amendment and cancel to the displayed job, attempt and revision. Reconnect in both layouts and retain the draft. | [Browser](../../tests/browser.mjs) and [terminal](../../tui/src/tests.rs) |
| A line break causes an unintended stop | Insert one or more line breaks with Alt+Enter. Verify that Ctrl+X sends no request in INSERT or NORMAL and that the draft and recipient survive a restart. Remove the last break to restore the stop hint. | [Terminal](../../tui/src/tests.rs) |
| Undo sends an answer to another recipient or repeats a lost request | Delete an answer with an unconfirmed send, type text for the console and undo both. Expect the original recipient and request ID with the original text, the console recipient after redo, and no older text after an explicit new recipient. | [Terminal](../../tui/src/shell/vim.rs) |
| A column copy cuts wide characters or takes text outside the highlight | Select a column over mixed-width, wrapped, short and empty rows, also from the far corner. Compare the copied lines with the highlighted cells. | [Reader](../../tui/src/reader.rs) and [terminal](../../tui/tests/terminal.py) |
| The mode is unclear or the terminal keeps a foreign cursor | Type wide characters in INSERT and compare the terminal's own cursor with the insertion point. Expect it hidden in NORMAL, under overlays and outside the draft, and visible in the user's shape after leaving from either mode. | [Terminal](../../tui/tests/terminal.py) and [tmux](../../tui/tests/tmux.py) |
| A half-typed draft command triggers a shortcut | Press `d` in a preview draft, then `p`, `q`, Esc, Space, `X` or Enter. Expect the preview, focus and text to stay and no request. | [Terminal](../../tui/src/tests.rs) |
| A second stop press cancels a different run | Arm `x` in Subjects and Inbox, then move the selection, press another key or refresh with a new attempt before the second press. Expect no cancel until a fresh confirmation, one cancel per confirmation, and none for idle or uncertain subjects. | [Terminal](../../tui/src/tests.rs) and [tmux](../../tui/tests/tmux.py) |
| A broken assignment file takes down the subject list | Replace a valid policy with a symlink loop and a named pipe. Read snapshots, check launch validation and restore the file without restarting. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |
| A settings toggle is sent twice or flips before the daemon accepts | Press Space once per change in the terminal settings overlay. Extra presses while saving send nothing. Check that the fixture listener exits before closing its socket. Reconcile at the receipt cursor, including a newer value from another client. After a lost response, retry with the same ID and body until the snapshot confirms the value, then clear the prompt. | [Terminal](../../tui/src/tests.rs) and [tmux](../../tui/tests/tmux.py) |
| A key press deletes a conversation the user did not mean | Press `d` again, Enter, `y`, a repeated key and a pasted `Y` in the dialog. Change the conversation after the preview and hold `Y`. Lose the response and repeat it. Delete a row, then press `d` until something opens. Expect one request for each preview the user saw, under one ID, and no dialog for the row that moved up. | [Terminal](../../tui/src/tests.rs) and [tmux](../../tui/tests/tmux.py) (`test_deletion`) |
| A double click or a repeated press deletes a conversation from a list nobody has read | Open the sheet and press at once, double-click the button and change the conversation meanwhile, then press Enter on the new list. Expect no request for a list that was shown for less than a second and a checkbox that is off again. | [Decisions](../../tests/client-deletion.test.ts) and [app](../../app/tests/deletion.mjs) |
| A deletion with a lost response gets a new request ID | Lose the request, close the sheet, reload the page and confirm the same list. Expect the same body twice and one deletion. Then lose only the response and expect the snapshot to end it. | [App](../../app/tests/deletion.mjs) |
| Drafts and answers of a deleted conversation stay on another device | Store a draft, an answer, a message to a job and unconfirmed sends on a second device. Take it offline during the deletion, or start it only afterwards. Expect no text and no ID of the conversation, and every other draft unchanged. Detach a conversation and expect its drafts to stay. | [Stored texts](../../tests/client-stored.test.ts) and [app](../../app/tests/deletion.mjs) |
| The terminal client and the daemon disagree on a route or field | Drive the built terminal against the real daemon, not only a loopback snapshot. Toggle settings, stop from each entry point and create a conversation with `n`. Read the stored value, run status and subject directory from the daemon's snapshot after each key. | [tmux](../../tui/tests/tmux.py) (`test_daemon_routes`) |
| A new-conversation draft is sent to the console router | Press `n` in Subjects, then Enter, Ctrl+X and Ctrl+E, with the console model disabled and after a restart. Expect only `projects/create` with exactly `requestId`, `cwd` and `text`. After Esc on the empty draft expect an ordinary console send without `cwd`. Delay an earlier snapshot across creation and check that a typed follow-up survives until a real removal. | [Terminal](../../tui/src/tests.rs) |
| A remote check opens the same SSH connection twice | Reject the redundant wrapper before submission. Keep explicit routing options, other destinations and quoted data usable. | [Managed checks](../../tests/executor-checks.test.ts) |
| Shell preflight mistakes source text for a detached job | Write C addresses and unmatched quotes inside a literal file here-document. Check the next command locally and over SSH. Arithmetic in the example must not hide a detached launch. | [Command scope](../../tests/command-scope.test.ts) and [SSH checks](../../tests/executor-checks.test.ts) |
| A shell acknowledgement masks a failed launch | Refuse detached commands and stale markers. Require a genuine completion event and inspect uncertain remote execution. | [Managed checks](../../tests/executor-checks.test.ts) |
| Repeated quiet checks lose the next deadline | Keep one reminder and a bounded next inspection. Resume an older paused record without duplicating decisions. | [Supervision](../../tests/execution-supervision.test.ts) |
| A parallel request silently becomes serial after a switch | Compare the actual launch instructions and tools with assignments active, off and during a pending decision. Only ordinary off turns request parallel native work without a chat reminder. Keep shared review, test and isolation duties on both paths. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |
| Personal startup rules override the selected execution path | Start at HOME, preserve both project document formats, mask personal settings and exclude the default and custom profile on launch and resume. Check nested reads and the [home probe](../PROBES.md#project-profiles). | [Work profiles](../../tests/work-profiles.test.ts) |
| A helper restarts on the wrong path | Switch before an interrupted session resumes. Leave earlier proposals alone on a new request. Check prior effects on both paths, send no revival instructions with assignments active, and inspect [native tool catalogs](../PROBES.md#project-profiles) on unchanged resumes and after switching back. | [Continuity](../../tests/continuity.test.ts), [Codex profiles](../../tests/codex-profiles.test.ts) |
| Toggling delegation replaces a Codex thread | Turn delegation off and on between turns. Acknowledge the developer reminder before a held turn and interrupt it in place in the [send mode fixture](../../tests/send-modes.test.ts). The binding key, native thread and generation stay the same, and each resume injects the replacement guidance once. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |
| A withdrawn job is launched anyway | Hold one batch job and a serial job for capacity, turn delegation off, then free the slot and restart. The jobs fail with the withdrawal text, no executor starts for them and a replayed request withdraws nothing. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |
| A withheld proposal leaves the run waiting | Stage a proposal, then turn delegation off before the result. The run continues once with the off direction and no assignment tool and completes without a question. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |
| An off conversation still receives an assignment tool | Turn delegation off with `requireDelegation: true` and during a serial and a batch review. Compare the launch guidance, tool spec and listed MCP tools, and check that a staged proposal starts no job. | [Conversation delegation](../../tests/conversation-delegation.test.ts) |

## Terminal reading

Move from each sidebar to the draft with Ctrl+J, type, reorder the rows
and return with Ctrl+K. Check the selected ID in compact and wide layouts,
the guard after removal, and the reader fallback after closing the panel.
Exercise horizontal navigation at both tmux edges.

A new decision can arrive while a different group is selected. Keep the
original row selected. Exercise Ctrl+J/K after opening the updated list
and verify the exact question address in the [PTY test](../../tui/tests/terminal.py).
Check full and clipped mirrors, scrolling across a long message, quick
jumps and foreground changes in the [reader tests](../../tui/src/tests.rs).
Check the blue margin with the heading off screen. Ordinary body text
and blank cells keep their background in the console, preview and pinned
tab. Compare inline code, errors, cursor and visual selection before and
after a jump.

For slow scrolling, compare ordinary and mixed content at the viewport
edge. Capture the complete frame and the final output after a burst.
Check upward and downward motion with static panels and a preview over
wide text. Inspect the PTY commands as well as the final frame. Moving
whole rows and repairing the background can make the console flicker
even when the final cells match. A full-width pinned reader should regain
region scrolling. When a preview closes, check that a double-width glyph
offset by one column leaves no highlighted space in the sidebar.
Compare the resulting styled cells against the fallback in
the [scroll probe](../../tui/tests/scroll.py).

If the Subjects panel appears or disappears in sections, inspect the
entire `Space e` response in that probe. A single write can span several
PTY reads. Check for one synchronized update around the heading through
the footer and no intermediate menu when both keys arrive together.
Press Space alone to check that the menu still opens. In the
[reader tests](../../tui/src/reader.rs), check that a width change
reuses grapheme boundaries while rewrapping selections and styled text.

## Console and inference

| Failure mechanism | Required observation | Check |
| --- | --- | --- |
| An idle console shows a queued message until the answer arrives | Hold the provider response. Check the event cursor from receipt, processing on connected clients without a project run, rollback on event failure and one direct answer. | [Console](../../tests/stage-daemon.test.ts), [terminal](../../tui/tests/terminal.py) and [browser](../../tests/browser.mjs) |
| Connect appears to do nothing or a signed-in tab briefly shows the token form | Hold the headers and the body of the first snapshot independently. Require a single read on matching notification, visible progress, durable errors and a retry that preserves the tab credential. | [Browser access](../../app/tests/access.mjs) |
| A hidden tab stops following the daemon or the app keeps a dead stream in the background | Hide a tab and background an app on the same connection rules. Require updates and one stream in the tab, silence and no socket in the app, and one read from each on return. Replace a silent peer after 36 seconds without its close event. | [Connection](../../tests/client-connection.test.ts) and [browser access](../../app/tests/access.mjs) |
| A checkout serves an old browser client, or none, without saying so | Start a daemon without a build, with one and after a source change. Require instructions and a working API, no report for a matching build, and one report that stays until the restart. Move the checkout and change file times without a report. | [Browser client](../../tests/web-client.test.ts) |
| A build on demand runs twice, replaces a working client with a broken one or blocks every later start | Start several commands at once and require one export. Kill the holder of the lock, leave a process of a tool behind, stop a build between the two renames, change the sources meanwhile and remove files from the export. Require the earlier client byte for byte, a free lock and no temporary directory after the next run. | [Build on demand](../../tests/web-build.test.ts) |
| Updating a checkout takes down a working daemon or its page | Hold a build and let one fail. Change the settings, occupy the port and replace the token, also during a build. Require the same process, the same bytes over HTTP and one daemon after two starts at once. A build may outlast the wait for health. | [Start and restart](../../tests/daemon-start.test.ts) |
| `web status` calls a broken page healthy because its files exist | Delete, empty and change one file each before a daemon loads them, then repair the disk. Put another service, a silent one and one without an end at the address. Require a reason within the time limit and no credential in any request or output. | [Status](../../tests/web-command.test.ts) |
| A browser keeps an old client after an update | Allow caching only for a script named after its content. The page, the fonts and every API answer stay uncached. | [Browser client](../../tests/web-client.test.ts) and [build](../../app/tests/build.mjs) |
| A remembered device keeps access after revocation | Exercise two browsers and multiple tabs. Check expiry, server restart, token rotation, cookie isolation, unsupported files and closure of authenticated sockets. | [Device store and listener](../../tests/web-devices.test.ts), [browser](../../tests/browser-access.mjs) and [its form](../../app/tests/access.mjs) |
| The keyboard focus disappears when a panel closes or a project changes its group | Close a drawer with a key and with its button, hide and restore a docked panel, and move a focused project between running, waiting and idle. Require the focus on the counterpart or on the same project, and the visible rows in place. | [Workspace](../../tests/browser-workspace.mjs) |
| A correction cannot get through after EOF | Require an explicit stop, restart between recording and signalling it and resume once ahead of queued turns. Race cancellation, a late result, changed identity and an unconfirmed exit. | [Send modes](../../tests/send-modes.test.ts), [native lifecycle](../../tests/native-background.test.ts) and [PTY](../../tui/tests/terminal.py) |
| A message waits for hours behind a closed client without a stop proof | Use a worker that never publishes the proof and one whose later work revokes it. End the turn with new text and with the held message. Require one delivery on the same session after the old process group is gone. Race a result, a question, an ordinary cancellation, a restart and a lost worker. | [Send modes](../../tests/send-modes.test.ts), [native lifecycle](../../tests/native-background.test.ts), [browser](../../tests/browser-thread.mjs), [terminal](../../tui/src/tests.rs) and [PTY](../../tui/tests/terminal.py) |
| Earlier replies of a long turn vanish until it ends, then all count as unread | Send messages between several replies, some of them background returns, and take a snapshot after each step. Restart, miss two replies between ticks and settle with a report that is already posted. Expect every reply once and in the order of arrival, at most one unread notice, background returns only in the project and one result for console inference. | [Faults](../../tests/faults.test.ts), [native background](../../tests/native-background.test.ts) and [console events](../../tests/stage-daemon.test.ts) |
| A read reply returns as unread when a long run ends | Read a complete live reply in two clients and restart. Replace it with a revision, repeat the same words at another position, and let the read race settlement. Keep independent answers and questions pending. | [Native background](../../tests/native-background.test.ts), [corrections](../../tests/send-modes.test.ts) and [faults](../../tests/faults.test.ts) |
| Text jumps while a turn works | Replace updates, tools, waits and the texts of subagents and jobs, short, long and missing. Require the same upper and lower edge of the card and of its neighbors in every painted frame. | [Card](../../tests/client-card.test.ts) and [frames](../../app/tests/conversation.mjs) (`working`) |
| Folding all turns loses the reader's place | Fold and unfold all at the end, in the middle and deep in a reply that fills the screen. Require the end, the same request line or that reply's request at the top. | [Frames](../../app/tests/conversation.mjs) (`foldingAll`) |
| The console repeats a terminal instruction or a project name in one turn | Pass a request on and show its work or reply. Require one project link and no note, whatever its text says. Keep every answer to a queued, held, rejected or direct message and a note that the inbox lists. | [Transcript](../../tests/client-transcript.test.ts) |
| A waiting project does not say what it needs | Compare sign-in, unknown availability, quota, executor selection and a workspace held by another conversation. Require the reason in the row of the sidebar, on the card and once only. | [Run](../../tests/client-run.test.ts) and [navigation](../../tests/client-navigation.test.ts) |
| A run without a request text or attempt takes down the page | Read a snapshot of an older daemon that leaves out optional fields. Draw its card, its line and its details. | [Card](../../tests/client-card.test.ts) and [browser](../../tests/browser-reading.mjs) |
| One client keeps a notice already read in another | Share one daemon between a terminal, a browser and an Android emulator. Read a live reply and then one settled reply per client. Observe both peers and restart. | [Linked reading](../../app/tests/linked-reading.mjs) in the [mobile checks](testing.md#mobile-client) |
| A queue receipt is visible only in the console | Fill a short preview and pinned tab with child activity. Verify that the pending text follows the live card and appears once after either promotion or cancellation. | [Project transcript](../../tui/src/tests.rs) |
| An interrupt inherits a previous command's card or preview | Start two corrections and interrupt a review after an earlier completion. Check one live timer, retired cards, held text, reordered replies and stale attempts in both views. | [Timeline](../../tests/timeline.test.ts), [native lifecycle](../../tests/native-background.test.ts), [terminal](../../tui/src/tests.rs) and [browser](../../tests/browser-thread.mjs) |
| A correction bypasses a pending question | Withhold the stop offer for a decision or an older worker without proof. Revoke the proof before the signal and deliver a question during shutdown. Require the original choices after restart and release the correction only after an explicit answer settles. | [Native lifecycle](../../tests/native-background.test.ts) and [send modes](../../tests/send-modes.test.ts) |
| A refused period becomes blank or a different period postpones a check | Omit utilization from a named refusal, preserve the other period as a dated display row across restart, and move the durable check forward. Test account changes and unknown resets. | [Availability](../../tests/architect-availability.test.ts) and [quota display](../../tui/src/view/quota.rs) |
| A background command returns before its work is done | Keep input open across shell and child returns in both orders, preserve the posted reply over restart and deliver exactly one correction. | [Native lifecycle](../../tests/native-background.test.ts) and [loopback probe](../PROBES.md#native-cli-compatibility) |
| Input closes while a tool still runs | Start the tool before the last child returns and advance the drain clock. Show work and input separately on an older closed worker. Keep its draft until explicit queueing. | [Native lifecycle](../../tests/native-background.test.ts), [TUI](../../tui/src/tests.rs) and [browser](../../tests/browser-thread.mjs) |
| A client closes with only a progress report | Cross the background wait limit, return agents in waves, inject a stop and lose the client. Count one verification, check cancellation and reject a silent session replacement. | [Native background lifecycle](../../tests/native-background.test.ts) |
| Background helpers keep a quota refusal open | Advance the drain clock with both orders of the API failure and command receipt. Preserve an established interruption through restart. Block uncertain or cancelled work and count the single continuation. | [Worker](../../tests/native.test.ts), [quota wait](../../tests/quota-wait.test.ts) |
| A background report appears to answer a failed or pending request | Vary the order of the parent reply and an unaddressed task result. Preserve child completion and the report. Check missing replies and repeated errors without publishing diagnostics or retrying. | [Worker](../../tests/native.test.ts) |
| Restoring a native session duplicates children or drops a result | Retry a child in place. On another run restore interrupted children in reverse order, ignore late events and check the original tool result in the resumed request. | [Native children](../../tests/subagents.test.ts), [restart](../../tests/quota-wait.test.ts), [loopback CLI](../PROBES.md#native-cli-compatibility) |
| An unfinished helper inflates current counts | Restore three children and revive two. Check the remaining slot, the parent clock and a late notification. Preserve an unknown current child on exit. | [History](../../tests/subagent-history.test.ts), [terminal](../../tui/src/tests.rs), [browser](../../tests/browser-progress.mjs) |
| A public update loses a name, a command or a whole sentence, or reveals a credential | Publish kernel text with bindings, registers, paths, URLs and C expressions, in English and Chinese, and compare it with what each client draws. Put every known credential in code, emphasis, links and code blocks. Cut a mask at the length limit, read each line back and accept the notes of an older worker without a gap. | [Public text](../../tests/architect-progress.test.ts), [shared cases](../../tests/redact-cases.ts), [terminal](../../tui/src/tests.rs) and [browser](../../tests/browser-progress.mjs) |
| A command summary hides the command or shows the text of a file | Start steps with a shell wrapper, a pipe, a comment, a here-document, a patch and a script over several lines. Require the first line with masks and nothing after it, from the worker through the file, the daemon and a restart to each client. Append a label to the file of an executor and require its fixed name. | [Architect steps](../../tests/architect-activity.test.ts), [labels](../../tests/activity.test.ts), [executor records](../../tests/executor-activity.test.ts) and [terminal](../../tui/src/tests.rs) |
| A bound path with spaces is mistaken for prose | Select the exact unquoted option after restart. Dispatch only the original instruction once without another inference. | [Routing](../../tests/path-references.test.ts), [terminal](../../tui/tests/terminal.py) |
| A directory choice displaces a follow-up | Preview the original message, restart, confirm once and race another answer. Never send the directory. | [Conversation flow](../../tests/conversation-flow.test.ts) |
| A path parser consumes prose next to a directory, or defaults to the launcher directory | Accept only a validated target from the request or permitted subject evidence. Ask when unresolved. | [Routing](../../tests/stage-daemon.test.ts), path boundaries and conflicting projects |
| A web link triggers a directory prompt or supplies a workspace | With no subjects, send a directory and review link. Check one subject and the original message. Reject a directory found only inside a URL and preserve conflicts between local paths. | [Workspace evidence](../../tests/path-references.test.ts) and [opt-in routing](../PROBES.md#live-fast-model-routing) |
| A later task changes the recipient of an earlier answer | Answer two console questions across restart. Preserve the user's original directory and reject a proposal for another subject. | [Addressed replies](../../tests/console-questions.test.ts) |
| A new question accidentally launches earlier work | Force an incorrect clarification link. Check for zero actions, then answer with one directory in a sentence. Check both question types, a retry after restart and a concurrent duplicate. | [Clarification tests](../../tests/console-questions.test.ts) |
| A short follow-up asks for the directory again or targets the last unrelated subject | Switch topics, ask about earlier work without naming its path, and check the chosen subject and the exact input. | [Routing tests](../../tests/stage-daemon.test.ts) |
| A resumed Codex thread keeps old preferences | Edit and remove the preference file, then repeat an unchanged turn. Check native acknowledgement and a stable thread ID. | [Codex profiles](../../tests/codex-profiles.test.ts) and [profile probes](../PROBES.md#project-profiles) |
| A new file misses a nested project rule | Try a write before a Read, then after a change and after compaction. From a sibling, check that a regular file read leaves the rules unread. | [Work profiles](../../tests/work-profiles.test.ts) and [CLI probes](../PROBES.md#project-profiles) |
| The thinking of a running console turn shows a part of a credential, stays behind or moves to another turn | Stream labelled values, tokens and keys one character at a time and compare each shown text with the masked complete text. Cut the kept text between a label and its value. Report from a finished, cancelled or replaced request, delete a conversation in between and search the database, files and later requests. | [Shown thinking](../../tests/console-thinking.test.ts), [running turns](../../tests/console-progress.test.ts), [removal](../../tests/removal.test.ts) and [clients](../../tests/client-live.test.ts) |
| Personal instructions appear in another exchange or leak into a project | Hold one skill selection while a second turn completes. Check both snapshots, restart and inspect the worker input. | [Console skills](../../tests/console-skills.test.ts) |
| A pasted report triggers a directory prompt or changes the project | Repeat, omit or mislabel references in a synthetic trace. Verify earlier subjects remain searchable, conflicting directories require a decision and only the original text reaches the worker. | [Path references](../../tests/path-references.test.ts), [terminal](../../tui/tests/terminal.py) and [opt-in routing](../PROBES.md#live-fast-model-routing) |
| A closure report replaces the work request | Save the problem, retry while busy, restart and race two reports. Check the original request reaches the selected ID once. | [Adoption](../../tests/adoption.test.ts) and [tmux](../../tui/tests/tmux.py) |
| A lookup reaches the architect or a new question disappears on closure | Repeat the lookup, then ask a progress question while reporting closure. Check the receipt and exact resumed input. Reject invented or ambiguous excerpts without sending saved work. | [Adoption](../../tests/adoption.test.ts) and [tmux](../../tui/tests/tmux.py) |
| A late reply rewrites a sibling or an unfinished dependency starts duplicate work | Complete B before A, then read both by identity. Keep ambiguous dependent actions pending clarification. | [Fork](../../tests/fork.test.ts) and [daemon routing](../../tests/stage-daemon.test.ts) |
| A late summary restores a deleted result | Pause compression, confirm local deletion and release the summary. Check that the old snapshot is discarded without sending it again. | [Removal](../../tests/removal.test.ts) |
| A deleted project returns through the console | Seed two projects with requests, choices, answers and rewritten reports. Delete one and capture every routing, summary and title request. Expect none of its text there or in the transcript of any client, and the other project's history intact. | [Removal](../../tests/removal.test.ts) and [HTTP requests](../../tests/stage-daemon.test.ts) |
| An answer about a deleted project is forwarded to another project | Ask about a report, delete its project, then dispatch elsewhere with the prior answer. Expect no forwarded text. | [Removal](../../tests/removal.test.ts) |
| A proposal or a queued reply revives a deleted conversation | Name the deleted ID in each field that takes one, and queue a reply to its question before the deletion. Expect a refusal with no new subject, run or input. | [Removal](../../tests/removal.test.ts) |
| A turn or summary that was running during the deletion brings the text back | Hold a model reply, a topic search and a summary while the deletion commits, then stop the daemon in one case. Expect a failed or interrupted turn, no further request and no trace in the next one. | [Removal](../../tests/removal.test.ts) |
| A deletion takes text that another project received | Link one turn to both projects through a source, a prior answer and a candidate list. Expect the other project's part to stay. | [Removal](../../tests/removal.test.ts) |
| A deletion leaves files, scratch directories or executor logs behind | Give one conversation every kind of row and file, delete it and search all tables and the state directory for its text and IDs. Expect the tombstone, a draft marker and usage records only, and a second conversation unchanged. | [Deletion](../../tests/deletion.test.ts) |
| A worker writes a file after its conversation was deleted | Keep a worker and a client process alive, let them write between two sweeps, across a restart and once more before they exit. Expect no file afterwards. | [Deletion](../../tests/deletion.test.ts) |
| A deletion forgets worktrees or removes unmerged work | Delete with clean, merged, committed, untracked, ignored, replaced and referenced checkouts. Stop the daemon after Git removed one. Expect only checkouts without work to go and one notice with path and branch for the rest. | [Deletion](../../tests/deletion.test.ts) |
| A stale confirmation or a second client deletes something else | Change messages, results, the name, the binding and a worktree after the preview. Send one request twice, two requests at once and one after a restart. Expect a refusal without a change, then one deletion and the same receipt. | [Deletion over HTTP](../../tests/deletion-http.test.ts) |
| Cancelled waiting work returns after a deletion | Delete with a queued message, a question, a quota wait and a held message, then run the dispatcher and restart. Expect no run, row or event for them. | [Deletion over HTTP](../../tests/deletion-http.test.ts) |
| Native sessions of earlier generations or other clients remain unnoticed | Rotate, change clients, cancel a first turn after the client reported its ID and adopt one session. Expect one request for each session that Aeolus started, none for a placeholder, a shared session or a client without deletion, and the adopted one only on request. | [Native deletion](../../tests/deletion-native.test.ts) |
| A native deletion is sent twice or its loss stays silent | Stop the daemon before the request, after `sent` and after the effect. Lose an answer. Refuse with an open, changed or unreadable session. Expect one request at most and one notice with client, title and ID for what is left. | [Native deletion](../../tests/deletion-native.test.ts) and [HTTP](../../tests/deletion-http.test.ts) |
| A session of a deleted conversation returns through discovery | Search for sessions after a failed deletion, during a pending one and with a lookup that the deletion overtakes. Expect only an adopted session that the user kept. | [Native deletion](../../tests/deletion-native.test.ts) |
| A deleted Claude Code session leaves subagent transcripts, snapshots or logs | Create every documented place for two sessions, shared files and names that only begin with the ID. Delete one session. Repeat without its transcript, with links and with a file that appears during the deletion. Expect all files of one session gone, or a refusal before the first change. | [Clients](../../tests/session-clients.test.ts) and [native deletion](../../tests/deletion-native.test.ts) |
| An unreadable session counts as deleted | Leave an empty, linked or archived record for the ID, also below another project. Expect a notice. | [Clients](../../tests/session-clients.test.ts) and [native deletion](../../tests/deletion-native.test.ts) |
| An older daemon finishes a deletion and the rest is lost | Let v0.1.6 open the state between the transaction and the cleanup. Expect it to leave the journal alone and the current version to finish. | [Deletion](../../tests/deletion.test.ts) |
| Compaction crosses a pending exchange or loses a delayed project result | Share one compression, stop at the gap and deliver late events through their own cursor after restart. Reject oversized summaries without advancing either cursor. | [History](../../tests/stage-daemon.test.ts) |
| A new topic that names a directory with one conversation is routed into that conversation | Name the directory with an unrelated question, a follow-up, a common shared word and a project label. Repeat with no other subjects and with different vocabulary elsewhere, in both English and Chinese. Check `workspaceMatch`, `topicMatch` and terms in the shortlist, a second subject in the same directory and an untouched first subject. | [Semantic routing](../../tests/semantic-routing.test.ts), [local search](../../tests/topic-search.test.ts) and [opt-in routing](../PROBES.md#live-fast-model-routing) |
| An old discussion disappears after a detour or a console reset | Seed direct messages in two subjects sharing one directory. Check the shortlist, the selected binding and the exact worker input. | [Semantic routing](../../tests/semantic-routing.test.ts) and [local search](../../tests/topic-search.test.ts) |
| Large reports are replayed on every inference | Keep full reports available to readers. Inspect bounded model input for both routing and compression. | [Concurrent reports](../../tests/stage-daemon.test.ts) |
| A challenge to a completed result repeats the report | Check status twice with a long report and no conclusion. Verify the correction reaches the same subject once, with only the current input. | [Console routing](../../tests/stage-daemon.test.ts) and [opt-in follow-ups](../PROBES.md#live-fast-model-routing) |
| Temporary client state contaminates another request or a personal profile | Run overlapping clients on the shared path. Inspect isolation and cleanup separately from durable history. | [Native sandbox](../../tests/native-console.test.ts) |
| A subscription or model credit refusal hangs a turn or loses a review | Test both event orders, absent results, settled and outstanding tools, interrupted reviews, restart, a second model and positive credit recovery. Count answers in the receiver. | [Handoff](../../tests/handoff.test.ts), [quota](../../tests/quota.test.ts) and [PTY](../../tui/tests/terminal.py) |
| A model change blocks the wrong pool or mixes two clients | Use opposite states for Gemini and Claude/GPT. Restore a parked binding and inspect the separate Claude Code card. | [Grouped quota](../../tests/agy-quota.test.ts) and [PTY](../../tui/tests/terminal.py) |
| A steer confirms an old answer | Deliver ACP responses in reverse order and drop the last chunk. Check that earlier text cannot answer a correction. | [ACP](../../tests/agy.test.ts) |
| A terminal failure appears as an answer after handoff | Commit the native error only at EOF. Check the selected quota pool, restart during the wait and confirm one continuation with completed tool evidence. | [Client and daemon](../../tests/agy-quota.test.ts) and [failure matrix](../../tests/terminal-quota.test.ts) |
| A swipe that opens a drawer leaves the page | Swipe from both edges and from the middle on a touch screen in a Chrome that goes back on a horizontal swipe. Require the drawer, the same address and the style rule that also covers a build without the gesture. | [Components](../../app/tests/web.mjs) |
| A swipe from the middle opens a drawer, or a drawer jumps while a finger moves it | Deliver the last move of an earlier swipe during the next one, with its old time. Swipe repeatedly from the middle and from both edges. | [Components](../../app/tests/web.mjs) |
| Unfolding the last turn jumps to the end on a busy machine | Delay what React draws by several frames after the press. Require the pressed row at the same place in every painted frame, unfolding and folding. | [Conversations](../../app/tests/conversation.mjs) |
| A receipt that the client sent by itself shows **unknown inbox** | Refuse a receipt and lose the answer of another one while the reply is on screen. Expect no message, an unread reply and a second receipt after another look. Let the user mark a reply as read that another client has read before the snapshot arrives. Expect no message and no row. | [Conversations](../../app/tests/conversation.mjs), [inbox](../../app/tests/projects.mjs) and [commands](../../tests/client-commands.test.ts) |
| A drawer disappears instead of closing | Let it open completely, then choose a project, and once more press beside it. Require several positions of the panel in the painted frames, and that the next conversation is drawn only after them. | [Navigation](../../app/tests/navigation.mjs) |
| The screen that leaves takes a request for the next one | Open an entry of another project from the drawer with motion allowed. Require the entry at the upper edge and one receipt. | [Reading](../../tests/browser-reading.mjs) |
| The way back leaves the app, or a closed sheet needs a second press | Close sheets by hand, by the way back and by opening a place from them. Go back in the very moment a sheet appears. Then go back through all places and count the steps. | [Navigation](../../app/tests/navigation.mjs) |
| A sheet covers everything but stays invisible, or remains after it was closed | Change the height of its content before the first height is reported, then deliver both reports late, one after the other. Require an opaque sheet that Escape removes. | [Workspace](../../tests/browser-workspace.mjs) |
| Current usage looks outdated because the daemon checks rarely | Take the answers of the daemon's own classes every two minutes, with an account read every ten minutes and an architect that is used up for two hours. Require normal numbers in between. Then miss two checks, let an answer get old and let the reset pass. | [Rules](../../tests/client-usage.test.ts) |
| Reading the usage takes several screens of cards | Open the usage at 390 points of width with three architects, three accounts and a blocked platform. Require one row of 48 points for each source and the whole sheet within 600 points, with every former number behind a press. | [Activity](../../app/tests/activity.mjs) and [rules](../../tests/client-usage.test.ts) |
| Usage is read while nobody sees it, or twice at once | Move a fake clock with the console visible, on another page, in a hidden tab, offline and with the sheet open. List the exact requests and require a single one after a return. | [Reader](../../tests/client-usage.test.ts) and [activity](../../app/tests/activity.mjs) |
| The bars never come back after an answer without any source | Answer the first check with nothing, require the bars to be gone and the next checks to come after two minutes each. Then answer with a source and require its bar without a press. | [Activity](../../app/tests/activity.mjs) |
| The header moves when the first numbers arrive | Hold the first answer. Compare the rectangle of every part of the header in each painted frame at 320, 390 and 1360 points, and require a complete name of the console. | [Activity](../../app/tests/activity.mjs) |
| Going back opens a sheet again whose address no longer exists | Open the former address with the form to sign in above it, close the sheet by the way back and go back once more. Require the page before the app. | [Navigation](../../app/tests/navigation.mjs) |
| A resize replaces a segment between finding it and measuring it | Change the width and the font size with the last segment selected. Find and measure the thumb and segment together in the browser. Check the inset on all sides and the original rows after restoring the font. | [Components](../../app/tests/web.mjs) |
| A short name makes a control too narrow for a finger | Draw every control with a name of one letter. Measure each on a phone, whatever fonts the machine has. | [Components](../../app/tests/web.mjs) |
| The browser finds no form around the access token | Read the fields of the sign-in as a password manager does. Require a name, one visible password and no message of any level in the console. | [Its form](../../app/tests/access.mjs) and [listener](../../tests/browser-access.mjs) |
| The Android app ends when the font or window size changes | Change the font size 40 times at uneven intervals while a reply grows. Require the same process, the open conversation and an empty error log. | [Device scenario](../../app/tests/conversation-emulator.mjs) |
| A field with a problem has the focus but no keyboard on Android | Send a form twice without its first field, hiding the keyboard with the back action in between. Then let the daemon refuse the field several times, on a busy machine too. Require the keyboard each time. | [Device](../../app/tests/emulator.mjs) |
| A credential survives in a stored record, or the filter eats the text around it | Mask every known token in prose, code, links, queries and commands, beside Chinese text and split by invisible characters. Mask twice and cut at every length. Require names, paths, URLs and commands of kernel work unchanged. | [Shared rules](../../tests/redact.test.ts) and [records](../../tests/work.test.ts) |
| A public update shows `**` or reads a name as markup | Publish a message with a heading, a list and bold text beside Chinese punctuation. Draw it with `__init__.py` in a card, a wrapped panel, the history and a one-line row. Put markers between a label and its secret. | [Publisher](../../tests/architect-progress.test.ts), [shared cases](../../tests/client-markdown.test.ts), [browser](../../tests/browser.mjs) and [terminal](../../tui/src/tests.rs) |
| A report shows raw JSON or scrolls slowly | Use escaped Markdown inside inline code in a table. Check both transcripts and compare key latency and bytes while scrolling long paragraphs. | [Protocol](../../tests/native.test.ts), [history](../../tests/core.test.ts) and [scroll probe](../../tui/tests/scroll.py) |
| A review ends with a printed question object | Put a standalone choice after a long review. Check both transcripts, one question ID and one answer after restart. Keep examples, duplicate fields and ambiguous objects inert. Open an older completed reply twice without a write or decision. | [Question delivery](../../tests/interaction.test.ts) and [history](../../tests/core.test.ts) |
| Viewing usage starts a personal hook | Install a synthetic startup marker, request idle quota first and verify that only project turns load project resources. | [Quota](../../tests/quota.test.ts), [Antigravity](../../tests/agy-quota.test.ts) and [profile probes](../PROBES.md#project-profiles) |
| A long prompt prevents launch or appears in process arguments | Send more than 128 KiB of instructions, inspect the received prompt and fail a launch with private files open. | [Work profiles](../../tests/work-profiles.test.ts) and [launch cleanup](../../tests/core.test.ts) |
| A failed provider consumes another request or uses an unintended model | Reject identity mismatches and stop on timeout. Count requests and resulting actions. | [Service](../../tests/model-service.test.ts) and [routing](../../tests/stage-daemon.test.ts) |
| Test discovery loads live settings | Refuse missing opt-in before loading any model configuration. | [Opt-in](../../tests/fast-opt-in.test.ts) |

## State compatibility

| Failure mechanism | Required observation | Check |
| --- | --- | --- |
| Startup changes an unsupported database before rejecting it | Seed a newer schema with one unrelated table and a row in DELETE journal mode. After refusal, compare the table list, row, mode, version and ownership with the original. | [Core](../../tests/core.test.ts) and [unchanged database](../../tests/send-modes.test.ts) |
| Reopening a migrated inbox duplicates decisions or replays past successes | Preserve pending question IDs and transcript links on the second open. Keep historical successes out of the inbox. | [Inbox](../../tests/inbox.test.ts) |
| A new executor table changes a fixed child binding or resets architect usage | Compare parent and child records and the existing quota observation after upgrade and restart. | [Executor upgrade](../../tests/executor-upgrade.test.ts) |

## Project work

An ordinary console message can meet a waiting project after routing
has already started. Reconcile a published result before appending input.
Preserve the original question and require a user decision. Check
[waiting dispatch](../../tests/architect-turns.test.ts) and
[reply confirmation](../../tests/console-questions.test.ts).

A late child report can make a previous failure look current. Group by
the stored parent link, preserve reader addresses and test copying after
an earlier turn grows. Use the first successful startup boundary across
restarts. Check [structured evidence](../../tests/architect-turns.test.ts),
[reader selection](../../tui/src/tests.rs) and the
[built terminal](../../tui/tests/terminal.py).

Check silence at startup and after all tools finish. A tool result can be past the ordinary read budget at the exact warning
deadline. Drain bounded evidence before notifying. Verify the absence of
a stale notice and repeated claims with the
[quiet-step tests](../../tests/architect-stall.test.ts). Check a closed
input channel with a still-running client. The reminder belongs only to
that attempt in Running and must leave earlier unread replies intact.
Check the [terminal reader](../../tui/src/tests.rs) and the
[browser](../../tests/browser-progress.mjs) against a replacement attempt.
For a shell launch, pair simultaneous starts with out-of-order terminal
patches and notifications. Count each command once and leave the parent
request intact. See [adapter tests](../../tests/architect-activity.test.ts),
[activity checks](../../tests/activity.test.ts) and the
[installed client probe](../PROBES.md#native-cli-compatibility).

A client can finish a turn without the matching tool end. Stop the
display clock and keep evidence of the gap. Cover overlapping starts,
missing results, redaction and restart in the
[activity tests](../../tests/architect-activity.test.ts).

An acknowledged steer may still be absent from the next model request
when the turn is interrupted during a tool call. Track native consumption
separately from acceptance. Check both clients with the
[interrupt probe](../PROBES.md#native-cli-compatibility) and exercise
[architect turns](../../tests/architect-turns.test.ts).

A saved correction can become a second message when retried against a
new attempt. Preserve its recipient, mode and identity. Close the
terminal between queue and interrupt, then count original and follow-up
inputs. In a separate case cancel a delegated parent and verify that
all held text remains visible and absent from work history. See
[send modes](../../tests/send-modes.test.ts), [native controls](../../tests/native.test.ts)
and the [terminal script](../../tui/tests/terminal.py).

| Failure mechanism | Required observation | Check |
| --- | --- | --- |
| Automatic naming races a manual rename | The manual title survives delayed inference, another turn and a restart. | [Titles](../../tests/titles.test.ts) |
| An old confirmation affects new work or deletion replays after a crash | Check the binding again, reject active work and interrupt pending native writes on restart. | [Visibility](../../tests/visibility.test.ts) and [removal](../../tests/removal.test.ts) |
| A directory match starts a new conversation with no native history | Confirm a particular native ID, reject staleness and verify the first resume does not fall back to creation. | [Adoption](../../tests/adoption.test.ts) and [native probe](../PROBES.md#local-session-capabilities) |
| A managed session disappears from a fresh console search | Link the original subject without starting work. Check mixed choices, a stale binding and the exact next request after restart. | [Adoption](../../tests/adoption.test.ts) and [tmux](../../tui/tests/tmux.py) |
| A running session disappears from search | Show observed activity and a verified terminal when available. Check opening and closing the client, including a writer invisible to a second App Server. | [Client listings](../../tests/session-clients.test.ts), [adoption](../../tests/adoption.test.ts) and [tmux](../../tui/tests/tmux.py) |
| Follow-up launches a second writer or an unconfirmed send is replayed | Steer the active native turn, preserve attempt and receipt identity across restart, surface uncertainty. | [Daemon](../../tests/daemon.test.ts) and [native input](../../tests/native.test.ts) |
| A lost worker releases an overlapping workspace too early | Keep the claim while work can still be active. Check process group and late evidence. | [Lifecycle](../../tests/lifecycle.test.ts) and [faults](../../tests/faults.test.ts) |
| A bare label starts an executor | Reject a bare or repeated word, then submit a concrete task in the same turn. Reject a malformed staged file independently. | [MCP](../../tests/mcp.test.ts) |
| An earlier single-task policy hides the option to dispatch independent work | Reuse the same binding. Check the current instructions, require a serial reason, restart after repeated decisions and verify a batch resets the advisory. | [Delegation](../../tests/delegation.test.ts), [tools](../../tests/mcp.test.ts) and [parallel work](../../tests/parallel.test.ts) |
| A resumed assignment repeats a whole milestone | Check that launch and resume separate a test-only blocker from behavior changes, include direct consumer checks and defer full acceptance. | [Delegation](../../tests/delegation.test.ts) and [MCP](../../tests/mcp.test.ts) |
| An architect forwards the request before locating the owning subsystem | In both delegation modes, check that the prompt asks the architect to read the design and nested project rules before assigning work. Inspect the MCP task description and the instructions delivered on launch and resume. | [Delegation](../../tests/delegation.test.ts), [Codex](../../tests/codex-profiles.test.ts) and [MCP](../../tests/mcp.test.ts) |
| An architect accepts passing checks that miss the fault | Check the requested behavior and failure cases in the assignment guidance, the separate executor duties and the review reminder for inline and referenced reports. | [Delegation](../../tests/delegation.test.ts), [Pi](../../tests/pi-profiles.test.ts) and [review packets](../../tests/continuity.test.ts) |
| A declined resume forces the next request into a single job | Refuse an ineligible resume. Count one recovery turn on the same binding, two simultaneous workers in distinct checkouts and no replay. | [Runtime](../../tests/batch-runtime.test.ts) and [MCP](../../tests/mcp.test.ts) |
| A staged job is announced as running | Reject a stale resume, correct it in the same turn and verify that only the daemon admits the child. Check uncorrected replies, worker errors and conflicting questions. | [MCP](../../tests/mcp.test.ts) and [recovery](../../tests/delegation-recovery.test.ts) |
| A parent waits for a child while holding the same workspace | Return after staging, drain the parent, transfer the writer claim, then queue review. Race duplicate submissions. | [MCP](../../tests/mcp.test.ts) and [delegation](../../tests/delegation.test.ts) |
| An executor inherits console settings or resumes a foreign child | Read the alias's private profile and check parent and fingerprint before revision. | [Executors](../../tests/executors.test.ts) |
| A handoff or fallback carries over the previous model's effort | Inspect the receiving client's request. Check Pi rejects a clamped level before transport and keeps the accepted level on revision. | [Handoff](../../tests/handoff.test.ts), [executors](../../tests/executors.test.ts) and [delegation probe](../../probes/delegation.ts) |
| Reasoning consumes the entire response before a report | Inspect optional and mandatory counts on fixed and routed task requests, preserve the short probe and simulate a final truncated response. | [Wire evidence](../../tests/executor-evidence.test.ts) |
| An account refresh imports an ambient login, a partial response or a different payer's balance | Check the helper environment, replace a credential mid-request and interrupt one endpoint. Reject stale amounts at admission. | [Copilot](../../tests/executor-copilot.test.ts) and [New API](../../tests/executor-newapi.test.ts) |
| Concurrent tasks spend the same allowance | Commit reservations with attempts. Release them only after a fresh post-completion observation, including across restart. | [Budgets](../../tests/executor-budgets.test.ts) |
| Rapid refreshes replace an opening balance before the scheduler sees it | Record every observation with its consumption. Run several reads with a top-up between them before the next tick, then restart. | [Budget observations](../../tests/executor-budgets.test.ts) |
| A script selects an obsolete target or changes the workspace during a wait | Recheck eligibility, cancellation and workspace identity after the reply. Never grant a selector extra capacity. | [Selectors](../../tests/executor-selector.test.ts) |
| A correction stops the wrong job or repeats work | Pin both attempts, replay a receipt, race rotation, restart, cancellation and completion. Verify clarification, process exit, retained edits and one review before reassignment. | [Execution](../../tests/execution-reliability.test.ts) and [supervision](../../tests/execution-supervision.test.ts) |
| A quiet executor is stopped or asked the same question twice | Reconcile progress before inspection, decision and approval. Invalidate stale notices on restart. | [Supervision](../../tests/execution-supervision.test.ts) and [inspection](../../tests/inspection.test.ts) |
| A failed assignment repeats edits or resumes a different checkout | Verify the drained writer, final receipt, reviewed workspace and private session again at admission. Count starts, reviews and writes. | [Recovery](../../tests/delegation-recovery.test.ts) and [interruption probe](../../probes/interrupted-execution.ts) |
| Unrelated interruptions demand input or a stalled job repeats | Compare reviewed checkpoints across restart and a sibling return. Check the reduced tier, decision-only batch review and absence of a new serial assignment. | [Recovery](../../tests/delegation-recovery.test.ts), [routing](../../tests/executor-routing.test.ts), [batches](../../tests/parallel.test.ts) |
| An unrelated model fault opens emergency capacity or an interrupted task repeats writes | Isolate provider evidence by scope. Retry only definitive initial refusals when another target is eligible and the workspace still matches. | [Health](../../tests/executor-health.test.ts), [evidence](../../tests/executor-evidence.test.ts) and [recovery](../../tests/executor-probes.test.ts) |
| Restart loses the in-memory record of a running health check | Keep the previous deadline for the entire platform. A second unhealthy model must wait for the outstanding check to expire. | [Recovery checks](../../tests/executor-probes.test.ts) |
| A stale build is counted as verification or its completion arrives twice | Change the workspace, configuration or target. Race two completions, cancellation and settlement. | [Checks](../../tests/executor-checks.test.ts) |
| A Pi task misses nested rules or loses its session after sharing tools | Write before and after a nested read, change the rule and resume the same private session. Verify the original MCP file. | [Pi profiles](../../tests/pi-profiles.test.ts) and [delegation probes](../PROBES.md#native-mcp-delegation) |
| Rotation drops constraints or default changes rebind a subject | Retain subject and project identity. Defer busy rotation and preserve constraints in the checkpoint. | [Core](../../tests/core.test.ts) and [daemon](../../tests/daemon.test.ts) |
| Opening usage repeatedly triggers probes or old responses overwrite fresh evidence | Reuse fresh observations, share pending reads, require independent readers for active adapters and expire windows. | [Quota](../../tests/quota.test.ts) |
| Returning to an earlier architect loses a review | Keep a cursor per generation. Check the second return in both directions, late results and a single job launch. | [Continuity](../../tests/continuity.test.ts) and [priority](../../tests/priority.test.ts) |
| A reset, late probe or workspace edit restarts stale work | Verify cancellation, availability and the workspace before launch. | [Quota waits and nested checkout proofs](../../tests/quota-wait.test.ts) |
| Temporary failure triggers a transfer loop | Require new availability after each exhaustion and keep transfers at safe boundaries. | [Handoff](../../tests/handoff.test.ts) |

## Terminal and delivery

| Failure mechanism | Required observation | Check |
| --- | --- | --- |
| A stale stop cancels the next attempt | Answer a waiting question from another client. Reject a stop bound to the old attempt or phase before touching any child. Disarm on reconnect. | [Daemon](../../tests/daemon.test.ts), [groups](../../tests/parallel.test.ts), [terminal](../../tui/src/tests.rs) and [browser](../../tests/browser.mjs) |
| Opening a preview enters INSERT, moving past the last line steals focus, or a prefix expires | Start in NORMAL, preview before pinning, keep reader focus and retain the menu until a valid action or Esc. | [Rust client](../../tui/src/tests.rs) and [PTY](../../tui/tests/terminal.py) |
| A hidden panel consumes horizontal movement or Ctrl+J submits text | Check both edges with panels open and closed. Distinguish line feed from carriage return. | [tmux](../../tui/tests/tmux.py) and [PTY](../../tui/tests/terminal.py) |
| A send key edits an ineligible draft | Check a selection, a middle cursor, a covered editor and an older daemon. Count deliveries in both preview and pinned views. | [Key tests](../../tui/src/tests.rs) and [PTY](../../tui/tests/terminal.py) |
| Cursor, selection or shortcut hints disappear on wrap or resize | Check grapheme position, copied text, panel bounds, usage age and footer cells. | [Rendered cells](../../tui/src/tests.rs) and [Markdown](../../tui/src/markdown/tests.rs) |
| Focusing the draft jumps to the bottom or reads a hidden reply | Scroll up, press Ctrl+J, type while new output arrives and return with Ctrl+K. Check visible rows in all three views, then follow the tail with G. | [Rendered cells](../../tui/src/tests.rs) and [tmux](../../tui/tests/tmux.py) |
| Long assignments flood the transcript, display labels hide user messages, or card updates break reader selection | Collapse only by daemon-assigned provenance (`kind`), keep one evolving card per child, preserve visual selection and viewport anchoring across height changes, and expose full assignments, reports and tool history in details and `Space f`. | [Provenance](../../tests/execution-reliability.test.ts), [legacy typing](../../tests/core.test.ts), [Rust cards](../../tui/src/tests.rs) and [PTY](../../tui/tests/terminal.py) |
| Usage loses account labels on scroll or shows conversion noise | Scroll through a long subscription list. Check the account header, whole and fractional limits, small positive amounts and zero against the unchanged snapshot. | [Rendered cells](../../tui/src/tests.rs) and [PTY](../../tui/tests/terminal.py) |
| A fresh quota looks like active work | Hold the quota snapshot fixed. Change the running children across platforms and disconnect. Verify activity counts and hide unused unlimited counters. | [Usage tests](../../tui/src/tests.rs) |
| A reply only appears after focusing the reader | Fill the transcript with lines that wrap inside the border. Check the last line in the draft, compare wraps after Ctrl+K and restore an earlier reading position. | [Transcript tests](../../tui/src/tests.rs) |
| A hidden terminal reads a reply or a mirror doubles the count | Require a completed, unobscured frame and a matching direct exchange. Keep one explicit read address for a mirrored review. | [Two terminals](../../tui/tests/tmux.py), [viewport](../../tui/src/tests.rs) and [dispatch](../../tests/stage-daemon.test.ts) |
| A correction and a task return trigger a false conflict | Stage before and after a native input receipt. Correct a declined MCP proposal and let a background task return after the decision. Verify one job and one review in the original session across restart. Preserve an open question and reject late or uncertain changes. | [Live replies](../../tests/live-replies.test.ts) and [native lifecycle](../../tests/native-background.test.ts) |
| A long task floods the inbox when it exits | Interleave addressed replies and background updates across a restart. Check every history record, only the addressed notices and one final report, including an unaddressed final return. | [Background commands](../../tests/native-background.test.ts) and [settlement](../../tests/faults.test.ts) |
| A long reply stays unread in the browser after reading it, or an animated End reads it | Scroll a reply several screens long to its end, jump with End and open it from the inbox and from a project link. Interrupt with a drawer and a selection, change the height midway and lose a receipt. | [Reading rules](../../tests/browser-reading.test.ts) and [browser](../../tests/browser-reading.mjs) |
| A conversation in the browser moves on against the wheel | Turn the wheel while the list scrolls back to its end. Require the reader's position after the scroll would have arrived. Resize the window with the reader at the end and further up. | [Browser](../../tests/browser-thread.mjs) |
| Ignoring an item approves an action or releases work | Preserve the decision ID through muting and restart. Reject stale revisions. Keep waiting jobs and uncertain writers protected. | [Inbox races](../../tests/inbox.test.ts), [inspection](../../tests/execution-supervision.test.ts) and [PTY](../../tui/tests/terminal.py) |
| A directory resubmission leaves a stale prompt or dismisses another request | Verify exact source, uniqueness and live address again at dispatch. Roll back on rejection or a changed target. | [Console questions](../../tests/console-questions.test.ts) |
| A second reply disappears under a newer run or a stale selection answers a different prompt | Open one message, reconnect and race two clients against a changed question. | [Inbox](../../tests/inbox.test.ts), [console answers](../../tests/console-questions.test.ts) and [terminal](../../tui/src/tests.rs) |
| A stale draft answers a new question | Reopen the editor with a different recipient and check the original binding before sending. | [Draft tests](../../tui/src/tests.rs) |
| Replaying a whole stack duplicates inherited commits or adjacent merges obscure the review order | Check each original range, parent pair, resulting tree, signatures and plain log separately. | [Manual integration rehearsal](git-workflow.md) |
| Git strips Markdown headings or a moved tag changes the release after testing | Preserve the signed annotation verbatim, check the tested commit and recheck the tag object before publishing. | [Release workflow](../../tests/release.test.ts) |
| A doubtful release description selects a version or runs as code | Repeat, remove and distort each record of `SHA256SUMS`, name files with paths and put commands into values. Require a refusal before any archive is downloaded. | [Installer](../../tests/installer.test.ts) and [release workflow](../../tests/release.test.ts) |
| A killed installer continues in the background and switches the version | Hold a download, signal only the installer's own process and compare the complete installation before and after. | [Installer](../../tests/installer.test.ts) |
| An installed release cannot reach the next one | Build the last released client from its tag. Let it try to update, run the current installer over it and switch back and forth. | [Installer](../../tests/installer.test.ts) |

## Long architect handoffs

A long trail of older requests displaced current progress and led a
receiver to scan hundreds of tool records. The [continuity suite](../../tests/continuity.test.ts)
checks recent results, plans, revisions and open writes among 981 records,
including a resumed cursor, a small budget and an unavailable generation.
Verify that the receiver can find a report without reading each position.

## Browser rendering and reconnect

Use `tests/browser.mjs` for the responsive sidebar, literal HTML in
Markdown, table layout, a multi-choice response and a restart with an unsent
draft. Target the creation control inside the navigation panel. The
[thread scenarios](../../tests/browser-thread.mjs) replace an
attempt and a question under an open view and check that closing a phone
drawer starts a new read interval.
Drive an open activity dialog from a fixture worker. A synthetic attempt
outside the daemon snapshot disappears on the next refresh. Keep the
dialog open through a quota retry and verify the child and its new status
in both languages.
Run `tests/browser-model.test.ts` when changing response ordering, deltas
or the distinction between a delegated correction and a queued turn.

Drop the response to a conversation setting after the daemon commits it,
hold the next snapshot and press again. The [conversation
scenarios](../../tests/browser-conversation.mjs) require the same request
body, one `subject.configured` event and a switch that keeps its old value
until the snapshot arrives.

A project receipt can race an older snapshot. The receipt and any concurrent
socket events must wait for the next read before navigation. The browser
model suite holds both reads behind explicit barriers and verifies that
the old console state cannot satisfy a creation request.

When a question is answered while a draft is open, the old draft must
stay local. The browser test also submits a distinct project through the
Unix socket after restart and checks that its appearance leaves the draft
intact. An uncertain child needs resolution even while its parent remains
delegated. It must not inflate the running count.

Test recursive SSH search containment with quoted regex alternatives, trailing parent paths and native command deadlines with [command scope](../../tests/command-scope.test.ts).

Cover rejected executor resumes with [one fresh review](../../tests/delegation.test.ts) and keep interruption proofs in [recovery](../../tests/delegation-recovery.test.ts).

Check prior architect attribution and review status in [continuity](../../tests/continuity.test.ts).

Verify quota and quiet intervals across [schedule changes](../../tests/supervision-schedule.test.ts), [browser clocks](../../tests/browser-model.test.ts) and terminal details.
