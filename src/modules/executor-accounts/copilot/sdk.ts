// This file only runs in a disposable helper process. The optional native
// runtime must not be loaded by the daemon or inherit a CLI account.
import { readFileSync } from "node:fs";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";

process.umask(0o077);
const client = new CopilotClient({
  mode: "empty",
  runtime: RuntimeConnection.forInProcess({ baseDirectory: process.cwd() }),
  github: { useLoggedInUser: false },
  observability: { logLevel: "none" },
});
try {
  const gitHubToken = readFileSync(0, "utf8");
  if (!gitHubToken) throw Error("Missing Copilot credential");
  await client.start();
  const { quotaSnapshots } = await client.rpc.account.getQuota({ gitHubToken });
  process.stdout.write(JSON.stringify(quotaSnapshots));
} catch {
  process.exitCode = 1;
} finally {
  await client.stop();
}
