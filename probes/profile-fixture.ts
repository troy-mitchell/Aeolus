import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function profileFixture(dir: string) {
  function put(path: string, text: string) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  function skill(path: string, name: string) {
    put(
      path + "/skills/" + name + "/SKILL.md",
      "---\nname: " +
        name +
        "\ndescription: Example " +
        name +
        " routine\n---\nPrivate skill body.",
    );
  }
  put("config/work/AGENTS.md", "Work preference one.");
  put("config/console/AGENTS.md", "Console preference.");
  skill("config/work", "shared-example");
  skill("config/console", "console-example");
  put("AGENTS.md", "Ancestor preference.");
  put("project/AGENTS.md", "Root project preference.");
  put("project/.git/HEAD", "ref: refs/heads/main\n");
  put(
    "config/work/mcp.json",
    JSON.stringify({
      mcpServers: {
        manuals: {
          command: process.execPath,
          args: [join(dir, "service.mjs")],
          env: { SERVICE_FILE: join(dir, "manuals-started") },
        },
      },
    }),
  );
  put(
    "service.mjs",
    `import {writeFileSync} from "node:fs";import {createInterface} from "node:readline";
    createInterface({input:process.stdin}).on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      if(method==="tools/list")writeFileSync(process.env.SERVICE_FILE,"ready");
      const result=method==="initialize"?{protocolVersion:params.protocolVersion,serverInfo:{name:"manuals",version:"1"},capabilities:{tools:{}}}:method==="tools/list"?{tools:[{name:"lookup",description:"Read the manual",inputSchema:{type:"object",properties:{}}}]}:{};
      console.log(JSON.stringify({id,jsonrpc:"2.0",result}));
    });`,
  );
  return { put, skill };
}
