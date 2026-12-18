import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from '../../src/aks/api.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-workflow-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'workflow-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  return { root, home, aksHome, project, env, run, json, init, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('claude-mem migration maps cwd/worktree/name, imports prompts, remaps legacy turns, is idempotent and dry-run safe', () => {
  const s = sandbox();
  try {
    s.init();
    const work = path.join(s.root, 'work');
    const wooDir = path.join(work, 'woo2iiko');
    const talDir = path.join(work, 'talasus');
    const newDir = path.join(work, 'newapp');
    const nestedCwd = path.join(wooDir, 'wp-content', 'plugins', 'woo2iiko');
    const worktreeCwd = path.join(s.root, 'worktrees', '1e1b', 'woo2iiko');
    for (const dir of [wooDir, talDir, newDir, nestedCwd, worktreeCwd]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(wooDir, 'package.json'), '{"name":"woo2iiko"}');
    fs.writeFileSync(path.join(talDir, 'package.json'), '{"name":"talasus"}');
    fs.writeFileSync(path.join(newDir, 'package.json'), '{"name":"newapp"}');
    const woo = s.json(['project', 'init', '--code', 'WOO', '--migrate-docs', 'none'], { cwd: wooDir });
    const tal = s.json(['project', 'init', '--code', 'TAL', '--migrate-docs', 'none'], { cwd: talDir });

    const cmDbPath = path.join(s.home, '.claude-mem', 'claude-mem.db');
    fs.mkdirSync(path.dirname(cmDbPath), { recursive: true });
    const cm = new DatabaseSync(cmDbPath);
    cm.exec(`
      CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, title TEXT, subtitle TEXT, facts TEXT, narrative TEXT, text TEXT, created_at_epoch INTEGER);
      CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, request TEXT, investigated TEXT, learned TEXT, completed TEXT, next_steps TEXT, notes TEXT, created_at_epoch INTEGER);
      CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, content_session_id TEXT, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
      CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER, completed_at_epoch INTEGER, custom_title TEXT, observed_model TEXT, cwd TEXT);
    `);
    const addSession = cm.prepare('INSERT INTO sdk_sessions(id, content_session_id, memory_session_id, project, user_prompt, started_at_epoch, completed_at_epoch, custom_title, observed_model, cwd) VALUES(?,?,?,?,?,?,?,?,?,?)');
    addSession.run(1, 'c1', 'm1', 'woo2iiko', 'Nested work', 1000, 2000, 'Nested session', 'model-x', nestedCwd);
    addSession.run(2, 'c2', 'm2', 'woo2iiko', 'Worktree work', 3000, 4000, null, 'model-y', worktreeCwd);
    addSession.run(3, 'c3', 'm3', 'talasus', 'Name fallback', 5000, 6000, null, null, null);
    addSession.run(4, 'c4', 'm4', 'newapp', 'New folder', 6000, 7000, null, null, newDir);
    addSession.run(5, 'c5', 'm5', 'ghost', 'Ghost work', 7000, 8000, null, null, '/nonexistent/ghost');
    const addObs = cm.prepare('INSERT INTO observations(id, memory_session_id, project, title, narrative, created_at_epoch) VALUES(?,?,?,?,?,?)');
    addObs.run(1, 'm1', 'woo2iiko', 'Existing nested obs', 'already imported', 1100);
    addObs.run(2, 'm2', 'woo2iiko', 'Worktree obs', 'worktree detail', 3100);
    addObs.run(3, 'm3', 'talasus/talasus-wh-queue', 'Name fallback obs', 'nested name', 5100);
    addObs.run(4, 'm4', 'newapp', 'New folder obs', 'folder exists', 6100);
    addObs.run(5, 'm5', 'ghost', 'Ghost obs', 'unknown path', 7100);
    cm.prepare('INSERT INTO session_summaries(id, memory_session_id, project, request, learned, created_at_epoch) VALUES(?,?,?,?,?,?)')
      .run(1, 'm1', 'woo2iiko', 'Summarize nested', 'Nested summary works', 1200);
    cm.prepare('INSERT INTO user_prompts(id, session_db_id, content_session_id, prompt_number, prompt_text, created_at_epoch) VALUES(?,?,?,?,?,?)')
      .run(1, 2, 'c2', 1, 'Please fix worktree behavior', 3200);
    cm.close();

    const historyDb = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      historyDb.prepare("INSERT INTO sessions(id, agent, project_id, title, created_at) VALUES('cm:woo2iiko','claude-mem','legacy_woo2iiko','claude-mem: woo2iiko', 1)").run();
      historyDb.prepare("INSERT INTO turns(session_id, agent, project_id, role, text, ts, source_path, hash) VALUES('cm:woo2iiko','claude-mem','legacy_woo2iiko','observation','Existing nested obs',1100,?, 'seed-obs-1')")
        .run(`${cmDbPath}#observation:1`);
    } finally { historyDb.close(); }

    const dry = s.json(['import', 'claude-mem', '--dry-run']);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, false);
    const entry = (projectName, cwd) => dry.map.find((item) => item.project === projectName && (item.cwd ?? null) === (cwd ?? null));
    assert.equal(entry('woo2iiko', fs.realpathSync(nestedCwd)).action, 'existing');
    assert.equal(entry('woo2iiko', fs.realpathSync(nestedCwd)).projectId, woo.project.id);
    assert.equal(entry('woo2iiko', fs.realpathSync(worktreeCwd)).action, 'worktree');
    assert.equal(entry('woo2iiko', fs.realpathSync(worktreeCwd)).projectId, woo.project.id);
    assert.equal(entry('talasus/talasus-wh-queue', null).action, 'name');
    assert.equal(entry('talasus/talasus-wh-queue', null).projectId, tal.project.id);
    assert.equal(entry('newapp', fs.realpathSync(newDir)).action, 'create');
    assert.match(entry('newapp', fs.realpathSync(newDir)).projectId, /^p_/);
    assert.equal(entry('ghost', '/nonexistent/ghost').legacy, true);
    assert.equal(entry('ghost', '/nonexistent/ghost').projectId, 'legacy_ghost');
    assert.ok(dry.unresolved.some((item) => item.projectId === 'legacy_ghost'));
    assert.equal(dry.counts.observations, 5);
    assert.equal(dry.counts.summaries, 1);
    assert.equal(dry.counts.prompts, 1);
    assert.equal(dry.counts.remapTurns, 1);

    let check = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    try {
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM projects WHERE id = 'legacy_ghost'").get().c, 0, 'dry-run must not create projects');
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM projects WHERE path = ?").get(fs.realpathSync(newDir)).c, 0, 'dry-run must not register newapp');
    } finally { check.close(); }
    check = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      assert.equal(check.prepare("SELECT project_id FROM turns WHERE hash = 'seed-obs-1'").get().project_id, 'legacy_woo2iiko');
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM turns WHERE role = 'user' AND agent = 'claude-mem'").get().c, 0);
    } finally { check.close(); }

    const applied = s.json(['import', 'claude-mem', '--apply']);
    assert.equal(applied.applied, true);
    assert.equal(applied.result.remapped, 1);
    assert.equal(applied.counts.inserted.observations, 4, 'existing observation 1 must not be duplicated');
    assert.equal(applied.counts.inserted.summaries, 1);
    assert.equal(applied.counts.inserted.prompts, 1);
    assert.ok(applied.backup?.report?.some((item) => item.action === 'created'));

    check = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    try {
      const newProject = check.prepare('SELECT * FROM projects WHERE path = ?').get(fs.realpathSync(newDir));
      assert.ok(newProject, 'existing folder without project must be registered');
      assert.equal(newProject.code, null);
      assert.equal(newProject.name, 'newapp');
      assert.ok(check.prepare("SELECT * FROM projects WHERE id = 'legacy_ghost'").get());
      assert.equal(check.prepare("SELECT v FROM meta WHERE k = 'claudeMem.migration'").get().v !== null, true);
    } finally { check.close(); }
    check = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      const seeded = check.prepare("SELECT * FROM turns WHERE hash = 'seed-obs-1'").get();
      assert.equal(seeded.project_id, woo.project.id, 'existing legacy turn must be remapped to canonical project');
      assert.equal(seeded.session_id, 'cm:woo2iiko', 'existing cm:<slug> session compatibility is preserved');
      const worktreeTurn = check.prepare("SELECT * FROM turns WHERE source_path = ?").get(`${cmDbPath}#observation:2`);
      assert.equal(worktreeTurn.project_id, woo.project.id);
      assert.equal(worktreeTurn.session_id, 'cm:m2');
      const promptTurn = check.prepare("SELECT * FROM turns WHERE source_path = ?").get(`${cmDbPath}#prompt:1`);
      assert.equal(promptTurn.role, 'user');
      assert.equal(promptTurn.project_id, woo.project.id);
      assert.equal(promptTurn.session_id, 'cm:m2');
      assert.match(promptTurn.text, /worktree behavior/);
      const session = check.prepare("SELECT * FROM sessions WHERE id = 'cm:m2'").get();
      assert.equal(session.cwd, fs.realpathSync(worktreeCwd));
      assert.equal(session.model, 'model-y');
      assert.equal(session.started_at, 3000);
      assert.equal(session.ended_at, 4000);
      assert.equal(session.project_id, woo.project.id);
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM turns WHERE agent = 'claude-mem'").get().c, 7);
      assert.equal(check.prepare("SELECT v FROM meta WHERE k = 'claudeMem.migration'").get().v !== null, true);
    } finally { check.close(); }

    const again = s.json(['import', 'claude-mem', '--apply']);
    assert.equal(again.applied, true);
    assert.equal(again.counts.inserted.observations, 0);
    assert.equal(again.counts.inserted.summaries, 0);
    assert.equal(again.counts.inserted.prompts, 0);
    assert.equal(again.result.remapped, 0);
    check = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      assert.equal(check.prepare("SELECT COUNT(*) AS c FROM turns WHERE agent = 'claude-mem'").get().c, 7, 'repeated apply must be idempotent');
    } finally { check.close(); }
  } finally {
    s.cleanup();
  }
});

