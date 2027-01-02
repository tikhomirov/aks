import { moduleStatus } from './modules.mjs';
import readline from 'node:readline';
import fs from 'node:fs';
import { loadConfig, openHistory, openMemory } from './db.mjs';
import { historySearch } from './modules/history/index.mjs';
import { formatMemory, remember } from './modules/memory/index.mjs';
import { readProjectSharedMemory } from './modules/memory/scoped-read.mjs';
import { recallProjectSharedMemory } from './modules/memory/scoped-recall.mjs';
import { taskBoard } from './modules/orchestrator/board.mjs';
import { createDecision, listDecisions, reopenDecision, resolveDecision } from './modules/governance/index.mjs';
import { currentProject, projectById } from './modules/projects/index.mjs';
import { paths } from './paths.mjs';
import { learnSkill, listSkills, listSkillsWithCategory, officialSkillsSearch, parseSkillFile, skillCategoriesView } from './modules/skills/index.mjs';
import {
  createPlan,
  createStrategy,
  getPlan,
  getStrategy,
  listPlans,
  listStrategies,
} from './modules/strategy/index.mjs';
import {
  closeCycle,
  cycleStatus,
  getCycle,
  listCycles,
  startCycle,
} from './modules/cycles/index.mjs';
import { parseId } from './util.mjs';

const MCP_DISABLED = process.env.AKS_MCP_DISABLE === '1' || process.env.AKS_MCP_DISABLE === 'true';

function withProjectEnv(args = {}) {
  const project = args.project ?? process.env.AKS_PROJECT_ID;
  return project ? { ...args, project } : args;
}

