import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { agentDefinitions, applyAgent, detectAgents } from './agents.mjs';
import { backupDatabases } from './backup.mjs';
import { doctor } from './doctor.mjs';
import { DEFAULT_CONFIG, loadConfig, openHistory, openMemory, saveConfig } from './db.mjs';
import { ingestClaudeMem, ingestOpencode } from './history.mjs';
import { importMarkdown } from './importers.mjs';
import { ensureDirs, paths } from './paths.mjs';
import { writePolicy } from './policy.mjs';
import { projectInit } from './project.mjs';
import { linkSkillsToAgents } from './skills.mjs';
import { syncSkills } from './sources.mjs';
import { installTimers } from './timers.mjs';
import { backupFile, readJson, writeJson } from './util.mjs';

const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/aks');

function preflight() {
  const issues = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor < 20) issues.push(`Node >= 20 требуется, установлен ${process.versions.node}`);
  try {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    db.close();
  } catch (error) {
    issues.push(`SQLite FTS5 недоступен: ${error.message}`);
  }
  return issues;
}

function cliSymlink(p, { dryRun = false } = {}) {
  if (p.override) return { file: null, action: 'skipped (AKS_HOME)' };
  const dir = path.join(os.homedir(), '.local/bin');
  const link = path.join(dir, 'aks');
  const target = binPath;
  try {
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing?.isSymbolicLink() && fs.realpathSync(link) === fs.realpathSync(target)) {
      return { file: link, action: 'kept' };
    }
    if (existing && !existing.isSymbolicLink()) {
      return { file: link, action: 'conflict-skipped', note: 'существующий файл не симлинк' };
    }
    if (dryRun) return { file: link, action: 'would-link', target };
    fs.mkdirSync(dir, { recursive: true });
    if (existing) fs.unlinkSync(link);
    fs.symlinkSync(target, link);
    return { file: link, action: existing ? 'updated' : 'created', target };
  } catch (error) {
    return { file: link, action: 'error', note: error.message };
  }
}

