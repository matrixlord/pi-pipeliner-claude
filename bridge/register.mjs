import { registerHooks, stripTypeScriptTypes } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, delimiter } from "node:path";

const SDK = "@earendil-works/pi-coding-agent";
const PI_AI = "@earendil-works/pi-ai";
const PI_PACKAGES = new Set([
  SDK,
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-tui",
  PI_AI,
  `${PI_AI}/compat`,
  `${PI_AI}/models`,
  `${PI_AI}/oauth`,
  `${PI_AI}/providers/all`,
  "typebox",
  "typebox/compile",
  "typebox/value",
]);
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

function resolveFromPi(specifier, context, nextResolve) {
  const name = specifier.replace(/^@mariozechner\//, "@earendil-works/").replace(/^@sinclair\/typebox/, "typebox");
  if (!PI_PACKAGES.has(name)) return undefined;
  sdkUrl ??= locateSdk();
  if (!sdkUrl) return undefined;
  if (name === SDK) return { shortCircuit: true, url: sdkUrl };
  if (name === PI_AI || name === `${PI_AI}/compat`) {
    const extensionView = new URL("core/extensions/pi-ai-extension-view.js", sdkUrl);
    if (existsSync(fileURLToPath(extensionView))) return { shortCircuit: true, url: extensionView.href };
  }
  return nextResolve(name, { ...context, parentURL: sdkUrl });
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
    // As in pi, .ts files get pi's packages even when the extension has its own copy. Compiled files keep theirs
    if (/\.[cm]?ts$/.test(context.parentURL ?? "")) {
      try {
        const resolved = resolveFromPi(specifier, context, nextResolve);
        if (resolved) return resolved;
      } catch {}
    }
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const resolved = resolveFromPi(specifier, context, nextResolve);
      if (resolved) return resolved;
      throw err;
    }
  },
});
