import { createToolContext, type ShutdownHandler } from "./shim.ts";

// The time that pi itself gives session_shutdown when its terminal is gone
const LIMIT_MS = 5000;

export async function runShutdownHandlers(handlers: ShutdownHandler[], cwd: string, projectTrusted: boolean, warn: (message: string) => void): Promise<void> {
  const run = async () => {
    for (const handler of handlers) {
      try {
        await handler({ type: "session_shutdown", reason: "quit" }, createToolContext(cwd, projectTrusted));
      } catch (err) {
        warn(`session_shutdown handler failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  await Promise.race([run(), new Promise((resolve) => setTimeout(resolve, LIMIT_MS))]);
}
