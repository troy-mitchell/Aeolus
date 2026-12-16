import { createRequire } from "node:module";
import { type ArchitectModule, type Spec } from "../../contracts/architect.ts";
import type { Config } from "../../core/config.ts";
export * from "../../contracts/architect.ts";

// Only code-owned paths can be loaded. A worker resolves its own adapter synchronously.
const load = createRequire(import.meta.url);
type Entry = readonly [string, () => ArchitectModule];
const builtins: Entry[] = [
  ["claude", () => load("./claude/index.ts").default],
  ["codex", () => load("./codex/index.ts").default],
];

export class Architects {
  private loaders = new Map<string, () => ArchitectModule>();
  private loaded = new Map<string, ArchitectModule>();
  constructor(entries: Entry[] = builtins) {
    for (const [id, factory] of entries) {
      if (this.has(id)) throw Error("Duplicate architect adapter " + id);
      this.loaders.set(id, factory);
    }
  }
  ids() {
    return [...this.loaders.keys()];
  }
  has(id: string) {
    return this.loaders.has(id);
  }
  get(id: string) {
    const cached = this.loaded.get(id);
    if (cached) return cached;
    const factory = this.loaders.get(id);
    if (!factory) throw Error("Unknown architect adapter: " + id);
    const adapter = factory();
    if (adapter.id !== id) throw Error("Architect module ID mismatch: " + id);
    this.loaded.set(id, adapter);
    return adapter;
  }
  enabled(cfg: Config) {
    return (cfg.architect?.enabled ?? [...this.loaders.keys()]).map((id) =>
      this.get(id),
    );
  }
  open(spec: Spec) {
    const adapter = this.get(spec.adapter);
    if (spec.resume && !adapter.capabilities.resume)
      throw Error("Architect does not support session resume");
    return { ...adapter.open(spec), live: adapter.capabilities.liveAppend };
  }
}
export const architect = (spec: Spec) => new Architects().open(spec);
