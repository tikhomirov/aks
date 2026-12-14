import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { paths } from './paths.mjs';
import { linkSkillsToAgents } from './skills.mjs';
import { now, sha1, slugify, writeFileAtomic } from './util.mjs';

const AGENTS_TEMPLATE = new URL('./templates/project-AGENTS.md', import.meta.url);
const INDEX_TEMPLATE = new URL('./templates/project-index.md', import.meta.url);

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
    domains: JSON.stringify(project.domains ?? []),
    private: project.private ? 1 : 0,
    created_at: existing?.created_at ?? timestamp,
    last_seen: timestamp,
  };
  if (existing && !update) return existing;
  db.prepare(`
    INSERT INTO projects(id, path, name, remote, domains, private, created_at, last_seen)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      path = excluded.path,
      name = excluded.name,
      remote = excluded.remote,
      domains = excluded.domains,
      private = excluded.private,
      last_seen = excluded.last_seen
  `).run(values.id, values.path, values.name, values.remote, values.domains, values.private, values.created_at, values.last_seen);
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
  return db.prepare('SELECT * FROM projects WHERE id = ? OR path = ?').get(id, id) ?? null;
}

export function listProjects(db) {
  return db.prepare('SELECT * FROM projects ORDER BY last_seen DESC').all();
}

function writeIfMissing(file, content, { force = false, dryRun = false } = {}) {
  const exists = fs.existsSync(file);
  if (exists && !force) return { file, action: 'kept' };
  if (!dryRun) writeFileAtomic(file, content);
  return { file, action: exists ? 'replaced' : 'created' };
}

export function projectInit(db, { cwd = process.cwd(), name, force = false, dryRun = false } = {}) {
  const detected = detectProject(cwd) ?? {
    path: normalizePath(cwd),
    name: path.basename(normalizePath(cwd)),
    remote: null,
    domains: detectDomains(cwd),
  };
  const project = registerProject(db, { ...detected, name: name || detected.name });
  const root = project.path;
  const report = [];

  if (!dryRun) {
    for (const dir of ['Knowledge', 'Reports', 'Memory', 'Knowledge/Proposals']) {
      fs.mkdirSync(path.join(root, '.ai', dir), { recursive: true, mode: 0o755 });
    }
  }

  const agentsContent = readTemplate(AGENTS_TEMPLATE)
    .replaceAll('{{name}}', project.name)
    .replaceAll('{{projectId}}', project.id);
  report.push(writeIfMissing(path.join(root, 'AGENTS.md'), agentsContent, { force, dryRun }));

  const indexContent = readTemplate(INDEX_TEMPLATE);
  report.push(writeIfMissing(path.join(root, '.ai', 'index.md'), indexContent, { force, dryRun }));
  report.push(writeIfMissing(path.join(root, '.project-id'), `${project.id}\n`, { force, dryRun }));

  if (!dryRun) {
    const linked = linkSkillsToAgents(db, paths(), [{ path: path.join(root, '.agents', 'skills') }], { dryRun });
    if (linked.length) report.push({ file: path.join(root, '.agents', 'skills'), action: `linked ${linked.filter((l) => l.action === 'linked').length}` });
  }

  return { project, report };
}

export function projectSummary(db, project) {
  const counts = db.prepare(`
    SELECT status, COUNT(*) AS count FROM memories WHERE project_id = ? GROUP BY status
  `).all(project.id);
  return {
    ...project,
    domains: JSON.parse(project.domains || '[]'),
    memory: Object.fromEntries(counts.map((row) => [row.status, row.count])),
  };
}
