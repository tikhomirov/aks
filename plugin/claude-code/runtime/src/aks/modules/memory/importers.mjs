import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from '../../../../vendor/yaml/dist/index.js';
import { remember } from './index.mjs';
import { currentProject, projectById } from '../projects/index.mjs';
import { normalizeText } from '../../util.mjs';

function parseFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  let meta = {};
  let body = raw;
  if (match) {
    try { meta = parseYaml(match[1]) ?? {}; } catch { meta = {}; }
    body = raw.slice(match[0].length);
  }
  return { meta, body: normalizeText(body) };
}

function mapType(value) {
  const raw = String(value ?? '').toLowerCase();
  if (['feedback', 'correction'].includes(raw)) return 'feedback';
  if (['preference', 'user'].includes(raw)) return 'preference';
  if (['decision', 'project'].includes(raw)) return 'decision';
  if (['lesson', 'negative'].includes(raw)) return raw;
  if (raw === 'reference') return 'reference';
  return 'fact';
}

export function importMarkdown(db, { files = [], projectId = null, dryRun = false, source = 'legacy', privatePatterns } = {}) {
  const list = files.filter((file) => fs.existsSync(file) && path.basename(file) !== 'MEMORY.md' && file.endsWith('.md'));
  const results = [];
  let imported = 0;
  let skipped = 0;
  for (const file of list) {
    const { meta, body } = parseFile(file);
    if (!body) { skipped += 1; continue; }
    const name = meta.name || path.basename(file, '.md');
    const title = meta.description || meta.title || name;
    let scope = projectId ? 'project' : 'global';
    let type = mapType(meta.metadata?.type ?? meta.type);
    let expires = null;
    if (['NOW.md', 'STATE.md'].includes(path.basename(file))) {
      scope = 'task';
      type = 'state';
      expires = new Date(Date.now() + 7 * 86400000).toISOString();
    }
    let project = projectId ? projectById(db, projectId) : null;
    if (projectId && !project) throw new Error(`Unknown project: ${projectId}`);
    if (scope === 'global' && !projectId) {
      // Global memory is not tied to a project.
    }
    if (dryRun) {
      imported += 1;
      results.push({ file, action: 'would-import', scope, type, key: `legacy.${name}` });
      continue;
    }
    const result = remember(db, {
      scope,
      project: project?.id,
      type,
      key: `legacy.${name}`,
      title,
      text: body,
      status: 'active',
      confidence: 0.9,
      source: `${source}:${path.relative(process.cwd(), file)}`,
      expires,
      actor: 'import-markdown',
      privatePatterns,
    });
    results.push({ file, action: result.action, id: result.memory.id, scope, type, key: `legacy.${name}` });
    imported += 1;
  }
  return { total: list.length, imported, skipped, results, dryRun };
}

const RESERVED = new Set(['TASKS.md', 'INDEX.md', 'glossary.md', 'quality.yml', 'quality.md']);

export function defaultMarkdownFiles({ cwd = process.cwd() } = {}) {
  const files = [];
  const globalDir = path.join(cwd, 'Memory');
  if (fs.existsSync(globalDir)) {
    for (const name of fs.readdirSync(globalDir).sort()) {
      if (name.endsWith('.md') && name !== 'MEMORY.md') files.push(path.join(globalDir, name));
    }
  }
  const projectDir = [path.join(cwd, '.ai', 'handoff'), path.join(cwd, '.ai', 'HANDOFF'), path.join(cwd, '.ai', 'Memory')]
    .find((dir) => fs.existsSync(dir));
  if (fs.existsSync(projectDir)) {
    for (const name of fs.readdirSync(projectDir).sort()) {
      if (name.endsWith('.md') && !RESERVED.has(name)) files.push(path.join(projectDir, name));
    }
  }
  return files;
}
