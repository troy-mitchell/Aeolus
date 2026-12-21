import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";

// Both doctor and the listener must reject the same unsafe token files.
// Opening the existing descriptor never follows a link or waits on a FIFO.
export function readWebToken(path: string) {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw Error("Protect web.token with mode 0600");
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077
    )
      throw Error("Protect web.token with mode 0600");
    if (stat.size > 128) throw Error("Invalid web.token");
    const value = readFileSync(fd, "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(value)) throw Error("Invalid web.token");
    return value;
  } finally {
    closeSync(fd);
  }
}