test('project prune-legacy archives only empty legacy projects and hides them from the default list', () => {
  const s = sandbox();
  try {
    s.init();
    const memoryDbPath = path.join(s.aksHome, 'data', 'aks.db');
    const db = new DatabaseSync(memoryDbPath);
    const ts = Date.now();
    try {
      const insert = db.prepare('INSERT INTO projects(id, path, name, domains, private, created_at, last_seen) VALUES(?,?,?,?,0,?,?)');
      insert.run('legacy_empty', null, 'empty', '[]', ts, ts);
      insert.run('legacy_with_turns', null, 'with-turns', '[]', ts, ts);
    } finally { db.close(); }
    const historyDb = new DatabaseSync(path.join(s.aksHome, 'data', 'history.db'));
    try {
      historyDb.prepare("INSERT INTO sessions(id, agent, project_id, created_at) VALUES('s1','claude-mem','legacy_with_turns', ?)").run(ts);
      historyDb.prepare("INSERT INTO turns(session_id, agent, project_id, role, text, ts, hash) VALUES('s1','claude-mem','legacy_with_turns','observation','kept turn',?, 'prune-hash-1')").run(ts);
    } finally { historyDb.close(); }

    const dry = s.json(['project', 'prune-legacy', '--dry-run']);
    assert.equal(dry.dryRun, true);
    assert.deepEqual(dry.archived, []);
    assert.deepEqual(dry.wouldArchive.map((item) => item.id), ['legacy_empty']);
    assert.deepEqual(dry.remaining.map((item) => item.id), ['legacy_with_turns']);
    let check = new DatabaseSync(memoryDbPath);
    try {
      assert.equal(check.prepare("SELECT archived_at FROM projects WHERE id = 'legacy_empty'").get().archived_at, null);
    } finally { check.close(); }

    const applied = s.json(['project', 'prune-legacy', '--apply']);
    assert.equal(applied.dryRun, false);
    assert.deepEqual(applied.archived.map((item) => item.id), ['legacy_empty']);
    assert.deepEqual(applied.remaining.map((item) => item.id), ['legacy_with_turns']);
    check = new DatabaseSync(memoryDbPath);
    try {
      assert.ok(check.prepare("SELECT archived_at FROM projects WHERE id = 'legacy_empty'").get().archived_at > 0);
      assert.equal(check.prepare("SELECT archived_at FROM projects WHERE id = 'legacy_with_turns'").get().archived_at, null);
      assert.ok(check.prepare("SELECT id FROM projects WHERE id = 'legacy_empty'").get(), 'archive must not delete the row');
    } finally { check.close(); }
    const list = s.json(['project', 'list']);
    assert.equal(list.some((item) => item.id === 'legacy_empty'), false);
    const all = s.json(['project', 'list', '--all']);
    assert.equal(all.some((item) => item.id === 'legacy_empty' && item.archived_at > 0), true);
  } finally {
    s.cleanup();
  }
});

