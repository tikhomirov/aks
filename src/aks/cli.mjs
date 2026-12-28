import { assistantCatalog, assistantPrompt } from './modules/assistants/index.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { backupDatabases, restoreBackupSet } from './modules/operations/backup.mjs';
import { doctor } from './modules/operations/doctor.mjs';
import { configuredPrivatePatterns, configuredSummaries, dbSize, ensureConfig, loadConfig, metaGet, openHistory, openMemory, recordJob } from './db.mjs';
import { listScenarios, runEval } from './modules/operations/eval.mjs';
import { historySearch, historyStats, ingestClaudeCode, ingestClaudeMem, ingestCodex, ingestOpencode, ingestPi, migrateClaudeMem, recordIngestFailure, showSession } from './modules/history/index.mjs';
import { summarizeSessions } from './modules/history/summaries.mjs';
import { captureMissingLogs, captureText } from './modules/history/capture.mjs';
import { defaultMarkdownFiles, importMarkdown } from './modules/memory/importers.mjs';
import { init, runInitCli } from './modules/operations/init.mjs';
import { curateSkills, maintain } from './modules/operations/maintain.mjs';
import { assertModuleAvailable, configureModules, moduleStatus } from './modules.mjs';
import { registry } from './registry.mjs';
import { applySkillsModuleState } from './modules/skills/lifecycle.mjs';
import { startMcp } from './mcp.mjs';
import { startServe } from './serve.mjs';
import { startUi } from './ui.mjs';
import { feedbackMemory, forgetMemory, formatMemory, getMemory, listConflicts, memoryStats, recall, remember, resolveMemory, claimMemory, releaseMemory } from './modules/memory/index.mjs';
import { handoff as createHandoff, taskBoard } from './modules/orchestrator/board.mjs';
import { listAgents, registerAgent, revokeAgentPermission, setAgentPermission } from './modules/access/index.mjs';
import { createDecision, flagDrift, listDecisions, listDrift, reopenDecision, resolveDecision, resolveDrift } from './modules/governance/index.mjs';
import { createPlan, createStrategy, getStrategy, listPlans, listStrategies } from './modules/strategy/index.mjs';
import { closeCycle, cycleStatus, getCycle, listCycles, setCycleBudget, startCycle } from './modules/cycles/index.mjs';
import { memoryMetrics, reindexEmbeddings, semanticConfig } from './modules/models/semantic.mjs';
import { buildGraph } from './modules/analytics/graph.mjs';
import { paths } from './paths.mjs';
import { bootstrapTokens, writePolicy } from './modules/context/policy.mjs';
import { COMMANDS, findCommand, GROUP_ORDER, renderHelp, renderList } from './cli-catalog.mjs';
import { installUiService, openUiUrl, removeUiService, stopUiService, uiServiceSpec, uiServiceStatus } from './ui-service.mjs';
import {
  currentProject,
  findProjectByNormalizedPath,
  listProjects,
  mergeProjects,
  normalizePath,
  projectById,
  projectInit,
  projectLinkSkills,
  projectStatus as projectDetailedStatus,
  pruneLegacyProjects,
  pruneNoiseProjects,
  rebindIntegrationProject,
  unarchiveProject,
  upgradeQualityFile,
} from './modules/projects/index.mjs';
import {
  projectSkillDraft,
  projectSkillGet,
  projectSkillsList,
  projectSkillTransition,
  syncProjectSkills,
} from './modules/skills/project-skills.mjs';
import { reflect, suggestRules } from './modules/memory/reflect.mjs';
import {
  addTaskArtifact,
  addTaskComment,
  completeTask,
  createReport,
  deleteTaskArtifact,
  deleteTaskComment,
  formatTask,
  getTask,
  listTaskArtifacts,
  listTaskComments,
  listTasks,
  projectNumbering,
  recordCheck,
  recordCoverage,
  recordMutation,
  recordRepair,
  recordRun,
  recordTest,
  qualitySettings,
  reopenTask,
  retro,
  setTaskDor,
  setTaskStatus,
  setProjectNumbering,
  startTask,
  syncTasksFile,
  taskAssign,
  TASK_STATUSES,
  taskProject,
  tddStatus,
  unblockTask,
  updateTaskArtifact,
  updateTaskComment,
  verifyTask,
} from './modules/tasks/index.mjs';
import {
  applySkillsRouter,
  auditSkill,
  learnSkill,
  linkSkillsToAgents,
  listSkills,
  listSkillsWithCategory,
  moveSkill,
  officialSkillsSearch,
  searchSkills,
  setSkillCategory,
  skillCategoriesView,
  skillsRouterEnabled,
  withSkillCategory,
} from './modules/skills/index.mjs';
import { listSkillSources, syncSkills } from './modules/skills/sources.mjs';
import { installTimers, removeTimers, timerStatus } from './modules/operations/timers.mjs';
import { agentDefinitions, unapplyAgent } from './modules/agent-adapters/index.mjs';
import { uninstallClaudePlugin } from './modules/agent-adapters/claude-plugin.mjs';
import { handleClaudeHook } from './modules/agent-adapters/claude-hook.mjs';
import { parseArgs, parseId, redact, slugify, truncate } from './util.mjs';
import {
  addTrackerAccount,
  bindTrackerProject,
  getTrackerAccount,
  listTrackerAccounts,
  publicTrackerAccount,
  removeTrackerAccount,
  retryTrackerOutbox,
  trackerDoctor,
  trackerLog,
  trackerStatus,
} from './integrations/tracker.mjs';
import { readTrackerCloudObject, verifyTrackerAccount } from './integrations/registry.mjs';
import { importFromTracker, runQueuedTrackerSyncJob, runQueuedTrackerSyncJobs, syncProject } from './integrations/sync.mjs';
import { listTrackerConflicts, resolveTrackerConflict } from './integrations/conflicts.mjs';
import { bindDocProject, docsPull, docsPush, docsStatus } from './integrations/docs.mjs';

const VERSION = '1.4.0';
const CLAUDE_HOOK_COMMAND = 'hook';

const HELP = `aks — Agent Knowledge System

Local memory, dialog history, search and skills for AI agents (OpenCode, Claude Code, Codex, Pi and others). Runs on SQLite, no mandatory network or external LLM.

Main:
  aks init [--dry-run] [--yes] [--agents opencode,claude] [--no-import] [--no-skills] [--update-skills] [--no-timers] [--keep-claude-mem] [--offline]
  aks remember "text" [--scope global|domain|project|task|agent] [--type ...] [--channel shared|private|handoff] [--agent-id A] [--pin] [--key k] [--replace] [--project id]
  aks recall "question" [--brief] [--scope ...] [--project id|all] [--limit N] [--max-tokens N] [--json]  # max-tokens default 600; <=0 = unlimited; shows total/truncation note when trimmed
  aks handoff --task <ID> --from R --to R --summary "text" [--artifact P] [--question Q] [--next S]
  aks board --task <ID> [--since EVENT] [--max-tokens N] [--json]
  aks conflicts [--all] [--json]
  aks claim <id> --agent-id A [--ttl-minutes N] [--json]
  aks release <id> --agent-id A [--force] [--json]
  aks assistants list|prompt [role] [--json]
  aks agent list|register <id> --role R [--name N]|grant <id> --namespace NS [--project P] [--read] [--write] [--admin]|revoke <id> --namespace NS [--project P]
  aks decision create --key K --title T --context C --options "A|B" [--scope project|global] [--blocking] | list [--status S] | resolve <id> --choice N --rationale R | reopen <id>
  aks drift flag --memory <id> --observation "code vs rule" [--evidence E] [--task ID] | list [--all] | resolve <id> --accept|--reject --role human [--rule "new rule"] [--note N]
  aks strategy create --title T --vision V --value V --differentiation D --goals "A|B" --metrics "m=1" --guardrails "coverage>=80" | list | show <id>
  aks plan create [--strategy ID] --title T --goal G [--scope S] [--risks R] [--rollback B] | list | show <id>
  aks cycle budget --task ID --max N [--project CODE]
  aks cycle start --kind strategy|planning|implementation --hypothesis H [--plan ID] [--strategy ID] [--task ID] --baseline "score=7;coverage=88" --guardrails "coverage>=80" | close <id> --evaluation "score=8;coverage=90" --verdict keep|iterate|revert|stop | list | status [--plan ID] [--patience 2]
  aks semantic status | semantic reindex [--force] [--limit N]
  aks memory metrics [--json]
  aks graph [--project ID|CODE] [--projects A,B] [--scope S] [--type T] [--status S] [--channel C] [--agent ID] [--days N] [--pinned] [--conflicts] [--search Q] [--limit N] [--json]
  aks get <id> [--full] [--json]
  aks forget <id> | aks resolve <id> [--reject] | aks feedback <id> --helpful|--wrong
  aks history "question" [--brief] [--agent opencode] [--role R] [--include-tool] [--days N] [--limit N] [--json]
  aks session <id>
  aks ingest [--all] [--opencode] [--claude-mem] [--dry-run]
  aks capture [--dry-run] [--json]  # collect history of agents without their own logs into a separate DB
  aks import markdown [files...] [--project id] [--dry-run]
  aks import claude-mem [--dry-run] [--apply] [--json]
  aks reflect [--dry-run] [--suggest-rules] | aks retro [--project ID] | aks maintain [--dry-run] [--vacuum] [--archive-auto-proposed] [--proposed-older-days N]
  aks skills list [--category ID]|categories|category <name> <ID>|router [status|on|off] [--agent bb]|search <topic>|sync [--update] [--force] [--dry-run] [--agent bb]|sources|learn|promote <name> [--agent bb]|archive <name>|audit [path]|curate
  aks project init --code ABC [--name N] [--skills a,b|none] [--upgrade] [--force] [--dry-run] [--migrate-docs full|partial|none]
  aks project skills list [--all] [--json] | draft --name N --description D --body B | promote <name> | archive <name> | sync
  aks project prune-legacy [--dry-run] [--apply] [--json]
  aks project prune-noise [--dry-run] [--apply] [--json]
  aks project merge --from <id|code|path> --to <id|code|path> [--apply] [--json]
  aks project quality [--upgrade] [--dry-run]   # show or safely add missing quality.yml sections
  aks project rebind --server <id> --external <id> --to <id|code|path> [--from <id>] [--dry-run]
  aks project list|info|status|current [--json]
  aks project numbering [--project ID] [--json] | numbering set --start N [--project ID]
  aks project unarchive <id|code>
  aks tracker add --provider jira --name <id> --url <https-url> --auth pat --secret-env <ENV> [--email E]
  aks tracker add --provider github --name <id> [--url <https-url>] --repository owner/repo --auth pat|github-app --secret-env <ENV> [--app-id ID --installation-id ID]
  aks tracker list [--json] | remove <id> [--yes] | test <id>
  aks tracker read <id> <issue-key|page-id> [--json]  # Atlassian Cloud, read only
  aks tracker doctor [--project CODE] [--json]
  aks tracker bind --tracker <id> --external <KEY> --project <CODE> [--external-id ID] [--direction push|pull|both|off] [--import off|backlog|active] [--json]
  aks tracker status [--project CODE] [--task ID] [--json]
  aks tracker log [--limit N] [--json]
  aks tracker retry <outbox-id> [--json]
  aks tracker sync [--project CODE] [--limit N] [--offline] [--wait] [--dry-run] [--direction push|pull|both] [--jql "JQL"] [--json]
  aks tracker import [--project CODE] [--binding N] [--jql "JQL"] [--limit N] [--dry-run] [--preserve-number] [--json]
  aks tracker conflicts [--project CODE] [--all] [--json]
  aks tracker resolve <id> --local|--remote|--merge [--note "..."] [--json]
  aks docs bind --tracker <id> --space <KEY> --project <CODE> [--root-page <ID>] [--knowledge manual|off] [--json]
  aks docs push [--project <CODE>] [--tracker <id>] [--kind report|knowledge|handoff] [--task <ID>] [--dry-run] [--json]
  aks docs pull [--project <CODE>] [--tracker <id>] [--binding <N>] [--kind knowledge] [--limit N] [--dry-run] [--json]
  aks docs status [--project <CODE>] [--json]
  aks task start "description" [--tag code|docs|non-code] [--kind code|docs|non-code] [--role R] [--assignee A] [--require-failing-test] | assign <ID> --role R [--assignee A] | list [--status S] | show <ID> | status <ID> <S>
  aks task done <ID> [--score N --report] [--operation-id ID] [--expected-revision N] | reopen <ID> | unblock <ID> | report <ID> | sync
  aks task set-dor --task <ID> --field <name> --value <value> | verify --task <ID> [--fail] [--confirm-human --role human] | tdd-status --task <ID>
  aks task run --task <ID> --name <name> --kind test|check [--type unit|integration|e2e|contract] --command "CMD" --expect pass|fail [--reason TEXT] [--actor ID] [--timeout MS] [--operation-id ID] [--expected-revision N]
  aks task comment add <ID> --body "..." [--author A] [--source S] [--external-id ID] [--source-ref REF] [--json]
  aks task comment list <ID> [--json] | update <comment-id> --body "..." [--author A] [--json] | delete <comment-id> --yes [--json]
  aks task artifact add <ID> --name NAME (--path FILE|--url URL) [--kind K] [--source S] [--external-id ID] [--metadata JSON] [--json]
  aks task artifact list <ID> [--json] | update <artifact-id> [--name N] [--kind K] [--path P] [--url U] [--metadata JSON] [--json] | delete <artifact-id> --yes [--json]
  aks test record --task <ID> --status failing|passing --name <name> [--type unit|integration|e2e|contract] | repair --task <ID> [--error text]
  aks test coverage --task <ID> --percent N | mutation --task <ID> --score N | status --task <ID>
  aks check record --task <ID> --name <name> --status passed|failed [--command CMD] [--output TEXT] | status --task <ID>
  aks policy print [bootstrap|routing] | aks policy sync
  aks doctor [--project] [--quiet] [--json]
  aks backup [--dry-run] [--keep N] | aks backup restore <stamp> [--dry-run] | aks timers install|remove|status | aks stats
  aks eval list | aks eval run --cmd "..." [--runs 3] [--only id]
  aks selftest | aks uninstall [--purge] [--yes] | aks mcp | aks ui [--port N] [--host 127.0.0.1] [--embed] | aks serve [--port N] [--host 127.0.0.1] [--token T] | aks version

Memory is not loaded by default: short bootstrap first, the rest on demand.
Data: ~/.local/share/aks/aks.db and history.db. Config: ~/.config/aks/config.json.
`;

function helpCommandKey(clause) {
  const match = /^aks\s+(\S+)(?:\s+(\S+))?/.exec(clause.trimStart());
  if (!match) return null;
  if (match[1] === 'project' && match[2] === 'skills') return 'project skills';
  return match[1];
}

function filterHelp(text, status) {
  let changed = false;
  const lines = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('  aks ')) {
      lines.push(line);
      continue;
    }
    const groups = [];
    for (const part of line.slice(2).split(' | ')) {
      if (part.startsWith('aks ') || !groups.length) groups.push([part]);
      else groups[groups.length - 1].push(part);
    }
    const kept = groups.filter((parts) => {
      const key = helpCommandKey(parts[0]);
      const owner = key ? registry.owner('commands', key) : null;
      return !owner || status.modules[owner]?.active;
    });
    if (kept.length === groups.length) {
      lines.push(line);
      continue;
    }
    changed = true;
    if (kept.length) lines.push(`  ${kept.map((parts) => parts.join(' | ')).join(' | ')}`);
  }
  return changed ? lines.join('\n') : text;
}

function disabledCommandKeys(p, flags) {
  try {
    const project = flags.project ?? process.env.AKS_PROJECT_ID;
    const status = moduleStatus(p, project);
    if (registry.order.every((id) => status.modules[id]?.active)) return new Set();
    const disabled = new Set();
    // Use registry ownership (same source as command gating) so help matches reality.
    const ids = new Set(COMMANDS.map((c) => c.id));
    // Also include command keys that exist in registry but may not be listed as top-level ids.
    for (const key of ['retro', 'stats', 'policy', 'project', 'modules']) ids.add(key);
    for (const key of ids) {
      const owner = registry.owner('commands', key);
      if (owner && !status.modules[owner]?.active) disabled.add(key);
    }
    // If project subfeatures are gated, hide project-skills entry points by name in details only? keep command visible.
    return disabled;
  } catch {
    return new Set();
  }
}

