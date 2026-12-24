export interface PiToolDefinition {
  name: string;
  description?: string;
  parameters?: unknown;
  prepareArguments?: (args: any) => any;
  execute: (...args: any[]) => Promise<any>;
}

export function createShimPi(register: (tool: PiToolDefinition) => void, warn: (message: string) => void) {
  const warned = new Set<string>();
  return new Proxy({ registerTool: register } as Record<string, any>, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) return target[prop];
      return (..._args: unknown[]) => {
        const name = String(prop);
        if (!warned.has(name)) {
          warned.add(name);
          warn(`pi.${name}() is not supported by the pipeliner Claude bridge and was ignored`);
        }
      };
    },
  });
}

const noopUi = new Proxy(function () {}, {
  get: () => () => undefined,
  apply: () => undefined,
});

export function createToolContext(cwd: string) {
  const supported: Record<string, unknown> = { cwd, hasUI: false, ui: noopUi };
  return new Proxy(supported, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) return target[prop];
      if (typeof prop === "symbol" || prop === "then") return undefined;
      throw new Error(`This pi tool uses ctx.${prop}, which the pipeliner Claude bridge does not provide (only ctx.cwd is available)`);
    },
  });
}