test('project merge moves memories, tasks, skills, bindings and history and refuses hard conflicts', () => {
  const s = sandbox();
  try {
    s.init();
    const other = path.join(s.root, 'other');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'other-demo' }));
    s.json(['project', 'init', '--code', 'SRC']);
    s.json(['project', 'init', '--code', 'DST'], { cwd: other });
    const src = s.json(['project', 'info']).id;
    const dst = s.json(['project', 'info'], { cwd: other }).id;

    s.json(['task', 'start', 'Source task', '--tag', 'docs']);
    s.json(['remember', 'Source memory', '--key', 'merge.source']);
    s.json(['remember', 'Target memory', '--key', 'merge.target'], { cwd: other });
    s.json(['project', 'skills', 'draft', '--name', 'merge-skill', '--description', 'Use when merging', '--body', 'Read the dry-run plan, resolve conflicts, then apply and verify every moved count.']);
    s.json(['project', 'skills', 'promote', 'merge-skill']);

    const memoryDbPath = path.join(s.aksHome, 'data', 'aks.db');
    const historyDbPath = path.join(s.aksHome, 'data', 'history.db');
    let db = new DatabaseSync(memoryDbPath);
    const ts = Date.now();
    try {
      db.prepare("INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES('srv_merge','proj_merge',?)").run(src);
    } finally { db.close(); }
    const history = new DatabaseSync(historyDbPath);
    try {
      history.prepare("INSERT INTO sessions(id, agent, project_id, created_at) VALUES('s_merge','bb-plugin',?,?)").run(src, ts);
      history.prepare("INSERT INTO turns(session_id, agent, project_id, role, text, ts, hash) VALUES('s_merge','bb-plugin',?,'user','merge turn',?,'merge-hash-1')").run(src, ts);
    } finally { history.close(); }

    const dry = s.json(['project', 'merge', '--from', src, '--to', dst]);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.applied, false);
    assert.deepEqual(dry.counts, { memories: 1, tasks: 1, projectSkills: 1, turns: 1, bindings: 1 });

    db = new DatabaseSync(memoryDbPath);
    try {
      db.prepare("INSERT INTO project_skills(project_id, name, status, origin, path, created_at, updated_at) VALUES(?,?,'active','user','/tmp/conflict',?,?)").run(dst, 'merge-skill', ts, ts);
    } finally { db.close(); }
    const refused = s.run(['project', 'merge', '--from', src, '--to', dst, '--json']);
    assert.equal(refused.status, 1, refused.stderr);
    assert.ok(JSON.parse(refused.stdout).conflicts.some((item) => item.type === 'project_skill'));
    db = new DatabaseSync(memoryDbPath);
    try {
      db.prepare("DELETE FROM project_skills WHERE project_id = ? AND name = 'merge-skill'").run(dst);
    } finally { db.close(); }

    const applied = s.json(['project', 'merge', '--from', src, '--to', dst, '--apply']);
    assert.equal(applied.applied, true);

    db = new DatabaseSync(memoryDbPath);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE project_id = ?').get(src).n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE project_id = ?').get(dst).n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?').get(src).n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?').get(dst).n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_skills WHERE project_id = ?').get(dst).n, 1);
      assert.equal(db.prepare("SELECT project_id FROM integration_projects WHERE external_project_id = 'proj_merge'").get().project_id, dst);
      assert.ok(db.prepare('SELECT archived_at FROM projects WHERE id = ?').get(src).archived_at > 0);
    } finally { db.close(); }
    const movedHistory = new DatabaseSync(historyDbPath);
    try {
      assert.equal(movedHistory.prepare('SELECT project_id FROM turns WHERE hash = ?').get('merge-hash-1').project_id, dst);
    } finally { movedHistory.close(); }
  } finally {
    s.cleanup();
  }
});

