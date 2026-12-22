import { memoryMetrics } from '../models/semantic.mjs';
import { now } from '../../util.mjs';

function parseJsonList(value, fallback = []) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function asList(value) {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  return String(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function toTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && String(value).trim() !== '') return numeric;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

export function buildGraph(db, {
  projectIds = null,
  scopes = null,
  types = null,
  statuses = null,
  channels = null,
  agentId = null,
  days = null,
  pinnedOnly = false,
  conflictsOnly = false,
  search = null,
  limit = 1500,
} = {}) {
  const projectFilter = asList(projectIds);
  const scopeFilter = asList(scopes);
  const typeFilter = asList(types);
  const statusFilter = asList(statuses);
  const channelFilter = asList(channels);
  const query = String(search ?? '').trim().toLowerCase();
  const maxNodes = Math.max(50, Math.min(5000, Number(limit) || 1500));
  const cutoff = days ? now() - Number(days) * 86400000 : null;

  const projects = db.prepare('SELECT id, name, code FROM projects WHERE archived_at IS NULL').all();
  const dataProjectIds = new Set();
  for (const table of ['memories', 'tasks', 'project_skills', 'strategies', 'plans', 'cycles']) {
    try {
      for (const row of db.prepare(`SELECT DISTINCT project_id FROM ${table} WHERE project_id IS NOT NULL`).all()) {
        dataProjectIds.add(row.project_id);
      }
    } catch { /* table may not exist in an older database */ }
  }
  const projectSet = new Set(projectFilter ?? []);
  const matchesFilter = (project) => projectSet.has(project.id) || projectSet.has(project.code ?? '');
  const allowedProjects = projects.filter((project) => (
    projectFilter
      ? matchesFilter(project)
      : dataProjectIds.has(project.id)
  ));
  const allowedIds = new Set(allowedProjects.map((p) => p.id));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));

  const nodes = [];
  const byId = new Map();
  const addNode = (node) => {
    if (byId.has(node.id)) return byId.get(node.id);
    nodes.push(node);
    byId.set(node.id, node);
    return node;
  };

  for (const project of allowedProjects) {
    addNode({
      id: `project:${project.id}`,
      kind: 'project',
      label: project.name,
      subtitle: project.code ?? project.id,
      project_id: project.id,
      status: 'active',
      size: 1,
      flags: [],
    });
  }

  const projectAllowed = (projectId) => !projectFilter || !projectId || allowedIds.has(projectId);
  const memoryRows = db.prepare('SELECT * FROM memories ORDER BY id ASC').all().filter((row) => projectAllowed(row.project_id));
  const decisionRows = new Map(db.prepare('SELECT * FROM decisions').all().map((row) => [row.memory_id, row]));
  const conflictRows = db.prepare('SELECT * FROM memory_conflicts').all();
  const conflictFor = new Map();
  for (const conflict of conflictRows) {
    if (conflict.status !== 'open') continue;
    conflictFor.set(conflict.left_id, true);
    conflictFor.set(conflict.right_id, true);
  }
  const driftRows = db.prepare('SELECT * FROM drift_reports').all();
  const driftFor = new Map();
  for (const drift of driftRows) {
    if (drift.memory_id && ['open', 'waiting_human'].includes(drift.status)) driftFor.set(drift.memory_id, true);
  }

  const includedMemoryIds = new Set();
  for (const row of memoryRows) {
    if (projectFilter && row.project_id && !allowedIds.has(row.project_id)) continue;
    if (scopeFilter && !scopeFilter.includes(row.scope)) continue;
    if (typeFilter && !typeFilter.includes(row.type)) continue;
    if (statusFilter && !statusFilter.includes(row.status)) continue;
    if (channelFilter && !channelFilter.includes(row.channel ?? 'shared')) continue;
    if (cutoff && row.updated_at < cutoff) continue;
    if (pinnedOnly && !row.pinned) continue;
    if (conflictsOnly && !conflictFor.has(row.id) && !driftFor.has(row.id)) continue;
    if (agentId && row.channel === 'private' && row.agent_id !== agentId) continue;
    const decision = decisionRows.get(row.id);
    const kind = decision ? 'decision' : 'memory';
    const flags = [];
    if (row.pinned) flags.push('pinned');
    if (conflictFor.has(row.id)) flags.push('conflict');
    if (driftFor.has(row.id)) flags.push('drift');
    if (row.channel === 'private') flags.push('private');
    if (decision && decision.blocking) flags.push('blocking');
    addNode({
      id: `m_${row.id}`,
      kind,
      label: row.title,
      subtitle: `${row.scope}/${row.type} · ${row.key}`,
      project_id: row.project_id ?? null,
      scope: row.scope,
      channel: row.channel ?? 'shared',
      type: row.type,
      status: row.status,
      confidence: Number(row.confidence),
      evidence_count: row.evidence_count,
      pinned: Boolean(row.pinned),
      created_at: toTimestamp(row.created_at),
      updated_at: toTimestamp(row.updated_at),
      size: 1 + Math.log1p(Number(row.evidence_count) || 0) + Number(row.confidence || 0),
      flags,
      metadata: {
        revision: row.revision,
        source: row.source,
        source_ref: row.source_ref,
        decision: decision ? {
          status: decision.status,
          blocking: Boolean(decision.blocking),
          chosen_option: decision.chosen_option,
          rationale: decision.rationale,
        } : null,
      },
    });
    includedMemoryIds.add(row.id);
    if (row.project_id && !byId.has(`project:${row.project_id}`)) {
      addNode({
        id: `project:${row.project_id}`,
        kind: 'project',
        label: projectName.get(row.project_id) ?? row.project_id,
        subtitle: row.project_id,
        project_id: row.project_id,
        status: 'active',
        size: 1,
        flags: [],
      });
    }
  }

  const taskRows = db.prepare('SELECT * FROM tasks ORDER BY number DESC').all().filter((row) => projectAllowed(row.project_id));
  const includedTasks = new Set();
  for (const row of taskRows) {
    if (projectFilter && !allowedIds.has(row.project_id)) continue;
    if (cutoff && row.updated_at < cutoff) continue;
    if (conflictsOnly) continue;
    addNode({
      id: `task:${row.id}`,
      kind: 'task',
      label: `${row.id} ${row.description}`,
      subtitle: row.status,
      project_id: row.project_id,
      status: row.status,
      role: row.role,
      assignee: row.assignee,
      created_at: toTimestamp(row.created_at),
      updated_at: toTimestamp(row.updated_at),
      size: 1.4 + (row.status === 'done' ? 0.2 : 0),
      flags: row.status === 'blocked' ? ['blocked'] : [],
      metadata: { score: row.score, kind: row.kind, tags: parseJsonList(row.tags) },
    });
    includedTasks.add(row.id);
  }

  const skillRows = db.prepare('SELECT * FROM skills ORDER BY name').all();
  if (!conflictsOnly && !pinnedOnly) {
    for (const row of skillRows) {
      if (projectFilter && row.scope === 'project') continue;
      addNode({
        id: `skill:${row.name}`,
        kind: 'skill',
        label: row.name,
        subtitle: row.description ?? row.origin ?? 'skill',
        project_id: null,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.updated_at),
        size: 1.2,
        flags: [],
        metadata: { scope: row.scope, origin: row.origin },
      });
    }
    for (const row of db.prepare('SELECT * FROM project_skills').all().filter((entry) => projectAllowed(entry.project_id))) {
      if (projectFilter && !allowedIds.has(row.project_id)) continue;
      addNode({
        id: `project_skill:${row.project_id}:${row.name}`,
        kind: 'skill',
        label: row.name,
        subtitle: row.description ?? 'project skill',
        project_id: row.project_id,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.updated_at),
        size: 1.1,
        flags: [],
        metadata: { scope: 'project', origin: row.origin },
      });
    }
  }

  if (!conflictsOnly && !pinnedOnly) {
    for (const row of db.prepare('SELECT * FROM strategies').all().filter((entry) => projectAllowed(entry.project_id))) {
      if (projectFilter && !allowedIds.has(row.project_id)) continue;
      if (cutoff && row.updated_at < cutoff) continue;
      addNode({
        id: `strategy:${row.id}`,
        kind: 'strategy',
        label: row.title,
        subtitle: row.status,
        project_id: row.project_id,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.updated_at),
        size: 1.8,
        flags: [],
        metadata: { vision: row.vision, value: row.value_proposition, differentiation: row.differentiation },
      });
    }
    for (const row of db.prepare('SELECT * FROM plans').all().filter((entry) => projectAllowed(entry.project_id))) {
      if (projectFilter && !allowedIds.has(row.project_id)) continue;
      if (cutoff && row.updated_at < cutoff) continue;
      addNode({
        id: `plan:${row.id}`,
        kind: 'plan',
        label: row.title,
        subtitle: row.status,
        project_id: row.project_id,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.updated_at),
        size: 1.6,
        flags: [],
        metadata: { goal: row.goal, risks: row.risks, rollback: row.rollback_plan },
      });
    }
    for (const row of db.prepare('SELECT * FROM cycles').all().filter((entry) => projectAllowed(entry.project_id))) {
      if (projectFilter && !allowedIds.has(row.project_id)) continue;
      if (cutoff && row.created_at < cutoff) continue;
      addNode({
        id: `cycle:${row.id}`,
        kind: 'cycle',
        label: `cycle #${row.id}: ${row.kind}`,
        subtitle: row.verdict ?? row.status,
        project_id: row.project_id,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.closed_at ?? row.created_at),
        size: 1.2,
        flags: row.guardrail_violation ? ['guardrail'] : [],
        metadata: { hypothesis: row.hypothesis, improvement: row.improvement, verdict: row.verdict, stop_reason: row.stop_reason },
      });
    }
  }

  const agentRows = db.prepare('SELECT * FROM agents').all();
  if (!conflictsOnly && !pinnedOnly) {
    for (const row of agentRows) {
      addNode({
        id: `agent:${row.id}`,
        kind: 'agent',
        label: row.name || row.id,
        subtitle: row.role,
        project_id: null,
        status: row.status,
        created_at: toTimestamp(row.created_at),
        updated_at: toTimestamp(row.updated_at),
        size: 1.1,
        flags: [],
        metadata: { role: row.role },
      });
    }
  }

  const edges = [];
  const addEdge = (source, target, relation, weight = 1, status = 'active') => {
    if (!byId.has(source) || !byId.has(target) || source === target) return;
    edges.push({ id: `${source}->${target}:${relation}`, source, target, relation, weight, status });
  };
  for (const node of nodes) {
    if (node.kind === 'memory' || node.kind === 'decision') {
      if (node.project_id) addEdge(`project:${node.project_id}`, node.id, 'contains', 1);
    } else if (node.kind === 'task' || node.kind === 'strategy' || node.kind === 'plan' || node.kind === 'cycle') {
      if (node.project_id) addEdge(`project:${node.project_id}`, node.id, 'contains', 1);
    } else if (node.kind === 'skill' && node.id.startsWith('project_skill:')) {
      if (node.project_id) addEdge(`project:${node.project_id}`, node.id, 'contains', 1);
    }
  }
  for (const link of db.prepare('SELECT * FROM memory_links').all()) {
    if (!includedMemoryIds.has(link.from_id) || !includedMemoryIds.has(link.to_id)) continue;
    addEdge(`m_${link.from_id}`, `m_${link.to_id}`, link.relation, 1.2);
  }
  for (const row of memoryRows) {
    if (!includedMemoryIds.has(row.id)) continue;
    if (row.supersedes_id && includedMemoryIds.has(row.supersedes_id)) {
      addEdge(`m_${row.id}`, `m_${row.supersedes_id}`, 'supersedes', 1.5);
    }
    if (row.task_id) addEdge(`task:${row.task_id}`, `m_${row.id}`, row.channel === 'handoff' ? 'handoff' : 'task_memory', 1);
  }
  for (const conflict of conflictRows) {
    if (!includedMemoryIds.has(conflict.left_id) || !includedMemoryIds.has(conflict.right_id)) continue;
    addEdge(`m_${conflict.left_id}`, `m_${conflict.right_id}`, 'conflicts', 2, conflict.status);
  }
  for (const claim of db.prepare("SELECT * FROM memory_claims WHERE status = 'active'").all()) {
    if (!includedMemoryIds.has(claim.memory_id)) continue;
    addEdge(`agent:${claim.agent_id}`, `m_${claim.memory_id}`, 'claims', 1.6);
  }
  for (const drift of driftRows) {
    if (!drift.memory_id || !includedMemoryIds.has(drift.memory_id) || !drift.task_id) continue;
    if (!includedTasks.has(drift.task_id)) continue;
    addEdge(`m_${drift.memory_id}`, `task:${drift.task_id}`, 'drift', 1.8, drift.status);
  }
  for (const plan of db.prepare('SELECT * FROM plans').all()) {
    if (!byId.has(`plan:${plan.id}`)) continue;
    if (plan.strategy_id && byId.has(`strategy:${plan.strategy_id}`)) addEdge(`strategy:${plan.strategy_id}`, `plan:${plan.id}`, 'plans', 1.5);
  }
  for (const cycle of db.prepare('SELECT * FROM cycles').all()) {
    if (!byId.has(`cycle:${cycle.id}`)) continue;
    if (cycle.plan_id && byId.has(`plan:${cycle.plan_id}`)) addEdge(`plan:${cycle.plan_id}`, `cycle:${cycle.id}`, 'iterates', 1);
    if (cycle.strategy_id && byId.has(`strategy:${cycle.strategy_id}`)) addEdge(`strategy:${cycle.strategy_id}`, `cycle:${cycle.id}`, 'iterates', 1);
    if (cycle.task_id && byId.has(`task:${cycle.task_id}`)) addEdge(`task:${cycle.task_id}`, `cycle:${cycle.id}`, 'iterates', 1);
  }
  for (const task of taskRows) {
    if (!byId.has(`task:${task.id}`)) continue;
    if (task.assignee && byId.has(`agent:${task.assignee}`)) addEdge(`agent:${task.assignee}`, `task:${task.id}`, 'assigned', 1.4);
  }

  let filteredNodes = nodes;
  let filteredEdges = edges;
  const referencedProjects = new Set();
  for (const node of filteredNodes) {
    if (node.kind !== 'project' && node.project_id) referencedProjects.add(node.project_id);
  }
  for (const edge of filteredEdges) {
    for (const endpoint of [edge.source, edge.target]) {
      if (endpoint.startsWith('project:')) referencedProjects.add(endpoint.slice('project:'.length));
    }
  }
  const visibleProjects = allowedProjects.filter((project) => (
    referencedProjects.has(project.id) || (projectFilter && matchesFilter(project))
  ));
  const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));
  filteredNodes = filteredNodes.filter((node) => node.kind !== 'project' || visibleProjectIds.has(node.project_id));
  filteredEdges = filteredEdges.filter((edge) => (
    (!edge.source.startsWith('project:') || visibleProjectIds.has(edge.source.slice('project:'.length)))
    && (!edge.target.startsWith('project:') || visibleProjectIds.has(edge.target.slice('project:'.length)))
  ));
  if (query) {
    const keep = new Set(nodes.filter((node) => `${node.label} ${node.subtitle} ${node.id}`.toLowerCase().includes(query)).map((node) => node.id));
    filteredNodes = nodes.filter((node) => keep.has(node.id));
    filteredEdges = edges.filter((edge) => keep.has(edge.source) && keep.has(edge.target));
  }
  let truncated = false;
  if (filteredNodes.length > maxNodes) {
    truncated = true;
    const order = [...filteredNodes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.size - a.size || b.updated_at - a.updated_at);
    const keep = new Set(order.slice(0, maxNodes).map((node) => node.id));
    filteredNodes = filteredNodes.filter((node) => keep.has(node.id));
    filteredEdges = filteredEdges.filter((edge) => keep.has(edge.source) && keep.has(edge.target));
  }

  const byProject = visibleProjects.map((project) => ({
    id: project.id,
    name: project.name,
    code: project.code ?? null,
    memories: memoryRows.filter((row) => row.project_id === project.id && includedMemoryIds.has(row.id)).length,
    active: memoryRows.filter((row) => row.project_id === project.id && includedMemoryIds.has(row.id) && row.status === 'active').length,
    tasks: taskRows.filter((row) => row.project_id === project.id).length,
    done: taskRows.filter((row) => row.project_id === project.id && row.status === 'done').length,
    conflicts: conflictRows.filter((row) => row.project_id === project.id && row.status === 'open').length,
    cycles: db.prepare('SELECT COUNT(*) AS count FROM cycles WHERE project_id = ?').get(project.id).count,
  }));

  const tasksByStatus = {};
  for (const task of taskRows) tasksByStatus[task.status] = (tasksByStatus[task.status] ?? 0) + 1;
  const cyclesTotal = db.prepare('SELECT COUNT(*) AS count FROM cycles').get().count;
  const cyclesOpen = db.prepare("SELECT COUNT(*) AS count FROM cycles WHERE status = 'open'").get().count;
  const skillsTotal = db.prepare('SELECT COUNT(*) AS count FROM skills').get().count;
  return {
    nodes: filteredNodes,
    edges: filteredEdges,
    stats: {
      memory: memoryMetrics(db),
      tasks: { total: taskRows.length, byStatus: tasksByStatus },
      cycles: { total: cyclesTotal, open: cyclesOpen },
      skills: { total: skillsTotal },
      projects: visibleProjects.length,
      byProject,
    },
    meta: {
      generated_at: now(),
      filters: {
        projectIds: projectFilter,
        scopes: scopeFilter,
        types: typeFilter,
        statuses: statusFilter,
        channels: channelFilter,
        agentId,
        days,
        pinnedOnly: Boolean(pinnedOnly),
        conflictsOnly: Boolean(conflictsOnly),
        search: query || null,
      },
      nodes: filteredNodes.length,
      edges: filteredEdges.length,
      truncated,
      limit: maxNodes,
    },
  };
}
