import fs from 'node:fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { paths } from './paths.mjs';
import { linkSkillsToAgents } from './skills.mjs';
import { detectProfile, stackLine, stackMarkdown } from './detect.mjs';
import { now, sha1, slugify } from './util.mjs';

const AGENTS_TEMPLATE = new URL('./templates/project-AGENTS.md', import.meta.url);
const INDEX_TEMPLATE = new URL('./templates/project-INDEX.md', import.meta.url);
const QUALITY_TEMPLATE = new URL('./templates/project-quality.yml', import.meta.url);
const GLOSSARY_TEMPLATE = new URL('./templates/project-glossary.md', import.meta.url);

function readTemplate(url) {
  return fs.readFileSync(url, 'utf8');
}

export function normalizePath(value) {
  const resolved = path.resolve(value);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function normalizeCode(value) {
  return String(value ?? '').trim().toUpperCase();
}

export function validateCode(value) {
  const code = normalizeCode(value);
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new Error(`Project code must be exactly three uppercase Latin letters: ABC (got: ${value ?? '—'})`);
  }
  return code;
}

export function defaultCode(name) {
  const letters = String(name ?? '').replace(/[^A-Za-z]/g, '');
  const code = letters.slice(0, 3).toUpperCase();
  return code.length >= 3 ? code : null;
}

export function detectRemote(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function detectDomains(dir) {
  const domains = new Set();
  const add = (value) => {
    const slug = slugify(value);
    if (slug && slug !== 'item') domains.add(slug);
  };
  try {
    const composer = JSON.parse(fs.readFileSync(path.join(dir, 'composer.json'), 'utf8'));
    add('php');
    for (const key of Object.keys(composer.require ?? {})) {
      if (key.includes('/')) add(key.split('/')[0]);
      if (key.includes('laravel')) add('laravel');
      if (key.includes('symfony')) add('symfony');
    }
  } catch { /* not a composer project */ }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    add('javascript');
    for (const key of Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) add(key);
  } catch { /* not a node project */ }
  try {
    const goMod = fs.readFileSync(path.join(dir, 'go.mod'), 'utf8');
    add('go');
    const mod = goMod.match(/^module\s+(\S+)/m);
    if (mod) add(mod[1].split('/').pop());
  } catch { /* not a go project */ }
  try {
    const py = fs.readFileSync(path.join(dir, 'pyproject.toml'), 'utf8');
    add('python');
    if (/django/i.test(py)) add('django');
    if (/fastapi/i.test(py)) add('fastapi');
  } catch { /* not a python project */ }
  return [...domains].sort();
}

export function detectProject(startDir) {
  let dir = normalizePath(startDir);
  const home = os.homedir();
  for (let i = 0; i < 8; i += 1) {
    const markers = ['.git', 'composer.json', 'package.json', 'pyproject.toml', 'go.mod', '.ai', 'AGENTS.md'];
    if (markers.some((marker) => fs.existsSync(path.join(dir, marker)))) {
      return {
        path: dir,
        name: path.basename(dir),
        remote: detectRemote(dir),
        domains: detectDomains(dir),
      };
    }
    if (dir === home || dir === path.dirname(dir)) break;
    dir = path.dirname(dir);
  }
  return null;
}

export function registerProject(db, project, { update = true } = {}) {
  const projectPath = project.path ? normalizePath(project.path) : null;
  const id = project.id || `p_${sha1(projectPath ?? project.name).slice(0, 10)}`;
  const timestamp = now();
  const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  const values = {
    id,
    path: projectPath,
    name: project.name || (projectPath ? path.basename(projectPath) : id),
    remote: project.remote ?? null,
    domains: typeof project.domains === 'string' ? project.domains : JSON.stringify(project.domains ?? []),
    private: project.private ? 1 : 0,
    code: project.code ? normalizeCode(project.code) : null,
    created_at: existing?.created_at ?? timestamp,
    last_seen: timestamp,
  };
  if (existing && !update) return existing;
  db.prepare(`
    INSERT INTO projects(id, path, name, remote, domains, private, code, created_at, last_seen)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      path = excluded.path,
      name = excluded.name,
      remote = excluded.remote,
      domains = excluded.domains,
      private = excluded.private,
      code = COALESCE(excluded.code, projects.code),
      last_seen = excluded.last_seen
  `).run(values.id, values.path, values.name, values.remote, values.domains, values.private, values.code, values.created_at, values.last_seen);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
}