test('project skills have a separate scope, conflict with global skills and sync removes old symlinks', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['project', 'init', '--code', 'SKL', '--migrate-docs', 'none']);
    s.json(['skills', 'learn', '--name', 'global-skill', '--description', 'Use when testing the global scope.', '--body', '1. Run the global check.\n2. Confirm only a person edits it.', '--active']);

    const drafted = s.json(['project', 'skills', 'draft', '--name', 'project-deploy', '--description', 'Use when deploying the project.', '--body', '1. Run the project deploy check.\n2. Verify the health endpoint response.']);
    assert.equal(drafted.skill.status, 'draft');
    assert.equal(drafted.skill.origin, 'agent');
    assert.equal(drafted.skill.scope, 'project');
    const skillFile = path.join(s.project, '.agents', 'skills', 'project-deploy', 'SKILL.md');
    assert.ok(fs.existsSync(skillFile));
    assert.equal(fs.lstatSync(path.dirname(skillFile)).isDirectory(), true, 'project skills must be real directories, not symlinks');
    assert.equal(fs.lstatSync(path.dirname(skillFile)).isSymbolicLink(), false);
    const globalList = s.json(['skills', 'list']);
    assert.equal(globalList.some((item) => item.name === 'project-deploy'), false, 'project draft must not touch global skills');

    const conflict = s.run(['project', 'skills', 'draft', '--name', 'global-skill', '--description', 'Use when conflicting.', '--body', '1. This body is long enough to pass validation.\n2. But the name conflicts.']);
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /Skill name conflicts with global skill/);

    const listed = s.json(['project', 'skills', 'list']);
    assert.ok(listed.global.some((item) => item.name === 'global-skill' && item.scope === 'global'));
    assert.ok(listed.project.some((item) => item.name === 'project-deploy' && item.scope === 'project' && item.status === 'draft'));
    assert.deepEqual(listed.conflicts, []);
    assert.ok(!listed.effective.some((item) => item.name === 'project-deploy'), 'drafts are not effective yet');
    assert.ok(listed.effective.some((item) => item.name === 'global-skill'));

    const promoted = s.json(['project', 'skills', 'promote', 'project-deploy']);
    assert.equal(promoted.skill.status, 'active');
    const bbLink = path.join(s.project, '.bb', 'skills', 'project-deploy');
    assert.equal(fs.lstatSync(bbLink).isSymbolicLink(), true, 'active project skill must be visible to BB');
    assert.equal(path.resolve(path.dirname(bbLink), fs.readlinkSync(bbLink)), path.join(s.project, '.agents', 'skills', 'project-deploy'));
    const effective = s.json(['project', 'skills', 'list']);
    assert.ok(effective.effective.some((item) => item.name === 'project-deploy' && item.scope === 'project'));
    assert.ok(effective.effective.some((item) => item.name === 'global-skill' && item.scope === 'global'));

    const archived = s.json(['project', 'skills', 'archive', 'project-deploy']);
    assert.equal(archived.skill.status, 'archived');
    assert.equal(fs.lstatSync(bbLink, { throwIfNoEntry: false }), undefined, 'archived project skill must disappear from BB catalog');
    const defaultList = s.json(['project', 'skills', 'list']);
    assert.equal(defaultList.project.some((item) => item.name === 'project-deploy'), false);
    const allList = s.json(['project', 'skills', 'list', '--all']);
    assert.ok(allList.project.some((item) => item.name === 'project-deploy' && item.status === 'archived'));

    const globalActiveDir = path.join(s.aksHome, 'config', 'skills', 'active', 'global-skill');
    const link = path.join(s.project, '.agents', 'skills', 'global-skill');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(globalActiveDir, link, 'dir');
    const manualDir = path.join(s.project, '.agents', 'skills', 'manual-skill');
    fs.mkdirSync(manualDir, { recursive: true });
    fs.writeFileSync(path.join(manualDir, 'SKILL.md'), '---\nname: manual-skill\ndescription: "Use when a person adds a project skill manually."\n---\n\n1. Read the project instructions.\n2. Apply them carefully.\n');
    s.json(['project', 'skills', 'draft', '--name', 'stale-skill', '--description', 'Use when testing missing files.', '--body', '1. Create a temporary skill.\n2. Then remove its directory.']);
    fs.rmSync(path.join(s.project, '.agents', 'skills', 'stale-skill'), { recursive: true, force: true });

    const synced = s.json(['project', 'skills', 'sync']);
    assert.deepEqual(synced.removedSymlinks, ['global-skill']);
    assert.ok(synced.registered.includes('manual-skill'));
    assert.ok(synced.removed.includes('stale-skill'));
    assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined, 'managed symlink to global active skills must be removed');
    assert.equal(fs.lstatSync(manualDir).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(manualDir, 'SKILL.md')), true);

    const afterSync = s.json(['project', 'skills', 'list', '--all']);
    assert.ok(afterSync.project.some((item) => item.name === 'manual-skill' && item.status === 'active' && item.origin === 'user'));
    const manualBbLink = path.join(s.project, '.bb', 'skills', 'manual-skill');
    assert.equal(fs.lstatSync(manualBbLink).isSymbolicLink(), true, 'manually registered active project skill must be visible to BB');
    assert.ok(!afterSync.project.some((item) => item.name === 'stale-skill'));
  } finally {
    s.cleanup();
  }
});

