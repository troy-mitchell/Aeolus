import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function submit(
  server: { command: string; args: string[] },
  input: Record<string, unknown>,
) {
  const client = new Client({ name: "fixture", version: "1" });
  try {
    await client.connect(new StdioClientTransport(server));
    const options = JSON.parse(server.args.at(-1)!);
    if (input.repository && options.planning?.enclosing) {
      const view = await client.callTool({
        name: "inspect_workspace",
        arguments: {},
      });
      if (
        view.isError ||
        !Array.isArray(view.content) ||
        !JSON.parse(view.content[0].text).nested?.some(
          (item: { repository: string; state: string }) =>
            item.repository === input.repository && item.state === "ready",
        )
      )
        throw Error("Missing development checkout");
    }
    if (options.planning && !input.jobs && !input.resume)
      input = { serialReason: "single_outcome", ...input };
    return await client.callTool({
      name: Array.isArray(input.jobs) ? "delegate_batch" : "delegate",
      arguments: input,
    });
  } finally {
    await client.close();
  }
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      await submit(JSON.parse(process.argv[2]), JSON.parse(process.argv[3])),
    ),
  );