export function findProjectByPath(db, cwd) {
  const current = normalizePath(cwd);
  const rows = db.prepare('SELECT * FROM projects WHERE path IS NOT NULL').all();
  let best = null;
  for (const row of rows) {
    if (current === row.path || current.startsWith(`${row.path}${path.sep}`)) {
      if (!best || row.path.length > best.path.length) best = row;
    }
  }
  return best;
}

export function currentProject(db, { cwd = process.cwd(), create = true, touch = create } = {}) {
  const found = findProjectByPath(db, cwd);
  if (found) {
    if (touch) db.prepare('UPDATE projects SET last_seen = ? WHERE id = ?').run(now(), found.id);
    return db.prepare('SELECT * FROM projects WHERE id = ?').get(found.id);
  }
  if (!create) return null;
  const detected = detectProject(cwd);
  if (!detected) return null;
  return registerProject(db, detected);
}

export function projectById(db, id) {
  if (!id) return null;
  const value = String(id).trim();
  return db.prepare('SELECT * FROM projects WHERE id = ? OR path = ? OR code = ?').get(value, value, value.toUpperCase()) ?? null;
}

export function listProjects(db) {
  return db.prepare('SELECT * FROM projects ORDER BY last_seen DESC').all();
}

const CASED = {
  AGENTS: 'AGENTS.md',
  INDEX: 'INDEX.md',
  GLOSSARY: 'glossary.md',
  QUALITY: 'quality.yml',
  TASKS: 'TASKS.md',
};

function aiDir(root) {
  return path.join(root, '.ai');
}

function writeIfMissing(file, content, { force = false, dryRun = false } = {}) {
  const exists = fs.existsSync(file);
  if (exists && !force) return { file, action: 'kept' };
  if (!dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, { mode: 0o600 });
  }
  return { file, action: exists ? 'replaced' : 'created' };
}

function backupProjectPath(p, root, source, { dryRun = false } = {}) {
  if (!fs.existsSync(source)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rel = path.relative(root, source);
  const target = path.join(p.backupDir, `project-${slugify(path.basename(root))}-${stamp}`, rel);
  if (dryRun) return { from: source, to: target, action: 'would-backup' };
  fs.cpSync(source, target, { recursive: true });
  return { from: source, to: target, action: 'backed-up' };
}

function upgradeProjectFiles(root, p, { dryRun = false } = {}) {
  const report = [];
  const aiDirPath = aiDir(root);
  const memoryDir = path.join(aiDirPath, 'Memory');
  const handoffDir = path.join(aiDirPath, 'HANDOFF');

  if (fs.existsSync(memoryDir)) {
    if (fs.existsSync(handoffDir)) {
      report.push({ file: memoryDir, action: 'conflict-skipped', note: 'HANDOFF already exists; Memory untouched' });
    } else {
      const backup = backupProjectPath(p, root, memoryDir, { dryRun });
      if (backup) report.push(backup);
      if (!dryRun) {
        fs.mkdirSync(aiDirPath, { recursive: true });
        fs.renameSync(memoryDir, handoffDir);
      }
      report.push({ file: handoffDir, action: dryRun ? 'would-rename' : 'renamed-from', note: 'Memory → HANDOFF' });
    }
  }

  const proposals = path.join(aiDirPath, 'Knowledge', 'Proposals');
  if (fs.existsSync(proposals)) {
    const entries = fs.readdirSync(proposals);
    if (entries.length === 0) {
      if (!dryRun) fs.rmdirSync(proposals);
      report.push({ file: proposals, action: dryRun ? 'would-remove-empty' : 'removed-empty' });
    } else {
      const backup = backupProjectPath(p, root, proposals, { dryRun });
      if (!dryRun) fs.rmSync(proposals, { recursive: true, force: true });
      report.push({ file: proposals, action: dryRun ? 'would-preserve' : 'preserved-in-backup', note: backup?.to });
    }
  }

  const legacyId = path.join(root, '.project-id');
  if (fs.existsSync(legacyId)) {
    const backup = backupProjectPath(p, root, legacyId, { dryRun });
    if (!dryRun) fs.rmSync(legacyId, { force: true });
    report.push({ file: legacyId, action: dryRun ? 'would-remove' : 'removed', note: backup?.to });
  }

  return report;
}

function emptyTasks(project) {
  return [
    `# Tasks of project ${project.code}`,
    '',
    'Generated from AKS. Do not edit manually.',
    '',
    '| ID | Description | Status |',
    '|---|---|---|',
    '',
  ].join('\n');
}

function ensureAgentCode(file, code, { dryRun = false } = {}) {
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(`Project code: ${code}`) || text.includes(`Project code: \`${code}\``)) {
    return { file, action: 'kept' };
  }
  const body = [
    '## AKS',
    '',
    `- Project code: \`${code}\``,
    `- New task: \`aks task start "short description"\` → \`${code}-N\``,
    '- Close: `aks task done <ID>`; complex task — report and `--score`',
    '- `.ai/TASKS.md` is a mirror of AKS, do not edit manually',
  ].join('\n');
  return { ...upsertManagedBlock(file, body, { dryRun, backup: true }), action: 'block-added' };
}

