// node --test scripts/author.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { authorProblems, checkEntry } from "./lib.mjs";

const entry = (author, repo = "monorepo-labs/dray-plugin-jira") => ({
  name: "jira", kind: "issues", description: "Issues.", author, repo, commit: "a".repeat(40),
});
const who = (more) => authorProblems({ opener: "ada", maintainer: false, writer: false, ...more });

test("monorepo-labs is for its own repos, listed by someone who can write here", () => {
  const ours = entry("monorepo-labs");
  assert.deepEqual([checkEntry(ours), who({ entry: ours, writer: true })], [[], []]);
  assert.match(who({ entry: ours })[0], /write access/);
  // Being a maintainer by association isn't write access.
  assert.match(who({ entry: ours, maintainer: true })[0], /write access/);
  for (const repo of ["ada/dray-plugin-jira", "monorepo-labs-x/jira"]) {
    for (const author of ["monorepo-labs", "Monorepo-Labs"]) assert.match(checkEntry(entry(author, repo))[0], /monorepo-labs repo/);
  }
});

test("only a listing of our own repo moves, and only to our name", () => {
  const move = (from, to, more) => who({ existing: from, entry: to, writer: true, ...more });
  assert.deepEqual(move(entry("yogesharc"), entry("monorepo-labs")), []);
  assert.match(move(entry("yogesharc"), entry("monorepo-labs"), { writer: false }).join(), /can't change/);
  assert.match(move(entry("bob", "bob/jira"), entry("monorepo-labs"))[0], /can't change/);
  assert.match(move(entry("monorepo-labs"), entry("ada"))[0], /can't change/);
});

test("everybody else lists under their own login", () => {
  assert.deepEqual(who({ entry: entry("Ada", "ada/jira") }), []);
  assert.match(who({ entry: entry("bob", "bob/jira") })[0], /opened by ada/);
  assert.match(who({ entry: entry("ada", "ada/jira"), existing: entry("bob", "ada/jira") })[0], /can't change/);
});
