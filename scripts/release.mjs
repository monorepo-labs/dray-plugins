// Each listed plugin's pinned folder as a .tar.gz on a release of this repo:
// one release per plugin (tag `plugin-<name>`), one file per commit listed.
// Dray installs that file, checked against the hash in the index, and
// GitHub's download counts on it are the marketplace's install counts.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The size Dray will download, and so the most a file here may be. */
export const ARCHIVE_MAX = 20 * 1024 * 1024;

export const tagOf = (name) => `plugin-${name}`;
export const fileOf = (entry) => `${entry.name}-${entry.commit}.tar.gz`;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * The plugin's folder at its pinned commit as a .tar.gz, its contents at
 * the archive's root. Fetches that one commit alone. Stamped with the
 * commit's own time and gzipped without a name or time, so the same commit
 * gives the same bytes.
 */
export async function buildArchive(entry, { url = `https://github.com/${entry.repo}.git` } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "dray-plugin-"));
  try {
    const git = (...args) => execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: ARCHIVE_MAX * 2 });
    git("init", "--quiet");
    git("fetch", "--quiet", "--depth", "1", url, entry.commit);
    const time = git("log", "-1", "--format=%ct", "FETCH_HEAD").toString().trim();
    const tree = entry.path ? `FETCH_HEAD:${entry.path.replace(/\/+$/, "")}` : "FETCH_HEAD^{tree}";
    git("archive", "--format=tar", `--mtime=@${time}`, "-o", "plugin.tar", tree);
    execFileSync("gzip", ["-n", "-9", "plugin.tar"], { cwd: dir });
    return await readFile(join(dir, "plugin.tar.gz"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A GitHub REST call with the workflow's token. `null` on a 404. */
async function api(method, url, body, type = "application/json") {
  const res = await fetch(url.startsWith("https://") ? url : `https://api.github.com/${url}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "dray-plugins-publish",
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      ...(body ? { "Content-Type": type } : {}),
    },
    body: body && type === "application/json" ? JSON.stringify(body) : body,
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${method} ${url}: ${await res.text()}`);
  return res.status === 204 ? {} : res.json();
}

/** The plugin's release, made the first time it is listed. */
async function releaseOf(repo, entry, title) {
  const tag = tagOf(entry.name);
  const found = await api("GET", `repos/${repo}/releases/tags/${tag}`);
  if (found) return found;
  return api("POST", `repos/${repo}/releases`, {
    tag_name: tag,
    target_commitish: process.env.GITHUB_SHA || "main",
    name: title,
    body: `${title}, as Dray installs it from the marketplace: one file per listed commit of https://github.com/${entry.repo}. Built by publish.yml; don't edit by hand.`,
  });
}

/** Every file on a release, through every page. */
async function assetsOf(repo, release) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await api("GET", `repos/${repo}/releases/${release.id}/assets?per_page=100&page=${page}`);
    all.push(...(batch ?? []));
    if (!batch || batch.length < 100) return all;
  }
}

/**
 * The entry's file on its release, uploaded where this commit has none yet:
 * `{ archive, sha256, installs }`, installs being downloads of every file
 * the plugin has had.
 */
export async function publishArchive(repo, entry, title) {
  const release = await releaseOf(repo, entry, title);
  const name = fileOf(entry);
  const assets = await assetsOf(repo, release);
  let asset = assets.find((a) => a.name === name);
  let sum;
  if (asset) {
    sum = asset.digest?.startsWith("sha256:") ? asset.digest.slice(7) : sha256(Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()));
  } else {
    const bytes = await buildArchive(entry);
    if (bytes.length > ARCHIVE_MAX) throw new Error(`its folder packs to ${bytes.length} bytes, over ${ARCHIVE_MAX}`);
    sum = sha256(bytes);
    const upload = release.upload_url.replace(/\{.*\}$/, "");
    asset = await api("POST", `${upload}?name=${encodeURIComponent(name)}`, bytes, "application/gzip");
    assets.push(asset);
  }
  const ours = (a) => a.name.startsWith(`${entry.name}-`) && a.name.endsWith(".tar.gz");
  const installs = assets.filter(ours).reduce((n, a) => n + (a.download_count ?? 0), 0);
  return { archive: asset.browser_download_url, sha256: sum, installs };
}
