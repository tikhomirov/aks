import fs from 'node:fs';
import path from 'node:path';
import { now, sha1, slugify, writeFileAtomic } from '../../util.mjs';
import { parseSkillFile, renderSkill, skillsRouterEnabled, validateSkillContent, withSkillCategory } from './index.mjs';
import { inferSkillCategory, normalizeSkillCategory } from './categories.mjs';

export const PROJECT_SKILL_STATUSES = ['draft', 'active', 'archived'];

function projectDir(project) {
  if (!project?.path) {
    throw new Error(`Project ${project?.id ?? '—'} has no path. Bind the project source path or run aks project init --code ${project?.code ?? 'ABC'} in the project directory.`);
  }
  return path.join(project.path, '.agents', 'skills');
}

function skillFile(project, name) {
  return path.join(projectDir(project), name, 'SKILL.md');
}

function routerHidden(db, project, { p = null } = {}) {
  return Boolean(p) && skillsRouterEnabled(p);
}

export function syncBbProjectSkillLinks(db, project, { dryRun = false, p = null } = {}) {
  const report = { linked: [], removed: [] };
  if (!project?.path) return report;
  const sourceRoot = path.resolve(projectDir(project));
  const targetDir = path.join(project.path, '.bb', 'skills');
  const rows = routerHidden(db, project, { p }) ? [] : db.prepare('SELECT * FROM project_skills WHERE project_id = ?').all(project.id);
  const active = new Map(rows
    .filter((row) => row.status === 'active' && fs.existsSync(row.path))
    .map((row) => [row.name, row]));
  const resolvedTarget = (link) => {
    try {
      const target = fs.readlinkSync(link);
      return path.resolve(path.dirname(link), target);
    } catch {
      return null;
    }
  };
  const within = (value, root) => value === root || value.startsWith(`${root}${path.sep}`);
  if (active.size && !fs.existsSync(targetDir) && !dryRun) fs.mkdirSync(targetDir, { recursive: true });
  for (const [name, row] of active) {
    const link = path.join(targetDir, name);
    const desired = path.dirname(row.path);
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isSymbolicLink()) continue;
      const current = resolvedTarget(link);
      if (current && path.resolve(current) === path.resolve(desired)) continue;
      if (!current || !within(path.resolve(current), sourceRoot)) continue;
      if (!dryRun) fs.unlinkSync(link);
    }
    if (!dryRun) {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.symlinkSync(path.relative(targetDir, desired), link, 'dir');
    }
    report.linked.push(name);
  }
  if (fs.existsSync(targetDir)) {
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = path.join(targetDir, entry.name);
      const current = resolvedTarget(link);
      if (!current || !within(path.resolve(current), sourceRoot)) continue;
      if (active.has(entry.name)) continue;
      if (!dryRun) fs.unlinkSync(link);
      report.removed.push(entry.name);
    }
  }
  return report;
}

function normalizeName(value) {
  return slugify(String(value ?? '').trim());
}

function globalConflict(db, name, p = null) {
  const row = db.prepare("SELECT * FROM skills WHERE name = ? AND status IN ('draft', 'active')").get(name);
  if (row) return row;
  if (p) {
    for (const dir of [p.activeSkillsDir, p.draftSkillsDir]) {
      if (dir && fs.existsSync(path.join(dir, name))) return { name, path: path.join(dir, name, 'SKILL.md'), status: 'active', origin: 'file' };
    }
  }
  return null;
}

function assertNoGlobalConflict(db, name, p = null) {
  if (globalConflict(db, name, p)) throw new Error('Skill name conflicts with global skill');
}

function projectRow(db, project, name) {
  return db.prepare('SELECT * FROM project_skills WHERE project_id = ? AND name = ?').get(project.id, name) ?? null;
}

function withScope(row, scope) {
  return row ? { ...withSkillCategory(row), scope } : null;
}

