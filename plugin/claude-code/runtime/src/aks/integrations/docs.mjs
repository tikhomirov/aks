// Docs push core for Confluence Server/DC. Bindings live in tracker_projects
// with direction='off' and config.kind='confluence_space', so tracker outbox,
// sync and pull never select them. doc_links stores the last pushed page state.

import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.mjs';
import { transaction } from '../db.mjs';
import { hashText, now as currentNow, redact, truncate, slugify, writeFileAtomic } from '../util.mjs';
import { projectById } from '../modules/projects/index.mjs';
import { DOCUMENT_KNOWLEDGE_POLICIES, resolveSecret } from './config.mjs';
import { createDocAdapter } from './registry.mjs';
import { markdownToStorage, storageToMarkdown } from './confluence-format.mjs';
import { getTrackerAccount, publicBinding } from './tracker.mjs';

export const DOC_KINDS = Object.freeze(['report', 'knowledge', 'handoff']);
const DOC_BINDING_KIND = 'confluence_space';
const SPACE_KEY = /^[A-Za-z0-9_.~-]+$/;
const PAGE_ID = /^\d+$/;
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/;
const LABEL_LIMIT = 255;
const KNOWLEDGE_DIR = '.ai/knowledge';
const LEGACY_KNOWLEDGE_PREFIX = '.ai/Knowledge/';
const KNOWLEDGE_PREFIX = `${KNOWLEDGE_DIR}/`;
const KNOWLEDGE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9_-]*\.md$/;

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isDocsBindingConfig(config) {
  return String(config?.kind ?? '') === DOC_BINDING_KIND;
}

function normalizeSpace(value) {
  const space = String(value ?? '').trim();
  if (!space) throw new Error('Confluence space is required (--space DOCS)');
  if (!SPACE_KEY.test(space)) throw new Error(`Invalid Confluence space key: ${space}`);
  return space;
}

function normalizeRootPage(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const id = String(value).trim();
  if (!PAGE_ID.test(id)) throw new Error('Confluence root page id must be numeric (page id)');
  return id;
}

function normalizeKnowledgePolicyInput(value) {
  const policy = String(value ?? '').trim().toLowerCase();
  if (!DOCUMENT_KNOWLEDGE_POLICIES.includes(policy)) {
    throw new Error(`Knowledge pull policy must be one of: ${DOCUMENT_KNOWLEDGE_POLICIES.join('|')} (got: ${value ?? '(empty)'})`);
  }
  return policy;
}

function knowledgePolicyFromConfig(config) {
  const docs = config?.documents && typeof config.documents === 'object' && !Array.isArray(config.documents)
    ? config.documents
    : null;
  const raw = docs && docs.knowledge !== undefined ? docs.knowledge : config?.knowledge;
  return String(raw ?? 'off').trim().toLowerCase() === 'manual' ? 'manual' : 'off';
}

function normalizeDocLabel(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._:-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LABEL_LIMIT);
}

