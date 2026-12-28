import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse as parseYaml } from '../../../../vendor/yaml/dist/index.js';
import { paths, repoRoot } from '../../paths.mjs';
import { redact, sha1, slugify, writeFileAtomic } from '../../util.mjs';
import { loadConfig, updateConfig } from '../../db.mjs';
import { categorySummary, inferSkillCategory, isSkillCategory, normalizeSkillCategory, renderRouterSkill, SKILL_CATEGORIES, skillCategoryInfo } from './categories.mjs';

export const SKILL_LIMITS = {
  active: 60,
  descriptionChars: 180,
  bodyTokens: 2000,
  bodyChars: 8000,
};

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(sk-[A-Za-z0-9_-]{16,})\b/,
  /\b(gh[pousr]_[A-Za-z0-9]{16,})\b/,
  /\b(AKIA[0-9A-Z]{16})\b/,
  /\b(Bearer\s+[A-Za-z0-9._~+/=-]{16,})/i,
];

export function validateSkillContent({ name, description, body }) {
  const errors = [];
  if (!name || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(name)) errors.push('name: only a-z, 0-9 and hyphen, 2–60 characters');
  if (!description) errors.push('description: required');
  else if (description.length > SKILL_LIMITS.descriptionChars) errors.push(`description: more than ${SKILL_LIMITS.descriptionChars} characters`);
  else if (!/Use (?:when|before|after|for|to)\b|Используй/i.test(description)) errors.push('description: needs a trigger "Use when…"');
  if (!body || body.trim().length < 40) errors.push('body: procedure description is too short');
  const text = `${description}\n${body}`;
  if (SECRET_PATTERNS.some((re) => re.test(text))) errors.push('secret or key detected');
  const tokens = Math.ceil(text.length / 4);
  if (tokens > SKILL_LIMITS.bodyTokens) errors.push(`body: more than ${SKILL_LIMITS.bodyTokens} tokens`);
  return errors;
}

export function renderSkill({ name, description, body }) {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;
}

export function parseSkillFile(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  let meta = {};
  let body = raw;
  if (match) {
    body = raw.slice(match[0].length).trim();
    try {
      meta = parseYaml(match[1]) ?? {};
    } catch {
      for (const line of match[1].split(/\r?\n/)) {
        const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
        if (!m) continue;
        let value = m[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          try { value = JSON.parse(value.startsWith("'") ? `"${value.slice(1, -1)}"` : value); } catch { value = value.slice(1, -1); }
        }
        meta[m[1]] = value;
      }
    }
  }
  return { meta, body, raw };
}

function skillDirFor(p, status, name, { origin = null } = {}) {
  if (status === 'draft') return path.join(p.draftSkillsDir, name);
  if (status === 'archived' || status === 'deprecated' || status === 'inactive') return path.join(p.archiveSkillsDir, name);
  // System skills are kept in their own directory, separate from installed skills.
  if (origin === 'system') return path.join(p.systemSkillsDir, name);
  return path.join(p.activeSkillsDir, name);
}

export function detectSkillSource(cwd = process.cwd()) {
  const safeReaddir = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const base of [cwd, path.join(cwd, 'skills'), repoRoot, path.join(repoRoot, 'skills')]) {
    if (!fs.existsSync(base)) continue;
    const found = [];
    const visit = (dir, depth = 0) => {
      if (depth > 4) return;
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
        const parsed = parseSkillFile(path.join(dir, 'SKILL.md'));
        if (parsed?.meta?.name) found.push({ ...parsed.meta, dir });
        return;
      }
      for (const entry of safeReaddir(dir)) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'in-dev') continue;
        visit(path.join(dir, entry.name), depth + 1);
      }
    };
    visit(base, 0);
    if (found.length) return found;
  }
  return [];
}

export function searchSkills(query, { cwd = process.cwd() } = {}) {
  const local = detectSkillSource(cwd).map((s) => ({ ...s, source: 'local' }));
  const q = String(query ?? '').toLowerCase();
  const filtered = q
    ? local.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q))
    : local;
  return filtered;
}