function readContent(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function projectSkillsList(db, project, { all = false, p = null } = {}) {
  const globalRows = all
    ? db.prepare('SELECT * FROM skills ORDER BY status, name').all()
    : db.prepare("SELECT * FROM skills WHERE status IN ('draft', 'active') ORDER BY status, name").all();
  const projectRows = all
    ? db.prepare('SELECT * FROM project_skills WHERE project_id = ? ORDER BY status, name').all(project.id)
    : db.prepare("SELECT * FROM project_skills WHERE project_id = ? AND status IN ('draft', 'active') ORDER BY status, name").all(project.id);

  const global = globalRows.map((row) => withScope(row, 'global'));
  const projectScoped = projectRows.map((row) => withScope(row, 'project'));

  const globalByName = new Map(global.filter((row) => ['draft', 'active'].includes(row.status)).map((row) => [row.name, row]));
  const conflicts = [];
  for (const row of projectScoped) {
    if (!['draft', 'active'].includes(row.status)) continue;
    const fallback = p ? globalConflict(db, row.name, p) : null;
    const match = globalByName.get(row.name) ?? (fallback ? withScope({ ...fallback, id: null, description: null, updated_at: null, created_at: null }, 'global') : null);
    if (match) conflicts.push({
      name: row.name,
      global: { id: match.id ?? null, status: match.status, path: match.path ?? null },
      project: { id: row.id, status: row.status, path: row.path },
    });
  }

  const effective = [
    ...global.filter((row) => row.status === 'active').map(withSkillCategory),
    ...projectScoped.filter((row) => row.status === 'active').map(withSkillCategory),
  ].sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));

  return { global, project: projectScoped, effective, conflicts };
}

export function projectSkillGet(db, project, { name, p = null } = {}) {
  const slug = normalizeName(name);
  if (!slug) throw new Error('Skill name is required');
  const own = projectRow(db, project, slug);
  const global = db.prepare('SELECT * FROM skills WHERE name = ?').get(slug) ?? null;
  const activeGlobal = global && ['draft', 'active'].includes(global.status) ? global : null;
  if (own && own.status !== 'archived' && activeGlobal) throw new Error('Skill name conflicts with global skill');
  if (own && (own.status !== 'archived' || !global)) {
    const content = readContent(own.path);
    if (content === null) throw new Error(`Skill file not found: ${own.path}`);
    return { scope: 'project', skill: withScope(own, 'project'), content };
  }
  if (global) {
    const content = readContent(global.path);
    return { scope: 'global', skill: withScope(global, 'global'), content: content ?? '' };
  }
  const unresolved = p ? globalConflict(db, slug, p) : null;
  if (unresolved) {
    const content = readContent(unresolved.path);
    return { scope: 'global', skill: withScope(unresolved, 'global'), content: content ?? '' };
  }
  throw new Error(`Skill not found: ${slug}`);
}

