import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function submit(
  server: { command: string; args: string[] },
  input: Record<string, unknown>,
) {
  const client = new Client({ name: "fixture", version: "1" });
  try {
    await client.connect(new StdioClientTransport(server));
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
