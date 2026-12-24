import { registerHooks, stripTypeScriptTypes } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, delimiter } from "node:path";

const SDK = "@earendil-works/pi-coding-agent";
const PI_AI = "@earendil-works/pi-ai";
let sdkUrl;

function locateSdk() {
  if (process.env.PIPELINER_PI_SDK) {
    const entry = join(process.env.PIPELINER_PI_SDK, "dist", "index.js");
    if (existsSync(entry)) return pathToFileURL(entry).href;
  }
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    const bin = join(dir, "pi");
    if (!existsSync(bin)) continue;
    let current = dirname(realpathSync(bin));
    for (let i = 0; i < 6; i++) {
      for (const base of [join(current, "node_modules"), join(current, "libexec", "lib", "node_modules")]) {
        const entry = join(base, SDK, "dist", "index.js");
        if (existsSync(entry)) return pathToFileURL(entry).href;
      }
      current = dirname(current);
    }
  }
  return undefined;
}

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.includes("/node_modules/") && url.endsWith(".ts")) {
      return { shortCircuit: true, format: "module", source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8")) };
    }
    return nextLoad(url, context);
  },
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith(".") || specifier.startsWith("/")) && specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
      const jsUrl = new URL(specifier, context.parentURL);
      const tsUrl = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
      if (!existsSync(fileURLToPath(jsUrl)) && existsSync(fileURLToPath(tsUrl))) {
        return { shortCircuit: true, url: tsUrl.href };
      }
    }
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier === SDK || specifier === PI_AI) {
        sdkUrl ??= locateSdk();
        if (sdkUrl && specifier === PI_AI) return nextResolve(specifier, { ...context, parentURL: sdkUrl });
        if (sdkUrl) return { shortCircuit: true, url: sdkUrl };
      }
      throw err;
    }
  },
});
