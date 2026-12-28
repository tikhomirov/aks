import { assistantCatalog, assertAssistantOperation } from './modules/assistants/index.mjs';
import { loadConfig, openMemory, openHistory, updateConfig } from './db.mjs';
import { canMemory } from './modules/access/index.mjs';
import { memoryMetrics as computeMemoryMetrics, reindexEmbeddings, semanticConfig } from './modules/models/semantic.mjs';
import { paths } from './paths.mjs';
import {
  bindIntegrationProject,
  findProjectByNormalizedPath,
  projectById,
  projectStatus as buildProjectStatus,
  projectsByRemote,
  rebindIntegrationProject,
  resolveCanonicalProject,
} from './modules/projects/index.mjs';
import { remember, recall, getMemory, forgetMemory, formatMemory, listConflicts, claimMemory, releaseMemory } from './modules/memory/index.mjs';
import { handoff as createHandoff, taskBoard } from './modules/orchestrator/board.mjs';
import { buildGraph } from './modules/analytics/graph.mjs';
import { createDecision, listDecisions, reopenDecision, resolveDecision } from './modules/governance/index.mjs';
import { historySearch } from './modules/history/index.mjs';
import {
  createPlan,
  createStrategy,
  getPlan,
  getStrategy,
  listPlans,
  listStrategies,
  writeStrategyFile,
} from './modules/strategy/index.mjs';
import {
  closeCycle,
  cycleStatus as computeCycleStatus,
  getCycle,
  listCycles,
  setCycleBudget,
  startCycle,
} from './modules/cycles/index.mjs';
import {
  projectSkillDraft,
  projectSkillGet,
  projectSkillsList,
  projectSkillTransition,
  syncProjectSkills,
} from './modules/skills/project-skills.mjs';
import {
  addTaskArtifact,
  addTaskComment,
  completeTask,
  createReport,
  deleteTaskArtifact,
  deleteTaskComment,
  getTask,
  listTaskArtifacts,
  listTaskComments,
  listTasks,
  normalizeTags,
  qualitySettings,
  recordCheck,
  recordCoverage,
  recordMutation,
  recordRepair,
  recordRun,
  recordTest,
  reopenTask,
  retro as computeRetro,
  setTaskDor,
  startTask,
  taskAssign,
  taskDor,
  taskTags,
  unblockTask,
  updateTaskArtifact,
  updateTaskComment,
  verifyTask,
} from './modules/tasks/index.mjs';
import { hashText, parseId, slugify } from './util.mjs';

export const API_VERSION = 1;

function required(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error(`${label} is required (1..512 characters)`);
  return value;
}

