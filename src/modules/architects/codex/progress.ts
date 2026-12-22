// App Server exposes explicit, public message phases and a separate
// reasoning summary. Never inspect content, deltas or unphased answers.
export function codexNote(item: any) {
  if (item?.type === "agentMessage" && item.phase === "commentary")
    return { kind: "progress" as const, text: item.text };
  if (item?.type === "reasoning" && Array.isArray(item.summary)) {
    const text = item.summary.at(-1);
    if (typeof text === "string") return { kind: "summary" as const, text };
  }
}

export function planStep(plan: unknown) {
  return Array.isArray(plan)
    ? plan.find((s) => s?.status === "inProgress")?.step
    : undefined;
}
