import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "@earendil-works/pi-agent-core";
import {
  createModels,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";

test("Pi: isolated contexts and no second inference after dispatch", async () => {
  const f = fauxProvider();
  const models = createModels();
  models.setProvider(f.provider);
  f.setResponses([
    fauxAssistantMessage([fauxToolCall("dispatch", {})], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("hello"),
  ]);
  let calls = 0;
  const make = () =>
    new Agent({
      streamFn: models.streamSimple.bind(models),
      initialState: {
        model: f.getModel(),
        tools: [
          {
            name: "dispatch",
            label: "dispatch",
            description: "dispatch",
            parameters: { type: "object", properties: {} },
            execute: async () => {
              calls++;
              return {
                content: [{ type: "text", text: "queued" }],
                details: {},
              };
            },
          },
        ],
      },
      finishTurn: () => ({ action: "end" }),
    });
  const a = make(),
    b = make();
  await a.prompt("private task");
  assert.equal(calls, 1);
  assert.equal(f.state.callCount, 1);
  await b.prompt("hi");
  assert(!JSON.stringify(b.state.messages).includes("private task"));
  assert.match(JSON.stringify(b.state.messages), /hello/);
});
test("detached worker outlives launcher, receives stdin and acknowledges stop", async () => {
  const dir = mkdtempSync(tmpdir() + "/aeolus-");
  const worker = `const fs=require('node:fs');process.on('SIGTERM',()=>{fs.writeFileSync('stopped','yes');process.exit()});process.stdin.on('data',s=>fs.writeFileSync('ready',s));setInterval(()=>{},500)`;
  const r = spawnSync(
    process.execPath,
    [
      "-e",
      `const p=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(worker)}],{stdio:['pipe','ignore','ignore'],detached:true});p.stdin.end('task');p.unref();console.log(p.pid)`,
    ],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(r.status, 0);
  const pid = Number(r.stdout);
  assert(pid > 1);
  const until = async (name: string) => {
    for (let i = 0; i < 1000 && !existsSync(dir + "/" + name); i++)
      await wait(20);
    return readFileSync(dir + "/" + name, "utf8");
  };
  try {
    assert.equal(await until("ready"), "task");
    process.kill(-pid, "SIGTERM");
    assert.equal(await until("stopped"), "yes");
  } finally {
    if (!existsSync(dir + "/stopped"))
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});
