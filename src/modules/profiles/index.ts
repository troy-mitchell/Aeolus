import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { WorkProfile } from "../../contracts/profile.ts";
import { z } from "zod";

function directory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isDirectory())
    throw Error("Expected a profile directory: " + path);
  return path;
}

// A model can select only a previously discovered name, never a file path.
// Check again at selection time. A profile can change during inference.
function read(path: string, headerOnly = false) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isFile()) throw Error("Expected a profile file: " + path);
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || (!headerOnly && stat.size > 1024n * 1024n))
      throw Error("Invalid or oversized profile file: " + path);
    const data = Buffer.alloc(
      headerOnly ? Math.min(Number(stat.size), 16384) : Number(stat.size),
    );
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset);
      if (!n) throw Error("Profile changed while reading: " + path);
      offset += n;
    }
    const text = data.toString("utf8");
    if (text.includes("\0")) throw Error("Invalid profile text: " + path);
    if (fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs)
      throw Error("Profile changed while reading: " + path);
    return { text, version: [stat.dev, stat.ino, stat.ctimeNs].join("/") };
  } finally {
    closeSync(fd);
  }
}

function profile(base: string, role: "console" | "work") {
  const dir = directory(join(base, role));
  return {
    instructions: dir && read(join(dir, "AGENTS.md"))?.text.trim(),
    skills: dir && directory(join(dir, "skills")),
  };
}

const metadata = z.object({
  name: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
  "disable-model-invocation": z.boolean().optional(),
});
function skill(dir: string, name: string, headerOnly: boolean) {
  const path = join(dir, name, "SKILL.md");
  if (!directory(join(dir, name))) return;
  const input = read(path, headerOnly);
  if (!input) return;
  const { text, version } = input;
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    text,
  );
  try {
    if (header) {
      const fields = metadata.parse(
        parse(header[1], { maxAliasCount: 0, prettyErrors: false }),
      );
      if (fields.name === name) {
        if (fields["disable-model-invocation"]) return;
        return {
          name,
          version,
          description: fields.description,
          body: headerOnly ? "" : text.slice(header[0].length).trim(),
        };
      }
    }
  } catch {
    // Keep YAML contents out of diagnostics.
  }
  throw Error("Invalid console skill metadata: " + path);
}

export function consoleProfile(base: string) {
  const { instructions, skills } = profile(base, "console");
  const catalog: { name: string; description: string }[] = [];
  const versions = new Map<string, string>();
  if (skills) {
    for (const name of readdirSync(skills).sort()) {
      if (name.startsWith(".") || !lstatSync(join(skills, name)).isDirectory())
        continue;
      const item = skill(skills, name, true);
      if (item) {
        catalog.push({ name, description: item.description });
        versions.set(name, item.version);
      }
    }
  }
  return {
    instructions,
    catalog,
    load(name: string) {
      const version = versions.get(name);
      if (!skills || !version) throw Error("Unknown console skill");
      if (directory(join(base, "console")) && directory(skills)) {
        const item = skill(skills, name, false);
        if (item?.body && item.version === version) return item.body;
      }
      throw Error("Console skill changed or empty. Try again.");
    },
  };
}
export type ConsoleProfile = ReturnType<typeof consoleProfile>;

const plain = z.string().refine((s) => !s.includes("\0"));
const command = z.strictObject({
  type: z.literal("stdio").optional(),
  command: plain.refine((s) => !!s.trim()),
  args: z.array(plain).optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), plain).optional(),
});
const remote = z.strictObject({
  type: z.literal("http"),
  url: z.httpUrl().refine((s) => {
    const url = new URL(s);
    return !url.username && !url.password;
  }),
  headers: z.record(z.string().regex(/^[\w-]+$/), plain).optional(),
});
const mcp = z.strictObject({
  mcpServers: z.record(
    z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .refine(
        (s) => !["aeolus", "__proto__", "constructor", "prototype"].includes(s),
      ),
    z.union([command, remote]),
  ),
});

export function servers(file: string) {
  const raw = read(file)?.text;
  try {
    if (raw !== undefined) {
      const json = JSON.parse(raw);
      if (Object.hasOwn(json?.mcpServers ?? {}, "__proto__")) throw Error();
      return mcp.parse(json).mcpServers;
    }
  } catch {
    // Server credentials must never reach an error or the durable work log.
  }
  throw Error(
    "Invalid work/mcp.json. Check mcpServers and the reserved name aeolus.",
  );
}

export function workProfile(
  base: string,
  cwd: string,
  root: string,
): WorkProfile {
  const work = profile(base, "work");
  const file = join(base, "work", "mcp.json");
  const mcp = lstatSync(file, { throwIfNoEntry: false }) ? file : undefined;
  if (mcp) servers(mcp);
  return {
    ...work,
    cwd,
    root,
    mcp,
    instructionsFile: work.instructions
      ? join(base, "work", "AGENTS.md")
      : undefined,
  };
}

export const projectGuidance =
  "Before changing a file, check the applicable AGENTS.md and CLAUDE.md instructions from the project root through the target directory. Include new files and changes made with shell commands. Recheck on directory changes. More specific guidance applies within its scope.";

export function workInstructions(profile: WorkProfile) {
  return [profile.instructions, projectGuidance].filter(Boolean).join("\n\n");
}
