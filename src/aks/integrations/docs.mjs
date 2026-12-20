// Docs push core for Confluence Server/DC. Bindings live in tracker_projects
// with direction='off' and config.kind='confluence_space', so tracker outbox,
// sync and pull never select them. doc_links stores the last pushed page state.

import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.mjs';
import { transaction } from '../db.mjs';
import { hashText, now as currentNow, redact, truncate } from '../util.mjs';
import { projectById } from '../project.mjs';
import { resolveSecret } from './config.mjs';
import { createDocAdapter } from './registry.mjs';
import { markdownToStorage } from './confluence-format.mjs';
import { getTrackerAccount, publicBinding } from './tracker.mjs';

export const DOC_KINDS = Object.freeze(['report', 'knowledge', 'handoff']);
const DOC_BINDING_KIND = 'confluence_space';
const SPACE_KEY = /^[A-Za-z0-9_.~-]+$/;
const PAGE_ID = /^\d+$/;
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/;
const LABEL_LIMIT = 255;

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
  return {
    ...base,
    kind,
    space,
    root_page: config.root_page ?? null,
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
      const config = { kind: DOC_BINDING_KIND, space: spaceKey, root_page: nextRoot };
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
    throw new Error(`Project ${projectRow.code ?? projectRow.id} has no path; cannot locate Reports/${task.id}.md`);
  }
  const sourcePath = `Reports/${task.id}.md`;
  const reportFile = path.join(projectRow.path, 'Reports', `${task.id}.md`);
  if (!fs.existsSync(reportFile) || !fs.statSync(reportFile).isFile()) {
    throw new Error(`Report not found: ${sourcePath}`);
  }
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
