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
  const value = readWebFile(path, "web.token", 128)?.trim();
  if (value !== undefined && !/^[a-f0-9]{64}$/.test(value))
    throw Error("Invalid web.token");
  return value;
}

export function readWebFile(path: string, name: string, limit: number) {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw Error(`Protect ${name} with mode 0600`);
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077
    )
      throw Error(`Protect ${name} with mode 0600`);
    if (stat.size > limit) throw Error(`Invalid ${name}`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
