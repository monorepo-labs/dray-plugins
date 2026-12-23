// Shared by the listing validator and the index build. Node 20+, no
// dependencies. Only ever reads a listing PR's files as data: nothing from a
// PR or a plugin repo is run here.

export const KINDS = ["sandbox", "issues"];
// Where a plugin's manifest may sit, first found wins.
export const MANIFESTS = ["plugin.json"];
export const PROTOCOL = 1;
export const FIELDS = ["name", "kind", "description", "author", "repo", "commit", "path", "icon"];
export const REQUIRED = ["name", "kind", "description", "author", "repo", "commit"];
export const DESCRIPTION_MAX = 100;
export const ICON_MAX = 100 * 1024;

// Must match Dray's own rules (byo_boat/plugin.rs `valid_id`), or a listing
// could pass here and be refused at install.
const RESERVED = ["cloud", "here", "local", "plugin", "sandbox", "this", "none"];
const BUILT_IN = ["boat", "instabox", "agent37", "e2b"];
// The trackers Dray builds in, which a tracker plugin can't be named for.
const TRACKERS = ["linear", "github", "gitlab"];
const SCOPES = ["assigned", "created", "all"];
/** The org behind Dray, which lists its own plugins under its own name. */
export const HOUSE = "monorepo-labs";

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const inHouse = (repo) => same(String(repo).split("/")[0], HOUSE);

/**
 * Who may list `entry` under its `author`, the problems found. `writer` says
 * the opener can push to this repo, which is what listing as HOUSE takes.
 */
export function authorProblems({ entry, existing, opener, maintainer, writer }) {
  const out = [];
  const house = same(entry.author, HOUSE);
  if (house && !writer) out.push(`only someone with write access to this repo can list a plugin as ${HOUSE}`);
  if (!house && !maintainer && !same(entry.author, opener)) {
    out.push(`author is ${entry.author}, but this PR is opened by ${opener}: list a plugin under your own login`);
  }
  // A listing of our own repo may move to our name; no other changes hands.
  const toHouse = house && writer && inHouse(entry.repo) && inHouse(existing?.repo);
  if (existing && !same(existing.author, entry.author) && !toHouse) {
    out.push(`this listing belongs to ${existing.author}; its author can't change`);
  }
  return out;
}

export function validName(name) {
  return (
    typeof name === "string" &&
    /^[a-z][a-z0-9]{1,31}$/.test(name) &&
    !RESERVED.includes(name) &&
    !BUILT_IN.includes(name)
  );
}

const token = process.env.GITHUB_TOKEN;

/** A GitHub REST read. Answers `null` on a 404, or a 422 (an unknown sha). */
export async function gh(path) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "dray-plugins-validator",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (res.status === 404 || res.status === 422) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
  return res.json();
}

/** A file at a pinned commit, as bytes. `null` when it isn't there. */
export async function raw(repo, commit, path) {
  const res = await fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`raw.githubusercontent.com answered ${res.status} for ${repo}/${path}`);
  return Buffer.from(await res.arrayBuffer());
}

export function join(dir, file) {
  return dir ? `${dir.replace(/\/+$/, "")}/${file}` : file;
}

/** The plugin's manifest at the entry's commit: `{ file, manifest }` or a problem. */
export async function fetchManifest(entry) {
  for (const file of MANIFESTS) {
    const at = join(entry.path, file);
    const bytes = await raw(entry.repo, entry.commit, at);
    if (!bytes) continue;
    try {
      return { file: at, manifest: JSON.parse(bytes.toString("utf8")) };
    } catch (e) {
      return { problem: `${at} isn't valid JSON: ${e.message}` };
    }
  }
  return { problem: `no ${MANIFESTS.join(" or ")} in ${entry.repo}${entry.path ? `/${entry.path}` : ""} at ${entry.commit.slice(0, 7)}` };
}

