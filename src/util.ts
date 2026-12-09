import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { hostname, userInfo, homedir } from 'node:os';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { ToolKind } from './types.ts';

export const OUTSIDE_REPO = '<outside-repo>';

export const home = () => process.env.UNHARNESS_HOME ?? path.join(homedir(), '.unharness');

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

// ponytail: chars/4 heuristic, swap for a real tokenizer if v2 token breakdown needs precision
export const estimateTokens = (s: unknown): number => {
  if (s == null) return 0;
  const str = typeof s === 'string' ? s : JSON.stringify(s);
  return Math.ceil(str.length / 4);
};

export const machineId = () => sha256(hostname()).slice(0, 16);
export const currentUser = () => process.env.UNHARNESS_USER ?? userInfo().username;

type RepoInfo = { root: string | null; name: string | null; guess?: boolean };
const repoCache = new Map<string, RepoInfo>();

// Repo names seen while their checkout existed, by sha256 of the directory (no absolute paths are stored). sync keeps
// them in state.sqlite, so a session whose worktree was deleted before sync (or `sync --rebuild`) keeps its repo.
// Also `<sha256(parent)>/<name>` -> name per checkout, so a deleted dir can look up the repos of its siblings.
export const knownRepos = new Map<string, string>();
const remember = (dir: string, name: string) => {
  knownRepos.set(sha256(dir), name);
  knownRepos.set(`${sha256(path.dirname(dir))}/${name}`, name);
};
export function rememberRepo(dir: string, name: string) {
  remember(dir, name);
  repoCache.clear(); // a cached guess for this dir (or below) is stale now
  siblingCache.clear();
}

// The one repo of the checkouts in `parent` (existing dirs and ones remembered there), else null. For tools that put
// each task's worktree of a repo under their own directory and delete it when the task ends. Any non-repo dir or a
// second repo there means no answer. shortcut: looks at the first 50 entries only, enough to tell a per-repo dir.
const siblingCache = new Map<string, string | null>();
function siblingRepo(parent: string): string | null {
  if (!siblingCache.has(parent)) {
    const prefix = `${sha256(parent)}/`;
    const names = new Set([...knownRepos.keys()].filter((k) => k.startsWith(prefix)).map((k) => knownRepos.get(k)!));
    let dirs: string[] = [];
    try { dirs = readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name); } catch { /* unreadable */ }
    for (const d of dirs.slice(0, 50)) {
      if (names.size > 1) break;
      names.add(repoInfo(path.join(parent, d)).name ?? '\0'); // a non-repo dir counts as another repo
    }
    siblingCache.set(parent, names.size === 1 && !names.has('\0') ? [...names][0] : null);
  }
  return siblingCache.get(parent)!;
}

// Main checkout of a linked git worktree (e.g. ~/.codex/worktrees/81b2/demo-repo -> ~/Code/demo-repo), else null.
// Only works while the worktree still exists.
// ponytail: git returns a realpath, so a route through a symlinked dir won't match the main checkout.
const mainCache = new Map<string, string | null>();
export function mainCheckout(root: string): string | null {
  if (!mainCache.has(root)) {
    let main: string | null = null;
    try {
      const common = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (path.basename(common) === '.git' && path.dirname(common) !== root) main = path.dirname(common);
    } catch { /* not a repo / gone */ }
    mainCache.set(root, main);
  }
  return mainCache.get(root)!;
}