function requiredPositiveInt(value, label) {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${label} must be a positive integer`);
  return parsed;
}

function optionalPositiveInt(value, label) {
  if (value === undefined || value === null) return null;
  return requiredPositiveInt(value, label);
}

function allowKeys(input, keys) {
  for (const key of Object.keys(input)) {
    if (!keys.includes(key)) throw new Error(`Unsupported parameter: ${key}`);
  }
}

function optionalBoolean(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function taskOperationId(context, operationId) {
  if (operationId === undefined || operationId === null) return null;
  required(operationId, 'Operation ID');
  return hashText(JSON.stringify([
    context.source ?? 'api',
    context.projectId ?? null,
    context.taskId ?? null,
    context.agentId ?? null,
    operationId,
  ]));
}

function validateBounds(input) {
  for (const [key, max] of [['limit', 50], ['maxTokens', 4000], ['days', 36500]]) {
    if (input[key] === undefined) continue;
    if (key === 'maxTokens') {
      if (!Number.isInteger(input[key])) {
        throw new Error(`${key} must be an integer (<=0 means unlimited)`);
      }
      continue;
    }
    if (!Number.isInteger(input[key]) || input[key] < 1 || input[key] > max) {
      throw new Error(`${key} must be an integer in 1..${max}`);
    }
  }
}

// Explicit context belongs to the caller's trusted adapter, never to model arguments.
export function createKnowledgeStore({ home } = {}) {
  const p = paths({ home });
  const db = openMemory({ p });
  let history;
  const project = (context) => {
    const found = context?.projectId ? projectById(db, context.projectId) : null;
    if (!found) throw new Error('A registered project context is required');
    const workspacePath = typeof context?.workspacePath === 'string' ? context.workspacePath.trim() : '';
    // Identity is the AKS project; the workspace path is only the file root
    // (quality.yml, Reports) of the BB thread environment.
    return workspacePath ? { ...found, path: workspacePath } : found;
  };
  const visible = (context, memory) => {
    if (!memory) return false;
    const own = context.projectId ? projectById(db, context.projectId) : null;
    if (!canMemory(db, {
      agentId: context.agentId ?? null,
      role: context.role ?? null,
      projectId: memory.project_id ?? own?.id ?? null,
      scope: memory.scope,
      channel: memory.channel ?? 'shared',
      action: 'read',
      source: context.source ?? null,
      trusted: context.trusted === true,
    })) return false;
    if (memory.channel === 'private') {
      if (!context.agentId || memory.agent_id !== context.agentId) return false;
    }
    if (memory.scope === 'global') return true;
    if (memory.scope === 'domain') return !!own && JSON.parse(own.domains).includes(memory.domain);
    if (!own || memory.project_id !== own.id) return false;
    if (memory.scope === 'task') return !!context.taskId && memory.task_id === context.taskId;
    if (memory.scope === 'agent') return !!context.agentId && memory.agent_id === context.agentId;
    return true;
  };
  const semanticStatusView = () => {
    const conf = semanticConfig(loadConfig(p));
    const count = Number(db.prepare('SELECT COUNT(*) AS count FROM memory_embeddings').get().count ?? 0);
    return { ...conf, embeddings: count };
  };
  const read = (context, id) => {
    const parsed = parseId(id);
    const memory = parsed ? getMemory(db, parsed) : null;
    if (!visible(context, memory)) return null;
    // Links may refer to another project or task. Do not expose their titles.
    memory.links = memory.links.filter((link) => visible(context, getMemory(db, link.id)));
    return memory;
  };
  const store = {
    version: API_VERSION,
    close() { history?.close(); db.close(); },
    resolveProject({ serverId, externalProjectId }) {
      const row = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
        .get(required(serverId, 'Server ID'), required(externalProjectId, 'External project ID'));
      return row ? projectById(db, row.project_id) : null;
    },
    resolveProjectContext(input = {}) {
      allowKeys(input, ['serverId', 'externalProjectId', 'path', 'remote', 'aksProjectId']);
      if (input.serverId && input.externalProjectId) {
        const row = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
          .get(String(input.serverId), String(input.externalProjectId));
        if (row) return projectById(db, row.project_id);
      }
      if (input.aksProjectId) {
        const found = projectById(db, input.aksProjectId);
        if (found) return found;
        if (typeof input.aksProjectId === 'string' && (input.aksProjectId.includes('/') || input.aksProjectId.startsWith('.'))) {
          return findProjectByNormalizedPath(db, input.aksProjectId);
        }
        return null;
      }
      if (input.path) {
        const found = findProjectByNormalizedPath(db, input.path);
        if (found) return found;
      }
      if (input.remote) {
        const matches = projectsByRemote(db, input.remote);
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
          throw new Error(`Multiple AKS projects share remote ${input.remote}: ${matches.map((row) => `${row.id} (${row.name})`).join(', ')}. Specify aksProjectId explicitly.`);
        }
      }
      return null;
    },
    bindProject(input = {}) {
      allowKeys(input, ['serverId', 'externalProjectId', 'aksProjectId', 'name', 'path', 'remote', 'code', 'domains']);
      return bindIntegrationProject(db, input);
    },
    rebindProject(input = {}) {
      allowKeys(input, ['serverId', 'externalProjectId', 'aksProjectId', 'dryRun', 'mergeFrom']);
      const serverId = required(input.serverId, 'Server ID');
      const externalProjectId = required(input.externalProjectId, 'External project ID');
      const aksProjectId = required(input.aksProjectId, 'AKS project ID');
      const dryRun = optionalBoolean(input.dryRun, 'dryRun') === true;
      const target = resolveCanonicalProject(db, { aksProjectId });
      const mergeFrom = input.mergeFrom === undefined || input.mergeFrom === null
        ? null
        : required(input.mergeFrom, 'mergeFrom');
      return rebindIntegrationProject(db, {
        serverId,
        externalProjectId,
        targetProjectId: target.id,
        mergeFrom,
        dryRun,
        actor: 'api',
      });
    },
    projectStatus(context) {
      const own = project(context);
      const quality = qualitySettings(own.path ?? null);
      return buildProjectStatus(db, own, { quality });
    },
    remember(context, input) {
      allowKeys(input, ['text', 'scope', 'type', 'key', 'title', 'domain', 'replace', 'expectedRevision',
        'operationId', 'status', 'confidence', 'expires', 'channel', 'pinned']);
      if (context.source === 'bb-plugin' && !context.agentId) {
        throw new Error('Access denied: a trusted agent identity is required for BB memory writes');
      }
      const scope = input.scope ?? 'project';
      if (scope === 'task') required(context.taskId, 'Task identity');
      if (scope === 'agent') required(context.agentId, 'Agent identity');
      if (input.replace && (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1)) {
        throw new Error('Replacement requires expectedRevision');
      }
      if (input.operationId !== undefined) required(input.operationId, 'Operation ID');
      const own = scope === 'global' ? null : project(context);
      if (scope === 'domain') {
        const domains = JSON.parse(own?.domains || '[]');
        const domain = input.domain ? String(input.domain).trim().toLowerCase() : domains[0];
        if (!domain || !domains.includes(domain)) {
          throw new Error(`Domain ${input.domain ?? '—'} is not a trusted member of project ${own?.name ?? context.projectId}`);
        }
      }
      const operationId = input.operationId
        ? hashText(JSON.stringify([context.source ?? 'api', context.projectId ?? null, context.taskId ?? null,
          context.agentId ?? null, input.operationId])) : undefined;
      return remember(db, {
        ...input, operationId, scope,
        project: scope === 'project' || scope === 'task' || scope === 'agent' ? own?.id : undefined,
        permissionProjectId: own?.id,
        taskId: context.taskId, agentId: context.agentId, role: context.role ?? null,
        source: context.source ?? 'api', sourceRef: context.sourceRef,
        trusted: context.trusted === true,
        actor: context.agentId ?? context.role ?? 'api',
        privatePatterns: loadConfig(p).privatePatterns,
      });
    },
    recall(context, input = {}) {
      allowKeys(input, ['query', 'scope', 'type', 'brief', 'limit', 'maxTokens', 'includeProposed']);
      validateBounds(input);
      if (input.scope && String(input.scope).split(',').map((item) => item.trim()).includes('task') && !context.taskId) {
        throw new Error('Task scope requires a task identity; refusing to fall back to project memory');
      }
      const own = project(context);
      const result = recall(db, {
        ...input,
        project: own.id,
        taskId: context.taskId,
        agentId: context.agentId,
        role: context.role ?? null,
        source: context.source ?? null,
        trusted: context.trusted === true,
        semanticConfig: loadConfig(p),
        visible: (item) => visible(context, item),
      });
      // Legacy unbound task/agent records stay available via the standalone CLI,
      // but are never guessed into an integration's current task.
      const before = result.items.length;
      result.items = result.items.filter((item) => visible(context, item));
      const removed = before - result.items.length;
      if (typeof result.total === 'number') result.total = Math.max(result.items.length, result.total - removed);
      const baseText = result.items.length ? result.items.map((item) => formatMemory(item, { brief: input.brief })).join('\n') : 'Nothing found.';
      result.text = (typeof result.total === 'number' && result.items.length < result.total)
        ? `${baseText}\n\n(показано ${result.items.length} из ${result.total}; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)`
        : baseText;
      return result;
    },
    get: read,
    forget(context, { id, expectedRevision }) {
      const memory = read(context, id);
      if (!memory) throw new Error('Memory not found');
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('Expected revision is required');
      if (!canMemory(db, {
        agentId: context.agentId ?? null,
        role: context.role ?? null,
        projectId: memory.project_id ?? context.projectId ?? null,
        scope: memory.scope,
        channel: memory.channel ?? 'shared',
        action: 'forget',
        source: context.source ?? null,
        trusted: context.trusted === true,
      })) {
        throw new Error(`Access denied: agent ${context.agentId ?? 'unknown'} cannot forget ${memory.scope}/${memory.channel ?? 'shared'}`);
      }
      return forgetMemory(db, memory.id, {
        expectedRevision,
        actor: context.agentId ?? context.role ?? 'api',
        agentId: context.agentId ?? null,
        role: context.role ?? null,
        source: context.source ?? null,
        trusted: context.trusted === true,
      });
    },
    handoff(context, input = {}) {
      allowKeys(input, ['taskId', 'from', 'to', 'summary', 'artifacts', 'questions', 'nextSteps']);
      const own = project(context);
      const taskId = required(input.taskId ?? context.taskId, 'Task ID');
      const result = createHandoff(db, {
        project: own,
        taskId,
        from: input.from,
        to: input.to,
        summary: input.summary,
        artifacts: input.artifacts,
        questions: input.questions,
        nextSteps: input.nextSteps,
        actor: context.agentId ?? 'api',
      });
      return result;
    },
    board(context, input = {}) {
      allowKeys(input, ['taskId', 'since', 'maxTokens']);
      const own = project(context);
      return taskBoard(db, {
        project: own,
        taskId: required(input.taskId ?? context.taskId, 'Task ID'),
        since: input.since,
        agentId: context.agentId ?? null,
        maxTokens: input.maxTokens,
      });
    },
    conflicts(context, input = {}) {
      allowKeys(input, ['all']);
      const own = project(context);
      return listConflicts(db, { all: input.all === true, projectId: own.id });
    },
    claim(context, input = {}) {
      allowKeys(input, ['id', 'ttlMinutes']);
      required(context.agentId, 'Agent identity');
      const id = parseId(input.id);
      if (!id) throw new Error('Memory ID is required (m_12)');
      return claimMemory(db, id, {
        agentId: context.agentId,
        ttlMinutes: input.ttlMinutes,
        actor: context.agentId,
      });
    },
    release(context, input = {}) {
      allowKeys(input, ['id', 'force']);
      const id = parseId(input.id);
      if (!id) throw new Error('Memory ID is required (m_12)');
      return releaseMemory(db, id, {
        agentId: context.agentId,
        force: input.force === true,
        actor: context.agentId ?? 'api',
      });
    },
    semanticStatus() {
      return semanticStatusView();
    },
    semanticUpdate(input = {}) {
      allowKeys(input, ['enabled', 'provider', 'cmd', 'model', 'dimensions', 'minScore']);
      updateConfig(p, current => ({
        ...current,
        semantic: semanticConfig({ semantic: { ...semanticConfig(current), ...input } }),
      }));
      return semanticStatusView();
    },
    semanticReindex(input = {}) {
      allowKeys(input, ['force', 'limit']);
      return reindexEmbeddings(db, {
        config: loadConfig(p),
        force: input.force === true,
        limit: input.limit,
      });
    },
    memoryMetrics() {
      return computeMemoryMetrics(db);
    },
    graph(input = {}) {
      allowKeys(input, ['projectIds', 'scopes', 'types', 'statuses', 'channels', 'agentId', 'days',
        'pinnedOnly', 'conflictsOnly', 'search', 'limit']);
      return buildGraph(db, input);
    },
    history(context, input = {}) {
      allowKeys(input, ['query', 'brief', 'limit', 'maxTokens', 'days', 'includeTool']);
      validateBounds(input);
      const own = project(context);
      history ??= openHistory({ p });
      return historySearch(history, { ...input, project: own.id });
    },
    projectSkillsList(context, input = {}) {
      allowKeys(input, ['all']);
      const all = optionalBoolean(input.all, 'all') === true;
      const own = project(context);
      return projectSkillsList(db, own, { all, p });
    },
    projectSkillGet(context, input = {}) {
      allowKeys(input, ['name']);
      const own = project(context);
      return projectSkillGet(db, own, { name: required(input.name, 'Skill name'), p });
    },
    projectSkillDraft(context, input = {}) {
      allowKeys(input, ['name', 'description', 'body', 'source']);
      const own = project(context);
      if (typeof input.body !== 'string') throw new Error('body is required');
      return projectSkillDraft(db, own, {
        name: input.name,
        description: input.description,
        body: input.body,
        source: input.source === undefined ? 'agent' : String(input.source),
        p,
      });
    },
    projectSkillTransition(context, input = {}) {
      allowKeys(input, ['name', 'action']);
      const own = project(context);
      return projectSkillTransition(db, own, {
        name: required(input.name, 'Skill name'),
        action: input.action,
        p,
      });
    },
    projectSkillsSync(context, input = {}) {
      allowKeys(input, []);
      const own = project(context);
      return syncProjectSkills(db, own, { p });
    },
    strategyCreate(context, input = {}) {
      allowKeys(input, ['title', 'vision', 'valueProposition', 'differentiation', 'goals', 'metrics',
        'guardrails', 'horizon', 'owner']);
      const own = project(context);
      return createStrategy(db, {
        ...input,
        project: own,
        owner: input.owner ?? context.agentId ?? null,
      });
    },
    strategyList(context, input = {}) {
      allowKeys(input, ['status']);
      const own = project(context);
      return listStrategies(db, { projectId: own.id, status: input.status ?? null });
    },
    strategyGet(context, input = {}) {
      allowKeys(input, ['id']);
      const own = project(context);
      const row = getStrategy(db, requiredPositiveInt(input.id, 'Strategy ID'));
      if (!row || row.project_id !== own.id) throw new Error(`Strategy not found: ${input.id}`);
      return row;
    },
    strategyFileWrite(context, input = {}) {
      allowKeys(input, ['content']);
      const own = project(context);
      return writeStrategyFile(own, { content: input.content });
    },
    planCreate(context, input = {}) {
      allowKeys(input, ['strategyId', 'title', 'goal', 'scope', 'assumptions', 'risks', 'rollbackPlan', 'status']);
      const own = project(context);
      return createPlan(db, {
        ...input,
        project: own,
        strategyId: optionalPositiveInt(input.strategyId, 'Strategy ID'),
      });
    },
    planList(context, input = {}) {
      allowKeys(input, ['status', 'strategyId']);
      const own = project(context);
      return listPlans(db, {
        projectId: own.id,
        status: input.status ?? null,
        strategyId: optionalPositiveInt(input.strategyId, 'Strategy ID'),
      });
    },
    planGet(context, input = {}) {
      allowKeys(input, ['id']);
      const own = project(context);
      const row = getPlan(db, requiredPositiveInt(input.id, 'Plan ID'));
      if (!row || row.project_id !== own.id) throw new Error(`Plan not found: ${input.id}`);
      return row;
    },
    cycleBudgetSet(context, input = {}) {
      allowKeys(input, ['taskId', 'maxCycles']);
      if (context?.role !== 'human' || context.agentId) throw new Error('Only a human can change the cycle budget');
      const own = project(context);
      return setCycleBudget(db, { project: own, taskId: input.taskId, maxCycles: input.maxCycles });
    },
    cycleStart(context, input = {}) {
      allowKeys(input, ['kind', 'strategyId', 'planId', 'taskId', 'hypothesis', 'baseline', 'guardrails',
        'parentCycleId']);
      const own = project(context);
      return startCycle(db, {
        ...input,
        project: own,
        strategyId: optionalPositiveInt(input.strategyId, 'Strategy ID'),
        planId: optionalPositiveInt(input.planId, 'Plan ID'),
        taskId: input.taskId ?? context.taskId ?? null,
        parentCycleId: optionalPositiveInt(input.parentCycleId, 'Parent cycle ID'),
      });
    },
    cycleClose(context, input = {}) {
      allowKeys(input, ['id', 'evaluation', 'verdict', 'note']);
      const own = project(context);
      const id = requiredPositiveInt(input.id, 'Cycle ID');
      const cycle = getCycle(db, id);
      if (!cycle || cycle.project_id !== own.id) throw new Error(`Cycle not found: ${id}`);
      return closeCycle(db, id, {
        evaluation: input.evaluation ?? null,
        verdict: input.verdict ?? 'iterate',
        note: input.note ?? null,
      });
    },
    cycleList(context, input = {}) {
      allowKeys(input, ['kind', 'strategyId', 'planId', 'taskId']);
      const own = project(context);
      return listCycles(db, {
        projectId: own.id,
        kind: input.kind ?? null,
        strategyId: optionalPositiveInt(input.strategyId, 'Strategy ID'),
        planId: optionalPositiveInt(input.planId, 'Plan ID'),
        taskId: input.taskId ?? null,
      });
    },
    cycleGet(context, input = {}) {
      allowKeys(input, ['id']);
      const own = project(context);
      const id = requiredPositiveInt(input.id, 'Cycle ID');
      const cycle = getCycle(db, id);
      if (!cycle || cycle.project_id !== own.id) throw new Error(`Cycle not found: ${id}`);
      return cycle;
    },
    cycleStatus(context, input = {}) {
      allowKeys(input, ['kind', 'strategyId', 'planId', 'taskId', 'patience', 'minDelta']);
      const own = project(context);
      return computeCycleStatus(db, {
        projectId: own.id,
        kind: input.kind ?? null,
        strategyId: optionalPositiveInt(input.strategyId, 'Strategy ID'),
        planId: optionalPositiveInt(input.planId, 'Plan ID'),
        taskId: input.taskId ?? null,
        patience: input.patience ?? 2,
        minDelta: input.minDelta ?? 0.01,
      });
    },
    decisionCreate(context, input = {}) {
      allowKeys(input, ['scope', 'key', 'title', 'context', 'text', 'options', 'blocking']);
      const scope = input.scope ?? 'project';
      if (scope !== 'project' && scope !== 'global') throw new Error('Decision scope must be project or global');
      const own = scope === 'project' ? project(context) : null;
      const blocking = optionalBoolean(input.blocking, 'blocking') === true;
      return createDecision(db, {
        project: own,
        scope,
        key: input.key,
        title: input.title,
        context: input.context ?? null,
        text: input.text ?? null,
        options: input.options ?? [],
        blocking,
        agentId: context.agentId ?? null,
        actor: context.agentId ?? context.source ?? 'api',
      });
    },
    decisionList(context, input = {}) {
      allowKeys(input, ['status', 'all']);
      const own = project(context);
      const status = input.all === true ? null : (input.status ?? 'open');
      return listDecisions(db, { status, projectId: own.id });
    },
    decisionResolve(context, input = {}) {
      allowKeys(input, ['id', 'choice', 'rationale']);
      const own = project(context);
      const id = parseId(input.id);
      if (!id) throw new Error('Decision ID is required (m_12)');
      const row = db.prepare('SELECT project_id FROM decisions WHERE memory_id = ?').get(id);
      if (!row || (row.project_id !== null && row.project_id !== own.id)) {
        throw new Error(`Decision not found: m_${id}`);
      }
      return resolveDecision(db, id, {
        choice: input.choice,
        rationale: input.rationale,
        actor: context.agentId ?? context.source ?? 'api',
      });
    },
    decisionReopen(context, input = {}) {
      allowKeys(input, ['id', 'note']);
      const own = project(context);
      const id = parseId(input.id);
      if (!id) throw new Error('Decision ID is required (m_12)');
      const row = db.prepare('SELECT project_id FROM decisions WHERE memory_id = ?').get(id);
      if (!row || (row.project_id !== null && row.project_id !== own.id)) {
        throw new Error(`Decision not found: m_${id}`);
      }
      return reopenDecision(db, id, {
        actor: context.agentId ?? context.source ?? 'api',
        note: input.note ?? null,
      });
    },
    tddStatus(context, input = {}) {
      allowKeys(input, ['taskId']);
      const own = project(context);
      return getTask(db, own, required(input.taskId, 'Task ID')).tdd;
    },
    taskStart(context, input = {}) {
      allowKeys(input, ['description', 'tags', 'taskId', 'requireFailingTest', 'requireDor', 'kind',
        'role', 'assignee', 'operationId', 'expectedRevision']);
      const own = project(context);
      if (input.description !== undefined && input.description !== null && typeof input.description !== 'string') {
        throw new Error('description must be a string');
      }
      if (input.taskId !== undefined && input.taskId !== null) required(input.taskId, 'Task ID');
      const requireFailingTest = optionalBoolean(input.requireFailingTest, 'requireFailingTest');
      const requireDor = optionalBoolean(input.requireDor, 'requireDor');
      const tags = normalizeTags([
        ...normalizeTags(input.tags),
        ...normalizeTags(input.kind),
      ]);
      const started = startTask(db, {
        project: own,
        description: input.description ?? null,
        tags,
        taskId: input.taskId ?? null,
        requireFailingTest,
        requireDor,
        role: input.role ?? null,
        assignee: input.assignee ?? null,
        kind: input.kind ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
      return getTask(db, own, started.id);
    },
    taskSetDor(context, input = {}) {
      allowKeys(input, ['taskId', 'field', 'value', 'operationId', 'expectedRevision']);
      const own = project(context);
      const task = setTaskDor(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        field: input.field,
        value: input.value,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
      return getTask(db, own, task.id);
    },
    taskUnblock(context, input = {}) {
      allowKeys(input, ['taskId', 'note', 'operationId', 'expectedRevision']);
      const own = project(context);
      const task = unblockTask(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        note: input.note ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
      return getTask(db, own, task.id);
    },
    taskReopen(context, input = {}) {
      allowKeys(input, ['taskId', 'note', 'operationId', 'expectedRevision']);
      const own = project(context);
      const task = reopenTask(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        note: input.note ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
      return getTask(db, own, task.id);
    },
    taskReport(context, input = {}) {
      allowKeys(input, ['taskId', 'force', 'dryRun', 'operationId', 'expectedRevision']);
      const own = project(context);
      const force = optionalBoolean(input.force, 'force') === true;
      const dryRun = optionalBoolean(input.dryRun, 'dryRun') === true;
      return createReport(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        force,
        dryRun,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskAssign(context, input = {}) {
      allowKeys(input, ['taskId', 'role', 'assignee', 'operationId', 'expectedRevision']);
      const own = project(context);
      const task = taskAssign(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        role: input.role,
        assignee: input.assignee,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
      return getTask(db, own, task.id);
    },
    taskGet(context, input = {}) {
      allowKeys(input, ['taskId']);
      const own = project(context);
      return getTask(db, own, required(input.taskId, 'Task ID'));
    },
    taskList(context, input = {}) {
      allowKeys(input, ['status']);
      const own = project(context);
      return listTasks(db, own, { status: input.status ?? null }).map((task) => ({
        ...task,
        tags: taskTags(task),
        dor: taskDor(task),
      }));
    },
    taskComments(context, input = {}) {
      allowKeys(input, ['taskId']);
      const own = project(context);
      return listTaskComments(db, { project: own, taskId: required(input.taskId, 'Task ID') });
    },
    taskCommentAdd(context, input = {}) {
      allowKeys(input, ['taskId', 'body', 'author', 'source', 'externalId', 'external_id', 'sourceRef', 'source_ref']);
      const own = project(context);
      return addTaskComment(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        body: input.body,
        author: input.author,
        source: input.source,
        externalId: input.externalId ?? input.external_id,
        sourceRef: input.sourceRef ?? input.source_ref,
      });
    },
    taskCommentUpdate(context, input = {}) {
      allowKeys(input, ['id', 'taskId', 'body', 'author']);
      const own = project(context);
      return updateTaskComment(db, {
        project: own,
        id: input.id,
        taskId: input.taskId,
        body: input.body,
        author: input.author,
      });
    },
    taskCommentDelete(context, input = {}) {
      allowKeys(input, ['id', 'taskId']);
      const own = project(context);
      return deleteTaskComment(db, { project: own, id: input.id, taskId: input.taskId });
    },
    taskArtifacts(context, input = {}) {
      allowKeys(input, ['taskId']);
      const own = project(context);
      return listTaskArtifacts(db, { project: own, taskId: required(input.taskId, 'Task ID') });
    },
    taskArtifactAdd(context, input = {}) {
      allowKeys(input, ['taskId', 'name', 'kind', 'path', 'url', 'metadata', 'source', 'externalId', 'external_id', 'sha256', 'size']);
      const own = project(context);
      return addTaskArtifact(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        name: input.name,
        kind: input.kind,
        path: input.path,
        url: input.url,
        metadata: input.metadata,
        source: input.source,
        externalId: input.externalId ?? input.external_id,
        sha256: input.sha256,
        size: input.size,
      });
    },
    taskArtifactUpdate(context, input = {}) {
      allowKeys(input, ['id', 'taskId', 'name', 'kind', 'path', 'url', 'metadata']);
      const own = project(context);
      return updateTaskArtifact(db, {
        project: own,
        id: input.id,
        taskId: input.taskId,
        name: input.name,
        kind: input.kind,
        path: input.path,
        url: input.url,
        metadata: input.metadata,
      });
    },
    taskArtifactDelete(context, input = {}) {
      allowKeys(input, ['id', 'taskId']);
      const own = project(context);
      return deleteTaskArtifact(db, { project: own, id: input.id, taskId: input.taskId });
    },
    retro(context, input = {}) {
      allowKeys(input, []);
      const own = project(context);
      return computeRetro(db, own);
    },
    taskRecordTest(context, input = {}) {
      allowKeys(input, ['taskId', 'name', 'status', 'type', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordTest(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        name: input.name,
        status: input.status,
        type: input.type,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskRun(context, input = {}) {
      allowKeys(input, ['taskId', 'name', 'kind', 'type', 'command', 'expect', 'reason', 'timeoutMs', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordRun(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        name: input.name,
        kind: input.kind ?? 'test',
        type: input.type,
        command: required(input.command, 'Command'),
        expect: input.expect ?? 'pass',
        reason: input.reason ?? null,
        timeoutMs: input.timeoutMs,
        executor: context.agentId ?? context.source ?? 'api',
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskCheck(context, input = {}) {
      allowKeys(input, ['taskId', 'name', 'status', 'command', 'output', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordCheck(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        name: input.name,
        status: input.status,
        command: input.command ?? null,
        output: input.output ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskRepair(context, input = {}) {
      allowKeys(input, ['taskId', 'error', 'limit', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordRepair(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        error: input.error ?? null,
        limit: input.limit,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskVerify(context, input = {}) {
      allowKeys(input, ['taskId', 'fail', 'note', 'role', 'operationId', 'expectedRevision']);
      const own = project(context);
      const role = input.role === undefined || input.role === null ? 'verifier' : String(input.role).trim().toLowerCase();
      if (role !== 'verifier') {
        throw new Error("Verification role from the integration API must be 'verifier'; human approval cannot be recorded from agent context");
      }
      const actor = context.agentId ?? context.source ?? 'api';
      return verifyTask(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        fail: input.fail === true,
        note: input.note ?? null,
        role,
        actor,
        agentId: context.agentId ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskCoverage(context, input = {}) {
      allowKeys(input, ['taskId', 'percent', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordCoverage(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        percent: input.percent,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskMutation(context, input = {}) {
      allowKeys(input, ['taskId', 'score', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordMutation(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        score: input.score,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
    taskDone(context, input = {}) {
      allowKeys(input, ['taskId', 'score', 'report', 'breakdown', 'operationId', 'expectedRevision']);
      const own = project(context);
      return completeTask(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        score: input.score ?? null,
        report: input.report ?? null,
        breakdown: input.breakdown ?? null,
        operationId: taskOperationId(context, input.operationId),
        expectedRevision: input.expectedRevision,
      });
    },
  };
  // These API methods accept a trusted actor context as their first argument.
  // Infrastructure and human-facing methods have different signatures.
  const roles = assistantCatalog(p);
  for (const name of Object.keys(store)) {
    if (!/^(task|strategy|plan|cycle|decision|projectSkill|handoff$|claim$|release$)/.test(name)) continue;
    const dispatch = store[name];
    const operation = name.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
    store[name] = (context, ...args) => {
      if (context?.role && context.role !== 'worker') assertAssistantOperation(roles, context.role, operation);
      return dispatch(context, ...args);
    };
  }
  return store;
}