const TOOLS = [
  {
    name: 'memory_recall',
    description: 'Find saved facts, decisions, rules and preferences. On request only; returns short cards within budget.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Question or keywords' },
        brief: { type: 'boolean', description: 'Card titles only' },
        limit: { type: 'number' },
        maxTokens: { type: 'number', description: 'Approximate token budget; <=0 means unlimited' },
      },
      required: [],
    },
  },
  {
    name: 'memory_get',
    description: 'Read one memory record fully by ID (e.g. m_12).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'history_search',
    description: 'Search through past dialogs and tasks (raw history). Only when you need to recall a discussion.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        brief: { type: 'boolean' },
        limit: { type: 'number' },
        days: { type: 'number' },
        project: { type: 'string' },
        includeTool: { type: 'boolean', description: 'Include role=tool output turns; excluded from results by default' },
      },
      required: [],
    },
  },
  {
    name: 'memory_remember',
    description: 'Save a fact, decision, rule or user feedback. Do not save secrets. The project must be registered or passed explicitly (or via AKS_PROJECT_ID).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        scope: { type: 'string', description: 'global, domain, project, task or agent' },
        type: { type: 'string', description: 'preference, decision, fact, rule, feedback, lesson, negative, reference or state' },
        key: { type: 'string' },
        title: { type: 'string' },
        domain: { type: 'string' },
        project: { type: 'string' },
        replace: { type: 'boolean' },
        taskId: { type: 'string' },
        agentId: { type: 'string' },
        channel: { type: 'string', description: 'shared, private or handoff' },
        pin: { type: 'boolean' },
        operationId: { type: 'string' },
        expectedRevision: { type: 'integer', minimum: 1 },
      },
      required: ['text'],
    },
  },
  {
    name: 'skills_categories',
    description: 'List fixed AKS skill categories with active skill counts. Use first when the skills router hides the full catalog.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'skills_list',
    description: 'List active AKS skills available across agents and projects. Use before creating a new skill to avoid duplicates.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional filter by name or description' },
        category: { type: 'string', description: 'Optional fixed category id (see skills_categories)' },
      },
      required: [],
    },
  },
  {
    name: 'skills_search',
    description: 'Search active AKS skills and optionally online skills.sh suggestions. Online results are only suggestions; ask the person before installing anything.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        online: { type: 'boolean', description: 'Also query skills.sh (may use network)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'skills_get',
    description: 'Read one active AKS skill by name (procedure text).',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'task_board',
    description: 'Read the shared board of a task: pinned context and handoffs between roles. Use before starting or verifying work.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID such as ABC-1' },
        since: { type: 'number', description: 'Only items updated at or after this memory event ID' },
        maxTokens: { type: 'number' },
        project: { type: 'string', description: 'Project ID; do not specify for the current one' },
        agentId: { type: 'string' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'skills_learn',
    description: 'Create a global draft skill (not active until a person promotes it) after a repeatable multi-step procedure. Use a name, a "Use when …" description, and the procedure body. Project procedures belong in project skills (`aks project skills draft`).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['name', 'description', 'body'],
    },
  },
  {
    name: 'strategy',
    description: 'Work with AKS strategies for the current project: create, list or get a strategy (vision, value, differentiation, goals, metrics, guardrails).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'list', 'get'] },
        id: { type: 'number' },
        title: { type: 'string' },
        vision: { type: 'string' },
        valueProposition: { type: 'string' },
        differentiation: { type: 'string' },
        goals: { type: 'array', items: { type: 'string' } },
        metrics: { type: 'array', items: { type: 'string' } },
        guardrails: { type: 'array', items: { type: 'string' } },
        horizon: { type: 'string' },
        owner: { type: 'string' },
        status: { type: 'string' },
        project: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'plan',
    description: 'Work with AKS plans for the current project: create, list or get a plan linked to a strategy with scope, assumptions, risks and rollback.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'list', 'get'] },
        id: { type: 'number' },
        strategyId: { type: 'number' },
        title: { type: 'string' },
        goal: { type: 'string' },
        scope: { type: 'string' },
        assumptions: { type: 'string' },
        risks: { type: 'string' },
        rollbackPlan: { type: 'string' },
        status: { type: 'string' },
        project: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'cycle',
    description: 'Run AKS development cycles: start, close, list, get or check stop-rule status with hypothesis, baseline, evaluation, verdict, metrics delta and guardrail violations.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'close', 'list', 'get', 'status'] },
        id: { type: 'number' },
        kind: { type: 'string', enum: ['strategy', 'planning', 'implementation'] },
        strategyId: { type: 'number' },
        planId: { type: 'number' },
        taskId: { type: 'string' },
        hypothesis: { type: 'string' },
        baseline: { type: 'string' },
        guardrails: { type: 'array', items: { type: 'string' } },
        parentCycleId: { type: 'number' },
        evaluation: { type: 'string' },
        verdict: { type: 'string', enum: ['keep', 'iterate', 'revert', 'stop'] },
        note: { type: 'string' },
        patience: { type: 'number' },
        minDelta: { type: 'number' },
        project: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'decision',
    description: 'Work with AKS decisions: create a decision with options, list open/resolved decisions, resolve or reopen it. Blocking decisions block task start and unblock until resolved.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'list', 'resolve', 'reopen'] },
        id: { type: 'string' },
        scope: { type: 'string', enum: ['project', 'global'] },
        key: { type: 'string' },
        title: { type: 'string' },
        context: { type: 'string' },
        text: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        blocking: { type: 'boolean' },
        status: { type: 'string' },
        all: { type: 'boolean' },
        choice: { type: 'number' },
        rationale: { type: 'string' },
        note: { type: 'string' },
        project: { type: 'string' },
      },
      required: ['action'],
    },
  },
];

function mcpProject(db, args = {}) {
  const projectRef = args.project ?? process.env.AKS_PROJECT_ID;
  const project = projectRef
    ? projectById(db, projectRef)
    : currentProject(db, { cwd: process.cwd(), create: false, touch: false });
  if (!project) throw new Error('No registered project detected');
  return project;
}

function validateRecallArgs(args = {}) {
  for (const key of Object.keys(args)) {
    if (!['query', 'brief', 'limit', 'maxTokens'].includes(key)) throw new Error(`Unsupported parameter: ${key}`);
  }
  if (args.query !== undefined && typeof args.query !== 'string') throw new Error('Invalid query');
  if (args.brief !== undefined && typeof args.brief !== 'boolean') throw new Error('Invalid brief');
  if (args.limit !== undefined && (!Number.isFinite(args.limit) || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)) {
    throw new Error('Invalid limit');
  }
  if (args.maxTokens !== undefined && !Number.isFinite(args.maxTokens)) throw new Error('Invalid maxTokens');
  return {
    query: args.query,
    brief: args.brief,
    limit: args.limit,
    maxTokens: args.maxTokens,
    semanticConfig: loadConfig(paths()),
  };
}

