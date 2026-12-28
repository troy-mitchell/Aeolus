import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  readdirSync,
  chmodSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { nativeSandboxSkip } from "./native-sandbox.ts";
import { loadModels } from "../src/core/models.ts";
import { createInspectionService, createModelService } from "../src/modules/models/index.ts";
import { infer, overhead } from "../src/modules/mainstage/inference.ts";
import { decode } from "../src/modules/models/native/protocol.ts";
const root = mkdtempSync("/tmp/aeolus-native-");
after(() => rmSync(root, { recursive: true, force: true }));
const state = join(root, "state");
process.env.HOME = root;
process.env.AEOLUS_HOME = state;
delete process.env.CODEX_HOME;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.PATH = root;
process.env.ANTHROPIC_API_KEY = "fixture-key";
process.env.OPENAI_API_KEY = "fixture-key";
const { sandbox, run } =
  await import("../src/modules/models/native/sandbox.ts");
const ids = { claude: "claude-haiku-5-5", codex: "gpt-6-luna" };
const settings = (provider: keyof typeof ids) =>
  loadModels(root, { fast: { provider, model: ids[provider] } }).fast;
const command = (name: string, code: string) =>
  writeFileSync(join(root, name), "#!/usr/bin/node\n" + code, { mode: 0o700 });