// Repo root + name for a cwd. Name from origin remote, falling back to the dir name of the main checkout (a linked
// worktree is named after the repo, not its own dir). `guess`: the cwd is gone and nothing better was known.
export function repoInfo(cwd: string | null): RepoInfo {
  if (!cwd) return { root: null, name: null };
  const hit = repoCache.get(cwd);
  if (hit) return hit;
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
    } catch {
      return null;
    }
  };
  const root = git('rev-parse', '--show-toplevel');
  let info: RepoInfo;
  if (root) {
    const remote = git('remote', 'get-url', 'origin');
    const name = remote ? remote.replace(/\.git$/, '').split(/[/:]/).pop()! : path.basename(mainCheckout(root) ?? root);
    info = { root, name: name || null };
    if (info.name) remember(root, info.name);
  } else if (existsSync(cwd)) {
    info = { root: null, name: null }; // an existing non-git dir (e.g. ~) is not a repo: every path counts as outside
  } else {
    // Gone (deleted worktree / temp checkout): the deepest dir above it whose repo was seen while it existed, else an
    // existing parent inside a repo (a worktree dir kept inside the repo), else the one repo of the checkouts next to
    // it in its nearest existing parent (its dir there is the root), else treat the cwd as a repo root named after
    // itself. The last two are guesses. ponytail: they can't tell a deleted non-repo dir from a deleted repo.
    let up = cwd;
    while (!knownRepos.has(sha256(up)) && path.dirname(up) !== up) up = path.dirname(up);
    let parent = path.dirname(cwd);
    while (!existsSync(parent)) parent = path.dirname(parent);
    const known = knownRepos.get(sha256(up)), above = known ? null : repoInfo(parent).name;
    const sibling = known || above ? null : siblingRepo(parent);
    info = known ? { root: up, name: known } : above ? { root: cwd, name: above }
      : sibling ? { root: path.join(parent, path.relative(parent, cwd).split(path.sep)[0]), name: sibling, guess: true }
      : { root: cwd, name: path.basename(cwd) || null, guess: true };
  }
  repoCache.set(cwd, info);
  return info;
}

export function repoRelative(p: string | null | undefined, root: string | null, cwd?: string | null): string {
  if (!p || !root) return OUTSIDE_REPO;
  const abs = path.resolve(cwd ?? root, p);
  const rel = path.relative(root, abs);
  return rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? OUTSIDE_REPO : rel;
}

// Server names may contain underscores (mcp__claude_ai_Linear__get_issue): split on the LAST `__`.
export function mcpServer(toolName: string): string | null {
  const m = /^mcp__(.+)__/.exec(toolName);
  return m ? m[1] : null;
}

const KIND: Record<string, ToolKind> = {
  read: 'read', notebookread: 'read', view: 'read', view_image: 'read', read_file: 'read',
  edit: 'edit', write: 'edit', multiedit: 'edit', notebookedit: 'edit', apply_patch: 'edit', write_file: 'edit',
  bash: 'bash', shell: 'bash', shell_command: 'bash', exec_command: 'bash', local_shell: 'bash', container_exec: 'bash', bashoutput: 'bash', write_stdin: 'bash',
  glob: 'search', grep: 'search', ls: 'search', toolsearch: 'search', list_dir: 'search', grep_files: 'search',
  webfetch: 'web', websearch: 'web', web_search: 'web', web_fetch: 'web',
  task: 'task', agent: 'task', spawn_agent: 'task',
};

export function toolKind(name: string): ToolKind {
  if (name.startsWith('mcp__')) return 'mcp';
  return KIND[name.toLowerCase()] ?? 'other';
}

export const iso = (v: string | number | Date) => new Date(v).toISOString();

// '7d' | '24h' | '90d' -> ms
export function parseDuration(s: string): number {
  const m = /^(\d+)([hdw])$/.exec(s);
  if (!m) throw new Error(`bad duration: ${s} (use e.g. 24h, 7d, 4w)`);
  return Number(m[1]) * { h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2] as 'h' | 'd' | 'w'];
}

// Sum of [start,end] interval union in ms (parallel tool calls overlap).
export function unionMs(intervals: [number, number][]): number {
  const iv = intervals.filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0]);
  let total = 0, curA = -Infinity, curB = -Infinity;
  for (const [a, b] of iv) {
    if (a > curB) { if (curB > curA) total += curB - curA; curA = a; curB = b; }
    else curB = Math.max(curB, b);
  }
  if (curB > curA) total += curB - curA;
  return total;
}

// Wall time across event timestamps, not counting gaps longer than idleMs (user away).
export function activeMs(timestamps: number[], idleMs = 5 * 60_000): number {
  const t = [...timestamps].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < t.length; i++) { const d = t[i] - t[i - 1]; if (d <= idleMs) total += d; }
  return total;
}
