import type { PiToolDefinition } from "./shim.ts";

export type ValidateArguments = (tool: PiToolDefinition, call: { type: "toolCall"; id: string; name: string; arguments: any }) => any;

export async function loadValidateArguments(warn: (message: string) => void): Promise<ValidateArguments | undefined> {
  try {
    const { validateToolArguments } = await import("@earendil-works/pi-ai");
    if (typeof validateToolArguments !== "function") throw new Error("pi-ai has no validateToolArguments");
    return validateToolArguments as ValidateArguments;
  } catch (err) {
    warn(`Tool arguments are not checked: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}
