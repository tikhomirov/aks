import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../../src/aks/db.mjs';
import { fixture, scenarios, isolatedEnv } from './explicit-ingest.mjs';

// Parse whole-process %file output. -yy annotates dirfds; cwd changes are tracked
// per PID. Never treat an unresolved open target as absence evidence.
export function parseTrace(raw, cwd) {
  const directories = new Map(); const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(/^\s*(\d+)\s+(\w+)\((.*)\)\s+=\s+(.*)$/);
    if (!match) { assert.ok(!/\b(open|openat|openat2|creat)\(/.test(line), `unresolved open: ${line}`); continue; }
    const [,pid,syscall,args,result] = match;
    const current = directories.get(pid) ?? cwd;
    const quoted = [...args.matchAll(/"((?:\\.|[^"\\])*)"/g)];
    const resolve = (item) => {
      let value; try { value = JSON.parse(`"${item[1]}"`); } catch { assert.fail(`unresolved target: ${line}`); }
      assert.ok(!args.slice(item.index + item[0].length).startsWith('...'), `truncated target: ${line}`);
      if (path.isAbsolute(value)) return path.normalize(value);
      const prefix = args.slice(0,item.index);
      const fd = prefix.match(/(?:^|,)\s*(AT_FDCWD(?:<[^>]+>)?|\d+<[^>]+>)\s*,\s*$/);
      const base = fd?.[1].match(/<([^>]+)>/)?.[1] ?? (fd?.[1].startsWith('AT_FDCWD') || !syscall.endsWith('at') && syscall !== 'openat2' ? current : null);
      assert.ok(base && path.isAbsolute(base), `unresolved dirfd: ${line}`);
      return path.resolve(base,value);
    };
    if (syscall === 'chdir' && result === '0') { assert.equal(quoted.length,1); directories.set(pid,resolve(quoted[0])); continue; }
    if (syscall === 'fchdir' && result === '0') { const dir = args.match(/<([^>]+)>/); assert.ok(dir, line); directories.set(pid,dir[1]); continue; }
    const relevant = /^(open|openat|openat2|creat|rename|renameat|renameat2|unlink|unlinkat|access|faccessat|faccessat2|stat|statx|lstat|newfstatat)$/.test(syscall);
    if (!relevant) continue;
    if (/^(open|openat|openat2|creat)$/.test(syscall)) assert.ok(quoted.length >= 1, `open without target: ${line}`);
    for (const item of quoted) entries.push({syscall,target:resolve(item),result,raw:line});
  }
  assert.ok(entries.some(e => /^(open|openat|openat2|creat)$/.test(e.syscall)), 'trace must contain observed opens');
  return entries;
}
function optional(f,e) {
  const db = [f.p.historyDb,f.p.captureDb].some(p => e.target === p || ['-wal','-shm','-journal'].some(s => e.target === p+s));
  // Resolve the effective synthetic config, including merged defaults. Never use
  // the observer's HOME: a configured ~ belongs to the traced child's HOME.
  const configured = loadConfig(f.p).claudeMem.path;
  assert.equal(typeof configured, 'string');
  const source = configured.startsWith('~/') ? path.join(f.env.HOME, configured.slice(2)) : path.resolve(f.cwd, configured);
  assert.ok(source.startsWith(f.root + path.sep), 'external source must stay synthetic');
  const external = [path.join(f.env.HOME,'.local/share/opencode'),path.join(f.env.HOME,'.claude/projects'),path.join(f.env.HOME,'.codex/sessions')].some(p => e.target === p || e.target.startsWith(p+path.sep))
    || ['', '-wal', '-shm', '-journal'].some(suffix => e.target === source + suffix);
  return db || external;
}
function inspect(f, trace) {
  const entries = parseTrace(fs.readFileSync(trace,'utf8'),f.cwd);
  const forbidden = entries.filter(e => optional(f,e) && /^(open|openat|openat2|creat|rename|renameat|renameat2|unlink|unlinkat)$/.test(e.syscall));
  fs.writeFileSync(trace+'.parsed.json',JSON.stringify({entries,forbidden},null,2));
  assert.deepEqual(forbidden,[],'optional file access observed from process birth');
}
for (const name of ['create','replay','reads','invalid','fault']) test(`whole-process optional-open trace: ${name}`,t => {
  const f = fixture(t); f.traced = true;
  scenarios(f,name);
  for (const record of f.records) inspect(f,record.trace);
});
for (const configured of [null, '~/fixture-history/custom.sqlite']) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) test(`trace rejects transient configured source: ${configured ?? 'default'}${suffix}`, t => {
    const f = fixture(t);
    if (configured !== null) {
      const config = JSON.parse(fs.readFileSync(f.p.configFile));
      config.claudeMem = { path: configured };
      fs.writeFileSync(f.p.configFile, JSON.stringify(config));
    }
    const effective = loadConfig(f.p).claudeMem.path;
    const source = path.join(f.env.HOME, effective.slice(2)) + suffix;
    const relative = path.relative(f.cwd, source);
    const trace = path.join(f.root, 'source-calibration.trace');
    // Real filesystem opens exercise the same file boundaries as SQLite sidecars.
    const code = `import fs from 'node:fs';import path from 'node:path';const p=${JSON.stringify(relative)};fs.mkdirSync(path.dirname(p),{recursive:true});fs.closeSync(fs.openSync(p,'w'));fs.unlinkSync(p);`;
    const child = spawnSync('/usr/bin/strace',['-f','-qq','-yy','-s','4096','-e','trace=%file','-o',trace,process.execPath,'--input-type=module','-e',code],{cwd:f.cwd,env:isolatedEnv(f.root),encoding:'utf8',timeout:10000});
    assert.ifError(child.error); assert.equal(child.signal,null); assert.equal(child.status,0,child.stderr);
    const entries = parseTrace(fs.readFileSync(trace,'utf8'), f.cwd);
    assert.ok(entries.some(e => e.target === source && /^(open|openat|openat2|creat)$/.test(e.syscall) && !e.result.startsWith('-1')), 'actual successful source open observed');
    assert.equal(fs.existsSync(source),false);
    assert.throws(() => inspect(f,trace), /optional file access observed from process birth/, 'production classifier must reject transient source access');
  });
}
for (const kind of ['transient-relative-history','failed-capture']) test(`trace calibration: ${kind}`,t => {
  const f = fixture(t); const trace = path.join(f.root,'calibration.trace');
  const relative = path.relative(f.cwd,kind === 'failed-capture' ? f.p.captureDb : f.p.historyDb);
  const code = kind === 'failed-capture'
    ? `import {DatabaseSync} from 'node:sqlite';try {new DatabaseSync(${JSON.stringify(relative)},{readOnly:true});process.exitCode=9;}catch {}`
    : `import {DatabaseSync} from 'node:sqlite';import fs from 'node:fs';const db=new DatabaseSync(${JSON.stringify(relative)});db.close();fs.unlinkSync(${JSON.stringify(relative)});`;
  const child = spawnSync('/usr/bin/strace',['-f','-qq','-yy','-s','4096','-e','trace=%file','-o',trace,process.execPath,'--input-type=module','-e',code],{cwd:f.cwd,env:isolatedEnv(f.root),encoding:'utf8',timeout:10000});
  assert.ifError(child.error); assert.equal(child.signal,null); assert.equal(child.status,0,`instrumentation BLOCKED: ${child.stderr}`);
  const attempts = parseTrace(fs.readFileSync(trace,'utf8'),f.cwd).filter(e => optional(f,e) && /^(open|openat|openat2|creat)$/.test(e.syscall));
  assert.ok(attempts.length > 0,'parser detects optional open despite final absence');
  assert.ok(attempts.some(e => kind === 'failed-capture' ? e.result.startsWith('-1') : !e.result.startsWith('-1')));
  assert.equal(fs.existsSync(kind === 'failed-capture' ? f.p.captureDb : f.p.historyDb),false);
});