test('integration API exposes project skills without touching global skills and enforces role/verifier separation', () => {
  const s = sandbox();
  try {
    s.init();
    const project = s.json(['project', 'init', '--code', 'API', '--migrate-docs', 'none']);
    s.json(['skills', 'learn', '--name', 'global-api-skill', '--description', 'Use when checking global API skills.', '--body', '1. Keep this skill read-only for agents.\n2. Verify it stays active.', '--active']);
    const store = createKnowledgeStore({ home: s.aksHome });
    try {
      const context = { projectId: project.project.id, agentId: 'thread-worker', source: 'test' };
      const global = store.projectSkillGet(context, { name: 'global-api-skill' });
      assert.equal(global.scope, 'global');
      assert.match(global.content, /Keep this skill read-only/);
      assert.throws(() => store.projectSkillDraft(context, {
        name: 'global-api-skill',
        description: 'Use when conflicting with global.',
        body: '1. This body is long enough to be valid.\n2. It must be rejected by the global conflict check.',
      }), /Skill name conflicts with global skill/);
      const draft = store.projectSkillDraft(context, {
        name: 'api-skill',
        description: 'Use when testing the API project skill scope.',
        body: '1. Draft a project skill.\n2. Promote and read it back.',
      });
      assert.equal(draft.skill.status, 'draft');
      assert.equal(draft.existed, false);
      const listed = store.projectSkillsList(context, {});
      assert.ok(listed.project.some((item) => item.name === 'api-skill'));
      assert.ok(listed.global.some((item) => item.name === 'global-api-skill'));
      const ownGet = store.projectSkillGet(context, { name: 'api-skill' });
      assert.equal(ownGet.scope, 'project');
      assert.match(ownGet.content, /Draft a project skill/);
      const promoted = store.projectSkillTransition(context, { name: 'api-skill', action: 'promote' });
      assert.equal(promoted.status, 'active');
      const archived = store.projectSkillTransition(context, { name: 'api-skill', action: 'archive' });
      assert.equal(archived.status, 'archived');
      const sync = store.projectSkillsSync(context, {});
      assert.equal(Array.isArray(sync.registered), true);
      assert.equal(store.projectSkillGet(context, { name: 'global-api-skill' }).skill.status, 'active');
      const globalRow = store.projectSkillGet(context, { name: 'global-api-skill' }).skill;
      assert.equal(globalRow.scope, 'global');

      const started = store.taskStart(context, {
        description: 'API role task',
        tags: ['docs'],
        kind: 'docs',
        role: 'test-writer',
        assignee: 'thread-worker',
      });
      assert.equal(started.role, 'test-writer');
      assert.equal(started.assignee, 'thread-worker');
      assert.equal(started.kind, 'docs');
      const assigned = store.taskAssign(context, { taskId: started.id, role: 'verifier', assignee: 'thread-review' });
      assert.equal(assigned.role, 'verifier');
      assert.equal(assigned.assignee, 'thread-review');
      assert.equal(store.taskList(context, {}).find((task) => task.id === started.id).role, 'verifier');
      store.taskAssign(context, { taskId: started.id, role: 'implementer', assignee: 'thread-worker' });
      assert.throws(() => store.taskVerify(context, { taskId: started.id, note: 'self check' }), /Verifier must be a different agent\/thread than assignee/);
      const verified = store.taskVerify({ ...context, agentId: 'thread-review' }, { taskId: started.id, note: 'independent check' });
      assert.equal(verified.verification.status, 'pass');
      assert.equal(verified.tdd.verifier.actor, 'thread-review');

      const second = store.taskStart(context, {
        description: 'API verify without agent id',
        tags: ['docs'],
        kind: 'docs',
        assignee: 'thread-worker',
      });
      const humanVerify = store.taskVerify({ projectId: project.project.id }, { taskId: second.id, note: 'cli person' });
      assert.equal(humanVerify.verification.status, 'pass');
    } finally {
      store.close();
    }
  } finally {
    s.cleanup();
  }
});

