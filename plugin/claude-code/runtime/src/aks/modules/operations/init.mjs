import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { agentDefinitions, applyAgent, detectAgents } from '../agent-adapters/index.mjs';
import { disableClaudeMemPlugins, installClaudePlugin } from '../agent-adapters/claude-plugin.mjs';
import { backupDatabases } from './backup.mjs';
import { doctor } from './doctor.mjs';
import { DEFAULT_CONFIG, loadConfig, openHistory, openMemory, readStoredConfig, updateConfig } from '../../db.mjs';
import { resolveModules } from '../../modules.mjs';
import { ingestClaudeMem, ingestOpencode } from '../history/index.mjs';
import { importMarkdown } from '../memory/importers.mjs';
import { ensureDirs, paths } from '../../paths.mjs';
import { writePolicy } from '../context/policy.mjs';
import { linkSkillsToAgents } from '../skills/index.mjs';
import { syncSkills } from '../skills/sources.mjs';
import { installTimers } from './timers.mjs';
import { backupFile, readJson, writeJson } from '../../util.mjs';

const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../bin/aks');

function preflight() {
  const issues = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (nodeMajor < 20) issues.push(`Node >= 20 required, installed ${process.versions.node}`);
  try {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    db.close();
  } catch (error) {
    issues.push(`SQLite FTS5 unavailable: ${error.message}`);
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
      return { file: link, action: 'conflict-skipped', note: 'existing file is not a symlink' };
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
  const report = { disabled: [], mcpRemoved: false, claudePluginsDisabled: [] };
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
  const claudeMemPlugins = disableClaudeMemPlugins({ home, dryRun });
  if (claudeMemPlugins.changed) report.claudePluginsDisabled = claudeMemPlugins.disabled;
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
    return { ok: false, dryRun, preflight: preflightResult, error: `Unknown agents: ${unknownAgents.join(', ')}` };
  }
  const selected = agentNames.map((name) => defs[name]);
  const noMcp = flags['no-mcp'] === true || flags.mcp === 'false';

  let claudePlugin = null;
  if (selected.some((agent) => agent.name === 'claude')) {
    claudePlugin = installClaudePlugin({ home, dryRun, noMcp });
  }

  const initialize = previous => ({
    ...DEFAULT_CONFIG,
    ...previous,
    language: flags.lang || previous.language || 'ru',
    projectsRoot: flags['projects-root'] || previous.projectsRoot || DEFAULT_CONFIG.projectsRoot,
    retentionDays: flags.retention ? Number(flags.retention) : previous.retentionDays ?? DEFAULT_CONFIG.retentionDays,
    semantic: previous.semantic ?? DEFAULT_CONFIG.semantic,
    agents: agentNames,
    mcp: flags.mcp !== 'false' && flags['no-mcp'] !== true,
    ...(offline ? { offline: true } : {}),
  });
  let config = initialize(current);

  const plan = [];
  plan.push({ step: 'config', file: p.configFile, action: dryRun ? 'would-write' : 'written' });
  if (!dryRun) {
    ensureDirs(p);
    openMemory({ p }).close();
    openHistory({ p }).close();
    config = updateConfig(p, initialize);
    writePolicy(p, { dryRun });
    backupDatabases(p, { dryRun });
  }

  const agentReports = [];
  for (const agent of selected) {
    const effectiveAgent = agent.name === 'claude' && claudePlugin?.active
      ? { ...agent, pluginManaged: true }
      : agent;
    if (!dryRun && effectiveAgent.config && fs.existsSync(effectiveAgent.config)) backupFile(effectiveAgent.config);
    agentReports.push(applyAgent(effectiveAgent, { p, dryRun, registerMcp: config.mcp !== false }));
  }

  let imports = null;
  if (!noImport) {
    if (dryRun) {
      imports = { dryRun: true, skipped: true, note: 'import runs after installation' };
    } else {
      const memoryDb = openMemory({ p });
      const historyDb = openHistory({ p });
      try {
        const markdownFiles = fs.existsSync(path.join(cwd, 'Memory'))
          ? fs.readdirSync(path.join(cwd, 'Memory')).filter((n) => n.endsWith('.md') && n !== 'MEMORY.md').map((n) => path.join(cwd, 'Memory', n))
          : [];
        const privatePatterns = config.privatePatterns ?? [];
        const markdown = markdownFiles.length ? importMarkdown(memoryDb, { files: markdownFiles, dryRun, privatePatterns }) : { imported: 0, total: 0 };
        const opencode = ingestOpencode(historyDb, memoryDb, { dryRun, privatePatterns });
        const claudeMem = ingestClaudeMem(historyDb, memoryDb, { dryRun, privatePatterns });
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
  const skillsModuleActive = resolveModules(readStoredConfig(p).modules).modules.skills?.active !== false;
  if (!skillsModuleActive) {
    skillsSync = { skipped: true, reason: 'module disabled: skills' };
  } else if (!dryRun) {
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
  const existingDisable = Boolean(current.claudeMem?.imported);
  if (importedClaudeMem || existingDisable) {
    if (keepClaudeMem) {
      claudeMemRuntime = { kept: true, skipped: true, mcpRemoved: false, disabled: [], claudePluginsDisabled: [] };
    } else {
      claudeMemRuntime = disableClaudeMemRuntime(p, { dryRun, keep: false });
    }
    if (!dryRun) {
      const runtime = keepClaudeMem ? null : claudeMemRuntime;
      updateConfig(p, latest => {
        const prev = latest.claudeMem ?? {};
        const nextImported = Boolean(prev.imported) || importedClaudeMem;
        const nextDisabled = keepClaudeMem ? Boolean(prev.disabled) : true;
        const runtimeChanged = runtime ? JSON.stringify(prev.runtime ?? null) !== JSON.stringify(runtime) : false;
        if (Boolean(prev.imported) === nextImported && prev.disabled === nextDisabled && !runtimeChanged) return undefined;
        return {
          ...latest,
          claudeMem: {
            ...prev,
            imported: nextImported,
            disabled: nextDisabled,
            ...(runtime ? { runtime } : {}),
          },
        };
      });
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
    claudePlugin,
    claudeMemRuntime,
    cli,
    diagnostics,
  };
  if (!dryRun) backupDatabases(p, { dryRun, now: Date.now() + 1 });
  return result;
}

export function runInitCli(result, log = console.log) {
  const lines = [];
  lines.push(`AKS init ${result.dryRun ? '(dry-run, files not written)' : ''}`.trim());
  if (!result.ok && result.error) {
    lines.push(`Error: ${result.error}`);
    return lines.join('\n');
  }
  lines.push(`Config: ${result.config.file}`);
  lines.push(`Agents: ${result.config.agents.length ? result.config.agents.join(', ') : 'not found'}`);
  if (result.cli?.file) lines.push(`CLI: ${result.cli.file} (${result.cli.action})`);
  if (result.imports && !result.imports.skipped) {
    const { markdown, opencode, claudeMem } = result.imports;
    lines.push(`Import: markdown ${markdown.imported ?? 0}, opencode ${opencode.sessions ?? 0} sessions / ${opencode.turns ?? 0} turns, claude-mem ${claudeMem.observations ?? 0} observations / ${claudeMem.summaries ?? 0} summaries`);
  } else if (result.imports?.dryRun) {
    lines.push('Import: skipped in dry-run');
  }
  if (result.skillsSync?.skipped === true) {
    lines.push(`Skills: skipped (${result.skillsSync.reason})`);
  } else if (result.skillsSync) {
    const sync = result.skillsSync;
    const parts = [];
    if (sync.installed?.length) parts.push(`installed ${sync.installed.length}`);
    if (sync.updated?.length) parts.push(`updated ${sync.updated.length}`);
    if (sync.kept?.length) parts.push(`actual ${sync.kept.length}`);
    if (sync.conflicts?.length) parts.push(`conflicts ${sync.conflicts.length}`);
    if (sync.sources?.some((s) => s.status === 'would-clone')) parts.push(`sources to load ${sync.sources.filter((s) => s.status === 'would-clone').length}`);
    lines.push(`Skills: ${parts.length ? parts.join(', ') : 'no changes'}`);
    if (sync.errors?.length) lines.push(`Skills (errors): ${sync.errors.join('; ')}`);
  }
  if (result.timers) {
    lines.push(`Timers: ${result.timers.files.filter((f) => f.action !== 'kept').length} changed, systemd ${result.timers.enabled ? 'enabled' : 'not enabled'}${result.timers.fallback ? ' (fallback/cron or skipped)' : ''}`);
  }
  if (result.claudePlugin) {
    const cp = result.claudePlugin;
    if (cp.skipped) {
      lines.push(`Claude plugin: skipped (${cp.reason})`);
    } else if (cp.dryRun) {
      lines.push(`Claude plugin: would install (${cp.mode}${cp.cli?.wouldCall ? ', via claude CLI' : ''})`);
    } else {
      const warnings = cp.cli?.errors?.length ? `; warnings: ${cp.cli.errors.join('; ')}` : '';
      lines.push(`Claude plugin: ${cp.active ? 'installed' : 'not installed'} (${cp.mode}${cp.changed ? ', updated' : ', kept'})${warnings}`);
    }
  }
  if (result.claudeMemRuntime) {
    const r = result.claudeMemRuntime;
    if (r.kept) {
      lines.push('claude-mem runtime: kept (--keep-claude-mem)');
    } else {
      lines.push(`claude-mem runtime: MCP ${r.mcpRemoved ? 'disabled' : 'not found'}, plugin ${r.disabled.length ? 'disabled' : 'not found'}${r.claudePluginsDisabled?.length ? `, Claude plugin disabled: ${r.claudePluginsDisabled.join(', ')}` : ''}`);
    }
  }
  if (result.diagnostics?.checks) {
    const errors = result.diagnostics.checks.filter((c) => c.status === 'error');
    const warns = result.diagnostics.checks.filter((c) => c.status === 'warn');
    lines.push(`Check: errors ${errors.length}, warnings ${warns.length}`);
    for (const check of [...errors, ...warns]) lines.push(`  ${check.status === 'error' ? '✖' : '!'} ${check.name}: ${check.detail}`);
  }
  if (result.dryRun) lines.push('Run without --dry-run to apply changes.');
  return lines.join('\n');
}

export function verifyInstall({ p = paths(), cwd = process.cwd() } = {}) {
  return { preflight: preflight(), diagnostics: doctor(p, { project: true, cwd }) };
}