function helpText(p, flags, opts = {}) {
  const disabled = disabledCommandKeys(p, flags);
  const all = flags.all === true || opts.all === true;
  const group = opts.group ?? (typeof flags.group === 'string' ? flags.group : null);
  const command = opts.command ?? null;
  return renderHelp({ all, group, command, disabled }) || renderList({ all, disabled });
}

function output(value, { json = false, text = null } = {}) {
  if (json) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${text ?? (typeof value === 'string' ? value : JSON.stringify(value, null, 2))}\n`);
}

function readStdin() {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function requireProjectId(db, value) {
  if (!value) return null;
  const project = projectById(db, value);
  if (!project) throw new Error(`Project not found: ${value}`);
  return project.id;
}

function formatSkill(row) {
  const usage = row.usage_count ? `used ${row.usage_count}x` : 'not used';
  const category = row.category ? `, ${row.category}` : '';
  return `[${row.status}] ${row.name} (${row.origin}${category}, ${usage}) — ${truncate(row.description ?? '', 100)}`;
}

function formatProject(row) {
  const raw = row.domains;
  let domains = [];
  try {
    domains = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
  } catch {
    domains = [];
  }
  const code = row.code ?? '---';
  return `${code}  ${row.id}  ${row.name}  ${row.path ?? '(no path)'}${domains.length ? `  [${domains.join(', ')}]` : ''}`;
}

function formatTrackerAccount(row) {
  return `${row.id}  ${row.provider}  ${row.base_url}  auth=${row.auth_kind}  secret=${row.secret_ref ?? '—'}  ${row.status}`;
}

function formatOutboxCounts(outbox) {
  return ['pending', 'running', 'done', 'failed', 'dead']
    .map((status) => `${status} ${Number(outbox?.[status] ?? 0)}`)
    .join(', ');
}

function formatTrackerEvent(event) {
  const at = new Date(event.created_at).toISOString();
  return `${at}  ${event.action}  task=${event.task_id ?? '—'}  actor=${event.actor ?? '—'}${event.details ? `  ${event.details}` : ''}`;
}

function formatTddStatus(status) {
  const checks = Array.isArray(status.checks) && status.checks.length
    ? status.checks.map((entry) => `${entry.name}=${entry.status}`).join(', ')
    : 'none';
  const testTypes = Array.isArray(status.test_types) && status.test_types.length ? status.test_types.join(', ') : 'none';
  return [
    `TDD status ${status.task_id}${status.required ? ' (required)' : ''}`,
    `failing_test_exists: ${status.failing_test_exists}`,
    `tests_pass: ${status.tests_pass}`,
    `mutation_score: ${status.mutation_score ?? '—'}`,
    `coverage_percent: ${status.coverage_percent ?? '—'}`,
    `repair_attempts: ${status.repair_attempts}/${status.repair_limit ?? '—'}`,
    `test_types: ${testTypes}${status.required_test_types?.length ? ` (required: ${status.required_test_types.join(', ')})` : ''}`,
    `checks_passed: ${status.checks_passed ?? '—'} (${checks})`,
    `verifier: ${status.verifier?.status ?? '—'}`,
    `score_penalty: ${status.score_penalty}`,
    `adjusted_score: ${status.adjusted_score}`,
    `issues: ${status.issues.length ? status.issues.join('; ') : 'none'}`,
  ].join('\n');
}

function numberFlag(flags, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (flags[name] === undefined) return undefined;
  const value = Number(flags[name]);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`--${name} must be an integer in ${min}..${max}`);
  return value;
}

function askMigrateDocs(docs) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const list = docs.join('\n  ');
    rl.question(`Existing project docs found:\n  ${list}\nMigrate to AKS structure? (full/partial/none): `, (answer) => {
      rl.close();
      resolve(String(answer ?? 'none').trim().toLowerCase());
    });
  });
}
function runProjectInitText(result) {
  const lines = [`Project ${result.project.name} (${result.project.id}), code ${result.code}`];
  const detection = result.detection;
  if (detection) {
    lines.push(`Stack: ${detection.stackLine}`);
    if (detection.problems.length) lines.push(`Problems: ${detection.problems.join('; ')}`);
    const skills = result.skills;
    if (skills.selected.length) lines.push(`Project skills: ${skills.selected.join(', ')}`);
    if (skills.missing.length) lines.push(`Not in active skills: ${skills.missing.join(', ')}`);
    for (const choice of skills.choices) {
      lines.push(`Skill choice (${choice.group}): recommended ${choice.recommended}; alternatives ${choice.options.filter((name) => name !== choice.recommended).join(', ')}. Ask the person and create a project-local skill with aks project skills draft <name>.`);
    }
  }
  if (result.migrateDocsRequired) {
    lines.push(`Existing docs found: ${result.docs.join(', ')}. Re-run with --migrate-docs full|partial|none.`);
  }
  const changed = result.report.filter((entry) => !['kept'].includes(entry.action));
  if (changed.length) {
    lines.push('Files:');
    for (const entry of changed) lines.push(`  ${entry.action}: ${entry.file}${entry.note ? ` (${entry.note})` : ''}`);
  }
  if (result.dryRun) lines.push('dry-run: files and database not changed.');
  return lines.join('\n');
}

function statsCommand() {
  const p = paths();
  const memoryDb = openMemory({ p });
  const historyDb = openHistory({ p });
  try {
    return {
      memory: memoryStats(memoryDb),
      history: historyStats(historyDb),
      projects: memoryDb.prepare('SELECT COUNT(*) AS count FROM projects').get().count,
      skills: memoryDb.prepare('SELECT status, COUNT(*) AS count FROM skills GROUP BY status').all(),
      sizes: { memory: dbSize(p.memoryDb), history: dbSize(p.historyDb) },
      lastIngest: metaGet(historyDb, 'ingest.opencode.last'),
    };
  } finally {
    memoryDb.close();
    historyDb.close();
  }
}

function selftest() {
  const p = paths();
  const previous = process.env.AKS_HOME;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-selftest-'));
  process.env.AKS_HOME = temp;
  const checks = [];
  try {
    ensureConfig();
    const memoryDb = openMemory();
    const historyDb = openHistory();
    try {
      const saved = remember(memoryDb, { scope: 'global', type: 'preference', key: 'selftest.editor', text: 'Check: I prefer short answers.', title: 'Selftest' });
      checks.push({ name: 'remember', ok: saved.action === 'created' });
      const found = recall(memoryDb, { query: 'short answers', scope: 'global', brief: true });
      checks.push({ name: 'recall', ok: found.items.length > 0 && found.tokens <= 600 });
      const full = getMemory(memoryDb, saved.memory.id);
      checks.push({ name: 'get', ok: Boolean(full?.body) });
      const forgotten = forgetMemory(memoryDb, saved.memory.id);
      checks.push({ name: 'forget', ok: forgotten.status === 'archived' });
      historyDb.prepare(`INSERT INTO sessions(id, agent, created_at) VALUES('selftest','selftest',?)`).run(Date.now());
      historyDb.prepare(`INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES('selftest','selftest','user','discussed selftest memory',?,?)`).run(Date.now(), `selftest-${Date.now()}`);
      const history = historySearch(historyDb, { query: 'selftest', brief: true });
      checks.push({ name: 'history', ok: history.items.length > 0 });
      checks.push({ name: 'bootstrap', ok: bootstrapTokens() <= 500 });
      checks.push({ name: 'maintain', ok: maintain(memoryDb, historyDb, { dryRun: true }).dryRun === true });
    } finally {
      memoryDb.close();
      historyDb.close();
    }
  } catch (error) {
    checks.push({ name: 'exception', ok: false, detail: error.message });
  } finally {
    if (previous === undefined) delete process.env.AKS_HOME;
    else process.env.AKS_HOME = previous;
    fs.rmSync(temp, { recursive: true, force: true });
  }
  void p;
  return { ok: checks.every((c) => c.ok), checks };
}

function exportMemories({ outDir } = {}) {  const p = paths();
  const out = outDir ? path.resolve(outDir) : p.exportDir;
  fs.mkdirSync(out, { recursive: true });
  const memoryDb = openMemory({ p });
  try {
    const rows = memoryDb.prepare("SELECT * FROM memories WHERE status = 'active' ORDER BY scope, key").all();
    const jsonl = rows.map((row) => JSON.stringify(row)).join('\n');
    fs.writeFileSync(path.join(out, 'memories.jsonl'), `${jsonl}\n`);
    const groups = new Map();
    for (const row of rows) {
      const scope = row.scope === 'project' && row.project_id ? `project:${row.project_id}` : row.scope;
      if (!groups.has(scope)) groups.set(scope, []);
      groups.get(scope).push(row);
    }
    const lines = ['# MEMORY export', '', `Updated: ${new Date().toISOString()}`, ''];
    for (const [scope, items] of groups) {
      lines.push(`## ${scope}`, '');
      for (const row of items) lines.push(`- **${row.key}** — ${row.title} (${row.type}, conf ${Number(row.confidence).toFixed(2)})`, '', `  ${row.body.replace(/\n/g, '\n  ')}`, '');
    }
    fs.writeFileSync(path.join(out, 'MEMORY.md'), `${lines.join('\n')}\n`);
    return { out, memories: rows.length };
  } finally {
    memoryDb.close();
  }
}

