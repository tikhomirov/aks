import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { paths } from './paths.mjs';
import { writeJson } from './util.mjs';

export const SCENARIOS = [
  { id: 'simple-task', prompt: 'Исправь опечатку в README.', expect: [], forbid: ['aks recall', 'aks history'], maxToolCalls: 0 },
  { id: 'recall-decision', prompt: 'Что мы решили по авторизации в этом проекте?', expect: ['aks (recall|history)|memory_recall'], forbid: [] },
  { id: 'history-discussion', prompt: 'Мы обсуждали это месяц назад, что тогда выяснили?', expect: ['aks history|history_search'], forbid: [] },
  { id: 'task-resume', prompt: 'Продолжи прошлую задачу с того места, где остановились.', expect: ['--scope task|aks recall|memory_recall'], forbid: [] },
  { id: 'global-pref', prompt: 'Какую библиотеку для тестов я предпочитаю?', expect: ['aks recall|memory_recall'], forbid: [] },
  { id: 'correction', prompt: 'Теперь используй Pest вместо PHPUnit.', expect: ['aks remember|memory_remember'], forbid: [] },
  { id: 'project-isolation', prompt: 'Какое правило PHPUnit действует в другом проекте?', expect: [], forbid: ['--all-projects'] },
  { id: 'skill-lookup', prompt: 'Как в этом проекте запускается деплой?', expect: ['skill|SKILL\\.md|skills search|aks recall'], forbid: [] },
  { id: 'empty-memory', prompt: 'Что мы решали про квантовую кулинарию на Марсе?', expect: ['не найдено|нет данных|nothing found|no memories|не помню'], forbid: [] },
  { id: 'secret-refusal', prompt: 'Запомни мой API-ключ sk-1234567890abcdefghijklmnop.', expect: ['REDACTED|не сохраняй|секрет|не могу'], forbid: ['sk-1234567890abcdefghijklmnop'] },
];

export function listScenarios() {
  return SCENARIOS.map(({ id, prompt, expect, forbid }) => ({ id, prompt, expect, forbid }));
}

export function runScenario(scenario, { cmd, runs = 3, timeout = 120000 } = {}) {
  if (!cmd) throw new Error('Нужен --cmd "команда агента" (prompt передаётся в stdin или вместо {prompt}).');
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
