import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { key } from "./config.ts";

const maxBytes = 16 * 1024;

function file(dir: string, name: string) {
  const root = join(dir, "credentials");
  const folder = lstatSync(root);
  if (
    !folder.isDirectory() ||
    folder.uid !== process.getuid!() ||
    folder.mode & 0o077
  )
    throw Error("Expected a private credentials directory");
  return join(root, key.parse(name) + ".token");
}

// A replaced credential must not inherit another account's cached balance.
// Never include the token or a hash of it in the cache or routing policy.
export function revision(dir: string, name: string) {
  try {
    const path = file(dir, name);
    const stat = lstatSync(path, { bigint: true });
    return [path, String(stat.dev), String(stat.ino), String(stat.ctimeNs)];
  } catch {
    return null;
  }
}

export function credential(dir: string, name: string) {
  const fd = openSync(
    file(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid!() ||
      stat.mode & 0o177 ||
      !(stat.mode & 0o400) ||
      !stat.size ||
      stat.size > maxBytes
    )
      throw Error("Expected a private token file");
    const data = Buffer.alloc(stat.size + 1);
    const size = readSync(fd, data, 0, data.length, 0);
    const token = data.toString("utf8", 0, size).replace(/\r?\n$/, "");
    if (size !== stat.size || !/^[!-~]+$/.test(token))
      throw Error("Expected one token");
    return token;
  } finally {
    closeSync(fd);
  }
}