const skip = nativeSandboxSkip();
test("native roles accept full IDs only, never inherit API endpoints or fall back", () => {
  for (const [provider, model] of Object.entries(ids)) {
    for (const name of [
      provider,
      "luna",
      "haiku",
      "default",
      "gpt-6-latest",
      "claude-sonnet-latest",
      model + " ",
    ]) {
      assert.throws(
        () => loadModels(root, { fast: { provider, model: name } }),
        /full native model ID/,
      );
    }
    for (const extra of [
      { apiKeyEnv: "TOKEN" },
      { baseUrl: "https://example.org" },
      { api: "openai-completions" as const },
    ]) {
      assert.throws(
        () => loadModels(root, { fast: { provider, model, ...extra } }),
        /CLI login/,
      );
    }
  }
  assert.throws(
    () => loadModels(root, { fast: { model: "incomplete" } }),
    /baseUrl/,
  );
  assert(overhead(settings("codex")) > overhead(settings("claude")));
});
function profiles() {
  for (const client of ["codex", "claude"]) {
    const dir = join(root, "." + client);
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(join(dir, "sessions", "old"), "private");
    writeFileSync(join(dir, "AGENTS.md"), "private");
    writeFileSync(join(dir, "config.toml"), "private");
  }
}
test("the sandbox rejects unsafe roots and never generates a new CLI profile", () => {
  delete process.env.PATH;
  assert.throws(() => sandbox("codex"), /Install/);
  process.env.PATH = "relative:/missing:" + root;
  command("codex", "");
  assert.throws(() => sandbox("codex"), /Sign in/);
  process.env.CODEX_HOME = state;
  assert.throws(() => sandbox("codex"), /default/);
  delete process.env.CODEX_HOME;
  profiles();
  const fast = join(state, "fast");
  mkdirSync(fast, { recursive: true });
  chmodSync(fast, 0o755);
  assert.throws(() => sandbox("codex"), /0700/);
  chmodSync(fast, 0o700);
  const file = join(root, ".codex", "hooks.json");
  symlinkSync("config.toml", file);
  assert.throws(() => sandbox("codex"), /profile entry/);
  rmSync(file);
  const dir = join(root, ".codex", "plugins");
  symlinkSync("sessions", dir);
  assert.throws(() => sandbox("codex"), /profile directory/);
  rmSync(dir);
});
const check = String.raw`
const fs=require("node:fs"),assert=require("node:assert/strict");
const args=process.argv.slice(2);
const dir=process.env.HOME+"/."+process.argv[1].split("/").pop();
assert.equal(process.cwd(),process.env.HOME+"/state/fast");
assert(!process.env.OPENAI_API_KEY&&!process.env.ANTHROPIC_API_KEY);
assert(!process.env.CODEX_HOME&&!process.env.CLAUDE_CONFIG_DIR);
assert(!fs.existsSync(process.env.HOME+"/project"));
assert(!fs.existsSync(dir+"/sessions/old"));
assert.equal(fs.readFileSync(dir+"/AGENTS.md","utf8"),"");
assert.equal(fs.readFileSync(dir+"/config.toml","utf8"),"");
fs.writeFileSync(dir+"/sessions/new","private");
fs.writeFileSync(dir+"/changes","volatile");
fs.writeFileSync("scratch","temporary");
`;
const claude = String.raw`
assert(args.includes("--safe-mode")&&args.includes("--restricted")&&args.includes("--strict-mcp-config"));
assert.equal(args[args.indexOf("--tools")+1],"");
if(args.includes("auth")){console.log(JSON.stringify({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty",subscriptionType:"pro"}));process.exit(0)}
assert(args.includes("--no-session-persistence"));
assert(!args.includes("--system-prompt"));
const system=fs.readFileSync(args[args.indexOf("--system-prompt-file")+1],"utf8");
assert(system.includes("Do not use client tools."));
assert(!args.join(" ").includes("Do not use client tools."));
const input=JSON.parse(fs.readFileSync(0,"utf8"));
const model=args[args.indexOf("--model")+1];
const result=JSON.stringify({name:"direct",value:input.currentRequest});
console.log(JSON.stringify({type:"result",is_error:false,subtype:"success",num_turns:1,modelUsage:{[model]:{}},result,usage:{input_tokens:1,output_tokens:2}}));
`;
const codex = String.raw`
assert(args.includes("app-server")&&args.includes("features.code_mode_host=false"));
const model="gpt-6-luna";
const send=x=>console.log(JSON.stringify(x));
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params:p}=JSON.parse(line);
 if(!id)return;
 const reply=result=>send({id,result});
 if(id===1){send({method:"ready"});reply({})}
 if(id===2)reply({account:{type:"chatgpt"}});
 if(id===3)reply({data:[{model}]});
 if(id===4){
 assert(p.ephemeral&&p.sandbox==="read-only"&&p.approvalPolicy==="never"&&!p.environments.length&&!p.allowProviderModelFallback);
 reply({...p,instructionSources:[],thread:{id:"s",ephemeral:true},sandbox:{type:"readOnly"}});
 }
 if(id===5){
 assert(p.outputSchema&&!p.environments.length);
 reply({turn:{id:"r"}});
 const notify=(method,params)=>send({method,params:{threadId:"s",turnId:"r",...params}});
 const text=JSON.parse(p.input[0].text).currentRequest;
 notify("thread/tokenUsage/updated",{tokenUsage:{total:{inputTokens:5,outputTokens:2}}});
 notify("item/started",{item:{type:"userMessage"}});
 notify("item/completed",{item:{type:"agentMessage",text:JSON.stringify({name:"direct",value:text})}});
 notify("turn/completed",{turn:{id:"r",status:"completed"}});
 }
});
`;
test(
  "both clients share one Fast path while parallel scratch files, history and settings stay isolated",
  { skip },
  async () => {
    profiles();
    writeFileSync(join(root, "project"), "private");
    command("claude", check + claude);
    command("codex", check + codex);
    const service = createModelService();
    const results = await Promise.all([
      infer(service, settings("claude"), "a", "first"),
      infer(service, settings("codex"), "b", "second"),
      infer(service, settings("codex"), "summary"),
    ]);
    assert.deepEqual(
      results.map((x) => x.name === "direct" && x.text),
      ["a", "b", "summary"],
    );
    assert.equal(service.totals.input, 11);
    assert.deepEqual(readdirSync(join(state, "fast")), []);
    for (const client of ["codex", "claude"]) {
      const dir = join(root, "." + client);
      assert.deepEqual(readdirSync(join(dir, "sessions")), ["old"]);
      assert(!existsSync(join(dir, "changes")));
      assert.equal(readFileSync(join(dir, "config.toml"), "utf8"), "private");
    }
  },
);