/** What a tracker's manifest has of its own (byo_boat/plugin.rs `check_tracker`). */
function checkTracker(m) {
  const out = [];
  if (TRACKERS.includes(m.id)) out.push(`manifest id ${m.id} is a tracker Dray builds in`);
  const fields = Array.isArray(m.fields) ? m.fields : [];
  if (!fields.length) out.push("manifest names no fields, so there is nothing to sign in with");
  fields.forEach((f, i) => {
    if (typeof f !== "object" || f === null || typeof f.id !== "string" || !/^[a-z][A-Za-z0-9_]{0,31}$/.test(f.id)) {
      return out.push(`manifest field ${i + 1} needs an id of 1 to 32 letters, digits or _, starting with a lowercase letter`);
    }
    if (fields.slice(0, i).some((seen) => seen?.id === f.id)) out.push(`two manifest fields are named ${f.id}`);
    if (typeof f.label !== "string" || !f.label.trim() || Buffer.byteLength(f.label) > 60) out.push(`manifest field ${f.id} needs a label of 1 to 60 characters`);
    for (const k of ["secret", "optional"]) if (f[k] !== undefined && typeof f[k] !== "boolean") out.push(`manifest field ${f.id}: ${k} must be true or false`);
    if (f.url != null) out.push(...checkFieldUrl(f, fields));
  });
  const strings = (v) => v === undefined || (Array.isArray(v) && v.every((s) => typeof s === "string"));
  if (!strings(m.commands)) out.push("manifest commands must be a list of names");
  if (!strings(m.scopes)) out.push("manifest scopes must be a list of names");
  else for (const s of m.scopes ?? []) if (!SCOPES.includes(s)) out.push(`manifest scope ${JSON.stringify(s)} isn't ${SCOPES.join(", ")}`);
  if (m.icon != null && (typeof m.icon !== "string" || m.icon.startsWith("/") || m.icon.split("/").includes("..") || !/\.(svg|png)$/.test(m.icon))) {
    out.push("manifest icon must be an .svg or .png file in the plugin's folder");
  }
  return out;
}

/** A field's link: `{id}` in it stands for another field's answer, never a secret's. */
function checkFieldUrl(f, fields) {
  if (typeof f.url !== "string") return [`manifest field ${f.id}: url must be a string`];
  if (/\{[^}]*$/.test(f.url)) return [`manifest field ${f.id}: its url has an open {`];
  const names = [...f.url.matchAll(/\{([^}]*)\}/g)].map((n) => n[1]);
  const stranger = names.find((n) => !fields.some((o) => o?.id === n && n !== f.id && !o.secret));
  if (stranger !== undefined) return [`manifest field ${f.id}: its url names {${stranger}}, which isn't another field that is shown`];
  if (!f.url.startsWith("https://") && !(names.length && f.url.startsWith(`{${names[0]}}`))) {
    return [`manifest field ${f.id}: its url must be an https address, or start with a field holding one`];
  }
  return [];
}

/** Dray's manifest checks (byo_boat/plugin.rs `check`). Answers the problems found. */
export function checkManifest(m) {
  const out = [];
  if (typeof m !== "object" || m === null || Array.isArray(m)) return ["the manifest isn't a JSON object"];
  if (m.protocol !== PROTOCOL) out.push(`manifest protocol is ${JSON.stringify(m.protocol)}, Dray speaks ${PROTOCOL}`);
  const kind = m.kind ?? "sandbox";
  if (!KINDS.includes(kind)) out.push(`manifest kind ${JSON.stringify(kind)} isn't one Dray takes (${KINDS.join(", ")})`);
  if (!validName(m.id)) out.push(`manifest id ${JSON.stringify(m.id)}: 2 to 32 lowercase letters and digits, starting with a letter, not a built-in's`);
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 40) out.push("manifest name must be 1 to 40 characters");
  if (!Array.isArray(m.run) || !m.run.length || typeof m.run[0] !== "string" || !m.run[0].trim()) out.push("manifest run line is empty");
  if (kind === "sandbox") {
    if (typeof m.image !== "string" || !m.image.trim()) out.push("manifest names no image");
    const sizeOk = (s) =>
      s && typeof s.id === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(s.id) && Number.isInteger(s.vcpu) && s.vcpu > 0 && Number.isInteger(s.memoryGb) && s.memoryGb > 0;
    if (!Array.isArray(m.sizes) || !m.sizes.length || !m.sizes.every(sizeOk)) out.push("manifest sizes must each have an id, vcpu and memoryGb");
    else if (m.defaultSize != null && !m.sizes.some((s) => s.id === m.defaultSize)) out.push(`manifest default size ${m.defaultSize} isn't among its sizes`);
  }
  if (kind === "issues") out.push(...checkTracker(m));
  if (m.keyUrl != null && (typeof m.keyUrl !== "string" || !m.keyUrl.startsWith("https://"))) out.push("manifest keyUrl must be an https address");
  if (m.version != null && typeof m.version !== "string") out.push("manifest version must be a string");
  return out;
}