function disableClaudeMemRuntime(p, { dryRun = false, keep = false } = {}) {
  if (keep) return null;
  const home = os.homedir();
  const report = { disabled: [], mcpRemoved: false };
  const configFile = path.join(home, '.config/opencode/opencode.json');
  const config = readJson(configFile, null);
  if (config) {
    const next = JSON.parse(JSON.stringify(config));
    let changed = false;
    if (next.mcp?.servers?.['claude-mem']) {
      delete next.mcp.servers['claude-mem'];
      changed = true;
    }
    if (next.mcp?.['claude-mem']) {
      delete next.mcp['claude-mem'];
      changed = true;
    }
    if (changed) {
      report.mcpRemoved = true;
      if (!dryRun) {
        backupFile(configFile);
        writeJson(configFile, next);
      }
    }
  }
  for (const rel of ['.config/opencode/plugins/claude-mem.js', '.config/opencode/plugins/claude-mem.mjs']) {
    const file = path.join(home, rel);
    if (!fs.existsSync(file)) continue;
    const target = path.join(home, '.config/opencode/plugins/disabled', path.basename(file));
    if (dryRun) {
      report.disabled.push({ from: file, to: target, action: 'would-move' });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    fs.renameSync(file, target);
    report.disabled.push({ from: file, to: target, action: 'moved' });
  }
  return report;
}

export function init({ flags = {}, p = paths(), cwd = process.cwd(), log = console.log } = {}) {
  const dryRun = flags['dry-run'] === true;
  const yes = flags.yes === true || flags.y === true;
  const offline = flags.offline === true;
  const noImport = flags['no-import'] === true;
  const noTimers = flags['no-timers'] === true;
  const noSkills = flags['no-skills'] === true;
  const updateSkills = flags['update-skills'] === true;
  const keepClaudeMem = flags['keep-claude-mem'] === true;
  const requestedAgents = flags.agents && flags.agents !== true
    ? String(flags.agents).split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  const issues = preflight();
  const preflightResult = { ok: issues.length === 0, issues };
  if (issues.length) {
    return { ok: false, dryRun, preflight: preflightResult, error: issues.join('; ') };
  }

  if (!dryRun) ensureDirs(p);
  const current = fs.existsSync(p.configFile) ? loadConfig(p) : DEFAULT_CONFIG;
  const home = os.homedir();
  const defs = agentDefinitions(home);
  const detected = detectAgents({ home });
  const agentNames = requestedAgents ?? detected.map((agent) => agent.name);
  const unknownAgents = agentNames.filter((name) => !defs[name]);
  if (unknownAgents.length) {
    return { ok: false, dryRun, preflight: preflightResult, error: `Неизвестные агенты: ${unknownAgents.join(', ')}` };
  }
  const selected = agentNames.map((name) => defs[name]);

  const config = {
    ...current,
    language: flags.lang || current.language || 'ru',
    projectsRoot: flags['projects-root'] || current.projectsRoot,
    retentionDays: flags.retention ? Number(flags.retention) : current.retentionDays,
    semantic: false,
    agents: agentNames,
  };
  if (flags['mcp'] === 'false' || flags['no-mcp'] === true) config.mcp = false;
  else config.mcp = true;
  if (offline) config.offline = true;

  const plan = [];
  plan.push({ step: 'config', file: p.configFile, action: dryRun ? 'would-write' : 'written' });
  if (!dryRun) {
    ensureDirs(p);
    openMemory({ p }).close();
    openHistory({ p }).close();
    saveConfig(config, p);
    writePolicy(p, { dryRun });
    backupDatabases(p, { dryRun });
  }

  const agentReports = [];
  for (const agent of selected) {
    if (!dryRun && agent.config && fs.existsSync(agent.config)) backupFile(agent.config);
    agentReports.push(applyAgent(agent, { p, dryRun, registerMcp: config.mcp !== false }));
  }

  let imports = null;
  if (!noImport) {
    if (dryRun) {
      imports = { dryRun: true, skipped: true, note: 'импорт выполняется после установки' };
    } else {
      const memoryDb = openMemory({ p });
      const historyDb = openHistory({ p });
      try {
        const markdownFiles = fs.existsSync(path.join(cwd, 'Memory'))
          ? fs.readdirSync(path.join(cwd, 'Memory')).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').map((n) => path.join(cwd, 'Memory', n))
          : [];
        const markdown = markdownFiles.length ? importMarkdown(memoryDb, { files: markdownFiles, dryRun }) : { imported: 0, total: 0 };
        const opencode = ingestOpencode(historyDb, memoryDb, { dryRun });
        const claudeMem = ingestClaudeMem(historyDb, memoryDb, { dryRun });
        imports = { markdown, opencode, claudeMem };
        if (claudeMem.observations > 0 || claudeMem.summaries > 0) {
          memoryDb.prepare("INSERT INTO meta(k, v) VALUES('claudeMem.imported', '1') ON CONFLICT(k) DO UPDATE SET v = excluded.v").run();
        }
      } finally {
        memoryDb.close();
        historyDb.close();
      }
    }
  }

  let skillsSync = null;
  const skills = [];
  if (!dryRun) {
    const memoryDb = openMemory({ p });
    try {
      if (!noSkills) {
        skillsSync = syncSkills(memoryDb, p, { dryRun, offline, update: updateSkills, manifest: flags['skills-manifest'] ?? null });
      } else {
        skillsSync = { skipped: true, reason: '--no-skills' };
      }
      for (const agent of selected) {
        skills.push(...linkSkillsToAgents(memoryDb, p, agent.skills.map((dir) => ({ path: dir })), { dryRun }));
      }
    } finally {
      memoryDb.close();
    }
  } else if (!noSkills) {
    skillsSync = syncSkills(null, p, { dryRun: true, offline, manifest: flags['skills-manifest'] ?? null });
  } else {
    skillsSync = { skipped: true, reason: '--no-skills' };
  }

  let timers = null;
  if (!noTimers) {
    timers = installTimers(p, { dryRun, systemctl: !p.override && !offline });
  }

  let claudeMemRuntime = null;
  const importedClaudeMem = Boolean(imports?.claudeMem && (imports.claudeMem.observations > 0 || imports.claudeMem.summaries > 0));
  const existingDisable = current.claudeMem?.imported;
  if (importedClaudeMem || existingDisable) {
    claudeMemRuntime = disableClaudeMemRuntime(p, { dryRun, keep: keepClaudeMem });
    if (claudeMemRuntime) {
      config.claudeMem = { ...(config.claudeMem ?? {}), imported: true, disabled: !keepClaudeMem, runtime: claudeMemRuntime };
      if (!dryRun) saveConfig(config, p);
    }
  }

  const cli = cliSymlink(p, { dryRun });
  const diagnostics = dryRun ? { ok: true, checks: [], dryRun: true } : doctor(p);
  const result = {
    ok: diagnostics.ok,
    dryRun,
    preflight: preflightResult,
    config: { file: p.configFile, agents: agentNames },
    agents: agentReports,
    imports,
    skills,
    skillsSync,
    timers,
    claudeMemRuntime,
    cli,
    diagnostics,
  };
  if (!dryRun) backupDatabases(p, { dryRun, now: Date.now() + 1 });
  return result;
}

export function projectCheck(cwd) {
  const memoryDb = openMemory();
  try {
    return projectInit(memoryDb, { cwd });
  } finally {
    memoryDb.close();
  }
}

export function runInitCli(result, log = console.log) {
  const lines = [];
  lines.push(`AKS init ${result.dryRun ? '(dry-run, файлы не записаны)' : ''}`.trim());
  if (!result.ok && result.error) {
    lines.push(`Ошибка: ${result.error}`);
    return lines.join('\n');
  }
  lines.push(`Конфиг: ${result.config.file}`);
  lines.push(`Агенты: ${result.config.agents.length ? result.config.agents.join(', ') : 'не найдены'}`);
  if (result.cli?.file) lines.push(`CLI: ${result.cli.file} (${result.cli.action})`);
  if (result.imports && !result.imports.skipped) {
    const { markdown, opencode, claudeMem } = result.imports;
    lines.push(`Импорт: markdown ${markdown.imported ?? 0}, opencode ${opencode.sessions ?? 0} сессий / ${opencode.turns ?? 0} реплик, claude-mem ${claudeMem.observations ?? 0} наблюдений / ${claudeMem.summaries ?? 0} сводок`);
  } else if (result.imports?.dryRun) {
    lines.push('Импорт: пропущен в dry-run');
  }
  if (result.skillsSync?.skipped === true) {
    lines.push(`Скиллы: пропущены (${result.skillsSync.reason})`);
  } else if (result.skillsSync) {
    const sync = result.skillsSync;
    const parts = [];
    if (sync.installed?.length) parts.push(`установлено ${sync.installed.length}`);
    if (sync.updated?.length) parts.push(`обновлено ${sync.updated.length}`);
    if (sync.kept?.length) parts.push(`актуально ${sync.kept.length}`);
    if (sync.conflicts?.length) parts.push(`конфликтов ${sync.conflicts.length}`);
    if (sync.sources?.some((s) => s.status === 'would-clone')) parts.push(`будет загружено источников ${sync.sources.filter((s) => s.status === 'would-clone').length}`);
    lines.push(`Скиллы: ${parts.length ? parts.join(', ') : 'нет изменений'}`);
    if (sync.errors?.length) lines.push(`Скиллы (ошибки): ${sync.errors.join('; ')}`);
  }
  if (result.timers) {
    lines.push(`Таймеры: ${result.timers.files.filter((f) => f.action !== 'kept').length} изменено, systemd ${result.timers.enabled ? 'включён' : 'не включён'}${result.timers.fallback ? ' (fallback/cron или пропуск)' : ''}`);
  }
  if (result.claudeMemRuntime) {
    const r = result.claudeMemRuntime;
    lines.push(`claude-mem runtime: MCP ${r.mcpRemoved ? 'отключён' : 'не найден'}, плагин ${r.disabled.length ? 'отключён' : 'не найден'}`);
  }
  if (result.diagnostics?.checks) {
    const errors = result.diagnostics.checks.filter((c) => c.status === 'error');
    const warns = result.diagnostics.checks.filter((c) => c.status === 'warn');
    lines.push(`Проверка: ошибок ${errors.length}, предупреждений ${warns.length}`);
    for (const check of [...errors, ...warns]) lines.push(`  ${check.status === 'error' ? '✖' : '!'} ${check.name}: ${check.detail}`);
  }
  if (result.dryRun) lines.push('Повтори без --dry-run, чтобы применить изменения.');
  return lines.join('\n');
}

export function verifyInstall({ p = paths(), cwd = process.cwd() } = {}) {
  return { preflight: preflight(), diagnostics: doctor(p, { project: true, cwd }) };
}
