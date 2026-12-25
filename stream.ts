export type StreamEvent =
  | { kind: "tool_use"; id: string; name: string; input: unknown }
  | { kind: "tool_result"; id: string; content: string; isError: boolean }
  | { kind: "thinking"; text: string }
  | { kind: "assistant_text"; text: string; stopReason?: string; usage?: any }
  | { kind: "text_delta"; text: string }
  | { kind: "request_start"; model: string; usage: any }
  | { kind: "request_usage"; usage: any }
  | { kind: "result"; text: string; isError: boolean; usage: any; modelUsage?: Record<string, any>; costUsd?: number; numTurns?: number; stopReason?: string }
  | { kind: "other" };

function contentToString(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => (c && typeof c.text === "string" ? c.text : JSON.stringify(c))).join("\n");
  }
  return JSON.stringify(content ?? "");
}

function resultText(data: any): string {
  if (typeof data.result === "string" && data.result) return data.result;
  if (data.is_error !== true || !Array.isArray(data.errors)) return "";
  return data.errors.filter((e: unknown) => typeof e === "string").join("\n");
}

function runCost(modelUsage: Record<string, any> | undefined, sessionCost: number | undefined): number | undefined {
  return modelUsage ? Object.values(modelUsage).reduce((sum, model) => sum + (model.costUSD ?? 0), 0) : sessionCost;
}

export function parseStreamLine(line: string): StreamEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  let data: any;
  try {
    data = JSON.parse(trimmed);
  } catch {
    return [];
  }

  if (data.type === "assistant" && Array.isArray(data.message?.content)) {
    const events: StreamEvent[] = [];
    for (const block of data.message.content) {
      if (block.type === "tool_use") {
        events.push({ kind: "tool_use", id: block.id, name: block.name, input: block.input });
      } else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        events.push({ kind: "thinking", text: block.thinking });
      } else if (block.type === "text" && typeof block.text === "string") {
        events.push({ kind: "assistant_text", text: block.text, stopReason: data.message.stop_reason ?? undefined, usage: data.message.usage });
      }
    }
    return events;
  }

  if (data.type === "user" && Array.isArray(data.message?.content)) {
    const events: StreamEvent[] = [];
    for (const block of data.message.content) {
      if (block.type === "tool_result") {
        events.push({ kind: "tool_result", id: block.tool_use_id, content: contentToString(block.content), isError: block.is_error === true });
      }
    }
    return events;
  }

  if (data.type === "stream_event" && data.event?.type === "message_start") {
    return [{ kind: "request_start", model: data.event.message.model, usage: data.event.message.usage ?? {} }];
  }

  if (data.type === "stream_event" && data.event?.type === "content_block_delta" && data.event.delta?.type === "text_delta") {
    return [{ kind: "text_delta", text: data.event.delta.text }];
  }

  if (data.type === "stream_event" && data.event?.type === "message_delta" && data.event.usage) {
    return [{ kind: "request_usage", usage: data.event.usage }];
  }

  if (data.type === "result") {
    return [{
      kind: "result",
      text: resultText(data),
      isError: data.is_error === true,
      usage: data.usage ?? {},
      modelUsage: data.model_usage_since_last_result,
      costUsd: runCost(data.model_usage_since_last_result, data.total_cost_usd),
      numTurns: data.num_turns,
      stopReason: data.stop_reason,
    }];
  }

  return [{ kind: "other" }];
}

export function totalInputTokens(usage: any): number {
  return (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0);
}