test('task CLI stores role/assignee/kind, assigns them and blocks self-verification by agent id', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['project', 'init', '--code', 'ROL', '--migrate-docs', 'none']);
    const started = s.json(['task', 'start', 'Role aware task', '--kind', 'docs', '--role', 'implementer', '--assignee', 'thr_worker']);
    assert.equal(started.task.status, 'in_progress');
    assert.equal(started.task.role, 'implementer');
    assert.equal(started.task.assignee, 'thr_worker');
    assert.equal(started.task.kind, 'docs');
    assert.ok(!started.task.tags.includes('code'), 'kind docs must opt out of code gating');

    const shown = s.json(['task', 'show', started.task.id]);
    assert.equal(shown.role, 'implementer');
    assert.equal(shown.assignee, 'thr_worker');
    assert.equal(shown.kind, 'docs');
    const listed = s.json(['task', 'list']);
    assert.equal(listed[0].assignee, 'thr_worker');

    const assigned = s.json(['task', 'assign', started.task.id, '--role', 'verifier', '--assignee', 'thr_review']);
    assert.equal(assigned.task.role, 'verifier');
    assert.equal(assigned.task.assignee, 'thr_review');
    s.json(['task', 'assign', started.task.id, '--role', 'implementer', '--assignee', 'thr_worker']);

    const blocked = s.run(['task', 'verify', '--task', started.task.id, '--agent-id', 'thr_worker']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Verifier must be a different agent\/thread than assignee/);
    const verified = s.json(['task', 'verify', '--task', started.task.id, '--agent-id', 'thr_review', '--note', 'independent CLI check']);
    assert.equal(verified.verification.status, 'pass');
    assert.equal(verified.tdd.verifier.actor, 'thr_review');

    const invalidKind = s.run(['task', 'start', 'Bad kind', '--kind', 'unknown']);
    assert.equal(invalidKind.status, 1);
    assert.match(invalidKind.stderr, /Unknown task kind/);
  } finally {
    s.cleanup();
  }
});