function upsertManagedBlock(file, body, { dryRun = false, backup = true } = {}) {
  const MANAGED_START = '<!-- aks:managed:start -->';
  const MANAGED_END = '<!-- aks:managed:end -->';
  const block = `${MANAGED_START}\n${String(body).trim()}\n${MANAGED_END}`;
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = existing.indexOf(MANAGED_START);
  const end = existing.indexOf(MANAGED_END);
  let next;
  if (start >= 0 && end > start) {
    next = existing.slice(0, start) + block + existing.slice(end + MANAGED_END.length);
  } else if (existing.trim()) {
    if (backup && !dryRun) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(file, `${file}.bak-${stamp}`);
    }
    next = `${existing.trimEnd()}\n\n${block}\n`;
  } else {
    next = `${block}\n`;
  }
  if (dryRun) return { file, changed: next !== existing };
  if (next !== existing) fs.writeFileSync(file, next, { mode: 0o600 });
  return { file, changed: next !== existing };
}

function activeSkillNames(db) {
  return new Set(db.prepare("SELECT name FROM skills WHERE status = 'active' AND origin IN ('agent', 'external', 'system')").all().map((row) => row.name));
}

function selectSkills({ skills, profile, active }) {
  if (skills === false || skills === 'none') return { names: [], requested: 'none' };
  const explicit = typeof skills === 'string' && !['detected', 'auto'].includes(skills)
    ? skills.split(',').map((name) => name.trim()).filter(Boolean)
    : null;
  if (explicit) {
    const missing = explicit.filter((name) => !active.has(name));
    return { names: explicit.filter((name) => active.has(name)), missing, requested: 'explicit' };
  }
  const names = profile.skillCandidates.map((item) => item.name).filter((name) => active.has(name));
  const missing = profile.skillCandidates.map((item) => item.name).filter((name) => !active.has(name));
  return { names: [...new Set(names)], missing, requested: 'detected' };
}

function detectExistingDocs(root) {
  const docs = [];
  const check = (file) => fs.existsSync(path.join(root, file)) && docs.push(file);
  check('AGENTS.md');
  check('README.md');
  check('.ai/INDEX.md');
  check('.ai/glossary.md');
  check('.ai/quality.yml');
  check('.ai/TASKS.md');
  check('.ai/HANDOFF');
  check('.ai/Knowledge');
  check('.ai/Reports');
  check('Knowledge');
  check('docs');
  return docs;
}

