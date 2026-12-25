import type { ModelRequest } from "../../contracts/model.ts";

// Reports the thinking of a console turn to the user who waits for it. A
// client numbers the parts of a text. A blank line separates them.
export function thinkingParts(request: ModelRequest) {
  const report = request.kind === "turn" ? request.onThinking : undefined;
  if (!report) return;
  let last: string | number | undefined;
  return (part: string | number, text: unknown) => {
    if (typeof text !== "string" || !text) return;
    report({
      text: last === undefined || last === part ? text : "\n\n" + text,
    });
    last = part;
  };
}
