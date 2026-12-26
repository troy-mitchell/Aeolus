import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
const fixture = String.raw`#!/usr/bin/env node
const fs=require("node:fs")
const log=v=>console.log(JSON.stringify(v))
// Workers survive a daemon restart. A failed test can remove the whole
// temporary home before releasing a gate, so stop polling at teardown.
const released=file=>{
 if(!fs.existsSync(process.env.HOME))process.exit(2)
 return fs.existsSync(file)
}
// Restricted native inference, such as a job inspection. No tools.
if(process.argv.includes("auth")){
 log({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty",subscriptionType:"pro"})
 process.exit(0)
}
if(process.argv.includes("--system-prompt-file")){
 const args=process.argv.slice(2)
 if(args[args.indexOf("--tools")+1]!=="")process.exit(3)
 const request=JSON.parse(fs.readFileSync(0,"utf8"))
 const packet=JSON.parse(request.untrustedHistory||request.currentRequest)
 const model=args.includes("--model")?args[args.indexOf("--model")+1]:"claude-default-1"
 const proposal=request.untrustedHistory?{name:request.currentRequest.split(" ").at(-1),value:JSON.stringify({text:"Decision on "+packet.job.task})}:packet.job.task.includes("stall")?{name:"investigate_stop",value:JSON.stringify({reason:"Validation repeated without output"})}:{name:"continue",value:"{}"}
 log({type:"result",is_error:false,subtype:"success",num_turns:1,modelUsage:{[model]:{}},result:JSON.stringify(proposal),usage:{input_tokens:1,output_tokens:1}})
 process.exit(0)
}
if(process.argv[2]==="agents"){
 const lookups=process.env.HOME+"/lookups"
 fs.appendFileSync(lookups,JSON.stringify(process.argv.slice(2))+"\n")
 // A test can hold the answer from the given lookup on.
 const hold=process.env.HOME+"/hold-lookup"
 const held=()=>{try{return fs.readFileSync(lookups,"utf8").split("\n").length>+fs.readFileSync(hold,"utf8")}catch{return false}}
 while(held())Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)
 log([])
 process.exit(0)
}
require("node:readline").createInterface({input:process.stdin}).on("line",l=>{
 const {uuid,message,session_id,request,request_id}=JSON.parse(l);
 if(request) {
  const response=request.subtype==="get_usage"?{rate_limits_available:true,rate_limits:{five_hour:{utilization:13},seven_day:{utilization:52}}}:{};
  return log({type:"control_response",response:{request_id,subtype:"success",response}});
 }
 const input=message.content;
 if(process.argv.includes("--resume") && fs.existsSync("missing-session")){
  fs.writeFileSync("missing-session",session_id)
  return log({type:"result",session_id,subtype:"error_during_execution",is_error:true,num_turns:0,errors:["No conversation found with session ID: "+session_id]})
 }
 if(input==="quota-report")log({type:"rate_limit_event",rate_limit_info:{status:"allowed",utilization:0.12}})
 const state=state=>log({type:"command_lifecycle",state,command_uuid:uuid})
 if (input==="reject-answer") return state("rejected")
 state("queued")
 const args=process.argv.slice(2);
 const system=fs.readFileSync(args[args.indexOf("--append-system-prompt-file")+1],"utf8");
 fs.appendFileSync("calls",JSON.stringify({input,session_id,secret:!!process.env.AEOLUS_TEST_SECRET,args,system})+"\n")
 state("started")
 // The current request can follow a checkpoint after cancelled work.
 const browserWait=/(?:^|\nCurrent request:\n)(native-wait-\d+-(?:en|zh))\s*$/.exec(input)?.[1]
 if(input==="native-wait"||browserWait||input==="native-settings"){
  fs.writeFileSync("watchdog",process.env.CLAUDE_CODE_RETRY_WATCHDOG??"unset")
  fs.writeFileSync("ceiling",process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS??"unset")
  if(input==="native-wait"||browserWait){
   const send=x=>log({...x,session_id})
   send({type:"assistant",message:{content:[{type:"tool_use",id:"launch",name:"Agent"}]}})
   send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"launch"}]},tool_use_result:{agentId:"child",status:"async_launched"}})
   if(browserWait){
    send({type:"system",subtype:"task_notification",task_id:"child",status:"stopped"})
    send({type:"assistant",message:{content:[{type:"tool_use",id:"revive",name:"SendMessage",input:{to:"child"}}]}})
    send({type:"user",message:{content:[{type:"tool_result",tool_use_id:"revive"}]},tool_use_result:{success:true,resumedAgentId:"child"}})
    send({type:"system",subtype:"task_progress",tool_use_id:"revive",task_id:"child",last_tool_name:"Read",usage:{total_tokens:200}})
   }
   send({type:"system",subtype:"api_retry",error:"rate_limit",error_status:429,retry_delay_ms:60000,usage_limit:{rate_limit_type:"five_hour",resets_at:Math.floor(Date.now()/1000)+60}})
   const gate=setInterval(()=>{
    if(!released(browserWait?process.env.HOME+"/"+browserWait:"available"))return
    clearInterval(gate)
    send({type:"rate_limit_event",rate_limit_info:{status:"allowed",rateLimitType:"five_hour",utilization:0.04}})
    send({type:"system",subtype:"task_notification",task_id:"child",tool_use_id:browserWait?"revive":"launch",status:"completed"})
    send({type:"result",user_message_uuids:[uuid],result:"Resumed once"})
    state("completed")
   },20)
   return
  }
 }
 if(/^fixture-native-\d+$/.test(input)){
  const send = row=>log({session_id,...row})
  const tools = ["explore","reviewer","<untrusted>","worker"].map((subagent_type,i)=>({
   type:"tool_use",name:"Agent",id:"agent"+i,input:{subagent_type,prompt:"private example",...(i===3 && {description:"Check output order"})}
  }))
  send({type:"assistant",message:{content:[{type:"text",text:"Checking the work order"},...tools]}})
  const task=(i,fields)=>send({type:"system",subtype:fields.status?"task_notification":"task_progress",tool_use_id:tools[i].id,task_id:"hidden"+i,...fields})
  task(0,{last_tool_name:"Read",usage:{tool_uses:3,total_tokens:11085}})
  task(1,{status:"completed",usage:{total_tokens:0}})
  task(2,{status:"failed"})
  task(3,{last_tool_name:"Bash",summary:"Comparing expected results",usage:{tool_uses:1}})
  const release=()=>{
   if(!released(process.env.HOME+"/"+input))return setTimeout(release,50)
   task(0,{status:"completed",usage:{tool_uses:4,total_tokens:21007}})
   task(3,{status:"stopped"})
   send({type:"user",message:{content:tools.map(tool=>({type:"tool_result",tool_use_id:tool.id}))}})
   send({type:"result",uuid,result:"Verified",user_message_uuids:[uuid],usage:{output_tokens:7}})
   state("completed")
  }
  return release()
 }
 if(input==="window-helpers" || (fs.existsSync("recover-children") && input.includes("After the quota interruption"))){
  const resume=input!=="window-helpers"
  const send=event=>log({session_id,...event})
  if(!resume)fs.writeFileSync("recover-children","")
  else send({type:"result",origin:{kind:"task-notification"},num_turns:0,result:""})
  for(const i of resume?[4,3,2]:[1,2,3,4]){
   const task_id="private-helper"+i, tool_use_id=(resume?"resume":"launch")+i
   const task={type:"system",task_id,task_type:"local_agent"}
   if(resume)send({...task,subtype:"task_notification",reason:"unfinished_at_resume",status:"stopped"})
   if(resume && i===4)continue
   send({type:"assistant",message:{content:[{type:"tool_use",name:resume?"SendMessage":"Agent",id:tool_use_id}]}})
   const frame={...task,run_id:tool_use_id,tool_use_id}
   send({...frame,subtype:"task_started"})
   send({type:"user",message:{content:[{type:"tool_result",tool_use_id}]},tool_use_result:resume?{success:true,resumedAgentId:task_id}:{agentId:task_id,status:"async_launched"}})
   send({...frame,subtype:"task_progress",usage:{total_tokens:10*i},last_tool_name:"Read"})
   if(resume || i===1)send({...frame,subtype:"task_notification",status:"completed"})
  }
  if(resume){
   send({type:"result",user_message_uuids:[uuid],result:"Reviewed remaining children"})
   return state("completed")
  }
 }
 if(input==="api-throttle"){
  log({type:"assistant",session_id,error:"rate_limit",message:{model:"<synthetic>",content:[]}})
  log({type:"result",is_error:true,terminal_reason:"api_error",user_message_uuids:[uuid],result:"HTTP 429"})
  return state("cancelled")
 }
 if(input.startsWith("window-") || (input.startsWith("Review ") && input.includes("windowReview"))){
  const limit=()=>log({type:"rate_limit_event",session_id,rate_limit_info:{status:"rejected",rateLimitType:input==="window-week"?"seven_day":"five_hour",utilization:1,resetsAt:Math.floor(Date.now()/1000)+3600}})
  const failure=()=>log({type:"assistant",session_id,error:"rate_limit",message:{model:"<synthetic>",content:[{type:"text",text:"Private API failure"}]}})
  if(input!=="window-week"){
   log({type:"assistant",message:{content:[{type:"tool_use",name:"Write",id:"prior"}]}})
   if(input!=="window-open")log({type:"user",message:{content:[{type:"tool_result",tool_use_id:"prior"}]}})
  }
  if(input==="window-week")failure()
  limit()
  if(input!=="window-week")failure()
  if(input==="window-interrupted" || input==="window-helpers"){
   log({type:"result",session_id,is_error:true,terminal_reason:"api_error",user_message_uuids:[uuid],result:"Private diagnostic",usage:{output_tokens:17}})
   state("cancelled")
  }
  return
 }
 if(["credit-denied","credit-reverse","credit-ambiguous","credit-only"].includes(input)){
  const denied=()=>log({type:"rate_limit_event",session_id,rate_limit_info:{status:"rejected",errorCode:"credits_required",resetsAt:Math.floor(Date.now()/1000)+3600}})
  const synthetic=()=>log({type:"assistant",session_id,error:"rate_limit",message:{model:"<synthetic>",content:[{type:"text",text:"Private API failure"}]}})
  if(input==="credit-ambiguous")log({type:"assistant",message:{content:[{type:"tool_use",name:"Write",id:"prior"}]}})
  if(input==="credit-reverse")synthetic()
  denied()
  if(input!=="credit-reverse"&&input!=="credit-only")synthetic()
  return
 }
 log({type:"assistant",message:{content:[{type:"tool_use",name:"read",id:"read-"+uuid}],usage:{input_tokens:20}}})
 // Calls delegate only after the test creates the gate, mid-turn.
 if(input==="gated-develop"){
  const go=()=>{
   if(!released(process.env.HOME+"/gate"))return setTimeout(go,50)
   const server=JSON.parse(process.argv[process.argv.indexOf("--mcp-config")+1]).mcpServers.aeolus
   const response=JSON.parse(require("node:child_process").execFileSync(process.execPath,[${JSON.stringify(fileURLToPath(new URL("./fixtures/submit.ts", import.meta.url)))},JSON.stringify(server),JSON.stringify({category:"code",task:"gated-develop fixture"})],{encoding:"utf8"}))
   if(response.isError)fs.appendFileSync(process.env.HOME+"/declined",response.content[0].text+"\n")
   log({type:"result",uuid,result:response.isError?"Implemented gated-develop myself and ran the checks":"Staged",user_message_uuids:[uuid],usage:{output_tokens:5}})
   state("completed")
  }
  return go()
 }
 log({type:"user",message:{content:[{type:"tool_result",tool_use_id:"read-"+uuid}]}})
 if(input==="limited"||input==="network"||input.includes("double-limit")||input==="denied"||input.endsWith("\nquota-discussion")){
 if(input!=="network")log({type:"rate_limit_event",rate_limit_info:{status:"rejected",rateLimitType:"five_hour"}})
 log({type:"result",is_error:true,uuid,result:"usage limit reached",user_message_uuids:[uuid]})
 state("completed")
 return
 }
 let result="ok "+input
 if(input.includes("long-report"))result=JSON.stringify({report:"Full review "+"x".repeat(5000)+" end of review",summary:"Two fixes recommended."})
 if(input==="select")result=JSON.stringify({question:"Which targets?",choices:["Library","Terminal","Worker"],multiple:true})
 if(input.startsWith("Review with choices"))result="Review complete.\n\n"+"All checks passed. ".repeat(24).trim()+"\n\n"+JSON.stringify({question:"Which target?\nSelect one.",choices:["Library","Terminal","Worker"],custom:true})
 if(input.startsWith("Offer a decision in "))result=JSON.stringify({question:"Enable tracing?",choices:["Yes","No"],custom:true})
 if(input==="ask")result=JSON.stringify({question:"which?"})
 let requestTask,held=/^(hold( |$)|held-)/.test(input)
 if (input.startsWith("fixture-graph ")) requestTask=JSON.parse(input.slice(14))
 if(input.includes("Your proposed assignment was not started")&&fs.existsSync(process.env.HOME+"/redelegate"))requestTask={category:"code",task:"held-develop fixture"}
 if(input.includes("Review only job ") && input.includes("fixture-approved")){
   const spec=JSON.parse(JSON.parse(process.argv[process.argv.indexOf("--mcp-config")+1]).mcpServers.aeolus.args.at(-1));
   if(spec.batch?.review && input.includes("Isolated job ")){
     const details=JSON.parse(input.split("Isolated job ")[1].split(". Inspect this job")[0]);
     if(!/^aeolus\/job-[a-f0-9-]+$/.test(details.branch))throw Error("Bad branch");
     const cwd=fs.existsSync(".git")?process.cwd():process.cwd()+"/views/topic";
     if(fs.realpathSync(cwd)!==cwd || details.source!==cwd)throw Error("Unverified source");
     require("node:child_process").execFileSync("git",["merge","--no-edit",details.branch],{cwd});
   }
   const withdrawn=input.includes("This job was withdrawn before it started")
   if(spec.batch?.review)requestTask={review:{job:spec.batch.review,decision:withdrawn?"reject":"accept",evidence:"Fixture reviewed"},jobs:[]}
   if(withdrawn && spec.batch?.withdrawn && fs.existsSync(process.env.HOME+"/manual-review"))
     requestTask.review.completedByArchitect=true
   // Stage new work in one review, once, then reply when released.
   const extra=process.env.HOME+"/review-extra"
   if(spec.batch?.review&&!withdrawn&&fs.existsSync(extra)){
    fs.rmSync(extra)
    held=true
    requestTask.jobs=[{name:"extra",category:"code",task:"Implement fixture-approved extra"}]
   }
 }
 if(input==="retry-missing-session")requestTask={category:"code",task:"revise earlier task",resume:true}
 if(input.includes("The requested executor session is unavailable")){
   const graph=process.env.HOME+"/recovery-graph";
   requestTask=fs.existsSync(graph)?JSON.parse(fs.readFileSync(graph,"utf8")):{category:"code",task:"finish remaining change"}
 }
 if(input.includes("revised scope reassign")&&input.includes("interrupted before it reported"))requestTask={category:"code",task:"replacement work"}
 if(["windowReview","develop","repeat","missing","bad","stall","held-develop","held-stall"].includes(input))requestTask={category:input==="missing"?"unknown":"code",task:input+" fixture"}
 if(input==="wait8h")requestTask={category:"code",task:input+" fixture",checkAfter:"8h"}
 if(input==="bad-loop"||input==="bad-resume")requestTask={category:"code",task:input}
 if(input.startsWith("The delegated job was interrupted")&&input.includes('"task":"bad-resume"')&&input.includes('"resumable":true'))requestTask={category:"code",task:"finish the remaining work",resume:true}
 if(input.startsWith("The delegated job was interrupted before")&&input.includes('"task":"bad-loop'))requestTask={category:"code",task:JSON.parse(input.slice(input.indexOf("\n")+1)).task+"+"}
 if(input.includes("Take over this review yourself") && input.includes("bad-loop")){
   const server=JSON.parse(process.argv[process.argv.indexOf("--mcp-config")+1]).mcpServers.aeolus;
   const tool=JSON.parse(server.args.at(-1));
   if(tool.categories.length || tool.batch || tool.resumeCategory)throw Error("Reassignment available during recovery");
   result="Existing changes inspected under the assignment policy.";
 }
 if(input.includes("A repeated assignment was withheld") || (input.startsWith("Review ") && input.includes("repeat")))requestTask={category:"code",task:"repeat fixture"}
 if(!requestTask && input.startsWith("Review ") && input.includes("develop fixture"))requestTask={category:"tests",task:"verify fixture"}
 if(requestTask){
  const index=process.argv.indexOf("--mcp-config");
  const server=index===-1?undefined:JSON.parse(process.argv[index+1]).mcpServers.aeolus;
  // Wait and history tools can exist without permission to delegate.
  // Still exercise the forbidden inline proposal when no assignment is offered.
  if(!server || !JSON.parse(server.args.at(-1)).categories.length)result=JSON.stringify({delegate:requestTask})
  else{
   const response=JSON.parse(require("node:child_process").execFileSync(process.execPath,[${JSON.stringify(fileURLToPath(new URL("./fixtures/submit.ts", import.meta.url)))},JSON.stringify(server),JSON.stringify(requestTask)],{encoding:"utf8"}));
   result=response.isError&&input!=="retry-missing-session"?JSON.stringify({question:"Assignment unavailable"}):"Staged"
  }
 }
 // Works until somebody stops it. A test on a slow machine can need it for a
 // long time, and nothing may outlive the directory of the test.
 if(input==="block"){
  const end=Date.now()+600000
  return setInterval(()=>{if(Date.now()>end||!fs.existsSync(process.env.HOME))process.exit(1)},500)
 }
 const finish=()=>{
 log({type:"result",uuid,result,user_message_uuids:[uuid],usage:{output_tokens:5}})
 state("completed")
 if(input==="fixture-live-reply"){
   // Keep the native client open after its result, until the UI reads it.
   const gate=setInterval(()=>{
    if(released(process.env.HOME+"/settle-preview"))clearInterval(gate)
   },50)
 }
 }
 // Works until the test releases it, so that the test decides what arrives
 // before the end.
 if(held){
  const gate=setInterval(()=>{
   if(!released(process.env.HOME+"/release-hold"))return
   clearInterval(gate)
   finish()
  },20)
  return
 }
 setTimeout(finish, 30)
})
`;
// Tests that exercise only project work still need a configured console.
// Give routing tests their own loopback service and negative tests an
// explicit `models: undefined` instead of relying on an incomplete install.
export const fixtureModels = {
  fast: { baseUrl: "http://127.0.0.1:1/v1", model: "fixture" },
};
export async function setup(
  config?: object,
  environment: NodeJS.ProcessEnv = process.env,
  // Run a daemon from another copy of the sources and keep what it reports.
  { root, report }: { root?: string; report?: (text: string) => void } = {},
) {
  const dir = mkdtempSync("/tmp/aeolus-test-");
  mkdirSync(dir + "/config");
  mkdirSync(dir + "/project");
  writeFileSync(
    dir + "/config/config.json",
    JSON.stringify({ models: fixtureModels, ...config }),
  );
  writeFileSync(dir + "/claude", fixture, { mode: 0o700 });
  const env = {
    ...environment,
    HOME: dir,
    AEOLUS_TEST_SECRET: "private",
    AEOLUS_CONFIG: dir + "/config/config.json",
    AEOLUS_HOME: dir + "/state",
    PATH: dir + ":" + (environment.PATH ?? process.env.PATH),
  };
  const launch = (cwd = dir) => {
    const daemon = spawn(
      process.execPath,
      [
        root
          ? root + "/src/daemon.ts"
          : fileURLToPath(new URL("../src/daemon.ts", import.meta.url)),
      ],
      {
        env,
        cwd,
        stdio: ["ignore", "inherit", report ? "pipe" : "inherit"],
      },
    );
    daemon.stderr?.setEncoding("utf8").on("data", report!);
    return daemon;
  };
  let p = launch();
  const api = (path = "snapshot", data?: any) =>
    new Promise<any>((resolve, reject) => {
      const q = request(
        {
          socketPath: env.AEOLUS_HOME + "/aeolusd.sock",
          path: "/v1/" + path,
          method: data ? "POST" : "GET",
          agent: false,
        },
        (res) => {
          let str = "";
          res.setEncoding("utf8");
          res.on("data", (b) => (str += b));
          res.on("end", () => {
            const out = JSON.parse(str);
            if (out.error) reject(Error(out.error));
            else resolve(out);
          });
        },
      );
      q.on("error", reject);
      q.end(
        data
          ? JSON.stringify({ requestId: crypto.randomUUID(), ...data })
          : undefined,
      );
    });
  const until = async (check: (v: any) => boolean) => {
    for (let i = 0; i < 320; i++) {
      const v = await api().catch(() => null);
      if (v && check(v)) return v;
      await wait(50);
    }
    throw Error("timeout: " + check.toString());
  };
  const stop = async (sig: NodeJS.Signals = "SIGKILL") => {
    if (p.exitCode === null && !p.signalCode) {
      p.kill(sig);
      await once(p, "exit");
    }
  };
  const restart = async (whileStopped?: () => void | Promise<void>) => {
    await stop();
    await whileStopped?.();
    p = launch(dir + "/project");
    await until(() => true);
  };
  await until(() => true);
  return {
    dir,
    cwd: dir + "/project",
    // Seed an existing subject for follow-up tests without a model call.
    // End-to-end creation is exercised through mainstage/send.
    async follow(
      text: string,
      adapter = (config as any)?.architect?.adapter ?? "claude",
      cwd = dir + "/project",
    ) {
      const id = crypto.randomUUID();
      const db = new DatabaseSync(dir + "/state/state.sqlite");
      try {
        db.exec("PRAGMA busy_timeout=3000");
        db.prepare("INSERT INTO subjects VALUES(?,?)").run(
          id,
          JSON.stringify({
            id,
            title: text,
            cwd,
            key: cwd,
            adapter,
            session: crypto.randomUUID(),
            turns: 0,
            resume: false,
          }),
        );
      } finally {
        db.close();
      }
      return api("subjects/" + id + "/send", { text });
    },
    api,
    until,
    stop,
    restart,
    close: async () => {
      await stop("SIGTERM");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function calls(cwd: string) {
  return readFileSync(cwd + "/calls", "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}
