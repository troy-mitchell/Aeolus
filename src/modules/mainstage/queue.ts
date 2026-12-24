import { consoleProfile } from "../profiles/index.ts";
import { TopicLedger } from "../topics/ledger.ts";
import { TopicSearch } from "../topics/search.ts";
import { cleanFiles } from "../../core/cleanup.ts";
import {
  checkDeletions,
  deletedMeanwhile,
  deletions,
  expireTitles,
  isDeleted,
} from "../../core/deleted.ts";
import {
  alreadyDeleted,
  claim,
  completeRemoval,
  prepareRemoval,
  release,
} from "./removal.ts";
import {
  SessionOccupied,
  type Adoption,
  type ArchiveDecision,
  type Removal,
  type SessionJob,
} from "../../contracts/session.ts";
import { Architects } from "../architects/index.ts";
import {
  attach,
  loadSelected,
  discover,
  verifyManaged,
} from "../sessions/external.ts";
import { Titles } from "./titles.ts";
import {
  confirmSession,
  discovered,
  selectSession,
  selectSubject,
  rename,
  currentTarget,
  proposeChange,
  changeVisibility,
} from "./management.ts";
import { answerText } from "../../contracts/question.ts";
import { excerpt } from "../../contracts/work.ts";
import { publish, withdraw, type Notice } from "../../core/inbox.ts";
import { estimate, History } from "./context.ts";
import type { Store } from "../../core/db.ts";
import { id, type Config } from "../../core/config.ts";
import { infer, overhead, InvalidDispatch } from "./inference.ts";
import { createModelService } from "../models/index.ts";
import { compile } from "./compiler.ts";
import { checkBinding, Router, type Plan } from "./router.ts";
import { checkOffer, decide, type Conversations } from "./archive.ts";
import { checkedDirectory, checkReplacement } from "./clarification.ts";
import type { Exchange } from "./types.ts";
import { LiveTurns } from "./live.ts";

type Result = {
  subjectId?: string;
  runId?: string;
  inputId?: string;
  delivery?: "sending" | "held" | "rejected" | "waiting";
};
type Action = (path: string, body: Record<string, unknown>) => Result;

