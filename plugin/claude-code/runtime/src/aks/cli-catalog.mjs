import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readVersion() {
  try {
    const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
    return JSON.parse(fs.readFileSync(pkg, 'utf8')).version || '0.0.0';
  } catch { return '0.0.0'; }
}
const VERSION = readVersion();

const G = {
  main: 'Main',
  memory: 'Memory',
  tasks: 'Tasks',
  project: 'Project',
  knowledge: 'Knowledge',
  integrations: 'Integrations',
  system: 'System',
};

export const GROUP_ORDER = ['main', 'memory', 'tasks', 'project', 'knowledge', 'integrations', 'system'];

export const COMMANDS = [
  // Main / popular
  { id: 'init', group: 'main', popular: true, summary: 'Инициализировать AKS в проекте/окружении', usage: 'aks init [--dry-run] [--yes] [--agents opencode,claude] [--no-import] [--no-skills] [--update-skills] [--no-timers] [--keep-claude-mem] [--offline]' },
  { id: 'ui', group: 'main', popular: true, summary: 'Запустить админку AKS (UI + API)', usage: 'aks ui [start] [--port N] [--host 127.0.0.1] [--embed]', details: [
    'aks ui                    Запуск в foreground (по умолчанию)',
    'aks ui start              То же, что aks ui',
    'aks ui install [--port N] [--host 127.0.0.1] [--dry-run]  Установить автозапуск (systemd user / Windows)',
    'aks ui remove [--dry-run]  Удалить автозапуск',
    'aks ui status             Статус автозапуска',
    'aks ui stop               Остановить сервис',
    'aks ui open [--port N]    Открыть UI в браузере',
  ] },
  { id: 'task', group: 'tasks', popular: true, summary: 'Управление задачами (start/list/show/done/...)', usage: 'aks task <action> [args]', details: [
    'aks task start "description" [--tag code|docs|non-code] [--kind code|docs|non-code] [--role R] [--assignee A]',
    'aks task list [--status S] | show <ID> | status <ID> <S>',
    'aks task done <ID> [--score N --report] [--operation-id ID] [--expected-revision N]',
    'aks task assign <ID> --role R [--assignee A] | reopen <ID> | unblock <ID> | report <ID> | sync',
    'aks task set-dor --task <ID> --field <name> --value <value>',
    'aks task verify --task <ID> [--fail] [--confirm-human --role human] | tdd-status --task <ID>',
    'aks task run --task <ID> --name <name> --kind test|check [--type unit|integration|e2e|contract] --command "CMD" --expect pass|fail',
    'aks task comment add|list|update|delete ...',
    'aks task artifact add|list|update|delete ...',
  ] },
  { id: 'remember', group: 'memory', popular: true, summary: 'Сохранить факт/решение в память', usage: 'aks remember "text" [--scope global|domain|project|task|agent] [--type ...] [--key k] [--replace] [--project id]' },
  { id: 'recall', group: 'memory', popular: true, summary: 'Найти релевантные факты в памяти', usage: 'aks recall "question" [--brief] [--scope ...] [--project id|all] [--limit N] [--max-tokens N] [--json]' },
  { id: 'history', group: 'memory', popular: true, summary: 'Поиск по истории сессий агентов', usage: 'aks history "question" [--brief] [--agent opencode] [--role R] [--include-tool] [--days N] [--limit N] [--json]' },
  { id: 'project', group: 'project', popular: true, summary: 'Проекты и их настройки', usage: 'aks project <action> [args]', details: [
    'aks project init --code ABC [--name N] [--skills a,b|none] [--upgrade] [--force] [--dry-run]',
    'aks project list|info|status|current [--json]',
    'aks project numbering [--project ID] [--json] | numbering set --start N [--project ID]',
    'aks project quality [--upgrade] [--dry-run]',
    'aks project skills list|draft|promote|archive|sync ...',
    'aks project prune-legacy|prune-noise|merge|rebind|unarchive ...',
  ] },
  { id: 'skills', group: 'knowledge', popular: true, summary: 'Навыки: список, поиск, синхронизация', usage: 'aks skills <action> [args]', details: [
    'aks skills list [--category ID] | categories | category <name> <ID>',
    'aks skills search <topic> | sync [--update] [--dry-run] | sources',
    'aks skills learn | promote <name> | archive <name> | audit [path] | curate',
    'aks skills router [status|on|off] [--agent bb]',
  ] },
  { id: 'doctor', group: 'system', popular: true, summary: 'Проверка состояния AKS', usage: 'aks doctor [--project] [--quiet] [--json]' },
  { id: 'backup', group: 'system', popular: true, summary: 'Бэкап и восстановление баз AKS', usage: 'aks backup [--dry-run] [--keep N] | aks backup restore <stamp> [--dry-run]' },
  { id: 'help', group: 'main', popular: true, summary: 'Справка по командам и группам', usage: 'aks help [command|group] [--all]' },
  { id: 'version', group: 'main', popular: true, summary: 'Показать версию', usage: 'aks version' },

  // Memory (non-popular)
  { id: 'get', group: 'memory', summary: 'Показать запись памяти по ID', usage: 'aks get <id> [--full] [--json]' },
  { id: 'forget', group: 'memory', summary: 'Удалить запись памяти', usage: 'aks forget <id>' },
  { id: 'resolve', group: 'memory', summary: 'Разрешить предложенную память', usage: 'aks resolve <id> [--reject]' },
  { id: 'feedback', group: 'memory', summary: 'Отметить память полезной/ошибочной', usage: 'aks feedback <id> --helpful|--wrong' },
  { id: 'handoff', group: 'memory', summary: 'Передать контекст задачи между ролями', usage: 'aks handoff --task <ID> --from R --to R --summary "text" [--artifact P] [--question Q] [--next S]' },
  { id: 'board', group: 'memory', summary: 'Показать доску/контекст задачи', usage: 'aks board --task <ID> [--since EVENT] [--max-tokens N] [--json]' },
  { id: 'conflicts', group: 'memory', summary: 'Конфликты памяти', usage: 'aks conflicts [--all] [--json]' },
  { id: 'claim', group: 'memory', summary: 'Заблокировать запись памяти агентом', usage: 'aks claim <id> --agent-id A [--ttl-minutes N] [--json]' },
  { id: 'release', group: 'memory', summary: 'Снять блокировку записи памяти', usage: 'aks release <id> --agent-id A [--force] [--json]' },
  { id: 'session', group: 'memory', summary: 'Показать сессию истории', usage: 'aks session <id>' },

  // Tasks / governance
  { id: 'decision', group: 'tasks', summary: 'Решения (ADR): создать/список/принять', usage: 'aks decision create|list|resolve|reopen ...' },
  { id: 'drift', group: 'tasks', summary: 'Дрейф правил/памяти', usage: 'aks drift flag|list|resolve ...' },
  { id: 'cycle', group: 'tasks', summary: 'Циклы улучшений (PDCA)', usage: 'aks cycle start|close|list|status|budget ...' },
  { id: 'test', group: 'tasks', summary: 'Запись результатов тестов для задачи', usage: 'aks test record|repair|coverage|mutation|status ...' },
  { id: 'check', group: 'tasks', summary: 'Запись проверок для задачи', usage: 'aks check record|status ...' },

  // Project / strategy
  { id: 'strategy', group: 'project', summary: 'Стратегии продукта/проекта', usage: 'aks strategy create|list|show ...' },
  { id: 'plan', group: 'project', summary: 'Планы реализации', usage: 'aks plan create|list|show ...' },

  // Knowledge
  { id: 'graph', group: 'knowledge', summary: 'Граф знаний', usage: 'aks graph [--project ID|CODE] [--search Q] [--limit N] [--json]' },
  { id: 'semantic', group: 'knowledge', summary: 'Семантический индекс/статус', usage: 'aks semantic status | semantic reindex [--force] [--limit N]' },
  { id: 'docs', group: 'knowledge', summary: 'Связь документов с трекером/проектом', usage: 'aks docs bind|push|pull|status ...' },
  { id: 'memory-metrics', group: 'knowledge', summary: 'Метрики памяти', usage: 'aks memory metrics [--json]', listId: 'memory metrics' },

  // Integrations / agents
  { id: 'tracker', group: 'integrations', summary: 'Интеграции с трекерами (Jira/GitHub)', usage: 'aks tracker add|list|remove|test|bind|sync|status|...' },
  { id: 'agent', group: 'integrations', summary: 'Агенты и права доступа', usage: 'aks agent list|register|grant|revoke ...' },
  { id: 'assistants', group: 'integrations', summary: 'Каталог ролей/ассистентов', usage: 'aks assistants list|prompt [role] [--json]' },
  { id: 'mcp', group: 'integrations', summary: 'Запустить MCP-сервер AKS', usage: 'aks mcp' },
  { id: 'serve', group: 'integrations', summary: 'Запустить HTTP API сервер AKS', usage: 'aks serve [--port N] [--host 127.0.0.1] [--token T]' },

  // System
  { id: 'timers', group: 'system', summary: 'Системные таймеры обслуживания AKS', usage: 'aks timers install|remove|status' },
  { id: 'stats', group: 'system', summary: 'Статистика базы/хранилища', usage: 'aks stats' },
  { id: 'maintain', group: 'system', summary: 'Обслуживание памяти/базы', usage: 'aks maintain [--dry-run] [--vacuum] [--archive-auto-proposed] [--proposed-older-days N]' },
  { id: 'reflect', group: 'system', summary: 'Извлечь кандидатов в память из истории', usage: 'aks reflect [--dry-run] [--suggest-rules]' },
  { id: 'retro', group: 'system', summary: 'Ретроспектива по проекту', usage: 'aks retro [--project ID]' },
  { id: 'ingest', group: 'system', summary: 'Импорт истории агентов', usage: 'aks ingest [--all] [--opencode] [--claude-mem] [--dry-run]' },
  { id: 'capture', group: 'system', summary: 'Захват логов агентов без собственной истории', usage: 'aks capture [--dry-run] [--json]' },
  { id: 'import', group: 'system', summary: 'Импорт markdown/claude-mem', usage: 'aks import markdown|claude-mem ...' },
  { id: 'export', group: 'system', summary: 'Экспорт памяти', usage: 'aks export [--out DIR]' },
  { id: 'eval', group: 'system', summary: 'Eval-сценарии', usage: 'aks eval list | aks eval run --cmd "..." [--runs 3] [--only id]' },
  { id: 'selftest', group: 'system', summary: 'Самопроверка установки', usage: 'aks selftest' },
  { id: 'modules', group: 'system', summary: 'Управление модулями AKS', usage: 'aks modules list|enable|disable ...' },
  { id: 'policy', group: 'system', summary: 'Показать/синхронизировать policy', usage: 'aks policy print [bootstrap|routing] | aks policy sync' },
  { id: 'uninstall', group: 'system', summary: 'Удалить AKS', usage: 'aks uninstall [--purge] [--yes]' },
];

