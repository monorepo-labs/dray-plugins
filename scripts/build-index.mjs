// Builds _site/index.json from plugins/*.json for GitHub Pages: every entry,
// plus the title and version its manifest gives at the pinned commit, and its
// icon as a URL. An entry whose manifest can't be read now is left out and
// said in the log, never the whole index.

import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { checkEntry, fetchManifest, checkManifest, rawUrl } from "./lib.mjs";

const plugins = [];
for (const n of (await readdir("plugins")).filter((n) => n.endsWith(".json")).sort()) {
  const entry = JSON.parse(await readFile(`plugins/${n}`, "utf8"));
  const shape = checkEntry(entry, n);
  const found = shape.length ? { problem: shape.join("; ") } : await fetchManifest(entry);
  const problems = found.problem ? [found.problem] : checkManifest(found.manifest);
  if (problems.length) {
    console.log(`::warning file=plugins/${n}::left out: ${problems.join("; ")}`);
    continue;
  }
  plugins.push({
    name: entry.name,
    kind: entry.kind,
    title: found.manifest.name,
    description: entry.description,
    author: entry.author,
    repo: entry.repo,
    commit: entry.commit,
    ...(entry.path ? { path: entry.path } : {}),
    ...(found.manifest.version ? { version: found.manifest.version } : {}),
    ...(entry.icon ? { icon: rawUrl(entry, entry.icon) } : {}),
  });
}

await mkdir("_site", { recursive: true });
await writeFile("_site/index.json", JSON.stringify({ version: 1, plugins }, null, 2) + "\n");
console.log(`index.json: ${plugins.map((p) => p.name).join(", ") || "no plugins"}`);
