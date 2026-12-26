import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configuredPrivatePatterns, configuredRetentionDays, dbSize, metaGet, openHistory, openMemory } from '../../db.mjs';
import { agentDefinitions } from '../agent-adapters/index.mjs';
import { agentLogsCheck } from '../history/capture.mjs';
import { claudeCodeDoctorChecks, claudePluginArchiveCheck } from '../agent-adapters/claude-plugin.mjs';
import { bootstrapTokens } from '../context/policy.mjs';
import { SKILL_LIMITS } from '../skills/index.mjs';
import { activeJobs, timerStatus } from './timers.mjs';
import { currentProject, projectSummary } from '../projects/index.mjs';
import { now, redact } from '../../util.mjs';

const INGEST_AGENTS = ['opencode', 'claude-code', 'claude-mem', 'codex', 'pi'];
const INGEST_STALE_MS = 24 * 60 * 60 * 1000;

function check(name, status, detail = '') {
  return { name, status, detail };
}

function formatImportTime(value) {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) return 'never';
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(value);
  }
}

function ingestCheck(agent, lastValue, rawError, privatePatterns) {
  const last = Number(lastValue) || 0;
  let error = null;
  if (rawError) {
    try {
      const parsed = JSON.parse(rawError);
      error = parsed && typeof parsed === 'object' ? parsed : { at: 0, message: String(rawError) };
    } catch {
      error = { at: 0, message: String(rawError) };
    }
  }
  const activeError = error?.message && (!Number(error.at) || Number(error.at) >= last);
  if (activeError) {
    const message = redact(String(error.message), privatePatterns).slice(0, 500);
    return check(
      `ingest-${agent}`,
      'error',
      `last success: ${formatImportTime(last)}; last error at ${formatImportTime(error.at)}: ${message}`,
    );
  }
  if (!last) return check(`ingest-${agent}`, 'warn', 'no successful import recorded');
  const age = Date.now() - last;
  if (age > INGEST_STALE_MS) {
    return check(
      `ingest-${agent}`,
      'warn',
      `last success: ${formatImportTime(last)} (stale: ${Math.floor(age / 3600000)}h > ${INGEST_STALE_MS / 3600000}h)`,
    );
  }
  return check(`ingest-${agent}`, 'ok', `last success: ${formatImportTime(last)}`);
}

