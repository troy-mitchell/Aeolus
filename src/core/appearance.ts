import type { Store, Subject } from "./db.ts";

// Stable wire names, independent of the drawing library and its ordering.
// The client maps them to local assets. Never accept paths, SVG or CSS.
export const subjectIcons = [
  "mountain",
  "radio",
  "panels",
  "notebook",
  "plane",
  "orbit",
  "terminal",
  "layers",
  "compass",
  "chip",
  "flask",
  "book",
  "database",
  "globe",
  "cloud",
  "code",
] as const;
export const subjectColors = [
  "azure",
  "grape",
  "orange",
  "mint",
  "rose",
  "slate",
  "teal",
  "amber",
] as const;

export type SubjectIcon = (typeof subjectIcons)[number];
export type Appearance = {
  icon?: SubjectIcon;
  color?: (typeof subjectColors)[number];
};

export function isSubjectIcon(value: unknown): value is SubjectIcon {
  return subjectIcons.some((name) => name === value);
}

function isColor(value: unknown): value is (typeof subjectColors)[number] {
  return subjectColors.some((name) => name === value);
}

// An old reader can skip unfamiliar fields. Project only known choices,
// even if a different version last wrote the record.
export function visibleAppearance(value: unknown): Appearance | undefined {
  if (!value || typeof value !== "object") return;
  const { icon, color } = value as Record<string, unknown>;
  if (isSubjectIcon(icon) || isColor(color))
    return {
      ...(isSubjectIcon(icon) && { icon }),
      ...(isColor(color) && { color }),
    };
}

// A patch changes only the fields the person touched. Null restores the
// automatic choice. This command never changes delegation or starts work.
export function configureAppearance(
  db: Store,
  subject: Subject,
  body: Record<string, unknown>,
) {
  const value = body.appearance;
  if (
    Object.keys(body).some((k) => k !== "requestId" && k !== "appearance") ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.keys(value).length
  )
    throw Error("Unknown conversation setting");
  const next = { ...subject.appearance };
  for (const [key, field] of Object.entries(value)) {
    if (key !== "icon" && key !== "color")
      throw Error("Unknown conversation setting");
    if (field === null) delete next[key];
    else if (key === "icon" && isSubjectIcon(field)) next.icon = field;
    else if (key === "color" && isColor(field)) next.color = field;
    else throw Error("Unknown conversation setting");
  }
  if (
    next.icon === subject.appearance?.icon &&
    next.color === subject.appearance?.color
  )
    return;
  if (Object.keys(next).length) subject.appearance = next;
  else delete subject.appearance;
  db.put("subjects", subject);
  db.event("subject.configured", subject.id);
}