export async function run(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);
  const command = flags.version && positional.length === 0 ? 'version' : (positional[0] ?? 'help');
  const json = flags.json === true;
  const p = paths();
  const cwd = process.cwd();

  if (command === 'list') {
    const arg = positional[1];
    const asGroup = arg && GROUP_ORDER.includes(String(arg).toLowerCase()) ? String(arg).toLowerCase() : null;
    output(renderList({ all: flags.all === true || !asGroup && arg === 'all', group: asGroup || (typeof flags.group === 'string' ? flags.group : null) }), { json: false });
    return 0;
  }

  if (flags.help) {
    const target = command && command !== 'help' ? command : positional[1];
    output(helpText(p, flags, { command: target ?? null }), { json: false });
    return 0;
  }

  if (command === 'help' || command === '--help') {
    const target = positional[1];
    output(helpText(p, flags, { command: target ?? null, all: flags.all === true }), { json: false });
    return 0;
  }
  if (command === 'version' || command === '--version') {
    output({ version: VERSION, node: process.versions.node, sqlite: 'node:sqlite' }, { json: true });
    return 0;
  }

  if (command === 'assistants') {
    const roles = assistantCatalog(p);
    const action = positional[1] ?? 'list';
    if (action === 'prompt') output(assistantPrompt(roles, positional[2]), { json });
    else if (action === 'list') output(roles, { json, text: Object.entries(roles).map(([id, role]) => id + ' [' + role.caste + '] ' + role.boundaries).join('\n') });
    else throw Error('Expected assistants list|prompt [role]');
    return 0;
  }
  if (command === 'modules') {
    const actionArgs = positional.slice(1);
    const result = configureModules(p, actionArgs, flags);
    if (actionArgs.length > 0 && flags.global === true && flags['dry-run'] !== true) {
      applySkillsModuleState(p);
    }
    output(result, { json: true });
    return 0;
  }
  if (command === 'mcp') {
    startMcp();
    return 0;
  }
  if (command === 'serve') {
    ensureConfig(p);
    const servePromise = startServe({
      paths: p,
      port: flags.port ?? flags.p,
      host: flags.host,
      token: flags.token,
      allowNetwork: flags['allow-network'] === true || flags.allowNetwork === true,
    });
    const info = await servePromise;
    // keep process alive until signal
    await new Promise((resolve) => {
      const stop = () => resolve();
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });
    try { await info.close(); } catch {}
    return 0;
  }
  if (command === 'ui') {
    const action = positional[1] ?? 'start';
    const uiOpts = {
      host: flags.host,
      port: flags.port ?? flags.p,
      dryRun: flags['dry-run'] === true,
    };

    if (action === 'install') {
      const result = installUiService(p, uiOpts);
      const text = [
        `${result.dryRun ? 'Dry run:' : 'OK:'} AKS UI ${result.platform} service ${result.dryRun ? 'planned' : 'installed'}`,
        `URL: ${result.url}`,
        ...(result.report || []).map((r) => `- ${r.action}: ${r.file}${r.note ? ` (${r.note})` : ''}`),
      ].join('\n');
      output(result, { json, text });
      return 0;
    }
    if (action === 'remove' || action === 'uninstall') {
      const result = removeUiService(p, uiOpts);
      const text = (result.report || []).map((r) => `${r.action}: ${r.file}${r.note ? ` (${r.note})` : ''}`).join('\n') || 'Nothing to remove.';
      output(result, { json, text });
      return 0;
    }
    if (action === 'status') {
      const result = uiServiceStatus(p);
      const lines = [
        `Platform: ${result.platform}`,
        `Installed: ${result.installed ? 'yes' : 'no'}`,
        `URL: ${result.url || uiServiceSpec(uiOpts, p).url}`,
      ];
      if (result.systemd) lines.push(`systemd: enabled=${result.systemd.enabled} active=${result.systemd.active}`);
      if (result.file) lines.push(`Service file: ${result.file}`);
      if (result.task) lines.push(`Task: ${result.task}`);
      output(result, { json, text: lines.join('\n') });
      return 0;
    }
    if (action === 'stop') {
      const result = stopUiService(p, uiOpts);
      output(result, { json, text: result.ok ? 'AKS UI service stopped.' : `Failed to stop: ${result.note || 'unknown error'}` });
      return result.ok ? 0 : 1;
    }
    if (action === 'open') {
      const state = uiServiceStatus(p).state || {};
      const spec = uiServiceSpec({
        host: flags.host ?? state.host ?? '127.0.0.1',
        port: (flags.port ?? flags.p) ?? state.port ?? 8788,
      }, p);
      const result = openUiUrl(spec.url);
      output(result, { json, text: result.ok ? `Opened ${result.url}` : `Could not open ${result.url} (command: ${result.command})` });
      return result.ok ? 0 : 1;
    }
    if (action !== 'start') {
      // Backward-compat: unknown subcommand used to be ignored; be explicit now.
      throw new Error(`Unknown ui command: ${action}. Use: aks ui [start|install|remove|status|stop|open]`);
    }

    const info = await startUi({
      paths: p,
      cwd,
      port: flags.port ?? flags.p,
      host: flags.host,
      embed: flags.embed === true,
      quiet: json || flags.quiet === true,
    });
    if (json) {
      output({ ok: true, host: info.host, port: info.port, url: info.url, baseUrl: info.baseUrl }, { json: true });
    }
    await new Promise((resolve) => {
      const stop = () => resolve();
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });
    try { await info.close(); } catch {}
    return 0;
  }
  if (command === CLAUDE_HOOK_COMMAND) {
    try {
      const event = positional[1] === 'claude' ? positional[2] : positional[1];
      const handled = handleClaudeHook(event ?? '', readStdin(), { p, cwd });
      if (handled?.output) output(handled.output, { json: true });
    } catch {
      // Claude Code hooks must never break the session.
    }
    return 0;
  }

  if (command === 'init') {
    const result = init({ flags, p, cwd });
    output(result, { json, text: runInitCli(result) });
    return result.ok ? 0 : 1;
  }

  ensureConfig(p);

  const commandKey = command === 'project' && positional[1] === 'skills' ? 'project skills' : command;
  const commandOwner = registry.owner('commands', commandKey);
  if (commandOwner) {
    assertModuleAvailable(p, commandOwner, flags.project ?? process.env.AKS_PROJECT_ID);
  }

  if (command === 'remember') {
    let text = positional.slice(1).join(' ').trim();
    if (!text && flags.file) text = fs.readFileSync(String(flags.file), 'utf8');
    if (!text) text = readStdin().trim();
    if (!text) throw new Error('No text. Example: aks remember "I prefer Pest" --scope global');
    const scope = flags.scope ?? 'project';
    const memoryDb = openMemory({ p });
    try {
      const result = remember(memoryDb, {
        text,
        scope,
        type: flags.type,
        key: flags.key,
        title: flags.title,
        domain: flags.domain,
        taskId: flags['task-id'],
        agentId: flags['agent-id'],
        channel: flags.channel,
        pinned: flags.pin === true,
        operationId: flags['operation-id'],
        expectedRevision: flags['expected-revision'] === undefined ? undefined : Number(flags['expected-revision']),
        project: requireProjectId(memoryDb, flags.project) ?? undefined,
        replace: flags.replace === true,
        status: flags.status,
        confidence: flags.confidence ? Number(flags.confidence) : undefined,
        expires: flags.expires,
        source: flags.source ?? 'cli',
        actor: flags.actor ?? 'user',
        cwd,
      });
      output(result, { json, text: `${result.action}: ${formatMemory(result.memory, { brief: false })}` });
      return result.action === 'conflict' ? 2 : 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'handoff') {
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const taskId = flags.task ?? positional[1];
      getTask(memoryDb, project, taskId);
      const result = createHandoff(memoryDb, {
        project,
        taskId,
        from: flags.from,
        to: flags.to,
        summary: flags.summary ?? positional.slice(2).join(' '),
        artifacts: flags.artifact ? [flags.artifact] : [],
        questions: flags.question ? [flags.question] : [],
        nextSteps: flags.next ? [flags.next] : [],
        actor: flags.actor ?? flags.from ?? 'cli',
        cwd,
      });
      output(result, { json, text: `${result.action}: ${formatMemory(result.memory, { brief: true })}` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'board') {
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const board = taskBoard(memoryDb, {
        project,
        taskId: flags.task ?? positional[1],
        since: flags.since,
        agentId: flags['agent-id'] ?? null,
        maxTokens: numberFlag(flags, 'max-tokens'),
      });
      output(board, { json, text: `${board.text}\n(${board.handoffs.length} handoffs, ${board.pinned.length} pinned, ~${board.tokens} tokens)` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'conflicts') {
    const memoryDb = openMemory({ p });
    try {
      const rows = listConflicts(memoryDb, {
        all: flags.all === true,
        projectId: flags.project ? requireProjectId(memoryDb, flags.project) : null,
      });
      const text = rows.length
        ? rows.map((row) => `#${row.id} [${row.status}] ${row.scope}/${row.key}: m_${row.left_id} vs m_${row.right_id}${row.resolution ? ` (${row.resolution})` : ''}`).join('\n')
        : 'No conflicts.';
      output(rows, { json, text });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'agent') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'list') {
        const rows = listAgents(memoryDb);
        output(rows, { json, text: rows.length ? rows.map((row) => `${row.id} [${row.role}] ${row.status} permissions=${row.permission_count}`).join('\n') : 'No agents.' });
        return 0;
      }
      const id = flags.id ?? positional[2];
      if (action === 'register') {
        const agent = registerAgent(memoryDb, { id, role: flags.role, name: flags.name ?? null });
        output({ agent }, { json, text: `Agent ${agent.id}: ${agent.role}` });
        return 0;
      }
      if (action === 'grant' || action === 'revoke') {
        const projectId = flags.project ? requireProjectId(memoryDb, flags.project) : null;
        if (action === 'revoke') {
          const permission = revokeAgentPermission(memoryDb, id, { namespace: flags.namespace, projectId });
          output({ action: 'revoked', permission }, { json, text: `Revoked ${id} on ${flags.namespace}; explicit deny set` });
          return 0;
        }
        const any = flags.read === true || flags.write === true || flags.admin === true;
        const read = any ? (flags.read === true || flags.admin === true) : true;
        const write = any ? (flags.write === true || flags.admin === true) : true;
        const permission = setAgentPermission(memoryDb, id, {
          namespace: flags.namespace,
          projectId,
          read,
          write,
          admin: flags.admin === true,
        });
        output({ action: 'granted', permission }, { json, text: `Granted ${id} on ${flags.namespace}: read=${permission.can_read} write=${permission.can_write}` });
        return 0;
      }
      throw new Error(`Unknown agent command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'decision') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      if (action === 'create') {
        const result = createDecision(memoryDb, {
          project,
          scope: flags.scope ?? 'project',
          key: flags.key,
          title: flags.title,
          context: flags.context ?? null,
          text: flags.text ?? null,
          options: flags.options ?? flags.option ?? [],
          blocking: flags.blocking === true,
          agentId: flags['agent-id'] ?? null,
          actor: flags.actor ?? flags['agent-id'] ?? 'cli',
        });
        output(result, { json, text: `Decision m_${result.memory.id}: ${result.decision.status} (${result.decision.options.length} options)` });
        return 0;
      }
      if (action === 'resolve') {
        const id = parseId(positional[2] ?? flags.memory);
        if (!id) throw new Error('Need decision ID like m_12');
        const result = resolveDecision(memoryDb, id, {
          choice: flags.choice,
          rationale: flags.rationale,
          actor: flags.actor ?? flags['agent-id'] ?? 'cli',
        });
        output(result, { json, text: `Decision m_${id}: resolved option ${result.decision.chosen_option}` });
        return 0;
      }
      if (action === 'reopen') {
        const id = parseId(positional[2] ?? flags.memory);
        if (!id) throw new Error('Need decision ID like m_12');
        const result = reopenDecision(memoryDb, id, { actor: flags.actor ?? flags['agent-id'] ?? 'cli', note: flags.note ?? null });
        output(result, { json, text: `Decision m_${id}: open` });
        return 0;
      }
      if (action === 'list') {
        const rows = listDecisions(memoryDb, {
          status: flags.status ?? 'open',
          projectId: flags.all === true ? null : project.id,
        });
        const text = rows.length
          ? rows.map((row) => `m_${row.memory_id} [${row.status}] ${row.title} (${row.options.map((o) => `${o.idx}.${o.label}`).join(' | ')})`).join('\n')
          : 'No decisions.';
        output(rows, { json, text });
        return 0;
      }
      throw new Error(`Unknown decision command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'drift') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      if (action === 'flag') {
        const memoryId = flags.memory ? parseId(flags.memory) : null;
        const result = flagDrift(memoryDb, {
          project,
          memoryId,
          taskId: flags.task ?? null,
          observation: flags.observation,
          evidence: flags.evidence ?? null,
          reportedBy: flags['agent-id'] ?? flags.actor ?? 'cli',
          actor: flags.actor ?? flags['agent-id'] ?? 'cli',
        });
        output(result, { json, text: `Drift #${result.report.id}: open` });
        return 0;
      }
      if (action === 'resolve') {
        const id = Number(positional[2] ?? flags.id);
        if (!Number.isInteger(id) || id < 1) throw new Error('Need drift ID');
        if (flags.accept !== true && flags.reject !== true) throw new Error('Specify --accept or --reject');
        const result = resolveDrift(memoryDb, id, {
          accept: flags.accept === true && flags.reject !== true,
          ruleText: flags.rule ?? null,
          note: flags.note ?? null,
          role: flags.role ?? 'agent',
          actor: flags.actor ?? flags.role ?? 'human',
        });
        output(result, { json, text: `Drift #${id}: ${result.report.status}${result.rule_memory_id ? ` -> m_${result.rule_memory_id}` : ''}` });
        return 0;
      }
      if (action === 'list') {
        const rows = listDrift(memoryDb, {
          status: flags.status ?? 'open',
          all: flags.all === true,
          projectId: flags.all === true ? null : project.id,
        });
        const text = rows.length ? rows.map((row) => `#${row.id} [${row.status}] ${row.observation}`).join('\n') : 'No drift reports.';
        output(rows, { json, text });
        return 0;
      }
      throw new Error(`Unknown drift command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'strategy') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      if (action === 'create') {
        const result = createStrategy(memoryDb, {
          project,
          title: flags.title,
          vision: flags.vision ?? null,
          valueProposition: flags.value ?? null,
          differentiation: flags.differentiation ?? null,
          goals: flags.goals ?? [],
          metrics: flags.metrics ?? [],
          guardrails: flags.guardrails ?? [],
          horizon: flags.horizon ?? null,
          owner: flags['agent-id'] ?? flags.owner ?? null,
        });
        output(result, { json, text: `Strategy #${result.strategy.id}: ${result.strategy.title}` });
        return 0;
      }
      if (action === 'list') {
        const rows = listStrategies(memoryDb, { projectId: project.id, status: flags.status ?? null });
        output(rows, { json, text: rows.length ? rows.map((row) => `#${row.id} [${row.status}] ${row.title}`).join('\n') : 'No strategies.' });
        return 0;
      }
      if (action === 'show') {
        const row = getStrategy(memoryDb, positional[2] ?? flags.id);
        if (!row) throw new Error('Strategy not found');
        output(row, { json, text: `Strategy #${row.id} [${row.status}] ${row.title}\n${row.vision ?? ''}` });
        return 0;
      }
      throw new Error(`Unknown strategy command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'plan') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      if (action === 'create') {
        const result = createPlan(memoryDb, {
          project,
          strategyId: flags.strategy !== undefined ? Number(flags.strategy) : null,
          title: flags.title,
          goal: flags.goal,
          scope: flags.scope ?? null,
          assumptions: flags.assumptions ?? null,
          risks: flags.risks ?? null,
          rollbackPlan: flags.rollback ?? null,
          status: flags.status ?? 'ready',
        });
        output(result, { json, text: `Plan #${result.plan.id}: ${result.plan.title} [${result.plan.status}]` });
        return 0;
      }
      if (action === 'list') {
        const rows = listPlans(memoryDb, {
          projectId: project.id,
          status: flags.status ?? null,
          strategyId: flags.strategy !== undefined ? Number(flags.strategy) : null,
        });
        output(rows, { json, text: rows.length ? rows.map((row) => `#${row.id} [${row.status}] ${row.title}`).join('\n') : 'No plans.' });
        return 0;
      }
      if (action === 'show') {
        const row = memoryDb.prepare('SELECT * FROM plans WHERE id = ?').get(Number(positional[2] ?? flags.id));
        if (!row) throw new Error('Plan not found');
        output(row, { json, text: `Plan #${row.id} [${row.status}] ${row.title}\n${row.goal}` });
        return 0;
      }
      throw new Error(`Unknown plan command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'cycle') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      if (action === 'budget') {
        if (typeof flags.task !== 'string' || typeof flags.max !== 'string' || !/^\d+$/.test(flags.max)) {
          throw new Error('Usage: aks cycle budget --task ID --max N');
        }
        const budget = setCycleBudget(memoryDb, { project, taskId: flags.task, maxCycles: Number(flags.max) });
        output(budget, { json, text: `Cycle budget for ${budget.taskId}: ${budget.used}/${budget.maxCycles}` });
        return 0;
      }
      if (action === 'start') {
        const result = startCycle(memoryDb, {
          project,
          kind: flags.kind ?? 'implementation',
          strategyId: flags.strategy !== undefined ? Number(flags.strategy) : null,
          planId: flags.plan !== undefined ? Number(flags.plan) : null,
          taskId: flags.task ?? null,
          hypothesis: flags.hypothesis,
          baseline: flags.baseline ?? null,
          guardrails: flags.guardrails ?? [],
          parentCycleId: flags.parent !== undefined ? Number(flags.parent) : null,
        });
        output(result, { json, text: `Cycle #${result.cycle.id} started (iteration ${result.cycle.iteration})` });
        return 0;
      }
      if (action === 'close') {
        const id = Number(positional[2] ?? flags.id);
        const result = closeCycle(memoryDb, id, {
          evaluation: flags.evaluation ?? null,
          verdict: flags.verdict ?? 'iterate',
          note: flags.note ?? null,
        });
        output(result, { json, text: `Cycle #${id}: ${result.cycle.verdict}, improvement=${result.cycle.improvement}, guardrail_violation=${result.cycle.guardrail_violation}` });
        return 0;
      }
      if (action === 'list') {
        const rows = listCycles(memoryDb, {
          projectId: flags.all === true ? null : project.id,
          kind: flags.kind ?? null,
          planId: flags.plan !== undefined ? Number(flags.plan) : null,
          strategyId: flags.strategy !== undefined ? Number(flags.strategy) : null,
          taskId: flags.task ?? null,
        });
        output(rows, { json, text: rows.length ? rows.map((row) => `#${row.id} [${row.status}] ${row.kind} ${row.verdict ?? '-'} improvement=${row.improvement}`).join('\n') : 'No cycles.' });
        return 0;
      }
      if (action === 'status') {
        const result = cycleStatus(memoryDb, {
          projectId: flags.all === true ? null : project.id,
          kind: flags.kind ?? null,
          planId: flags.plan !== undefined ? Number(flags.plan) : null,
          strategyId: flags.strategy !== undefined ? Number(flags.strategy) : null,
          taskId: flags.task ?? null,
          patience: flags.patience !== undefined ? Number(flags.patience) : 2,
          minDelta: flags['min-delta'] !== undefined ? Number(flags['min-delta']) : 0.01,
        });
        output(result, { json, text: `Recommended: ${result.recommended}\nReason: ${result.reason}\nNo improvement streak: ${result.no_improvement_streak}/${result.patience}` });
        return 0;
      }
      if (action === 'show') {
        const row = getCycle(memoryDb, Number(positional[2] ?? flags.id));
        if (!row) throw new Error('Cycle not found');
        output(row, { json, text: `Cycle #${row.id} [${row.status}] ${row.kind} ${row.verdict ?? '-'}` });
        return 0;
      }
      throw new Error(`Unknown cycle command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'semantic') {
    const action = positional[1] ?? 'status';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'status') {
        const conf = semanticConfig(loadConfig(p));
        const embeddings = Number(memoryDb.prepare('SELECT COUNT(*) AS count FROM memory_embeddings').get().count ?? 0);
        const result = { ...conf, embeddings };
        output(result, { json, text: `Semantic: ${conf.enabled ? 'on' : 'off'} (${conf.provider}, model=${conf.model || 'default'}), embeddings=${embeddings}` });
        return 0;
      }
      if (action === 'reindex') {
        const result = reindexEmbeddings(memoryDb, {
          config: loadConfig(p),
          force: flags.force === true,
          limit: flags.limit ? Number(flags.limit) : 1000,
        });
        output(result, { json, text: `Embeddings: indexed ${result.indexed}, skipped ${result.skipped}, errors ${result.errors.length}` });
        return 0;
      }
      throw new Error(`Unknown semantic command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'memory') {
    const action = positional[1] ?? 'metrics';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'metrics') {
        const result = memoryMetrics(memoryDb);
        output(result, {
          json,
          text: [
            `Memories: ${result.total} total, ${result.active} active, ${result.proposed} proposed, ${result.disputed} disputed, ${result.stale} stale`,
            `Pinned: ${result.pinned}; embeddings: ${result.embeddings}; conflicts open: ${result.conflictsOpen}; claims active: ${result.claimsActive}`,
            `Decisions open: ${result.decisionsOpen}; drift open: ${result.driftOpen}`,
          ].join('\n'),
        });
        return 0;
      }
      throw new Error(`Unknown memory command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'graph') {
    const memoryDb = openMemory({ p });
    try {
      const projectIds = flags.projects
        ? String(flags.projects).split(',').map((item) => item.trim()).filter(Boolean)
        : (flags.project ? [String(flags.project)] : null);
      const result = buildGraph(memoryDb, {
        projectIds,
        scopes: flags.scope,
        types: flags.type,
        statuses: flags.status,
        channels: flags.channel,
        agentId: flags['agent-id'] ?? flags.agent ?? null,
        days: flags.days ? Number(flags.days) : null,
        pinnedOnly: flags.pinned === true,
        conflictsOnly: flags.conflicts === true,
        search: flags.search ?? null,
        limit: flags.limit ? Number(flags.limit) : 1500,
      });
      const text = [
        `Graph: ${result.nodes.length} nodes, ${result.edges.length} edges${result.meta.truncated ? ' (truncated)' : ''}`,
        `Memory: ${result.stats.memory.total} total, ${result.stats.memory.active} active, ${result.stats.memory.conflictsOpen} conflicts, ${result.stats.memory.claimsActive} claims`,
        `Projects: ${result.stats.projects}; tasks: ${result.stats.tasks.total}; cycles: ${result.stats.cycles.total}; skills: ${result.stats.skills.total}`,
      ].join('\n');
      output(result, { json, text });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'recall') {
    const query = positional.slice(1).join(' ').trim();
    const memoryDb = openMemory({ readOnly: true, p });
    try {
      let maxTokens;
      if (flags['max-tokens'] !== undefined) {
        const raw = Number(flags['max-tokens']);
        if (!Number.isInteger(raw)) throw new Error('--max-tokens must be an integer (default 600; <=0 means unlimited)');
        maxTokens = raw;
      }
      const result = recall(memoryDb, {
        query,
        scope: flags.scope,
        taskId: flags['task-id'],
        agentId: flags['agent-id'],
        project: flags.project,
        allProjects: flags['all-projects'] === true,
        domain: flags.domain,
        type: flags.type,
        brief: flags.brief === true,
        limit: numberFlag(flags, 'limit', { max: 50 }),
        maxTokens,
        includeProposed: flags['include-proposed'] === true,
        semanticConfig: loadConfig(p),
        cwd,
      });
      const tail = result.items.length
        ? `\n(${result.items.length}${typeof result.total === 'number' && result.total !== result.items.length ? `/${result.total}` : ''} cards, ~${result.tokens} tokens)`
        : (typeof result.total === 'number' && result.total > 0 ? `\n(0/${result.total} cards, ~${result.tokens} tokens)` : '');
      output(result, { json, text: `${result.text}${tail}` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'get') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const memoryDb = openMemory({ readOnly: true, p });
    try {
      const memory = getMemory(memoryDb, id);
      if (!memory) throw new Error(`Not found: ${positional[1]}`);
      output(memory, { json, text: formatMemory(memory, { full: true }) });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'forget') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const memoryDb = openMemory({ p });
    try {
      const memory = forgetMemory(memoryDb, id);
      if (!memory) throw new Error(`Not found: ${positional[1]}`);
      output({ id, status: memory.status }, { json, text: `m_${id} archived (not deleted).` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'resolve') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const memoryDb = openMemory({ p });
    try {
      const memory = resolveMemory(memoryDb, id, { accept: flags.reject !== true });
      output(memory, { json, text: `m_${id}: status ${memory.status}` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'claim') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const memoryDb = openMemory({ p });
    try {
      const result = claimMemory(memoryDb, id, {
        agentId: flags['agent-id'],
        ttlMinutes: flags['ttl-minutes'] !== undefined ? Number(flags['ttl-minutes']) : 15,
        actor: flags.actor,
      });
      const text = result.action === 'conflict'
        ? `m_${id}: claimed by ${result.owner} until ${new Date(result.claim.expires_at).toISOString()}`
        : `m_${id}: ${result.action} by ${result.claim.agent_id} until ${new Date(result.claim.expires_at).toISOString()}`;
      output(result, { json, text });
      return result.action === 'conflict' ? 2 : 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'release') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const memoryDb = openMemory({ p });
    try {
      const result = releaseMemory(memoryDb, id, {
        agentId: flags['agent-id'],
        force: flags.force === true,
        actor: flags.actor,
      });
      const text = result.action === 'conflict'
        ? `m_${id}: claimed by ${result.owner}`
        : `m_${id}: ${result.action}`;
      output(result, { json, text });
      return result.action === 'conflict' ? 2 : 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'feedback') {
    const id = parseId(positional[1]);
    if (!id) throw new Error('Need ID like m_12');
    const helpful = flags.wrong !== true;
    const memoryDb = openMemory({ p });
    try {
      const memory = feedbackMemory(memoryDb, id, { helpful });
      output(memory, { json, text: `m_${id}: conf ${Number(memory.confidence).toFixed(2)}, status ${memory.status}` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'history') {
    const query = positional.slice(1).join(' ').trim();
    const historyDb = openHistory({ readOnly: true, p });
    try {
      const project = flags.project ? requireProjectId(openMemory({ readOnly: true, p }), flags.project) : undefined;
      const result = historySearch(historyDb, {
        query,
        agent: flags.agent,
        project,
        role: flags.role,
        includeTool: flags['include-tool'] === true,
        days: numberFlag(flags, 'days'),
        limit: numberFlag(flags, 'limit'),
        maxTokens: numberFlag(flags, 'max-tokens'),
        brief: flags.brief === true,
      });
      output(result, { json, text: result.text });
      return 0;
    } finally {
      historyDb.close();
    }
  }

  if (command === 'session') {
    const historyDb = openHistory({ readOnly: true, p });
    try {
      const session = showSession(historyDb, positional[1]);
      if (!session) throw new Error(`Session not found: ${positional[1]}`);
      const text = [
        `${session.session.agent} ${session.session.id} ${session.session.started_at ? new Date(session.session.started_at).toISOString() : ''}`,
        session.session.title ?? '',
        '',
        ...session.turns.map((turn) => `[${turn.role}] ${truncate(turn.text, 400)}`),
      ].join('\n');
      output(session, { json, text });
      return 0;
    } finally {
      historyDb.close();
    }
  }

  if (command === 'ingest') {
    const all = flags.all === true || (!flags.opencode && !flags['claude-mem'] && !flags['claude-code'] && !flags.codex && !flags.pi);
    const memoryDb = openMemory({ p });
    const historyDb = openHistory({ p });
    try {
      const result = {};
      let failed = false;
      const dryRun = flags['dry-run'] === true;
      const sourceAgents = { opencode: 'opencode', claudeMem: 'claude-mem', claudeCode: 'claude-code', codex: 'codex', pi: 'pi' };
      const runSource = (key, fn) => {
        const agent = sourceAgents[key] ?? key;
        try {
          const value = fn();
          result[key] = value;
          if (value?.error || value?.status === 'error' || value?.status === 'unsupported'
            || (Array.isArray(value?.errors) && value.errors.length > 0)) {
            failed = true;
            if (!dryRun) {
              if (Array.isArray(value?.errors) && value.errors.length > 0) recordIngestFailure(historyDb, agent, value.errors);
              else recordIngestFailure(historyDb, agent, value?.error ?? value?.reason ?? 'import failed');
            }
          }
        } catch (error) {
          result[key] = { source: null, error: error.message };
          failed = true;
          if (!dryRun) recordIngestFailure(historyDb, agent, error.message);
        }
      };
      if (all || flags.opencode === true) runSource('opencode', () => ingestOpencode(historyDb, memoryDb, { file: flags.file, session: flags.session, dryRun }));
      if (all || flags['claude-mem'] === true) runSource('claudeMem', () => ingestClaudeMem(historyDb, memoryDb, { file: flags['claude-mem-file'], limit: flags.limit ? Number(flags.limit) : 0, dryRun }));
      if (all || flags['claude-code'] === true) runSource('claudeCode', () => ingestClaudeCode(historyDb, memoryDb, { file: flags.file, dryRun }));
      if (all || flags.codex === true) runSource('codex', () => ingestCodex(historyDb, memoryDb, { file: flags.codex === true ? flags.file : undefined, dryRun }));
      if (all || flags.pi === true) runSource('pi', () => ingestPi(historyDb, memoryDb, { file: flags.pi === true ? flags.file : undefined, dryRun }));
      const summariesConfig = configuredSummaries(p);
      if (summariesConfig.enabled) {
        result.summaries = summarizeSessions(historyDb, {
          config: summariesConfig,
          privatePatterns: configuredPrivatePatterns(p),
          dryRun,
        });
      }
      output(result, {
        json,
        text: Object.entries(result).map(([key, value]) => {
          if (value.error) return `${key}: error (${value.error})\n${JSON.stringify(value)}`;
          if (Array.isArray(value.errors) && value.errors.length) return `${key}: failed (${value.errors.length} errors)\n${JSON.stringify(value)}`;
          if (value.skipped) return `${key}: skipped (${value.reason})`;
          if (value.status === 'unsupported') return `${key}: unsupported (${value.reason ?? 'format'})`;
          return `${key}: ${JSON.stringify(value)}`;
        }).join('\n'),
      });
      return failed ? 1 : 0;
    } finally {
      memoryDb.close();
      historyDb.close();
    }
  }

  if (command === 'capture') {
    const result = captureMissingLogs({
      p,
      home: process.env.HOME || os.homedir(),
      cwd,
      dryRun: flags['dry-run'] === true,
    });
    output(result, { json, text: captureText(result) });
    return 0;
  }

  if (command === 'import') {
    const kind = positional[1] ?? 'markdown';
    if (kind === 'claude-mem') {
      const dryRun = flags['dry-run'] === true || flags.apply !== true;
      let backup = null;
      if (!dryRun) backup = backupDatabases(p, { dryRun: false });
      const memoryDb = openMemory({ p, readOnly: dryRun });
      const historyDb = openHistory({ p, readOnly: dryRun });
      try {
        const report = migrateClaudeMem(historyDb, memoryDb, {
          file: flags.file ?? flags['claude-mem-file'] ?? null,
          limit: flags.limit ? Number(flags.limit) : 0,
          dryRun,
        });
        if (backup) report.backup = backup;
        const lines = [
          `claude-mem ${dryRun ? 'dry-run' : 'applied'}: ${report.source}${report.skipped ? ` (skipped: ${report.reason})` : ''}`,
          `Rows: observations ${report.counts.observations}, summaries ${report.counts.summaries}, prompts ${report.counts.prompts}`,
          `Existing turns: ${report.counts.existingTurns}, will remap: ${report.counts.remapTurns}, missing: ${report.counts.missingTurns}`,
        ];
        if (report.map.length) {
          lines.push('Map:');
          for (const entry of report.map) {
            const target = `${entry.legacy ? 'legacy' : entry.action} ${entry.projectId} (${entry.name})`;
            lines.push(`  ${entry.project}${entry.cwd ? ` [${entry.cwd}]` : ''} -> ${target} — obs ${entry.counts.observations}, sum ${entry.counts.summaries}, prompts ${entry.counts.prompts}`);
          }
        }
        if (report.unresolved.length) lines.push(`Unresolved: ${report.unresolved.map((entry) => `${entry.project}${entry.cwd ? ` [${entry.cwd}]` : ''} -> ${entry.projectId}`).join('; ')}`);
        if (report.result) lines.push(`Applied: inserted observations ${report.result.observations}, summaries ${report.result.summaries}, prompts ${report.result.prompts}, remapped ${report.result.remapped}, sessions ${report.result.sessions}`);
        if (dryRun) lines.push('dry-run: nothing changed (use --apply).');
        output(report, { json, text: lines.join('\n') });
        return 0;
      } finally {
        memoryDb.close();
        historyDb.close();
      }
    }
    if (kind !== 'markdown') throw new Error(`Unknown format: ${kind}`);
    const files = positional.slice(2).length ? positional.slice(2) : defaultMarkdownFiles({ cwd });
    const memoryDb = openMemory({ p });
    try {
      const project = requireProjectId(memoryDb, flags.project);
      const result = importMarkdown(memoryDb, { files, projectId: project, dryRun: flags['dry-run'] === true });
      output(result, { json, text: `Imported: ${result.imported} of ${result.total}, skipped ${result.skipped}${result.dryRun ? ' (dry-run)' : ''}` });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'reflect') {
    if (flags['suggest-rules'] === true) {
      const memoryDb = openMemory({ p });
      try {
        const project = flags.project
          ? projectById(memoryDb, flags.project)
          : currentProject(memoryDb, { cwd, create: false });
        if (!project) throw new Error('Project not registered. Run inside a project or pass --project.');
        const quality = qualitySettings(project.path ?? null);
        const result = suggestRules(memoryDb, {
          project,
          pass: quality.pass,
          dryRun: flags['dry-run'] === true,
        });
        output(result, {
          json,
          text: `Lessons suggested: ${result.created}${result.relative ? ` → ${result.relative}` : ''}${result.dryRun ? ' (dry-run)' : ''}`,
        });
        return 0;
      } finally {
        memoryDb.close();
      }
    }
    const memoryDb = openMemory({ p });
    const historyDb = openHistory({ p });
    try {
      const result = reflect(memoryDb, historyDb, {
        dryRun: flags['dry-run'] === true,
        limit: flags.limit ? Number(flags.limit) : undefined,
        p,
      });
      output(result, { json, text: `Reviewed ${result.processed}, candidates created ${result.created}${result.dryRun ? ' (dry-run)' : ''}` });
      return 0;
    } finally {
      memoryDb.close();
      historyDb.close();
    }
  }

  if (command === 'retro') {
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const result = retro(memoryDb, project);
      const lines = [
        `Retro ${result.project}: tasks ${result.tasks}`,
        `Gated tasks: ${result.gatedTasks}, ungated/legacy: ${result.ungatedTasks}`,
        `TDD adherence: ${result.tdd.adherence === null ? '—' : `${Math.round(result.tdd.adherence * 100)}%`} (${result.tdd.adherent}/${result.tdd.required}, min ${Math.round(result.tdd.min_adherence * 100)}%)`,
        `Average score: ${result.average_score ?? '—'}`,
        `Rework: ${result.rework.count} reopened, ${result.rework.not_done.length} not_done`,
        `Blocked reasons: ${result.blockedReasons.length ? result.blockedReasons.map((item) => `${item.reason} x${item.count}`).join('; ') : '—'}`,
        ...(result.warning ? [`Warning: ${result.warning}`] : []),
        'Improvements:',
        ...result.improvements.map((item) => `- ${item}`),
      ];
      output(result, { json, text: lines.join('\n') });
      return 0;
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'maintain') {
    const memoryDb = openMemory({ p });
    const historyDb = openHistory({ p });
    try {
      const result = maintain(memoryDb, historyDb, {
        dryRun: flags['dry-run'] === true,
        vacuum: flags.vacuum === true,
        archiveAutoProposed: flags['archive-auto-proposed'] === true,
        proposedOlderDays: flags['proposed-older-days'] ? Number(flags['proposed-older-days']) : 0,
        p,
      });
      output(result, {
        json,
        text: `Dedup ${result.deduped}, decay ${result.decayed}, stale ${result.stale}, archived ${result.archived}, auto-proposed ${result.proposedArchived}${result.dryRun ? ' (dry-run)' : ''}`,
      });
      return 0;
    } finally {
      memoryDb.close();
      historyDb.close();
    }
  }

  if (command === 'skills') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'list' || action === 'active' || action === 'draft') {
        const rows = action === 'list'
          ? listSkillsWithCategory(memoryDb, { category: flags.category ?? null })
          : listSkillsWithCategory(memoryDb, { status: action === 'draft' ? 'draft' : 'active' }).filter(() => true);
        output(rows, { json, text: rows.length ? rows.map(formatSkill).join('\n') : 'No skills.' });
        return 0;
      }
      if (action === 'categories') {
        const result = skillCategoriesView(memoryDb, { p });
        output(result, {
          json,
          text: [
            `Skills router: ${result.enabled ? 'on' : 'off'} (${result.router})`,
            ...result.categories.map((category) => `${category.id}: ${category.count} — ${category.description}`),
          ].join('\n'),
        });
        return 0;
      }
      if (action === 'category') {
        const name = positional[2] ?? flags.name;
        const category = positional[3] ?? flags.category;
        if (!name || !category) throw new Error('Usage: aks skills category <name> <category-id>');
        const result = setSkillCategory(memoryDb, name, category);
        output(result, { json, text: `${result.name}: ${result.category}` });
        return 0;
      }
      if (action === 'router') {
        const sub = positional[2] ?? 'status';
        if (!['status', 'on', 'off'].includes(sub)) throw new Error('Usage: aks skills router [status|on|off] [--agent bb]');
        if (sub === 'status') {
          const result = skillCategoriesView(memoryDb, { p });
          output(result, {
            json,
            text: `Skills router: ${result.enabled ? 'on' : 'off'} (${result.router})\n` + result.categories.filter((c) => c.count).map((c) => `${c.id}: ${c.count}`).join(', '),
          });
          return 0;
        }
        const config = loadConfig(p);
        const defs = agentDefinitions();
        const extra = String(flags.agent ?? '').split(',').map((name) => name.trim()).filter(Boolean);
        const names = [...new Set([...(config.agents ?? []), ...extra])];
        const targets = names.map((agent) => defs[agent]).filter(Boolean).flatMap((agent) => agent.skills);
        const report = applySkillsRouter(memoryDb, p, targets, { enabled: sub === 'on', dryRun: flags['dry-run'] === true });
        output(report, {
          json,
          text: `Skills router: ${report.enabled ? 'on' : 'off'} (${report.router}); linked changes: ${report.linked.length}`,
        });
        return 0;
      }
      if (action === 'search') {
        const query = positional.slice(2).join(' ');
        const local = searchSkills(query, { cwd }).map((s) => `[local] ${s.name} — ${s.description}`);
        let external = [];
        if (!flags.offline) {
          const found = officialSkillsSearch(query, { offline: flags.offline === true });
          if (found.output) external = found.output.split('\n').filter(Boolean).slice(0, 20).map((line) => `[skills.sh] ${line.trim()}`);
        }
        const lines = [...local, ...external];
        output({ local: searchSkills(query, { cwd }), external }, { json, text: lines.length ? lines.join('\n') : 'Nothing found.' });
        return 0;
      }
      if (action === 'sync') {
        const config = loadConfig(p);
        const defs = agentDefinitions();
        const report = syncSkills(memoryDb, p, {
          dryRun: flags['dry-run'] === true,
          offline: flags.offline === true,
          update: flags.update === true,
          force: flags.force === true,
          manifest: flags.manifest ?? null,
        });
        if (!flags['dry-run'] && flags.offline !== true) {
          const extra = String(flags.agent ?? '').split(',').map((name) => name.trim()).filter(Boolean);
          const names = [...new Set([...(config.agents ?? []), ...extra])];
          const targets = names.map((agent) => defs[agent]).filter(Boolean).flatMap((agent) => agent.skills);
          report.linked = targets.flatMap((dir) => linkSkillsToAgents(memoryDb, p, [{ path: dir }], { dryRun: flags['dry-run'] === true }));
        }
        const lines = [];
        if (report.installed.length) lines.push(`Installed: ${report.installed.map((s) => s.name).join(', ')}`);
        if (report.updated.length) lines.push(`Updated: ${report.updated.map((s) => s.name).join(', ')}`);
        if (report.kept.length) lines.push(`Actual: ${report.kept.length}`);
        if (report.conflicts.length) lines.push(`Conflicts: ${report.conflicts.map((c) => `${c.name} (${c.reason})`).join(', ')}`);
        if (report.skipped.length) lines.push(`Skipped: ${report.skipped.map((s) => `${s.source}: ${s.reason}`).join(', ')}`);
        if (report.errors.length) lines.push(`Errors: ${report.errors.join('; ')}`);
        if (report.sources.some((s) => s.status === 'would-clone')) lines.push(`Sources to load: ${report.sources.filter((s) => s.status === 'would-clone').length}`);
        output(report, { json, text: lines.length ? lines.join('\n') : `Skills are up to date. Sources: ${report.sources.map((s) => s.name).join(', ')}` });
        return report.ok ? 0 : 1;
      }
      if (action === 'sources') {
        const report = listSkillSources(p, { manifest: flags.manifest ?? null });
        const lines = report.sources.map((source) => {
          const lock = source.commit ? ` @${source.commit.slice(0, 10)}` : '';
          const skills = source.skills?.length ? ` [${source.skills.join(', ')}]` : '';
          return `${source.name} (${source.origin}${lock})${skills || ''} — ${source.url ?? '(internal)'}`;
        });
        output(report, { json, text: lines.length ? lines.join('\n') : 'Skill sources are not configured.' });
        return 0;
      }
      if (action === 'learn') {
        let body = flags.body ?? '';
        if (!body && flags.file && String(flags.file) !== '-') body = fs.readFileSync(String(flags.file), 'utf8');
        if (!body) body = readStdin();
        if (!body) throw new Error('Need skill text: --file <path> or stdin.');
        const draft = flags.draft === undefined ? flags.active !== true : String(flags.draft) !== 'false';
        const result = learnSkill(memoryDb, p, {
          name: flags.name ?? positional.slice(2).join(' '),
          description: flags.description ?? '',
          body,
          draft,
          source: flags.source,
        });
        output(result, {
          json,
          text: result.errors.length
            ? `Draft not created:\n- ${result.errors.join('\n- ')}`
            : `Skill ${result.name}: ${result.errors.length ? 'error' : result.existed ? 'updated' : 'created'} (${result.status})\n${result.path}`,
        });
        return result.errors.length ? 1 : 0;
      }
      if (action === 'promote' || action === 'archive') {
        const name = slugify(positional[2]);
        const moved = moveSkill(memoryDb, p, name, action === 'promote' ? 'active' : 'archived', { dryRun: flags['dry-run'] === true });
        if (moved.error) throw new Error(`${name}: ${moved.error}`);
        if (action === 'promote' && flags['dry-run'] !== true) {
          const config = loadConfig(p);
          const defs = agentDefinitions();
          const extra = String(flags.agent ?? '').split(',').map((name) => name.trim()).filter(Boolean);
          const names = [...new Set([...(config.agents ?? []), ...extra])];
          const targets = names.map((agent) => defs[agent]).filter(Boolean).flatMap((agent) => agent.skills);
          linkSkillsToAgents(memoryDb, p, targets.map((dir) => ({ path: dir })));
        }
        output(moved, { json, text: `${name}: ${action === 'promote' ? 'activated' : 'archived'}` });
        return 0;
      }
      if (action === 'audit') {
        const target = positional[2];
        if (target) {
          const file = fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() ? path.join(target, 'SKILL.md') : target;
          const report = auditSkill(file);
          output(report, { json, text: report.errors.length ? `${file}:\n- ${report.errors.join('\n- ')}` : `${file}: ok (${report.files} files, scripts ${report.scripts.length})` });
          return report.errors.length ? 1 : 0;
        }
        const rows = listSkills(memoryDb);
        const reports = rows.filter((row) => fs.existsSync(row.path)).map((row) => ({ name: row.name, ...auditSkill(row.path) }));
        const bad = reports.filter((r) => r.errors?.length);
        output(reports, { json, text: bad.length ? bad.map((r) => `${r.name}: ${r.errors.join('; ')}`).join('\n') : `Checked ${reports.length}, no problems.` });
        return bad.length ? 1 : 0;
      }
      if (action === 'curate') {
        const historyDb = openHistory({ p });
        try {
          const report = curateSkills(memoryDb, { dryRun: flags['dry-run'] === true });
          const maintenance = maintain(memoryDb, historyDb, { dryRun: flags['dry-run'] === true, vacuum: false, p });
          output({ ...report, maintain: maintenance }, { json, text: `Curator: skills archived ${report.archived.length}, memory ${JSON.stringify(report.archived.map((s) => s.name))}, maintenance archived ${maintenance.archived}${report.dryRun ? ' (dry-run)' : ''}` });
          return 0;
        } finally {
          historyDb.close();
        }
      }
      throw new Error(`Unknown skills command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'project') {
    const action = positional[1] ?? 'current';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'init') {
        const memoryDb = openMemory({ p });
        try {
          const result = projectInit(memoryDb, {
            cwd,
            name: flags.name,
            code: flags.code,
            force: flags.force === true,
            dryRun: flags['dry-run'] === true,
            upgrade: flags.upgrade === true,
            skills: flags.skills === undefined ? null : flags.skills,
            migrateDocs: flags['migrate-docs'] === undefined ? 'ask' : flags['migrate-docs'],
          });
          if (result.migrateDocsRequired && !result.dryRun && process.stdout.isTTY) {
            const answer = await askMigrateDocs(result.docs);
            const second = projectInit(memoryDb, {
              cwd,
              name: flags.name,
              code: flags.code,
              force: flags.force === true,
              dryRun: flags['dry-run'] === true,
              upgrade: flags.upgrade === true,
              skills: flags.skills === undefined ? null : flags.skills,
              migrateDocs: answer,
            });
            output(second, { json, text: runProjectInitText(second) });
            return second.ok ? 0 : 1;
          }
          if (!result.dryRun) {
            const synced = syncTasksFile(memoryDb, result.project);
            if (synced.action !== 'kept') result.report.push({ file: synced.file, action: synced.action });
          }
          output(result, { json, text: runProjectInitText(result) });
          return result.ok ? 0 : 1;
        } finally {
          memoryDb.close();
        }
      }
      if (action === 'skills') {
        const sub = positional[2] ?? 'list';
        const resolve = () => {
          const found = flags.project ? projectById(memoryDb, flags.project) : currentProject(memoryDb, { cwd, create: false });
          if (!found) throw new Error('Project not registered. First: aks project init --code ABC');
          return found;
        };
        if (sub === 'list') {
          const project = resolve();
          const result = projectSkillsList(memoryDb, project, { all: flags.all === true, p });
          const lines = [
            `Project ${project.code ?? '---'} skills (${result.effective.length} effective, ${result.conflicts.length} conflicts):`,
            ...(result.project.length ? result.project.map((row) => `  [project:${row.status}] ${row.name} — ${truncate(row.description ?? '', 100)}`) : ['  [project] none']),
            ...(result.global.length ? result.global.map((row) => `  [global:${row.status}] ${row.name} — ${truncate(row.description ?? '', 100)}`) : ['  [global] none']),
          ];
          if (result.conflicts.length) lines.push(`Conflicts: ${result.conflicts.map((item) => item.name).join(', ')}`);
          output(result, { json, text: lines.join('\n') });
          return 0;
        }
        if (sub === 'show' || sub === 'get') {
          const project = resolve();
          const result = projectSkillGet(memoryDb, project, { name: flags.name ?? positional[3], p });
          output(result, { json, text: `${result.skill.scope}:${result.skill.name}\n\n${result.content}` });
          return 0;
        }
        if (sub === 'draft') {
          const project = resolve();
          let body = flags.body ?? '';
          if (!body && flags.file && String(flags.file) !== '-') body = fs.readFileSync(String(flags.file), 'utf8');
          if (!body) body = readStdin();
          const result = projectSkillDraft(memoryDb, project, {
            name: flags.name ?? positional[3],
            description: flags.description ?? '',
            body,
            source: flags.source ?? 'cli',
            p,
          });
          output(result, {
            json,
            text: `Project skill ${result.skill.name}: draft ${result.existed ? 'updated' : 'created'}\n${result.skill.path}`,
          });
          return 0;
        }
        if (sub === 'promote' || sub === 'archive') {
          const project = resolve();
          const skill = projectSkillTransition(memoryDb, project, {
            name: flags.name ?? positional[3],
            action: sub,
            p,
          });
          output({ skill }, { json, text: `${skill.name}: ${sub === 'promote' ? 'active' : 'archived'}` });
          return 0;
        }
        if (sub === 'sync') {
          const project = resolve();
          const result = syncProjectSkills(memoryDb, project, { p });
          const lines = [
            `Project skill sync ${result.dir}: registered ${result.registered.length}, updated ${result.updated.length}, removed ${result.removed.length}, removed symlinks ${result.removedSymlinks.length}`,
          ];
          output(result, { json, text: lines.join('\n') });
          return 0;
        }
        if (sub === 'link') {
          const result = projectLinkSkills(memoryDb, {
            cwd,
            project: flags.project,
            names: positional.slice(3),
            dryRun: flags['dry-run'] === true,
          });
          const lines = [`Project ${result.project.code ?? '---'}: ${result.note}`];
          if (result.missing.length) lines.push(`Not in active skills: ${result.missing.join(', ')}`);
          if (result.synced?.removedSymlinks?.length) lines.push(`Removed symlinks: ${result.synced.removedSymlinks.join(', ')}`);
          output(result, { json, text: lines.join('\n') });
          return result.missing.length ? 1 : 0;
        }
        throw new Error(`Unknown project skills command: ${sub}. Available: list, show, draft, promote, archive, sync`);
      }
      if (action === 'prune-legacy') {
        const dryRun = flags['dry-run'] === true || flags.apply !== true;
        const historyDb = openHistory({ p, readOnly: true });
        try {
          const result = pruneLegacyProjects(memoryDb, { historyDb, dryRun });
          const lines = [
            `legacy projects ${dryRun ? 'dry-run' : 'applied'}: scanned ${result.counts.scanned}, empty ${result.counts.empty}, remaining ${result.counts.remaining}`,
          ];
          const archived = dryRun ? result.wouldArchive : result.archived;
          if (archived.length) lines.push(`${dryRun ? 'Would archive' : 'Archived'}: ${archived.map((item) => item.id).join(', ')}`);
          if (result.remaining.length) lines.push(`Remaining with data: ${result.remaining.map((item) => `${item.id}(tasks:${item.counts.tasks},memories:${item.counts.memories},turns:${item.counts.turns})`).join(', ')}`);
          if (dryRun) lines.push('dry-run: nothing changed (use --apply).');
          output(result, { json, text: lines.join('\n') });
          return 0;
        } finally {
          historyDb.close();
        }
      }
      if (action === 'prune-noise') {
        const dryRun = flags['dry-run'] === true || flags.apply !== true;
        const result = pruneNoiseProjects(memoryDb, { dryRun, cwd });
        const listed = dryRun ? result.wouldArchive : result.archived;
        const lines = [
          `noise projects ${dryRun ? 'dry-run' : 'applied'}: scanned ${result.counts.scanned}, archived ${result.counts.archived}, kept ${result.counts.kept}`,
        ];
        if (listed.length) lines.push(`${dryRun ? 'Would archive' : 'Archived'}: ${listed.map((item) => `${item.id}(${item.name})`).join(', ')}`);
        if (dryRun) lines.push('dry-run: nothing changed (use --apply).');
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'merge') {
        if (!flags.from || !flags.to) throw new Error('Need --from <id|code|path> and --to <id|code|path> for project merge');
        const dryRun = flags['dry-run'] === true || flags.apply !== true;
        const historyDb = openHistory({ p, readOnly: dryRun });
        try {
          const result = mergeProjects(memoryDb, { from: flags.from, to: flags.to, historyDb, dryRun });
          if (result.applied) {
            for (const id of [result.to, result.from]) {
              const row = projectById(memoryDb, id);
              if (row?.path) syncTasksFile(memoryDb, row);
            }
          }
          const counts = `memories ${result.counts.memories}, tasks ${result.counts.tasks}, project skills ${result.counts.projectSkills}, turns ${result.counts.turns}, bindings ${result.counts.bindings}`;
          const lines = [result.dryRun
            ? `Dry run: merge ${result.from} (${result.names.from}) → ${result.to} (${result.names.to}): ${counts}`
            : `Merged ${result.from} (${result.names.from}) → ${result.to} (${result.names.to}): ${counts}`];
          if (result.conflicts.length) lines.push(`Conflicts: ${result.conflicts.map((item) => item.taskId ?? item.name ?? item.type).join(', ')}`);
          if (result.warnings.length) lines.push(`Warnings: ${result.warnings.map((item) => item.taskId ?? item.name ?? item.type).join(', ')}`);
          if (result.dryRun) lines.push('dry-run: nothing changed (use --apply).');
          output(result, { json, text: lines.join('\n') });
          return result.conflicts.length ? 1 : 0;
        } finally {
          historyDb.close();
        }
      }
      if (action === 'unarchive') {
        const target = flags.project ?? positional[2];
        if (!target) throw new Error('Need a project: aks project unarchive <id|code>');
        const result = unarchiveProject(memoryDb, target);
        output(result, { json, text: `Unarchived ${result.code ?? result.id} (${result.name})` });
        return 0;
      }
      if (action === 'numbering') {
        const isSet = positional[2] === 'set';
        const target = flags.project ?? (isSet ? undefined : positional[2]);
        const project = target ? projectById(memoryDb, target) : currentProject(memoryDb, { cwd, create: false });
        if (!project) throw new Error('Project not found. Use --project or run in a registered project directory.');
        const result = isSet ? setProjectNumbering(memoryDb, project, flags.start) : projectNumbering(memoryDb, project);
        output(result, {
          json,
          text: [
            `${result.project}: next ${result.next_number}, last issued ${result.last_issued ?? '—'}, highest task ${result.max_task_number}`,
            ...(isSet ? [`next task will be ${result.project}-${result.next_number}`] : []),
          ].join('\n'),
        });
        return 0;
      }
      if (action === 'list') {
        const rows = listProjects(memoryDb, { all: flags.all === true });        output(rows, { json, text: rows.length ? rows.map((row) => `${formatProject(row)}${row.archived_at ? '  [archived]' : ''}`).join('\n') : 'No projects.' });
        return 0;
      }
      if (action === 'current') {
        const project = currentProject(memoryDb, { cwd, create: false });
        output(project, { json, text: project ? formatProject(project) : 'Current directory is not registered: aks project init --code ABC' });
        return 0;
      }
      if (action === 'info' || action === 'status') {
        const target = flags.project ?? positional[2];
        const project = target ? projectById(memoryDb, target) : currentProject(memoryDb, { cwd, create: false });
        if (!project) throw new Error('Project not found.');
        const summary = projectDetailedStatus(memoryDb, project, { quality: qualitySettings(project.path ?? null) });
        const tasks = summary.tasks.total
          ? `${summary.tasks.total} (${Object.entries(summary.tasks.byStatus).map(([status, count]) => `${TASK_STATUSES[status] ?? status}:${count}`).join(', ')})`
          : '0';
        const quality = summary.quality;
        const qualityLine = quality
          ? `${quality.exists ? quality.file : 'missing'}; level ${quality.level}, score ${quality.pass}/${quality.max}; gating ${quality.tdd?.configured && quality.dor?.configured && quality.dod?.configured && quality.tdd?.required !== false ? 'default' : 'off'}; missing: ${quality.missing?.length ? quality.missing.join(', ') : 'none'}`
          : '—';
        const bindings = summary.bindings.length
          ? summary.bindings.map((item) => `${item.serverId}/${item.externalProjectId}`).join(', ')
          : '—';
        const duplicates = summary.duplicates.length
          ? summary.duplicates.map((item) => `${item.id} (${item.match.join('+')})`).join(', ')
          : 'none';
        const text = [
          formatProject(summary),
          `Path: ${summary.path ?? '(no path)'}`,
          `Code: ${summary.code ?? '---'}`,
          `Remote: ${summary.remote ?? '—'}`,
          `Domains: ${summary.domains.join(', ') || '—'}`,
          `Quality: ${qualityLine}`,
          `Memory: ${JSON.stringify(summary.memory)}`,
          `Tasks: ${tasks}`,
          `Bindings: ${bindings}`,
          `Duplicates: ${duplicates}`,
        ].join('\n');
        output(summary, { json, text });
        return 0;
      }
      if (action === 'rebind') {
        if (!flags.server) throw new Error('Need --server <id> for project rebind');
        if (!flags.external) throw new Error('Need --external <id> for project rebind');
        if (!flags.to) throw new Error('Need --to <aksProjectId|code|path> for project rebind');
        let target = projectById(memoryDb, flags.to);
        if (!target) target = findProjectByNormalizedPath(memoryDb, flags.to);
        if (!target) throw new Error(`Project not found: ${flags.to}`);
        const result = rebindIntegrationProject(memoryDb, {
          serverId: String(flags.server),
          externalProjectId: String(flags.external),
          targetProjectId: target.id,
          mergeFrom: flags.from ?? null,
          dryRun: flags['dry-run'] === true,
          actor: 'cli',
        });
        const counts = `memories ${result.counts.memories}, tasks ${result.counts.tasks}`;
        const lines = [result.dryRun
          ? `Dry run: rebind ${result.serverId}/${result.externalProjectId} ${result.from} → ${result.to} (${counts})`
          : `Rebound ${result.serverId}/${result.externalProjectId}: ${result.from} → ${result.to} (${counts})`];
        if (result.conflicts?.length) lines.push(`Conflicts: ${result.conflicts.map((item) => `${item.taskId}:${item.type}`).join(', ')}`);
        if (result.alreadyTarget) lines.push('Binding already points to the target project.');
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'quality') {
        const project = flags.project ? projectById(memoryDb, flags.project) : currentProject(memoryDb, { cwd, create: false });
        const root = project?.path ?? normalizePath(cwd);
        if (flags.upgrade === true) {
          const result = upgradeQualityFile(root, { dryRun: flags['dry-run'] === true });
          const text = `${result.action}: ${result.file}${result.added.length ? ` (added: ${result.added.join(', ')})` : ''}${result.backup ? `\nbackup: ${result.backup}` : ''}${result.dryRun ? '\ndry-run: files not changed.' : ''}`;
          output(result, { json, text });
          return 0;
        }
        const quality = qualitySettings(root);
        const text = [
          `Quality file: ${quality.exists ? quality.file : 'missing'}`,
          `Level: ${quality.level}, score: ${quality.pass}/${quality.max}`,
          `Default gating: ${quality.tdd?.configured && quality.dor?.configured && quality.dod?.configured && quality.tdd?.required !== false ? 'on' : 'off'}`,
          `Missing sections: ${quality.missing?.length ? quality.missing.join(', ') : 'none'}`,
        ].join('\n');
        output(quality, { json, text });
        return 0;
      }
      throw new Error(`Unknown project command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'task') {
    const action = positional[1] ?? 'list';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const sync = () => {
        const result = syncTasksFile(memoryDb, project, { dryRun: flags['dry-run'] === true });
        return result.action === 'kept' ? null : result;
      };
      if (action === 'comment' || action === 'artifact') {
        const sub = positional[2];
        const label = action === 'comment' ? 'Comment' : 'Artifact';
        if (!['add', 'list', 'update', 'delete'].includes(sub)) {
          throw new Error(`Unknown task ${action} command: ${sub ?? '(missing)'}`);
        }
        const readFlag = (name) => {
          const value = flags[name];
          if (value === true) throw new Error(`Need --${name} <value>`);
          return value;
        };
        const requireYes = () => {
          if (flags.yes !== true) throw new Error(`Refusing to delete ${action} without --yes`);
        };
        const parseMetadataFlag = () => {
          const raw = readFlag('metadata');
          if (raw === undefined) return undefined;
          try {
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
            return parsed;
          } catch {
            throw new Error('Artifact metadata must be valid JSON object');
          }
        };
        if (sub === 'add' || sub === 'list') {
          const taskId = positional[3] ?? flags.task;
          if (action === 'comment') {
            if (sub === 'list') {
              const rows = listTaskComments(memoryDb, { project, taskId });
              const text = rows.length
                ? rows.map((row) => `${row.id}  ${row.author ?? '—'}  ${row.source}${row.external_id ? `#${row.external_id}` : ''}  ${truncate(row.body.replace(/\s+/g, ' '), 160)}`).join('\n')
                : 'No comments.';
              output(rows, { json, text });
              return 0;
            }
            const comment = addTaskComment(memoryDb, {
              project,
              taskId,
              body: readFlag('body'),
              author: readFlag('author'),
              source: readFlag('source'),
              externalId: readFlag('external-id'),
              sourceRef: readFlag('source-ref'),
            });
            output(comment, { json, text: `Comment ${comment.id} added to ${comment.task_id}` });
            return 0;
          }
          if (sub === 'list') {
            const rows = listTaskArtifacts(memoryDb, { project, taskId });
            const text = rows.length
              ? rows.map((row) => {
                const where = row.path ?? row.url ?? '—';
                const digest = row.sha256 ? ` sha256=${row.sha256.slice(0, 12)} size=${row.size}` : '';
                return `${row.id}  ${row.name}${row.kind ? ` [${row.kind}]` : ''}  ${where}${digest}`;
              }).join('\n')
              : 'No artifacts.';
            output(rows, { json, text });
            return 0;
          }
          const artifact = addTaskArtifact(memoryDb, {
            project,
            taskId,
            name: readFlag('name'),
            kind: readFlag('kind'),
            path: readFlag('path'),
            url: readFlag('url'),
            metadata: parseMetadataFlag(),
            source: readFlag('source'),
            externalId: readFlag('external-id'),
            sha256: readFlag('sha256'),
            size: readFlag('size'),
          });
          const where = artifact.path ?? artifact.url ?? '';
          output(artifact, { json, text: `Artifact ${artifact.id} added to ${artifact.task_id}: ${artifact.name}${where ? ` (${where})` : ''}` });
          return 0;
        }
        if (sub === 'update') {
          const id = positional[3] ?? flags.id;
          const taskId = flags.task;
          if (action === 'comment') {
            const comment = updateTaskComment(memoryDb, {
              project,
              id,
              taskId,
              body: readFlag('body'),
              author: readFlag('author'),
            });
            output(comment, { json, text: `Comment ${comment.id} updated` });
            return 0;
          }
          const artifact = updateTaskArtifact(memoryDb, {
            project,
            id,
            taskId,
            name: readFlag('name'),
            kind: readFlag('kind'),
            path: readFlag('path'),
            url: readFlag('url'),
            metadata: parseMetadataFlag(),
          });
          output(artifact, { json, text: `Artifact ${artifact.id} updated` });
          return 0;
        }
        requireYes();
        const id = positional[3] ?? flags.id;
        const taskId = flags.task;
        const removed = action === 'comment'
          ? deleteTaskComment(memoryDb, { project, id, taskId })
          : deleteTaskArtifact(memoryDb, { project, id, taskId });
        output(removed, { json, text: `${label} ${removed.id} deleted from ${removed.task_id}` });
        return 0;
      }
      if (action === 'start') {
        let taskId = flags.task ?? null;
        let description = flags.description ?? null;
        if (!taskId && /^[A-Za-z]{3}-\d+$/.test(String(positional[2] ?? '')) && positional.length === 3) {
          taskId = positional[2];
        } else if (!description) {
          description = positional.slice(2).join(' ') || null;
        }
        const tags = [flags.tag, flags.tags, flags.kind].filter(Boolean).join(',');
        let requireFailingTest;
        if (flags['require-failing-test'] !== undefined) {
          const raw = flags['require-failing-test'];
          if (raw === true || raw === 'true' || raw === '1') requireFailingTest = true;
          else if (raw === 'false' || raw === '0') requireFailingTest = false;
          else throw new Error('--require-failing-test must be boolean');
        }
        let requireDor;
        if (flags['require-dor'] !== undefined) {
          const raw = flags['require-dor'];
          if (raw === true || raw === 'true' || raw === '1') requireDor = true;
          else if (raw === 'false' || raw === '0') requireDor = false;
        }
        const role = flags.role === undefined ? null : (flags.role === true ? null : String(flags.role));
        const assignee = flags.assignee === undefined ? null : (flags.assignee === true ? null : String(flags.assignee));
        const kind = flags.kind === undefined ? null : (flags.kind === true ? null : String(flags.kind));
        const started = startTask(memoryDb, {
          project, description, tags, taskId, requireFailingTest, requireDor, role, assignee, kind,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        const task = getTask(memoryDb, project, started.id);
        const synced = sync();
        output({ task, tasksFile: synced }, { json, text: `Task created ${task.id}: ${task.description} (${TASK_STATUSES[task.status]})${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'assign') {
        const taskId = positional[2] ?? flags.task;
        if (flags.role === undefined && flags.assignee === undefined) throw new Error('Need --role or --assignee for task assign');
        if (flags.role === true || flags.assignee === true) throw new Error('Specify values: --role <role> --assignee <agent>');
        const task = taskAssign(memoryDb, {
          project,
          taskId,
          role: flags.role,
          assignee: flags.assignee,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        const synced = sync();
        output({ task: getTask(memoryDb, project, task.id), tasksFile: synced }, { json, text: `${task.id}: role ${task.role ?? '—'}, assignee ${task.assignee ?? '—'}${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'list') {
        const rows = listTasks(memoryDb, project, { status: flags.status ?? null });
        output(rows, { json, text: rows.length ? rows.map(formatTask).join('\n') : 'No tasks.' });
        return 0;
      }
      if (action === 'show') {
        const task = getTask(memoryDb, project, positional[2] ?? flags.task);
        const lines = [formatTask(task), `Created: ${new Date(task.created_at).toISOString()}`, `Updated: ${new Date(task.updated_at).toISOString()}`];
        if (task.role || task.assignee || task.kind) lines.push(`Role: ${task.role ?? '—'}, assignee: ${task.assignee ?? '—'}, kind: ${task.kind ?? '—'}`);
        if (task.tags.length) lines.push(`Tags: ${task.tags.join(', ')}`);
        if (Object.values(task.dor).some(Boolean)) lines.push(`DoR: ${JSON.stringify(task.dor)}`);
        lines.push(`TDD: failing_test_exists=${task.tdd.failing_test_exists}, tests_pass=${task.tdd.tests_pass}, mutation_score=${task.tdd.mutation_score ?? '—'}, repair_attempts=${task.tdd.repair_attempts}, penalty=${task.tdd.score_penalty}, verifier=${task.tdd.verifier?.status ?? '—'}`);
        if (task.tdd.tests?.length) lines.push(`Tests: ${task.tdd.tests.map((entry) => `${entry.name}[${entry.type}]=${entry.status}`).join(', ')}`);
        if (task.tdd.checks?.length) lines.push(`Checks: ${task.tdd.checks.map((entry) => `${entry.name}=${entry.status}`).join(', ')}`);
        if (task.report_path) lines.push(`Report: ${task.report_path}`);
        if (task.quality_level) lines.push(`quality-level: ${task.quality_level}`);
        if (task.score_breakdown) lines.push(`Criteria: ${task.score_breakdown}`);
        if (task.events.length) lines.push('', ...task.events.map((event) => `- ${event.action}${event.to_status ? ` → ${event.to_status}` : ''}${event.note ? ` (${event.note})` : ''}`));
        output(task, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'status') {
        const status = positional[3];
        if (!status) throw new Error(`Need status: ${Object.keys(TASK_STATUSES).join(', ')}`);
        const task = setTaskStatus(memoryDb, { project, taskId: positional[2] ?? flags.task, status, note: flags.note ?? null });
        const synced = sync();
        output({ task, tasksFile: synced }, { json, text: `${task.id}: ${TASK_STATUSES[task.status]}${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'done') {
        let score = null;
        if (flags.score !== undefined) {
          if (flags.score === true) throw new Error('Specify score: --score 0..10');
          score = Number(flags.score);
        }
        const report = flags.report === undefined ? null : (flags.report === true ? true : String(flags.report));
        const expectedRevision = flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined;
        const task = completeTask(memoryDb, {
          project,
          taskId: positional[2] ?? flags.task,
          score,
          report,
          breakdown: flags.breakdown ?? null,
          operationId: flags['operation-id'] ?? null,
          expectedRevision,
        });
        const synced = sync();
        const extra = task.score === null ? '' : `, score ${task.score}/10`;
        output({ task, tasksFile: synced }, { json, text: `${task.id}: ${TASK_STATUSES[task.status]}${extra}${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'reopen') {
        const task = reopenTask(memoryDb, {
          project,
          taskId: positional[2] ?? flags.task,
          note: flags.note ?? null,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        const synced = sync();
        output({ task, tasksFile: synced }, { json, text: `${task.id}: again ${TASK_STATUSES[task.status]}${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'unblock') {
        const task = unblockTask(memoryDb, {
          project,
          taskId: flags.task ?? positional[2],
          note: flags.note ?? null,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        const synced = sync();
        output({ task, tasksFile: synced }, { json, text: `${task.id}: ${TASK_STATUSES[task.status]}${synced ? `\n${synced.action}: ${synced.file}` : ''}` });
        return 0;
      }
      if (action === 'set-dor') {
        const taskId = flags.task ?? positional[2];
        const field = flags.field ?? positional[3];
        const value = flags.value ?? positional.slice(4).join(' ');
        const task = setTaskDor(memoryDb, {
          project,
          taskId,
          field,
          value,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output({ task: getTask(memoryDb, project, task.id) }, { json, text: `DoR ${field}: set for ${task.id}` });
        return 0;
      }
      if (action === 'verify') {
        const taskId = flags.task ?? positional[2];
        const expectedRevision = flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined;
        const agentId = flags['agent-id'] ?? flags.agent ?? null;
        const result = verifyTask(memoryDb, {
          project,
          taskId,
          fail: flags.fail === true,
          note: flags.note ?? null,
          operationId: flags['operation-id'] ?? null,
          expectedRevision,
          role: flags.role ?? 'verifier',
          actor: flags.actor ?? agentId ?? 'verifier',
          agentId,
          humanApproval: flags['confirm-human'] === true,
        });
        output(result, { json, text: `${result.verification.role} ${result.verification.status}: ${result.task.id}` });
        return 0;
      }
      if (action === 'tdd-status') {
        const task = getTask(memoryDb, project, flags.task ?? positional[2]);
        output(task.tdd, { json, text: formatTddStatus(task.tdd) });
        return 0;
      }
      if (action === 'run') {
        const result = recordRun(memoryDb, {
          project,
          taskId: flags.task ?? positional[2],
          name: flags.name ?? flags.test ?? positional[3],
          kind: flags.kind ?? 'test',
          type: flags.type,
          command: flags.command,
          expect: flags.expect ?? 'pass',
          reason: flags.reason ?? null,
          timeoutMs: flags.timeout !== undefined ? Number(flags.timeout) : undefined,
          executor: flags.actor ?? flags['agent-id'] ?? process.env.AKS_ACTOR ?? 'cli',
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        const outcome = result.run.valid
          ? (result.run.expected === 'fail' ? 'RED' : 'GREEN')
          : 'INVALID';
        output(result, {
          json,
          text: `Run ${result.run.run_id}: ${outcome} (${result.run.kind} ${result.run.name}, exit ${result.run.exit_code ?? '—'}) for ${result.task.id}\noutput: ${result.run.output_path}`,
        });
        return 0;
      }
      if (action === 'report') {
        const result = createReport(memoryDb, {
          project,
          taskId: positional[2] ?? flags.task,
          force: flags.force === true,
          dryRun: flags['dry-run'] === true,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: `${result.action}: ${result.relative}${result.dryRun ? ' (dry-run)' : ''}` });
        return 0;
      }
      if (action === 'sync') {
        const result = syncTasksFile(memoryDb, project, { dryRun: flags['dry-run'] === true });
        output(result, { json, text: `${result.action}: ${result.file}` });
        return 0;
      }
      throw new Error(`Unknown task command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'test') {
    const action = positional[1] ?? 'status';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const taskId = flags.task ?? positional[2];
      if (action === 'record') {
        const result = recordTest(memoryDb, {
          project,
          taskId,
          name: flags.name ?? flags.test ?? positional[3],
          status: flags.status,
          type: flags.type,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: `Test ${result.test.name}[${result.test.type ?? 'unit'}]: ${result.test.status} recorded for ${result.task.id}` });
        return 0;
      }
      if (action === 'repair') {
        const result = recordRepair(memoryDb, {
          project,
          taskId,
          error: flags.error ?? null,
          limit: flags.limit ? Number(flags.limit) : undefined,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: result.message });
        return 0;
      }
      if (action === 'coverage') {
        const result = recordCoverage(memoryDb, {
          project,
          taskId,
          percent: flags.percent ?? flags.coverage,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: `Coverage ${result.coverage_percent}% recorded for ${result.task.id}` });
        return 0;
      }
      if (action === 'mutation') {
        const result = recordMutation(memoryDb, {
          project,
          taskId,
          score: flags.score,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: `Mutation score ${result.mutation_score} recorded for ${result.task.id}` });
        return 0;
      }
      if (action === 'status') {
        const task = getTask(memoryDb, project, taskId);
        output(task.tdd, { json, text: formatTddStatus(task.tdd) });
        return 0;
      }
      throw new Error(`Unknown test command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'check') {
    const action = positional[1] ?? 'status';
    const memoryDb = openMemory({ p });
    try {
      const project = taskProject(memoryDb, { cwd, project: flags.project });
      const taskId = flags.task ?? positional[2];
      if (action === 'record') {
        const result = recordCheck(memoryDb, {
          project,
          taskId,
          name: flags.name ?? flags.check ?? positional[3],
          status: flags.status,
          command: flags.command ?? null,
          output: flags.output ?? null,
          operationId: flags['operation-id'] ?? null,
          expectedRevision: flags['expected-revision'] !== undefined ? Number(flags['expected-revision']) : undefined,
        });
        output(result, { json, text: `Check ${result.check.name}: ${result.check.status} recorded for ${result.task.id}` });
        return 0;
      }
      if (action === 'status') {
        const task = getTask(memoryDb, project, taskId);
        const text = task.tdd.checks?.length
          ? task.tdd.checks.map((entry) => `${entry.name}: ${entry.status}${entry.command ? ` (${entry.command})` : ''}`).join('\n')
          : 'No checks recorded.';
        output(task.tdd, { json, text });
        return 0;
      }
      throw new Error(`Unknown check command: ${action}`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'tracker') {
    const action = positional[1] ?? 'status';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'add') {
        if (flags.token !== undefined || flags['api-token'] !== undefined) {
          throw new Error('Tokens are not accepted on the command line; use --secret-env <ENV>');
        }
        const providerInput = String(flags.provider ?? '').trim().toLowerCase();
        const required = ['provider', 'name', 'secret-env'];
        if (providerInput !== 'github') required.push('url');
        for (const requiredField of required) {
          if (flags[requiredField] === undefined || flags[requiredField] === true) {
            throw new Error(`Need --${requiredField} <value> for tracker add`);
          }
        }
        for (const optionalField of ['repository', 'owner', 'repo', 'app-id', 'installation-id', 'auth', 'email', 'url']) {
          if (flags[optionalField] === true) throw new Error(`Need --${optionalField} <value> for tracker add`);
        }
        const account = addTrackerAccount(memoryDb, {
          id: flags.name,
          name: flags.name,
          provider: flags.provider,
          baseUrl: flags.url,
          authKind: flags.auth ?? 'pat',
          secretRef: flags['secret-env'],
          email: flags.email ?? null,
          repository: flags.repository ?? null,
          owner: flags.owner ?? null,
          repo: flags.repo ?? null,
          appId: flags['app-id'] ?? null,
          installationId: flags['installation-id'] ?? null,
        });
        const view = publicTrackerAccount(account);
        output(view, { json, text: `Tracker ${view.id} added: ${view.provider} ${view.base_url} auth=${view.auth_kind} secret=${view.secret_ref}` });
        return 0;
      }
      if (action === 'list') {
        const rows = listTrackerAccounts(memoryDb);
        output(rows, { json, text: rows.length ? rows.map(formatTrackerAccount).join('\n') : 'No tracker accounts.' });
        return 0;
      }
      if (action === 'remove') {
        const id = positional[2] ?? flags.name;
        if (!id || id === true) throw new Error('Need a tracker account: aks tracker remove <id> [--yes]');
        if (flags.yes !== true) throw new Error(`Refusing to remove tracker account ${id} without --yes`);
        const result = removeTrackerAccount(memoryDb, id);
        output(result, { json, text: `Removed tracker account ${result.id}${result.bindings ? ` (${result.bindings} binding(s))` : ''}` });
        return 0;
      }
      if (action === 'read') {
        const [id, reference] = positional.slice(2);
        if (!id || !reference) throw new Error('Usage: aks tracker read <account> <issue-key|page-id>');
        const account = getTrackerAccount(memoryDb, id);
        if (!account) throw new Error(`Tracker account not found: ${id}`);
        const result = await readTrackerCloudObject(account, reference, { p });
        output(result, { json, text: result.item.summary ?? result.item.title });
        return 0;
      }
      if (action === 'test') {
        const id = positional[2] ?? flags.name;
        if (!id || id === true) throw new Error('Need a tracker account: aks tracker test <id>');
        const account = getTrackerAccount(memoryDb, id);
        if (!account) throw new Error(`Tracker account not found: ${id}`);
        const result = await verifyTrackerAccount(account, { p });
        const user = result.user?.displayName ?? result.user?.name ?? '—';
        output(result, { json, text: `Tracker ${id}: ok (${account.provider}, user ${user})` });
        return 0;
      }
      if (action === 'bind') {
        if (flags.tracker === undefined || flags.tracker === true) throw new Error('Need --tracker <id> for tracker bind');
        if (flags.external === undefined || flags.external === true) throw new Error('Need --external <PROJECT_KEY> for tracker bind');
        if (flags.import === true) throw new Error('Need --import off|backlog|active for tracker bind');
        const project = flags.project ? projectById(memoryDb, flags.project) : currentProject(memoryDb, { cwd, create: false });
        if (!project) throw new Error('Project not found. Use --project <CODE> or run in a registered project directory.');
        const result = bindTrackerProject(memoryDb, {
          trackerId: flags.tracker,
          project,
          externalProjectKey: flags.external,
          externalProjectId: flags['external-id'] ?? flags.external,
          direction: flags.direction ?? 'push',
          importPolicy: flags.import,
        });
        const lines = [`Bound ${result.binding.tracker_id}/${result.binding.external_project_key} to ${project.code} (direction ${result.binding.direction}, import ${result.binding.import})`];
        if (result.warning) lines.push(`Warning: ${result.warning}`);
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'status') {
        let project = null;
        if (flags.project !== undefined) {
          if (flags.project === true) throw new Error('Need --project <CODE> for tracker status');
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        }
        if (flags.task === true) throw new Error('Need --task <ID> for tracker status');
        const result = trackerStatus(memoryDb, { project, task: flags.task ?? null });
        const lines = [`Tracker accounts: ${result.accounts.length}`];
        if (!result.accounts.length) lines.push('  none');
        else for (const account of result.accounts) lines.push(`  ${formatTrackerAccount(account)}`);
        if (result.scope === 'task') {
          lines.push(`Task: ${result.task.id}  ${result.task.status}  ${result.task.description}`);
          lines.push(`Links: ${result.counts.links}`);
          if (!result.links.length) lines.push('  none');
          else for (const link of result.links) {
            lines.push(`  ${link.external_key}${link.external_url ? ` ${link.external_url}` : ''} state=${link.sync_state}${link.last_error ? ` error=${link.last_error}` : ''}`);
          }
          lines.push(`Outbox: ${formatOutboxCounts(result.counts.outbox)}`);
          if (!result.outbox.length) lines.push('  none');
          else for (const op of result.outbox) {
            lines.push(`  #${op.id} ${op.operation} ${op.status} attempts=${op.attempts}${op.last_error ? ` error=${op.last_error}` : ''}`);
          }
        } else {
          lines.push('Bindings:');
          if (!result.bindings.length) lines.push('  none');
          else for (const binding of result.bindings) {
            const lastSync = binding.last_sync_at ? new Date(binding.last_sync_at).toISOString() : '—';
            lines.push(`  ${binding.tracker_id}/${binding.external_project_key} -> ${binding.project} (${binding.direction}, ${binding.provider ?? '—'}) last_sync=${lastSync}${binding.last_error ? ` error=${binding.last_error}` : ''}`);
          }
          lines.push(`Links: ${result.counts.links}; outbox ${formatOutboxCounts(result.counts.outbox)}`);
          if (result.links.length) {
            lines.push('Links:');
            for (const link of result.links) {
              lines.push(`  ${link.task_id} -> ${link.external_key}${link.external_url ? ` ${link.external_url}` : ''} state=${link.sync_state}${link.last_error ? ` error=${link.last_error}` : ''}`);
            }
          }
        }
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'log') {
        if (flags.limit === true) throw new Error('Need --limit <N>');
        const limit = flags.limit === undefined ? 20 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
        const rows = trackerLog(memoryDb, { limit });
        const text = rows.length ? rows.map(formatTrackerEvent).join('\n') : 'No tracker events.';
        output(rows, { json, text });
        return 0;
      }
      if (action === 'retry') {
        const id = positional[2];
        if (!id) throw new Error('Need tracker outbox id: aks tracker retry <outbox-id>');
        const result = retryTrackerOutbox(memoryDb, id, { actor: 'cli' });
        output(result, {
          json,
          text: `Retried tracker outbox ${result.id}: ${result.previous_status} → pending (attempts reset to 0, available now)`,
        });
        return 0;
      }
      if (action === 'doctor') {
        let project = null;
        if (flags.project !== undefined) {
          if (flags.project === true) throw new Error('Need --project <CODE> for tracker doctor');
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        }
        const result = await trackerDoctor(memoryDb, { project, p });
        const lines = [
          `Tracker doctor${result.project?.code ? ` (${result.project.code})` : ''}: ${result.ok ? 'ok' : `${result.errors} problem(s)`}`,
          ...result.checks.map((check) => {
            const mark = check.status === 'ok' ? '✔' : (check.status === 'error' ? '✖' : '–');
            return `${mark} ${check.name}: ${check.detail}`;
          }),
        ];
        output(result, { json, text: lines.join('\n') });
        return result.ok ? 0 : 1;
      }
      if (action === 'sync') {
        const project = flags.project ? projectById(memoryDb, flags.project) : null;
        if (flags.project && !project) throw new Error(`Project not found: ${flags.project}`);
        if (flags.limit === true) throw new Error('Need --limit <N>');
        const limit = flags.limit === undefined ? 50 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
        const direction = flags.direction === undefined ? 'push' : String(flags.direction).trim().toLowerCase();
        if (!['push', 'pull', 'both'].includes(direction)) throw new Error('--direction must be one of push|pull|both');
        let jql = null;
        if (flags.jql !== undefined) {
          if (flags.jql === true) throw new Error('Need --jql <query>');
          jql = String(flags.jql);
        }
        let budgetMs;
        if (flags['budget-ms'] !== undefined) {
          if (flags['budget-ms'] === true) throw new Error('Need --budget-ms <MS>');
          budgetMs = Number(flags['budget-ms']);
          if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new Error('--budget-ms must be a positive number');
        }
        const offline = flags.offline === true || process.env.AKS_OFFLINE === '1' || process.env.AKS_OFFLINE === 'true';
        const dryRun = flags['dry-run'] === true;
        const wait = flags.wait === true;
        let drainedJobs = null;
        if (!dryRun && (flags.job !== undefined || flags['drain-jobs'] === true)) {
          if (flags.job !== undefined) {
            if (flags.job === true) throw new Error('Need --job <id>');
            const jobId = Number(flags.job);
            if (!Number.isInteger(jobId) || jobId < 1) throw new Error('--job must be a positive integer');
            const job = await runQueuedTrackerSyncJob(memoryDb, jobId, { p });
            output(job, { json, text: `Tracker sync job ${job.jobId}: ${job.status}` });
            return job.status === 'error' ? 1 : 0;
          }
          const drained = await runQueuedTrackerSyncJobs(memoryDb, { p });
          drainedJobs = drained.jobs;
          if (drained.jobs.some((job) => job.status === 'error') && flags.quiet !== true && !json) {
            for (const job of drained.jobs.filter((entry) => entry.status === 'error')) {
              process.stderr.write(`Tracker sync job ${job.jobId} failed: ${job.error}\n`);
            }
          }
        }
        let result;
        try {
          result = await syncProject(memoryDb, {
            project,
            direction,
            jql,
            limit,
            offline,
            dryRun,
            wait,
            budgetMs,
            deps: { p },
          });
        } catch (error) {
          if (!dryRun) {
            try { recordJob(memoryDb, 'aks-tracker-sync', 'error', null, redact(error?.message ?? String(error))); } catch { /* ignore */ }
          }
          throw error;
        }
        if (drainedJobs) result = { ...result, drainedJobs };
        if (!dryRun) {
          try { recordJob(memoryDb, 'aks-tracker-sync', 'ok', result); } catch { /* ignore */ }
        }
        if (json || !flags.quiet) output(result, { json, text: result.human });
        return 0;
      }
      if (action === 'import') {
        let project = null;
        if (flags.project !== undefined) {
          if (flags.project === true) throw new Error('Need --project <CODE> for tracker import');
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        }
        let bindingId = null;
        if (flags.binding !== undefined) {
          if (flags.binding === true) throw new Error('Need --binding <N> for tracker import');
          const parsed = Number(flags.binding);
          if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--binding must be a positive integer');
          bindingId = parsed;
        }
        if (flags.limit === true) throw new Error('Need --limit <N>');
        const limit = flags.limit === undefined ? 50 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
        let jql = null;
        if (flags.jql !== undefined) {
          if (flags.jql === true) throw new Error('Need --jql <query>');
          jql = String(flags.jql);
        }
        const dryRun = flags['dry-run'] === true;
        const preserveNumber = flags['preserve-number'] === true;
        const result = await importFromTracker(memoryDb, {
          project,
          bindingId,
          jql,
          limit,
          dryRun,
          preserveNumber,
          deps: { p },
        });
        const lines = [result.human];
        if (result.conflicts.length) {
          for (const conflict of result.conflicts) lines.push(`  conflict: ${conflict.message}`);
        }
        if (result.dry_run && result.tasks.length) {
          for (const entry of result.tasks) {
            lines.push(`  ${entry.action}: ${entry.task_id ?? '?'} <- ${entry.external_key}`);
          }
        }
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      if (action === 'conflicts') {
        let project = null;
        if (flags.project !== undefined) {
          if (flags.project === true) throw new Error('Need --project <CODE> for tracker conflicts');
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        }
        const rows = listTrackerConflicts(memoryDb, {
          project,
          all: flags.all === true,
          p,
          env: process.env,
        });
        const text = rows.length
          ? rows.map((row) => `#${row.id} [${row.status}] ${row.task_id ?? '?'} ${row.field}${row.type ? ` (${row.type})` : ''}: base=${row.base_value ?? '—'} local=${row.local_value ?? '—'} remote=${row.remote_value ?? '—'}${row.resolution ? ` resolution=${row.resolution}` : ''}`).join('\n')
          : 'No tracker conflicts.';
        output(rows, { json, text });
        return 0;
      }
      if (action === 'resolve') {
        const id = positional[2];
        if (!id) throw new Error('Need tracker conflict id: aks tracker resolve <id> --local|--remote|--merge');
        const choices = ['local', 'remote', 'merge'].filter((choice) => flags[choice] === true);
        if (choices.length !== 1) throw new Error('Specify exactly one of --local, --remote, --merge');
        if (flags.note === true) throw new Error('Need --note <text> for tracker resolve');
        const note = flags.note === undefined ? null : String(flags.note);
        const result = resolveTrackerConflict(memoryDb, {
          conflictId: id,
          choice: choices[0],
          note,
          actor: 'cli',
          p,
          env: process.env,
        });
        const text = `Resolved tracker conflict #${result.id} (${result.field}) via ${result.resolution}: ${result.task?.id ?? result.task_id} -> link ${result.link?.sync_state}${result.note ? ` (${result.note})` : ''}`;
        output(result, { json, text });
        return 0;
      }
      throw new Error(`Unknown tracker command: ${action}. Available: add, list, remove, test, read, bind, doctor, sync, import, conflicts, resolve, status, log, retry`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'docs') {
    const action = positional[1] ?? 'status';
    const memoryDb = openMemory({ p });
    try {
      if (action === 'bind') {
        if (flags.tracker === undefined || flags.tracker === true) throw new Error('Need --tracker <id> for docs bind');
        if (flags.space === undefined || flags.space === true) throw new Error('Need --space <SPACE> for docs bind');
        if (flags['root-page'] === true) throw new Error('Need --root-page <page-id> for docs bind');
        if (flags.knowledge === true) throw new Error('Need --knowledge manual|off for docs bind');
        if (flags.project === true) throw new Error('Need --project <CODE> for docs bind');
        let project = null;
        if (flags.project !== undefined) {
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        } else {
          project = currentProject(memoryDb, { cwd, create: false });
          if (!project) throw new Error('Project not found. Use --project <CODE> or run in a registered project directory.');
        }
        const binding = bindDocProject(memoryDb, {
          trackerId: flags.tracker,
          project,
          space: flags.space,
          rootPage: flags['root-page'],
          knowledge: flags.knowledge,
        });
        output(binding, {
          json,
          text: `Bound Confluence docs ${binding.tracker_id}/${binding.space} to ${binding.project} (direction ${binding.direction}, root_page ${binding.root_page ?? '—'}, knowledge ${binding.knowledge ?? 'off'})`,
        });
        return 0;
      }
      if (action === 'push') {
        for (const [name, message] of [
          ['tracker', 'Need --tracker <id> for docs push'],
          ['binding', 'Need --binding <N> for docs push'],
          ['project', 'Need --project <CODE> for docs push'],
          ['task', 'Need --task <ID> for docs push'],
          ['kind', 'Need --kind <kind> for docs push'],
        ]) {
          if (flags[name] === true) throw new Error(message);
        }
        let project = null;
        if (flags.project !== undefined) {
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        } else {
          project = currentProject(memoryDb, { cwd, create: false });
        }
        let bindingId = null;
        if (flags.binding !== undefined) {
          const numeric = Number(flags.binding);
          if (!Number.isInteger(numeric) || numeric < 1) throw new Error('--binding must be a positive integer');
          bindingId = numeric;
        }
        const result = await docsPush(memoryDb, {
          project,
          bindingId,
          tracker: flags.tracker ?? null,
          kind: flags.kind ?? 'report',
          taskId: flags.task ?? null,
          dryRun: flags['dry-run'] === true,
          p,
        });
        if (result.action === 'conflict') {
          output(result, {
            json,
            text: `Docs conflict for ${result.task_id}: page ${result.pageId} local version ${result.localVersion ?? '—'}, remote version ${result.remoteVersion ?? '—'}${result.url ? ` ${result.url}` : ''}`,
          });
          return 1;
        }
        if (result.dry_run) {
          const plan = result.plan ?? {};
          output(result, {
            json,
            text: `Dry run docs push (${result.action}): ${plan.title ?? result.title ?? '—'} -> ${plan.space ?? '—'}${plan.root_page ? ` root=${plan.root_page}` : ''} labels=${(plan.labels ?? []).join(', ') || '—'}${plan.page_id ? ` page=${plan.page_id} expected_version=${plan.expected_version ?? '—'}` : ''}`,
          });
          return 0;
        }
        const details = result.external_id ? ` (${result.external_id} v${result.version ?? '—'})` : '';
        output(result, {
          json,
          text: `Docs push ${result.action}: ${result.title ?? result.task_id ?? '—'}${details}${result.url ? ` ${result.url}` : ''}`,
        });
        return 0;
      }
      if (action === 'pull') {
        for (const [name, message] of [
          ['project', 'Need --project <CODE> for docs pull'],
          ['tracker', 'Need --tracker <id> for docs pull'],
          ['binding', 'Need --binding <N> for docs pull'],
          ['kind', 'Need --kind knowledge for docs pull'],
          ['limit', 'Need --limit <N> for docs pull'],
        ]) {
          if (flags[name] === true) throw new Error(message);
        }
        let project = null;
        if (flags.project !== undefined) {
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        } else {
          project = currentProject(memoryDb, { cwd, create: false });
        }
        let bindingId = null;
        if (flags.binding !== undefined) {
          const numeric = Number(flags.binding);
          if (!Number.isInteger(numeric) || numeric < 1) throw new Error('--binding must be a positive integer');
          bindingId = numeric;
        }
        const result = await docsPull(memoryDb, {
          project,
          bindingId,
          tracker: flags.tracker ?? null,
          kind: flags.kind ?? 'knowledge',
          limit: flags.limit,
          dryRun: flags['dry-run'] === true,
          p,
        });
        if (result.dry_run) {
          output(result, {
            json,
            text: `Dry run docs pull: binding ${result.binding.id} policy=${result.policy} kind=${result.kind} space=${result.plan.space}${result.plan.root_page ? ` root=${result.plan.root_page}` : ''} limit=${result.limit} tracked=${result.doc_links.length} conflicts=${result.conflicts.length}`,
          });
          return 0;
        }
        if (result.conflicts.length || result.action === 'conflict') {
          const first = result.conflicts[0] ?? {};
          output(result, {
            json,
            text: `Docs pull conflict: page ${first.pageId ?? '—'} local=${first.localVersion ?? '—'} remote=${first.remoteVersion ?? '—'} path=${first.localPath ?? '—'} (created=${result.counts.created} updated=${result.counts.updated} skipped=${result.counts.skipped})`,
          });
          return 1;
        }
        if (result.errors.length || result.action === 'error') {
          const first = result.errors[0] ?? {};
          output(result, {
            json,
            text: `Docs pull failed for page ${first.pageId ?? '—'}: ${first.error ?? 'unknown error'} (created=${result.counts.created} updated=${result.counts.updated} skipped=${result.counts.skipped})`,
          });
          return 1;
        }
        output(result, {
          json,
          text: `Docs pull ${result.action}: fetched=${result.counts.fetched} created=${result.counts.created} updated=${result.counts.updated} unchanged=${result.counts.unchanged} skipped=${result.counts.skipped} policy=${result.policy}`,
        });
        return 0;
      }
      if (action === 'status') {
        if (flags.project === true) throw new Error('Need --project <CODE> for docs status');
        if (flags.tracker === true) throw new Error('Need --tracker <id> for docs status');
        if (flags.binding === true) throw new Error('Need --binding <N> for docs status');
        let project = null;
        if (flags.project !== undefined) {
          project = projectById(memoryDb, flags.project);
          if (!project) throw new Error(`Project not found: ${flags.project}`);
        }
        let bindingId = null;
        if (flags.binding !== undefined) {
          const numeric = Number(flags.binding);
          if (!Number.isInteger(numeric) || numeric < 1) throw new Error('--binding must be a positive integer');
          bindingId = numeric;
        }
        const result = docsStatus(memoryDb, { project, bindingId, tracker: flags.tracker ?? null });
        const lines = [`Docs bindings: ${result.bindings.length}`];
        if (!result.bindings.length) lines.push('  none');
        else for (const binding of result.bindings) {
          const lastSync = binding.last_sync_at ? new Date(binding.last_sync_at).toISOString() : '—';
          lines.push(`  ${binding.tracker_id}/${binding.space ?? binding.external_project_key} -> ${binding.project} (${binding.direction}, knowledge=${binding.knowledge ?? 'off'}, root_page=${binding.root_page ?? '—'}) last_sync=${lastSync}${binding.last_error ? ` error=${binding.last_error}` : ''}`);
        }
        lines.push(`Doc links: ${result.doc_links.length}`);
        if (!result.doc_links.length) lines.push('  none');
        else for (const link of result.doc_links) {
          lines.push(`  ${link.kind} ${link.target_id ?? link.source_path ?? '—'} -> ${link.external_id} v${link.external_version ?? '—'}${link.url ? ` ${link.url}` : ''} synced=${link.last_synced_at ? new Date(link.last_synced_at).toISOString() : '—'}`);
        }
        lines.push(`Conflicts: ${result.conflicts.length}`);
        if (!result.conflicts.length) lines.push('  none');
        else for (const conflict of result.conflicts) {
          lines.push(`  #${conflict.id} ${conflict.task_id ?? '—'} page=${conflict.pageId ?? '—'} local=${conflict.localVersion ?? '—'} remote=${conflict.remoteVersion ?? '—'}${conflict.url ? ` ${conflict.url}` : ''}`);
        }
        lines.push(`Errors: ${result.errors.length}`);
        if (!result.errors.length) lines.push('  none');
        else for (const error of result.errors) {
          lines.push(`  ${error.tracker_id}/${error.project ?? error.project_id}: ${error.error}`);
        }
        output(result, { json, text: lines.join('\n') });
        return 0;
      }
      throw new Error(`Unknown docs command: ${action}. Available: bind, push, pull, status`);
    } finally {
      memoryDb.close();
    }
  }

  if (command === 'policy') {
    const action = positional[1] ?? 'print';
    if (action === 'print') {
      const file = positional[2] === 'routing' ? p.routingFile : p.bootstrapFile;
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      output(text, { json, text });
      return 0;
    }
    if (action === 'sync') {
      const report = writePolicy(p, { dryRun: flags['dry-run'] === true });
      output(report, { json, text: report.map((r) => `${r.action}: ${r.file}`).join('\n') });
      return 0;
    }
    throw new Error(`Unknown policy command: ${action}`);
  }

  if (command === 'doctor') {
    const result = doctor(p, { project: flags.project === true, cwd });
    const problems = result.checks.filter((c) => c.status !== 'ok');
    const text = flags.quiet === true
      ? (problems.length ? problems.map((c) => `${c.status === 'error' ? '✖' : '!'} ${c.name}: ${c.detail}`).join('\n') : 'OK')
      : result.checks.map((c) => `${c.status === 'ok' ? '✔' : c.status === 'warn' ? '!' : '✖'} ${c.name}: ${c.detail}`).join('\n');
    output(result, { json, text });
    return result.ok ? 0 : 1;
  }

  if (command === 'stats') {
    const result = statsCommand();
    output(result, {
      json,
      text: [
        `Memory: ${result.memory.total} (${result.memory.byScope.map((r) => `${r.scope}/${r.status}:${r.count}`).join(', ')})`,
        `History: ${result.history.sessions} sessions, ${result.history.turns} turns (${result.history.agents.map((a) => `${a.agent}:${a.count}`).join(', ') || '—'})`,
        `Projects: ${result.projects}; skills: ${result.skills.map((s) => `${s.status}:${s.count}`).join(', ') || '—'}`,
        `Size: memory ${Math.round(result.sizes.memory / 1024)} KB, history ${Math.round(result.sizes.history / 1024)} KB`,
      ].join('\n'),
    });
    return 0;
  }

  if (command === 'backup') {
    if (positional[1] === 'restore') {
      const stamp = positional[2] ?? flags.stamp;
      if (!stamp) throw new Error('Need backup stamp: aks backup restore <stamp>');
      const result = restoreBackupSet(p, { stamp: String(stamp), dryRun: flags['dry-run'] === true });
      output(result, {
        json,
        text: result.dryRun
          ? `Dry run: restore ${stamp}: ${result.files.map((item) => item.target).join(', ')}`
          : `Restored ${stamp}: ${result.files.map((item) => item.target).join(', ')}`,
      });
      return 0;
    }
    const keep = flags.keep === undefined ? 14 : Number(flags.keep);
    if (!Number.isInteger(keep) || keep < 1) throw new Error('--keep must be a positive integer');
    const result = backupDatabases(p, { dryRun: flags['dry-run'] === true, keep });
    output(result, { json, text: result.report.map((r) => `${r.action}: ${r.file}`).join('\n') });
    return 0;
  }

  if (command === 'timers') {
    const action = positional[1] ?? 'status';
    if (action === 'install') {
      const result = installTimers(p, { dryRun: flags['dry-run'] === true });
      output(result, { json, text: result.files.map((f) => `${f.action}: ${f.file}`).join('\n') });
      return 0;
    }
    if (action === 'remove') {
      const removed = removeTimers(p, { dryRun: flags['dry-run'] === true });
      output(removed, { json, text: removed.length ? removed.join('\n') : 'Timers are not installed.' });
      return 0;
    }
    const rows = timerStatus(p);
    output(rows, { json, text: rows.map((r) => `${r.service && r.timer ? '✔' : '·'} ${r.name}: ${r.command} (${r.calendar})`).join('\n') });
    return 0;
  }

  if (command === 'export') {
    const result = exportMemories({ outDir: flags.out });
    output(result, { json, text: `Exported ${result.memories} to ${result.out}` });
    return 0;
  }

  if (command === 'eval') {
    const action = positional[1] ?? 'list';
    if (action === 'list') {
      const scenarios = listScenarios();
      output(scenarios, { json, text: scenarios.map((s) => `${s.id}: ${s.prompt}`).join('\n') });
      return 0;
    }
    if (action === 'run') {
      const only = flags.only ? listScenarios().filter((s) => s.id === flags.only) : listScenarios();
      const report = runEval(only, { cmd: flags.cmd, runs: flags.runs ? Number(flags.runs) : 3, p });
      output(report, {
        json,
        text: report.scenarios.map((s) => `${s.id}: ${s.passedRuns}/${s.runs} (${(s.passRate * 100).toFixed(0)}%)`).join('\n'),
      });
      return report.passRate >= 0.9 ? 0 : 1;
    }
    throw new Error(`Unknown eval command: ${action}`);
  }

  if (command === 'selftest') {
    const result = selftest();
    output(result, { json, text: result.checks.map((c) => `${c.ok ? '✔' : '✖'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`).join('\n') });
    return result.ok ? 0 : 1;
  }

  if (command === 'uninstall') {
    const purge = flags.purge === true;
    if (purge && flags.yes !== true) throw new Error('To delete data add --yes: aks uninstall --purge --yes');
    const dryRun = flags['dry-run'] === true;
    const removed = [];
    removed.push(...removeTimers(p, { dryRun }));
    for (const agent of Object.values(agentDefinitions())) {
      const manifest = path.join(p.agentsDir, `${agent.name}.json`);
      if (fs.existsSync(manifest)) {
        unapplyAgent(agent, { p, dryRun });
        removed.push(manifest);
      }
    }
    const claudeIntegration = uninstallClaudePlugin({ dryRun });
    if (claudeIntegration.changed) removed.push(...claudeIntegration.files);
    const link = path.join(os.homedir(), '.local/bin/aks');
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (!p.override && existing?.isSymbolicLink()) {
      if (!dryRun) fs.unlinkSync(link);
      removed.push(link);
    }
    if (purge && !dryRun) {
      if (p.override) {
        const root = path.resolve(p.override);
        const home = path.resolve(os.homedir());
        const fsRoot = path.parse(root).root;
        if (root === fsRoot || root === home || home.startsWith(`${root}${path.sep}`) || root === process.cwd() || process.cwd().startsWith(`${root}${path.sep}`)) {
          throw new Error(`Refusing to purge ${root}: point AKS_HOME at a dedicated directory`);
        }
        const known = new Set(['config', 'data', 'state', 'cache', 'systemd']);
        const entries = fs.existsSync(root) ? fs.readdirSync(root) : [];
        if (entries.every((name) => known.has(name))) {
          fs.rmSync(root, { recursive: true, force: true });
        } else {
          for (const dir of [p.configDir, p.dataDir, p.stateDir, p.cacheDir, path.join(root, 'systemd')]) fs.rmSync(dir, { recursive: true, force: true });
        }
      } else {
        for (const dir of [p.configDir, p.dataDir, p.stateDir]) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    const removedText = dryRun ? 'Will be removed' : 'Removed';
    const purgeText = purge ? '; data deleted' : '; data kept (--purge to delete data)';
    output({ removed, purged: purge, dryRun }, { json, text: `${removedText}: ${removed.length}${purgeText}` });
    return 0;
  }

  throw new Error(`Unknown command: ${command}. See aks --help.`);
}

export async function main(argv = process.argv.slice(2)) {
  try {
    return await run(argv);
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`);
    return 1;
  }
}
