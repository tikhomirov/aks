import { defaults, assistantCatalog } from '../assistants/index.mjs';
export const AGENT_ROLES = ['human', 'worker', ...Object.keys(defaults.roles)];
export const MEMORY_ACTIONS = ['read', 'create', 'draft', 'promote', 'replace', 'forget', 'write', 'admin'];
export const MEMORY_SCOPES = ['global', 'domain', 'project', 'task', 'agent'];

const ALL_SCOPES = [...MEMORY_SCOPES];
const WRITE_SCOPES = {
  human: ALL_SCOPES,
  strategist: [],
  architect: ['project', 'task'],
  planner: ['project', 'task'],
  orchestrator: ['project', 'task', 'agent'],
  'test-writer': ['project', 'task', 'agent'],
  implementer: ['project', 'task', 'agent'],
  verifier: [],
  researcher: [],
  worker: ['project', 'task', 'agent'],
};
// Agents may propose drafts for wider scopes, but cannot activate global or
// domain rules without an explicit human grant.
const DRAFT_SCOPES = {
  human: ALL_SCOPES,
  strategist: [],
  architect: ['project', 'task'],
  planner: ['project', 'task'],
  orchestrator: ['global', 'domain', 'project', 'task', 'agent'],
  'test-writer': ['project', 'task', 'agent'],
  implementer: ['project', 'task', 'agent'],
  verifier: [],
  researcher: [],
  worker: ['project', 'task', 'agent'],
};

function normalizeAction(action) {
  const value = String(action ?? 'read').trim().toLowerCase();
  if (value === 'archive' || value === 'delete') return 'forget';
  if (value === 'write') return 'write';
  if (value === 'update') return 'replace';
  return MEMORY_ACTIONS.includes(value) ? value : value;
}

export function defaultPermission(role, scope, action) {
  if (!AGENT_ROLES.includes(role)) role = assistantCatalog()[role]?.profile;
  const actionName = normalizeAction(action);
  if (role === 'human') return true;
  if (actionName === 'read') return true;
  if (actionName === 'admin') return false;
  if (actionName === 'promote') return false;
  if (role === 'verifier' || role === 'researcher') return false;
  if (actionName === 'draft') return (DRAFT_SCOPES[role] ?? []).includes(scope);
  if (actionName === 'write') {
    const writeScopes = WRITE_SCOPES[role] ?? [];
    const draftScopes = DRAFT_SCOPES[role] ?? [];
    return writeScopes.includes(scope) || draftScopes.includes(scope);
  }
  if (['create', 'replace', 'forget'].includes(actionName)) {
    return (WRITE_SCOPES[role] ?? []).includes(scope);
  }
  return false;
}

function findAgent(db, agentId) {
  if (!agentId) return null;
  return db.prepare('SELECT * FROM agents WHERE id = ?').get(String(agentId)) ?? null;
}

function permissionRow(db, agentId, projectId, scope, channel) {
  const names = [`${scope}/${channel}`, scope, '*'];
  const placeholders = names.map(() => '?').join(',');
  return db.prepare(`
    SELECT * FROM agent_permissions
    WHERE agent_id = ? AND project_id IN ('', ?) AND namespace IN (${placeholders})
    ORDER BY CASE WHEN project_id = ? THEN 1 ELSE 0 END DESC,
      CASE WHEN namespace = ? THEN 3 WHEN namespace = ? THEN 2 WHEN namespace = ? THEN 1 ELSE 0 END DESC
    LIMIT 1
  `).get(agentId, projectId ?? '', ...names, projectId ?? '', names[0], names[1], names[2]) ?? null;
}

function rowAllows(row, action) {
  const actionName = normalizeAction(action);
  if (actionName === 'read') return Boolean(row.can_read);
  if (actionName === 'admin') return Boolean(row.can_admin);
  if (actionName === 'promote') {
    const value = row.can_promote;
    if (value !== undefined && value !== null && Number(value) >= 0) return Boolean(value);
    return Boolean(row.can_admin);
  }
  if (actionName === 'write') return Boolean(row.can_write);
  const column = { create: 'can_create', draft: 'can_draft', replace: 'can_replace', forget: 'can_forget' }[actionName];
  if (!column) return false;
  const value = row[column];
  if (value !== undefined && value !== null && Number(value) >= 0) return Boolean(value);
  return Boolean(row.can_write);
}

export function canMemory(db, { agentId, role = null, projectId = null, scope, channel = 'shared', action = 'read' } = {}) {
  const actionName = normalizeAction(action);
  if (!MEMORY_SCOPES.includes(scope)) return false;
  if (!agentId) {
    if (role) return defaultPermission(role, scope, actionName);
    return true;
  }
  const agent = findAgent(db, agentId);
  if (!agent) {
    // Unconfirmed legacy identities keep their historical behaviour unless the
    // trusted host supplied an explicit role for this request.
    if (role) return defaultPermission(role, scope, actionName);
    return true;
  }
  if (agent.status !== 'active') return false;
  const effectiveRole = role || agent.role;
  if ((effectiveRole === 'strategist' || (!AGENT_ROLES.includes(effectiveRole) && assistantCatalog()[effectiveRole]?.profile === 'strategist')) && actionName !== 'read') return false;
  const row = permissionRow(db, agent.id, projectId ?? '', scope, channel);
  if (row) return rowAllows(row, actionName);
  return defaultPermission(effectiveRole, scope, actionName);
}