function askMigrateDocs(docs) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const list = docs.join('\n  ');
    rl.question(`Existing project docs found:\n  ${list}\nMigrate to AKS structure? (full/partial/none): `, (answer) => {
      rl.close();
      resolve(String(answer ?? '').trim().toLowerCase());
    });
  });
}

export function projectInit(db, {
  cwd = process.cwd(),
  name,
  code = null,
  force = false,
  dryRun = false,
  upgrade = false,
  skills = null,
  migrateDocs = 'none',
} = {}) {
  const detected = detectProject(cwd) ?? {
    path: normalizePath(cwd),
    name: path.basename(normalizePath(cwd)),
    remote: null,
    domains: detectDomains(cwd),
  };
  const root = detected.path;
  const existing = findProjectByPath(db, root);
  let project = existing ?? {
    id: `p_${sha1(root).slice(0, 10)}`,
    path: root,
    name: name || detected.name,
    remote: detected.remote,
    domains: detected.domains,
    code: null,
  };
  if (name) project = { ...project, name };

  const requestedCode = code === null || code === true || code === undefined ? null : validateCode(code);
  if (!requestedCode && !project.code) {
    const derived = defaultCode(project.name);
    if (derived) {
      project = { ...project, code: derived };
    } else {
      throw new Error('Project code is required: aks project init --code ABC (three uppercase Latin letters).');
    }
  }
  if (project.code && requestedCode && project.code !== requestedCode) {
    throw new Error(`Project already has code ${project.code}. Changing code is not supported: task IDs must stay stable.`);
  }
  const finalCode = project.code || requestedCode;
  if (!finalCode) {
    throw new Error('Project code is required: aks project init --code ABC (three uppercase Latin letters).');
  }
  const owner = db.prepare('SELECT * FROM projects WHERE code = ? AND id <> ?').get(finalCode, project.id);
  if (owner) throw new Error(`Code ${finalCode} is already taken by project ${owner.name} (${owner.id}).`);

  if (!dryRun) project = registerProject(db, { ...project, code: finalCode });
  else project = { ...project, code: finalCode };

  const report = [];
  if (!existing) report.push({ file: 'project', action: dryRun ? 'would-register' : 'registered', note: project.id });
  if (upgrade) report.push(...upgradeProjectFiles(root, paths(), { dryRun }));

  // Existing docs migration offer. Only for a project being registered for the first time;
  // re-init of an already-AKS project keeps its docs. Decision is made in cli.mjs.
  const docs = !existing ? detectExistingDocs(root) : [];
  if (docs.length && migrateDocs === 'ask' && !process.stdout.isTTY) {
    throw new Error('Existing project docs found. Choose: --migrate-docs full|partial|none');
  }
  if (docs.length && migrateDocs === 'ask' && process.stdout.isTTY) {
    return {
      ok: true,
      dryRun,
      project,
      code: finalCode,
      registered: false,
      migrateDocsRequired: true,
      docs,
      detection: null,
      skills: null,
      report,
    };
  }
  if (docs.length) {
    if (migrateDocs === 'full') {
      report.push({ file: 'docs', action: 'migrate-full', note: docs.join(', ') });
    } else if (migrateDocs === 'partial') {
      report.push({ file: 'docs', action: 'migrate-partial', note: docs.join(', ') });
    } else {
      report.push({ file: 'docs', action: 'kept-as-is', note: docs.join(', ') });
    }
  }

  if (!dryRun) {
    for (const dir of ['HANDOFF', 'Knowledge']) {
      fs.mkdirSync(path.join(root, '.ai', dir), { recursive: true });
    }
    fs.mkdirSync(path.join(root, 'Reports'), { recursive: true });
  }

  const profile = detectProfile(root);
  const agentsFile = path.join(root, CASED.AGENTS);
  const agentsContent = readTemplate(AGENTS_TEMPLATE)
    .replaceAll('{{name}}', project.name)
    .replaceAll('{{projectId}}', project.id)
    .replaceAll('{{code}}', finalCode)
    .replaceAll('{{stack}}', stackLine(profile));
  if (fs.existsSync(agentsFile) && !force) {
    report.push(ensureAgentCode(agentsFile, finalCode, { dryRun }));
  } else {
    report.push(writeIfMissing(agentsFile, agentsContent, { force, dryRun }));
  }

  report.push(writeIfMissing(path.join(root, '.ai', CASED.INDEX), readTemplate(INDEX_TEMPLATE), { force, dryRun }));
  report.push(writeIfMissing(path.join(root, '.ai', CASED.GLOSSARY), readTemplate(GLOSSARY_TEMPLATE), { dryRun }));
  report.push(writeIfMissing(path.join(root, '.ai', CASED.QUALITY), readTemplate(QUALITY_TEMPLATE), { dryRun }));
  report.push(writeIfMissing(path.join(root, '.ai', CASED.TASKS), emptyTasks(project), { dryRun }));
  report.push(writeIfMissing(path.join(root, '.ai', 'Knowledge', 'stack.md'), stackMarkdown(profile), { force, dryRun }));

  const active = activeSkillNames(db);
  const selection = selectSkills({ skills, profile, active });
  const linked = [];
  if (selection.names.length) {
    linked.push(...linkSkillsToAgents(db, paths(), [{ path: path.join(root, '.agents', 'skills') }], { dryRun, names: selection.names }));
  }
  const actions = Object.fromEntries(linked.map((item) => [item.target, item.action]));
  if (linked.length) {
    report.push({
      file: path.join(root, '.agents', 'skills'),
      action: `linked ${selection.names.filter((skill) => actions[path.join(root, '.agents', 'skills', skill)] === 'linked').length}`,
      note: selection.names.join(', '),
    });
  }

  return {
    ok: true,
    dryRun,
    project,
    code: finalCode,
    registered: Boolean(existing),
    detection: {
      stack: profile.stack,
      tooling: profile.tooling,
      structure: profile.structure,
      problems: profile.problems,
      concepts: profile.concepts,
      stackLine: stackLine(profile),
    },
    skills: {
      candidates: profile.skillCandidates,
      choices: profile.skillChoices,
      selected: selection.names,
      missing: selection.missing,
      linked,
    },
    report,
  };
}