export function learnSkill(db, p, input = {}) {
  const { dryRun = false, draft = true } = input;
  const name = slugify(input.name);
  const description = String(input.description ?? '').trim();
  let body = String(input.body ?? '').trim();
  if (!body && input.file) body = fs.readFileSync(input.file, 'utf8');
  // Remove accidental wrapper frontmatter.
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) body = body.slice(fm[0].length).trim();

  const errors = [];
  if (!input.name) errors.push('name: required');
  errors.push(...validateSkillContent({ name, description, body }));
  const result = { name, errors, created: false, path: null, status: draft ? 'draft' : 'active' };

  if (errors.length) return result;

  const managed = db.prepare('SELECT origin, locked FROM skills WHERE name = ?').get(name);
  if (managed && !['agent', 'user'].includes(managed.origin)) {
    result.errors.push(`skill is managed by source (${managed.origin}); edit it in the repository and run aks skills sync`);
    return result;
  }

  const activeRoot = managed?.origin === 'system' ? p.systemSkillsDir : p.activeSkillsDir;
  const existingIn = ['active', 'draft'].map((s) => path.join(s === 'active' ? activeRoot : p.draftSkillsDir, name)).find((dir) => fs.existsSync(dir));
  if (existingIn) {
    const file = path.join(existingIn, 'SKILL.md');
    const current = fs.readFileSync(file, 'utf8');
    const next = renderSkill({ name, description, body });
    if (current !== next && !dryRun) writeFileAtomic(file, next);
    result.path = file;
    result.existed = true;
  } else {
    const dir = skillDirFor(p, draft ? 'draft' : 'active', name);
    result.path = path.join(dir, 'SKILL.md');
    if (!dryRun) writeFileAtomic(result.path, renderSkill({ name, description, body }));
    result.created = true;
  }

  if (!dryRun) {
    const now = Date.now();
    const file = result.path;
    const hash = sha1(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : body);
    const status = draft ? 'draft' : 'active';
    const row = db.prepare('SELECT * FROM skills WHERE name = ?').get(name);
    const category = normalizeSkillCategory(row?.category) ?? inferSkillCategory({ name, description, path: file });
    if (row) {
      db.prepare('UPDATE skills SET path = ?, description = ?, category = ?, hash = ?, status = ?, updated_at = ? WHERE id = ?')
        .run(file, description, category, hash, draft ? row.status : 'active', now, row.id);
      db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)').run(row.id, draft ? 'updated-draft' : 'learned', input.source ?? 'agent', now);
      result.id = row.id;
    } else {
      const inserted = db.prepare(`INSERT INTO skills(name, path, origin, status, description, category, hash, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(name, file, 'agent', status, description, category, hash, now, now);
      result.id = Number(inserted.lastInsertRowid);
      db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)').run(result.id, 'created', input.source ?? 'agent', now);
    }
  }
  return result;
}

export function listSkills(db) {
  return db.prepare('SELECT * FROM skills ORDER BY status, name').all();
}

export function skillsJournalPath(p) {
  return path.join(p.dataDir, 'skills.journal.json');
}

export function readSkillsJournal(p) {
  try {
    const parsed = JSON.parse(fs.readFileSync(skillsJournalPath(p), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeSkillsJournal(p, entries) {
  const file = skillsJournalPath(p);
  if (!entries.length) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeFileAtomic(file, `${JSON.stringify(entries, null, 2)}\n`);
}

export function registerExternalSkill(db, p, input = {}) {
  const name = slugify(input.name);
  const file = input.path;
  if (!name || !file || !fs.existsSync(file)) return null;
  const parsed = parseSkillFile(file);
  if (!parsed) return null;
  const now = Date.now();
  const hash = sha1(parsed.raw);
  const existing = db.prepare('SELECT * FROM skills WHERE name = ?').get(name);
  if (existing) return existing;
  const inserted = db.prepare(`INSERT INTO skills(name, path, origin, status, scope, description, category, hash, source_url, version, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    name,
    file,
    input.origin ?? 'external',
    input.status ?? 'draft',
    input.scope ?? 'global',
    parsed.meta.description ?? '',
    inferSkillCategory({ name, description: parsed.meta.description ?? '', path: file, meta: parsed.meta }),
    hash,
    input.sourceUrl ?? null,
    input.version ?? null,
    now,
    now,
  );
  return db.prepare('SELECT * FROM skills WHERE id = ?').get(Number(inserted.lastInsertRowid));
}

export function moveSkill(db, p, name, toStatus, { dryRun = false } = {}) {
  const row = db.prepare('SELECT * FROM skills WHERE name = ?').get(name);
  if (!row) return { error: 'not found' };
  if (row.locked && toStatus === 'archived') return { error: 'locked' };
  if (toStatus === 'active') {
    const activeCount = db.prepare("SELECT COUNT(*) AS count FROM skills WHERE status = 'active'").get().count;
    if (activeCount >= SKILL_LIMITS.active && row.status !== 'active') return { error: `active limit ${SKILL_LIMITS.active}` };
  }
  const fromDir = path.dirname(row.path);
  const toDir = skillDirFor(p, toStatus, name, { origin: row.origin });
  const toFile = path.join(toDir, 'SKILL.md');
  const sourceFile = path.join(fromDir, 'SKILL.md');
  if (toStatus === 'active' && !fs.existsSync(sourceFile)) {
    return { error: `skill file not found: ${sourceFile}` };
  }
  if (toStatus === 'active') {
    const parsed = parseSkillFile(sourceFile);
    if (!parsed) return { error: `skill file is invalid: ${sourceFile}` };
    const errors = validateSkillContent({
      name: parsed.meta?.name ?? name,
      description: parsed.meta?.description ?? '',
      body: parsed.body,
    });
    if (errors.length) return { error: `skill file is invalid: ${errors.join('; ')}` };
  }
  if (!dryRun) {
    if (fs.existsSync(toDir) && fromDir !== toDir) return { error: `destination already exists: ${toDir}` };
    const moved = fs.existsSync(fromDir) && fromDir !== toDir;
    if (moved) {
      fs.mkdirSync(path.dirname(toDir), { recursive: true, mode: 0o700 });
      fs.renameSync(fromDir, toDir);
    }
    try {
      if (!fs.existsSync(toFile)) throw new Error(`skill file missing after move: ${toFile}`);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE skills SET status = ?, path = ?, updated_at = ? WHERE id = ?').run(toStatus, toFile, Date.now(), row.id);
        db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)').run(row.id, `status:${toStatus}`, 'cli', Date.now());
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw error;
      }
    } catch (error) {
      if (moved) {
        try {
          if (fs.existsSync(toDir)) fs.rmSync(toDir, { recursive: true, force: true });
          fs.renameSync(fromDir, toDir);
        } catch { /* best effort compensation */ }
      }
      return { error: error.message };
    }
  }
  return { skill: { ...row, status: toStatus, path: toFile }, from: fromDir, to: toDir };
}

