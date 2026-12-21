import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { config, home } from "../../core/config.ts";
import { requirements } from "../../modules/environment/index.ts";
import { readOwned, replace } from "./files.ts";
import { parsePlan, prepare, snapshot, type Setup } from "./plan.ts";
import { back, quit, terminal, type Prompt } from "./prompt.ts";
import { edit, sections, type Section, type Draft } from "./sections.ts";
import { apply, describe } from "./index.ts";

const labels = {
  language: "Language",
  architect: "Architect",
  console: "Fast model",
  executor: "Executor",
  delegation: "Delegation",
  web: "Web UI",
};

function steps(start: Setup, section?: Section) {
  if (!section) return [...sections];
  const list = new Set<Section>([section]);
  const issues = requirements(start.existing).filter(
    (c) => c.level === "required",
  );
  if (!start.raw.architect || issues.some((c) => c.id.startsWith("architect.")))
    list.add("architect");
  if (issues.some((c) => c.id === "fast")) list.add("console");
  return sections.filter((s) => list.has(s));
}

// Resume only previously completed non-secret choices, and only against
// the same settings. Never save a key or command arguments in a draft.
function progress(start: Setup, section: Section | undefined) {
  const path = join(start.dir, "setup-draft.json");
  let previous = readOwned(path, true);
  function same() {
    if (readOwned(path, true) !== previous)
      throw Error("Another setup changed the draft. Reopen setup.");
  }
  return {
    load() {
      if (!previous) return;
      try {
        const saved = JSON.parse(previous);
        if (
          saved.revision !== start.revision ||
          saved.section !== section ||
          !Number.isInteger(saved.next) ||
          saved.next < 0 ||
          saved.next > sections.length
        )
          return;
        return {
          plan: Object.keys(saved.plan).length ? parsePlan(saved.plan) : {},
          next: saved.next,
        };
      } catch {
        return;
      }
    },
    save(draft: Draft, next: number, list: Section[]) {
      const plan = { ...draft.plan };
      if (draft.secret !== undefined) {
        delete plan.fast;
        next = Math.min(next, list.indexOf("console"));
      }
      if (plan.executor?.adapter === "command") {
        delete plan.executor;
        next = Math.min(next, list.indexOf("executor"));
      }
      same();
      const text =
        JSON.stringify({ revision: start.revision, section, next, plan }) +
        "\n";
      replace(path, text);
      previous = text;
    },
    finish() {
      same();
      if (previous !== undefined) unlinkSync(path);
    },
  };
}

function review(ui: Prompt, start: Setup, draft: Draft) {
  const p = draft.plan;
  ui.say("Review settings");
  console.log(
    "  Architect  " +
      (p.architect?.enabled
        .map((id) =>
          [id, p.architect?.models?.[id], p.architect?.efforts?.[id]]
            .filter(Boolean)
            .join(" "),
        )
        .join(", ") ?? start.existing.architect.adapter),
  );
  console.log(
    "  Fast       " +
      (p.fast?.provider ?? start.existing.models?.fast.provider ?? "—"),
  );
  if (p.executor)
    console.log(
      "  Executor   " + p.executor.alias + " (" + p.executor.adapter + ")",
    );
  if (p.delegation) console.log("  Delegation " + p.delegation.mode);
  if (p.delegation && "effortRange" in p.delegation && p.delegation.effortRange)
    console.log(
      "  Effort     " + Object.values(p.delegation.effortRange).join(" / "),
    );
  if (p.web)
    console.log("  Web UI     " + (p.web.enabled ? p.web.listen : "off"));
}

export async function wizard(section?: string, ui = terminal()) {
  try {
    if (section && !sections.includes(section as Section))
      throw Error(
        "usage: aeolus setup [architect|console|executor|delegation|web|language]",
      );
    const start = snapshot();
    ui.language = start.existing.ui?.language ?? "en";
    const list = steps(start, section as Section | undefined);
    const save = progress(start, section as Section | undefined);
    const saved = save.load();
    const draft: Draft = { plan: {} };
    ui.say("Aeolus setup");
    ui.say(
      "Enter accepts the default. Type :back to go back or :quit to save and exit.",
    );
    let at = 0;
    if (
      saved &&
      saved.next <= list.length &&
      (await ui.confirm("Resume saved setup?", true))
    ) {
      draft.plan = saved.plan;
      at = saved.next;
      if (saved.plan.language) ui.language = saved.plan.language;
    }
    for (;;) {
      try {
        if (at < list.length) {
          const key = list[at];
          ui.say(labels[key]);
          const next = structuredClone(draft);
          try {
            await edit(key, ui, start, next);
            if (Object.keys(next.plan).length) parsePlan(next.plan);
          } catch (error) {
            if (error === back || error === quit) throw error;
            ui.say("Invalid selection. Check the format and try again.");
            continue;
          }
          Object.assign(draft, next);
          if (next.secret === undefined) delete draft.secret;
          save.save(draft, ++at, list);
          continue;
        }
        const current = snapshot(start.file);
        if (current.revision !== start.revision)
          throw Error("Settings changed during review. Reopen setup.");
        review(ui, start, draft);
        let prepared;
        try {
          prepared = await prepare(current, draft.plan, draft.secret);
        } catch (error) {
          ui.say((error as Error).message);
          const n = await ui.choose("Edit a section", [
            ...list.map((s) => labels[s]),
            "Recheck",
            "Save and exit",
          ]);
          if (n > list.length) throw quit;
          at = n;
          continue;
        }
        if (!prepared.changes.summary().length) {
          ui.say("Settings are already up to date.");
          save.finish();
          return true;
        }
        console.log(describe(prepared.changes));
        const choice = await ui.choose(
          "Next",
          ["Apply settings", "Edit a section", "Save and exit"],
          1,
        );
        if (choice === 2) throw quit;
        if (choice === 1) {
          at = await ui.choose(
            "Edit a section",
            list.map((s) => labels[s]),
          );
          continue;
        }
        apply(prepared.changes);
        save.finish();
        if (draft.plan.executor?.adapter === "pi")
          ui.say(
            "Sign in to the private Pi alias before using it. Run aeolus pi login ALIAS, then aeolus pi auth ALIAS.",
          );
        return true;
      } catch (error) {
        if (error !== back) throw error;
        at = Math.max(0, at - 1);
      }
    }
  } catch (error) {
    if (error !== quit) throw error;
    ui.say("Setup paused. Active settings were not changed.");
    return false;
  } finally {
    ui.close();
  }
}

export async function firstRun() {
  const state = existsSync(join(home, "state.sqlite"));
  if (!requirements(config()).some((c) => c.level === "required")) return true;
  const done = await wizard();
  return done || state;
}
