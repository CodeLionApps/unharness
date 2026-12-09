# Changelog

All notable changes to Unharness are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.2] - 2026-12-09

### Fixed

- `sync` (and `sync --rebuild`) reads every Claude Code and Codex directory it knows: each `sources` path that has
  session logs, `CLAUDE_CONFIG_DIR`/`CODEX_HOME`, and `~/.claude`/`~/.codex`, each directory once even when two paths
  lead to it. Before, it read only the one directory of its environment, so a `sync --rebuild` run from a shell without
  `CLAUDE_CONFIG_DIR` dropped every run of the other accounts. Each session is still routed by the directory it was
  read from. User skills and the setup fingerprint (user instructions, skills, settings, MCP servers) come from that
  directory too, and the MCP servers of a `CLAUDE_CONFIG_DIR` account are read from its own `.claude.json`.
  `UNHARNESS_CLAUDE_DIR`/`UNHARNESS_CODEX_DIR` still name the only directory to read.
- A worktree deleted before Unharness ever saw it takes the repository of the checkouts next to it (existing, or
  remembered from earlier syncs), if they all belong to one repository, instead of its directory name. This covers
  tools that put worktrees under their own directory, one directory per repository. A directory next to checkouts of
  several repositories, or next to a directory that is not a repository, is still named after itself. Runs already
  imported with a directory name get the repository after `unharness sync --rebuild`.

## [0.4.1] - 2026-12-09

### Fixed

- A run in a git worktree is attributed to its repository, not to the worktree's directory (e.g. `t-1a2b3c4d` from
  tools that put worktrees under their own directory). A repository without an `origin` remote is named after its main
  checkout. A worktree deleted before `sync` or `sync --rebuild` keeps the repository it had while it existed:
  Unharness remembers the repository of each checkout directory it has seen (by a hash of the path, in `state.sqlite`),
  a run re-imported after its checkout was deleted keeps the repository it was imported with, and a deleted directory
  inside a repository (e.g. a worktree under `.claude/worktrees`) takes that repository's name. A worktree deleted
  before Unharness ever saw it still shows its directory name. Runs already imported with a directory name get the
  repository after `unharness sync --rebuild` only if Unharness saw their checkout before; upgrade every install
  (including the one the sync hooks run), since older versions refuse `state.sqlite` after this schema change.

## [0.4.0] - 2026-12-09

### Added

- Claude Code: a skill whose `SKILL.md` the agent read itself (`Read`, or `cat`/`head`/`sed -n`… in Bash; writes, edits and grep do not count) counts in SKILLS, once per run
  and only when the Skill tool did not load it, the way Codex runs already counted. Covers skills outside the
  session's `.claude/skills`, e.g. those of a subdirectory of a monorepo.

### Changed

- A resumed session (`<id>`, `<id>#1`, …) is one run in `runs`, `run <id>`, the dashboard, `report` and
  `compare`: cost, tokens, tools, skills, subagents and checks of all its segments together, with a SEGMENTS table.
  `run <id>#n` (`<id>#0` for the first) shows one segment; `runs --session`, `compare --by setup`, setup history
  and `export` keep segments, since the setup can change between resumes.

## [0.3.0] - 2026-11-25

### Added

- `sources` in `config.json` routes sessions by the directory their log was read from (`CLAUDE_CONFIG_DIR`,
  `CODEX_HOME`), so all sessions of one agent account land in one profile without a route per repository.
  A repository's `.unharness.json` still wins; `routes` and `default` apply when no source matches.

## [0.2.0] - 2026-11-25

### Added

- `unharness runs --json` prints the runs as JSON for scripts and other tools.
- `unharness runs --session <id>` lists a run with all its resumes (`<id>#n`); without `-p` it finds the profile
  the session was routed to.

### Changed

- Claude Code sessions are read from `$CLAUDE_CONFIG_DIR` when it is set (`UNHARNESS_CLAUDE_DIR` still wins), so
  the sync hook of a Claude Code profile with its own config directory imports that profile's sessions.

## [0.1.2] - 2026-11-03

### Changed

- The setup fingerprint table on the run page is collapsed by default behind a "N components" toggle, since it can
  list dozens of components.

## [0.1.1] - 2026-11-03

### Changed

- Releases are now published from GitHub Actions with npm trusted publishing, so every version on npm carries a
  provenance attestation linking it to its source commit.
- The release workflow skips `npm publish` when the version is already on npm, so a re-run still creates the
  GitHub Release.

## [0.1.0] - 2026-11-03

First public release.

### Added

- Session import for **Claude Code** (`~/.claude/projects`, including subagents) and **Codex**
  (`~/.codex/sessions`), plus a local OTLP/HTTP collector (`unharness collect`) that receives traces from **eve**.
- Metadata-only storage in a local SQLite database: tokens, cache reads and writes, tool calls and errors,
  skills, subagents, compactions, and files touched (as repository-relative paths). Prompts, responses, tool
  arguments and results, shell commands, file contents and absolute paths are never stored; a privacy canary
  test guards this.
- Cost per run at pay-as-you-go API prices, from LiteLLM's model price table (refreshed at most weekly, with a
  bundled offline snapshot and local overrides). `sync --reprice` recomputes costs after a price change.
- Check classification: recognised test, lint, format, typecheck and build commands (including package.json
  scripts) are recorded with pass or fail, so you can see whether a run ended green. Custom rules via `config.json`.
- Setup fingerprint: names and content hashes of your agent configuration (`CLAUDE.md` / `AGENTS.md`, rules,
  skills, agents, hooks, settings, MCP servers, model), so runs can be compared before and after a change.
- CLI: `runs`, `run`, `report`, `compare --by harness|setup|tag|model`, `tag` for experiments, and
  `export --format json|csv`.
- Dashboard (`unharness dashboard`): overview, runs, run detail, compare, and setup history pages. It runs in
  the background on `127.0.0.1:4319`, is reused when already running, rejects foreign `Host` headers, and stops
  with `--stop`. The npm package ships a prebuilt dashboard, so it needs no build step after install.
- Profiles: separate databases for separate worlds (for example work and private), with routing by path or a
  per-repository `.unharness.json`, and a profile switcher in the dashboard.
- `unharness setup`: detects installed agents, installs hooks that sync when a session ends, configures
  profiles, and installs the `unharness` and `summarize-run` skills for Claude Code and Codex.
  `setup --uninstall` removes the hooks again.
- Once-a-day update notice for interactive use (skipped in CI and with `UNHARNESS_NO_UPDATE_CHECK=1`).
