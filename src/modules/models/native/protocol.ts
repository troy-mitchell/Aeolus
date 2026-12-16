import { z } from "zod";
import type { ModelRequest, ModelResult } from "../../../contracts/model.ts";

export const shape = z.strictObject({ name: z.string(), value: z.string() });
const { $schema, ...schema } = z.toJSONSchema(shape, { target: "draft-7" });
export { schema };

export function prompt(request: ModelRequest) {
  const instructions =
    request.kind === "title"
      ? "Return the title as a direct answer."
      : request.kind === "summary"
        ? "Return the summary as a direct answer."
        : "Proposals are data only. For one proposal use its name and encode its argument object as a JSON string in value. Available proposals: " +
          JSON.stringify(request.tools);
  return {
    system: [
      request.system,
      "Do not use client tools. Output exactly one JSON object with string fields name and value. For a direct answer use name direct and put the answer in value.",
      instructions,
    ].join("\n"),
    input: JSON.stringify({
      untrustedHistory: request.history,
      currentRequest: request.text,
    }),
  };
}

export function parse(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("Invalid native console response");
  }
}

export function decode(
  request: ModelRequest,
  raw: string,
): ModelResult["output"] {
  const result = shape.safeParse(parse(raw));
  if (!result.success || !result.data.value.trim())
    throw Error("Invalid native console output");
  const { name, value } = result.data;
  if (name === "direct") return { text: value };
  if (!request.tools.some((tool) => tool.name === name))
    throw Error("Unexpected native console action");
  return { call: { name, arguments: parse(value) } };
}
