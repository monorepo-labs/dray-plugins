// Builds _site/index.json from plugins/*.json for GitHub Pages: every entry,
// plus the title and version its manifest gives at the pinned commit, its
// icon as a URL, and the file Dray installs: its URL, its SHA-256 and the
// downloads it has had (release.mjs). An entry that can't be read or packed
// now is left out and said in the log, never the whole index.
//
// `--local` packs the files into _site/files/ with file:// URLs and touches
// no release, for a Dray pointed at this index with DRAY_PLUGINS_INDEX.

import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkEntry, fetchManifest, checkManifest, rawUrl } from "./lib.mjs";
import { ARCHIVE_MAX, buildArchive, fileOf, publishArchive, sha256 } from "./release.mjs";

const local = process.argv.includes("--local");
const repo = process.env.GITHUB_REPOSITORY;
if (!local && !(repo && process.env.GITHUB_TOKEN)) {
  console.error("Publishing needs GITHUB_REPOSITORY and GITHUB_TOKEN; pass --local to pack files here instead.");
  process.exit(1);
}

/** The local twin of publishArchive: the file beside the index. */
async function packLocally(entry) {
  const bytes = await buildArchive(entry);
  if (bytes.length > ARCHIVE_MAX) throw new Error(`its folder packs to ${bytes.length} bytes, over ${ARCHIVE_MAX}`);
  await mkdir("_site/files", { recursive: true });
  const at = resolve("_site/files", fileOf(entry));
  await writeFile(at, bytes);
  return { archive: `file://${at}`, sha256: sha256(bytes), installs: 0 };
}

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
  let file;
  try {
    file = local ? await packLocally(entry) : await publishArchive(repo, entry, found.manifest.name);
  } catch (e) {
    console.log(`::warning file=plugins/${n}::left out: couldn't publish its file: ${e.message}`);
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
    archive: file.archive,
    sha256: file.sha256,
    installs: file.installs,
  });
}

await mkdir("_site", { recursive: true });
await writeFile("_site/index.json", JSON.stringify({ version: 1, plugins }, null, 2) + "\n");
console.log(`index.json: ${plugins.map((p) => p.name).join(", ") || "no plugins"}`);
