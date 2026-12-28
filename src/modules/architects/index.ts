import { entry } from "../../core/runtime.ts";
import { createRequire } from "node:module";
import { type ArchitectModule, type Spec } from "../../contracts/architect.ts";
import type { Config } from "../../core/config.ts";
export * from "../../contracts/architect.ts";

// Only code-owned paths can be loaded. A worker resolves its own adapter synchronously.
const load = createRequire(import.meta.url);
type Entry = readonly [string, () => ArchitectModule, optIn?: boolean];
const builtins: Entry[] = [
  ["claude", () => load(entry(import.meta.url, "./claude/index.ts")).default],
  ["codex", () => load(entry(import.meta.url, "./codex/index.ts")).default],
  ["agy", () => load(entry(import.meta.url, "./agy/index.ts")).default, true],
];

function checkEffort(adapter: ArchitectModule, effort: string) {
  if (!adapter.capabilities.efforts?.includes(effort))
    throw Error("Unsupported reasoning effort for architect " + adapter.id);
}

export class Architects {
  private loaders = new Map<string, () => ArchitectModule>();
  private optIn = new Set<string>();
  private loaded = new Map<string, ArchitectModule>();
  constructor(entries: Entry[] = builtins) {
    for (const [id, factory, optIn] of entries) {
      if (this.has(id)) throw Error("Duplicate architect adapter " + id);
      this.loaders.set(id, factory);
      if (optIn) this.optIn.add(id);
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
    // New full-access clients must not become handoff targets on upgrade.
    const ids =
      cfg.architect?.enabled ??
      this.ids().filter(
        (id) => !this.optIn.has(id) || cfg.architect?.adapter === id,
      );
    const enabled = ids.map((id) => this.get(id));
    for (const id of Object.keys(cfg.architect?.models ?? {}))
      if (!ids.includes(id))
        throw Error("Model for unknown or disabled architect: " + id);
    for (const [id, effort] of Object.entries(cfg.architect?.efforts ?? {})) {
      const adapter = enabled.find((a) => a.id === id);
      if (!adapter)
        throw Error("Effort for unknown or disabled architect: " + id);
      checkEffort(adapter, effort);
    }
    for (const id of Object.keys(cfg.architect?.homes ?? {}))
      if (!enabled.find((a) => a.id === id)?.home)
        throw Error("Home for an unknown, disabled or fixed architect: " + id);
    return enabled;
  }
  open(spec: Spec) {
    const adapter = this.get(spec.adapter);
    if (spec.effort !== undefined) checkEffort(adapter, spec.effort);
    if (spec.resume && !adapter.capabilities.resume)
      throw Error("Architect does not support session resume");
    return { ...adapter.open(spec), live: adapter.capabilities.liveAppend };
  }
}
export const architect = (spec: Spec) => new Architects().open(spec);
