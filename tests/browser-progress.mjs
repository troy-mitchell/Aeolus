// Drive snapshots and responses independently. No clock or network waits.
export async function activityScenarios(page) {
  await page.evaluate(async () => {
    const { activity, inbox, refreshSubagents, status } =
      await import("/panels.js");
    const { attention, quietReview } = await import("/client/model.js");
    const { expireCaptions } = await import("/progress.js");
    const { dialog } = await import("/render.js");
    const now = Date.now();
    const check = (ok, label) => {
      if (!ok) throw Error(label);
    };
    const one = {
      slot: 1,
      status: "running",
      tokens: 12008,
      step: "command",
      summary: { text: "Inspecting the build", at: now - 50000 },
      progress: { text: "Testing a change", at: now - 25000 },
      action: "cargo test",
      title: "Check routing",
    };
    const two = {
      slot: 2,
      status: "running",
      step: "read",
      progress: { text: "<script>hidden</script>", at: now },
      summary: { text: "hidden", at: now + 60000 },
    };
    const a = {
      completed: 0,
      failed: 0,
      latest: {
        seq: 1,
        kind: "progress",
        text: "Checking web/app.js, observe() and --json",
        at: now,
      },
      subagents: { items: [one, two] },
    };
    const run = {
      id: "parent",
      architect: "Planner",
      subject: "s",
      attempt: "a",
      status: "running",
      started: now - 80000,
      takeover: "review",
      reviewing: true,
      activity: a,
    };
    const view = { subjects: [], runs: [run] };
    const requests = [];
    const ctx = {
      state: view,
      current: () => view,
      title: () => "Project",
      api: (path) =>
        new Promise((resolve, reject) =>
          requests.push({ path, resolve, reject }),
        ),
    };
    const update = (latest) => {
      view.runs = latest ? [latest] : [];
      refreshSubagents(view);
    };
    const reply = (data = {}) => ({
      run: "parent",
      attempt: "a",
      tail: [],
      ...data,
    });
    const closed = {
      ...run,
      inputClosed: true,
      quietReview: {
        id: "w",
        subject: "s",
        attempt: "a",
        text: "Check background work",
      },
    };
    const quiet = { ...view, inbox: [], runs: [closed] };
    const clicked = [];
    const groups = inbox(
      {
        ...ctx,
        state: quiet,
        submit: (path) => clicked.push(path),
        open: (subject, entry) => clicked.push(subject + "/" + entry),
      },
      attention(quiet),
    );
    check(
      groups[1].textContent.includes("Unread · 0") &&
        groups[2].textContent.includes("Running · 1") &&
        groups[2].textContent.includes("Quiet · Check background work"),
      "quiet running group",
    );
    for (const button of groups[2].querySelectorAll("button")) button.click();
    check(clicked.join("|") === "s/w|inbox/w/read", "addressed reminder");
    check(
      status({ ...closed, reviewing: false }) === "Running",
      "closed input is independent of work",
    );
    check(status(closed) === "Reviewing", "active review");
    check(
      status({ ...closed, reviewing: false, canEndAndSend: true }) ===
        "Running",
      "an offer to end the turn says nothing about its work",
    );
    for (const key of [
      "canStopAndSend",
      "stoppingForInput",
      "endingForInput",
    ]) {
      const draining = { ...closed, activity: {}, [key]: true };
      check(
        status(draining) === "Waiting for client exit",
        "confirmed exit wait",
      );
      for (const change of [
        { inputClosed: false },
        { attempt: null },
        { parent: "executor" },
        { ended: now },
        { cancel: true },
        { status: "completed" },
      ])
        check(
          status({ ...draining, ...change }) !== "Waiting for client exit",
          "stale exit",
        );
    }
    check(
      activity(closed, ctx).textContent.includes("Input closed"),
      "separate input notice",
    );
    const shell = { ...closed, activity: { backgroundCommands: 2 } };
    check(status(shell) === "Background work", "confirmed command");
    for (const brief of [true, false]) {
      const content = activity(shell, ctx, brief).textContent;
      check(
        content.includes("Background commands 2") &&
          !content.includes("Subagents"),
        "command count and child rows are independent",
      );
    }
    for (const change of [
      { attempt: null },
      { cancel: true },
      { parent: "other" },
      { ended: now },
      { status: "completed" },
      { activity: { backgroundCommands: 1, gap: true } },
      ...[0, -1, 1.5, 17, "2"].map((backgroundCommands) => ({
        activity: { backgroundCommands },
      })),
    ]) {
      const invalid = { ...shell, ...change };
      check(
        status(invalid) !== "Background work" &&
          !activity(invalid, ctx).textContent.includes("Background commands"),
        "invalid or stale command count",
      );
    }
    check(
      activity(closed, ctx).textContent.includes("Check background work"),
      "live reminder",
    );
    for (const update of [
      { attempt: "b" },
      { subject: "x" },
      { parent: "p" },
      { cancel: true },
      { ended: now },
      { status: "completed" },
    ]) {
      check(!quietReview({ ...closed, ...update }), "stale quiet reminder");
    }
    // Older clients may send only a category or an unrecognized tool.
    const legacy = activity(
      {
        ...run,
        activity: {
          subagents: {
            items: ["read", "edit", "write", "search", "new_tool"].map(
              (step, index) => ({ slot: index + 1, status: "running", step }),
            ),
          },
        },
      },
      ctx,
    );
    check(
      Array.from(
        legacy.querySelectorAll(".native-child span"),
        (el) => el.textContent,
      ).join("|") === "Reading|Editing|Writing|Searching|Running",
      "category fallback",
    );
    const interrupted = activity(
      {
        ...run,
        interruptTimeline: {
          attempt: run.attempt,
          segments: [{ started: now + 1 }],
        },
      },
      ctx,
      true,
    );
    check(
      !interrupted.textContent.includes("Checking web/app.js"),
      "previous turn hidden on correction",
    );
    const list = dialog("Activity", activity(run, ctx));
    const open = () => {
      list.querySelector("button.activity").click();
      return Array.from(document.querySelectorAll("dialog[open]")).at(-1);
    };
    const d = open();
    const focus = document.activeElement;
    const text = (selector) => d.querySelector(selector)?.textContent || "";
    const card = () => text(".native-child");
    const content = () => text(".attempt-history");
    check(
      requests.length === 1 && requests[0].path === "runs/parent/activity",
      "one history request",
    );
    check(
      text(".attempt-status") === "Reviewing" &&
        text(".attempt-live").includes("Executor review"),
      "live review",
    );
    check(
      d
        .querySelector(".public-update")
        .compareDocumentPosition(d.querySelector(".native-child")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "architect before helpers",
    );
    check(
      text(".public-update") ===
        "Progress · Checking web/app.js, observe() and --json" &&
        !d.querySelector(".public-update").childElementCount,
      "names stay plain text",
    );
    check(
      card().includes("Inspecting the build") && !card().includes("cargo"),
      "native caption wins",
    );
    check(
      !d.textContent.includes("hidden") &&
        text(".subagents").includes("Reading"),
      "reject invalid caption or time",
    );
    const earlier = {
      slot: 1,
      status: "unknown",
      previousSession: true,
      title: "Check earlier changes",
    };
    const recovered = (items, truncated = false) => ({
      ...run,
      activity: { ...a, subagents: { items, truncated } },
    });
    const active = [2, 3].map((slot) => ({ ...one, slot, resumed: true }));
    const mixed = recovered([earlier, ...active]);
    update(mixed);
    const brief = (r) => activity(r, ctx, true).textContent;
    check(
      brief(mixed).includes("Subagents 2 · Running 2") &&
        brief(mixed).includes("Previous session · 1 unfinished") &&
        d.querySelectorAll(".native-child").length === 2 &&
        text(".native-previous").includes(
          "#1 ○ Not resumed · Check earlier changes",
        ) &&
        !text(".native-previous").includes("tokens") &&
        !text(".subagents").includes("Unconfirmed") &&
        list.querySelectorAll(".native-previous").length === 1,
      "unresolved history is separate in the brief, card and open dialog",
    );
    const only = recovered(
      [{ ...earlier, title: "<script>hidden</script>" }],
      true,
    );
    update(only);
    check(
      !brief(only).includes("Subagents 1") &&
        !brief(only).includes("Running 0") &&
        !text(".subagents").includes("hidden") &&
        text(".subagents").includes("More subagents not shown") &&
        !d.querySelector(".native-child") &&
        text(".native-previous").includes("#1 ○ Not resumed"),
      "no empty current group or unsafe title",
    );
    update(recovered([{ slot: 1, status: "unknown" }, ...active]));
    check(
      card().includes("Unconfirmed") && !d.querySelector(".native-previous"),
      "legacy unknown is not a previous-session notification",
    );
    const all = recovered([{ ...one, resumed: true }, ...active]);
    update(all);
    check(
      brief(all).includes("Subagents 3 · Running 3") &&
        !d.querySelector(".native-previous") &&
        !list.querySelector(".native-previous") &&
        d.querySelectorAll(".native-child").length === 3 &&
        text(".subagents").split("#1").length === 2 &&
        requests.length === 1 &&
        document.activeElement === focus,
      "revival moves one slot in place without refetching or disturbing focus",
    );
    const moved = {
      ...run,
      reviewing: false,
      takeover: "resumed",
      activity: {
        ...a,
        subagents: { items: [{ ...one, tokens: 24080 }, two] },
      },
    };
    update(moved);
    check(
      card().includes("24,080") && requests.length === 1,
      "counters alone do not fetch",
    );
    check(
      text(".attempt-status") === "Running" &&
        text(".attempt-live").includes("Architect resumed"),
      "live takeover",
    );
    check(
      list.querySelector(".activity").getAttribute("aria-label") ===
        "Planner · Running",
      "activity list stays current",
    );
    expireCaptions(view, now + 69999);
    check(
      card().includes("Inspecting the build"),
      "first caption still current",
    );
    expireCaptions(view, now + 70000);
    check(card().includes("Testing a change"), "fallback to explicit progress");
    expireCaptions(view, now + 95000);
    check(
      card().includes("Check routing · cargo test") && requests.length === 1,
      "caption expires independently of token updates",
    );
    const changed = {
      ...moved,
      activity: {
        ...a,
        completed: 1,
        latest: {
          seq: 4,
          at: now,
          kind: "child",
          slot: 1,
          status: "completed",
        },
      },
    };
    update(changed);
    const latest = {
      ...changed,
      activity: {
        ...changed.activity,
        latest: { seq: 5, at: now, kind: "continued" },
        current: { tool: "Read", label: "Reading" },
        subagents: { items: [{ ...one, status: "completed" }, two] },
      },
    };
    update(latest);
    check(
      requests.length === 1 && text(".public-update").includes("another tool"),
      "coalesce during live parent update",
    );
    check(
      card().includes("Completed · Check routing") &&
        !card().includes("Inspecting"),
      "finished child clears transient captions",
    );
    check(document.activeElement === focus, "updates keep focus");
    await requests[0].resolve(
      reply({ tail: [{ kind: "tool.ended", label: "stale" }] }),
    );
    check(
      requests.length === 2 && !d.textContent.includes("stale"),
      "discard superseded response and fetch once",
    );
    await requests[1].resolve(
      reply({
        tail: [
          { seq: 2, kind: "tool.started", tool: "Read", at: now },
          {
            seq: 3,
            kind: "tool.ended",
            tool: "Read",
            startedSeq: 2,
            outcome: "succeeded",
            at: now,
          },
        ],
        notes: [
          { seq: 7, kind: "internal", text: "hidden" },
          latest.activity.latest,
          changed.activity.latest,
          a.latest,
          {
            seq: 6,
            kind: "summary",
            text: "Reviewing public changes",
            at: now,
          },
        ],
        notesTruncated: true,
      }),
    );
    check(
      /truncated.*Checking web\/app\.js, observe\(\) and --json.*Read.*Subagent #1 · Completed.*another tool.*Reasoning summary.*Reviewing public changes/s.test(
        content(),
      ),
      "ordered milestones",
    );
    check(
      /^\d\d:\d\d:\d\d$/.test(text(".public-event small")),
      "local seconds",
    );
    check(
      content().split("Read").length === 2 && !content().includes("hidden"),
      "only one paired tool and public notes",
    );
    update({ ...latest, activity: { ...latest.activity, completed: 2 } });
    check(requests.length === 3, "tool completion fetches history");
    update({ ...latest, attempt: "replacement" });
    await requests[2].resolve(reply({ tail: [{ label: "old attempt" }] }));
    check(
      d.textContent.includes("no longer matches") &&
        !d.querySelector(".native-child") &&
        !d.textContent.includes("old attempt"),
      "attempt replacement retires view",
    );
    d.close();
    const retired = open();
    check(
      retired.textContent.includes("no longer matches") &&
        requests.length === 3,
      "old activity list cannot open replacement",
    );
    retired.close();
    update(run);
    const wrong = open();
    await requests[3].resolve(
      reply({ run: "another", tail: [{ label: "private" }] }),
    );
    check(
      wrong.textContent.includes("unavailable") &&
        !wrong.textContent.includes("private"),
      "wrong run rejected",
    );
    update(latest);
    await requests[4].reject(Error("private"));
    check(
      wrong.textContent.includes("unavailable") &&
        !wrong.textContent.includes("private"),
      "error does not reveal transport details",
    );
    update(run);
    wrong.close();
    await requests[5].resolve(reply({ tail: [{ label: "late" }] }));
    check(
      !wrong.textContent.includes("late") && requests.length === 6,
      "late response cannot update closed dialog",
    );
    const detached = open();
    update(undefined);
    await requests[6].resolve(reply());
    check(
      detached.textContent.includes("no longer matches"),
      "missing project retires open request",
    );
    detached.close();
    list.close();
  });
}