export function repairSkills(db, p, { dryRun = false } = {}) {
  const report = { dryRun, journal: [], statusChanges: [], issues: [] };
  const journal = readSkillsJournal(p);
  const remaining = [];
  for (const entry of journal) {
    if (!entry || !entry.name || !entry.target) continue;
    const targetFile = path.join(entry.target, 'SKILL.md');
    const backupDir = entry.backup && fs.existsSync(entry.backup) ? entry.backup : null;
    const targetValid = fs.existsSync(targetFile) && Boolean(parseSkillFile(targetFile));
    if (!targetValid && backupDir) {
      if (!dryRun) {
        fs.rmSync(entry.target, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(entry.target), { recursive: true, mode: 0o700 });
        fs.cpSync(backupDir, entry.target, { recursive: true });
      }
      report.journal.push({ name: entry.name, action: dryRun ? 'would-restore-backup' : 'restored-backup', target: entry.target });
      continue;
    }
    if (targetValid) {
      report.journal.push({ name: entry.name, action: dryRun ? 'would-finish-journal' : 'finished-journal', target: entry.target });
      continue;
    }
    report.journal.push({ name: entry.name, action: dryRun ? 'would-drop-journal' : 'dropped-journal', target: entry.target });
    if (entry.stage) fs.rmSync(entry.stage, { recursive: true, force: true });
  }
  if (!dryRun && journal.length) writeSkillsJournal(p, remaining);

  const rows = db.prepare("SELECT * FROM skills WHERE status = 'active'").all();
  for (const row of rows) {
    const parsed = row.path && fs.existsSync(row.path) ? parseSkillFile(row.path) : null;
    let problem = null;
    if (!row.path || !fs.existsSync(row.path)) problem = 'missing-file';
    else if (!parsed) problem = 'invalid-file';
    else {
      const errors = validateSkillContent({
        name: parsed.meta?.name ?? row.name,
        description: parsed.meta?.description ?? row.description ?? '',
        body: parsed.body,
      });
      if (errors.length) problem = `invalid-content: ${errors.join('; ')}`;
    }
    if (!problem) continue;
    report.issues.push({ name: row.name, problem, path: row.path });
    if (!dryRun) {
      db.prepare("UPDATE skills SET status = 'inactive', updated_at = ? WHERE id = ?").run(Date.now(), row.id);
      db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)').run(row.id, 'repair:inactive', problem, Date.now());
    }
    report.statusChanges.push({ name: row.name, from: 'active', to: 'inactive', reason: problem });
  }
  return { ...report, ok: report.issues.length === 0 };
}

