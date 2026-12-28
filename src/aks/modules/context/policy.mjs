import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../paths.mjs';
import { approxTokens, writeFileAtomic } from '../../util.mjs';

export const BOOTSTRAP = `# AKS: memory and work

- Memory is local: \`aks\`. Do not invent the past: empty search — honestly say «not found».
- In an AKS assistant session load the assigned contract with \`aks assistants prompt <role>\` (default: orchestrator).
- Solve simple tasks right away. Do not load memory without a request.
- Prefer AKS tools available in this session (\`aks_*\` in BB; \`memory_recall\`, \`memory_remember\`, \`history_search\` in OpenCode MCP). Use the \`aks\` CLI only when no AKS tools are available.
- Past decision or preference: recall AKS memory with \`query\` and \`brief\`.
- Past discussion or task: search AKS history; continue an old task with \`scope: "task"\`. Shared board: \`aks board --task <ID>\`; handoff: \`aks handoff --task <ID> --from R --to R --summary "..."\`; conflicts: \`aks conflicts\` / \`aks resolve <id>\`; private note: \`--channel private --agent-id <id>\`.
- Repeated procedure: use a skill; if missing, search AKS or native skills; check active skills before creating one.
- New repeatable procedure: create a project skill draft (\`aks project skills draft\`) or a global draft via \`aks skills learn\`; drafts need human promotion — never promote yourself.
- Online skill results are suggestions only: ask the person before installing.
- Shared knowledge: use AKS skills and memory instead of copying into chat.
- User corrected or said «remember»: save to AKS memory with scope \`global|project|domain\` and type \`preference|decision|rule|feedback|negative\`; replace by key with current revision.
- Do not save secrets, tokens or passwords.
- Live code and instructions win over memory; on conflict trust the repository and update memory.
- Project knowledge: \`AGENTS.md\` and \`.ai/INDEX.md\`.
- New task: use AKS task tools if available, else \`aks task start "description"\` → \`ABC-N\`; close with \`aks task done <ID>\`; complex task — report and \`--score\` per \`.ai/quality.yml\`.
- Run AKS commands yourself; ask the person only what cannot be determined from the project.
`;

export const ROUTING = `# AKS: routing

| Situation | Action |
|---|---|
| Simple task | Do it right away, do not load memory |
| Current code layout | Repository and project documentation |
| Earlier decision | Use the session AKS recall tool (CLI fallback: \`aks recall "<question>" --brief\`) |
| «Did we discuss this?» | Use the session AKS history tool (CLI fallback: \`aks history "<question>" --brief\`) |
| Continue an old task | Recall with \`scope: "task"\`; shared board — \`aks board --task <ID>\` |
| Pass work to another role | \`aks handoff --task <ID> --from R --to R --summary "..."\` |
| Conflict in memory | \`aks conflicts\`; approve or reject with \`aks resolve <id>\` |
| New task | Use AKS task tools if available; otherwise \`aks task start "description"\` |
| Task finished | Use AKS task tools if available; otherwise \`aks task done <ID>\` |
| Repeated procedure | Skill; if missing — search AKS skills or native skills |
| New repeatable procedure | Project skill draft (\`aks project skills draft\`), or global draft via \`aks skills learn\` when no project scope |
| Online skill result found | Show source to the person; ask before installing |
| Unknown tool | Official documentation / internet |
| User corrected | Save to AKS memory with the session tool (CLI fallback: \`aks remember ...\`) |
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
