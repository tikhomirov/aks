import fs from 'node:fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { parse as parseYaml } from '../../../../vendor/yaml/dist/index.js';
import { transaction } from '../../db.mjs';
import { paths } from '../../paths.mjs';
import { syncProjectSkills } from '../skills/project-skills.mjs';
import { detectProfile, stackLine, stackMarkdown } from './detect.mjs';
import { backupFile, hashText, now, sha1, slugify, writeFileAtomic } from '../../util.mjs';

const AGENTS_TEMPLATE = new URL('../../templates/project-AGENTS.md', import.meta.url);
const INDEX_TEMPLATE = new URL('../../templates/project-INDEX.md', import.meta.url);
const QUALITY_TEMPLATE = new URL('../../templates/project-quality.yml', import.meta.url);
const GLOSSARY_TEMPLATE = new URL('../../templates/project-glossary.md', import.meta.url);

function readTemplate(url) {
  return fs.readFileSync(url, 'utf8');
}

function hasArchivedColumn(db) {
  try {
    db.prepare('SELECT archived_at FROM projects LIMIT 0');
    return true;
  } catch {
    return false;
  }
}

export function normalizePath(value) {
  const resolved = path.resolve(value);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

// Directory trees that can never be an AKS project root, even when they happen
// to hold project markers (stray AGENTS.md/.ai left by another tool in /tmp,
// /var/tmp, /dev/shm, ...). os.tmpdir() is resolved once; the other candidates
// are added only when they exist on the current system.
const DEFAULT_TEMP_ROOTS = new Set([normalizePath(os.tmpdir())]);
for (const candidate of ['/tmp', '/var/tmp', '/dev/shm']) {
  try {
    DEFAULT_TEMP_ROOTS.add(normalizePath(candidate));
  } catch {
    // Not available on this system.
  }
}

export function isTempRootPath(dir, { tempRoots } = {}) {
  const normalized = normalizePath(dir);
  const roots = tempRoots ? new Set(tempRoots.map(normalizePath)) : DEFAULT_TEMP_ROOTS;
  return roots.has(normalized);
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

export function stripRemoteCredentials(remote) {
  if (!remote) return remote;
  return String(remote).replace(/^([a-z][a-z0-9+.-]*:\/\/)([^@/]+@)/i, '$1');
}

export function detectRemote(dir) {
  try {
    const remote = execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    return stripRemoteCredentials(remote);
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

export function isTransientWorkspacePath(value) {
  const normalized = String(value ?? '').replaceAll('\\', '/');
  return /(?:^|\/)\.bb\/plugins\/[^/]*worktree[^/]*\//u.test(normalized)
    || /(?:^|\/)\.bb\/plugins\/[^/]+\/host-data\/workspaces\/thr_[^/]+(?:\/|$)/u.test(normalized)
    || /(?:^|\/)worktrees\/thr_[^/]+(?:\/|$)/u.test(normalized)
    || /(?:^|\/)workspaces\/thr_[^/]+(?:\/|$)/u.test(normalized);
}

export function detectProject(startDir, { tempRoots } = {}) {
  let dir = normalizePath(startDir);
  if (isTransientWorkspacePath(dir)) return null;
  const home = os.homedir();
  for (let i = 0; i < 8; i += 1) {
    const markers = ['.git', 'composer.json', 'package.json', 'pyproject.toml', 'go.mod', '.ai', 'AGENTS.md'];
    const hasMarker = markers.some((marker) => fs.existsSync(path.join(dir, marker)));
    // Temp roots never count as project roots, even when they hold markers.
    if (hasMarker && !isTempRootPath(dir, { tempRoots })) {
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
    remote: stripRemoteCredentials(project.remote ?? null),
    domains: typeof project.domains === 'string' ? project.domains : JSON.stringify(project.domains ?? []),
    private: project.private ? 1 : 0,
    code: project.code ? normalizeCode(project.code) : null,
    archived_at: existing?.archived_at ?? project.archived_at ?? null,
    created_at: existing?.created_at ?? timestamp,
    last_seen: timestamp,
  };
  if (existing && !update) return existing;
  db.prepare(`
    INSERT INTO projects(id, path, name, remote, domains, private, code, archived_at, created_at, last_seen)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      path = excluded.path,
      name = excluded.name,
      remote = excluded.remote,
      domains = excluded.domains,
      private = excluded.private,
      code = COALESCE(excluded.code, projects.code),
      archived_at = COALESCE(projects.archived_at, excluded.archived_at),
      last_seen = excluded.last_seen
  `).run(values.id, values.path, values.name, values.remote, values.domains, values.private, values.code, values.archived_at, values.created_at, values.last_seen);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
}

export function findProjectByPath(db, cwd) {
  const current = normalizePath(cwd);
  const rows = (hasArchivedColumn(db)
    ? db.prepare('SELECT * FROM projects WHERE path IS NOT NULL AND archived_at IS NULL')
    : db.prepare('SELECT * FROM projects WHERE path IS NOT NULL')).all();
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

export function listProjects(db, { all = false } = {}) {
  if (all || !hasArchivedColumn(db)) return db.prepare('SELECT * FROM projects ORDER BY last_seen DESC').all();
  return db.prepare('SELECT * FROM projects WHERE archived_at IS NULL ORDER BY last_seen DESC').all();
}

export function findProjectByNormalizedPath(db, value) {
  if (!value) return null;
  const normalized = normalizePath(value);
  return db.prepare('SELECT * FROM projects WHERE path = ?').get(normalized) ?? null;
}

export function projectsByRemote(db, remote) {
  const value = String(remote ?? '').trim();
  if (!value) return [];
  return (hasArchivedColumn(db)
    ? db.prepare('SELECT * FROM projects WHERE remote = ? AND archived_at IS NULL')
    : db.prepare('SELECT * FROM projects WHERE remote = ?')).all(value);
}

function normalizeDomains(value) {
  if (value === undefined || value === null) return [];
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      list = value.split(/[,\s]+/);
    }
  }
  if (!Array.isArray(list)) list = [list];
  return [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];
}

function mergeDomains(current, incoming) {
  return [...new Set([...normalizeDomains(current), ...normalizeDomains(incoming)])].sort();
}

function projectPathLike(value) {
  return typeof value === 'string' && (value.includes('/') || value.startsWith('.') || value.startsWith('~'));
}

// Resolves an existing project by explicit id/code/path, normalized path, or unique remote.
// Never creates a project; ambiguous remotes are an error instead of a silent guess.
export function resolveCanonicalProject(db, {
  aksProjectId = null,
  path: projectSourcePath = null,
  remote = null,
  allowMissing = false,
} = {}) {
  if (aksProjectId) {
    let found = projectById(db, aksProjectId);
    if (!found && projectPathLike(aksProjectId)) found = findProjectByNormalizedPath(db, aksProjectId);
    if (found) return found;
    throw new Error(`Unknown AKS project: ${aksProjectId}`);
  }
  if (projectSourcePath) {
    const found = findProjectByNormalizedPath(db, projectSourcePath);
    if (found) return found;
  }
  if (remote) {
    const matches = projectsByRemote(db, remote);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`Multiple AKS projects share remote ${remote}: ${matches.map((row) => `${row.id} (${row.name})`).join(', ')}. Specify aksProjectId explicitly.`);
    }
  }
  return null;
}

function enrichProjectRecord(db, project, { name = null, path: projectSourcePath = null, remote = null, code = null, domains = undefined } = {}) {
  const next = { ...project };
  let changed = false;
  const cleanName = typeof name === 'string' ? name.trim() : '';
  // A canonical AKS project keeps its own name; BB project names are aliases.
  // Only fill a missing/placeholder name.
  if (cleanName && cleanName !== project.name && (!project.name || project.name === project.id)) {
    next.name = cleanName;
    changed = true;
  }
  if (projectSourcePath && !project.path) {
    const normalized = normalizePath(projectSourcePath);
    const owner = db.prepare('SELECT * FROM projects WHERE path = ? AND id <> ?').get(normalized, project.id);
    if (owner) throw new Error(`Path ${normalized} is already used by project ${owner.name} (${owner.id}).`);
    next.path = normalized;
    changed = true;
  }
  if (remote !== null && remote !== undefined && String(remote).trim() && String(remote).trim() !== project.remote) {
    next.remote = String(remote).trim();
    changed = true;
  }
  if (domains !== undefined) {
    const merged = mergeDomains(project.domains, domains);
    const current = JSON.stringify(normalizeDomains(project.domains).sort());
    if (JSON.stringify(merged) !== current) {
      next.domains = JSON.stringify(merged);
      changed = true;
    }
  }
  if (code !== null && code !== undefined && String(code).trim()) {
    const normalizedCode = validateCode(code);
    if (!project.code) {
      const owner = db.prepare('SELECT * FROM projects WHERE code = ? AND id <> ?').get(normalizedCode, project.id);
      if (owner) throw new Error(`Code ${normalizedCode} is already taken by project ${owner.name} (${owner.id}).`);
      next.code = normalizedCode;
      changed = true;
    }
  }
  if (!changed) return project;
  db.prepare('UPDATE projects SET path = ?, name = ?, remote = ?, domains = ?, code = ?, last_seen = ? WHERE id = ?')
    .run(next.path ?? null, next.name, next.remote ?? null, next.domains, next.code ?? null, now(), project.id);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
}

export function bindIntegrationProject(db, {
  serverId,
  externalProjectId,
  aksProjectId = null,
  name = null,
  path: projectSourcePath = null,
  remote = null,
  code = null,
  domains = undefined,
} = {}) {
  if (typeof serverId !== 'string' || !serverId.trim() || serverId.length > 512) throw new Error('Server ID is required (1..512 characters)');
  if (typeof externalProjectId !== 'string' || !externalProjectId.trim() || externalProjectId.length > 512) {
    throw new Error('External project ID is required (1..512 characters)');
  }
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName && !projectSourcePath) throw new Error('Project name is required');
  return transaction(db, () => {
    const binding = db.prepare('SELECT project_id FROM integration_projects WHERE server_id = ? AND external_project_id = ?')
      .get(serverId, externalProjectId);
    const existing = binding ? projectById(db, binding.project_id) : null;
    const target = resolveCanonicalProject(db, {
      aksProjectId,
      path: projectSourcePath,
      remote,
      allowMissing: Boolean(existing),
    });
    if (existing) {
      if (target && target.id !== existing.id) {
        throw new Error(`Project binding ${serverId}/${externalProjectId} already points to ${existing.id}; use rebindProject to move it to ${target.id}`);
      }
      const base = target ?? existing;
      return enrichProjectRecord(db, base, { name: cleanName, path: projectSourcePath, remote, code, domains });
    }
    let project = target;
    if (project) {
      project = enrichProjectRecord(db, project, { name: cleanName, path: projectSourcePath, remote, code, domains });
    } else {
      const normalizedPath = projectSourcePath ? normalizePath(projectSourcePath) : null;
      const providedCode = code !== null && code !== undefined && String(code).trim() ? validateCode(code) : null;
      if (providedCode) {
        const owner = db.prepare('SELECT * FROM projects WHERE code = ?').get(providedCode);
        if (owner) throw new Error(`Code ${providedCode} is already taken by project ${owner.name} (${owner.id}).`);
      }
      const id = normalizedPath
        ? `p_${sha1(normalizedPath).slice(0, 10)}`
        : `bb_${hashText(JSON.stringify([serverId, externalProjectId])).slice(0, 24)}`;
      if (normalizedPath) {
        const pathOwner = db.prepare('SELECT * FROM projects WHERE path = ?').get(normalizedPath);
        if (pathOwner) throw new Error(`Path ${normalizedPath} is already used by project ${pathOwner.name} (${pathOwner.id}).`);
      }
      project = registerProject(db, {
        id,
        name: cleanName || (normalizedPath ? path.basename(normalizedPath) : id),
        path: normalizedPath,
        remote: remote === null || remote === undefined ? null : (String(remote).trim() || null),
        domains: normalizeDomains(domains).sort(),
        code: providedCode,
      });
    }
    db.prepare('INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES(?,?,?)')
      .run(serverId, externalProjectId, project.id);
    return project;
  });
}

function recordIntegrationEvent(db, {
  serverId = null,
  externalProjectId = null,
  action,
  fromProjectId = null,
  sourceProjectId = null,
  toProjectId = null,
  actor = 'api',
  details = null,
}) {
  db.prepare(`INSERT INTO integration_events(server_id, external_project_id, action, from_project_id, source_project_id, to_project_id, actor, details, created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    serverId,
    externalProjectId,
    action,
    fromProjectId,
    sourceProjectId,
    toProjectId,
    actor,
    details ? JSON.stringify(details) : null,
    now(),
  );
}

const PROJECT_SCOPED_TABLES = ['strategies', 'plans', 'cycles', 'decisions', 'drift_reports', 'memory_conflicts'];

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function sequencePlan(db, sourceId, targetId) {
  if (!tableExists(db, 'project_sequences')) return null;
  const source = db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(sourceId);
  const target = db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(targetId);
  const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM tasks WHERE project_id IN (?, ?)').get(sourceId, targetId).n);
  return {
    next_number: Math.max(Number(source?.next_number ?? 1), Number(target?.next_number ?? 1), max + 1),
    last_issued: Math.max(Number(source?.last_issued ?? 0), Number(target?.last_issued ?? 0), max) || null,
    source_next: source?.next_number ?? null,
    target_next: target?.next_number ?? null,
    max_task_number: max,
  };
}

function applySequenceMerge(db, sourceId, targetId, plan) {
  if (!plan) return;
  db.prepare(`
    INSERT INTO project_sequences(project_id, next_number, last_issued, updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      next_number = excluded.next_number, last_issued = excluded.last_issued, updated_at = excluded.updated_at
  `).run(targetId, plan.next_number, plan.last_issued, now());
  db.prepare('DELETE FROM project_sequences WHERE project_id = ?').run(sourceId);
}

function projectScopedCounts(db, projectId) {
  const counts = {};
  for (const table of PROJECT_SCOPED_TABLES) {
    if (tableExists(db, table)) counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(projectId).n);
  }
  if (tableExists(db, 'project_skills')) counts.project_skills = Number(db.prepare('SELECT COUNT(*) AS n FROM project_skills WHERE project_id = ?').get(projectId).n);
  return counts;
}

function moveProjectScoped(db, sourceId, targetId) {
  for (const table of PROJECT_SCOPED_TABLES) {
    if (tableExists(db, table)) db.prepare(`UPDATE ${table} SET project_id = ? WHERE project_id = ?`).run(targetId, sourceId);
  }
  if (tableExists(db, 'project_skills')) db.prepare('UPDATE project_skills SET project_id = ? WHERE project_id = ?').run(targetId, sourceId);
}

function trackerMergePlan(db, sourceId, targetId) {
  const empty = {
    bindingsToMove: [],
    targetBindings: [],
    linksToKeep: 0,
    pendingOutbox: 0,
    conflicts: [],
  };
  if (!tableExists(db, 'tracker_projects')) return empty;
  const hasLinks = tableExists(db, 'task_tracker_links');
  const hasOutbox = tableExists(db, 'tracker_outbox');
  const sourceBindings = db.prepare('SELECT * FROM tracker_projects WHERE project_id = ? ORDER BY id').all(sourceId);
  const targetBindings = db.prepare('SELECT * FROM tracker_projects WHERE project_id = ? ORDER BY id').all(targetId);
  const conflicts = [];
  for (const source of sourceBindings) {
    for (const target of targetBindings) {
      if (String(source.tracker_id) === String(target.tracker_id)) {
        conflicts.push({
          type: 'tracker_binding',
          trackerId: source.tracker_id,
          sourceBindingId: source.id,
          targetBindingId: target.id,
          sourceExternalProjectKey: source.external_project_key ?? source.external_project_id,
          targetExternalProjectKey: target.external_project_key ?? target.external_project_id,
        });
      }
    }
  }
  let sourceLinks = [];
  let targetLinks = [];
  if (hasLinks) {
    sourceLinks = db.prepare(`SELECT l.* FROM task_tracker_links l
      JOIN tracker_projects tp ON tp.id = l.tracker_project_id WHERE tp.project_id = ? ORDER BY l.id`).all(sourceId);
    targetLinks = db.prepare(`SELECT l.* FROM task_tracker_links l
      JOIN tracker_projects tp ON tp.id = l.tracker_project_id WHERE tp.project_id = ? ORDER BY l.id`).all(targetId);
    const targetByTask = new Map(targetLinks.map((row) => [row.task_id, row]));
    const targetByExternalKey = new Map(targetLinks.map((row) => [row.external_key, row]));
    for (const link of sourceLinks) {
      const sameTask = targetByTask.get(link.task_id);
      if (sameTask) {
        conflicts.push({
          type: 'tracker_link',
          taskId: link.task_id,
          sourceBindingId: link.tracker_project_id,
          targetBindingId: sameTask.tracker_project_id,
          sourceExternalKey: link.external_key,
          targetExternalKey: sameTask.external_key,
        });
        continue;
      }
      const sameExternal = targetByExternalKey.get(link.external_key);
      if (sameExternal) {
        conflicts.push({
          type: 'tracker_link',
          taskId: link.task_id,
          existingTaskId: sameExternal.task_id,
          sourceBindingId: link.tracker_project_id,
          targetBindingId: sameExternal.tracker_project_id,
          sourceExternalKey: link.external_key,
          targetExternalKey: sameExternal.external_key,
        });
      }
    }
  }
  let pendingOutbox = 0;
  if (hasOutbox && sourceBindings.length) {
    const placeholders = sourceBindings.map(() => '?').join(',');
    pendingOutbox = Number(db.prepare(`SELECT COUNT(*) AS n FROM tracker_outbox
      WHERE tracker_project_id IN (${placeholders}) AND status = 'pending'`)
      .get(...sourceBindings.map((row) => row.id)).n);
  }
  return {
    bindingsToMove: sourceBindings.map((row) => ({
      id: row.id,
      trackerId: row.tracker_id,
      externalProjectId: row.external_project_id,
      externalProjectKey: row.external_project_key ?? null,
      direction: row.direction,
    })),
    targetBindings: targetBindings.map((row) => ({
      id: row.id,
      trackerId: row.tracker_id,
      externalProjectId: row.external_project_id,
      externalProjectKey: row.external_project_key ?? null,
      direction: row.direction,
    })),
    linksToKeep: sourceLinks.length,
    pendingOutbox,
    conflicts,
  };
}

function moveTrackerBindings(db, sourceId, targetId) {
  if (!tableExists(db, 'tracker_projects')) return;
  db.prepare('UPDATE tracker_projects SET project_id = ?, updated_at = ? WHERE project_id = ?')
    .run(targetId, now(), sourceId);
}

export function unarchiveProject(db, ref) {
  const project = projectById(db, ref);
  if (!project) throw new Error(`Unknown AKS project: ${ref}`);
  if (hasArchivedColumn(db)) db.prepare('UPDATE projects SET archived_at = NULL WHERE id = ?').run(project.id);
  return { ...project, archived_at: null, archived: false };
}

export function rebindIntegrationProject(db, {
  serverId,
  externalProjectId,
  targetProjectId,
  mergeFrom = null,
  dryRun = false,
  actor = 'api',
} = {}) {
  if (typeof serverId !== 'string' || !serverId.trim()) throw new Error('Server ID is required');
  if (typeof externalProjectId !== 'string' || !externalProjectId.trim()) throw new Error('External project ID is required');
  if (dryRun !== undefined && typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
  return transaction(db, () => {
    const binding = db.prepare('SELECT project_id FROM integration_projects WHERE server_id = ? AND external_project_id = ?')
      .get(serverId, externalProjectId);
    if (!binding) throw new Error(`Project binding not found for ${serverId}/${externalProjectId}`);
    const boundProject = projectById(db, binding.project_id);
    if (!boundProject) throw new Error(`Bound AKS project not found: ${binding.project_id}`);
    if (!targetProjectId) throw new Error('Target AKS project ID is required');
    const target = projectById(db, targetProjectId);
    if (!target) throw new Error(`Unknown AKS project: ${targetProjectId}`);
    const source = mergeFrom ? projectById(db, mergeFrom) : boundProject;
    if (!source) throw new Error(`Unknown source AKS project: ${mergeFrom}`);

    const base = {
      dryRun: Boolean(dryRun),
      applied: false,
      serverId,
      externalProjectId,
      from: source.id,
      boundProjectId: boundProject.id,
      to: target.id,
      binding: {
        serverId,
        externalProjectId,
        fromProjectId: boundProject.id,
        toProjectId: target.id,
      },
    };
    if (source.id === target.id) {
      return {
        ...base,
        alreadyTarget: true,
        counts: { memories: 0, tasks: 0 },
        tracker: { bindingsToMove: [], targetBindings: [], linksToKeep: 0, pendingOutbox: 0, conflicts: [] },
        conflicts: [],
      };
    }

    const taskRows = db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY number, id').all(source.id);
    const targetTasks = db.prepare('SELECT id, number FROM tasks WHERE project_id = ?').all(target.id);
    const targetNumbers = new Map(targetTasks.map((row) => [Number(row.number), row.id]));
    const conflicts = [];
    for (const task of taskRows) {
      const sameNumber = targetNumbers.get(Number(task.number));
      if (sameNumber) {
        conflicts.push({ type: 'task_number', taskId: task.id, number: Number(task.number), existingTaskId: sameNumber });
      }
      const sameId = targetTasks.find((row) => row.id === task.id);
      if (sameId && sameId.id !== task.id) {
        conflicts.push({ type: 'task_id', taskId: task.id, existingTaskId: sameId.id });
      }
    }
    const trackerPlan = trackerMergePlan(db, source.id, target.id);
    conflicts.push(...trackerPlan.conflicts);
    if (conflicts.length && !dryRun) {
      const summary = conflicts.map((item) => `${item.taskId ?? item.trackerId ?? item.name} conflicts on ${item.type}`).join('; ');
      throw new Error(`Cannot rebind ${serverId}/${externalProjectId} from ${source.id} to ${target.id}: ${summary}`);
    }
    const memoryCount = Number(db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_id = ?').get(source.id).count);
    const scoped = projectScopedCounts(db, source.id);
    const sequence = sequencePlan(db, source.id, target.id);
    const skillConflicts = tableExists(db, 'project_skills')
      ? db.prepare(`
          SELECT s.name FROM project_skills s
          WHERE s.project_id = ? AND EXISTS (SELECT 1 FROM project_skills t WHERE t.project_id = ? AND t.name = s.name)
        `).all(source.id, target.id)
      : [];
    for (const row of skillConflicts) conflicts.push({ type: 'project_skill', name: row.name });
    if (conflicts.length && !dryRun) {
      const summary = conflicts.map((item) => `${item.taskId ?? item.name} conflicts on ${item.type}`).join('; ');
      throw new Error(`Cannot rebind ${serverId}/${externalProjectId} from ${source.id} to ${target.id}: ${summary}`);
    }
    const plan = {
      ...base,
      counts: { memories: memoryCount, tasks: taskRows.length },
      scoped,
      sequence,
      tracker: trackerPlan,
      conflicts,
    };
    if (dryRun || conflicts.length) return plan;

    db.prepare('UPDATE memories SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    db.prepare('UPDATE tasks SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    moveTrackerBindings(db, source.id, target.id);
    moveProjectScoped(db, source.id, target.id);
    applySequenceMerge(db, source.id, target.id, sequence);
    db.prepare('UPDATE integration_projects SET project_id = ? WHERE server_id = ? AND external_project_id = ?')
      .run(target.id, serverId, externalProjectId);
    recordIntegrationEvent(db, {
      serverId,
      externalProjectId,
      action: 'rebind',
      fromProjectId: boundProject.id,
      sourceProjectId: source.id,
      toProjectId: target.id,
      actor,
      details: { counts: plan.counts },
    });
    return { ...plan, applied: true };
  });
}

export function projectStatus(db, project, { quality = null } = {}) {
  const summary = projectSummary(db, project);
  const bindings = db.prepare('SELECT server_id AS serverId, external_project_id AS externalProjectId FROM integration_projects WHERE project_id = ? ORDER BY server_id, external_project_id')
    .all(project.id);
  const duplicateMap = new Map();
  const addDuplicate = (row, match) => {
    const current = duplicateMap.get(row.id) ?? { id: row.id, name: row.name, path: row.path ?? null, code: row.code ?? null, match: [] };
    if (!current.match.includes(match)) current.match.push(match);
    duplicateMap.set(row.id, current);
  };
  const archivedFilter = hasArchivedColumn(db) ? ' AND archived_at IS NULL' : '';
  if (project.path) {
    for (const row of db.prepare(`SELECT * FROM projects WHERE id <> ? AND path = ?${archivedFilter}`).all(project.id, project.path)) addDuplicate(row, 'path');
  }
  if (project.name) {
    for (const row of db.prepare(`SELECT * FROM projects WHERE id <> ? AND id NOT LIKE 'legacy_%'${archivedFilter} AND lower(trim(name)) = lower(trim(?))`).all(project.id, project.name)) addDuplicate(row, 'name');
  }
  return {
    ...summary,
    path: project.path ?? null,
    code: project.code ?? null,
    remote: stripRemoteCredentials(project.remote ?? null),
    archived: Boolean(project.archived_at),
    archived_at: project.archived_at ?? null,
    quality,
    counts: {
      memories: summary.memory,
      tasks: summary.tasks,
    },
    bindings,
    duplicates: [...duplicateMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

const QUALITY_SECTIONS = [
  'repair_limit', 'tdd', 'test', 'dor', 'dod', 'checks', 'quality_gates',
  'human_review_required_for', 'security_checks_required_for', 'security_checks',
];

function templateSection(text, key) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^${key}\\s*:`).test(line));
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(lines[i]) || /^#\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const block = [...lines.slice(start, end)];
  while (block.length && (!block.at(-1).trim() || block.at(-1).trim().startsWith('#'))) block.pop();
  return block.join('\n').trimEnd();
}

export function upgradeQualityFile(root, { dryRun = false } = {}) {
  const dir = normalizePath(root);
  const file = path.join(dir, '.ai', 'quality.yml');
  const template = readTemplate(QUALITY_TEMPLATE);
  if (!fs.existsSync(file)) {
    if (!dryRun) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, template, { mode: 0o600 });
    }
    return {
      file,
      action: dryRun ? 'would-create' : 'created',
      added: [...QUALITY_SECTIONS],
      kept: [],
      backup: null,
      dryRun,
    };
  }
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = parseYaml(text) ?? {};
  } catch (error) {
    throw new Error(`Cannot upgrade ${file}: invalid YAML (${error.message})`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Cannot upgrade ${file}: expected a YAML mapping`);
  }
  const has = (key) => {
    if (key === 'dod') return parsed.dod !== undefined || parsed.definition_of_done !== undefined;
    if (key === 'human_review_required_for') {
      return parsed.human_review_required_for !== undefined || parsed.review?.human_required !== undefined;
    }
    return parsed[key] !== undefined;
  };
  const missing = QUALITY_SECTIONS.filter((key) => !has(key));
  const blocks = missing.map((key) => templateSection(template, key)).filter(Boolean);
  let next = missing.length ? `${text.trimEnd()}\n\n${blocks.join('\n\n')}\n` : text;
  let gatesAdded = [];
  if (!missing.includes('quality_gates')) {
    const templateGates = templateSection(template, 'quality_gates').split(/\r?\n/)
      .map((line) => line.match(/^\s*-\s+(.+?)\s*$/)?.[1]?.replace(/^["']|["']$/g, '').trim().toLowerCase())
      .filter(Boolean);
    if (templateGates.length) {
      const lines = next.split(/\r?\n/);
      const start = lines.findIndex((line) => /^quality_gates\s*:/.test(line));
      if (start >= 0) {
        let end = lines.length;
        for (let i = start + 1; i < lines.length; i += 1) {
          if (/^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(lines[i]) || /^#\s/.test(lines[i])) {
            end = i;
            break;
          }
        }
        const block = lines.slice(start + 1, end);
        const existing = new Set(block
          .map((line) => line.match(/^\s*-\s+(.+?)\s*$/)?.[1]?.replace(/^["']|["']$/g, '').trim().toLowerCase())
          .filter(Boolean));
        gatesAdded = templateGates.filter((gate) => !existing.has(gate));
        if (gatesAdded.length) {
          const indent = block.find((line) => /^\s*-\s+/.test(line))?.match(/^(\s*)/)?.[1] ?? '  ';
          let pos = end;
          while (pos > start + 1 && !lines[pos - 1].trim()) pos -= 1;
          lines.splice(pos, 0, ...gatesAdded.map((gate) => `${indent}- ${gate}`));
          next = lines.join('\n');
        }
      }
    }
  }
  if (!missing.length && !gatesAdded.length) {
    return { file, action: 'kept', added: [], kept: [...QUALITY_SECTIONS], backup: null, dryRun };
  }
  if (!next.endsWith('\n')) next += '\n';
  const backup = dryRun ? null : backupFile(file);
  if (!dryRun) writeFileAtomic(file, next);
  return {
    file,
    action: dryRun ? 'would-update' : 'updated',
    added: missing,
    gatesAdded,
    kept: QUALITY_SECTIONS.filter((key) => !missing.includes(key)),
    backup,
    dryRun,
  };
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

function upgradeProjectFiles(root, p, { dryRun = false, db = null } = {}) {
  const report = [];
  const aiDirPath = aiDir(root);

  const renameDir = (from, to, note) => {
    if (!fs.existsSync(from)) return;
    if (fs.existsSync(to)) {
      report.push({ file: from, action: 'conflict-skipped', note: `${path.basename(to)} already exists; source untouched` });
      return;
    }
    const backup = backupProjectPath(p, root, from, { dryRun });
    if (backup) report.push(backup);
    if (!dryRun) {
      fs.mkdirSync(aiDirPath, { recursive: true });
      fs.renameSync(from, to);
    }
    report.push({ file: to, action: dryRun ? 'would-rename' : 'renamed-from', note });
  };

  const handoffDir = path.join(aiDirPath, 'handoff');
  renameDir(path.join(aiDirPath, 'Memory'), handoffDir, 'Memory → handoff');
  renameDir(path.join(aiDirPath, 'HANDOFF'), handoffDir, 'HANDOFF → handoff');
  renameDir(path.join(aiDirPath, 'Knowledge'), path.join(aiDirPath, 'knowledge'), 'Knowledge → knowledge');

  // Legacy root Reports/ → .ai/reports/ (file names are preserved as-is).
  const legacyReports = path.join(root, 'Reports');
  const canonicalReports = path.join(aiDirPath, 'reports');
  if (fs.existsSync(legacyReports)) {
    const entries = fs.readdirSync(legacyReports);
    if (entries.length === 0) {
      if (!dryRun) fs.rmdirSync(legacyReports);
      report.push({ file: legacyReports, action: dryRun ? 'would-remove-empty' : 'removed-empty' });
    } else {
      const backup = backupProjectPath(p, root, legacyReports, { dryRun });
      if (backup) report.push(backup);
      if (!dryRun) {
        fs.mkdirSync(canonicalReports, { recursive: true });
        for (const name of entries) {
          const target = path.join(canonicalReports, name);
          if (fs.existsSync(target)) continue; // conflict: legacy copy stays in the backup
          fs.renameSync(path.join(legacyReports, name), target);
        }
        if (fs.readdirSync(legacyReports).length === 0) fs.rmdirSync(legacyReports);
      }
      report.push({ file: canonicalReports, action: dryRun ? 'would-migrate-reports' : 'migrated-reports', note: 'Reports/ → .ai/reports/' });
    }
  }

  // Tasks closed before the change: point report_path at the new location.
  if (db && !dryRun) {
    const rows = db.prepare('SELECT id, report_path FROM tasks WHERE report_path IS NOT NULL').all();
    for (const row of rows) {
      const match = /^(?:\.\/)?Reports\/([^/]+\.md)$/i.exec(String(row.report_path));
      if (!match) continue;
      const canonical = path.posix.join('.ai', 'reports', match[1]);
      if (!fs.existsSync(path.join(root, canonical))) continue;
      db.prepare('UPDATE tasks SET report_path = ? WHERE id = ?').run(canonical, row.id);
      report.push({ file: row.report_path, action: 'report-path-updated', note: canonical });
    }
  }

  for (const knowledgeDir of ['knowledge', 'Knowledge']) {
    const proposals = path.join(aiDirPath, knowledgeDir, 'Proposals');
    if (!fs.existsSync(proposals)) continue;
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
  if (skills === false || skills === 'none') return { names: [], missing: [], requested: 'none' };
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
  check('.ai/handoff');
  check('.ai/HANDOFF');
  check('.ai/knowledge');
  check('.ai/Knowledge');
  check('.ai/reports');
  check('.ai/Reports');
  check('Reports');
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
  if (!existing && isTransientWorkspacePath(root)) {
    throw new Error(`Refusing to register transient BB thread workspace as an AKS project: ${root}. Run from the project checkout or bind the BB project.`);
  }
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

  const report = [];

  // Existing docs migration offer. Only for a project being registered for the first time;
  // re-init of an already-AKS project keeps its docs. Validate the choice before any
  // database or filesystem mutation so a refusal leaves no project record behind.
  const docs = !existing ? detectExistingDocs(root) : [];
  if (docs.length && migrateDocs === 'ask' && !process.stdout.isTTY) {
    throw new Error('Existing project docs found. Choose: --migrate-docs full|partial|none');
  }
  if (docs.length && migrateDocs === 'ask' && process.stdout.isTTY) {
    return {
      ok: true,
      dryRun,
      project: { ...project, code: finalCode },
      code: finalCode,
      registered: false,
      migrateDocsRequired: true,
      docs,
      detection: null,
      skills: null,
      report,
    };
  }
  if (docs.length && !['full', 'partial', 'none'].includes(migrateDocs)) {
    throw new Error('Invalid --migrate-docs value. Choose: full|partial|none');
  }

  if (!dryRun) project = registerProject(db, { ...project, code: finalCode });
  else project = { ...project, code: finalCode };

  if (!existing) report.push({ file: 'project', action: dryRun ? 'would-register' : 'registered', note: project.id });
  if (upgrade) report.push(...upgradeProjectFiles(root, paths(), { dryRun, db: dryRun ? null : db }));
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
    for (const dir of ['handoff', 'knowledge', 'reports']) {
      fs.mkdirSync(path.join(root, '.ai', dir), { recursive: true });
    }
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
  report.push(writeIfMissing(path.join(root, '.ai', 'knowledge', 'stack.md'), stackMarkdown(profile), { force, dryRun }));

  const active = activeSkillNames(db);
  const selection = selectSkills({ skills, profile, active });
  const linked = [];
  if (!dryRun) {
    const synced = syncProjectSkills(db, project, { p: paths() });
    if (synced.removedSymlinks.length || synced.registered.length || synced.updated.length || synced.removed.length) {
      report.push({
        file: synced.dir,
        action: 'project-skills-synced',
        note: [
          synced.removedSymlinks.length ? `removed symlinks: ${synced.removedSymlinks.join(', ')}` : null,
          synced.registered.length ? `registered: ${synced.registered.join(', ')}` : null,
          synced.updated.length ? `updated: ${synced.updated.join(', ')}` : null,
          synced.removed.length ? `removed: ${synced.removed.join(', ')}` : null,
        ].filter(Boolean).join('; '),
      });
    }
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
  const active = activeSkillNames(db);
  const list = names.map((name) => slugify(name)).filter(Boolean);
  const missing = list.filter((name) => !active.has(name));
  const selected = list.filter((name) => active.has(name));
  const synced = dryRun
    ? { dir: found.path ? path.join(found.path, '.agents', 'skills') : null, removedSymlinks: [], registered: [], updated: [], removed: [], dryRun: true }
    : syncProjectSkills(db, found, { p: paths() });
  return {
    project: found,
    linked: [],
    selected,
    missing,
    synced,
    dryRun,
    note: 'Global skills are not linked into projects. Project skills live in .agents/skills; use aks project skills draft|sync.',
  };
}

export function pruneLegacyProjects(memoryDb, { historyDb = null, dryRun = true } = {}) {
  const rows = (hasArchivedColumn(memoryDb)
    ? memoryDb.prepare("SELECT * FROM projects WHERE id LIKE 'legacy_%' AND archived_at IS NULL ORDER BY id")
    : memoryDb.prepare("SELECT * FROM projects WHERE id LIKE 'legacy_%' ORDER BY id")).all();
  const empty = [];
  const remaining = [];
  const hasTasks = Boolean(memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get());
  for (const row of rows) {
    const counts = {
      tasks: hasTasks ? Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?').get(row.id).count) : 0,
      memories: Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_id = ?').get(row.id).count),
      turns: 0,
    };
    if (historyDb) {
      try {
        counts.turns = Number(historyDb.prepare('SELECT COUNT(*) AS count FROM turns WHERE project_id = ?').get(row.id).count);
      } catch { counts.turns = 0; }
    }
    if (counts.tasks === 0 && counts.memories === 0 && counts.turns === 0) empty.push({ ...row, counts });
    else remaining.push({ ...row, counts });
  }
  if (!dryRun && empty.length) {
    transaction(memoryDb, () => {
      const timestamp = now();
      const update = memoryDb.prepare('UPDATE projects SET archived_at = ? WHERE id = ?');
      for (const row of empty) update.run(timestamp, row.id);
    });
  }
  return {
    dryRun,
    archived: dryRun ? [] : empty.map((row) => ({ id: row.id, name: row.name, counts: row.counts })),
    wouldArchive: dryRun ? empty.map((row) => ({ id: row.id, name: row.name, counts: row.counts })) : [],
    remaining: remaining.map((row) => ({ id: row.id, name: row.name, path: row.path, counts: row.counts })),
    counts: { scanned: rows.length, empty: empty.length, remaining: remaining.length },
  };
}

export function pruneNoiseProjects(memoryDb, { dryRun = true, cwd = process.cwd() } = {}) {
  const hasArchivedColumn = Boolean(memoryDb.prepare('PRAGMA table_info(projects)').all().some((column) => column.name === 'archived_at'));
  const rows = memoryDb.prepare(`SELECT * FROM projects ${hasArchivedColumn ? 'WHERE archived_at IS NULL' : ''} ORDER BY id`).all();
  const hasTasks = Boolean(memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get());
  const hasSkills = Boolean(memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_skills'").get());
  const normalizedCwd = normalizePath(cwd);
  const noise = [];
  const kept = [];
  for (const row of rows) {
    const counts = {
      memories: Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_id = ?').get(row.id).count),
      tasks: hasTasks ? Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?').get(row.id).count) : 0,
      projectSkills: hasSkills ? Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM project_skills WHERE project_id = ?').get(row.id).count) : 0,
      bindings: Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM integration_projects WHERE project_id = ?').get(row.id).count),
    };
    if (counts.memories || counts.tasks || counts.projectSkills || counts.bindings) {
      kept.push({ ...row, counts });
      continue;
    }
    const projectPath = String(row.path ?? '');
    const isCurrent = Boolean(projectPath) && (normalizedCwd === projectPath || normalizedCwd.startsWith(`${projectPath}${path.sep}`));
    const isNoise = !projectPath
      || row.id.startsWith('legacy_')
      || projectPath.startsWith('/tmp/')
      || projectPath.startsWith('/var/tmp/')
      || /\/worktrees?\//.test(projectPath)
      || projectPath.includes('/.bb/')
      || /^claude-mem-/.test(row.name ?? '')
      || /-wt-\d+/i.test(row.name ?? '')
      || /^browser-rpg-wt/.test(row.name ?? '')
      || /^thr_/.test(row.name ?? '')
      || row.name === 'tmp'
      || row.name === 'provider-maintenance-workspace';
    if (isNoise && !isCurrent) noise.push({ ...row, counts });
    else kept.push({ ...row, counts });
  }
  if (!dryRun && noise.length) {
    transaction(memoryDb, () => {
      const timestamp = now();
      const update = memoryDb.prepare('UPDATE projects SET archived_at = ? WHERE id = ?');
      for (const row of noise) update.run(timestamp, row.id);
    });
  }
  return {
    dryRun,
    archived: dryRun ? [] : noise.map((row) => ({ id: row.id, name: row.name, path: row.path, counts: row.counts })),
    wouldArchive: dryRun ? noise.map((row) => ({ id: row.id, name: row.name, path: row.path, counts: row.counts })) : [],
    remaining: kept.map((row) => ({ id: row.id, name: row.name, path: row.path, counts: row.counts })),
    counts: { scanned: rows.length, noise: noise.length, archived: dryRun ? 0 : noise.length, kept: kept.length },
  };
}

export function mergeProjects(memoryDb, { from, to, historyDb = null, dryRun = true } = {}) {
  const source = projectById(memoryDb, from);
  const target = projectById(memoryDb, to);
  if (!source) throw new Error(`Unknown source project: ${from}`);
  if (!target) throw new Error(`Unknown target project: ${to}`);
  if (source.id === target.id) throw new Error('Source and target projects are the same');

  const taskRows = memoryDb.prepare('SELECT id, number FROM tasks WHERE project_id = ? ORDER BY number').all(source.id);
  const targetNumbers = new Map(
    memoryDb.prepare('SELECT id, number FROM tasks WHERE project_id = ?').all(target.id).map((row) => [Number(row.number), row.id]),
  );
  const targetIds = new Set(memoryDb.prepare('SELECT id FROM tasks WHERE project_id = ?').all(target.id).map((row) => row.id));
  const conflicts = [];
  const warnings = [];
  for (const task of taskRows) {
    if (targetNumbers.has(Number(task.number))) {
      conflicts.push({ type: 'task_number', taskId: task.id, number: Number(task.number), existingTaskId: targetNumbers.get(Number(task.number)) });
    }
    if (targetIds.has(task.id)) {
      conflicts.push({ type: 'task_id', taskId: task.id, existingTaskId: task.id });
    }
  }
  const hasProjectSkills = Boolean(memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_skills'").get());
  const skillRows = hasProjectSkills
    ? memoryDb.prepare('SELECT name FROM project_skills WHERE project_id = ?').all(source.id).map((row) => row.name)
    : [];
  const targetSkillNames = new Set(hasProjectSkills
    ? memoryDb.prepare('SELECT name FROM project_skills WHERE project_id = ?').all(target.id).map((row) => row.name)
    : []);
  for (const name of skillRows) {
    if (targetSkillNames.has(name)) conflicts.push({ type: 'project_skill', name });
  }
  const trackerPlan = trackerMergePlan(memoryDb, source.id, target.id);
  conflicts.push(...trackerPlan.conflicts);

  const scoped = projectScopedCounts(memoryDb, source.id);
  const sequence = sequencePlan(memoryDb, source.id, target.id);
  const counts = {
    memories: Number(memoryDb.prepare('SELECT COUNT(*) AS n FROM memories WHERE project_id = ?').get(source.id).n),
    tasks: taskRows.length,
    projectSkills: skillRows.length,
    turns: 0,
    bindings: Number(memoryDb.prepare('SELECT COUNT(*) AS n FROM integration_projects WHERE project_id = ?').get(source.id).n),
  };
  if (historyDb) {
    try {
      counts.turns = Number(historyDb.prepare('SELECT COUNT(*) AS n FROM turns WHERE project_id = ?').get(source.id).n);
    } catch { counts.turns = 0; }
  }
  const plan = {
    dryRun: Boolean(dryRun),
    from: source.id,
    to: target.id,
    names: { from: source.name, to: target.name },
    counts,
    scoped,
    sequence,
    tracker: trackerPlan,
    conflicts,
    warnings,
    applied: false,
  };
  if (conflicts.length || dryRun) return plan;

  transaction(memoryDb, () => {
    memoryDb.prepare('UPDATE memories SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    memoryDb.prepare('UPDATE tasks SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    moveTrackerBindings(memoryDb, source.id, target.id);
    moveProjectScoped(memoryDb, source.id, target.id);
    applySequenceMerge(memoryDb, source.id, target.id, sequence);
    memoryDb.prepare('UPDATE integration_projects SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    if (hasArchivedColumn(memoryDb)) memoryDb.prepare('UPDATE projects SET archived_at = ? WHERE id = ?').run(now(), source.id);
  });
  if (historyDb && counts.turns) {
    try {
      historyDb.prepare('UPDATE turns SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
      historyDb.prepare('UPDATE sessions SET project_id = ? WHERE project_id = ?').run(target.id, source.id);
    } catch (error) {
      warnings.push({ type: 'history', message: error.message });
    }
  }
  return { ...plan, applied: true };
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