test("an unpinned inspection uses only the native default confirmed by that client", {skip}, async()=>{
  profiles();
  const service=createInspectionService();
  const input = {kind:"turn" as const,system:"Inspect the job",text:"Check",history:"",tools:[]};
  const claudeDefault=claude.replace('const model=args[args.indexOf("--model")+1];','assert(!args.includes("--model"));const model="claude-example-1";');
  const codexDefault=codex.replace('reply({...p,instructionSources:[]','assert(!("model" in p));reply({...p,model,instructionSources:[]');
  command("claude",check+claudeDefault);
  command("codex",check+codexDefault);
  for(const provider of ["claude","codex"]){
    assert.deepEqual(await service.infer({provider,maxTokens:1024},input),{text:"Check"});
  }
  // An architect with a home of its own answers with that account.
  const home=join(root,"own");
  mkdirSync(home);
  writeFileSync(join(home,"account"),"own");
  command("codex",'const fs=require("node:fs"),assert=require("node:assert/strict"),args=process.argv.slice(2);assert.equal(fs.readFileSync(process.env.CODEX_HOME+"/account","utf8"),"own");'+codexDefault);
  assert.deepEqual(await service.infer({provider:"codex",maxTokens:1024,home},input),{text:"Check"});
  command("claude",check+claudeDefault.replace("claude-example-1","foreign-1"));
  command("codex",check+codexDefault.replace("...p,model,instructionSources:",'...p,model:"unlisted",instructionSources:'));
  await assert.rejects(service.infer({provider:"claude",maxTokens:1024},input),/single turn/);
  await assert.rejects(service.infer({provider:"codex",maxTokens:1024},input),/isolated/);
  await assert.rejects(service.infer({provider:"openai-compatible",maxTokens:1024},input),/Unavailable/);
  assert.deepEqual(readdirSync(join(state,"fast")),[]);
  service.stop();
});

