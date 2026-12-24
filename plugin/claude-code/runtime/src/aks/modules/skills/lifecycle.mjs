import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentDefinitions } from '../agent-adapters/index.mjs';
import { openMemory, readStoredConfig } from '../../db.mjs';
import { resolveModules } from '../../modules.mjs';
import { paths } from '../../paths.mjs';
import { syncBbProjectSkillLinks } from './project-skills.mjs';
import {
  detachManagedSkillLinks,
  detachProjectBbSkillLinks,
  linkSkillsToAgents,
} from './index.mjs';

function existingAgentSkillTargets(home = os.homedir()) {
  const dirs = Object.values(agentDefinitions(home)).flatMap((agent) => agent.skills);
  return [...new Set(dirs)].filter((dir) => fs.existsSync(dir));
}

function openExistingMemory(p) {
  if (!fs.existsSync(p.memoryDb)) return null;
  try {
    return openMemory({ p, readOnly: true });
  } catch {
    return null;
  }
}

function tableExists(db, name) {
  if (!db) return false;
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch {
    return false;
  }
}

function readProjects(db) {
  if (!tableExists(db, 'projects')) return [];
  try {
    return db.prepare('SELECT id, path FROM projects WHERE path IS NOT NULL').all();
  } catch {
    return [];
  }
}

export function applySkillsModuleState(p = paths(), { dryRun = false, home = os.homedir() } = {}) {
  const globalActive = resolveModules(readStoredConfig(p).modules).modules.skills?.active === true;
  const db = openExistingMemory(p);
  const targets = existingAgentSkillTargets(home);
  try {
    if (!globalActive) {
      const agentLinks = detachManagedSkillLinks(p, targets, { dryRun });
      const projectLinks = detachProjectBbSkillLinks(readProjects(db), { dryRun });
      return { active: false, dryRun, agentLinks, projectLinks };
    }
    if (!db) return { active: true, dryRun, agentLinks: [], projectLinks: [] };
    const agentLinks = linkSkillsToAgents(db, p, targets, { dryRun });
    const projectLinks = [];
    if (tableExists(db, 'project_skills')) {
      for (const project of readProjects(db)) {
        if (!project.path || !fs.existsSync(path.join(project.path, '.agents', 'skills'))) continue;
        const report = syncBbProjectSkillLinks(db, project, { dryRun, p });
        projectLinks.push(...report.linked, ...report.removed);
      }
    }
    return { active: true, dryRun, agentLinks, projectLinks };
  } finally {
    db?.close();
  }
}