export function registerAgent(db, { id, role, name = null } = {}) {
  const agentId = String(id ?? '').trim();
  if (!agentId) throw new Error('Agent ID is required');
  if (!AGENT_ROLES.includes(role) && !assistantCatalog()[role]) throw new Error(`Unknown role: ${role}. Allowed: ${AGENT_ROLES.join(', ')}`);
  const ts = Date.now();
  db.prepare(`
    INSERT INTO agents(id, name, role, status, created_at, updated_at)
    VALUES(?,?,?,'active',?,?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role, status = 'active', updated_at = excluded.updated_at
  `).run(agentId, name, role, ts, ts);
  return db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
}

export function listAgents(db) {
  return db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM agent_permissions p WHERE p.agent_id = a.id) AS permission_count
    FROM agents a ORDER BY a.id
  `).all();
}

export function setAgentPermission(db, agentId, {
  namespace,
  projectId = null,
  read = null,
  write = null,
  admin = null,
  create = null,
  draft = null,
  promote = null,
  replace = null,
  forget = null,
} = {}) {
  const agent = findAgent(db, agentId);
  if (!agent) throw new Error(`Agent not found: ${agentId}`);
  const ns = String(namespace ?? '').trim();
  if (!ns) throw new Error('Permission namespace is required');
  const ts = Date.now();
  const previous = db.prepare('SELECT * FROM agent_permissions WHERE agent_id = ? AND project_id = ? AND namespace = ?')
    .get(agent.id, projectId ?? '', ns);
  const canRead = read ?? (previous ? Boolean(previous.can_read) : false);
  const canWrite = write ?? (previous ? Boolean(previous.can_write) : false);
  const canAdmin = admin ?? (previous ? Boolean(previous.can_admin) : false);
  const specificValue = (name, value, fallback = canWrite) => {
    if (value !== null && value !== undefined) return Number(Boolean(value));
    if (name === 'promote' && admin !== null && admin !== undefined) return Number(Boolean(admin));
    if (name !== 'promote' && write !== null && write !== undefined) return Number(Boolean(write));
    if (previous && previous[`can_${name}`] !== undefined && previous[`can_${name}`] !== null) return Number(previous[`can_${name}`]);
    return fallback ? 1 : 0;
  };
  const canCreate = specificValue('create', create, canWrite);
  const canDraft = specificValue('draft', draft, canWrite);
  const canReplace = specificValue('replace', replace, canWrite);
  const canForget = specificValue('forget', forget, canWrite);
  const canPromote = specificValue('promote', promote, canAdmin);
  db.prepare(`
    INSERT INTO agent_permissions(agent_id, project_id, namespace, can_read, can_write, can_admin,
      can_create, can_draft, can_promote, can_replace, can_forget, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(agent_id, project_id, namespace) DO UPDATE SET
      can_read = excluded.can_read, can_write = excluded.can_write, can_admin = excluded.can_admin,
      can_create = excluded.can_create, can_draft = excluded.can_draft, can_promote = excluded.can_promote,
      can_replace = excluded.can_replace, can_forget = excluded.can_forget, updated_at = excluded.updated_at
  `).run(
    agent.id, projectId ?? '', ns, Number(canRead), Number(canWrite), Number(canAdmin),
    canCreate, canDraft, canPromote, canReplace, canForget, ts,
  );
  return db.prepare('SELECT * FROM agent_permissions WHERE agent_id = ? AND project_id = ? AND namespace = ?')
    .get(agent.id, projectId ?? '', ns);
}

export function revokeAgentPermission(db, agentId, { namespace, projectId = null } = {}) {
  const agent = findAgent(db, agentId);
  if (!agent) throw new Error(`Agent not found: ${agentId}`);
  const ns = String(namespace ?? '').trim();
  if (!ns) throw new Error('Permission namespace is required');
  const ts = Date.now();
  db.prepare(`
    INSERT INTO agent_permissions(agent_id, project_id, namespace, can_read, can_write, can_admin,
      can_create, can_draft, can_promote, can_replace, can_forget, updated_at)
    VALUES(?,?,?,0,0,0,0,0,0,0,0,?)
    ON CONFLICT(agent_id, project_id, namespace) DO UPDATE SET
      can_read = 0, can_write = 0, can_admin = 0, can_create = 0, can_draft = 0, can_promote = 0,
      can_replace = 0, can_forget = 0, updated_at = excluded.updated_at
  `).run(agent.id, projectId ?? '', ns, ts);
  return db.prepare('SELECT * FROM agent_permissions WHERE agent_id = ? AND project_id = ? AND namespace = ?')
    .get(agent.id, projectId ?? '', ns);
}