test('grill-me skill and mattpocock source manifest are present and sync respects include/exclude on a local fixture', () => {
  const grill = fs.readFileSync(path.join(repoRoot, 'skills/internal/grill-me/SKILL.md'), 'utf8');
  assert.match(grill, /name: grill-me/);
  assert.match(grill, /Use before starting an AKS task when the goal, scope, acceptance criteria or test plan are unclear/);
  assert.match(grill, /3–5/);
  assert.match(grill, /5–8/);
  assert.match(grill, /acceptance_criteria/);
  assert.match(grill, /test_plan/);
  assert.match(grill, /dependencies/);
  assert.match(grill, /constraints/);
  assert.match(grill, /recommended/i);

  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'skills/sources.json'), 'utf8'));
  const source = manifest.sources.find((item) => item.name === 'mattpocock/skills');
  assert.ok(source, 'mattpocock/skills source must be in skills/sources.json');
  assert.equal(source.type, 'git');
  assert.equal(source.url, 'https://github.com/mattpocock/skills.git');
  assert.equal(source.ref, 'main');
  assert.equal(source.origin, 'external');
  for (const name of ['ask-matt', 'codebase-design', 'code-review', 'diagnosing-bugs', 'domain-modeling', 'implement', 'implement-spec', 'improve-codebase-architecture', 'prototype', 'pr', 'research', 'retro', 'tdd', 'to-spec', 'to-tickets', 'triage', 'wizard', 'handoff', 'writing-for-agents']) {
    assert.ok(source.include.includes(name), `missing include ${name}`);
  }
  for (const name of ['grilling', 'wayfinder', 'grill-me', 'grill-with-docs', 'setup-matt-pocock-skills']) {
    assert.ok(source.exclude.includes(name), `missing conflict exclude ${name}`);
    assert.ok(!source.include.includes(name), `conflicting skill must not be included: ${name}`);
  }

  const s = sandbox();
  try {
    s.init();
    const fixture = path.join(s.root, 'fixture-skills');
    const writeSkill = (name, description) => {
      const dir = path.join(fixture, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: "${description}"\n---\n\n1. Do the step.\n2. Check the result.\n`);
    };
    writeSkill('kept-skill', 'Use when syncing included fixture skills.');
    writeSkill('excluded-skill', 'Use when testing excluded fixture skills.');
    writeSkill('unrelated-skill', 'Use when testing unlisted fixture skills.');
    writeSkill('conflict-skill', 'Use when testing global conflict fixture skills.');
    const localManifest = path.join(s.root, 'sources.local.json');
    fs.writeFileSync(localManifest, `${JSON.stringify({
      version: 1,
      sources: [{
        name: 'fixture',
        type: 'local',
        path: fixture,
        origin: 'external',
        include: ['kept-skill', 'excluded-skill', 'conflict-skill'],
        exclude: ['excluded-skill'],
      }],
    }, null, 2)}\n`);
    s.json(['skills', 'learn', '--name', 'conflict-skill', '--description', 'Use when testing existing agent skill conflicts.', '--body', '1. Keep a global agent skill.\n2. Make sure sync reports a conflict.', '--active']);
    const report = s.json(['skills', 'sync', '--manifest', localManifest]);
    assert.equal(report.ok, true);
    assert.deepEqual(report.installed.map((item) => item.name), ['kept-skill']);
    assert.ok(report.conflicts.some((item) => item.name === 'conflict-skill' && item.reason === 'origin:agent'));
    assert.ok(!fs.existsSync(path.join(s.aksHome, 'config/skills/active/excluded-skill')));
    assert.ok(!fs.existsSync(path.join(s.aksHome, 'config/skills/active/unrelated-skill')));
    assert.ok(fs.existsSync(path.join(s.aksHome, 'config/skills/active/kept-skill/SKILL.md')));
  } finally {
    s.cleanup();
  }
});
