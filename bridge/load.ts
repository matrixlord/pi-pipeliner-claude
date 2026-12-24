import { pathToFileURL } from "node:url";
import { realPath } from "./discover.ts";

export type LoadExtension = (file: string) => Promise<any>;

// These are internal files of pi: the loaders that pi exports give extensions pi's own API, whose actions fail outside a session.
// If they are not found, plain Node.js loads the extensions
export async function createExtensionLoader(warn: (message: string) => void): Promise<LoadExtension> {
  try {
    const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
    const { createJiti } = await import(new URL("core/extensions/jiti-loader.js", sdk).href);
    const { VIRTUAL_MODULES } = await import(new URL("core/extensions/virtual-modules.js", sdk).href);
    const jiti = createJiti(import.meta.url, { moduleCache: false, virtualModules: VIRTUAL_MODULES, tryNative: false });
    return (file) => jiti.import(realPath(file), { default: true });
  } catch (err) {
    warn(`Extensions are loaded without pi's loader: ${err instanceof Error ? err.message : String(err)}`);
    return async (file) => (await import(pathToFileURL(file).href)).default;
  }
}
