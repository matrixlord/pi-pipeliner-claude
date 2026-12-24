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

function onlySupported(name: string, supported: Record<string, unknown>) {
  return new Proxy(supported, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) return target[prop];
      if (typeof prop === "symbol" || prop === "then") return undefined;
      throw new Error(`This pi tool uses ${name}.${prop}, which the pipeliner Claude bridge does not provide (only ctx.cwd is available)`);
    },
  });
}

export function createToolContext(cwd: string) {
  return onlySupported("ctx", {
    cwd,
    hasUI: false,
    ui: noopUi,
    model: undefined,
    thinkingLevel: undefined,
    sessionManager: onlySupported("ctx.sessionManager", { getSessionId: () => "", getSessionFile: () => undefined }),
  });
}