function walkSkillFiles(root) {
  const files = [];
  const visit = (dir, depth) => {
    if (depth > 8 || files.length >= 2000) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(full, depth + 1);
      else if (entry.isFile()) files.push(path.relative(root, full));
    }
  };
  visit(root, 0);
  return files;
}

export function auditSkill(file) {
  const parsed = parseSkillFile(file);
  if (!parsed) return { errors: [`could not read: ${file}`], scripts: [], files: 0 };
  const errors = validateSkillContent({
    name: parsed.meta.name,
    description: parsed.meta.description ?? '',
    body: parsed.body,
  });
  const root = path.dirname(file);
  const files = walkSkillFiles(root);
  const scripts = files.filter((entry) => /\.(sh|bash|js|mjs|cjs|py|rb|pl)$/i.test(entry));
  const secretFiles = [];
  for (const entry of files) {
    const full = path.join(path.dirname(file), entry);
    try {
      if (fs.statSync(full).size > 512 * 1024) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (SECRET_PATTERNS.some((re) => re.test(text))) secretFiles.push(entry);
    } catch { /* ignore */ }
  }
  return {
    name: parsed.meta.name,
    description: parsed.meta.description ?? '',
    errors: [...errors, ...secretFiles.map((f) => `secret in file: ${f}`)],
    scripts,
    files: files.length,
  };
}

export const SKILL_ROUTER_NAME = 'skill-router';

export function routerSkillRoot(p) {
  return path.join(p.skillsDir, 'router');
}

export function routerSkillDir(p) {
  return path.join(routerSkillRoot(p), SKILL_ROUTER_NAME);
}

export function skillsRouterEnabled(p) {
  return loadConfig(p).skillsRouter?.enabled === true;
}

export function skillRowCategory(row) {
  const explicit = normalizeSkillCategory(row?.category);
  if (explicit) return explicit;
  const parsed = row?.path && fs.existsSync(row.path) ? parseSkillFile(row.path) : null;
  return inferSkillCategory({
    name: row?.name ?? '',
    description: row?.description ?? '',
    path: row?.path ?? null,
    meta: parsed?.meta ?? null,
  });
}

export function withSkillCategory(row) {
  return row ? { ...row, category: skillRowCategory(row) } : row;
}

