export const AGENT_ROLES = ['human', 'strategist', 'planner', 'orchestrator', 'test-writer', 'implementer', 'verifier', 'worker'];

const WRITE_SCOPES = {
  human: ['global', 'domain', 'project', 'task', 'agent'],
  strategist: ['global', 'domain', 'project', 'task'],
  planner: ['project', 'task'],
  orchestrator: ['project', 'task', 'agent'],
  'test-writer': ['project', 'task', 'agent'],
  implementer: ['project', 'task', 'agent'],
  verifier: ['project', 'task', 'agent'],
  worker: ['project', 'task', 'agent'],
};

export function defaultPermission(role, scope, action) {
  if (role === 'human') return true;
  if (action === 'admin') return false;
  if (action === 'read') return true;
  return (WRITE_SCOPES[role] ?? []).includes(scope);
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

export function canMemory(db, { agentId, projectId = null, scope, channel = 'shared', action = 'read' } = {}) {
  if (!agentId) return true;
  const agent = findAgent(db, agentId);
  if (!agent) return true;
  if (agent.status !== 'active') return false;
  if (channel === 'private') return true;
  const row = permissionRow(db, agent.id, projectId ?? '', scope, channel);
  if (row) {
    if (action === 'read') return Boolean(row.can_read);
    if (action === 'write') return Boolean(row.can_write);
    return Boolean(row.can_admin);
  }
  return defaultPermission(agent.role, scope, action);
}

export function registerAgent(db, { id, role, name = null } = {}) {
  const agentId = String(id ?? '').trim();
  if (!agentId) throw new Error('Agent ID is required');
  if (!AGENT_ROLES.includes(role)) throw new Error(`Unknown role: ${role}. Allowed: ${AGENT_ROLES.join(', ')}`);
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

export function setAgentPermission(db, agentId, { namespace, projectId = null, read = null, write = null, admin = null } = {}) {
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
  db.prepare(`
    INSERT INTO agent_permissions(agent_id, project_id, namespace, can_read, can_write, can_admin, updated_at)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(agent_id, project_id, namespace) DO UPDATE SET
      can_read = excluded.can_read, can_write = excluded.can_write, can_admin = excluded.can_admin, updated_at = excluded.updated_at
  `).run(agent.id, projectId ?? '', ns, Number(canRead), Number(canWrite), Number(canAdmin), ts);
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
    INSERT INTO agent_permissions(agent_id, project_id, namespace, can_read, can_write, can_admin, updated_at)
    VALUES(?,?,?,0,0,0,?)
    ON CONFLICT(agent_id, project_id, namespace) DO UPDATE SET
      can_read = 0, can_write = 0, can_admin = 0, updated_at = excluded.updated_at
  `).run(agent.id, projectId ?? '', ns, ts);
  return db.prepare('SELECT * FROM agent_permissions WHERE agent_id = ? AND project_id = ? AND namespace = ?')
    .get(agent.id, projectId ?? '', ns);
}
