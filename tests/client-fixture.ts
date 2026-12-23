import { once } from "node:events";
import { createServer } from "node:net";

export async function freeAddress() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const listen = "127.0.0.1:" + (probe.address() as { port: number }).port;
  probe.close();
  await once(probe, "close");
  return listen;
}