export const GROUP_TITLES = {
  main: 'Main',
  memory: 'Memory',
  tasks: 'Tasks',
  project: 'Project',
  knowledge: 'Knowledge',
  integrations: 'Integrations',
  system: 'System',
};

function pad(text, width) {
  const s = String(text);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function visibleCommands(filter, disabled = new Set()) {
  return COMMANDS.filter((c) => !c.hidden && !disabled.has(c.id) && !disabled.has(c.listId) && (!filter || filter(c)));
}

export function findCommand(name) {
  return COMMANDS.find((c) => c.id === name || c.listId === name || (c.aliases || []).includes(name));
}

export function renderList({ all = false, group = null, disabled = new Set() } = {}) {
  const lines = [];
  lines.push(`AKS ${VERSION}`);
  lines.push('');
  lines.push('Usage:');
  lines.push('  aks <command> [options]');
  lines.push('');

  if (group) {
    const g = group.toLowerCase();
    const items = visibleCommands((c) => c.group === g, disabled);
    if (!items.length) {
      lines.push(`Unknown group: ${group}`);
      lines.push('');
      lines.push(`Available groups: ${GROUP_ORDER.join(', ')}`);
      return lines.join('\n');
    }
    lines.push(`${GROUP_TITLES[g] || g}:`);
    const width = Math.max(...items.map((c) => (c.listId || c.id).length), 10) + 2;
    for (const c of items) lines.push(`  ${pad(c.listId || c.id, width)}${c.summary}`);
    lines.push('');
    lines.push(`Run "aks help <command>" for details.`);
    return lines.join('\n');
  }

  const popular = visibleCommands((c) => c.popular, disabled);
  lines.push('Popular commands:');
  const width = Math.max(...popular.map((c) => c.id.length), 10) + 2;
  for (const c of popular) lines.push(`  ${pad(c.id, width)}${c.summary}`);
  lines.push('');

  if (all) {
    for (const g of GROUP_ORDER) {
      const items = visibleCommands((c) => c.group === g, disabled);
      if (!items.length) continue;
      lines.push(`${GROUP_TITLES[g]}:`);
      const w = Math.max(...items.map((c) => (c.listId || c.id).length), 10) + 2;
      for (const c of items) lines.push(`  ${pad(c.listId || c.id, w)}${c.summary}`);
      lines.push('');
    }
  } else {
    lines.push('Groups:');
    const gw = Math.max(...GROUP_ORDER.map((g) => g.length), 8) + 2;
    for (const g of GROUP_ORDER) {
      const items = visibleCommands((c) => c.group === g, disabled);
      const names = items.slice(0, 5).map((c) => c.listId || c.id).join(', ');
      const more = items.length > 5 ? ', ...' : '';
      lines.push(`  ${pad(g, gw)}${names}${more}`);
    }
    lines.push('');
    lines.push('Run "aks list --all" to show all commands. Run "aks help <command|group>" for details.');
  }
  return lines.join('\n');
}

export function renderCommandHelp(name) {
  const c = findCommand(name);
  if (!c) return null;
  const lines = [];
  lines.push(`aks ${c.listId || c.id} — ${c.summary}`);
  lines.push('');
  lines.push('Usage:');
  lines.push(`  ${c.usage}`);
  if (c.details?.length) {
    lines.push('');
    lines.push('Commands / options:');
    for (const d of c.details) lines.push(`  ${d}`);
  }
  if (c.examples?.length) {
    lines.push('');
    lines.push('Examples:');
    for (const e of c.examples) lines.push(`  ${e}`);
  }
  return lines.join('\n');
}

export function renderHelp({ all = false, group = null, command = null, disabled = new Set() } = {}) {
  if (command) {
    const byName = renderCommandHelp(command);
    if (byName) return byName;
    // maybe a group
    const g = command.toLowerCase();
    if (GROUP_ORDER.includes(g)) return renderList({ group: g, disabled });
    return null;
  }
  return renderList({ all, group, disabled });
}