function buildDocLabels(kind, taskId, extra = []) {
  const raw = [
    'aks',
    `aks-${kind}`,
    String(taskId ?? ''),
    `aks-${String(taskId ?? '')}`,
    ...(Array.isArray(extra) ? extra : []),
  ];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const label = normalizeDocLabel(item);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function extractTitle(markdown, fallback) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const match = line.match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const title = match[1]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/\\([\\`*_{}\[\]()#+\-.!|>~])/g, '$1')
      .trim();
    if (title) return title.slice(0, 255);
  }
  return fallback;
}

function resolveProjectArg(db, value, { required = false } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new Error('Project is required');
    return null;
  }
  if (typeof value === 'object') {
    const id = value.id ?? value.project_id ?? null;
    if (id) {
      const row = projectById(db, id);
      if (row) return row;
      if (value.path && value.code) return value;
    }
    throw new Error(`Project not found: ${id ?? '(missing id)'}`);
  }
  const row = projectById(db, String(value).trim());
  if (!row) throw new Error(`Project not found: ${value}`);
  return row;
}

export function publicDocBinding(row) {
  if (!row) return null;
  const config = parseJsonObject(row.config);
  const base = publicBinding(row);
  const kind = isDocsBindingConfig(config)
    ? DOC_BINDING_KIND
    : (String(row.provider ?? '').toLowerCase() === 'confluence' ? DOC_BINDING_KIND : null);
  const space = config.space ?? row.external_project_key ?? row.external_project_id ?? null;
  const knowledge = knowledgePolicyFromConfig(config);
  const documents = config.documents && typeof config.documents === 'object' && !Array.isArray(config.documents)
    ? config.documents
    : {};
  return {
    ...base,
    kind,
    space,
    root_page: config.root_page ?? null,
    knowledge,
    documents: { ...documents, knowledge },
    config: {
      ...config,
      ...(kind ? { kind, space, root_page: config.root_page ?? null } : {}),
    },
  };
}

export function publicDocLink(row) {
  if (!row) return null;
  const url = row.external_url ?? null;
  return {
    id: row.id,
    tracker_project_id: row.tracker_project_id,
    binding_id: row.tracker_project_id,
    tracker_id: row.tracker_id ?? null,
    provider: row.provider ?? null,
    kind: row.kind,
    target_id: row.target_id ?? null,
    task_id: row.target_id ?? null,
    source_path: row.source_path ?? null,
    external_id: row.external_id,
    external_version: row.external_version ?? null,
    external_url: url,
    url,
    content_hash: row.content_hash ?? null,
    remote_hash: row.remote_hash ?? null,
    direction: row.direction,
    last_synced_at: row.last_synced_at ?? null,
  };
}

export function publicDocConflict(row) {
  if (!row) return null;
  let parsed = null;
  if (row.details !== null && row.details !== undefined) {
    try {
      const value = JSON.parse(String(row.details));
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value;
    } catch {
      parsed = null;
    }
  }
  return {
    id: row.id,
    tracker_project_id: row.tracker_project_id ?? null,
    binding_id: row.tracker_project_id ?? null,
    task_id: row.task_id ?? null,
    action: row.action,
    actor: row.actor ?? null,
    created_at: row.created_at,
    details: parsed ?? (row.details == null ? null : redact(String(row.details))),
    ...(parsed ?? {}),
  };
}

function selectDocBindingRows(db, { project = null, bindingId = null, tracker = null } = {}) {
  let sql = `SELECT tp.*, p.code AS project_code, p.path AS project_path,
      ta.provider, ta.base_url, ta.auth_kind, ta.secret_ref,
      ta.status AS account_status, ta.config AS account_config
    FROM tracker_projects tp
    JOIN projects p ON p.id = tp.project_id
    LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id`;
  const where = [];
  const params = [];
  if (bindingId !== null && bindingId !== undefined) {
    const numeric = typeof bindingId === 'number' ? bindingId : Number(String(bindingId).trim());
    if (!Number.isInteger(numeric) || numeric < 1) throw new Error(`Invalid docs binding id: ${bindingId}`);
    where.push('tp.id = ?');
    params.push(numeric);
  }
  if (tracker !== null && tracker !== undefined && String(tracker).trim() !== '') {
    where.push('tp.tracker_id = ?');
    params.push(String(tracker).trim());
  }
  if (project) {
    where.push('tp.project_id = ?');
    params.push(project.id);
  }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY tp.id';
  const rows = db.prepare(sql).all(...params);
  const docs = rows.filter((row) => (
    isDocsBindingConfig(parseJsonObject(row.config))
    || String(row.provider ?? '').toLowerCase() === 'confluence'
  ));
  if (bindingId !== null && bindingId !== undefined && docs.length === 0) {
    const row = db.prepare('SELECT id FROM tracker_projects WHERE id = ?').get(Number(bindingId));
    throw new Error(row ? `Binding ${bindingId} is not a docs binding` : `Docs binding not found: ${bindingId}`);
  }
  return docs;
}

export function bindDocProject(db, {
  trackerId,
  project = null,
  projectCode = null,
  space,
  rootPage = undefined,
  root_page: rootPageSnake = undefined,
  knowledge = undefined,
} = {}) {
  const accountId = String(trackerId ?? '').trim();
  if (!accountId) throw new Error('Need --tracker <id> for docs bind');
  const account = getTrackerAccount(db, accountId);
  if (!account) throw new Error(`Tracker account not found: ${accountId}`);
  if (String(account.provider ?? '').toLowerCase() !== 'confluence') {
    throw new Error(`Tracker account ${account.id} is not a Confluence account (provider: ${account.provider ?? 'none'})`);
  }
  if (account.status && account.status !== 'active') {
    throw new Error(`Tracker account ${account.id} is ${account.status}`);
  }
  const spaceKey = normalizeSpace(space);
  const rootRaw = rootPage !== undefined ? rootPage : rootPageSnake;
  const knowledgePolicy = knowledge === undefined ? undefined : normalizeKnowledgePolicyInput(knowledge);
  const projectRef = project ?? projectCode;
  const projectRow = resolveProjectArg(db, projectRef, { required: true });
  const timestamp = currentNow();
  const row = transaction(db, () => {
    const rows = db.prepare(`SELECT * FROM tracker_projects
      WHERE tracker_id = ? AND project_id = ? ORDER BY id`).all(account.id, projectRow.id);
    let existing = rows.find((item) => {
      const config = parseJsonObject(item.config);
      return isDocsBindingConfig(config) && config.space === spaceKey;
    }) ?? rows.find((item) => isDocsBindingConfig(parseJsonObject(item.config)));
    const sameSpaceOther = db.prepare(`SELECT * FROM tracker_projects
      WHERE tracker_id = ? AND external_project_id = ?`).get(account.id, spaceKey);
    if (sameSpaceOther && (!existing || sameSpaceOther.id !== existing.id)) {
      if (sameSpaceOther.project_id !== projectRow.id) {
        throw new Error(`Confluence space ${spaceKey} is already bound to another project on account ${account.id}`);
      }
      if (!isDocsBindingConfig(parseJsonObject(sameSpaceOther.config))) {
        throw new Error(`Space ${spaceKey} already has a tracker binding on account ${account.id}`);
      }
      existing = sameSpaceOther;
    }
    let bindingId;
    if (existing) {
      const previous = parseJsonObject(existing.config);
      const nextRoot = rootRaw === undefined ? (previous.root_page ?? null) : normalizeRootPage(rootRaw);
      const config = { ...previous, kind: DOC_BINDING_KIND, space: spaceKey, root_page: nextRoot };
      if (knowledgePolicy !== undefined) {
        const previousDocs = previous.documents && typeof previous.documents === 'object' && !Array.isArray(previous.documents)
          ? previous.documents
          : {};
        config.documents = { ...previousDocs, knowledge: knowledgePolicy };
      }
      db.prepare(`UPDATE tracker_projects
        SET external_project_id = ?, external_project_key = ?, direction = 'off',
            config = ?, revision = revision + 1, updated_at = ?
        WHERE id = ?`).run(
        spaceKey,
        spaceKey,
        JSON.stringify(config),
        timestamp,
        existing.id,
      );
      bindingId = existing.id;
    } else {
      const nextRoot = normalizeRootPage(rootRaw);
      const config = {
        kind: DOC_BINDING_KIND,
        space: spaceKey,
        root_page: nextRoot,
        ...(knowledgePolicy !== undefined ? { documents: { knowledge: knowledgePolicy } } : {}),
      };
      const info = db.prepare(`INSERT INTO tracker_projects(
          tracker_id, external_project_id, external_project_key, project_id, direction, config, revision, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?)`).run(
        account.id,
        spaceKey,
        spaceKey,
        projectRow.id,
        'off',
        JSON.stringify(config),
        1,
        timestamp,
        timestamp,
      );
      bindingId = Number(info.lastInsertRowid);
    }
    return db.prepare(`SELECT tp.*, p.code AS project_code, ta.provider AS provider
      FROM tracker_projects tp
      JOIN projects p ON p.id = tp.project_id
      LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
      WHERE tp.id = ?`).get(bindingId);
  });
  return publicDocBinding(row);
}

function resolveReportSource(db, bindingRow, taskId) {
  const raw = String(taskId ?? '').trim();
  if (!raw) throw new Error('docs push --kind report requires taskId (e.g. AKS-22)');
  const upper = raw.toUpperCase();
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(upper)
    ?? db.prepare('SELECT * FROM tasks WHERE id = ?').get(raw);
  if (!task) throw new Error(`Task not found: ${raw}`);
  if (!SAFE_TASK_ID.test(String(task.id ?? ''))) {
    throw new Error(`Task id is not safe for a report path: ${task.id}`);
  }
  const projectRow = db.prepare('SELECT * FROM projects WHERE id = ?').get(bindingRow.project_id);
  if (!projectRow) throw new Error(`Project not found for docs binding ${bindingRow.id}`);
  if (task.project_id !== projectRow.id) {
    throw new Error(`Task ${task.id} does not belong to project ${projectRow.code ?? projectRow.id}`);
  }
  if (!projectRow.path) {
    throw new Error(`Project ${projectRow.code ?? projectRow.id} has no path; cannot locate the task report`);
  }
  const canonical = path.posix.join('.ai', 'reports', `${task.id}.md`);
  const legacy = path.posix.join('Reports', `${task.id}.md`);
  const candidates = [
    task.report_path ? String(task.report_path).replace(/^\.\//, '') : null,
    canonical,
    legacy,
  ].filter(Boolean);
  const sourcePath = candidates.find((rel) => {
    const file = path.join(projectRow.path, rel);
    return fs.existsSync(file) && fs.statSync(file).isFile();
  });
  if (!sourcePath) throw new Error(`Report not found: ${canonical}`);
  const reportFile = path.join(projectRow.path, sourcePath);
  const markdown = fs.readFileSync(reportFile, 'utf8');
  return { task, projectRow, reportFile, markdown, sourcePath, taskId: task.id };
}

function findDocLinkRow(db, bindingId, { kind, targetId, sourcePath }) {
  return db.prepare(`SELECT * FROM doc_links
    WHERE tracker_project_id = ? AND kind = ?
      AND (target_id = ? OR (target_id IS NULL AND source_path = ?))
    ORDER BY id LIMIT 1`).get(bindingId, kind, targetId ?? null, sourcePath ?? null) ?? null;
}

function insertDocConflictEvent(db, {
  bindingId,
  taskId,
  kind,
  title,
  sourcePath,
  conflict,
  actor,
  timestamp,
}) {
  const payload = {
    pageId: conflict.pageId,
    localVersion: conflict.localVersion,
    remoteVersion: conflict.remoteVersion,
    url: conflict.url,
    local_hash: conflict.local_hash,
    remote_hash: conflict.remote_hash,
    saved_hash: conflict.saved_hash,
    reason: conflict.reason,
    kind,
    title,
    source_path: sourcePath,
    ...(conflict.localPath !== undefined ? { localPath: conflict.localPath } : {}),
    ...(conflict.localHash !== undefined ? { localHash: conflict.localHash } : {}),
    ...(conflict.storedHash !== undefined ? { storedHash: conflict.storedHash } : {}),
    ...(conflict.remoteHash !== undefined ? { remoteHash: conflict.remoteHash } : {}),
  };
  const details = redact(JSON.stringify(payload));
  const info = db.prepare(`INSERT INTO tracker_events(
      tracker_project_id, task_id, action, details, actor, created_at
    ) VALUES(?,?,?,?,?,?)`).run(
    bindingId,
    taskId,
    'docs_conflict',
    details,
    String(actor ?? 'cli'),
    timestamp,
  );
  db.prepare(`UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?`).run(
    `docs conflict: page ${conflict.pageId} local version ${conflict.localVersion ?? '—'}, remote version ${conflict.remoteVersion ?? '—'}`,
    timestamp,
    bindingId,
  );
  return Number(info.lastInsertRowid);
}

export async function docsPush(db, {
  project = null,
  bindingId = null,
  tracker = null,
  trackerId = null,
  kind = 'report',
  taskId = null,
  dryRun = false,
  dry_run: dryRunSnake = undefined,
  p = paths(),
  env = process.env,
  fetchImpl,
  timeoutMs,
  retries,
  budgetMs,
  now: clockNow = undefined,
  sleep,
  random,
  actor = 'cli',
  title: titleOverride = undefined,
  labels: extraLabels = undefined,
} = {}) {
  const kindName = String(kind ?? 'report').trim().toLowerCase();
  if (!DOC_KINDS.includes(kindName)) {
    throw new Error(`Unknown docs kind: ${kind ?? '(none)'} (known: ${DOC_KINDS.join(', ')})`);
  }
  if (kindName !== 'report') {
    throw new Error(`docs push kind "${kindName}" is not implemented in T-17 (only kind "report" is supported; T-18 covers knowledge/pull)`);
  }
  const dry = dryRun === true || dryRun === 'true' || dryRunSnake === true || dryRunSnake === 'true';
  const projectRow = resolveProjectArg(db, project);
  const trackerRef = tracker ?? trackerId;
  const bindingRows = selectDocBindingRows(db, {
    project: projectRow,
    bindingId,
    tracker: trackerRef,
  });
  if (!bindingRows.length) {
    throw new Error('No docs bindings configured. Run: aks docs bind --tracker <id> --space <SPACE> --project <CODE>');
  }
  if (bindingRows.length > 1) {
    throw new Error(`Multiple docs bindings matched (${bindingRows.map((row) => row.id).join(', ')}); pass --binding or --tracker`);
  }
  const binding = bindingRows[0];
  const bindingConfig = parseJsonObject(binding.config);
  const space = normalizeSpace(bindingConfig.space ?? binding.external_project_key ?? binding.external_project_id);
  const rootRaw = bindingConfig.root_page;
  const rootPage = rootRaw === undefined || rootRaw === null || String(rootRaw).trim() === ''
    ? null
    : String(rootRaw).trim();
  const source = resolveReportSource(db, binding, taskId);
  const storage = markdownToStorage(source.markdown);
  const contentHash = hashText(storage);
  const title = titleOverride !== undefined && titleOverride !== null && String(titleOverride).trim()
    ? String(titleOverride).trim().slice(0, 255)
    : extractTitle(source.markdown, `Report ${source.taskId}`);
  const labels = buildDocLabels(
    kindName,
    source.taskId,
    extraLabels !== undefined && extraLabels !== null ? extraLabels : bindingConfig.labels,
  );
  const timestamp = typeof clockNow === 'function'
    ? Number(clockNow())
    : (clockNow !== undefined && clockNow !== null ? Number(clockNow) : currentNow());
  const linkRow = findDocLinkRow(db, binding.id, {
    kind: kindName,
    targetId: source.taskId,
    sourcePath: source.sourcePath,
  });
  const bindingView = publicDocBinding(binding);

  if (dry) {
    const plan = {
      binding_id: binding.id,
      tracker_id: binding.tracker_id,
      space,
      root_page: rootPage,
      kind: kindName,
      task_id: source.taskId,
      source_path: source.sourcePath,
      title,
      labels,
      content_hash: contentHash,
    };
    let action = 'create';
    if (linkRow) {
      plan.page_id = String(linkRow.external_id);
      plan.expected_version = linkRow.external_version ?? null;
      plan.url = linkRow.external_url ?? null;
      action = linkRow.content_hash === contentHash ? 'noop' : 'update';
    }
    const conflictRows = db.prepare(`SELECT * FROM tracker_events
      WHERE tracker_project_id = ? AND action = 'docs_conflict'
        AND (task_id = ? OR task_id IS NULL)
      ORDER BY id DESC LIMIT 20`).all(binding.id, source.taskId);
    return {
      ok: true,
      dry_run: true,
      dryRun: true,
      action,
      plan,
      binding: bindingView,
      doc_link: linkRow ? publicDocLink(linkRow) : null,
      conflicts: conflictRows.map(publicDocConflict),
    };
  }

  if (!binding.provider || String(binding.provider).toLowerCase() !== 'confluence') {
    throw new Error(`Docs binding ${binding.id} is not connected to a Confluence account`);
  }
  if (binding.account_status && binding.account_status !== 'active') {
    throw new Error(`Tracker account ${binding.tracker_id} is ${binding.account_status}`);
  }
  const account = getTrackerAccount(db, binding.tracker_id);
  if (!account) throw new Error(`Tracker account not found: ${binding.tracker_id}`);
  const secret = resolveSecret(account.secret_ref, { p, env });
  const adapterOptions = { account, secret };
  if (fetchImpl !== undefined) adapterOptions.fetchImpl = fetchImpl;
  if (timeoutMs !== undefined) adapterOptions.timeoutMs = timeoutMs;
  if (retries !== undefined) adapterOptions.retries = retries;
  if (budgetMs !== undefined) adapterOptions.budgetMs = budgetMs;
  if (clockNow !== undefined && clockNow !== null) adapterOptions.now = clockNow;
  if (sleep !== undefined) adapterOptions.sleep = sleep;
  if (random !== undefined) adapterOptions.random = random;
  const adapter = createDocAdapter(adapterOptions);

  try {
    if (linkRow) {
      const pageId = String(linkRow.external_id);
      const remote = await adapter.getPage({ pageId });
      const remoteStorage = String(remote.storage ?? remote.body ?? '');
      const remoteHash = hashText(remoteStorage);
      const remoteVersion = remote.version;
      const savedVersion = linkRow.external_version;
      const baselineHash = linkRow.content_hash ?? linkRow.remote_hash ?? null;
      const remoteChanged = savedVersion !== null
        && savedVersion !== undefined
        && remoteVersion !== savedVersion
        && (baselineHash === null || remoteHash !== baselineHash);
      const url = remote.url ?? linkRow.external_url ?? null;
      if (remoteChanged) {
        const conflict = {
          pageId,
          localVersion: savedVersion ?? null,
          remoteVersion: remoteVersion ?? null,
          url,
          local_hash: contentHash,
          remote_hash: remoteHash,
          saved_hash: baselineHash,
          reason: 'remote page was edited; refusing to overwrite',
        };
        const eventId = transaction(db, () => insertDocConflictEvent(db, {
          bindingId: binding.id,
          taskId: source.taskId,
          kind: kindName,
          title,
          sourcePath: source.sourcePath,
          conflict,
          actor,
          timestamp,
        }));
        return {
          ok: false,
          action: 'conflict',
          conflict,
          ...conflict,
          event_id: eventId,
          binding: bindingView,
          task_id: source.taskId,
          kind: kindName,
          source_path: source.sourcePath,
          title,
          labels,
          doc_link: publicDocLink(linkRow),
        };
      }
      const unchanged = linkRow.content_hash === contentHash
        && remoteHash === (linkRow.remote_hash ?? linkRow.content_hash);
      if (unchanged) {
        return {
          ok: true,
          action: 'unchanged',
          unchanged: true,
          binding: bindingView,
          task_id: source.taskId,
          kind: kindName,
          source_path: source.sourcePath,
          title,
          labels,
          external_id: pageId,
          version: remoteVersion,
          url,
          content_hash: contentHash,
          remote_hash: remoteHash,
          doc_link: publicDocLink(linkRow),
        };
      }
      const updated = await adapter.updatePage({
        pageId,
        title,
        body: storage,
        bodyFormat: 'storage',
        expectedVersion: remoteVersion,
        labels,
        existingLabels: remote.labels ?? undefined,
      });
      const updatedStorage = String(updated.storage ?? updated.body ?? storage);
      const remoteHashAfter = hashText(updatedStorage);
      const updatedUrl = updated.url ?? remote.url ?? linkRow.external_url ?? null;
      const nextVersion = updated.version ?? ((Number(remoteVersion) || 0) + 1);
      transaction(db, () => {
        db.prepare(`UPDATE doc_links
          SET external_version = ?, external_url = ?, content_hash = ?, remote_hash = ?,
              direction = 'push', last_synced_at = ?
          WHERE id = ?`).run(
          nextVersion,
          updatedUrl,
          contentHash,
          remoteHashAfter,
          timestamp,
          linkRow.id,
        );
        db.prepare(`UPDATE tracker_projects
          SET last_sync_at = ?, last_error = NULL, updated_at = ?
          WHERE id = ?`).run(timestamp, timestamp, binding.id);
      });
      const updatedRow = db.prepare('SELECT * FROM doc_links WHERE id = ?').get(linkRow.id);
      return {
        ok: true,
        action: 'updated',
        updated: true,
        binding: bindingView,
        task_id: source.taskId,
        kind: kindName,
        source_path: source.sourcePath,
        title,
        labels: updated.labels ?? labels,
        external_id: pageId,
        version: nextVersion,
        url: updatedUrl,
        content_hash: contentHash,
        remote_hash: remoteHashAfter,
        doc_link: publicDocLink(updatedRow),
      };
    }

    const existingPage = await adapter.findPage({ space, title, parentId: rootPage });
    if (existingPage) {
      const pageId = String(existingPage.id ?? existingPage.externalId ?? '');
      const remoteStorage = String(existingPage.storage ?? existingPage.body ?? '');
      const remoteHash = hashText(remoteStorage);
      const url = existingPage.url ?? null;
      const version = existingPage.version ?? 1;
      if (pageId && remoteHash === contentHash) {
        const insertedId = transaction(db, () => {
          const info = db.prepare(`INSERT INTO doc_links(
              tracker_project_id, kind, target_id, source_path, external_id,
              external_version, external_url, content_hash, remote_hash, direction, last_synced_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
            binding.id,
            kindName,
            source.taskId,
            source.sourcePath,
            pageId,
            version,
            url,
            contentHash,
            remoteHash,
            'push',
            timestamp,
          );
          db.prepare(`UPDATE tracker_projects
            SET last_sync_at = ?, last_error = NULL, updated_at = ?
            WHERE id = ?`).run(timestamp, timestamp, binding.id);
          return Number(info.lastInsertRowid);
        });
        const row = db.prepare('SELECT * FROM doc_links WHERE id = ?').get(insertedId);
        return {
          ok: true,
          action: 'adopted',
          adopted: true,
          binding: bindingView,
          task_id: source.taskId,
          kind: kindName,
          source_path: source.sourcePath,
          title,
          labels,
          external_id: pageId,
          version,
          url,
          content_hash: contentHash,
          remote_hash: remoteHash,
          doc_link: publicDocLink(row),
        };
      }
      const conflict = {
        pageId,
        localVersion: null,
        remoteVersion: version,
        url,
        local_hash: contentHash,
        remote_hash: remoteHash,
        saved_hash: null,
        reason: 'a page with the same title exists in the space with different content; refusing to overwrite',
      };
      const eventId = transaction(db, () => insertDocConflictEvent(db, {
        bindingId: binding.id,
        taskId: source.taskId,
        kind: kindName,
        title,
        sourcePath: source.sourcePath,
        conflict,
        actor,
        timestamp,
      }));
      return {
        ok: false,
        action: 'conflict',
        conflict,
        ...conflict,
        event_id: eventId,
        binding: bindingView,
        task_id: source.taskId,
        kind: kindName,
        source_path: source.sourcePath,
        title,
        labels,
        doc_link: null,
      };
    }

    const created = await adapter.createPage({
      space,
      parentId: rootPage,
      title,
      body: storage,
      bodyFormat: 'storage',
      labels,
    });
    const pageId = created.externalId ?? created.id;
    if (pageId === null || pageId === undefined || String(pageId).trim() === '') {
      throw new Error('Confluence createPage did not return a page id');
    }
    const createdStorage = String(created.storage ?? created.body ?? storage);
    const remoteHash = hashText(createdStorage);
    const version = created.version ?? 1;
    const url = created.url ?? null;
    const insertedId = transaction(db, () => {
      const info = db.prepare(`INSERT INTO doc_links(
          tracker_project_id, kind, target_id, source_path, external_id,
          external_version, external_url, content_hash, remote_hash, direction, last_synced_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
        binding.id,
        kindName,
        source.taskId,
        source.sourcePath,
        String(pageId),
        version,
        url,
        contentHash,
        remoteHash,
        'push',
        timestamp,
      );
      db.prepare(`UPDATE tracker_projects
        SET last_sync_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ?`).run(timestamp, timestamp, binding.id);
      return Number(info.lastInsertRowid);
    });
    const row = db.prepare('SELECT * FROM doc_links WHERE id = ?').get(insertedId);
    return {
      ok: true,
      action: 'created',
      created: true,
      binding: bindingView,
      task_id: source.taskId,
      kind: kindName,
      source_path: source.sourcePath,
      title,
      labels: created.labels ?? labels,
      external_id: String(pageId),
      version,
      url,
      content_hash: contentHash,
      remote_hash: remoteHash,
      doc_link: publicDocLink(row),
    };
  } catch (error) {
    try {
      db.prepare(`UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?`).run(
        truncate(redact(error?.message ?? String(error)), 500),
        timestamp,
        binding.id,
      );
    } catch {
      // Best effort: preserve the original error.
    }
    throw error;
  }
}

export function docsStatus(db, {
  project = null,
  bindingId = null,
  tracker = null,
  trackerId = null,
} = {}) {
  const projectRow = resolveProjectArg(db, project);
  const rows = selectDocBindingRows(db, {
    project: projectRow,
    bindingId,
    tracker: tracker ?? trackerId,
  });
  const bindings = rows.map(publicDocBinding);
  const bindingIds = rows.map((row) => row.id);
  let linkRows = [];
  let eventRows = [];
  if (bindingIds.length) {
    const placeholders = bindingIds.map(() => '?').join(',');
    linkRows = db.prepare(`SELECT dl.*, tp.tracker_id AS tracker_id, ta.provider AS provider
      FROM doc_links dl
      JOIN tracker_projects tp ON tp.id = dl.tracker_project_id
      LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
      WHERE dl.tracker_project_id IN (${placeholders})
      ORDER BY dl.id`).all(...bindingIds);
    eventRows = db.prepare(`SELECT * FROM tracker_events
      WHERE action = 'docs_conflict' AND tracker_project_id IN (${placeholders})
      ORDER BY id DESC`).all(...bindingIds);
  }
  const links = linkRows.map(publicDocLink);
  const conflicts = eventRows.map(publicDocConflict);
  const errors = rows
    .filter((row) => row.last_error !== null && row.last_error !== undefined && String(row.last_error).trim() !== '')
    .map((row) => ({
      binding_id: row.id,
      tracker_id: row.tracker_id,
      project_id: row.project_id,
      project: row.project_code ?? null,
      error: redact(row.last_error),
      updated_at: row.updated_at,
    }));
  return {
    bindings,
    doc_links: links,
    links,
    conflicts,
    errors,
    counts: {
      bindings: bindings.length,
      doc_links: links.length,
      conflicts: conflicts.length,
      errors: errors.length,
    },
  };
}

// ---------------------------------------------------------------------------
// T-18: manual Confluence knowledge pull into <project>/.ai/Knowledge/*.md.
// The policy is strictly manual: there is no timer/auto pull. Files are
// written atomically inside the project only; conflicts never overwrite the
// local file and never move the stored doc_link baseline.

function normalizePullLimit(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 50;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric) || numeric < 1) {
    throw new Error('docs pull limit must be a positive integer');
  }
  return Math.min(100, numeric);
}

function assertKnowledgeRelPath(value) {
  const raw = String(value ?? '').replace(/\\/g, '/');
  const normalized = raw.startsWith(LEGACY_KNOWLEDGE_PREFIX)
    ? `${KNOWLEDGE_PREFIX}${raw.slice(LEGACY_KNOWLEDGE_PREFIX.length)}`
    : raw;
  if (!normalized.startsWith(KNOWLEDGE_PREFIX)) {
    throw new Error(`Unsafe knowledge path (must be under ${KNOWLEDGE_DIR}): ${raw || '(empty)'}`);
  }
  const filename = normalized.slice(KNOWLEDGE_PREFIX.length);
  if (!KNOWLEDGE_FILENAME.test(filename) || filename.includes('..')) {
    throw new Error(`Unsafe knowledge path: ${raw}`);
  }
  return normalized;
}

function knowledgeSlug(title) {
  return slugify(String(title ?? '').trim()).slice(0, 60) || 'item';
}

function safePageIdSegment(pageId) {
  const raw = String(pageId ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return raw || 'page';
}

function inspectKnowledgeTarget(projectPath, relPath) {
  const rel = assertKnowledgeRelPath(relPath);
  const root = path.resolve(String(projectPath ?? ''));
  if (!root) throw new Error('Project path is missing');
  const baseDir = path.join(root, '.ai', 'knowledge');
  const filename = rel.slice(KNOWLEDGE_PREFIX.length);
  const target = path.join(baseDir, filename);
  if (path.dirname(target) !== baseDir || !target.startsWith(`${baseDir}${path.sep}`)) {
    throw new Error(`Unsafe knowledge path: ${rel}`);
  }
  let current = root;
  for (const segment of ['.ai', 'knowledge', filename]) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in knowledge path: ${rel}`);
    }
    if (segment === filename) {
      if (!stat.isFile()) throw new Error(`Knowledge target is not a regular file: ${rel}`);
    } else if (!stat.isDirectory()) {
      throw new Error(`Knowledge directory component is not a directory: ${segment}`);
    }
  }
  return { relPath: rel, root, baseDir, filename, target, exists: fs.existsSync(target) };
}

