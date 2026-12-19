import { now } from '../util.mjs';
import { DIRECTIONS, validateAuthKind, validateBaseUrl, validateSecretRef } from './config.mjs';
import { KNOWN_PROVIDERS } from './adapter.mjs';

const TRACKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

function accountConfig(row) {
  try {
    const parsed = JSON.parse(row.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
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
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function publicBinding(row) {
  if (!row) return null;
  return {
    id: row.id,
    tracker_id: row.tracker_id,
    external_project_id: row.external_project_id,
    external_project_key: row.external_project_key,
    project_id: row.project_id,
    project: row.project_code ?? null,
    direction: row.direction,
    last_sync_at: row.last_sync_at ?? null,
    last_error: row.last_error ?? null,
    revision: row.revision,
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
  const url = validateBaseUrl(baseUrl);
  const auth = validateAuthKind(authKind);
  const ref = validateSecretRef(secretRef);
  if (auth === 'basic' && !String(email ?? '').trim()) {
    throw new Error('--email is required for basic auth');
  }
  if (getTrackerAccount(db, trackerId)) throw new Error(`Tracker account already exists: ${trackerId}`);
  const timestamp = now();
  const config = JSON.stringify({
    deployment,
    ...(email ? { email: String(email).trim() } : {}),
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
}) {
  const account = getTrackerAccount(db, trackerId);
  if (!account) throw new Error(`Tracker account not found: ${String(trackerId ?? '').trim()}`);
  if (!project?.id) throw new Error('Project is required for tracker bind');
  const dir = String(direction ?? 'push').trim().toLowerCase();
  if (!DIRECTIONS.includes(dir)) throw new Error(`--direction must be one of ${DIRECTIONS.join('|')}`);
  const externalKey = String(externalProjectKey ?? externalProjectId ?? '').trim();
  if (!externalKey) throw new Error('Need --external <PROJECT_KEY>');
  const externalId = String(externalProjectId ?? externalKey).trim() || externalKey;
  const timestamp = now();
  const existing = db.prepare('SELECT * FROM tracker_projects WHERE tracker_id = ? AND external_project_id = ?')
    .get(account.id, externalId);
  let bindingId;
  if (existing) {
    db.prepare(`UPDATE tracker_projects
      SET external_project_key = ?, project_id = ?, direction = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?`).run(externalKey, project.id, dir, timestamp, existing.id);
    bindingId = existing.id;
  } else {
    const info = db.prepare(`INSERT INTO tracker_projects(tracker_id, external_project_id, external_project_key, project_id, direction, config, revision, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
      account.id,
      externalId,
      externalKey,
      project.id,
      dir,
      '{}',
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

export function trackerStatus(db, { project = null } = {}) {
  const accounts = listTrackerAccounts(db);
  const filter = project ? 'WHERE tp.project_id = ?' : '';
  const params = project ? [project.id] : [];
  const rows = db.prepare(`SELECT tp.*, p.code AS project_code
    FROM tracker_projects tp JOIN projects p ON p.id = tp.project_id
    ${filter} ORDER BY tp.id`).all(...params);
  const bindings = rows.map(publicBinding);
  const counts = {
    links: 0,
    outbox: { pending: 0, running: 0, failed: 0, dead: 0 },
  };
  if (rows.length) {
    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(',');
    counts.links = db.prepare(`SELECT COUNT(*) AS count FROM task_tracker_links WHERE tracker_project_id IN (${placeholders})`)
      .get(...ids).count;
    const outbox = db.prepare(`SELECT status, COUNT(*) AS count FROM tracker_outbox
      WHERE tracker_project_id IN (${placeholders}) GROUP BY status`).all(...ids);
    for (const row of outbox) {
      if (Object.hasOwn(counts.outbox, row.status)) counts.outbox[row.status] = row.count;
    }
  }
  return { accounts, bindings, counts };
}
