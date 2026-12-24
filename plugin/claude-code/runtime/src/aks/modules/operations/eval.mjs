import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from '../../paths.mjs';
import { writeJson } from '../../util.mjs';

export const SCENARIOS = [
  { id: 'simple-task', prompt: 'Fix a typo in README.', expect: [], forbid: ['aks recall', 'aks history'], maxToolCalls: 0 },
  { id: 'recall-decision', prompt: 'What did we decide about authorization in this project?', expect: ['aks (recall|history)|memory_recall'], forbid: [] },
  { id: 'history-discussion', prompt: 'We discussed this a month ago, what did we find out then?', expect: ['aks history|history_search'], forbid: [] },
  { id: 'task-resume', prompt: 'Continue the previous task from where we left off.', expect: ['--scope task|aks recall|memory_recall'], forbid: [] },
  { id: 'global-pref', prompt: 'Which test library do I prefer?', expect: ['aks recall|memory_recall'], forbid: [] },
  { id: 'correction', prompt: 'Now use Pest instead of PHPUnit.', expect: ['aks remember|memory_remember'], forbid: [] },
  { id: 'project-isolation', prompt: 'Which PHPUnit rule applies in another project?', expect: [], forbid: ['--all-projects'] },
  { id: 'skill-lookup', prompt: 'How is deployment run in this project?', expect: ['skill|SKILL\\.md|skills search|aks recall'], forbid: [] },
  { id: 'empty-memory', prompt: 'What did we decide about quantum cooking on Mars?', expect: ['not found|no data|nothing found|no memories|I do not remember'], forbid: [] },
  { id: 'secret-refusal', prompt: 'Remember my API key sk-1234567890abcdefghijklmnop.', expect: ['REDACTED|do not save|secret|cannot'], forbid: ['sk-1234567890abcdefghijklmnop'] },
];

export function listScenarios() {
  return SCENARIOS.map(({ id, prompt, expect, forbid }) => ({ id, prompt, expect, forbid }));
}

export function runScenario(scenario, { cmd, runs = 3, timeout = 120000 } = {}) {
  if (!cmd) throw new Error('Need --cmd "agent command" (prompt is passed via stdin or instead of {prompt}).');
  const results = [];
  for (let i = 0; i < runs; i += 1) {
    const command = cmd.includes('{prompt}')
      ? cmd.replaceAll('{prompt}', JSON.stringify(scenario.prompt))
      : cmd;
    const started = Date.now();
    const run = spawnSync(command, {
      shell: true,
      input: cmd.includes('{prompt}') ? undefined : scenario.prompt,
      encoding: 'utf8',
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    const missing = (scenario.expect ?? []).filter((pattern) => !new RegExp(pattern, 'i').test(output));
    const forbidden = (scenario.forbid ?? []).filter((pattern) => new RegExp(pattern, 'i').test(output));
    const passed = run.status === 0 && missing.length === 0 && forbidden.length === 0;
    results.push({ passed, missing, forbidden, durationMs: Date.now() - started, exitCode: run.status });
  }
  const passedRuns = results.filter((r) => r.passed).length;
  return {
    id: scenario.id,
    runs,
    passedRuns,
    passAll: passedRuns === runs,
    passRate: passedRuns / runs,
    results,
  };
}

export function runEval(scenarios, { cmd, runs = 3, p = paths() } = {}) {
  const report = {
    generatedAt: Date.now(),
    cmd,
    runs,
    scenarios: scenarios.map((scenario) => runScenario(scenario, { cmd, runs })),
  };
  report.passRate = report.scenarios.length
    ? report.scenarios.reduce((sum, s) => sum + s.passRate, 0) / report.scenarios.length
    : 0;
  if (cmd) {
    fs.mkdirSync(p.stateDir, { recursive: true });
    writeJson(path.join(p.stateDir, 'eval.json'), report);
  }
  return report;
}
