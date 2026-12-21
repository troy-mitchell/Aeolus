// Isolated read-only fallback for a quota wait. No database or clients.
import { parentPort, workerData } from "node:worker_threads";
import { fingerprint } from "./workspace.ts";

parentPort?.postMessage(fingerprint(workerData, "extended"));
