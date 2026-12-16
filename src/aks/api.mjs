import { openMemory, openHistory, transaction } from './db.mjs';
import { paths } from './paths.mjs';
import { registerProject, projectById } from './project.mjs';
import { remember, recall, getMemory, forgetMemory, formatMemory } from './memory.mjs';
import { historySearch } from './history.mjs';
import { completeTask, getTask, recordCoverage, recordMutation, recordRepair, recordTest, verifyTask } from './tasks.mjs';
import { hashText, parseId } from './util.mjs';

export const API_VERSION = 1;

function required(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error(`${label} is required (1..512 characters)`);
  return value;
}

function allowKeys(input, keys) {
  for (const key of Object.keys(input)) {
    if (!keys.includes(key)) throw new Error(`Unsupported parameter: ${key}`);
  }
}

function taskOperationId(context, operationId) {
  if (operationId === undefined || operationId === null) return null;
  required(operationId, 'Operation ID');
  return hashText(JSON.stringify([context.source ?? 'api', context.projectId ?? null, operationId]));
}

function validateBounds(input) {
  for (const [key, max] of [['limit', 50], ['maxTokens', 4000], ['days', 36500]]) {
    if (input[key] !== undefined && (!Number.isInteger(input[key]) || input[key] < 1 || input[key] > max)) {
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
    const found = context.projectId ? projectById(db, context.projectId) : null;
    if (!found) throw new Error('A registered project context is required');
    return found;
  };
  const visible = (context, memory) => {
    if (!memory) return false;
    if (memory.scope === 'global') return true;
    const own = context.projectId ? projectById(db, context.projectId) : null;
    if (memory.scope === 'domain') return !!own && JSON.parse(own.domains).includes(memory.domain);
    if (!own || memory.project_id !== own.id) return false;
    if (memory.scope === 'task') return !!context.taskId && memory.task_id === context.taskId;
    if (memory.scope === 'agent') return !!context.agentId && memory.agent_id === context.agentId;
    return true;
  };
  const read = (context, id) => {
    const parsed = parseId(id);
    const memory = parsed ? getMemory(db, parsed) : null;
    if (!visible(context, memory)) return null;
    // Links may refer to another project or task. Do not expose their titles.
    memory.links = memory.links.filter((link) => visible(context, getMemory(db, link.id)));
    return memory;
  };
  return {
    version: API_VERSION,
    close() { history?.close(); db.close(); },
    resolveProject({ serverId, externalProjectId }) {
      const row = db.prepare('SELECT project_id FROM integration_projects WHERE server_id=? AND external_project_id=?')
        .get(required(serverId, 'Server ID'), required(externalProjectId, 'External project ID'));
      return row ? projectById(db, row.project_id) : null;
    },
    bindProject({ serverId, externalProjectId, aksProjectId, name }) {
      required(serverId, 'Server ID');
      required(externalProjectId, 'External project ID');
      required(name, 'Project name');
      return transaction(db, () => {
        const existing = this.resolveProject({ serverId, externalProjectId });
        const target = aksProjectId ? projectById(db, aksProjectId) : null;
        if (aksProjectId && !target) throw new Error('Unknown AKS project');
        if (existing) {
          if (target && target.id !== existing.id) throw new Error('Project binding already exists');
          return existing;
        }
        const found = target ?? registerProject(db, {
          id: `bb_${hashText(JSON.stringify([serverId, externalProjectId])).slice(0, 24)}`,
          name, path: null, domains: [],
        });
        db.prepare('INSERT INTO integration_projects(server_id, external_project_id, project_id) VALUES(?,?,?)')
          .run(serverId, externalProjectId, found.id);
        return found;
      });
    },
    remember(context, input) {
      allowKeys(input, ['text', 'scope', 'type', 'key', 'title', 'domain', 'replace', 'expectedRevision',
        'operationId', 'status', 'confidence', 'expires']);
      const scope = input.scope ?? 'project';
      const own = scope === 'global' || scope === 'domain' ? null : project(context);
      if (scope === 'task') required(context.taskId, 'Task identity');
      if (scope === 'agent') required(context.agentId, 'Agent identity');
      if (input.replace && (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1)) {
        throw new Error('Replacement requires expectedRevision');
      }
      if (input.operationId !== undefined) required(input.operationId, 'Operation ID');
      const operationId = input.operationId
        ? hashText(JSON.stringify([context.source ?? 'api', context.projectId ?? null, context.taskId ?? null,
          context.agentId ?? null, input.operationId])) : undefined;
      return remember(db, {
        ...input, operationId, scope, project: own?.id,
        taskId: context.taskId, agentId: context.agentId,
        source: context.source ?? 'api', sourceRef: context.sourceRef,
        actor: context.agentId ?? 'api',
      });
    },
    recall(context, input = {}) {
      allowKeys(input, ['query', 'scope', 'type', 'brief', 'limit', 'maxTokens', 'includeProposed']);
      validateBounds(input);
      const own = project(context);
      const result = recall(db, { ...input, project: own.id, taskId: context.taskId, agentId: context.agentId });
      // Legacy unbound task/agent records stay available via the standalone CLI,
      // but are never guessed into an integration's current task.
      result.items = result.items.filter((item) => visible(context, item));
      result.text = result.items.length ? result.items.map((item) => formatMemory(item, { brief: input.brief })).join('\n') : 'Nothing found.';
      return result;
    },
    get: read,
    forget(context, { id, expectedRevision }) {
      const memory = read(context, id);
      if (!memory) throw new Error('Memory not found');
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('Expected revision is required');
      return forgetMemory(db, memory.id, { expectedRevision, actor: context.agentId ?? 'api' });
    },
    history(context, input = {}) {
      allowKeys(input, ['query', 'brief', 'limit', 'maxTokens', 'days']);
      validateBounds(input);
      const own = project(context);
      history ??= openHistory({ p });
      return historySearch(history, { ...input, project: own.id });
    },
    tddStatus(context, input = {}) {
      allowKeys(input, ['taskId']);
      const own = project(context);
      return getTask(db, own, required(input.taskId, 'Task ID')).tdd;
    },
    taskRecordTest(context, input = {}) {
      allowKeys(input, ['taskId', 'name', 'status', 'operationId', 'expectedRevision']);
      const own = project(context);
      return recordTest(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        name: input.name,
        status: input.status,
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
      return verifyTask(db, {
        project: own,
        taskId: required(input.taskId, 'Task ID'),
        fail: input.fail === true,
        note: input.note ?? null,
        role: input.role ?? 'verifier',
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
}
