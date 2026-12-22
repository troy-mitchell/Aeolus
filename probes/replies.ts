// Synthetic streaming responses for real clients connected only to loopback.
import type { ServerResponse } from "node:http";

function stream(res: ServerResponse, events: any[], named = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events)
    res.write(
      (named ? "event: " + event.type + "\n" : "") +
        "data: " +
        JSON.stringify(event) +
        "\n\n",
    );
  res.end();
}
export function reply(
  res: ServerResponse,
  adapter: string,
  b: any,
  index: number,
  text: string,
  call?: { name: string; args: object; native?: boolean },
) {
  if (adapter === "claude") {
    const usage = { input_tokens: 20, output_tokens: 10 };
    stream(
      res,
      [
        {
          type: "message_start",
          message: {
            id: "msg_" + index,
            type: "message",
            role: "assistant",
            model: b.model,
            content: [],
            stop_reason: null,
            usage,
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: call
            ? {
                type: "tool_use",
                name: call.native ? call.name : "mcp__aeolus__" + call.name,
                id: "toolu_" + index,
                input: {},
              }
            : { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: call
            ? {
                type: "input_json_delta",
                partial_json: JSON.stringify(call.args),
              }
            : { type: "text_delta", text },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: call ? "tool_use" : "end_turn" },
          usage,
        },
        { type: "message_stop" },
      ],
      true,
    );
  } else {
    const tool = b.tools?.find((x: any) => x.name?.includes("aeolus"));
    const item = call
      ? {
          type: "function_call",
          name:
            call.native || tool?.type === "namespace"
              ? call.name
              : "mcp__aeolus__" + call.name,
          namespace:
            !call.native && tool?.type === "namespace" ? tool.name : undefined,
          id: "fc_" + index,
          call_id: "call_" + index,
          arguments: JSON.stringify(call.args),
          status: "completed",
        }
      : {
          type: "message",
          role: "assistant",
          id: "msg_" + index,
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        };
    const response = {
      id: "resp_" + index,
      object: "response",
      status: "completed",
      output: [item],
      usage: { input_tokens: 15, output_tokens: 4, total_tokens: 19 },
    };
    stream(res, [
      {
        type: "response.created",
        response: { ...response, status: "in_progress", output: [] },
      },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response },
    ]);
  }
}
