import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-history-noise-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'history-noise-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, { cwd = project, input = undefined } = {}) =>
    spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8', input });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstatus=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const openDb = (file, options = { readOnly: true }) => new DatabaseSync(path.join(aksHome, 'data', file), options);
  return { root, home, aksHome, project, env, run, json, init, openDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('CLI, MCP and API history search exclude role=tool by default and include it when requested', () => {
  const s = sandbox();
  try {
    s.init();
    const transcript = path.join(s.root, 'claude-noise.jsonl');
    const lines = [
      JSON.stringify({ type: 'user', sessionId: 'noise-1', cwd: s.project, message: { content: 'Decision: use ClickHouse for analytics.' }, timestamp: '2026-04-01T00:00:00Z' }),
      JSON.stringify({ type: 'assistant', sessionId: 'noise-1', cwd: s.project, message: { content: [{ type: 'text', text: 'ClickHouse confirmed.' }] }, timestamp: '2026-04-01T00:00:01Z' }),
    ];
    for (let i = 0; i < 6; i += 1) {
      lines.push(JSON.stringify({
        type: 'user',
        sessionId: 'noise-1',
        cwd: s.project,
        message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${i}`, content: `ClickHouse ClickHouse ClickHouse ClickHouse ClickHouse log_${i}` }] },
        timestamp: `2026-04-01T00:00:0${i + 2}Z`,
      }));
    }
    fs.writeFileSync(transcript, `${lines.join('\n')}\n`);

    const ingested = s.run(['ingest', '--claude-code', '--file', transcript]);
    assert.equal(ingested.status, 0, ingested.stderr);

    const cliDefault = s.json(['history', 'ClickHouse', '--limit', '10']);
    assert.ok(cliDefault.items.length >= 2, 'AKS-59 RED: CLI history must return human turns');
    for (const item of cliDefault.items) {
      assert.notEqual(item.role, 'tool', `AKS-59 RED: CLI default output included role=tool: ${item.text}`);
    }

    const cliWithTool = s.json(['history', 'ClickHouse', '--limit', '10', '--include-tool']);
    assert.ok(cliWithTool.items.some((item) => item.role === 'tool'), 'AKS-59 RED: --include-tool must include role=tool');

    const cliRoleTool = s.json(['history', 'ClickHouse', '--role', 'tool', '--limit', '10']);
    assert.equal(cliRoleTool.items.length, 6, 'AKS-59 RED: --role tool must return role=tool rows');

    const mcp = s.run(['mcp'], {
      input: [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'history_search', arguments: { query: 'ClickHouse', limit: 10 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'history_search', arguments: { query: 'ClickHouse', limit: 10, includeTool: true } } }),
      ].join('\n') + '\n',
    });
    assert.equal(mcp.status, 0, mcp.stderr);
    const responses = mcp.stdout.trim().split('\n').map((line) => JSON.parse(line));
    const mcpDefaultText = responses[1].result.content[0].text;
    const mcpWithToolText = responses[2].result.content[0].text;
    assert.doesNotMatch(mcpDefaultText, / tool /, 'AKS-59 RED: MCP history_search default output leaked tool role');
    assert.match(mcpDefaultText, /Decision: use ClickHouse/);
    assert.match(mcpWithToolText, / tool /, 'AKS-59 RED: MCP history_search with includeTool=true must include tool role');

  } finally {
    s.cleanup();
  }
});