test("invalid native JSON, invented actions and proposals in summaries fail closed", () => {
  const request = {
    kind: "turn" as const,
    id: "request",
    deadline: Date.now() + 1000,
    signal: new AbortController().signal,
    history: "",
    system: "",
    text: "task",
    tools: [{ name: "subject_list", parameters: {}, description: "List" }],
  };
  assert.deepEqual(
    decode(request, JSON.stringify({ name: "subject_list", value: "{}" })),
    { call: { name: "subject_list", arguments: {} } },
  );
  for (const raw of [
    "not JSON",
    "{}",
    '{"name":"direct","value":"  "}',
    '{"name":"subject_list","value":"{"}',
    '{"name":"bash","value":"{}"}',
  ])
    assert.throws(() => decode(request, raw));
  assert.throws(
    () =>
      decode(
        { ...request, kind: "summary", tools: [] },
        '{"name":"subject_list","value":"{}"}',
      ),
    /Unexpected/,
  );
});
// A Codex server that thinks before it answers.
const thinkingCodex = codex.replace(
  ' notify("item/started",{item:{type:"userMessage"}});',
  String.raw`
 assert.equal(p.summary,text==="summary"?undefined:"auto");
 const think=(kind,fields,delta)=>notify("item/reasoning/"+kind,{itemId:"a",...fields,delta});
 notify("item/started",{item:{type:"reasoning"}});
 notify("item/reasoning/summaryPartAdded",{itemId:"a",summaryIndex:0});
 think("summaryTextDelta",{summaryIndex:0},"First ");
 think("textDelta",{contentIndex:0},"the reasoning itself");
 think("summaryTextDelta",{summaryIndex:0,turnId:"other"},"foreign");
 think("summaryTextDelta",{summaryIndex:0,threadId:"other"},"foreign");
 think("summaryTextDelta",{summaryIndex:0},5);
 think("summaryTextDelta",{summaryIndex:0},"part");
 think("summaryTextDelta",{summaryIndex:1},"second part");
 think("summaryTextDelta",{itemId:"b",summaryIndex:1},"another item");
 notify("item/completed",{item:{type:"reasoning"}});
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300);`,
);
test(
  "Codex reports its reasoning summary before the answer and nothing else changes",
  { skip },
  async () => {
    profiles();
    command("codex", check + thinkingCodex);
    const service = createModelService();
    const input = {
      kind: "turn" as const,
      system: "Answer",
      text: "Check",
      history: "",
      tools: [],
    };
    const seen: { text?: string; at: number }[] = [];
    const output = await service.infer(settings("codex"), {
      ...input,
      onThinking: ({ text }) => seen.push({ text, at: performance.now() }),
    });
    assert(performance.now() - seen.at(-1)!.at > 200);
    assert.deepEqual(output, { text: "Check" });
    assert.equal(
      seen.map(({ text }) => text).join(""),
      "First part\n\nsecond part\n\nanother item",
    );
    assert.equal(service.totals.input, 5);
    assert.equal(service.totals.output, 2);
    // Without a reader, as for a summary, the client is not asked for one.
    assert.deepEqual(
      await infer(service, settings("codex"), "summary"),
      { name: "direct", text: "summary" },
    );
    // A failing reader does not fail the request.
    assert.deepEqual(
      await service.infer(settings("codex"), {
        ...input,
        onThinking: () => {
          throw Error("Reader failed");
        },
      }),
      { text: "Check" },
    );
  },
);
// The lines around the result as Claude Code writes them while it thinks.
const thinkingClaude = claude.replace(
  'console.log(JSON.stringify({type:"result"',
  String.raw`
const line=value=>fs.writeSync(1,JSON.stringify(value)+"\n");
const tokens=(estimated_tokens,estimated_tokens_delta)=>line({type:"system",subtype:"thinking_tokens",estimated_tokens,estimated_tokens_delta});
const say=(content,parent_tool_use_id=null)=>line({type:"assistant",parent_tool_use_id,message:{id:"m",content}});
line({type:"system",subtype:"init",tools:[]});
fs.writeSync(1,"\n");
tokens(50,50);tokens(100,50);tokens(100,"x");tokens(100,-5);
say([{type:"thinking",thinking:"",signature:"s"}]);
tokens(25,25);
if(input.currentRequest==="aloud"){
 say([{type:"thinking",thinking:"First note"}]);
 say([{type:"thinking",thinking:"foreign"}],"tool");
 say([{type:"thinking",thinking:"second note"}]);
}
line({type:"later_kind",is_error:false,subtype:"success",num_turns:1,modelUsage:{[model]:{}},result});
say([{type:"text",text:"The answer as it is written"}]);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300);
$&`,
);
test(
  "Claude Code reports its thinking before the answer and only the result counts",
  { skip },
  async () => {
    profiles();
    const service = createModelService();
    let seen: { text?: string; tokens?: number; at: number }[] = [];
    const ask = (text: string) => {
      seen = [];
      return service.infer(settings("claude"), {
        kind: "turn",
        system: "Do not use client tools.",
        text,
        history: "",
        tools: [],
        onThinking: (update) => seen.push({ ...update, at: performance.now() }),
      });
    };
    command("claude", check + thinkingClaude);
    assert.deepEqual(await ask("quiet"), { text: "quiet" });
    assert(performance.now() - seen.at(-1)!.at > 200);
    assert.deepEqual(
      seen.map(({ text, tokens }) => text ?? tokens),
      [50, 100, 125],
    );
    assert.equal(service.totals.input, 1);
    assert.equal(service.totals.output, 2);
    assert.deepEqual(await ask("aloud"), { text: "aloud" });
    assert.equal(
      seen.map(({ text }) => text ?? "").join(""),
      "First note\n\nsecond note",
    );
    // A summary reads the same stream without a reader.
    assert.deepEqual(await infer(service, settings("claude"), "summary"), {
      name: "direct",
      text: "summary",
    });
    // A sign-in report can span several lines.
    command(
      "claude",
      check +
        thinkingClaude.replace(
          'subscriptionType:"pro"})',
          'subscriptionType:"pro"},null,2)',
        ),
    );
    assert.deepEqual(await ask("quiet"), { text: "quiet" });
    for (const [change, pattern] of [
      // A result counts only once the client reports success.
      ["$&;process.exitCode=1", /Native console failed/],
      ['console.log("{}")', /requested model/],
      ["console.log('{\"type\":\"result\"')", /Invalid native console/],
      ["", /requested model/],
    ] as const) {
      command(
        "claude",
        check + thinkingClaude.replace(/console\.log\(.*type:"result".*(?=;)/, change),
      );
      await assert.rejects(ask("quiet"), pattern);
    }
  },
);
test(
  "progress does not use up the limit of a response and has one of its own",
  { skip },
  async () => {
    profiles();
    const service = createModelService();
    const flood = (method: string, megabytes: number) =>
      command(
        "codex",
        check +
          codex.replace(
            ' notify("item/started"',
            ` for(let i=0;i<${megabytes}*16;i++)notify("${method}",{itemId:"a",summaryIndex:0,delta:"x".repeat(65536)});$&`,
          ),
      );
    const ask = (client: keyof typeof ids = "codex") =>
      infer(service, settings(client), "test", "turn");
    flood("item/reasoning/summaryTextDelta", 6);
    assert.deepEqual(await ask(), { name: "direct", text: "test" });
    flood("item/other", 6);
    await assert.rejects(ask(), /too large/);
    flood("item/reasoning/summaryTextDelta", 33);
    await assert.rejects(ask(), /too large/);
    for (const [subtype, pattern] of [
      ["thinking_tokens", undefined],
      ["other", /too large/],
    ] as const) {
      const line = `{type:"system",subtype:"${subtype}",x:"x".repeat(65536)}`;
      command(
        "claude",
        check +
          claude.replace(
            'console.log(JSON.stringify({type:"result"',
            `for(let i=0;i<96;i++)console.log(JSON.stringify(${line}));$&`,
          ),
      );
      const answer = ask("claude");
      if (pattern) await assert.rejects(answer, pattern);
      else assert.deepEqual(await answer, { name: "direct", text: "test" });
    }
  },
);
test(
  "native adapters reject login, model, isolation and tool failures without fallback",
  { skip },
  async () => {
    profiles();
    const service = createModelService();
    for (const [original, change, pattern] of [
      ['type:"chatgpt"', 'type:"apiKey"', /ChatGPT/],
      ["data:[{model}]", "data:[]", /model list/],
      ['type:"readOnly"', 'type:"workspaceWrite"', /isolated/],
      ['turn:{id:"r"}', "turn:{}", /Invalid Codex/],
      ['type:"userMessage"', 'type:"commandExecution"', /unexpected action/],
      ['status:"completed"', 'status:"failed"', /Invalid Codex/],
      ["outputTokens:2", "outputTokens:9999", /output exceeds/],
      [
        'notify("item/started"',
        'send({id:6,result:{}});notify("item/started"',
        /Invalid Codex/,
      ],
      [
        'notify("item/started"',
        'send({id:9,result:{}});notify("item/started"',
        /Invalid Codex/,
      ],
      [
        'notify("item/started"',
        'send({method:"model/rerouted"});notify("item/started"',
        /Invalid Codex/,
      ],
      [
        'type:"agentMessage",text:JSON.stringify({name:"direct",value:text})',
        'type:"agentMessage",text:5',
        /Invalid Codex/,
      ],
    ] as const) {
      command("codex", check + codex.replace(original, change));
      await assert.rejects(
        infer(service, settings("codex"), "test", "turn"),
        pattern,
      );
    }
    for (const [original, change, pattern] of [
      ["loggedIn:true", "loggedIn:false", /Sign in/],
      [
        "modelUsage:{[model]:{}}",
        "modelUsage:{different:{}}",
        /requested model/,
      ],
      ["modelUsage:{[model]:{}}", "other:{}", /requested model/],
      ["output_tokens:2", "output_tokens:9999", /output exceeds/],
    ] as const) {
      command("claude", check + claude.replace(original, change));
      await assert.rejects(
        infer(service, settings("claude"), "test", "turn"),
        pattern,
      );
    }
  },
);
test(
  "oversized responses, early exit and cancellation cannot hang a native client",
  { skip },
  async () => {
    profiles();
    const controller = new AbortController();
    const launch = () =>
      run("codex", [], controller.signal, {
        start: "",
        receive() {
          return undefined;
        },
      });
    command("codex", "process.exit(1)");
    await assert.rejects(launch(), /Native console failed/);
    command("codex", "process.stdout.write('a'.repeat(4194305))");
    await assert.rejects(launch(), /large/);
    command("codex", "setInterval(()=>{},1000)");
    const active = launch();
    controller.abort();
    await assert.rejects(active);
  },
);
test(
  "a lost process group still closes the client during cancellation",
  { skip },
  async (t) => {
    profiles();
    const kill = process.kill;
    t.mock.method(
      process,
      "kill",
      function (pid: number, signal: NodeJS.Signals) {
        kill(pid, signal);
        throw Error("Process group exited");
      },
    );
    const controller = new AbortController();
    command("codex", "setInterval(()=>{},1000)");
    const task = run("codex", [], controller.signal, {
      start: "",
      receive() {
        return undefined;
      },
    });
    controller.abort();
    await assert.rejects(task);
  },
);

test("native fixture requires private device, proc and overlay mounts", () => {
  const reason = nativeSandboxSkip((args) => {
    for (const option of ["--dev", "--proc", "--tmp-overlay"])
      assert(args.includes(option));
    return {pid:1,output:[],stdout:"",status:1,signal:null,stderr:"bwrap: Can't mount devpts: Permission denied"};
  }, () => true);
  assert.match(String(reason), /devpts/);
  assert.throws(() => nativeSandboxSkip(() => {
    throw Error("unexpected client error");
  }, () => true), /unexpected client error/);
});
