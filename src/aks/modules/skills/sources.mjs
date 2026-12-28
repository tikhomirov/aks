import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureDirs, repoRoot } from '../../paths.mjs';
import { transaction } from '../../db.mjs';
import { parseSkillFile, SKILL_LIMITS, validateSkillContent } from './index.mjs';
import { inferSkillCategory, normalizeSkillCategory } from './categories.mjs';
import { now, readJson, sha1, writeFileAtomic, writeJson } from '../../util.mjs';

const DEFAULT_MANIFEST = path.join(repoRoot, 'skills', 'sources.json');
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', 'in-dev']);

function globMatch(pattern, value) {
  const escaped = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(value);
}

function sourceSlug(name) {
  const slug = String(name).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
  if (slug === '.' || slug === '..') throw new Error(`Unsafe skill source name: ${name}`);
  return slug;
}

export function safeGitRef(ref) {
  if (!ref) return null;
  const value = String(ref);
  if (value.startsWith('-') || value.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(value)) {
    throw new Error(`Unsafe git ref: ${ref}`);
  }
  return value;
}

function expandHome(value) {
  if (!value) return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function resolveSourceUrl(source) {
  if (source.own && (process.env.AKS_SKILLS_REPO_URL || process.env.AKS_SKILLS_REPO)) {
    return process.env.AKS_SKILLS_REPO_URL || process.env.AKS_SKILLS_REPO;
  }
  return source.url ?? null;
}

function resolveLocalRoot(source) {
  const url = resolveSourceUrl(source);
  if (source.type === 'local' && source.path) {
    const value = expandHome(source.path);
    return path.isAbsolute(value) ? value : path.resolve(repoRoot, value);
  }
  if (!url) return null;
  if (url.startsWith('file://')) return fileURLToPath(url);
  const value = expandHome(url);
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    return path.resolve(repoRoot, value);
  }
  return null;
}

function git(args, cwd = undefined) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `git ${args[0]} failed`).trim());
  return result.stdout.trim();
}

function resolveCommit(dir) {
  try {
    return git(['rev-parse', 'HEAD'], dir);
  } catch {
    return null;
  }
}

function isCommitRef(ref) {
  return Boolean(ref && /^[0-9a-f]{7,40}$/i.test(ref));
}

function verifyCommit(dir, ref, fallbackMessage = 'requested ref was not checked out') {
  const actual = resolveCommit(dir);
  if (!actual) throw new Error(fallbackMessage);
  if (isCommitRef(ref) && !actual.toLowerCase().startsWith(String(ref).toLowerCase())) {
    throw new Error(`Requested commit ${ref} was not checked out (got ${actual})`);
  }
  return actual;
}

function canonicalSourceUrl(source) {
  const url = resolveSourceUrl(source);
  if (!url) return null;
  if (url.startsWith('file://')) {
    try { return `file://${fs.realpathSync(fileURLToPath(url))}`; } catch { return url; }
  }
  if (url.startsWith('/') || url.startsWith('./') || url.startsWith('../')) {
    const resolved = path.resolve(repoRoot, expandHome(url));
    try { return fs.realpathSync(resolved); } catch { return resolved; }
  }
  return url.replace(/\/+$/, '');
}

function cacheMetaFile(cacheDir) {
  return path.join(cacheDir, '.aks-source.json');
}

function readCacheMeta(cacheDir) {
  return readJson(cacheMetaFile(cacheDir), null);
}

function writeCacheMeta(cacheDir, meta) {
  writeFileAtomic(cacheMetaFile(cacheDir), `${JSON.stringify(meta, null, 2)}\n`);
}

