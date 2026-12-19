import readline from 'node:readline';
import fs from 'node:fs';
import { loadConfig, openHistory, openMemory } from './db.mjs';
import { historySearch } from './history.mjs';
import { formatMemory, getMemory, recall, remember } from './memory.mjs';
import { taskBoard } from './board.mjs';
import { currentProject, projectById } from './project.mjs';
import { paths } from './paths.mjs';
import { learnSkill, listSkills, officialSkillsSearch, parseSkillFile } from './skills.mjs';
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
        scope: { type: 'string', description: 'global, domain, project, task, agent or comma-separated list' },
        project: { type: 'string', description: 'Project ID; do not specify for the current one' },
        taskId: { type: 'string', description: 'Task identity for task-scoped recall' },
        agentId: { type: 'string', description: 'Agent identity for agent-scoped recall' },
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
    name: 'skills_list',
    description: 'List active AKS skills available across agents and projects. Use before creating a new skill to avoid duplicates.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional filter by name or description' },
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
];

function callTool(name, args = {}) {
  if (MCP_DISABLED) {
    throw new Error('AKS MCP is disabled for this session (AKS_MCP_DISABLE). Use the AKS tools provided by BB or the aks CLI.');
  }
  if (name === 'memory_recall') {
    const db = openMemory({ readOnly: true });
    try {
      const result = recall(db, { ...withProjectEnv(args), semanticConfig: loadConfig(paths()) });
      return result.text;
    } finally {
      db.close();
    }
  }
  if (name === 'memory_get') {
    const db = openMemory({ readOnly: true });
    try {
      const id = parseId(args.id);
      const memory = id ? getMemory(db, id) : null;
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
  if (name === 'skills_list' || name === 'skills_search') {
    const db = openMemory({ readOnly: true });
    try {
      const query = String(args.query ?? '').trim().toLowerCase();
      const rows = listSkills(db).filter((row) => row.status === 'active');
      const local = rows.filter((row) => !query || `${row.name} ${row.description ?? ''}`.toLowerCase().includes(query));
      const text = local.length
        ? local.map((row) => `${row.name}: ${row.description}`).join('\n')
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
  throw new Error(`Unknown tool: ${name}`);
}

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

export function startMcp() {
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
          serverInfo: { name: 'aks', version: '1.2.0' },
          ...(MCP_DISABLED ? { instructions: 'AKS MCP is disabled for this session; use the AKS tools provided by BB.' } : {}),
        });
      } else if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        // notification: no response
      } else if (method === 'ping') {
        respond(id, {});
      } else if (method === 'tools/list') {
        respond(id, { tools: MCP_DISABLED ? [] : TOOLS });
      } else if (method === 'tools/call') {
        try {
          const text = callTool(params?.name, params?.arguments ?? {});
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
