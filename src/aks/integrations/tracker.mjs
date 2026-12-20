import { paths } from '../paths.mjs';
import { transaction } from '../db.mjs';
import { now, redact, truncate } from '../util.mjs';
import { DIRECTIONS, GITHUB_DEFAULT_BASE_URL, IMPORT_POLICIES, resolveGithubRepository, resolveSecret, validateAuthKind, validateBaseUrl, validateSecretRef } from './config.mjs';
import { KNOWN_PROVIDERS } from './adapter.mjs';
import { createDocAdapter, createTrackerAdapter } from './registry.mjs';

const TRACKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
export const OUTBOX_STATUSES = Object.freeze(['pending', 'running', 'done', 'failed', 'dead']);
export const TRACKER_LOG_DEFAULT_LIMIT = 20;
const TRACKER_EVENT_DETAILS_LIMIT = 200;

function accountConfig(row) {
  try {
    const parsed = JSON.parse(row.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isDocsBindingConfig(config) {
  return String(config?.kind ?? '') === 'confluence_space';
}

export function publicTrackerAccount(row) {
  if (!row) return null;
  const config = accountConfig(row);
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    base_url: row.base_url,
    auth_kind: row.auth_kind,
    secret_ref: row.secret_ref,
    email: config.email ?? null,
    deployment: config.deployment ?? 'server',
    repository: config.repository ?? null,
    app_id: config.app_id ?? null,
    installation_id: config.installation_id ?? null,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function publicBinding(row) {
  if (!row) return null;
  const config = accountConfig(row);
  const importPolicy = String(config.import ?? config.sync?.import ?? 'off').trim().toLowerCase() || 'off';
  const docsBinding = isDocsBindingConfig(config) || String(row.provider ?? '').toLowerCase() === 'confluence';
  return {
    id: row.id,
    tracker_id: row.tracker_id,
    account: row.tracker_id,
    provider: row.provider ?? null,
    external_project_id: row.external_project_id,
    external_project_key: row.external_project_key,
    external_key: row.external_project_key ?? row.external_project_id ?? null,
    project_id: row.project_id,
    project: row.project_code ?? null,
    direction: row.direction,
    import: importPolicy,
    cursor: row.cursor ?? null,
    last_sync_at: row.last_sync_at ?? null,
    last_error: row.last_error == null ? null : redact(row.last_error),
    revision: row.revision,
    ...(docsBinding
      ? {
        kind: config.kind ?? 'confluence_space',
        space: config.space ?? row.external_project_key ?? row.external_project_id ?? null,
        root_page: config.root_page ?? null,
      }
      : {}),
  };
}

export function publicTaskLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    task_id: row.task_id,
    tracker_project_id: row.tracker_project_id,
    tracker_id: row.tracker_id ?? null,
    provider: row.provider ?? null,
    external_id: row.external_id,
    external_key: row.external_key,
    external_url: row.external_url ?? null,
    url: row.external_url ?? null,
    sync_state: row.sync_state,
    last_synced_at: row.last_synced_at ?? null,
    last_error: row.last_error == null ? null : redact(row.last_error),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function publicOutboxOperation(row) {
  if (!row) return null;
  return {
    id: row.id,
    tracker_project_id: row.tracker_project_id,
    task_id: row.task_id ?? null,
    link_id: row.link_id ?? null,
    operation: row.operation,
    dedupe_key: row.dedupe_key,
    status: row.status,
    attempts: row.attempts,
    available_at: row.available_at,
    locked_at: row.locked_at ?? null,
    last_error: row.last_error == null ? null : redact(row.last_error),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getTrackerAccount(db, id) {
  const trackerId = String(id ?? '').trim();
  if (!trackerId) return null;
  return db.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get(trackerId) ?? null;
}

export function listTrackerAccounts(db) {
  return db.prepare('SELECT * FROM tracker_accounts ORDER BY id').all().map(publicTrackerAccount);
}

export function addTrackerAccount(db, {
  id,
  provider,
  name = null,
  baseUrl,
  authKind = 'pat',
  secretRef,
  email = null,
  deployment = 'server',
  repository = null,
  owner = null,
  repo = null,
  appId = null,
  installationId = null,
  app_id: appIdSnake = undefined,
  installation_id: installationIdSnake = undefined,
}) {
  const trackerId = String(id ?? name ?? '').trim();
  if (!TRACKER_ID.test(trackerId)) {
    throw new Error('Tracker id must be 2-64 characters: letters, digits, dot, dash or underscore');
  }
  const providerName = String(provider ?? '').trim().toLowerCase();
  if (!providerName) throw new Error('Need --provider <name>');
  if (!KNOWN_PROVIDERS.includes(providerName)) {
    throw new Error(`Unknown tracker provider: ${providerName}. Known: ${KNOWN_PROVIDERS.join(', ')}`);
  }
  const url = validateBaseUrl(
    providerName === 'github' && !String(baseUrl ?? '').trim() ? GITHUB_DEFAULT_BASE_URL : baseUrl,
  );
  const auth = validateAuthKind(authKind);
  const ref = validateSecretRef(secretRef);
  if (auth === 'basic' && !String(email ?? '').trim()) {
    throw new Error('--email is required for basic auth');
  }
  if (providerName === 'github' && !['pat', 'bearer', 'github-app'].includes(auth)) {
    throw new Error('GitHub auth kind must be pat, bearer or github-app');
  }
  let normalizedRepository = null;
  const appIdValue = appId ?? appIdSnake;
  const installationIdValue = installationId ?? installationIdSnake;
  if (providerName === 'github') {
    try {
      normalizedRepository = resolveGithubRepository({ repository, owner, repo });
    } catch (error) {
      throw new Error(error.message);
    }
    if (!normalizedRepository) {
      throw new Error('GitHub tracker requires repository (--repository owner/repo or --owner and --repo)');
    }
    if (auth === 'github-app') {
      const appIdText = String(appIdValue ?? '').trim();
      const installationText = String(installationIdValue ?? '').trim();
      if (!appIdText) throw new Error('GitHub App auth requires --app-id <id>');
      if (!installationText) throw new Error('GitHub App auth requires --installation-id <id>');
      if (!/^\d+$/.test(appIdText)) throw new Error('GitHub App --app-id must be numeric');
      if (!/^\d+$/.test(installationText)) throw new Error('GitHub App --installation-id must be numeric');
    }
  }
  if (getTrackerAccount(db, trackerId)) throw new Error(`Tracker account already exists: ${trackerId}`);
  const timestamp = now();
  const config = JSON.stringify({
    deployment,
    ...(email ? { email: String(email).trim() } : {}),
    ...(providerName === 'github' ? { repository: normalizedRepository } : {}),
    ...(providerName === 'github' && auth === 'github-app'
      ? {
        app_id: String(appIdValue ?? '').trim(),
        installation_id: String(installationIdValue ?? '').trim(),
      }
      : {}),
  });
  db.prepare(`INSERT INTO tracker_accounts(id, provider, name, base_url, auth_kind, secret_ref, config, status, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    trackerId,
    providerName,
    String(name ?? trackerId).trim() || trackerId,
    url,
    auth,
    ref,
    config,
    'active',
    timestamp,
    timestamp,
  );
  return getTrackerAccount(db, trackerId);
}

export function removeTrackerAccount(db, id) {
  const trackerId = String(id ?? '').trim();
  const row = getTrackerAccount(db, trackerId);
  if (!row) throw new Error(`Tracker account not found: ${trackerId}`);
  const bindings = db.prepare('SELECT COUNT(*) AS count FROM tracker_projects WHERE tracker_id = ?').get(trackerId).count;
  db.prepare('DELETE FROM tracker_accounts WHERE id = ?').run(trackerId);
  return { removed: true, id: trackerId, bindings };
}

export function bindTrackerProject(db, {
  trackerId,
  project,
  externalProjectId,
  externalProjectKey = null,
  direction = 'push',
  importPolicy = undefined,
  import: importAlias = undefined,
}) {
  const account = getTrackerAccount(db, trackerId);
  if (!account) throw new Error(`Tracker account not found: ${String(trackerId ?? '').trim()}`);
  if (!project?.id) throw new Error('Project is required for tracker bind');
  const dir = String(direction ?? 'push').trim().toLowerCase();
  if (!DIRECTIONS.includes(dir)) throw new Error(`--direction must be one of ${DIRECTIONS.join('|')}`);
  const policyInput = importPolicy ?? importAlias;
  let policy = null;
  if (policyInput !== undefined && policyInput !== null) {
    policy = String(policyInput).trim().toLowerCase();
    if (!IMPORT_POLICIES.includes(policy)) {
      throw new Error(`--import must be one of ${IMPORT_POLICIES.join('|')}`);
    }
  }
  const externalKey = String(externalProjectKey ?? externalProjectId ?? '').trim();
  if (!externalKey) throw new Error('Need --external <PROJECT_KEY>');
  const externalId = String(externalProjectId ?? externalKey).trim() || externalKey;
  const timestamp = now();
  const existing = db.prepare('SELECT * FROM tracker_projects WHERE tracker_id = ? AND external_project_id = ?')
    .get(account.id, externalId);
  let bindingId;
  if (existing) {
    const config = accountConfig(existing);
    if (policy !== null) config.import = policy;
    const serialized = policy === null ? (existing.config ?? '{}') : JSON.stringify(config);
    db.prepare(`UPDATE tracker_projects
      SET external_project_key = ?, project_id = ?, direction = ?, config = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?`).run(externalKey, project.id, dir, serialized, timestamp, existing.id);
    bindingId = existing.id;
  } else {
    const config = policy === null ? '{}' : JSON.stringify({ import: policy });
    const info = db.prepare(`INSERT INTO tracker_projects(tracker_id, external_project_id, external_project_key, project_id, direction, config, revision, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      account.id,
      externalId,
      externalKey,
      project.id,
      dir,
      config,
      1,
      timestamp,
      timestamp,
    );
    bindingId = Number(info.lastInsertRowid);
  }
  const row = db.prepare(`SELECT tp.*, p.code AS project_code
    FROM tracker_projects tp JOIN projects p ON p.id = tp.project_id
    WHERE tp.id = ?`).get(bindingId);
  const warning = project.code && externalKey.toUpperCase() === String(project.code).toUpperCase()
    ? `AKS project code ${project.code} matches external key ${externalKey}; AKS and tracker keys can be confused.`
    : null;
  return { binding: publicBinding(row), warning };
}

function emptyOutboxCounts() {
  return Object.fromEntries(OUTBOX_STATUSES.map((status) => [status, 0]));
}

function resolveStatusTask(db, taskRef, project) {
  if (!taskRef) return null;
  const id = String(typeof taskRef === 'object' ? taskRef.id : taskRef).trim().toUpperCase();
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!row) throw new Error(`Task not found: ${id || '—'}`);
  if (project && row.project_id !== project.id) {
    throw new Error(`Task ${row.id} does not belong to project ${project.code ?? project.id}`);
  }
  return row;
}

export function trackerStatus(db, { project = null, task = null, taskId = null } = {}) {
  const accounts = listTrackerAccounts(db);
  const taskRow = resolveStatusTask(db, task ?? taskId, project);
  const bindingRows = taskRow
    ? db.prepare(`SELECT tp.*, p.code AS project_code, ta.provider AS provider
        FROM tracker_projects tp
        JOIN projects p ON p.id = tp.project_id
        LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
        WHERE tp.id IN (SELECT DISTINCT tracker_project_id FROM task_tracker_links WHERE task_id = ?)
        ORDER BY tp.id`).all(taskRow.id)
    : project
      ? db.prepare(`SELECT tp.*, p.code AS project_code, ta.provider AS provider
          FROM tracker_projects tp
          JOIN projects p ON p.id = tp.project_id
          LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
          WHERE tp.project_id = ? ORDER BY tp.id`).all(project.id)
      : db.prepare(`SELECT tp.*, p.code AS project_code, ta.provider AS provider
          FROM tracker_projects tp
          JOIN projects p ON p.id = tp.project_id
          LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
          ORDER BY tp.id`).all();
  const bindings = bindingRows.map(publicBinding);
  const bindingIds = bindingRows.map((row) => row.id);

  let linkRows = [];
  let outboxRows = [];
  if (taskRow) {
    linkRows = db.prepare(`SELECT l.*, tp.tracker_id AS tracker_id, ta.provider AS provider
      FROM task_tracker_links l
      JOIN tracker_projects tp ON tp.id = l.tracker_project_id
      LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
      WHERE l.task_id = ? ORDER BY l.id`).all(taskRow.id);
    outboxRows = db.prepare('SELECT * FROM tracker_outbox WHERE task_id = ? ORDER BY id').all(taskRow.id);
  } else if (bindingIds.length) {
    const placeholders = bindingIds.map(() => '?').join(',');
    linkRows = db.prepare(`SELECT l.*, tp.tracker_id AS tracker_id, ta.provider AS provider
      FROM task_tracker_links l
      JOIN tracker_projects tp ON tp.id = l.tracker_project_id
      LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
      WHERE l.tracker_project_id IN (${placeholders}) ORDER BY l.id`).all(...bindingIds);
    outboxRows = db.prepare(`SELECT * FROM tracker_outbox
      WHERE tracker_project_id IN (${placeholders}) ORDER BY id`).all(...bindingIds);
  }
  const outboxCounts = emptyOutboxCounts();
  for (const row of outboxRows) {
    if (Object.hasOwn(outboxCounts, row.status)) outboxCounts[row.status] += 1;
  }
  const counts = {
    links: linkRows.length,
    outbox: outboxCounts,
  };
  return {
    scope: taskRow ? 'task' : (project ? 'project' : 'all'),
    project: project ? { id: project.id, code: project.code ?? null, name: project.name ?? null } : null,
    task: taskRow
      ? {
        id: taskRow.id,
        project_id: taskRow.project_id,
        description: taskRow.description,
        status: taskRow.status,
      }
      : null,
    accounts,
    bindings,
    counts,
    links: linkRows.map(publicTaskLink),
    outbox: outboxRows.map(publicOutboxOperation),
  };
}

export function trackerLog(db, { limit = TRACKER_LOG_DEFAULT_LIMIT } = {}) {
  const parsed = Number(limit);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--limit must be a positive integer');
  const rows = db.prepare('SELECT * FROM tracker_events ORDER BY created_at DESC, id DESC LIMIT ?').all(parsed);
  return rows.map((row) => ({
    id: row.id,
    tracker_project_id: row.tracker_project_id ?? null,
    task_id: row.task_id ?? null,
    action: row.action,
    actor: row.actor ?? null,
    created_at: row.created_at,
    details: row.details === null || row.details === undefined
      ? null
      : truncate(redact(String(row.details)).replace(/\s+/g, ' ').trim(), TRACKER_EVENT_DETAILS_LIMIT),
  }));
}

export function retryTrackerOutbox(db, outboxId, { now: clockNow = now, actor = 'cli' } = {}) {
  const raw = typeof outboxId === 'number' ? outboxId : Number(String(outboxId ?? '').trim());
  if (!Number.isInteger(raw) || raw < 1) {
    throw new Error(`Tracker outbox operation not found: ${outboxId ?? '—'}`);
  }
  const row = db.prepare('SELECT * FROM tracker_outbox WHERE id = ?').get(raw);
  if (!row) throw new Error(`Tracker outbox operation not found: ${raw}`);
  if (row.status !== 'dead' && row.status !== 'failed') {
    throw new Error(`Cannot retry tracker outbox ${raw}: status is ${row.status} (only dead or failed can be retried)`);
  }
  const timestamp = Number(typeof clockNow === 'function' ? clockNow() : clockNow);
  const eventId = transaction(db, () => {
    const info = db.prepare(`UPDATE tracker_outbox
      SET status = 'pending', attempts = 0, available_at = ?, locked_at = NULL,
          last_error = NULL, updated_at = ?
      WHERE id = ? AND status IN ('dead', 'failed')`).run(timestamp, timestamp, raw);
    if (!info.changes) throw new Error(`Cannot retry tracker outbox ${raw}: status changed concurrently`);
    const details = JSON.stringify({
      outboxId: raw,
      previousStatus: row.status,
      operation: row.operation,
      lastError: row.last_error ? truncate(redact(row.last_error), 500) : null,
    });
    const inserted = db.prepare(`INSERT INTO tracker_events(
        tracker_project_id, task_id, action, details, actor, created_at
      ) VALUES(?,?,?,?,?,?)`).run(
      row.tracker_project_id ?? null,
      row.task_id ?? null,
      'retry',
      details,
      String(actor ?? 'cli'),
      timestamp,
    );
    return Number(inserted.lastInsertRowid);
  });
  const updated = db.prepare('SELECT * FROM tracker_outbox WHERE id = ?').get(raw);
  const outbox = publicOutboxOperation(updated);
  return {
    ok: true,
    retried: true,
    id: raw,
    previous_status: row.status,
    previous_error: row.last_error == null ? null : redact(row.last_error),
    event_id: eventId,
    status: updated.status,
    attempts: updated.attempts,
    available_at: updated.available_at,
    updated_at: updated.updated_at,
    last_error: updated.last_error == null ? null : redact(updated.last_error),
    outbox,
  };
}

function doctorScrub(message, secret) {
  let text = String(message ?? '');
  const token = String(secret ?? '');
  if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  return truncate(redact(text).replace(/\s+/g, ' ').trim(), 500);
}

function formatDoctorStatuses(issueTypes) {
  return issueTypes.map((type) => {
    const names = (type.statuses ?? [])
      .map((status) => (status.name ? `${status.name}${status.id ? `(${status.id})` : ''}` : status.id))
      .filter(Boolean)
      .join(', ');
    return `${type.name ?? 'issueType'}: ${names || 'none'}`;
  }).join('; ');
}

function formatDoctorTransitions(issueKey, transitions) {
  const list = transitions.map((transition) => {
    const target = transition.to?.name ? ` -> ${transition.to.name}` : '';
    return `${transition.id ?? '?'} ${transition.name ?? '?'}${target}`;
  }).join(', ');
  return `${issueKey}: ${list || 'none'}`;
}

export async function trackerDoctor(db, {
  project = null,
  p = paths(),
  env = process.env,
  fetchImpl,
  timeoutMs,
  retries,
  budgetMs,
  now: clockNow,
  sleep,
  random,
} = {}) {
  const select = `SELECT tp.*, p.code AS project_code
    FROM tracker_projects tp
    JOIN projects p ON p.id = tp.project_id`;
  const bindingRows = project
    ? db.prepare(`${select} WHERE tp.project_id = ? ORDER BY tp.id`).all(project.id)
    : db.prepare(`${select} ORDER BY tp.id`).all();
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  if (!bindingRows.length) {
    add(
      'binding',
      'error',
      project
        ? `No tracker bindings for project ${project.code ?? project.id}`
        : 'No tracker bindings configured',
    );
    return {
      ok: false,
      errors: 1,
      project: project ? { id: project.id, code: project.code ?? null } : null,
      bindings: [],
      checks,
    };
  }

  for (const binding of bindingRows) {
    const externalKey = binding.external_project_key ?? binding.external_project_id;
    const prefix = `${binding.tracker_id}/${externalKey}`;
    const account = getTrackerAccount(db, binding.tracker_id);
    if (!account) {
      add(`${prefix}:account`, 'error', `Tracker account not found: ${binding.tracker_id}`);
      continue;
    }
    if (account.status !== 'active') {
      add(`${prefix}:account`, 'error', `Tracker account ${account.id} is ${account.status}`);
      continue;
    }

    const bindingConfig = accountConfig(binding);
    const docsBinding = isDocsBindingConfig(bindingConfig)
      || String(account.provider ?? '').toLowerCase() === 'confluence';
    if (docsBinding) {
      let secret = null;
      try {
        secret = resolveSecret(account.secret_ref, { p, env });
        const adapter = createDocAdapter({
          account,
          secret,
          fetchImpl,
          timeoutMs,
          retries,
          budgetMs,
          now: clockNow,
          sleep,
          random,
        });
        const verified = await adapter.verify();
        const user = verified?.user?.displayName ?? verified?.user?.name ?? verified?.user?.username ?? '—';
        add(`${prefix}:connection`, 'ok', doctorScrub(`authenticated as ${user}`, secret));
        add(
          `${prefix}:documents`,
          'ok',
          doctorScrub(`docs binding for Confluence space ${bindingConfig.space ?? externalKey}`, secret),
        );
      } catch (error) {
        add(`${prefix}:connection`, 'error', doctorScrub(error?.message ?? String(error), secret));
      }
      continue;
    }

    let secret = null;
    let adapter = null;
    try {
      secret = resolveSecret(account.secret_ref, { p, env });
      adapter = createTrackerAdapter({
        account,
        secret,
        fetchImpl,
        timeoutMs,
        retries,
        budgetMs,
        now: clockNow,
        sleep,
        random,
      });
      const verified = await adapter.verify();
      const user = verified?.user?.displayName ?? verified?.user?.name ?? '—';
      add(`${prefix}:connection`, 'ok', doctorScrub(`authenticated as ${user}`, secret));
    } catch (error) {
      add(`${prefix}:connection`, 'error', doctorScrub(error?.message ?? String(error), secret));
      continue;
    }

    const safe = (value) => doctorScrub(value, secret);
    try {
      const resolved = await adapter.resolveProject(externalKey);
      const label = [resolved?.key, resolved?.name].filter(Boolean).join(' — ') || externalKey;
      add(`${prefix}:project`, 'ok', safe(`project accessible: ${label}`));
    } catch (error) {
      add(`${prefix}:project`, 'error', safe(error?.message ?? String(error)));
      continue;
    }

    if (typeof adapter.getProjectStatuses === 'function') {
      try {
        const issueTypes = await adapter.getProjectStatuses({ projectKey: externalKey });
        if (Array.isArray(issueTypes) && issueTypes.length) {
          add(`${prefix}:statuses`, 'ok', safe(formatDoctorStatuses(issueTypes)));
        } else {
          add(`${prefix}:statuses`, 'warn', 'adapter returned no statuses');
        }
      } catch (error) {
        add(`${prefix}:statuses`, 'error', safe(error?.message ?? String(error)));
      }
    }

    if (typeof adapter.getTransitions === 'function') {
      const link = db.prepare(`SELECT external_key FROM task_tracker_links
        WHERE tracker_project_id = ? ORDER BY id LIMIT 1`).get(binding.id);
      if (!link) {
        add(`${prefix}:transitions`, 'skip', 'no linked issue; transitions not checked');
      } else {
        try {
          const transitions = await adapter.getTransitions({ issueKey: link.external_key });
          add(
            `${prefix}:transitions`,
            'ok',
            safe(formatDoctorTransitions(link.external_key, Array.isArray(transitions) ? transitions : [])),
          );
        } catch (error) {
          add(`${prefix}:transitions`, 'error', safe(error?.message ?? String(error)));
        }
      }
    }
  }

  const errors = checks.filter((check) => check.status === 'error').length;
  return {
    ok: errors === 0,
    errors,
    project: project ? { id: project.id, code: project.code ?? null } : null,
    bindings: bindingRows.map(publicBinding),
    checks,
  };
}
