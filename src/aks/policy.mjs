import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { approxTokens, writeFileAtomic } from './util.mjs';

export const BOOTSTRAP = `# AKS: memory and work

- Memory is local: \`aks\`. Do not invent the past: empty search — honestly say «not found».
- Solve simple tasks right away. Do not load memory without a request.
- Need a past decision, rule or preference: \`aks recall "question" --brief\`.
- Need to remember what was discussed or done earlier: \`aks history "question" --brief\`.
- Continuing an old task in the project: \`aks recall --scope task --brief\`.
- Repeated procedure: use a skill; if you don't have one — \`aks skills search "topic"\`.
- Before creating a skill: check active skills with \`aks skills list\` / \`aks skills search\` so you do not duplicate an existing one.
- End of a task with a repeatable multi-step procedure not covered by an active skill: create a draft with \`printf '%s\\n' "<procedure>" | aks skills learn --name <slug> --description "Use when …" --file -\`. Drafts are not active until a person promotes them; never promote a skill yourself.
- Online search results are suggestions only: ask the person before installing an external skill or adding a new skill source.
- Skills and memory are shared across agents working in the same project: use AKS skills instead of copying them into chat history.
- User corrected or said «remember»: \`aks remember "text" --scope global|project|domain --type preference|decision|rule|feedback|negative\`. New value for the same key: \`--key <key> --replace\`.
- Do not write secrets, tokens and passwords into memory.
- Live code and instructions are more important than memory. On conflict, trust the repository and update memory.
- Project knowledge: \`AGENTS.md\` and \`.ai/INDEX.md\`.
- New task in project: \`aks task start "description"\` → \`ABC-N\`; close: \`aks task done <ID>\`. Complex task — report \`aks task report\` and \`--score\` per \`.ai/quality.yml\`.
- Run AKS commands yourself. Ask the person only what cannot be determined from the project.
`;

export const ROUTING = `# AKS: routing

| Situation | Action |
|---|---|
| Simple task | Do it right away, do not load memory |
| Current code layout | Repository and project documentation |
| Earlier decision | \`aks recall "<question>" --brief\` |
| «Did we discuss this?» | \`aks history "<question>" --brief\` |
| Continue an old task | \`aks recall --scope task --brief\` |
| New task | \`aks task start "description"\`; ID and status managed by AKS |
| Task finished | \`aks task done <ID>\`; complex task — report and \`--score\` |
| Repeated procedure | Skill; if missing — \`aks skills search\` |
| New repeatable procedure | Draft skill: \`aks skills learn --name <slug> --description "Use when …" --file -\` |
| Online skill result found | Show source to the person; ask before installing |
| Unknown tool | Official documentation / internet |
| User corrected | \`aks remember ...\` |
| Memory empty | Say «not found», do not invent |

## Areas of action

- \`global\` — general user preferences and rules.
- \`domain\` — technology experience (php, laravel, docker), visible to projects with this domain.
- \`project\` — facts and decisions of a specific project.
- \`task\` — state of the current long task, lives 7 days.
- \`agent\` — specifics of a particular agent.

## Budgets

- Bootstrap: up to 500 tokens.
- \`aks recall\`: up to 600 tokens and 5 cards; response is trimmed, add \`--more\` or \`aks get <id>\`.
- \`aks history\`: up to 800 tokens and 5 results.
- Do not load full data into context: only on request, in parts.
`;

export function tokenEstimate(text) {
  return approxTokens(text);
}

export function writePolicy(p = paths(), { dryRun = false } = {}) {
  const files = [
    { file: p.bootstrapFile, content: BOOTSTRAP },
    { file: p.routingFile, content: ROUTING },
  ];
  const result = [];
  for (const { file, content } of files) {
    const exists = fs.existsSync(file);
    const current = exists ? fs.readFileSync(file, 'utf8') : null;
    const changed = current !== content;
    if (!dryRun && changed) writeFileAtomic(file, content);
    result.push({ file, changed, action: !exists ? 'created' : changed ? 'updated' : 'kept' });
  }
  return result;
}

export function readBootstrap(p = paths()) {
  try {
    return fs.readFileSync(p.bootstrapFile, 'utf8');
  } catch {
    return BOOTSTRAP;
  }
}

export function bootstrapTokens(p = paths()) {
  return tokenEstimate(readBootstrap(p));
}

export function policyBundle(file = path.join(paths().policyDir, 'bootstrap.md')) {
  const name = path.basename(file);
  if (name === 'routing.md') return ROUTING;
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : BOOTSTRAP;
}
