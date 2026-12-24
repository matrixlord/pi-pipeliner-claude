export interface ModelRequest {
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  longPrompt?: number;
  cost?: { total: number };
}

export interface RunUsage {
  requests: ModelRequest[];
  incomplete: Array<{ model: string; reason: string }>;
}

const LONG_PROMPTS: Record<string, number> = { "claude-haiku-5-5": 100_000 };
const COUNTS = ["input", "cacheRead", "cacheWrite5m", "cacheWrite1h", "output"] as const;

const isModel = (model: string, id: string) => model === id || model.startsWith(`${id}-20`);
const longPromptLimit = (model: string) => Object.entries(LONG_PROMPTS).find(([id]) => isModel(model, id))?.[1];

function toRequest(model: string, start: any, final: any): ModelRequest {
  const usage = { ...start, ...final };
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheWrite1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const request: ModelRequest = {
    model,
    input: usage.input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite5m: cacheWrite - cacheWrite1h,
    cacheWrite1h,
    output: usage.output_tokens ?? 0,
  };
  const limit = longPromptLimit(model);
  if (limit !== undefined && request.input + request.cacheRead + cacheWrite > limit) request.longPrompt = limit;
  return request;
}

export class RunUsageCollector {
  private open: { model: string; start: any; final?: any } | undefined;
  private usage: RunUsage = { requests: [], incomplete: [] };

  started(model: string, start: any): void {
    this.close();
    this.open = { model, start };
  }

  updated(final: any): void {
    if (this.open) this.open.final = final;
  }

  finish(modelUsage: Record<string, any> | undefined): RunUsage {
    this.close();
    for (const [key, reported] of Object.entries(modelUsage ?? {})) {
      const model = reported.canonicalModel ?? key;
      this.addUnstreamed(model, reported);
      this.addCost(model, reported.costUSD);
    }
    return this.usage;
  }

  private close(): void {
    if (!this.open) return;
    const { model, start, final } = this.open;
    this.open = undefined;
    this.usage.requests.push(toRequest(model, start, final));
    if (!final) this.usage.incomplete.push({ model, reason: "request ended without final token counts" });
  }

  private addCost(model: string, costUsd: number | undefined): void {
    const last = this.usage.requests.findLast((request) => isModel(request.model, model));
    if (last && costUsd) last.cost = { total: (last.cost?.total ?? 0) + costUsd };
  }

  private addUnstreamed(model: string, reported: any): void {
    const streamed = this.usage.requests.filter((request) => isModel(request.model, model));
    const total: Omit<ModelRequest, "model"> = {
      input: reported.inputTokens ?? 0,
      cacheRead: reported.cacheReadInputTokens ?? 0,
      cacheWrite5m: (reported.cacheCreationInputTokens ?? 0) - (reported.cacheCreationEphemeral1hInputTokens ?? 0),
      cacheWrite1h: reported.cacheCreationEphemeral1hInputTokens ?? 0,
      output: reported.outputTokens ?? 0,
    };
    const rest: ModelRequest = { ...total, model: streamed[0]?.model ?? model };
    for (const key of COUNTS) rest[key] = Math.max(0, total[key] - streamed.reduce((sum, request) => sum + request[key], 0));
    if (COUNTS.every((key) => rest[key] === 0)) return;
    this.usage.requests.push(rest);
    if (longPromptLimit(model) !== undefined) {
      this.usage.incomplete.push({ model: rest.model, reason: "prompt length unknown for requests outside the stream" });
    }
  }
}

export function recordUsage(stepUsage: any, session: string, usage: RunUsage): void {
  for (const request of usage.requests) stepUsage.record({ session, ...request });
  for (const { model, reason } of usage.incomplete) stepUsage.incomplete(session, model, reason);
}