export function listSkillsWithCategory(db, { category = null, status = null, query = '' } = {}) {
  const wanted = category === null || category === undefined || category === ''
    ? null
    : normalizeSkillCategory(category);
  if (category !== null && category !== undefined && category !== '' && !wanted) {
    throw new Error(`Unknown category: ${category}. Categories are fixed; a person must add new ones to the registry.`);
  }
  const needle = String(query ?? '').trim().toLowerCase();
  const rows = db.prepare('SELECT * FROM skills ORDER BY status, name').all()
    .filter((row) => !status || row.status === status)
    .map(withSkillCategory)
    .filter((row) => !wanted || row.category === wanted)
    .filter((row) => !needle || `${row.name} ${row.description ?? ''} ${row.category}`.toLowerCase().includes(needle));
  return rows;
}

export function skillCategoriesView(db, { p = null, projectRows = [] } = {}) {
  const rows = db.prepare("SELECT * FROM skills WHERE status = 'active'").all().map(withSkillCategory);
  const projectActive = projectRows.filter((row) => !row.status || row.status === 'active').map(withSkillCategory);
  return {
    enabled: p ? skillsRouterEnabled(p) : false,
    router: SKILL_ROUTER_NAME,
    categories: categorySummary([...rows, ...projectActive]),
    registry: SKILL_CATEGORIES,
  };
}

export function setSkillCategory(db, name, category) {
  const slug = slugify(name);
  if (!slug) throw new Error('Skill name is required');
  if (!isSkillCategory(category)) {
    throw new Error(`Unknown category: ${category}. Categories are fixed; a person must add new ones to the registry.`);
  }
  const row = db.prepare('SELECT * FROM skills WHERE name = ?').get(slug);
  if (!row) throw new Error(`Skill not found: ${slug}`);
  db.prepare('UPDATE skills SET category = ?, updated_at = ? WHERE id = ?').run(category, Date.now(), row.id);
  return { name: slug, category, skill: withSkillCategory(db.prepare('SELECT * FROM skills WHERE id = ?').get(row.id)) };
}

export function writeRouterSkill(p, rows = [], { dryRun = false } = {}) {
  const dir = routerSkillDir(p);
  const file = path.join(dir, 'SKILL.md');
  const content = renderRouterSkill({ categories: categorySummary(rows) });
  if (!dryRun) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomic(file, content);
  }
  return file;
}

export function removeRouterSkill(p, { dryRun = false } = {}) {
  if (!dryRun) fs.rmSync(routerSkillRoot(p), { recursive: true, force: true });
  return routerSkillDir(p);
}

function withinPath(value, root) {
  return Boolean(value && root && (value === root || value.startsWith(`${root}${path.sep}`)));
}

function syncProjectBbLinksForRouter(db, p, { enabled, dryRun = false } = {}) {
  const report = { linked: [], removed: [] };
  let projects = [];
  try {
    projects = db.prepare('SELECT id, path FROM projects WHERE path IS NOT NULL').all();
  } catch {
    return report;
  }
  let hasTable = false;
  try {
    hasTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_skills'").get());
  } catch { hasTable = false; }
  for (const project of projects) {
    if (!project.path) continue;
    const sourceRoot = path.resolve(project.path, '.agents', 'skills');
    const targetDir = path.join(project.path, '.bb', 'skills');
    if (enabled) {
      if (!fs.existsSync(targetDir)) continue;
      for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
        if (!entry.isSymbolicLink()) continue;
        const link = path.join(targetDir, entry.name);
        const resolved = (() => { try { return path.resolve(targetDir, fs.readlinkSync(link)); } catch { return null; } })();
        if (!withinPath(resolved, sourceRoot)) continue;
        if (!dryRun) fs.unlinkSync(link);
        report.removed.push(link);
      }
      continue;
    }
    if (!hasTable) continue;
    const rows = db.prepare("SELECT * FROM project_skills WHERE project_id = ? AND status = 'active'").all(project.id);
    for (const row of rows) {
      const desired = path.resolve(path.dirname(row.path));
      if (!fs.existsSync(desired)) continue;
      const link = path.join(targetDir, row.name);
      const existing = fs.lstatSync(link, { throwIfNoEntry: false });
      if (existing) {
        const resolved = existing.isSymbolicLink()
          ? (() => { try { return path.resolve(targetDir, fs.readlinkSync(link)); } catch { return null; } })()
          : null;
        if (resolved === desired) continue;
        if (!existing.isSymbolicLink() || !withinPath(resolved, sourceRoot)) continue;
        if (!dryRun) fs.unlinkSync(link);
      }
      if (!dryRun) {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.symlinkSync(path.relative(targetDir, desired), link, 'dir');
      }
      report.linked.push(link);
    }
  }
  return report;
}

