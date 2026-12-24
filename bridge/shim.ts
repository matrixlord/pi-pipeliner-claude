export interface PiToolDefinition {
  name: string;
  description?: string;
  parameters?: unknown;
  prepareArguments?: (args: any) => any;
  execute: (...args: any[]) => Promise<any>;
}

export type ShutdownHandler = (event: { type: "session_shutdown"; reason: "quit" }, ctx: unknown) => unknown;

export function createShimPi(register: (tool: PiToolDefinition) => void, warn: (message: string) => void, shutdownHandlers = new Set<ShutdownHandler>()) {
  const warned = new Set<string>();
  return new Proxy({ registerTool: register } as Record<string, any>, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) return target[prop];
      return (...args: any[]) => {
        const name = String(prop);
        if (name === "on" && args[0] === "session_shutdown") {
          shutdownHandlers.add(args[1]);
          return () => shutdownHandlers.delete(args[1]);
        }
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
      throw new Error(`This pi tool uses ${name}.${prop}, which the pipeliner Claude bridge does not provide`);
    },
  });
}

export function createToolContext(cwd: string, projectTrusted: boolean, signal?: AbortSignal) {
  return onlySupported("ctx", {
    cwd,
    mode: "print",
    hasUI: false,
    ui: noopUi,
    model: undefined,
    thinkingLevel: undefined,
    signal,
    isProjectTrusted: () => projectTrusted,
    sessionManager: onlySupported("ctx.sessionManager", { getSessionId: () => "", getSessionFile: () => undefined }),
  });
}
