# Dray plugins

The listing behind Dray's plugin marketplace: Settings › Sandboxes and Settings › Integrations in the app, [drayhq.com/plugins](https://drayhq.com/plugins), and `dray plugin add <name>`.

Each plugin lives in its author's own GitHub repo. This repo holds one small file per plugin saying where it is and which commit to install. There are two kinds, each with its format in Dray's docs: [sandbox providers](https://www.drayhq.com/docs/plugins/sandboxes) (`sandbox`) and [issue trackers](https://www.drayhq.com/docs/plugins/issue-trackers) (`issues`).

## Install one

```bash
dray plugin add cubicle
```

Dray shows who made it and its repo, and asks before installing: a plugin runs code on your machine. It installs the commit listed here, never the repo's latest.

## List yours

1. Put your plugin in a public GitHub repo, its manifest at the root (or in a folder you name with `path`). Test it with `dray plugin add <your repo's git URL>` first.
2. Fork this repo and add `plugins/<name>.json`:

   ```json
   {
     "name": "cubicle",
     "kind": "sandbox",
     "description": "Run tasks on Cubicle boxes.",
     "author": "your-github-login",
     "repo": "monorepo-labs/dray-plugin-cubicle",
     "commit": "c079a88c6508cbe655cf83fbd69bbaec79856595",
     "icon": "icon.svg"
   }
   ```

3. Open a PR. The listing check runs on it, then a maintainer reviews it. Once it is approved and the check passes, it merges itself, and the marketplace shows it within about ten minutes.

To ship a new version, open a PR changing `commit`. To delist, open one deleting your file.

## Fields

| Field | |
|---|---|
| `name` | What people type after `dray plugin add`. Must equal your manifest's `id` and the file's name: 2–32 lowercase letters and digits, starting with a letter. First come, first served. |
| `kind` | Your manifest's `kind`: `sandbox` or `issues`. |
| `description` | One line, up to 100 characters. Say what it does, not that it is great. |
| `author` | Your GitHub login. It must be the login opening the PR. `monorepo-labs` is for plugins in that org's own repos, listed by someone with write access here. |
| `repo` | The public repo holding the plugin, `owner/name`. |
| `commit` | The full 40-character sha to install. Never a branch or tag: those can move after review. |
| `path` | Optional. The folder holding the manifest, where it isn't the repo's root. |
| `icon` | Optional. An `.svg` or `.png` in the plugin's folder, under 100 KB, square. |

The marketplace's title and version come from your manifest's `name` and `version` at that commit. [schema/entry.schema.json](schema/entry.schema.json) has the same rules for your editor.

## What the check looks at

- The PR changes only `plugins/<name>.json` files.
- Each file is valid JSON with the fields above and nothing else.
- `author` is the PR's author and a real GitHub account, or `monorepo-labs` for a repo of that org's when the PR's author has write access to this repo.
- `repo` exists and is public, and `commit` is in it.
- The manifest at that commit is one Dray accepts: protocol, kind, id, name and run line, then a sandbox's image and sizes or a tracker's fields and scopes, as Dray checks them at install. Its `id` equals `name`.
- The name and repo aren't listed already, and an existing listing keeps its author. One for a `monorepo-labs` repo may move to `monorepo-labs`, under the same rule.
- `icon`, when given, is in the folder and small enough.

Run it before opening the PR:

```bash
node scripts/validate.mjs plugins/<name>.json
```

The check reads your listing as data and never runs your plugin. The review is where a person looks at the code.

## How it is served

On every merge, and once a day, [publish.yml](.github/workflows/publish.yml) builds `index.json` from `plugins/` and publishes it to GitHub Pages: <https://monorepo-labs.github.io/dray-plugins/index.json>. The app, the site and the CLI read that one file.

Each listed commit is packed into a `.tar.gz` of the plugin's folder and attached to this repo's release for that plugin (tag `plugin-<name>`), one file per commit ([release.mjs](scripts/release.mjs)). The index carries its URL (`archive`) and SHA-256 (`sha256`), and Dray installs that file, refusing one whose hash doesn't match. `installs` is GitHub's download count summed over the plugin's files, refreshed by the daily run.

`node scripts/build-index.mjs --local` packs the files into `_site/files/` instead, touching no release, for a Dray pointed at that index with `DRAY_PLUGINS_INDEX=_site/index.json`.