function callTool(name, args = {}, boundProjectId) {
  if (MCP_DISABLED) {
    throw new Error('AKS MCP is disabled for this session (AKS_MCP_DISABLE). Use the AKS tools provided by BB or the aks CLI.');
  }
  if (name === 'memory_recall') {
    if (typeof boundProjectId !== 'string' || !boundProjectId.trim()) throw new Error('Registered project ID binding is required');
    const input = validateRecallArgs(args);
    const db = openMemory({ readOnly: true });
    try {
      const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(boundProjectId);
      if (!project) throw new Error('Registered project ID binding is required');
      const result = recallProjectSharedMemory(db, { projectId: project.id }, input);
      return result.text;
    } finally {
      db.close();
    }
  }
  if (name === 'memory_get') {
    if (typeof boundProjectId !== 'string' || !boundProjectId.trim()) throw new Error('Registered project ID binding is required');
    const db = openMemory({ readOnly: true });
    try {
      const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(boundProjectId);
      if (!project) throw new Error('Registered project ID binding is required');
      const id = parseId(args.id);
      const memory = readProjectSharedMemory(db, { projectId: project.id }, id);
      return memory ? formatMemory(memory, { full: true }) : 'Not found.';
    } finally {
      db.close();
    }
  }
  if (name === 'history_search') {
    const db = openHistory({ readOnly: true });
    try {
      return historySearch(db, withProjectEnv(args)).text;
    } finally {
      db.close();
    }
  }
  if (name === 'memory_remember') {
    const db = openMemory();
    try {
      const result = remember(db, {
        ...withProjectEnv(args),
        scope: args.scope ?? 'project',
        channel: args.channel,
        pinned: args.pin === true,
        source: 'mcp',
        createProject: false,
      });
      return `${result.action}: ${formatMemory(result.memory, { brief: true })}`;
    } finally {
      db.close();
    }
  }
  if (name === 'task_board') {
    const db = openMemory({ readOnly: true });
    try {
      const projectRef = args.project ?? process.env.AKS_PROJECT_ID;
      const project = projectRef
        ? projectById(db, projectRef)
        : currentProject(db, { cwd: process.cwd(), create: false, touch: false });
      if (!project) throw new Error('No registered project detected');
      const board = taskBoard(db, {
        project,
        taskId: args.taskId,
        since: args.since,
        agentId: args.agentId ?? null,
        maxTokens: args.maxTokens,
      });
      return `${board.text}\n(${board.handoffs.length} handoffs, ${board.pinned.length} pinned, ~${board.tokens} tokens)`;
    } finally {
      db.close();
    }
  }
  if (name === 'skills_categories') {
    const db = openMemory({ readOnly: true });
    try {
      const view = skillCategoriesView(db, { p: paths() });
      return view.categories.map((category) => `${category.id}: ${category.count} — ${category.description}`).join('\n');
    } finally {
      db.close();
    }
  }
  if (name === 'skills_list' || name === 'skills_search') {
    const db = openMemory({ readOnly: true });
    try {
      const local = listSkillsWithCategory(db, {
        status: 'active',
        query: String(args.query ?? ''),
        category: args.category ?? null,
      });
      const text = local.length
        ? local.map((row) => `${row.name} [${row.category}]: ${row.description}`).join('\n')
        : 'No active skills found.';
      if (name === 'skills_list' || args.online !== true) return text;
      const found = officialSkillsSearch(args.query);
      if (found.output) return `${text}\n\nOnline suggestions (ask the person before installing):\n${found.output}`;
      if (found.error) return `${text}\n\nOnline search unavailable: ${found.error}`;
      return text;
    } finally {
      db.close();
    }
  }
  if (name === 'skills_get') {
    const db = openMemory({ readOnly: true });
    try {
      const row = db.prepare("SELECT * FROM skills WHERE name = ? AND status = 'active'").get(String(args.name ?? ''));
      if (!row || !fs.existsSync(row.path)) return 'Skill not found.';
      const parsed = parseSkillFile(row.path);
      const text = parsed?.raw ?? fs.readFileSync(row.path, 'utf8');
      return text.length > 12000 ? `${text.slice(0, 12000)}\n… truncated` : text;
    } finally {
      db.close();
    }
  }
  if (name === 'skills_learn') {
    const db = openMemory();
    try {
      const result = learnSkill(db, paths(), {
        name: args.name,
        description: args.description,
        body: args.body,
        draft: true,
        source: 'mcp',
      });
      if (result.errors.length) return `Draft not created: ${result.errors.join('; ')}`;
      return `Global skill ${result.name}: draft ${result.existed ? 'updated' : 'created'} at ${result.path}. A person must review and promote it.`;
    } finally {
      db.close();
    }
  }
  if (name === 'strategy') {
    const action = String(args.action ?? 'list');
    const db = action === 'list' || action === 'get' ? openMemory({ readOnly: true }) : openMemory();
    try {
      const project = mcpProject(db, args);
      if (action === 'create') {
        const result = createStrategy(db, {
          project,
          title: args.title,
          vision: args.vision ?? null,
          valueProposition: args.valueProposition ?? null,
          differentiation: args.differentiation ?? null,
          goals: args.goals ?? [],
          metrics: args.metrics ?? [],
          guardrails: args.guardrails ?? [],
          horizon: args.horizon ?? null,
          owner: args.owner ?? null,
        });
        return JSON.stringify(result.strategy, null, 2);
      }
      if (action === 'list') {
        const rows = listStrategies(db, { projectId: project.id, status: args.status ?? null });
        return rows.length ? JSON.stringify(rows, null, 2) : 'No strategies.';
      }
      if (action === 'get') {
        const row = getStrategy(db, Number(args.id));
        if (!row || row.project_id !== project.id) return 'Strategy not found.';
        return JSON.stringify(row, null, 2);
      }
      throw new Error(`Unknown strategy action: ${action}`);
    } finally {
      db.close();
    }
  }
  if (name === 'plan') {
    const action = String(args.action ?? 'list');
    const db = action === 'list' || action === 'get' ? openMemory({ readOnly: true }) : openMemory();
    try {
      const project = mcpProject(db, args);
      if (action === 'create') {
        const result = createPlan(db, {
          project,
          strategyId: args.strategyId ?? null,
          title: args.title,
          goal: args.goal,
          scope: args.scope ?? null,
          assumptions: args.assumptions ?? null,
          risks: args.risks ?? null,
          rollbackPlan: args.rollbackPlan ?? null,
          status: args.status ?? 'ready',
        });
        return JSON.stringify(result.plan, null, 2);
      }
      if (action === 'list') {
        const rows = listPlans(db, {
          projectId: project.id,
          status: args.status ?? null,
          strategyId: args.strategyId ?? null,
        });
        return rows.length ? JSON.stringify(rows, null, 2) : 'No plans.';
      }
      if (action === 'get') {
        const row = getPlan(db, Number(args.id));
        if (!row || row.project_id !== project.id) return 'Plan not found.';
        return JSON.stringify(row, null, 2);
      }
      throw new Error(`Unknown plan action: ${action}`);
    } finally {
      db.close();
    }
  }
  if (name === 'cycle') {
    const action = String(args.action ?? 'list');
    const db = action === 'list' || action === 'get' || action === 'status'
      ? openMemory({ readOnly: true })
      : openMemory();
    try {
      const project = mcpProject(db, args);
      if (action === 'start') {
        const result = startCycle(db, {
          project,
          kind: args.kind ?? 'implementation',
          strategyId: args.strategyId ?? null,
          planId: args.planId ?? null,
          taskId: args.taskId ?? null,
          hypothesis: args.hypothesis,
          baseline: args.baseline ?? null,
          guardrails: args.guardrails ?? [],
          parentCycleId: args.parentCycleId ?? null,
        });
        return JSON.stringify(result.cycle, null, 2);
      }
      if (action === 'close') {
        const result = closeCycle(db, Number(args.id), {
          evaluation: args.evaluation ?? null,
          verdict: args.verdict ?? 'iterate',
          note: args.note ?? null,
        });
        return JSON.stringify(result.cycle, null, 2);
      }
      if (action === 'list') {
        const rows = listCycles(db, {
          projectId: project.id,
          kind: args.kind ?? null,
          strategyId: args.strategyId ?? null,
          planId: args.planId ?? null,
          taskId: args.taskId ?? null,
        });
        return rows.length ? JSON.stringify(rows, null, 2) : 'No cycles.';
      }
      if (action === 'get') {
        const row = getCycle(db, Number(args.id));
        if (!row || row.project_id !== project.id) return 'Cycle not found.';
        return JSON.stringify(row, null, 2);
      }
      if (action === 'status') {
        return JSON.stringify(cycleStatus(db, {
          projectId: project.id,
          kind: args.kind ?? null,
          strategyId: args.strategyId ?? null,
          planId: args.planId ?? null,
          taskId: args.taskId ?? null,
          patience: args.patience ?? 2,
          minDelta: args.minDelta ?? 0.01,
        }), null, 2);
      }
      throw new Error(`Unknown cycle action: ${action}`);
    } finally {
      db.close();
    }
  }
  if (name === 'decision') {
    const action = String(args.action ?? 'list');
    const db = action === 'list' ? openMemory({ readOnly: true }) : openMemory();
    try {
      const project = mcpProject(db, args);
      if (action === 'create') {
        const scope = args.scope ?? 'project';
        const result = createDecision(db, {
          project: scope === 'project' ? project : null,
          scope,
          key: args.key,
          title: args.title,
          context: args.context ?? null,
          text: args.text ?? null,
          options: args.options ?? [],
          blocking: args.blocking === true,
          agentId: args.agentId ?? null,
          actor: 'mcp',
        });
        return JSON.stringify(result, null, 2);
      }
      if (action === 'list') {
        const status = args.all === true ? null : (args.status ?? 'open');
        return JSON.stringify(listDecisions(db, { status, projectId: project.id }), null, 2);
      }
      if (action === 'resolve' || action === 'reopen') {
        const id = parseId(args.id);
        if (!id) throw new Error('Decision ID is required (m_12)');
        const row = db.prepare('SELECT project_id FROM decisions WHERE memory_id = ?').get(id);
        if (!row || (row.project_id !== null && row.project_id !== project.id)) {
          throw new Error(`Decision not found: m_${id}`);
        }
        const result = action === 'resolve'
          ? resolveDecision(db, id, { choice: args.choice, rationale: args.rationale, actor: 'mcp' })
          : reopenDecision(db, id, { actor: 'mcp', note: args.note ?? null });
        return JSON.stringify(result.decision, null, 2);
      }
      throw new Error(`Unknown decision action: ${action}`);
    } finally {
      db.close();
    }
  }
  throw new Error(`Unknown tool: ${name}`);
}

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

