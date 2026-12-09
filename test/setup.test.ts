import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(tmpdir(), 'unharness-setup-'));
const fixtures = path.join(import.meta.dirname, 'fixtures');
process.env.UNHARNESS_HOME = path.join(tmp, 'home');
process.env.UNHARNESS_CLAUDE_DIR = path.join(fixtures, 'claude-code');
process.env.UNHARNESS_CODEX_DIR = path.join(fixtures, 'codex', 'sessions');

const { addHook, removeHook, hasHook, hookWarnings, updateSkills } = await import('../src/setup.ts');
const { routeFor, dbFile, saveConfig } = await import('../src/profiles.ts');
const { openDb } = await import('../src/db.ts');

test('hooks: add/remove only touch our entry', () => {
  const theirs = { model: 'x', hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'say bye' }] }], Stop: [{ hooks: [{ type: 'command', command: 'beep' }] }] } };
  const added = addHook(theirs, 'SessionEnd', 'node unharness sync & # unharness-hook');
  assert.ok(hasHook(added, 'SessionEnd'));
  assert.equal(added.hooks!.SessionEnd.length, 2);
  assert.equal(addHook(added, 'SessionEnd', 'node unharness sync & # unharness-hook').hooks!.SessionEnd.length, 2); // idempotent
  assert.deepEqual(removeHook(added, 'SessionEnd'), theirs);
  assert.deepEqual(removeHook(addHook({}, 'SessionEnd', '# unharness-hook'), 'SessionEnd'), {});
});

// Runs fn with Claude Code's directory pointed at a fresh temp dir (Codex's stays on the fixtures, which have neither).
function withClaudeDir(fn: (dir: string) => void) {
  const prev = process.env.UNHARNESS_CLAUDE_DIR;
  process.env.UNHARNESS_CLAUDE_DIR = mkdtempSync(path.join(tmp, 'claude-'));
  try { fn(process.env.UNHARNESS_CLAUDE_DIR); } finally { process.env.UNHARNESS_CLAUDE_DIR = prev; }
}

test('hooks: warns when the hook points at a missing node or CLI', () => withClaudeDir((dir) => {
  const write = (cmd: string) => writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(addHook({}, 'SessionEnd', cmd)));
  write(`${process.execPath} --disable-warning=ExperimentalWarning ${import.meta.filename} sync >/dev/null 2>&1 & # unharness-hook`);
  assert.deepEqual(hookWarnings(), []);
  write(`/gone/node --disable-warning=ExperimentalWarning ${import.meta.filename} sync >/dev/null 2>&1 & # unharness-hook`);
  assert.deepEqual(hookWarnings(), ['Claude Code hook points at a missing node (/gone/node); run `unharness setup` to fix']);
  write(`${process.execPath} /moved/unharness.js sync >/dev/null 2>&1 & # unharness-hook`);
  assert.match(hookWarnings()[0], /missing CLI \(\/moved\/unharness\.js\)/);
}));

test('skills: sync refreshes stale installed copies, never installs new ones', () => withClaudeDir((dir) => {
  const md = (s: string) => path.join(dir, 'skills', s, 'SKILL.md');
  mkdirSync(path.dirname(md('unharness')), { recursive: true });
  writeFileSync(md('unharness'), '---\nname: unharness\ndescription: old\n---\nold');
  mkdirSync(path.dirname(md('summarize-run')), { recursive: true });
  writeFileSync(md('summarize-run'), '---\nname: someone-elses\n---\nmine'); // same dir name, not our skill
  updateSkills();
  assert.equal(readFileSync(md('unharness'), 'utf8'), readFileSync(path.join(import.meta.dirname, '..', 'skills', 'unharness', 'SKILL.md'), 'utf8'));
  assert.equal(readFileSync(md('summarize-run'), 'utf8'), '---\nname: someone-elses\n---\nmine');

  const fresh = mkdtempSync(path.join(tmp, 'claude-')); // nothing installed: nothing appears
  process.env.UNHARNESS_CLAUDE_DIR = fresh;
  updateSkills();
  assert.equal(existsSync(path.join(fresh, 'skills')), false);
}));

