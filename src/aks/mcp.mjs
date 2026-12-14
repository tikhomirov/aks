import readline from 'node:readline';
import { openHistory, openMemory } from './db.mjs';
import { historySearch } from './history.mjs';
import { formatMemory, getMemory, recall, remember } from './memory.mjs';
import { parseId } from './util.mjs';

const TOOLS = [
  {
    name: 'memory_recall',
    description: 'Найти сохранённые факты, решения, правила и предпочтения. Только по запросу; возвращает краткие карточки в рамках бюджета.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Вопрос или ключевые слова' },
        brief: { type: 'boolean', description: 'Только заголовки карточек' },
        limit: { type: 'number' },
        scope: { type: 'string', description: 'global, domain, project, task, agent или список через запятую' },
        project: { type: 'string', description: 'ID проекта; не указывай для текущего' },
      },
      required: [],
    },
  },
  {
    name: 'memory_get',
    description: 'Прочитать одну запись памяти полностью по ID (например m_12).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'history_search',
    description: 'Поиск по прошлым диалогам и задачам (сырая история). Только когда нужно вспомнить обсуждение.',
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
    description: 'Сохранить факт, решение, правило или обратную связь пользователя. Не сохраняй секреты.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        scope: { type: 'string', description: 'global, domain, project, task или agent' },
        type: { type: 'string', description: 'preference, decision, fact, rule, feedback, lesson, negative, reference или state' },
        key: { type: 'string' },
        title: { type: 'string' },
        domain: { type: 'string' },
        project: { type: 'string' },
        replace: { type: 'boolean' },
      },
      required: ['text'],
    },
  },
];

function callTool(name, args = {}) {
  if (name === 'memory_recall') {
    const db = openMemory({ readOnly: true });
    try {
      const result = recall(db, args);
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
      return memory ? formatMemory(memory, { full: true }) : 'Не найдено.';
    } finally {
      db.close();
    }
  }
  if (name === 'history_search') {
    const db = openHistory({ readOnly: true });
    try {
      return historySearch(db, args).text;
    } finally {
      db.close();
    }
  }
  if (name === 'memory_remember') {
    const db = openMemory();
    try {
      const result = remember(db, { ...args, scope: args.scope ?? 'global', source: 'mcp' });
      return `${result.action}: ${formatMemory(result.memory, { brief: true })}`;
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
    const { id, method, params } = message;
    try {
      if (method === 'initialize') {
        respond(id, {
          protocolVersion: params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'aks', version: '1.0.0' },
        });
      } else if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        // notification: no response
      } else if (method === 'ping') {
        respond(id, {});
      } else if (method === 'tools/list') {
        respond(id, { tools: TOOLS });
      } else if (method === 'tools/call') {
        try {
          const text = callTool(params?.name, params?.arguments ?? {});
          respond(id, { content: [{ type: 'text', text }] });
        } catch (error) {
          respond(id, { content: [{ type: 'text', text: `Ошибка: ${error.message}` }], isError: true });
        }
      } else if (id !== undefined) {
        respondError(id, -32601, `Method not found: ${method}`);
      }
    } catch (error) {
      if (id !== undefined) respondError(id, -32603, error.message);
    }
  });
}