function chooseKnowledgeRelPath({ projectPath, page, linksByPath }) {
  const base = knowledgeSlug(page.title);
  const pageId = safePageIdSegment(page.id);
  const candidates = [`${base}.md`, `${base}-${pageId}.md`];
  for (let n = 2; n <= 50; n += 1) candidates.push(`${base}-${pageId}-${n}.md`);
  for (const filename of candidates) {
    if (filename.length > 120) continue;
    const relPath = `${KNOWLEDGE_PREFIX}${filename}`;
    const owner = linksByPath.get(relPath);
    if (owner && String(owner) !== String(page.id)) continue;
    const info = inspectKnowledgeTarget(projectPath, relPath);
    if (info.exists) continue;
    return relPath;
  }
  throw new Error(`Unable to choose a unique knowledge file for page ${page.id}`);
}

function writeKnowledgeMarkdown(projectPath, relPath, markdown) {
  const info = inspectKnowledgeTarget(projectPath, relPath);
  for (const dir of [path.join(info.root, '.ai'), info.baseDir]) {
    const existing = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!existing) fs.mkdirSync(dir, { mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Refusing unsafe knowledge directory: ${path.basename(dir)}`);
    }
  }
  const checked = inspectKnowledgeTarget(projectPath, relPath);
  writeFileAtomic(checked.target, String(markdown ?? ''), { mode: 0o600 });
  return checked.relPath;
}

function insertKnowledgePullEvent(db, {
  bindingId,
  pageId,
  relPath,
  title,
  status,
  version,
  localHash,
  storedHash,
  remoteHash,
  url,
  actor,
  timestamp,
}) {
  const payload = {
    status,
    action: status,
    pageId,
    localPath: relPath,
    source_path: relPath,
    title: title ?? null,
    version: version ?? null,
    localHash: localHash ?? null,
    storedHash: storedHash ?? null,
    remoteHash: remoteHash ?? null,
    url: url ?? null,
  };
  const info = db.prepare(`INSERT INTO tracker_events(
      tracker_project_id, task_id, action, details, actor, created_at
    ) VALUES(?,?,?,?,?,?)`).run(
    bindingId,
    null,
    'knowledge_pull',
    redact(JSON.stringify(payload)),
    String(actor ?? 'cli'),
    timestamp,
  );
  return Number(info.lastInsertRowid);
}

export async function docsPull(db, {
  project = null,
  bindingId = null,
  tracker = null,
  trackerId = null,
  kind = 'knowledge',
  limit = undefined,
  dryRun = false,
  dry_run: dryRunSnake = undefined,
  p = paths(),
  env = process.env,
  fetchImpl,
  timeoutMs,
  retries,
  budgetMs,
  now: clockNow = undefined,
  sleep,
  random,
  actor = 'cli',
} = {}) {
  const kindName = String(kind ?? 'knowledge').trim().toLowerCase();
  if (!DOC_KINDS.includes(kindName)) {
    throw new Error(`Unknown docs kind: ${kind ?? '(none)'} (known: ${DOC_KINDS.join(', ')})`);
  }
  if (kindName !== 'knowledge') {
    throw new Error(`docs pull only supports kind "knowledge" (got "${kindName}")`);
  }
  const dry = dryRun === true || dryRun === 'true' || dryRunSnake === true || dryRunSnake === 'true';
  const pageLimit = normalizePullLimit(limit);
  const projectRow = resolveProjectArg(db, project);
  const trackerRef = tracker ?? trackerId;
  const bindingRows = selectDocBindingRows(db, { project: projectRow, bindingId, tracker: trackerRef });
  if (!bindingRows.length) {
    throw new Error('No docs bindings configured. Run: aks docs bind --tracker <id> --space <SPACE> --project <CODE>');
  }
  if (bindingRows.length > 1) {
    throw new Error(`Multiple docs bindings matched (${bindingRows.map((row) => row.id).join(', ')}); pass --binding or --tracker`);
  }
  const binding = bindingRows[0];
  const bindingConfig = parseJsonObject(binding.config);
  const policy = knowledgePolicyFromConfig(bindingConfig);
  if (policy !== 'manual') {
    throw new Error(`Knowledge pull policy is off for docs binding ${binding.id}; enable manual pull with --knowledge manual`);
  }
  const space = normalizeSpace(bindingConfig.space ?? binding.external_project_key ?? binding.external_project_id);
  const rootRaw = bindingConfig.root_page;
  const rootPage = rootRaw === undefined || rootRaw === null || String(rootRaw).trim() === ''
    ? null
    : normalizeRootPage(rootRaw);
  const bindingView = publicDocBinding(binding);

  if (dry) {
    const linkRows = db.prepare(`SELECT * FROM doc_links
      WHERE tracker_project_id = ? AND kind = 'knowledge' ORDER BY id`).all(binding.id);
    const conflictRows = db.prepare(`SELECT * FROM tracker_events
      WHERE tracker_project_id = ? AND action = 'docs_conflict' ORDER BY id DESC LIMIT 50`).all(binding.id);
    const links = linkRows.map(publicDocLink);
    return {
      ok: true,
      dry_run: true,
      dryRun: true,
      action: 'plan',
      kind: kindName,
      policy,
      knowledge: policy,
      binding: bindingView,
      limit: pageLimit,
      plan: {
        binding_id: binding.id,
        tracker_id: binding.tracker_id,
        space,
        root_page: rootPage,
        kind: kindName,
        policy,
        limit: pageLimit,
        knowledge_dir: KNOWLEDGE_DIR,
        tracked: linkRows.length,
      },
      doc_links: links,
      links,
      conflicts: conflictRows.map(publicDocConflict),
    };
  }

  if (!binding.provider || String(binding.provider).toLowerCase() !== 'confluence') {
    throw new Error(`Docs binding ${binding.id} is not connected to a Confluence account`);
  }
  if (binding.account_status && binding.account_status !== 'active') {
    throw new Error(`Tracker account ${binding.tracker_id} is ${binding.account_status}`);
  }
  const account = getTrackerAccount(db, binding.tracker_id);
  if (!account) throw new Error(`Tracker account not found: ${binding.tracker_id}`);
  let secret = null;
  try {
    secret = resolveSecret(account.secret_ref, { p, env });
  } catch (error) {
    throw new Error(redact(error?.message ?? String(error)));
  }
  const scrub = (message) => {
    let text = String(message ?? '');
    const token = String(secret ?? '');
    if (token.length >= 4) text = text.split(token).join('[REDACTED]');
    return redact(text);
  };

  const projectRowForBinding = db.prepare('SELECT * FROM projects WHERE id = ?').get(binding.project_id);
  if (!projectRowForBinding) throw new Error(`Project not found for docs binding ${binding.id}`);
  const projectPath = String(projectRowForBinding.path ?? '').trim();
  if (!projectPath) {
    throw new Error(`Project ${projectRowForBinding.code ?? projectRowForBinding.id} has no path; cannot pull knowledge`);
  }
  let projectStat;
  try {
    projectStat = fs.statSync(projectPath);
  } catch {
    throw new Error(`Project path does not exist: ${projectPath}`);
  }
  if (!projectStat.isDirectory()) throw new Error(`Project path is not a directory: ${projectPath}`);

  const timestamp = typeof clockNow === 'function'
    ? Number(clockNow())
    : (clockNow !== undefined && clockNow !== null ? Number(clockNow) : currentNow());
  const adapterOptions = { account, secret };
  if (fetchImpl !== undefined) adapterOptions.fetchImpl = fetchImpl;
  if (timeoutMs !== undefined) adapterOptions.timeoutMs = timeoutMs;
  if (retries !== undefined) adapterOptions.retries = retries;
  if (budgetMs !== undefined) adapterOptions.budgetMs = budgetMs;
  if (clockNow !== undefined && clockNow !== null) adapterOptions.now = clockNow;
  if (sleep !== undefined) adapterOptions.sleep = sleep;
  if (random !== undefined) adapterOptions.random = random;
  const adapter = createDocAdapter(adapterOptions);

  let pages;
  try {
    pages = await adapter.listPages({ space, rootPage, limit: pageLimit });
  } catch (error) {
    const message = truncate(scrub(error?.message ?? String(error)), 500);
    try {
      db.prepare('UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?').run(
        message,
        timestamp,
        binding.id,
      );
    } catch {
      // Best effort: preserve the original failure.
    }
    if (error && typeof error === 'object') {
      error.message = message;
      throw error;
    }
    throw new Error(message);
  }

  const existingLinkRows = db.prepare(`SELECT * FROM doc_links
    WHERE tracker_project_id = ? AND kind = 'knowledge' ORDER BY id`).all(binding.id);
  const linksByPath = new Map();
  const linksByExternal = new Map();
  for (const row of existingLinkRows) {
    if (row.source_path) linksByPath.set(String(row.source_path), row.external_id);
    linksByExternal.set(String(row.external_id), row);
  }
  const results = [];
  const created = [];
  const updated = [];
  const unchanged = [];
  const skipped = [];
  const conflicts = [];
  const errors = [];
  const seenPageIds = new Set();
  let anyWrite = false;
  let lastFailure = null;

  for (const page of Array.isArray(pages) ? pages : []) {
    if (!page || typeof page !== 'object') continue;
    const pageId = String(page.id ?? '').trim();
    if (!pageId || seenPageIds.has(pageId)) continue;
    seenPageIds.add(pageId);
    const title = page.title === null || page.title === undefined ? null : String(page.title);
    const storage = String(page.storage ?? page.body ?? '');
    const remoteHash = hashText(storage);
    const rawVersion = page.version;
    const version = rawVersion === null || rawVersion === undefined || String(rawVersion).trim() === ''
      || !Number.isFinite(Number(rawVersion))
      ? null
      : Number(rawVersion);
    const url = page.url ?? null;
    const existingLink = linksByExternal.get(pageId) ?? null;
    try {
      const markdown = storageToMarkdown(storage);
      const contentHash = hashText(markdown);
      let relPath;
      if (existingLink && existingLink.source_path) {
        relPath = assertKnowledgeRelPath(existingLink.source_path);
      } else {
        relPath = chooseKnowledgeRelPath({ projectPath, page, linksByPath });
      }
      const info = inspectKnowledgeTarget(projectPath, relPath);
      const localHash = info.exists ? hashText(fs.readFileSync(info.target, 'utf8')) : null;

      if (!existingLink) {
        writeKnowledgeMarkdown(projectPath, relPath, markdown);
        const inserted = transaction(db, () => {
          const linkInfo = db.prepare(`INSERT INTO doc_links(
              tracker_project_id, kind, target_id, source_path, external_id,
              external_version, external_url, content_hash, remote_hash, direction, last_synced_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
            binding.id,
            'knowledge',
            relPath,
            relPath,
            pageId,
            version,
            url,
            contentHash,
            remoteHash,
            'pull',
            timestamp,
          );
          const eventId = insertKnowledgePullEvent(db, {
            bindingId: binding.id,
            pageId,
            relPath,
            title,
            status: 'created',
            version,
            localHash: contentHash,
            storedHash: null,
            remoteHash,
            url,
            actor,
            timestamp,
          });
          db.prepare(`UPDATE tracker_projects
            SET last_sync_at = ?, updated_at = ? WHERE id = ?`).run(timestamp, timestamp, binding.id);
          return { id: Number(linkInfo.lastInsertRowid), eventId };
        });
        const row = db.prepare('SELECT * FROM doc_links WHERE id = ?').get(inserted.id);
        linksByPath.set(relPath, pageId);
        linksByExternal.set(pageId, row);
        anyWrite = true;
        const item = {
          ok: true,
          action: 'created',
          status: 'created',
          created: true,
          pageId,
          external_id: pageId,
          title,
          localPath: relPath,
          sourcePath: relPath,
          source_path: relPath,
          version,
          localVersion: null,
          remoteVersion: version,
          localHash: contentHash,
          storedHash: null,
          remoteHash,
          url,
          contentHash,
          content_hash: contentHash,
          remote_hash: remoteHash,
          event_id: inserted.eventId,
          doc_link: publicDocLink(row),
        };
        created.push(item);
        results.push(item);
        continue;
      }

      const storedHash = existingLink.content_hash ?? null;
      const storedRemoteHash = existingLink.remote_hash ?? null;
      const savedVersion = existingLink.external_version === null || existingLink.external_version === undefined
        ? null
        : Number(existingLink.external_version);
      const sameVersion = savedVersion !== null && Number.isFinite(savedVersion)
        && version !== null && savedVersion === version;
      const remoteChanged = !sameVersion || storedRemoteHash !== remoteHash;
      const localChanged = localHash !== storedHash;
      const existingUrl = url ?? existingLink.external_url ?? null;

      if (!remoteChanged && !localChanged) {
        const item = {
          ok: true,
          action: 'unchanged',
          status: 'unchanged',
          unchanged: true,
          pageId,
          external_id: pageId,
          title,
          localPath: relPath,
          sourcePath: relPath,
          source_path: relPath,
          version: savedVersion,
          localVersion: savedVersion,
          remoteVersion: version,
          localHash,
          storedHash,
          remoteHash: storedRemoteHash,
          remote_hash: storedRemoteHash,
          url: existingLink.external_url ?? null,
          doc_link: publicDocLink(existingLink),
        };
        unchanged.push(item);
        results.push(item);
        continue;
      }

      if (!remoteChanged && localChanged) {
        const eventId = transaction(db, () => {
          const id = insertKnowledgePullEvent(db, {
            bindingId: binding.id,
            pageId,
            relPath,
            title,
            status: 'local_modified',
            version: savedVersion,
            localHash,
            storedHash,
            remoteHash: storedRemoteHash,
            url: existingLink.external_url ?? null,
            actor,
            timestamp,
          });
          db.prepare(`UPDATE tracker_projects
            SET last_sync_at = ?, updated_at = ? WHERE id = ?`).run(timestamp, timestamp, binding.id);
          return id;
        });
        anyWrite = true;
        const item = {
          ok: true,
          action: 'skipped',
          status: 'local_modified',
          skipped: true,
          local_modified: true,
          pageId,
          external_id: pageId,
          title,
          localPath: relPath,
          sourcePath: relPath,
          source_path: relPath,
          version: savedVersion,
          localVersion: savedVersion,
          remoteVersion: version,
          localHash,
          storedHash,
          remoteHash: storedRemoteHash,
          remote_hash: storedRemoteHash,
          url: existingLink.external_url ?? null,
          event_id: eventId,
          doc_link: publicDocLink(existingLink),
        };
        skipped.push(item);
        results.push(item);
        continue;
      }

      if (remoteChanged && localChanged) {
        const conflictPayload = {
          pageId,
          localPath: relPath,
          localHash,
          storedHash,
          localVersion: savedVersion,
          remoteVersion: version,
          remoteHash,
          remote_hash: remoteHash,
          local_hash: localHash,
          saved_hash: storedHash,
          url: existingUrl,
          reason: 'local knowledge file and remote page both changed; refusing to overwrite local file',
        };
        const eventId = transaction(db, () => insertDocConflictEvent(db, {
          bindingId: binding.id,
          taskId: null,
          kind: 'knowledge',
          title: title ?? '',
          sourcePath: relPath,
          conflict: conflictPayload,
          actor,
          timestamp,
        }));
        anyWrite = true;
        lastFailure = `docs conflict: page ${pageId} local version ${savedVersion ?? '—'}, remote version ${version ?? '—'}`;
        const item = {
          ok: false,
          action: 'conflict',
          status: 'conflict',
          ...conflictPayload,
          conflict: conflictPayload,
          pageId,
          external_id: pageId,
          title,
          localPath: relPath,
          sourcePath: relPath,
          source_path: relPath,
          localVersion: savedVersion,
          remoteVersion: version,
          version,
          localHash,
          storedHash,
          remoteHash,
          url: existingUrl,
          event_id: eventId,
          doc_link: publicDocLink(existingLink),
        };
        conflicts.push(item);
        results.push(item);
        continue;
      }

      writeKnowledgeMarkdown(projectPath, relPath, markdown);
      const eventId = transaction(db, () => {
        db.prepare(`UPDATE doc_links
          SET target_id = ?, source_path = ?, external_version = ?, external_url = ?,
              content_hash = ?, remote_hash = ?, direction = 'pull', last_synced_at = ?
          WHERE id = ?`).run(
          relPath,
          relPath,
          version,
          existingUrl,
          contentHash,
          remoteHash,
          timestamp,
          existingLink.id,
        );
        const id = insertKnowledgePullEvent(db, {
          bindingId: binding.id,
          pageId,
          relPath,
          title,
          status: 'updated',
          version,
          localHash: contentHash,
          storedHash,
          remoteHash,
          url: existingUrl,
          actor,
          timestamp,
        });
        db.prepare(`UPDATE tracker_projects
          SET last_sync_at = ?, updated_at = ? WHERE id = ?`).run(timestamp, timestamp, binding.id);
        return id;
      });
      const row = db.prepare('SELECT * FROM doc_links WHERE id = ?').get(existingLink.id);
      linksByPath.set(relPath, pageId);
      linksByExternal.set(pageId, row);
      anyWrite = true;
      const item = {
        ok: true,
        action: 'updated',
        status: 'updated',
        updated: true,
        pageId,
        external_id: pageId,
        title,
        localPath: relPath,
        sourcePath: relPath,
        source_path: relPath,
        version,
        localVersion: savedVersion,
        remoteVersion: version,
        localHash: contentHash,
        storedHash,
        remoteHash,
        url: existingUrl,
        contentHash,
        content_hash: contentHash,
        remote_hash: remoteHash,
        event_id: eventId,
        doc_link: publicDocLink(row),
      };
      updated.push(item);
      results.push(item);
    } catch (error) {
      const message = truncate(scrub(error?.message ?? String(error)), 500);
      const item = {
        ok: false,
        action: 'error',
        status: 'error',
        pageId,
        title,
        error: message,
      };
      errors.push(item);
      results.push(item);
      lastFailure = `knowledge pull error: page ${pageId}: ${message}`;
    }
  }

  if (lastFailure || anyWrite) {
    try {
      if (lastFailure) {
        db.prepare('UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?').run(
          truncate(scrub(lastFailure), 500),
          timestamp,
          binding.id,
        );
      } else if (anyWrite) {
        db.prepare('UPDATE tracker_projects SET last_error = NULL, updated_at = ? WHERE id = ?').run(
          timestamp,
          binding.id,
        );
      }
    } catch {
      // Best effort: preserve the pull results.
    }
  }

  const counts = {
    fetched: results.length,
    created: created.length,
    updated: updated.length,
    unchanged: unchanged.length,
    skipped: skipped.length,
    conflicts: conflicts.length,
    errors: errors.length,
  };
  let action = 'unchanged';
  if (conflicts.length) action = 'conflict';
  else if (errors.length) action = 'error';
  else if (created.length && results.length === 1) action = 'created';
  else if (updated.length && results.length === 1) action = 'updated';
  else if (created.length || updated.length || skipped.length) action = 'pulled';

  return {
    ok: conflicts.length === 0 && errors.length === 0,
    dry_run: false,
    dryRun: false,
    action,
    kind: kindName,
    policy,
    knowledge: policy,
    binding: bindingView,
    limit: pageLimit,
    fetched: results.length,
    plan: {
      binding_id: binding.id,
      tracker_id: binding.tracker_id,
      space,
      root_page: rootPage,
      kind: kindName,
      policy,
      limit: pageLimit,
      knowledge_dir: KNOWLEDGE_DIR,
      tracked: existingLinkRows.length,
    },
    results,
    created,
    updated,
    unchanged,
    skipped,
    local_modified: skipped,
    conflicts,
    errors,
    counts,
  };
}