export function applySkillsRouter(db, p, targets, { enabled, dryRun = false } = {}) {
  if (!dryRun) updateConfig(p, config => ({
    ...config, skillsRouter: { ...(config.skillsRouter ?? {}), enabled: Boolean(enabled) },
  }));
  const rows = db.prepare("SELECT * FROM skills WHERE status = 'active' AND origin IN ('agent', 'external', 'system')").all();
  if (enabled) writeRouterSkill(p, rows, { dryRun });
  else removeRouterSkill(p, { dryRun });
  const linked = linkSkillsToAgents(db, p, targets, { dryRun });
  const projectLinks = syncProjectBbLinksForRouter(db, p, { enabled, dryRun });
  return {
    enabled: Boolean(enabled),
    router: SKILL_ROUTER_NAME,
    linked,
    projectLinks,
    categories: categorySummary(rows),
    dryRun,
  };
}

export function detachManagedSkillLinks(p, targets, { dryRun = false } = {}) {
  const managedRoots = [p?.activeSkillsDir, p?.systemSkillsDir]
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  const routerRoot = p?.skillsDir ? path.resolve(routerSkillRoot(p)) : null;
  const dirs = [...new Set(targets.map((target) => (typeof target === 'string' ? target : target?.path)).filter(Boolean))];
  const report = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = path.join(dir, entry.name);
      let resolved = null;
      try {
        resolved = path.resolve(dir, fs.readlinkSync(link));
      } catch {
        continue;
      }
      if (!managedRoots.some((root) => withinPath(resolved, root)) && !withinPath(resolved, routerRoot)) continue;
      if (!dryRun) fs.unlinkSync(link);
      report.push({ target: link, source: resolved, action: dryRun ? 'would-remove' : 'removed' });
    }
  }
  return report;
}

export function detachProjectBbSkillLinks(projects, { dryRun = false } = {}) {
  const report = [];
  for (const project of projects ?? []) {
    if (!project?.path) continue;
    const sourceRoot = path.resolve(project.path, '.agents', 'skills');
    const targetDir = path.join(project.path, '.bb', 'skills');
    if (!fs.existsSync(targetDir)) continue;
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const link = path.join(targetDir, entry.name);
      let resolved = null;
      try {
        resolved = path.resolve(targetDir, fs.readlinkSync(link));
      } catch {
        continue;
      }
      if (!withinPath(resolved, sourceRoot)) continue;
      if (!dryRun) fs.unlinkSync(link);
      report.push({ target: link, source: resolved, action: dryRun ? 'would-remove' : 'removed' });
    }
  }
  return report;
}

