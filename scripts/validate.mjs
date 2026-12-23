// Checks a listing PR, or listing files on disk:
//   node scripts/validate.mjs plugins/myplugin.json
// In CI it runs from the PR's base commit and reads the PR's files as data at
// its head commit, so the listing never runs and main's rules judge it.

import { readFile, readdir, appendFile } from "node:fs/promises";
import { HOUSE, authorProblems, checkEntry, checkRemote, gh, raw } from "./lib.mjs";

const MAINTAINERS = ["OWNER", "MEMBER", "COLLABORATOR"];
const results = [];
let failed = false;

function report(file, problems, note) {
  results.push({ file, problems, note });
  if (problems.length) failed = true;
  for (const p of problems) console.log(`::error file=${file}::${p}`);
}

/** Whether `login` can push to `repo`, as GitHub says. A failed read is a no. */
async function canWrite(repo, login) {
  const got = await gh(`repos/${repo}/collaborators/${login}/permission`).catch((e) => void console.log(`couldn't read ${login}'s access: ${e.message}`));
  return ["admin", "write"].includes(got?.permission);
}

async function baseEntries() {
  const out = new Map();
  let names = [];
  try {
    names = await readdir("plugins");
  } catch {}
  for (const n of names.filter((n) => n.endsWith(".json"))) {
    try {
      out.set(`plugins/${n}`, JSON.parse(await readFile(`plugins/${n}`, "utf8")));
    } catch {}
  }
  return out;
}

async function checkOne(file, text, { base, opener, maintainer, existing, here }) {
  let entry;
  try {
    entry = JSON.parse(text);
  } catch (e) {
    return report(file, [`isn't valid JSON: ${e.message}`]);
  }
  const problems = checkEntry(entry, file.split("/").pop());
  if (problems.length) return report(file, problems);
  if (opener) {
    const writer = entry.author.toLowerCase() === HOUSE && (await canWrite(here, opener));
    problems.push(...authorProblems({ entry, existing, opener, maintainer, writer }));
  }
  if (!existing && base) {
    for (const [other, e] of base) {
      if (other !== file && e.repo?.toLowerCase() === entry.repo.toLowerCase() && (e.path ?? "") === (entry.path ?? "")) {
        problems.push(`${entry.repo} is already listed as ${e.name}`);
      }
    }
  }
  const remote = await checkRemote(entry).catch((e) => ({ problems: [`couldn't check it: ${e.message}`] }));
  problems.push(...remote.problems);
  report(file, problems, remote.manifest && `${remote.manifest.name} ${remote.manifest.version ?? ""} · ${entry.repo}@${entry.commit.slice(0, 7)}`);
}

async function fromPullRequest(event) {
  const pr = event.pull_request;
  const opener = pr.user.login;
  const maintainer = MAINTAINERS.includes(pr.author_association);
  const base = await baseEntries();
  const files = [];
  for (let page = 1; ; page++) {
    const batch = await gh(`repos/${event.repository.full_name}/pulls/${pr.number}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  const listing = files.filter((f) => /^plugins\/[^/]+$/.test(f.filename) || /^plugins\/[^/]+$/.test(f.previous_filename ?? ""));
  const other = files.filter((f) => !listing.includes(f));
  if (!listing.length) {
    results.push({ file: "(no listing)", problems: [], note: "This PR changes no listing, so a maintainer reviews it by hand." });
    return;
  }
  if (other.length) {
    report("(PR)", [`a listing PR changes plugins/ alone; this one also changes ${other.map((f) => f.filename).join(", ")}`]);
  }
  for (const f of listing) {
    if (f.status === "renamed") {
      report(f.filename, ["a listing can't be renamed: remove it and add the new name"]);
      continue;
    }
    if (!f.filename.endsWith(".json")) {
      report(f.filename, ["plugins/ holds only <name>.json listings"]);
      continue;
    }
    const existing = base.get(f.filename);
    if (f.status === "removed") {
      const ok = maintainer || (existing && existing.author.toLowerCase() === opener.toLowerCase());
      report(f.filename, ok ? [] : [`only ${existing?.author ?? "its author"} or a maintainer can delist it`], "delisted");
      continue;
    }
    const bytes = await raw(pr.head.repo.full_name, pr.head.sha, f.filename);
    if (!bytes) {
      report(f.filename, ["couldn't read it at the PR's head commit"]);
      continue;
    }
    await checkOne(f.filename, bytes.toString("utf8"), { base, opener, maintainer, existing, here: event.repository.full_name });
  }
}

const eventPath = process.env.GITHUB_EVENT_PATH;
const event = eventPath ? JSON.parse(await readFile(eventPath, "utf8")) : null;
if (event?.pull_request) {
  await fromPullRequest(event);
} else {
  let files = process.argv.slice(2);
  if (!files.length) files = (await readdir("plugins")).filter((n) => n.endsWith(".json")).map((n) => `plugins/${n}`);
  for (const file of files) await checkOne(file, await readFile(file, "utf8"), {});
}

const lines = ["## Listing check", ""];
for (const r of results) {
  lines.push(r.problems.length ? `❌ **${r.file}**` : `✅ **${r.file}**${r.note ? ` · ${r.note}` : ""}`);
  for (const p of r.problems) lines.push(`- ${p}`);
  lines.push("");
}
if (failed) lines.push("Fix these and push again; the check reruns on every push.");
const summary = lines.join("\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
process.exit(failed ? 1 : 0);