test('db: refuses a database from a newer Unharness', () => {
  const f = path.join(tmp, 'newer', 'db.sqlite');
  openDb(f).exec('PRAGMA user_version = 99');
  assert.throws(() => openDb(f), /created by a newer Unharness \(schema v99; this version supports v\d+\)/);
});

test('routing: repo marker > longest route > default', () => {
  const repo = path.join(tmp, 'code', 'private', 'secret-repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const c = {
    profiles: { work: { home: path.join(tmp, 'work') }, private: { home: path.join(tmp, 'private') } },
    routes: [{ path: path.join(tmp, 'code'), profile: 'work' }, { path: path.join(tmp, 'code', 'private'), profile: 'private' }],
    default: null,
  };
  assert.equal(routeFor(path.join(tmp, 'code', 'x'), c), 'work');
  assert.equal(routeFor(repo, c), 'private');
  assert.equal(routeFor('/somewhere/else', c), null);
  assert.equal(routeFor(null, c), null);
  writeFileSync(path.join(repo, '.unharness.json'), JSON.stringify({ profile: 'work' }));
  assert.equal(routeFor(repo, c), 'work');
  writeFileSync(path.join(repo, '.unharness.json'), JSON.stringify({ profile: null }));
  assert.equal(routeFor(repo, c), null);
  assert.equal(routeFor('/x', {}), 'default'); // no profiles: everything goes to the single implicit db
  assert.equal(dbFile('private', c), path.join(tmp, 'private', 'db.sqlite'));
});

test('routing: a worktree outside the routes follows its main checkout', () => {
  const base = realpathSync(tmp); // git reports realpaths (macOS: /var -> /private/var)
  const main = path.join(base, 'wt-code', 'work-repo'), wt = path.join(base, 'elsewhere', 'wt');
  mkdirSync(main, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '-q', wt);
  const c = { profiles: { work: { home: 'w' }, private: { home: 'p' } }, routes: [{ path: path.join(base, 'wt-code'), profile: 'work' }], default: 'private' };
  assert.equal(routeFor(wt, c), 'work');
  assert.equal(routeFor(path.join(base, 'elsewhere'), c), 'private');
  writeFileSync(path.join(main, '.unharness.json'), JSON.stringify({ profile: 'private' })); // untracked: only in main
  assert.equal(routeFor(wt, c), 'private');
});

test('repo name: a worktree is named after its repo, also once deleted (remembered across syncs)', async () => {
  const { repoInfo, knownRepos } = await import('../src/util.ts');
  const { loadKnownRepos, saveKnownRepos, keepRepo } = await import('../src/db.ts');
  const base = path.join(realpathSync(tmp), 'repo-names');
  const main = path.join(base, 'code', 'app'), wt = path.join(base, 'tool-worktrees', 'app', 't-1');
  mkdirSync(main, { recursive: true });
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git(main, 'init', '-q');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(main, 'worktree', 'add', '-q', wt);
  mkdirSync(path.join(wt, 'pkg'));
  // no remote: the main checkout's dir name, not the worktree's
  assert.deepEqual(repoInfo(wt), { root: wt, name: 'app' });
  assert.equal(repoInfo(path.join(wt, 'pkg')).name, 'app');
  const state = openDb(path.join(base, 'state.sqlite'));
  saveKnownRepos(state);
  git(main, 'worktree', 'remove', '--force', wt);
  knownRepos.clear();
  loadKnownRepos(state); // a later sync, worktree gone
  assert.deepEqual(repoInfo(path.join(wt, 'pkg', 'gone')), { root: wt, name: 'app' }); // never resolved before: memory by ancestor
  // a worktree dir inside the repo (e.g. .claude/worktrees/x), deleted and never seen: its parent is still in the repo
  assert.deepEqual(repoInfo(path.join(main, '.claude', 'worktrees', 'x')), { root: path.join(main, '.claude', 'worktrees', 'x'), name: 'app' });
  // nothing known: the dir name is only a guess
  const lost = path.join(base, 'tool-worktrees', 'app', 't-2');
  assert.deepEqual(repoInfo(lost), { root: lost, name: 't-2', guess: true });

  // a guessed run keeps the repo it had (e.g. before `sync --rebuild`); its sibling and subdir runs follow
  const bundle = (cwd: string, repo: string | null) => ({ cwd, run: { repo } }) as any;
  const a = bundle(lost, 't-2'), b = bundle(lost, 't-2'), sub = bundle(path.join(lost, 'apps', 'web'), 'web');
  sub.run.repo = repoInfo(sub.cwd).name; // parsed before t-2 was remembered
  keepRepo(a, 'app');
  keepRepo(b, null);
  keepRepo(sub, undefined);
  assert.deepEqual([a.run.repo, b.run.repo, sub.run.repo], ['app', 'app', 'app']);
  const other = bundle(path.join(base, 'elsewhere'), 'elsewhere');
  keepRepo(other, 'elsewhere'); // prev was the same guess: nothing to keep
  assert.equal(other.run.repo, 'elsewhere');
  const live = bundle(main, 'app');
  keepRepo(live, 'old-name'); // an existing checkout is resolved, never overridden
  assert.equal(live.run.repo, 'app');
});