export function projectSkillDraft(db, project, { name, description, body, category = null, source = 'agent', p = null } = {}) {
  const rawName = String(name ?? '').trim();
  if (!rawName) throw new Error('name: required');
  const slug = normalizeName(rawName);
  const cleanDescription = String(description ?? '').trim();
  const cleanBody = String(body ?? '').trim();
  const errors = validateSkillContent({ name: slug, description: cleanDescription, body: cleanBody });
  if (errors.length) throw new Error(errors.join('; '));
  assertNoGlobalConflict(db, slug, p);

  const dir = projectDir(project);
  const file = path.join(dir, slug, 'SKILL.md');
  const content = renderSkill({ name: slug, description: cleanDescription, body: cleanBody });
  const existed = Boolean(projectRow(db, project, slug));
  writeFileAtomic(file, content);
  const timestamp = now();
  const hash = sha1(content);
  const existing = projectRow(db, project, slug);
  const skillCategory = normalizeSkillCategory(category)
    ?? normalizeSkillCategory(existing?.category)
    ?? inferSkillCategory({ name: slug, description: cleanDescription, path: file });
  if (existing) {
    db.prepare(`UPDATE project_skills SET description = ?, category = ?, status = 'draft', origin = 'agent', path = ?, hash = ?, updated_at = ?
      WHERE id = ?`).run(cleanDescription, skillCategory, file, hash, timestamp, existing.id);
  } else {
    db.prepare(`INSERT INTO project_skills(project_id, name, description, category, status, origin, path, hash, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(project.id, slug, cleanDescription, skillCategory, 'draft', 'agent', file, hash, timestamp, timestamp);
  }
  const skill = projectRow(db, project, slug);
  return { skill: withScope(skill, 'project'), existed, source };
}

export function projectSkillTransition(db, project, { name, action, p = null } = {}) {
  const slug = normalizeName(name);
  if (!slug) throw new Error('Skill name is required');
  const cleanAction = String(action ?? '').trim().toLowerCase();
  if (!['promote', 'archive'].includes(cleanAction)) throw new Error("Action must be 'promote' or 'archive'");
  const row = projectRow(db, project, slug);
  if (!row) throw new Error(`Project skill not found: ${slug}`);
  if (cleanAction === 'promote') {
    assertNoGlobalConflict(db, slug, p);
    if (row.status === 'archived') throw new Error(`Archived project skill must be drafted again before promote: ${slug}`);
    if (!fs.existsSync(row.path)) throw new Error(`Skill file not found: ${row.path}`);
    db.prepare("UPDATE project_skills SET status = 'active', updated_at = ? WHERE id = ?").run(now(), row.id);
  } else {
    db.prepare("UPDATE project_skills SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), row.id);
  }
  syncBbProjectSkillLinks(db, project, { p });
  return withScope(withSkillCategory(projectRow(db, project, slug)), 'project');
}

export function syncProjectSkills(db, project, { p = null, dryRun = false } = {}) {
  const dir = projectDir(project);
  const report = { dir, removedSymlinks: [], registered: [], updated: [], removed: [], bbLinks: { linked: [], removed: [] }, dryRun };
  if (!fs.existsSync(dir)) {
    const rows = db.prepare('SELECT * FROM project_skills WHERE project_id = ?').all(project.id);
    if (!dryRun && rows.length) db.prepare('DELETE FROM project_skills WHERE project_id = ?').run(project.id);
    report.removed = rows.map((row) => row.name);
    report.bbLinks = syncBbProjectSkillLinks(db, project, { dryRun, p });
    return report;
  }
  const managedRoots = [p?.activeSkillsDir, p?.systemSkillsDir]
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  const seen = new Set();
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(full); } catch { /* ignore */ }
      const resolved = target ? path.resolve(path.dirname(full), target) : null;
      if (resolved && managedRoots.some((root) => root && (resolved === root || resolved.startsWith(`${root}${path.sep}`)))) {
        if (!dryRun) fs.unlinkSync(full);
        report.removedSymlinks.push(entry.name);
      }
      continue;
    }
    if (!entry.isDirectory()) continue;
    const file = path.join(full, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const parsed = parseSkillFile(file);
    if (!parsed) continue;
    const rawName = String(parsed.meta?.name ?? entry.name).trim();
    const name = normalizeName(rawName);
    if (!name) continue;
    seen.add(name);
    const description = String(parsed.meta?.description ?? '').trim();
    const hash = sha1(parsed.raw);
    const existing = projectRow(db, project, name);
    const skillCategory = normalizeSkillCategory(existing?.category)
      ?? normalizeSkillCategory(parsed.meta?.category)
      ?? inferSkillCategory({ name, description, path: file, meta: parsed.meta });
    if (existing) {
      if (existing.path !== file || existing.description !== description || existing.hash !== hash || existing.category !== skillCategory) {
        if (!dryRun) {
          db.prepare('UPDATE project_skills SET path = ?, description = ?, category = ?, hash = ?, updated_at = ? WHERE id = ?')
            .run(file, description, skillCategory, hash, now(), existing.id);
        }
        report.updated.push(name);
      }
    } else {
      if (!dryRun) {
        const timestamp = now();
        db.prepare(`INSERT INTO project_skills(project_id, name, description, category, status, origin, path, hash, created_at, updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)`).run(project.id, name, description, skillCategory, 'active', 'user', file, hash, timestamp, timestamp);
      }
      report.registered.push(name);
    }
  }
  const rows = db.prepare('SELECT * FROM project_skills WHERE project_id = ?').all(project.id);
  for (const row of rows) {
    if (!fs.existsSync(row.path) || (row.path.startsWith(dir) && !seen.has(row.name))) {
      if (!dryRun) db.prepare('DELETE FROM project_skills WHERE id = ?').run(row.id);
      report.removed.push(row.name);
    }
  }
  report.bbLinks = syncBbProjectSkillLinks(db, project, { dryRun, p });
  return report;
}

export const projectSkillsSync = syncProjectSkills;