function cloneSource(url, dir, ref) {
  const safeRef = safeGitRef(ref);
  if (!url || String(url).startsWith('-')) throw new Error(`Unsafe git url: ${url}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  fs.rmSync(dir, { recursive: true, force: true });
  let args;
  if (safeRef && isCommitRef(safeRef)) {
    // A shallow clone of the default branch cannot checkout an arbitrary
    // commit. Clone without checkout, then detach to the requested commit.
    args = ['clone', '--no-checkout', url, dir];
  } else if (safeRef) {
    args = ['clone', '--depth', '1', '--branch', safeRef, url, dir];
  } else {
    args = ['clone', '--depth', '1', url, dir];
  }
  const direct = spawnSync('git', args, { encoding: 'utf8' });
  if (direct.status !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    const fallback = spawnSync('git', ['clone', '--no-checkout', url, dir], { encoding: 'utf8' });
    if (fallback.status !== 0) throw new Error((fallback.stderr || fallback.stdout || direct.stderr || 'git clone failed').trim());
  }
  if (safeRef) {
    try {
      git(['checkout', '-q', '--detach', safeRef], dir);
    } catch (error) {
      // A shallow branch clone may not contain the requested commit; fetch it.
      git(['fetch', '--depth', '1', 'origin', safeRef], dir);
      git(['checkout', '-q', '--detach', safeRef], dir);
    }
    verifyCommit(dir, safeRef);
  } else {
    git(['checkout', '-q', '--detach', 'HEAD'], dir);
  }
  return resolveCommit(dir);
}

function updateSource(dir, ref) {
  const safeRef = safeGitRef(ref);
  const previous = resolveCommit(dir);
  try {
    if (safeRef && isCommitRef(safeRef)) {
      try {
        git(['fetch', '--depth', '1', 'origin', safeRef], dir);
      } catch {
        git(['fetch', 'origin'], dir);
      }
      git(['checkout', '-q', '--detach', safeRef], dir);
      verifyCommit(dir, safeRef);
    } else {
      git(['fetch', '--depth', '1', 'origin', ...(safeRef ? [safeRef] : ['HEAD'])], dir);
      git(['checkout', '-q', '--detach', 'FETCH_HEAD'], dir);
    }
  } catch (error) {
    if (previous) {
      try { git(['checkout', '-q', '--detach', previous], dir); } catch { /* keep best effort */ }
    }
    throw error;
  }
  return resolveCommit(dir);
}

function assertSkillDirValid(dir) {
  const file = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(file)) throw new Error(`Skill file missing: ${file}`);
  const parsed = parseSkillFile(file);
  if (!parsed) throw new Error(`Skill file unreadable: ${file}`);
  const name = String(parsed.meta?.name ?? '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(name)) {
    throw new Error(`Invalid skill name in ${file}: ${name || '(empty)'}`);
  }
  // Synced third-party skills may predate current length/trigger guidelines;
  // keep the security invariant (no secrets) and structural validity.
  const secretErrors = validateSkillContent({
    name,
    description: parsed.meta?.description ?? '',
    body: parsed.body,
  }).filter((error) => error.startsWith('secret'));
  if (secretErrors.length) throw new Error(`Invalid skill ${name}: ${secretErrors.join('; ')}`);
  return parsed;
}

function localGitCache(source, root, p, { dryRun = false, offline = false, update = false } = {}) {
  const ref = safeGitRef(source.ref);
  const url = canonicalSourceUrl(source);
  const cacheDir = path.join(p.sourcesDir, sourceSlug(source.name));
  const meta = readCacheMeta(cacheDir);
  const cacheValid = Boolean(
    meta
    && meta.url === url
    && (meta.ref ?? null) === (ref ?? null)
    && fs.existsSync(path.join(cacheDir, '.git')),
  );
  if (!cacheValid) {
    if (dryRun) return { cacheDir, status: 'would-clone', commit: null };
    if (offline) throw new Error('cache is missing for the requested origin/ref and offline mode is enabled');
    fs.rmSync(cacheDir, { recursive: true, force: true });
    const cloned = cloneSource(root, cacheDir, ref);
    const commit = cloned ?? verifyCommit(cacheDir, ref);
    writeCacheMeta(cacheDir, { url, ref: ref ?? null, commit });
    return { cacheDir, commit };
  }
  let commit = meta.commit ?? resolveCommit(cacheDir);
  if (update) {
    if (dryRun) return { cacheDir, status: 'would-update', commit };
    if (!offline) {
      const updated = updateSource(cacheDir, ref);
      commit = updated ?? verifyCommit(cacheDir, ref);
      writeCacheMeta(cacheDir, { url, ref: ref ?? null, commit });
    }
  } else {
    commit = verifyCommit(cacheDir, ref);
  }
  return { cacheDir, commit };
}

function skillsJournalFile(p) {
  return path.join(p.dataDir, 'skills-journal.json');
}

function readSkillsJournal(p) {
  return readJson(skillsJournalFile(p), { version: 1, pending: [] });
}

function writeSkillsJournal(p, journal) {
  writeFileAtomic(skillsJournalFile(p), `${JSON.stringify(journal, null, 2)}\n`);
}

function applySkillAtomically(db, p, skill, { origin, locked, sourceUrl, version, hash, action, row }) {
  // AKS system skills live in their own directory and never mix with skills
  // installed on top from external sources or agent drafts.
  const root = origin === 'system' ? p.systemSkillsDir : p.activeSkillsDir;
  const target = path.join(root, skill.name);
  const stageRoot = path.join(p.cacheDir, 'skills-staging');
  fs.mkdirSync(stageRoot, { recursive: true, mode: 0o700 });
  const stage = path.join(stageRoot, `${skill.name}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.cpSync(skill.dir, stage, { recursive: true });
  try {
    assertSkillDirValid(stage);
    const backup = fs.existsSync(target)
      ? backupSkillDir(p, skill.name)
      : null;
    const journal = readSkillsJournal(p);
    const entry = {
      id: `${skill.name}:${Date.now()}`,
      name: skill.name,
      action,
      target,
      backup,
      startedAt: now(),
    };
    journal.pending = [...(journal.pending ?? []), entry];
    writeSkillsJournal(p, journal);
    let moved = false;
    try {
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(stage, target);
      moved = true;
      assertSkillDirValid(target);
      if (db) {
        transaction(db, () => {
          upsertManagedSkill(db, p, skill, { origin, locked, sourceUrl, version, hash });
        });
      }
      const remaining = readSkillsJournal(p);
      remaining.pending = (remaining.pending ?? []).filter((item) => item.id !== entry.id);
      writeSkillsJournal(p, remaining);
      return backup;
    } catch (error) {
      if (moved) {
        fs.rmSync(target, { recursive: true, force: true });
        if (backup && fs.existsSync(backup)) fs.cpSync(backup, target, { recursive: true });
      }
      const remaining = readSkillsJournal(p);
      remaining.pending = (remaining.pending ?? []).filter((item) => item.id !== entry.id);
      writeSkillsJournal(p, remaining);
      throw error;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function discoverSkills(root) {
  const found = [];
  const visit = (dir, depth) => {
    if (depth > 5) return;
    const file = path.join(dir, 'SKILL.md');
    if (fs.existsSync(file)) {
      const parsed = parseSkillFile(file);
      const name = String(parsed?.meta?.name ?? '').trim();
      if (parsed && /^[a-z0-9][a-z0-9-]{1,60}$/.test(name)) {
        const description = String(parsed.meta.description ?? '').trim();
        found.push({
          name,
          dir,
          description,
          category: inferSkillCategory({ name, description, path: dir, meta: parsed.meta }),
        });
      }
      return;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      visit(path.join(dir, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return found;
}

function hashSkillDir(dir) {
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name) || entry.name === '.DS_Store' || entry.name === 'metadata.json') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  visit(dir);
  files.sort((a, b) => path.relative(dir, a).localeCompare(path.relative(dir, b)));
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    const rel = path.relative(dir, file).split(path.sep).join('/');
    const content = fs.readFileSync(file);
    hash.update(rel);
    hash.update('\0');
    hash.update(String(content.length));
    hash.update('\0');
    hash.update(content);
  }
  return hash.digest('hex');
}

export function loadSkillSources(p, { manifest = null } = {}) {
  const candidates = [
    manifest,
    path.join(p.configDir, 'skills.sources.json'),
    DEFAULT_MANIFEST,
  ].filter(Boolean);
  for (const file of candidates) {
    const data = readJson(file, null);
    if (data && Array.isArray(data.sources)) return { ...data, file };
  }
  return { version: 1, sources: [], file: null };
}

function upsertManagedSkill(db, p, skill, { origin, locked, sourceUrl, version, hash }) {
  const root = origin === 'system' ? p.systemSkillsDir : p.activeSkillsDir;
  const file = path.join(root, skill.name, 'SKILL.md');
  const timestamp = now();
  const existing = db.prepare('SELECT * FROM skills WHERE name = ?').get(skill.name);
  const category = normalizeSkillCategory(existing?.category) ?? normalizeSkillCategory(skill.category) ?? inferSkillCategory({ name: skill.name, description: skill.description, path: skill.dir });
  if (existing) {
    db.prepare(`UPDATE skills SET path = ?, origin = ?, status = 'active', scope = 'global', description = ?, category = ?, hash = ?, version = ?, source_url = ?, locked = ?, updated_at = ? WHERE id = ?`)
      .run(file, origin, skill.description, category, hash, version, sourceUrl, locked ? 1 : 0, timestamp, existing.id);
    db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)')
      .run(existing.id, 'synced', sourceUrl, timestamp);
    return existing.id;
  }
  const inserted = db.prepare(`INSERT INTO skills(name, path, origin, status, scope, description, category, hash, version, source_url, locked, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(skill.name, file, origin, 'active', 'global', skill.description, category, hash, version, sourceUrl, locked ? 1 : 0, timestamp, timestamp);
  const id = Number(inserted.lastInsertRowid);
  db.prepare('INSERT INTO skill_events(skill_id, action, note, created_at) VALUES(?,?,?,?)')
    .run(id, 'synced', sourceUrl, timestamp);
  return id;
}

function backupSkillDir(p, name) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(p.archiveDir, 'skills-conflicts', `${name}-${stamp}`);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.cpSync(path.join(p.activeSkillsDir, name), target, { recursive: true });
  return target;
}

function skillInstallDir(p, origin) {
  return origin === 'system' ? p.systemSkillsDir : p.activeSkillsDir;
}

export function syncSkills(db, p, { dryRun = false, offline = false, update = false, manifest = null, force = false } = {}) {
  const loaded = loadSkillSources(p, { manifest });
  const report = {
    ok: true,
    dryRun,
    offline,
    manifest: loaded.file,
    installed: [],
    updated: [],
    kept: [],
    conflicts: [],
    skipped: [],
    sources: [],
    errors: [],
  };
  if (!loaded.file || loaded.sources.length === 0) {
    report.ok = false;
    report.errors.push('Skills sources manifest not found (skills/sources.json)');
    return report;
  }
  if (!dryRun) ensureDirs(p);
  const lock = readJson(p.skillsLock, { version: 1, sources: {}, skills: {} });
  const nextLock = {
    version: 1,
    updatedAt: new Date().toISOString(),
    sources: { ...(lock.sources ?? {}) },
    skills: { ...(lock.skills ?? {}) },
  };

  for (const source of loaded.sources) {
    if (!source || !source.name || source.enabled === false) continue;
    const origin = source.origin ?? (source.type === 'local' ? 'system' : 'external');
    const locked = source.locked ?? origin === 'system';
    const sourceReport = { name: source.name, type: source.type ?? 'git', origin, status: 'ok', skills: 0 };
    report.sources.push(sourceReport);

    let root = resolveLocalRoot(source);
    let isLocalSource = Boolean(root);
    let commit = null;
    const url = resolveSourceUrl(source);
    const canonical = canonicalSourceUrl(source);

    if (root) {
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        sourceReport.status = 'missing';
        if (origin === 'system') {
          report.ok = false;
          report.errors.push(`${source.name}: directory not found: ${root}`);
        } else {
          report.skipped.push({ source: source.name, reason: 'missing', path: root });
        }
        continue;
      }
      const isGit = fs.existsSync(path.join(root, '.git')) && Boolean(source.ref);
      if (isGit) {
        try {
          const cached = localGitCache(source, root, p, { dryRun, offline, update });
          if (cached.status === 'would-clone' || cached.status === 'would-update') {
            sourceReport.status = cached.status;
            sourceReport.commit = cached.commit;
            sourceReport.url = canonical;
            continue;
          }
          root = cached.cacheDir;
          commit = cached.commit;
          isLocalSource = false;
          sourceReport.root = root;
          sourceReport.cached = true;
        } catch (error) {
          sourceReport.status = 'error';
          sourceReport.error = error.message;
          report.ok = false;
          report.errors.push(`${source.name}: ${error.message}`);
          continue;
        }
      } else {
        commit = resolveCommit(root);
        sourceReport.root = root;
      }
    } else {
      if (!url) {
        sourceReport.status = 'missing-url';
        report.ok = false;
        report.errors.push(`${source.name}: url not specified`);
        continue;
      }
      const cacheDir = path.join(p.sourcesDir, sourceSlug(source.name));
      const cacheExists = fs.existsSync(path.join(cacheDir, '.git'));
      const meta = cacheExists ? readCacheMeta(cacheDir) : null;
      const requestedRef = safeGitRef(source.ref);
      const cacheMatches = Boolean(
        meta
        && meta.url === canonical
        && (meta.ref ?? null) === (requestedRef ?? null),
      );
      if (!cacheExists || !cacheMatches) {
        if (dryRun) {
          sourceReport.status = cacheExists ? 'would-reclone' : 'would-clone';
          sourceReport.url = canonical;
          continue;
        }
        if (offline && cacheExists) {
          sourceReport.status = 'cache-origin-mismatch';
          report.ok = false;
          report.errors.push(`${source.name}: cache origin/ref differs from manifest and offline mode is enabled`);
          continue;
        }
        if (offline) {
          sourceReport.status = 'skipped-offline';
          report.skipped.push({ source: source.name, reason: 'offline', url: canonical });
          continue;
        }
        try {
          fs.rmSync(cacheDir, { recursive: true, force: true });
          commit = cloneSource(url, cacheDir, source.ref);
          writeCacheMeta(cacheDir, { url: canonical, ref: requestedRef ?? null, commit });
        } catch (error) {
          sourceReport.status = 'error';
          sourceReport.error = error.message;
          report.ok = false;
          report.errors.push(`${source.name}: ${error.message}`);
          continue;
        }
      } else if (update) {
        if (dryRun) {
          sourceReport.status = 'would-update';
        } else if (offline) {
          sourceReport.status = 'cached-offline';
        } else {
          try {
            const updated = updateSource(cacheDir, source.ref);
            commit = updated ?? verifyCommit(cacheDir, requestedRef);
            writeCacheMeta(cacheDir, { url: canonical, ref: requestedRef ?? null, commit });
          } catch (error) {
            sourceReport.status = 'error';
            sourceReport.error = error.message;
            report.ok = false;
            report.errors.push(`${source.name}: ${error.message}`);
            continue;
          }
        }
      } else {
        try {
          commit = verifyCommit(cacheDir, requestedRef);
        } catch (error) {
          sourceReport.status = 'error';
          sourceReport.error = error.message;
          report.ok = false;
          report.errors.push(`${source.name}: ${error.message}`);
          continue;
        }
      }
      if (!commit) commit = resolveCommit(cacheDir);
      root = cacheDir;
      sourceReport.commit = commit;
      sourceReport.url = canonical;
    }

    if (!root) continue;
    sourceReport.commit = commit;
    const discovered = discoverSkills(root);
    const selected = discovered.filter((skill) => {
      if (source.include?.length && !source.include.some((pattern) => globMatch(pattern, skill.name))) return false;
      if (source.exclude?.some((pattern) => globMatch(pattern, skill.name))) return false;
      return true;
    });
    sourceReport.skills = selected.length;
    if (commit) nextLock.sources[source.name] = { url: canonical, ref: source.ref ?? null, commit };

    for (const skill of selected) {
      const target = path.join(skillInstallDir(p, origin), skill.name);
      const exists = fs.existsSync(target);
      const row = db ? db.prepare('SELECT * FROM skills WHERE name = ?').get(skill.name) : null;
      const sourceUrl = isLocalSource ? `file://${skill.dir}` : `${canonical}#${commit ?? source.ref ?? ''}`;
      const version = commit ? commit.slice(0, 12) : null;
      try {
        assertSkillDirValid(skill.dir);
      } catch (error) {
        report.errors.push(`${source.name}/${skill.name}: ${error.message}`);
        sourceReport.status = 'error';
        continue;
      }
      const sourceHash = hashSkillDir(skill.dir);

      if (row && !['system', 'external'].includes(row.origin)) {
        report.conflicts.push({ name: skill.name, source: source.name, reason: `origin:${row.origin}` });
        continue;
      }
      if (exists && !row && !force) {
        report.conflicts.push({ name: skill.name, source: source.name, reason: 'unmanaged-directory' });
        continue;
      }
      if (exists && row?.origin === 'system' && origin !== 'system') {
        report.conflicts.push({ name: skill.name, source: source.name, reason: 'system-locked' });
        continue;
      }
      if (exists && row?.locked && origin !== 'system') {
        report.conflicts.push({ name: skill.name, source: source.name, reason: 'locked' });
        continue;
      }

      let action = 'install';
      if (exists) {
        const currentHash = hashSkillDir(target);
        action = currentHash === sourceHash ? 'keep' : 'update';
      }
      if (dryRun) {
        if (action === 'keep') report.kept.push({ name: skill.name, source: source.name, origin });
        else if (action === 'update') report.updated.push({ name: skill.name, source: source.name, origin, dryRun: true });
        else report.installed.push({ name: skill.name, source: source.name, origin, dryRun: true });
        nextLock.skills[skill.name] = { source: source.name, commit, hash: sourceHash, origin, locked };
        continue;
      }

      if (action === 'keep' && row && row.origin === origin) {
        report.kept.push({ name: skill.name, source: source.name, origin });
      } else {
        if (!exists && db) {
          const active = db.prepare("SELECT COUNT(*) AS count FROM skills WHERE status = 'active'").get().count;
          if (active >= SKILL_LIMITS.active) {
            report.conflicts.push({ name: skill.name, source: source.name, reason: 'active-limit' });
            continue;
          }
        }
        try {
          const backup = applySkillAtomically(db, p, skill, {
            origin, locked, sourceUrl, version, hash: sourceHash, action, row,
          });
          if (action === 'keep') report.kept.push({ name: skill.name, source: source.name, origin });
          else if (action === 'update') report.updated.push({ name: skill.name, source: source.name, origin, backup });
          else report.installed.push({ name: skill.name, source: source.name, origin });
        } catch (error) {
          report.ok = false;
          report.errors.push(`${source.name}/${skill.name}: ${error.message}`);
          sourceReport.status = 'error';
          continue;
        }
      }
      nextLock.skills[skill.name] = { source: source.name, commit, hash: sourceHash, origin, locked };
    }
  }

  if (!dryRun) writeJson(p.skillsLock, nextLock);
  report.lockFile = p.skillsLock;
  report.ok = report.errors.length === 0;
  return report;
}

export function listSkillSources(p, { manifest = null } = {}) {
  const loaded = loadSkillSources(p, { manifest });
  const lock = readJson(p.skillsLock, { version: 1, sources: {}, skills: {} });
  const sources = loaded.sources.map((source) => {
    const cached = resolveSourceUrl(source) ?? source.path ?? null;
    const locked = lock.sources?.[source.name] ?? null;
    const skills = Object.entries(lock.skills ?? {}).filter(([, value]) => value.source === source.name).map(([name]) => name);
    return {
      name: source.name,
      type: source.type ?? 'git',
      url: cached,
      ref: source.ref ?? null,
      origin: source.origin ?? (source.type === 'local' ? 'system' : 'external'),
      include: source.include ?? null,
      exclude: source.exclude ?? null,
      commit: locked?.commit ?? null,
      skills,
    };
  });
  return { manifest: loaded.file, lockFile: p.skillsLock, sources };
}