export class MainStage {
  db: Store;
  cfg: Config;
  action: Action;
  history: History;
  private readonly lifetime = new AbortController();
  private readonly titles: Titles;
  private readonly ledger: TopicLedger;
  private readonly search = new TopicSearch();
  private readonly architects: Architects;
  private readonly models: ReturnType<typeof createModelService>;
  private readonly turns = new LiveTurns();
  // The next check for deleted titles past their time, in Unix milliseconds.
  private expiry = 0;
  private readonly owner?: Conversations;
  constructor(
    db: Store,
    cfg: Config,
    action: Action,
    models = createModelService(),
    architects = new Architects(),
    conversations?: Conversations,
  ) {
    this.owner = conversations;
    this.db = db;
    this.cfg = cfg;
    this.action = action;
    this.models = models;
    this.architects = architects;
    this.history = new History(db, models);
    this.ledger = new TopicLedger(db);
    this.titles = new Titles(db, models, this.lifetime.signal);
    db.tx(() => {
      // Original per-directory summaries overlap; rebuild from the raw ledger.
      // Preserve subject links but never import launch paths or profile names.
      const old = db.db
        .prepare(
          `SELECT rowid seq,body FROM exchanges WHERE json_type(body,'$.seq') IS NULL ORDER BY rowid`,
        )
        .all();
      if (old.length) {
        const answers = new Map(
          db
            .all<{ role: string; run: string; text: string }>("entries")
            .filter((e) => e.role === "Console")
            .map((e) => [e.run, e.text]),
        );
        for (const r of old) {
          const { id, text, status, subject } = JSON.parse(String(r.body));
          const x: Exchange = {
            id,
            text,
            status,
            subject,
            seq: Number(r.seq),
            answer: answers.get(id),
            kind: subject ? "dispatch" : "direct",
          };
          db.put("exchanges", x);
          if (status !== "done") this.interrupt(x);
        }
      }
      for (const x of db.pendingExchanges())
        if (x.status === "running" || x.job?.type === "remove")
          this.interrupt(x);
    });
  }
  stop() {
    this.lifetime.abort();
    this.turns.clear();
    this.search.close();
  }
  // What the unanswered messages are doing. The ledger decides which ones
  // still exist: a message can be rolled back or deleted. A turn that ran
  // during a deletion can repeat what is gone, so it is left out as well.
  live() {
    const pending = this.db.pendingExchanges().filter((x) => !x.deleted);
    return this.turns.list(pending.map((x) => x.id));
  }
  private get conversations() {
    if (!this.owner) throw Error("Conversations cannot be archived here.");
    return this.owner;
  }
  interrupt(x: Exchange) {
    if (x.job?.type === "remove") {
      if (isDeleted(this.db, x.job.request.target.id))
        return this.save(x, alreadyDeleted);
      release(this.db, x.job, x.id);
      this.save(x, {
        kind: "interrupted",
        answer:
          "Deletion interrupted. Local history kept. Check the native client before trying again. The request was not repeated.",
      });
      return;
    }
    this.save(x, {
      kind: "interrupted",
      answer: "Console stopped before completion. The request was not resent.",
    });
  }
  respond(
    item: Notice,
    body: Record<string, unknown>,
  ): Result & { exchangeId?: string } {
    if (body.decision === "decline") {
      withdraw(this.db, item.source);
      this.db.entry("main", "Console", "Declined.", item.source);
      return { exchangeId: item.source };
    }
    if (item.action?.type === "selectSubject") {
      const job = selectSubject(item, body);
      withdraw(this.db, item.source);
      return this.accept("Select a subject", undefined, job);
    }
    if (item.action?.type === "selectSession") {
      const plan = selectSession(item, body);
      withdraw(this.db, item.source);
      const result = this.accept("Select a session");
      this.save(this.db.get<Exchange>("exchanges", result.exchangeId), plan);
      return result;
    }
    if (
      item.action?.type === "selectArchived" ||
      item.action?.type === "archived" ||
      item.action?.type === "replaceArchived"
    )
      return this.settle(item, item.action, body);
    if (item.action) {
      if (
        body.decision !== "approve" ||
        body.text !== undefined ||
        body.choices !== undefined
      )
        throw Error("Explicit confirmation required");
      if (item.action.type === "confirmChange") {
        if (item.action.operation === "delete") {
          const request = item.action;
          const review = request.includeNative && !request.nativeRevision;
          const job: Removal = {
            type: review ? "reviewRemoval" : "remove",
            request,
          };
          const result = this.accept(
            review ? "Review native deletion" : "Confirm deletion",
            undefined,
            job,
          );
          claim(this.db, job, result.exchangeId);
          withdraw(this.db, item.source);
          return result;
        }
        const plan = changeVisibility(this.db, item.action, this.conversations);
        this.ledger.forget(item.action.target.id);
        const result = this.accept(
          item.action.operation === "restore"
            ? "Confirm restore"
            : "Confirm archive",
        );
        this.save(this.db.get<Exchange>("exchanges", result.exchangeId), plan);
        return result;
      }
      if (item.action.type === "adopt") {
        withdraw(this.db, item.source);
        return this.accept("Adopt selected session", undefined, item.action);
      }
      if (item.action.type === "reply") {
        const { entry, questionId, text } = item.action;
        const target = this.db.get<Notice>("inbox", entry);
        if (
          target.kind !== "question" ||
          target.questionId !== questionId ||
          target.subject === "main"
        )
          throw Error("Question changed");
        this.db.managed(target.subject);
        const receipt = this.action("/v1/inbox/" + entry + "/answer", {
          questionId,
          ...(body.mode ? { mode: body.mode } : {}),
          text,
        });
        this.db.entry(
          "main",
          "Console",
          "Reply submitted to " + this.db.subject(target.subject).title + ".",
          item.source,
        );
        return receipt;
      }
      const target = this.db.get<Notice>("inbox", item.action.target);
      const exchange = this.db.get<Exchange>("exchanges", item.source);
      return this.action("/v1/inbox/" + target.id + "/answer", {
        questionId: target.questionId,
        text: exchange.text,
        ...(body.mode ? { mode: body.mode } : {}),
      });
    }
    if (body.decision !== undefined) throw Error("Enter a reply");
    const text = answerText(item.form, body);
    const source = this.db.get<Exchange>("exchanges", item.source);
    const reply =
      source.clarify === "subject" && item.form
        ? source.candidates![item.form.choices.indexOf(text)]
        : text;
    const result = this.accept(reply, item.source);
    withdraw(this.db, item.source);
    return result;
  }
  // The answer, the conversation and the saved request change together.
  private settle(
    item: Notice,
    action: ArchiveDecision,
    body: Record<string, unknown>,
  ) {
    const { db, conversations } = this;
    const { said, plan, restore, remove } = decide(
      db,
      item,
      action,
      body,
      (id) => conversations.preview(id),
    );
    withdraw(db, item.source);
    const result = this.accept(said);
    const x = db.get<Exchange>("exchanges", result.exchangeId);
    db.put("exchanges", { ...x, status: "running" });
    if (restore) conversations.restore(restore);
    this.merge(x.id, plan);
    if (db.get<Exchange>("exchanges", x.id).status !== "done")
      throw Error("The console is stopping. Nothing was sent.");
    // A deletion marks every running turn, and a marked one sends nothing.
    // So the request goes to its new conversation first.
    if (remove) conversations.remove(remove.id, remove.stamp);
    return result;
  }
  accept(text: string, respondingTo?: string, job?: SessionJob) {
    if (typeof text !== "string" || !text.trim())
      throw Error("Enter a message");
    if (!job && !this.cfg.models?.fast)
      throw Error("Configure models.fast to route new work");
    const seq = Number(
      this.db.db
        .prepare("SELECT coalesce(max(rowid),0)+1 seq FROM exchanges")
        .get()!.seq,
    );
    const x: Exchange = {
      id: id(),
      text,
      seq,
      status: "queued",
      respondingTo,
      job,
    };
    this.db.put("exchanges", x);
    this.db.entry("main", "You", text, x.id);
    this.turns.open(x.id);
    return { exchangeId: x.id };
  }
  tick() {
    for (const x of this.db.pendingExchanges()) {
      if (x.status !== "queued") continue;
      // An idle console may have no other event until the answer arrives.
      this.db.tx(() => {
        x.status = "running";
        this.db.put("exchanges", x);
        this.db.event("exchange.started", x.id);
      });
      void this.prepare(x)
        .then((plan) => this.merge(x.id, plan))
        .catch((error) => {
          this.merge(x.id, { kind: "failed", answer: String(error) });
        })
        .finally(() => this.turns.end(x.id));
    }
    if (Date.now() >= this.expiry) {
      this.expiry = Date.now() + 60 * 60 * 1000;
      expireTitles(this.db);
    }
    this.titles.tick(this.cfg.models?.fast);
  }
  private async adopt(job: Adoption, afterClose: boolean): Promise<Plan> {
    const request = job.request
      ? this.db.get<Exchange>("exchanges", job.request)
      : undefined;
    const { lookupId, requestRange } = job;
    const preview = { lookupId, request, requestRange };
    try {
      const attachment = await loadSelected(
        this.db,
        this.cfg,
        this.architects,
        this.lifetime.signal,
        job.candidate,
        afterClose,
      );
      if ("review" in attachment)
        return confirmSession(attachment.review, {
          ...preview,
          refreshed: true,
        });
      return request
        ? { kind: "dispatch", attachment, sources: [request.id], requestRange }
        : { kind: "managed", attachment };
    } catch (error) {
      if (!(error instanceof SessionOccupied)) throw error;
      return confirmSession(
        { ...job.candidate, activity: error.activity },
        preview,
      );
    }
  }
  private claims(x: Exchange, plan: Plan) {
    const sources: string[] = [];
    for (const source of [plan.consumes, plan.clarification]) {
      if (!source || source === x.respondingTo) continue;
      const expected = plan.claims?.find((i) => i.source === source);
      const pending = this.db.pendingNotices().find((i) => i.source === source);
      if (
        !expected ||
        !pending ||
        expected.id !== pending.id ||
        expected.questionId !== pending.questionId
      )
        throw Error("Request already accepted or dismissed.");
      sources.push(source);
    }
    return sources;
  }
  private async prepare(x: Exchange): Promise<Plan> {
    const signal = this.lifetime.signal;
    const live = this.turns.open(x.id);
    if (x.job) live.phase("dispatching");
    if (x.job?.type === "remove" || x.job?.type === "reviewRemoval")
      return prepareRemoval(
        this.db,
        this.cfg,
        this.architects,
        signal,
        x.job,
        x.id,
      );
    if (x.job?.type === "adopt") return this.adopt(x.job, false);
    const plan: Plan = x.job ? { management: x.job } : await this.branch(x);
    live.phase("dispatching");
    if (plan.adoption) {
      // Don't open the selected session after a decline during inference.
      this.claims(x, plan);
      const { consumes, clarification, claims } = plan;
      return {
        ...(await this.adopt(plan.adoption, true)),
        consumes,
        clarification,
        claims,
      };
    }
    if (plan.management) {
      const { target, change } = plan.management;
      const s = currentTarget(this.db, target);
      if (change.operation === "delete")
        return proposeChange(this.db, s, "delete", change.includeNative);
      if (change.operation === "detach" || change.operation === "restore") {
        const proposal = proposeChange(this.db, s, change.operation);
        if (change.operation === "detach") this.conversations.check(s.id);
        return proposal;
      }
      if (change.operation === "regenerate")
        plan.suggestion = await this.titles.suggest(
          this.cfg.models!.fast!,
          s.id,
        );
      return plan;
    }
    if (!plan.lookup) return plan;
    signal.throwIfAborted();
    const { options, unavailable } = await discover(
      this.db,
      this.cfg,
      this.architects,
      signal,
      plan.lookup,
    );
    return discovered(options, unavailable, x.id);
  }
  async branch(x: Exchange): Promise<Plan> {
    const fast = this.cfg.models?.fast;
    if (!fast) throw Error("Configure models.fast");
    if (estimate(x.text) + overhead(fast) > fast.contextWindow - fast.maxTokens)
      throw Error("Input too long. Split the message.");
    const router = new Router(this.db, x, this.architects.ids());
    const local = router.command();
    if (local) return local;
    // A turn can make several requests. Check before each one, because a
    // deletion in between must not send the earlier history again.
    const since = deletions(this.db);
    const models: Pick<typeof this.models, "infer"> = {
      infer: async (...request) => {
        checkDeletions(this.db, since);
        return this.models.infer(...request);
      },
    };
    const live = this.turns.open(x.id);
    live.phase("history");
    const profile = consoleProfile(this.cfg.dir);
    const history = await this.history.prepare(
      fast,
      x,
      router.previous,
      (room) =>
        router.suggest(this.ledger, this.search, this.lifetime.signal, room),
      !!router.adoption,
      profile,
    );
    this.lifetime.signal.throwIfAborted();
    router.checkCandidates();
    const route = (repair: boolean | string = false) =>
      infer(
        models,
        fast,
        x.text,
        x.id,
        history,
        !!router.adoption,
        repair ? undefined : profile,
        this.lifetime.signal,
        repair,
        !repair && router.canRead ? router.readReport.bind(router) : undefined,
        live,
      );
    try {
      const first = await route();
      const plan = router.resolve(first);
      const target = router.quotedContinuation(first, plan);
      if (!target) return plan;
      this.lifetime.signal.throwIfAborted();
      router.checkCandidates();
      try {
        const fixed = await route(target);
        if (
          fixed.name === "dispatch_to_subject" &&
          fixed.exchangeId === x.id &&
          fixed.subjectId === target &&
          !fixed.cwd &&
          !fixed.newTopic &&
          !fixed.replyTo &&
          !fixed.includePriorAnswer &&
          !fixed.directoryAnswer
        ) {
          // Recompute evidence from the verified quote. A second proposal
          // cannot introduce extra references or change the source text.
          const corrected = router.resolve({
            name: "dispatch_to_subject",
            exchangeId: x.id,
            subjectId: target,
          });
          if (corrected.kind === "dispatch") return corrected;
        }
      } catch (error) {
        if (this.lifetime.signal.aborted) throw error;
        // The original clarification remains safe on a provider failure.
      }
      return plan;
    } catch (error) {
      if (!(error instanceof InvalidDispatch)) throw error;
      const source = router.correctionSource();
      if (!source) throw error;
      // One bounded correction against the same snapshot. Only the same
      // question may be answered. No new action or skill can be selected.
      this.lifetime.signal.throwIfAborted();
      router.checkCandidates();
      try {
        const proposal = await route(true);
        if (
          proposal.name === "dispatch_to_subject" &&
          proposal.replyTo === source.id &&
          proposal.exchangeId === x.id &&
          !proposal.includePriorAnswer
        )
          return router.resolve(proposal);
      } catch (second) {
        if (!(second instanceof InvalidDispatch)) throw second;
      }
      return router.retryDirectory(source);
    }
  }
  merge(exchangeId: string, plan: Plan) {
    const db = this.db;
    if (!db.db.isOpen || this.lifetime.signal.aborted) return;
    let cleanup = false;
    db.tx(() => {
      const x = db.get<Exchange>("exchanges", exchangeId);
      if (x.status !== "running") return;
      // The model may have read the deleted conversation, so its words can
      // repeat it and the request can be meant for it.
      if (x.deleted) plan = { kind: "failed", answer: deletedMeanwhile };
      if (x.job?.type === "remove") {
        if (isDeleted(db, x.job.request.target.id)) plan = alreadyDeleted;
        else if (plan.kind === "managed") {
          completeRemoval(db, x.job, x.id);
          this.ledger.forget(x.job.request.target.id);
          cleanup = true;
        } else {
          release(db, x.job, x.id);
          plan.answer =
            "Local history kept. " +
            plan.answer +
            (x.job.request.includeNative
              ? " Check the native client before trying again."
              : "");
        }
      }
      if (
        plan.directoryLiteral &&
        checkedDirectory(plan.directoryLiteral) !== plan.cwd
      )
        throw Error("Project directory changed. Check the path and try again.");
      for (const source of plan.directorySources ?? []) {
        const current = db.get<Exchange>("exchanges", source.id);
        if (
          current.text !== source.text ||
          current.kind !== source.kind ||
          current.answer !== source.answer ||
          current.subject !== source.subject ||
          current.clarify !== source.clarify ||
          JSON.stringify(current.sources) !== JSON.stringify(source.sources)
        )
          throw Error("The original question changed. Nothing was sent.");
      }
      for (const target of plan.bindings ?? []) checkBinding(db, target);
      checkOffer(db, plan);
      if (plan.management) {
        const subject = rename(db, plan.management, plan.suggestion);
        plan.kind = "managed";
        plan.subject = subject.id;
        plan.answer = "Renamed · " + subject.title;
      }
      // Consume the exact decisions from the routing snapshot. A concurrent
      // decline, replacement or second reply invalidates the whole operation.
      for (const source of this.claims(x, plan)) withdraw(db, source);
      if (plan.replaces) {
        if (
          plan.kind !== "dispatch" ||
          plan.subject ||
          plan.attachment ||
          plan.sources?.length !== 1 ||
          plan.sources[0] !== x.id
        )
          throw Error("Invalid project replacement");
        checkReplacement(db, x, plan.replaces, plan.cwd);
      }
      if (plan.attachment) {
        const subject = attach(db, this.cfg, plan.attachment);
        plan.subject = subject.id;
        plan.answer =
          "Adopted · " +
          subject.title +
          " · Your next message will resume the original session.";
      }
      if (
        plan.kind === "dispatch" ||
        plan.kind === "cancel" ||
        plan.kind === "answer"
      ) {
        const path =
          plan.kind === "dispatch"
            ? plan.subject
              ? "/v1/subjects/" + plan.subject + "/send"
              : "/v1/subjects"
            : "/v1/runs/" + plan.run + "/" + plan.kind;
        const body =
          plan.kind === "dispatch"
            ? {
                text: compile(
                  db,
                  plan.sources!,
                  plan.prior,
                  plan.refs,
                  plan.requestRange,
                ),
                ...(!plan.subject ? { cwd: plan.cwd, title: plan.title } : {}),
              }
            : plan.kind === "answer"
              ? {
                  text: db.run(plan.run!).form
                    ? x.text.trim().replace(/^answer\s+\S+\s+/, "")
                    : x.text,
                  questionId: plan.questionId,
                }
              : {};
        if (
          plan.waitingFor &&
          !db
            .pendingNotices()
            .some(
              (n) =>
                n.subject === plan.subject &&
                n.questionId === plan.waitingFor &&
                n.kind === "question",
            )
        )
          throw Error("Question changed. Original message not sent.");
        // Claim the whole source chain and the action receipt atomically.
        // A duplicate clarification must never create a second subject.
        const result: Result = db.once(
          "ms:" + (plan.receipt ?? x.id),
          JSON.stringify({ path, body }),
          () => {
            if (plan.receipt || (plan.sources && plan.sources.length > 1)) {
              const used = db
                .all<Exchange>("exchanges")
                .some(
                  (p) =>
                    p.kind === "dispatch" &&
                    p.sources?.some((id) => plan.sources!.includes(id)),
                );
              if (used)
                throw Error(
                  "Request already accepted. Continue in the original subject.",
                );
            }
            return this.action(path, body);
          },
        );
        if (plan.replaces) {
          if (
            result.delivery ||
            !result.runId ||
            !result.subjectId ||
            db.run(result.runId).subject !== result.subjectId ||
            db.subject(result.subjectId).cwd !== plan.cwd
          )
            throw Error("The replacement was not dispatched.");
          checkReplacement(db, x, plan.replaces, plan.cwd);
          withdraw(db, plan.replaces.source);
        }
        if (result.delivery === "waiting") {
          const r = db.run(result.runId!);
          if (
            plan.kind !== "dispatch" ||
            r.subject !== plan.subject ||
            r.parent ||
            r.status !== "waiting"
          )
            throw Error("Question changed");
          const prompt = db
            .pendingNotices()
            .find(
              (n) =>
                n.source === r.id &&
                n.questionId === r.questionId &&
                n.kind === "question",
            );
          if (
            prompt &&
            r.questionId &&
            plan.waitingFor === r.questionId &&
            r.question &&
            (!r.form || r.form.custom)
          ) {
            // Only the original user messages belong here. Local choices,
            // model references and synthesized compiler context are excluded.
            const text = compile(db, plan.sources!);
            return this.save(x, {
              kind: "confirm",
              subject: r.subject,
              run: r.id,
              action: {
                type: "reply",
                entry: prompt.id,
                questionId: r.questionId,
                text,
              },
              answer:
                "Send your message to " +
                db.subject(r.subject).title +
                "? Open Space n to review.\n\n" +
                r.question +
                "\n\nYour reply\n" +
                text,
            });
          }
          const question = excerpt(r.question ?? "", 160)
            .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
            .replaceAll("`", "'")
            .trim();
          const command = "answer " + (r.questionId ?? r.id) + " <text>";
          return this.save(x, {
            kind: "status",
            subject: r.subject,
            run: r.id,
            answer:
              "This project is waiting for your answer. Message not sent." +
              (question ? "\n\n`" + question + "`" : "") +
              "\n\nOpen Space n (g for ignored reminders) or type `" +
              command +
              "`.",
          });
        }
        // An accepted answer keeps its project entry ID across delivery.
        // Link that copy without matching the user's text on the console.
        x.inputId =
          plan.kind === "answer" && result.runId
            ? db.run(result.runId).answerId
            : result.inputId;
        plan.run = result.runId ?? plan.run;
        plan.subject = result.subjectId ?? plan.subject;
        plan.answer =
          plan.kind === "cancel"
            ? "Cancellation requested. Waiting for confirmation."
            : result.delivery === "rejected"
              ? "Not delivered. Check the subject status."
              : result.delivery === "held"
                ? "Queued for the next turn after delegated work and review."
                : result.delivery === "sending"
                  ? "Sending. Waiting for a native receipt."
                  : plan.kind === "answer"
                    ? "Answer accepted."
                    : "Dispatched · " +
                      db.subject(plan.subject!).title +
                      " · Press Enter to view";
        if (plan.attachment) {
          plan.answer += "\n\nRequest · " + excerpt(body.text!, 160);
          x.previewsRequest = true;
        }
      }
      this.save(x, plan);
    });
    if (cleanup) cleanFiles(db, exchangeId);
  }
  save(
    x: Exchange,
    {
      kind,
      answer,
      subject,
      run,
      clarify,
      waitingFor,
      sources,
      prior,
      candidates,
      form,
      action,
      questionId,
      link,
      archived,
    }: Plan,
  ) {
    // A preview can finish routing after another terminal has already
    // answered, replaced or hidden its recipient.
    if (
      action?.type === "send" &&
      !this.db
        .pendingNotices()
        .some(
          (item) =>
            item.id === action.target &&
            item.kind === "question" &&
            item.questionId === questionId,
        )
    )
      throw Error("Question changed");
    if (link) verifyManaged(this.db, this.cfg, this.architects, link);
    if (kind === "ask") {
      const original = x.respondingTo
        ? this.db.get<Exchange>("exchanges", x.respondingTo)
        : undefined;
      sources = [...(original?.sources ?? []), x.id];
    }
    if (
      clarify === "subject" &&
      candidates?.length &&
      candidates.length <= 12
    ) {
      form = {
        choices: candidates.map((id) => this.db.subject(id).title + " · " + id),
      };
    }
    const { job, ...saved } = x;
    const completed: Exchange = {
      ...saved,
      kind,
      answer,
      subject: subject ?? x.subject,
      run,
      clarify,
      waitingFor,
      candidates,
      sources,
      prior,
      archived,
      status: "done",
    };
    this.db.put("exchanges", completed);
    const key = this.db.entry("main", "Console", answer!, x.id);
    if (
      kind === "managed" ||
      kind === "choose" ||
      kind === "ask" ||
      kind === "confirm" ||
      kind === "direct" ||
      kind === "failed" ||
      kind === "interrupted" ||
      kind === "clarify"
    ) {
      const prompt =
        kind === "ask" ||
        kind === "choose" ||
        clarify === "subject" ||
        clarify === "project";
      publish(this.db, {
        questionId: prompt || kind === "confirm" ? x.id : undefined,
        form,
        action,
        id: key,
        source: x.id,
        subject: "main",
        text: answer!,
        kind:
          kind === "confirm"
            ? "confirmation"
            : prompt
              ? "question"
              : kind === "failed" || kind === "interrupted"
                ? "review"
                : "unread",
      });
    }
  }
}