export function linkSkillsToAgents(db, p, targets, { dryRun = false, names = null } = {}) {
  const report = [];
  const rows = db.prepare("SELECT * FROM skills WHERE status = 'active' AND origin IN ('agent', 'external', 'system')").all();
  const selected = names ? rows.filter((row) => names.includes(row.name)) : rows;
  const activeNames = new Set(rows.map((row) => row.name));
  // Both managed roots: system skills and skills installed on top are linked
  // into agent dirs, but stay in separate directories on disk.
  const managedRoots = [p?.activeSkillsDir, p?.systemSkillsDir]
    .filter(Boolean)
    .map((dir) => path.resolve(dir));
  const routerRootPath = p?.skillsDir ? path.resolve(routerSkillRoot(p)) : null;
  const routerEnabled = Boolean(p) && skillsRouterEnabled(p);
  const targetDirs = targets.map((target) => (typeof target === 'string' ? target : target.path));
  const resolvedTarget = (link, dir) => {
    try {
      return path.resolve(dir, fs.readlinkSync(link));
    } catch {
      return null;
    }
  };
  const within = (value, root) => Boolean(value && root && (value === root || value.startsWith(`${root}${path.sep}`)));
  if (routerEnabled) {
    const routerFile = writeRouterSkill(p, rows, { dryRun });
    const routerDir = path.dirname(routerFile);
    for (const dir of targetDirs) {
      if (fs.existsSync(dir)) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isSymbolicLink() || entry.name === SKILL_ROUTER_NAME) continue;
          const link = path.join(dir, entry.name);
          const resolved = resolvedTarget(link, dir);
          if (managedRoots.some((root) => within(resolved, root))) {
            if (!dryRun) fs.unlinkSync(link);
            report.push({ target: link, action: 'removed' });
          }
        }
      }
      const link = path.join(dir, SKILL_ROUTER_NAME);
      const existing = fs.lstatSync(link, { throwIfNoEntry: false });
      if (existing) {
        const resolved = existing.isSymbolicLink() ? resolvedTarget(link, dir) : null;
        if (resolved && path.resolve(resolved) === path.resolve(routerDir)) {
          report.push({ target: link, action: 'kept' });
          continue;
        }
        if (existing.isSymbolicLink() && within(resolved, routerRootPath)) {
          if (!dryRun) fs.unlinkSync(link);
        } else {
          report.push({ target: link, action: 'conflict-skipped' });
          continue;
        }
      }
      if (!dryRun) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.symlinkSync(path.resolve(routerDir), link, 'dir');
      }
      report.push({ target: link, action: 'linked' });
    }
    return report;
  }
  for (const dir of targetDirs) {
    // Turning the router off restores the direct catalog and removes the router link.
    const routerLink = path.join(dir, SKILL_ROUTER_NAME);
    const routerExisting = fs.lstatSync(routerLink, { throwIfNoEntry: false });
    if (routerExisting?.isSymbolicLink()) {
      const resolved = resolvedTarget(routerLink, dir);
      if (within(resolved, routerRootPath)) {
        if (!dryRun) fs.unlinkSync(routerLink);
        report.push({ target: routerLink, action: 'removed' });
      }
    }
    for (const row of selected) {
      const link = path.join(dir, row.name);
      const src = path.dirname(row.path);
      if (!fs.existsSync(src)) continue;
      const existing = fs.lstatSync(link, { throwIfNoEntry: false });
      if (existing) {
        const isOurs = existing.isSymbolicLink() && path.resolve(dir, fs.readlinkSync(link)) === path.resolve(src);
        if (isOurs) continue;
        report.push({ target: link, action: 'conflict-skipped' });
        continue;
      }
      if (!dryRun) {
        fs.mkdirSync(dir, { recursive: true });
        fs.symlinkSync(path.resolve(src), link, 'dir');
      }
      report.push({ target: link, action: 'linked' });
    }
    if (!names && managedRoots.length && fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isSymbolicLink() || activeNames.has(entry.name)) continue;
        const link = path.join(dir, entry.name);
        const resolved = resolvedTarget(link, dir);
        if (!managedRoots.some((root) => within(resolved, root))) continue;
        if (!dryRun) fs.unlinkSync(link);
        report.push({ target: link, action: 'removed' });
      }
    }
  }
  return report;
}

export function officialSkillsSearch(query, { offline = false } = {}) {
  if (offline) return { skipped: true, reason: 'offline' };
  try {
    const output = execFileSync('npx', ['--yes', '--package=skills', '--', 'skills', 'find', String(query)], {
      encoding: 'utf8',
      timeout: 20000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { output: redact(output).slice(0, 4000) };
  } catch (error) {
    return { error: error.message };
  }
}
