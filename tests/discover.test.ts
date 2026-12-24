import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { assert, section, finish } from "./harness.ts";
import { discoverExtensionEntries, isPipelinerPlugin, selectEntries } from "../bridge/discover.ts";
import { loadPiTools, toBridgeTool } from "../bridge/registry.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-discover-"));
const dirA = path.join(root, "a");
const dirB = path.join(root, "b");
const write = (file: string, content: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };

const toolExt = (name: string, text: string) => `export default function (pi) { pi.registerTool({ name: ${JSON.stringify(name)}, description: "d", parameters: {type:"object",properties:{}}, async execute(_id, _p, _s, _u, ctx) { return { content: [{ type: "text", text: ${JSON.stringify(text)} + ":" + ctx.cwd }] }; } }); }`;

write(path.join(dirA, "alpha", "index.mjs"), toolExt("alpha_tool", "A"));
write(path.join(dirA, "shared", "index.mjs"), toolExt("shared_tool", "from-a"));
write(path.join(dirA, "pipeliner-skip", "index.mjs"), toolExt("must_not_load", "x"));
write(path.join(dirA, "pipeliner", "index.mjs"), toolExt("must_not_load_either", "x"));
write(path.join(dirA, "broken", "index.mjs"), `throw new Error("bad ext");`);
write(path.join(dirA, "nofn", "index.mjs"), `export const x = 1;`);
write(path.join(dirA, "single.mjs"), toolExt("single_tool", "S"));
write(path.join(dirB, "shared", "index.mjs"), toolExt("shared_tool", "from-b"));

section("isPipelinerPlugin");
{
  assert(isPipelinerPlugin("pipeliner") && isPipelinerPlugin("pipeliner-claude") && isPipelinerPlugin("pi-pipeliner-claude") && !isPipelinerPlugin("search_docs") && !isPipelinerPlugin("pipeliners"), "pipeliner, pipeliner-* and pi-pipeliner-* are excluded, others are not");
}

section("discoverExtensionEntries");
{
  const entries = discoverExtensionEntries([dirA, dirB, path.join(root, "missing")]);
  const rel = entries.map((e) => path.relative(root, e));
  assert(rel.includes("a/alpha/index.mjs") && rel.includes("a/single.mjs") && rel.includes("b/shared/index.mjs"), "finds directory and single-file extensions");
  assert(!rel.some((e) => e.includes("pipeliner")), "skips pipeliner plugins");
}

section("loadPiTools: the first extension that registers a name wins; broken extensions are skipped");
{
  const warnings: string[] = [];
  const tools = await loadPiTools(discoverExtensionEntries([dirA, dirB]), (m) => warnings.push(m));
  assert(tools.has("ls"), "built-in ls tool present");
  assert(tools.has("alpha_tool") && tools.has("single_tool"), "extension tools loaded");
  assert(!tools.has("must_not_load") && !tools.has("must_not_load_either"), "pipeliner plugins not loaded as pi tools");
  const shared = toBridgeTool(tools.get("shared_tool")!, "/work", true);
  assert((await shared.run({})).text === "from-a:/work", "first directory wins and the tool runs with ctx.cwd");
  assert(warnings.some((w) => w.includes("broken")), "broken extension reported");
  assert(!warnings.some((w) => w.includes("nofn")), "extension without a default function is ignored silently");
}

section("loadPiTools: within one extension the last registration wins");
{
  const twice = path.join(root, "twice.mjs");
  write(twice, `${toolExt("again", "one").replace("export default function", "function one")}\n${toolExt("again", "two").replace("export default function", "function two")}\nexport default (pi) => { one(pi); two(pi); };`);
  const tools = await loadPiTools([twice], () => {});
  assert((await toBridgeTool(tools.get("again")!, "/work", true).run({})).text === "two:/work", "the second registration replaces the first");
}

section("selectEntries: pi's order first, then the folder entries pi does not list");
{
  const pi = (file: string, enabled = true) => ({ path: file, enabled });
  const entries = selectEntries(["/p/a.ts", "/p/b.ts", "/p/off.ts", "/h/x.ts", "/h/pkg/index.ts"], [
    pi("/p/b.ts"), pi("/p/a.ts"), pi("/p/off.ts", false), pi("/settings/entry.ts"), pi("/h/pkg/index.ts"), pi("/n/off.ts", false), pi("/n/on.ts"),
  ]);
  assert(entries.join() === "/p/b.ts,/p/a.ts,/settings/entry.ts,/h/pkg/index.ts,/n/on.ts,/h/x.ts", `ordered, disabled ones left out, nothing twice (got ${entries.join()})`);
}

section("built-in ls tool");
{
  write(path.join(root, "lsdir", "b.txt"), "x");
  write(path.join(root, "lsdir", "A.txt"), "x");
  write(path.join(root, "lsdir", "sub", "f"), "x");
  const tools = await loadPiTools([], () => {});
  const ls = toBridgeTool(tools.get("ls")!, root, true);
  const out = await ls.run({ path: "lsdir" });
  assert(out.text === "A.txt\nb.txt\nsub/" && !out.isError, "lists entries case-insensitively sorted, directories suffixed with /");
  const limited = await ls.run({ path: "lsdir", limit: 1 });
  assert(limited.text === "A.txt\n\n[Showing 1 of 3 entries. 1 entries limit reached. Use limit=2 for more]", "limit honoured, and Claude is told");
  assert((await ls.run({ path: "lsdir", limit: 3 })).text === out.text, "no notice when nothing is missing");
  const missing = await ls.run({ path: "nope" });
  assert(missing.isError === true && missing.text.startsWith("error:"), "missing directory is reported as an error");

  const fill = (name: string, count: number, suffix = "") => {
    fs.mkdirSync(path.join(root, name));
    for (let i = 0; i < count; i++) fs.writeFileSync(path.join(root, name, String(i).padStart(4, "0") + suffix), "");
  };
  const list = async (params: any) => {
    const [names, notice] = (await ls.run(params)).text.split("\n\n");
    return { count: names.split("\n").length, bytes: Buffer.byteLength(names), notice };
  };
  fill("exact", 500);
  const exact = await list({ path: "exact" });
  assert(exact.count === 500 && exact.notice === undefined, "500 entries are complete");
  fill("many", 501);
  for (const limit of [undefined, 0, -1, 0.5]) {
    const many = await list({ path: "many", limit });
    assert(many.count === 500 && many.notice === "[Showing 500 of 501 entries. 500 entries limit reached. Use limit=1000 for more]", `limit ${limit}: at most 500 entries (got ${many.count}, ${many.notice})`);
  }
  assert((await list({ path: "many", limit: 1000 })).count === 501, "a higher limit gives the rest");
  fill("long", 400, "€".repeat(80));
  const long = await list({ path: "long" });
  assert(long.count === 208 && long.bytes <= 50 * 1024 && long.notice === "[Showing 208 of 400 entries. 50KB limit reached]", `at most 50KB, counted in bytes (got ${long.count}, ${long.bytes}, ${long.notice})`);
  assert(ls.description.includes("500 entries or 50KB"), "the description names the limits");
}

fs.rmSync(root, { recursive: true, force: true });
finish();