export function projectLinkSkills(db, { cwd = process.cwd(), project = null, names = [], dryRun = false } = {}) {
  const found = project ? projectById(db, project) : currentProject(db, { cwd, create: false });
  if (!found) throw new Error('Project not registered. First: aks project init --code ABC');
  if (!found.code) throw new Error(`Project ${found.name} has no code. Run: aks project init --code ABC`);
  const list = [...new Set(names.map((name) => slugify(name)).filter(Boolean))];
  if (!list.length) throw new Error('Need skill names: aks project skills link laraway pest-testing');
  const active = activeSkillNames(db);
  const missing = list.filter((name) => !active.has(name));
  const selected = list.filter((name) => active.has(name));
  const linked = linkSkillsToAgents(db, paths(), [{ path: path.join(found.path, '.agents', 'skills') }], { dryRun, names: selected });
  return { project: found, linked, selected, missing, dryRun };
}

export function projectSummary(db, project) {
  const counts = db.prepare(`
    SELECT status, COUNT(*) AS count FROM memories WHERE project_id = ? GROUP BY status
  `).all(project.id);
  let tasks = { total: 0, byStatus: {} };
  try {
    const rows = db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE project_id = ? GROUP BY status').all(project.id);
    tasks = {
      total: rows.reduce((sum, row) => sum + Number(row.count), 0),
      byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])),
    };
  } catch { /* older database without tasks table */ }
  return {
    ...project,
    domains: typeof project.domains === 'string' ? JSON.parse(project.domains || '[]') : (project.domains ?? []),
    memory: Object.fromEntries(counts.map((row) => [row.status, row.count])),
    tasks,
  };
}
