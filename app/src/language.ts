import chinese from "../../ui/zh-CN.json";

const translations: Record<string, string> = chinese;

export type Translate = (key: string) => string;

// The daemon's own setting arrives with the first snapshot. Follow the
// device until then.
export function translator(language: string | undefined): Translate {
  const selected =
    language ?? Intl.DateTimeFormat().resolvedOptions().locale ?? "en";
  return selected.startsWith("zh")
    ? (key) => translations[key] ?? key
    : (key) => key;
}