/** Shape checks on one entry, no network. */
export function checkEntry(entry, fileName) {
  const out = [];
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return ["the entry isn't a JSON object"];
  for (const k of Object.keys(entry)) if (!FIELDS.includes(k) && k !== "$schema") out.push(`unknown field ${JSON.stringify(k)}`);
  for (const k of REQUIRED) if (entry[k] === undefined) out.push(`${k} is missing`);
  if (!validName(entry.name)) out.push(`name ${JSON.stringify(entry.name)}: 2 to 32 lowercase letters and digits, starting with a letter, not a built-in's`);
  else if (fileName && fileName !== `${entry.name}.json`) out.push(`the file must be named plugins/${entry.name}.json`);
  if (!KINDS.includes(entry.kind)) out.push(`kind must be one of ${KINDS.join(", ")}`);
  const d = entry.description;
  if (typeof d !== "string" || !d.trim()) out.push("description is empty");
  else if (d.length > DESCRIPTION_MAX) out.push(`description is ${d.length} characters, keep it to ${DESCRIPTION_MAX}`);
  else if (/[\r\n]/.test(d)) out.push("description must be one line");
  if (typeof entry.author !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(entry.author)) out.push("author must be a GitHub login");
  if (typeof entry.repo !== "string" || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(entry.repo)) out.push("repo must be owner/name on GitHub");
  if (same(entry.author, HOUSE) && !inHouse(entry.repo)) out.push(`author ${HOUSE} is for plugins in a ${HOUSE} repo`);
  if (typeof entry.commit !== "string" || !/^[0-9a-f]{40}$/.test(entry.commit)) out.push("commit must be a full 40-character commit sha");
  const relative = (p) => typeof p === "string" && p.length > 0 && !p.startsWith("/") && !p.split("/").includes("..") && !p.includes("\\");
  if (entry.path !== undefined && !relative(entry.path)) out.push("path must be a folder inside the repo, like plugins/cubicle");
  if (entry.icon !== undefined && (!relative(entry.icon) || !/\.(svg|png)$/i.test(entry.icon))) out.push("icon must be an .svg or .png file inside the plugin's folder");
  return out;
}

/** Network checks: author, repo, commit, manifest, icon. Answers `{ problems, manifest }`. */
export async function checkRemote(entry) {
  const out = [];
  const user = await gh(`users/${entry.author}`);
  if (!user) out.push(`author ${entry.author} isn't a GitHub account`);
  const repo = await gh(`repos/${entry.repo}`);
  if (!repo) return { problems: [...out, `repo ${entry.repo} doesn't exist or isn't public`] };
  if (repo.private) out.push(`repo ${entry.repo} is private`);
  if (repo.full_name.toLowerCase() !== entry.repo.toLowerCase()) out.push(`repo ${entry.repo} has moved to ${repo.full_name}`);
  const commit = await gh(`repos/${entry.repo}/commits/${entry.commit}`);
  if (!commit || commit.sha !== entry.commit) return { problems: [...out, `commit ${entry.commit} isn't in ${entry.repo}`] };
  const found = await fetchManifest(entry);
  if (found.problem) return { problems: [...out, found.problem] };
  const m = found.manifest;
  out.push(...checkManifest(m));
  if (m.id !== entry.name) out.push(`name ${entry.name} must match the manifest's id ${JSON.stringify(m.id)}`);
  if ((m.kind ?? "sandbox") !== entry.kind) out.push(`kind ${entry.kind} must match the manifest's kind ${JSON.stringify(m.kind)}`);
  const program = Array.isArray(m.run) ? m.run[0] : null;
  if (typeof program === "string" && program.includes("/")) {
    if (!(await raw(entry.repo, entry.commit, join(entry.path, program.replace(/^\.\//, ""))))) out.push(`the run line names ${program}, which isn't in the folder`);
  }
  if (entry.icon) {
    const icon = await raw(entry.repo, entry.commit, join(entry.path, entry.icon));
    if (!icon) out.push(`icon ${entry.icon} isn't in the folder at that commit`);
    else if (icon.length > ICON_MAX) out.push(`icon is ${Math.round(icon.length / 1024)} KB, keep it under ${ICON_MAX / 1024} KB`);
  }
  return { problems: out, manifest: m, file: found.file };
}

/** The public URL of a file in the plugin's folder at its pinned commit. */
export function rawUrl(entry, file) {
  return `https://raw.githubusercontent.com/${entry.repo}/${entry.commit}/${join(entry.path, file)}`;
}
