import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paths } from '../../paths.mjs';
import { BOOTSTRAP } from '../context/policy.mjs';
import { backupFile, readJson, upsertManagedBlock, writeJson } from '../../util.mjs';

const MANAGED_END = '<!-- aks:managed:end -->';

export function agentDefinitions(home = os.homedir()) {
  return {
    opencode: {
      name: 'opencode',
      label: 'OpenCode',
      detect: [path.join(home, '.config/opencode'), path.join(home, '.local/share/opencode')],
      rules: path.join(home, '.config/opencode/AGENTS.md'),
      config: path.join(home, '.config/opencode/opencode.json'),
      skills: [path.join(home, '.config/opencode/skills'), path.join(home, '.agents/skills')],
      mcp: 'opencode',
    },
    claude: {
      name: 'claude',
      label: 'Claude Code',
      detect: [path.join(home, '.claude')],
      rules: path.join(home, '.claude/CLAUDE.md'),
      config: null,
      skills: [path.join(home, '.claude/skills')],
      mcp: 'manual',
    },
    codex: {
      name: 'codex',
      label: 'Codex',
      detect: [path.join(home, '.codex')],
      rules: path.join(home, '.codex/AGENTS.md'),
      config: path.join(home, '.codex/config.toml'),
      skills: [path.join(home, '.agents/skills')],
      mcp: 'manual',
    },
    pi: {
      name: 'pi',
      label: 'Pi',
      detect: [path.join(home, '.pi')],
      rules: path.join(home, '.pi/AGENTS.md'),
      config: null,
      skills: [path.join(home, '.pi/skills')],
      mcp: 'manual',
    },
    hermes: {
      name: 'hermes',
      label: 'Hermes',
      detect: [path.join(home, '.hermes')],
      rules: path.join(home, '.hermes/AGENTS.md'),
      config: null,
      skills: [path.join(home, '.hermes/skills')],
      mcp: 'manual',
    },
    bb: {
      name: 'bb',
      label: 'BB',
      detect: [path.join(home, '.bb')],
      rules: path.join(home, '.bb/AGENTS.md'),
      config: null,
      skills: [path.join(home, '.bb/skills')],
      mcp: 'manual',
      // BB threads receive AKS instructions from bb-plugin-aks. Writing the
      // generic managed block here too would duplicate it in every prompt.
      pluginManaged: true,
    },
  };
}

export function detectAgents({ home = os.homedir() } = {}) {
  return Object.values(agentDefinitions(home)).filter((agent) => agent.detect.some((dir) => fs.existsSync(dir)));
}

function removeManagedBlock(file) {
  if (!fs.existsSync(file)) return false;
  const existing = fs.readFileSync(file, 'utf8');
  const start = existing.indexOf('<!-- aks:managed:start -->');
  const end = existing.indexOf(MANAGED_END);
  if (start < 0 || end < start) return false;
  const next = `${existing.slice(0, start)}${existing.slice(end + MANAGED_END.length)}`.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  backupFile(file);
  fs.writeFileSync(file, next);
  return true;
}

export function opencodeMcpEntry() {
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../bin/aks');
  return { type: 'local', command: [process.execPath, bin, 'mcp'] };
}

function mergeOpencodeConfig(agent, { dryRun = false, force = false, registerMcp = true } = {}) {
  const file = agent.config;
  const current = readJson(file, null);
  const base = current ?? { $schema: 'https://opencode.ai/config.json' };
  const next = JSON.parse(JSON.stringify(base));
  if (registerMcp) {
    next.mcp = next.mcp ?? {};
    // OpenCode 2.x accepted both shapes; keep the existing one when present.
    if (next.mcp.servers && typeof next.mcp.servers === 'object') {
      next.mcp.servers.aks = opencodeMcpEntry();
    } else {
      next.mcp.aks = opencodeMcpEntry();
    }
  }
  const changed = JSON.stringify(next) !== JSON.stringify(current);
  if (!changed) return { file, action: 'kept', changed: false };
  if (dryRun) return { file, action: current ? 'would-update' : 'would-create', changed: true };
  if (current && !dryRun) backupFile(file);
  writeJson(file, next);
  return { file, action: current ? 'updated' : 'created', changed: true };
}

function removeManagedBlockReport(file, { dryRun = false } = {}) {
  if (!fs.existsSync(file)) return { file, action: 'plugin-managed', changed: false };
  const existing = fs.readFileSync(file, 'utf8');
  const start = existing.indexOf('<!-- aks:managed:start -->');
  const end = existing.indexOf(MANAGED_END);
  if (start < 0 || end < start) return { file, action: 'plugin-managed', changed: false };
  if (dryRun) return { file, action: 'would-remove', changed: true };
  removeManagedBlock(file);
  return { file, action: 'removed', changed: true };
}

export function applyAgent(agent, { p = paths(), dryRun = false, registerMcp = true } = {}) {
  const report = { name: agent.name, rules: null, config: null, manifest: null, skills: [] };
  report.rules = agent.pluginManaged
    ? removeManagedBlockReport(agent.rules, { dryRun })
    : upsertManagedBlock(agent.rules, BOOTSTRAP, { dryRun });
  if (agent.config && agent.mcp === 'opencode') {
    report.config = mergeOpencodeConfig(agent, { dryRun, registerMcp });
  } else if (agent.config && fs.existsSync(agent.config)) {
    report.config = { file: agent.config, action: 'manual', changed: false };
  }
  const manifest = {
    name: agent.name,
    label: agent.label,
    rules: agent.rules,
    config: agent.config,
    skills: agent.skills,
    mcp: agent.mcp,
    integration: agent.mcp === 'opencode'
      ? { type: 'local', command: ['node', '<repo>/bin/aks', 'mcp'] }
      : { type: 'manual', command: ['aks', 'mcp'], note: 'Add stdio MCP manually or via the agent CLI.' },
    updatedAt: new Date().toISOString(),
  };
  const manifestFile = path.join(p.agentsDir, `${agent.name}.json`);
  if (!dryRun) writeJson(manifestFile, manifest);
  report.manifest = { file: manifestFile, action: dryRun ? 'would-write' : 'written' };
  return report;
}

export function unapplyAgent(agent, { p = paths(), dryRun = false } = {}) {
  if (dryRun) return { name: agent.name, dryRun };
  removeManagedBlock(agent.rules);
  for (const dir of agent.skills) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      let target = '';
      try { target = path.resolve(dir, fs.readlinkSync(full)); } catch { continue; }
      const managedRoots = [p.activeSkillsDir, p.systemSkillsDir].filter(Boolean).map((dir) => path.resolve(dir));
      if (managedRoots.some((root) => target === root || target.startsWith(`${root}${path.sep}`))) fs.unlinkSync(full);
    }
  }
  const manifestFile = path.join(p.agentsDir, `${agent.name}.json`);
  if (fs.existsSync(manifestFile)) fs.unlinkSync(manifestFile);
  return { name: agent.name, removed: true };
}