test('routing: sources (where the log was read from) beat routes, lose to the repo marker', () => {
  const repo = path.join(tmp, 'src-routing', 'code', 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const acct = path.join(tmp, 'src-routing', 'claude-work');
  const c = {
    profiles: { work: { home: 'w' }, private: { home: 'p' } },
    sources: [{ path: acct, profile: 'work' }],
    routes: [{ path: path.join(tmp, 'src-routing', 'code'), profile: 'private' }],
    default: 'private',
  };
  const log = path.join(acct, 'projects', 'x', 's.jsonl');
  assert.equal(routeFor(repo, c, log), 'work');
  assert.equal(routeFor(null, c, log), 'work'); // no cwd still routes by account
  assert.equal(routeFor(repo, c, path.join(tmp, 'other', 's.jsonl')), 'private');
  assert.equal(routeFor(repo, c), 'private');
  writeFileSync(path.join(repo, '.unharness.json'), JSON.stringify({ profile: null }));
  assert.equal(routeFor(repo, c, log), null);
});

test('sync routes each session to its profile; --rebuild re-routes and keeps tags and repos', async () => {
  const { main } = await import('../src/cli.ts');
  const count = (p: string) => (openDb(dbFile(p)).prepare("SELECT count(*) n FROM run WHERE harness = 'claude-code'").get() as { n: number }).n;
  // claude-code fixtures work in /nonexistent/unharness-fixture/demo-repo; codex fixtures elsewhere
  saveConfig({
    profiles: { work: { home: path.join(tmp, 'w') }, private: { home: path.join(tmp, 'p') } },
    routes: [{ path: '/nonexistent/unharness-fixture', profile: 'private' }], default: 'work',
  });
  const log = console.log;
  console.log = () => {};
  try {
    await main(['sync']);
    assert.ok(count('private') > 0);
    assert.equal(count('work'), 0);
    const id = (openDb(dbFile('private')).prepare("SELECT id FROM run WHERE harness = 'claude-code' LIMIT 1").get() as { id: string }).id;
    openDb(dbFile('private')).prepare('INSERT INTO run_tag VALUES (?, ?)').run(id, 'exp:moved');
    // as if imported while its (now deleted) checkout existed: the fixture cwd is gone, so re-import can only guess
    openDb(dbFile('private')).prepare('UPDATE run SET repo = ? WHERE id = ?').run('real-repo', id);

    saveConfig({ profiles: { work: { home: path.join(tmp, 'w') }, private: { home: path.join(tmp, 'p') } }, routes: [], default: 'work' });
    await main(['sync', '--rebuild', '--yes']);
    assert.ok(existsSync(dbFile('work') + '.bak'));
    assert.equal(count('private'), 0);
    assert.ok(count('work') > 0);
    assert.ok(openDb(dbFile('work')).prepare('SELECT 1 FROM run_tag WHERE run_id = ? AND tag = ?').get(id, 'exp:moved'));
    const repos = openDb(dbFile('work')).prepare("SELECT DISTINCT repo FROM run WHERE harness = 'claude-code'").all() as { repo: string }[];
    assert.deepEqual(repos.map((r) => r.repo), ['real-repo']); // kept, and its dir remembered for the other runs there
  } finally {
    console.log = log;
  }
});