export function doctor(p = paths(), { project = false, cwd = process.cwd() } = {}) {
  const checks = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push(check('node', nodeMajor >= 20 ? 'ok' : 'error', `v${process.versions.node}`));

  try {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    db.close();
    checks.push(check('sqlite-fts5', 'ok', 'available'));
  } catch (error) {
    checks.push(check('sqlite-fts5', 'error', error.message));
  }

  const config = fs.existsSync(p.configFile);
  checks.push(check('config', config ? 'ok' : 'error', p.configFile));

  const privatePatterns = config ? configuredPrivatePatterns(p) : [];

  if (config) {
    try {
      const memoryDb = openMemory({ readOnly: true, p });
      const historyDb = openHistory({ readOnly: true, p });
      const memOk = memoryDb.prepare('PRAGMA quick_check').get().quick_check;
      const hisOk = historyDb.prepare('PRAGMA quick_check').get().quick_check;
      const memories = memoryDb.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
      const proposed = memoryDb.prepare("SELECT COUNT(*) AS count FROM memories WHERE status = 'proposed'").get().count;
      const turns = historyDb.prepare('SELECT COUNT(*) AS count FROM turns').get().count;
      const activeSkills = memoryDb.prepare("SELECT COUNT(*) AS count FROM skills WHERE status = 'active'").get().count;
      checks.push(check('db-memory', memOk === 'ok' ? 'ok' : 'error', `${memories} entries, ${proposed} proposed, ${Math.round(dbSize(p.memoryDb) / 1024)} KB`));
      checks.push(check('db-history', hisOk === 'ok' ? 'ok' : 'error', `${turns} entries, ${Math.round(dbSize(p.historyDb) / 1024)} KB`));
      checks.push(check('skills-active', activeSkills <= SKILL_LIMITS.active ? 'ok' : 'warn', `${activeSkills}/${SKILL_LIMITS.active}`));
      for (const agent of INGEST_AGENTS) {
        let lastValue = metaGet(historyDb, `ingest.${agent}.last`, null);
        if ((!lastValue || !Number(lastValue)) && agent === 'claude-mem') {
          const migration = metaGet(historyDb, 'claudeMem.migration', null);
          if (migration) {
            try { lastValue = JSON.parse(migration)?.at ?? null; } catch { lastValue = null; }
          }
        }
        checks.push(ingestCheck(agent, lastValue, metaGet(historyDb, `ingest.${agent}.error`, null), privatePatterns));
      }
      memoryDb.close();
      historyDb.close();
    } catch (error) {
      checks.push(check('db', 'error', error.message));
    }

    const retentionDays = configuredRetentionDays(p);
    checks.push(check('retention', 'ok', retentionDays ? `effective ${retentionDays} days` : 'disabled'));
    const patternCount = privatePatterns.filter((value) => (typeof value === 'string' ? value.trim().length > 0 : value instanceof RegExp)).length;
    checks.push(check(
      'private-patterns',
      'ok',
      patternCount > 0
        ? `${patternCount} custom pattern${patternCount === 1 ? '' : 's'} applied (built-in redaction always on)`
        : 'none configured (built-in redaction only)',
    ));

    const tokens = bootstrapTokens(p);
    checks.push(check('bootstrap', tokens <= 500 ? 'ok' : 'warn', `${tokens} tokens (limit 500)`));
    checks.push(check('routing', fs.existsSync(p.routingFile) ? 'ok' : 'warn', p.routingFile));

    const activeNames = new Set(activeJobs(p).map((job) => job.name));
    const skills = timerStatus(p).filter((timer) => activeNames.has(timer.name));
    const installed = skills.filter((t) => t.service && t.timer).length;
    checks.push(check('timers', installed === skills.length ? 'ok' : 'warn', `${installed}/${skills.length} installed`));

    const agents = Object.values(agentDefinitions()).filter((agent) => fs.existsSync(path.join(p.agentsDir, `${agent.name}.json`)));
    checks.push(check('agents', agents.length > 0 ? 'ok' : 'warn', agents.length ? agents.map((a) => a.label).join(', ') : 'adapters not configured'));

    const home = process.env.HOME || os.homedir();
    const cmConfig = path.join(home, '.config/opencode/opencode.json');
    const cmPlugin = path.join(home, '.config/opencode/plugins/claude-mem.js');
    const cmPresent = (fs.existsSync(cmConfig) && fs.readFileSync(cmConfig, 'utf8').includes('claude-mem')) || fs.existsSync(cmPlugin);
    if (cmPresent) {
      checks.push(check('claude-mem', 'warn', 'runtime still active: possible double context injection'));
    } else {
      checks.push(check('claude-mem', 'ok', 'runtime not active'));
    }
    try {
      for (const item of claudeCodeDoctorChecks(home)) {
        checks.push(check(item.name, item.status, item.detail));
      }
    } catch (error) {
      checks.push(check('claude-plugin', 'warn', `check failed: ${error.message}`));
    }
    try {
      const archive = claudePluginArchiveCheck();
      checks.push(check(archive.name, archive.status, archive.detail));
    } catch (error) {
      checks.push(check('claude-archive', 'warn', `check failed: ${error.message}`));
    }
    try {
      const agentLogs = agentLogsCheck(p, { home, cwd });
      checks.push(check(agentLogs.name, agentLogs.status, agentLogs.detail));
    } catch (error) {
      checks.push(check('agent-logs', 'warn', `check failed: ${error.message}`));
    }
  }

  if (project) {
    try {
      const memoryDb = openMemory({ p });
      const found = currentProject(memoryDb, { cwd, create: false });
      if (!found) {
        checks.push(check('project', 'warn', 'project not registered: run `aks project init --code ABC`'));
      } else {
        const summary = projectSummary(memoryDb, found);
        const agentsFile = path.join(found.path, 'AGENTS.md');
        const indexFile = path.join(found.path, '.ai', 'INDEX.md');
        const tasksFile = path.join(found.path, '.ai', 'TASKS.md');
        const qualityFile = path.join(found.path, '.ai', 'quality.yml');
        const qualityMdFile = path.join(found.path, '.ai', 'quality.md');
        const handoffDir = path.join(found.path, '.ai', 'handoff');
        const knowledgeDir = path.join(found.path, '.ai', 'knowledge');
        checks.push(check('project', 'ok', `${summary.name} (code ${summary.code ?? 'not set'}), memory: ${JSON.stringify(summary.memory)}, tasks: ${summary.tasks.total}`));
        const sequence = memoryDb.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(found.id);
        const maxNumber = Number(memoryDb.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(found.id).value);
        if (!sequence && summary.tasks.total > 0) {
          checks.push(check('project-numbering', 'warn', `${summary.tasks.total} tasks but no project sequence: aks project numbering set --start ${maxNumber + 1}`));
        } else if (sequence && Number(sequence.next_number) <= maxNumber) {
          checks.push(check('project-numbering', 'warn', `next_number ${sequence.next_number} is not above the highest task number ${maxNumber}: aks project numbering set --start ${maxNumber + 1}`));
        } else {
          checks.push(check('project-numbering', 'ok', `next ${sequence?.next_number ?? 1}, highest task ${maxNumber}`));
        }
        checks.push(check('project-code', summary.code ? 'ok' : 'warn', summary.code ?? 'no code: aks project init --code ABC'));
        checks.push(check('project-agents', fs.existsSync(agentsFile) ? 'ok' : 'warn', agentsFile));
        checks.push(check('project-index', fs.existsSync(indexFile) ? 'ok' : 'warn', indexFile));
        checks.push(check('project-tasks', fs.existsSync(tasksFile) ? 'ok' : 'warn', tasksFile));
        checks.push(check('project-quality', (fs.existsSync(qualityFile) || fs.existsSync(qualityMdFile)) ? 'ok' : 'warn', qualityFile));
        checks.push(check('project-handoff', fs.existsSync(handoffDir) ? 'ok' : 'warn', handoffDir));
        checks.push(check('project-knowledge', fs.existsSync(knowledgeDir) ? 'ok' : 'warn', knowledgeDir));
        for (const legacy of ['.ai/Memory', '.ai/HANDOFF', '.ai/Knowledge', '.ai/Reports', 'Reports']) {
          if (fs.existsSync(path.join(found.path, legacy))) {
            checks.push(check('project-legacy-layout', 'warn', `there is ${legacy}: aks project init --code <CODE> --upgrade`));
          }
        }
        const lines = fs.existsSync(agentsFile) ? fs.readFileSync(agentsFile, 'utf8').split(/\r?\n/).length : 0;
        checks.push(check('project-agents-size', lines <= 100 ? 'ok' : 'warn', `${lines} lines (limit 100)`));
      }
      memoryDb.close();
    } catch (error) {
      checks.push(check('project', 'error', error.message));
    }
  }

  const errors = checks.filter((c) => c.status === 'error').length;
  const warnings = checks.filter((c) => c.status === 'warn').length;
  return { ok: errors === 0, errors, warnings, checks, generatedAt: now() };
}
