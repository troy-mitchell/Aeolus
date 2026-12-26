import { randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";

/**
 * An address for a daemon that has yet to start. The system gives a port of
 * its own choice, above 32767 at least, to any test that runs beside this one,
 * also between the probe and the start. It gives a lower one only on request.
 */
export async function freeAddress() {
  for (;;) {
    const port = randomInt(20000, 32000);
    const probe = createServer().listen(port, "127.0.0.1");
    try {
      await once(probe, "listening");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
      throw e;
    }
    probe.close();
    await once(probe, "close");
    return "127.0.0.1:" + port;
  }
}