export function startMcp() {
  // Trusted local launcher owns this environment; never infer identity from it.
  const boundProjectId = process.env.AKS_PROJECT_ID;
  const allowed = new Set(MCP_DISABLED ? [] : moduleStatus(paths(), boundProjectId).tools);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const { id, method, params } = message;
    try {
      if (method === 'initialize') {
        respond(id, {
          protocolVersion: params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'aks', version: '1.4.0' },
          ...(MCP_DISABLED ? { instructions: 'AKS MCP is disabled for this session; use the AKS tools provided by BB.' } : {}),
        });
      } else if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        // notification: no response
      } else if (method === 'ping') {
        respond(id, {});
      } else if (method === 'tools/list') {
        respond(id, { tools: TOOLS.filter(tool => allowed.has(tool.name)) });
      } else if (method === 'tools/call') {
        try {
          const name = params?.name;
          if (!MCP_DISABLED && name === 'memory_recall') {
            validateRecallArgs(params?.arguments ?? {});
          }
          if (!MCP_DISABLED && name === 'memory_get') {
            for (const key of Object.keys(params?.arguments ?? {})) {
              if (key !== 'id') throw new Error(`Unsupported parameter: ${key}`);
            }
          }
          if (!MCP_DISABLED && TOOLS.some(tool => tool.name === name)) {
            const project = params?.arguments?.project;
            if (!allowed.has(name) || (project && !moduleStatus(paths(), project).tools.includes(name))) {
              throw new Error('Tool disabled by module configuration: ' + name);
            }
          }
          const text = callTool(params?.name, params?.arguments ?? {}, boundProjectId);
          respond(id, { content: [{ type: 'text', text }] });
        } catch (error) {
          respond(id, { content: [{ type: 'text', text: `Error: ${error.message}` }], isError: true });
        }
      } else if (id !== undefined) {
        respondError(id, -32601, `Method not found: ${method}`);
      }
    } catch (error) {
      if (id !== undefined) respondError(id, -32603, error.message);
    }
  });
}
