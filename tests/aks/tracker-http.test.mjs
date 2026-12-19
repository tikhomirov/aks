import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient, HttpError } from '../../src/aks/integrations/http.mjs';

function json(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

test('429 retries and honours Retry-After', async () => {
  const sleeps = [];
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? new Response('slow down', { status: 429, headers: { 'retry-after': '2' } })
        : json({ ok: true });
    },
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
  });

  const response = await client.get('/issue/1');

  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [2000]);
  assert.deepEqual(response.data, { ok: true });
});

test('Retry-After accepts an HTTP-date', async () => {
  const nowMs = Date.parse('2026-01-02T03:04:05Z');
  const sleeps = [];
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    now: () => nowMs,
    sleep: async (ms) => { sleeps.push(ms); },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('', {
          status: 503,
          headers: { 'retry-after': new Date(nowMs + 4000).toUTCString() },
        });
      }
      return json({ ok: true });
    },
  });

  await client.get('/issue/2');

  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [4000]);
});

test('401 is not retried', async () => {
  const token = 'plain-token-without-known-prefix';
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    headers: { authorization: `Bearer ${token}` },
    fetchImpl: async () => {
      calls += 1;
      return new Response(`denied for ${token}`, { status: 401, statusText: 'Unauthorized' });
    },
  });

  await assert.rejects(client.get('/secure'), (error) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 401);
    assert.equal(error.message, 'GET https://tracker.test/secure failed: 401 Unauthorized');
    return true;
  });
  assert.equal(calls, 1);
});

test('400, 403 and 404 are not retried', async () => {
  for (const status of [400, 403, 404]) {
    let calls = 0;
    const client = createHttpClient({
      baseUrl: 'https://tracker.test',
      fetchImpl: async () => {
        calls += 1;
        return new Response('', { status });
      },
    });
    await assert.rejects(client.get('/issue'), (error) => error.status === status);
    assert.equal(calls, 1, `${status} must not be retried`);
  }
});

test('timeout aborts the request', async () => {
  let signal;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    timeoutMs: 25,
    retries: 0,
    fetchImpl: (url, init) => {
      signal = init.signal;
      return new Promise((resolve, reject) => {
        // AbortSignal.timeout does not keep the event loop alive; hold it with a
        // referenced timer until the abort fires.
        const keepAlive = setTimeout(() => {}, 10000);
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(init.signal.reason);
        }, { once: true });
      });
    },
  });

  await assert.rejects(client.get('/slow'), /timed out after 25ms/);
  assert.equal(signal.aborted, true);
});

test('authorization header is never echoed', async () => {
  const token = 'plain-token-without-known-prefix';
  const marker = 'response-body-marker';
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    headers: { authorization: `Bearer ${token}` },
    retries: 0,
    fetchImpl: async () => new Response(`${marker} ${token}`, { status: 500, statusText: 'Server Error' }),
  });

  await assert.rejects(client.get('/secure'), (error) => {
    const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.doesNotMatch(serialized, new RegExp(token));
    assert.doesNotMatch(serialized, new RegExp(marker));
    return true;
  });

  const success = createHttpClient({
    baseUrl: 'https://tracker.test',
    headers: { authorization: `Bearer ${token}` },
    fetchImpl: async () => json({ ok: true }),
  });
  const response = await success.get('/secure');
  assert.equal(JSON.stringify(response).includes(token), false);
});

test('retryable statuses back off exponentially with jitter', async () => {
  const sleeps = [];
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
    fetchImpl: async () => {
      calls += 1;
      return calls < 3 ? new Response('', { status: 503 }) : json({ ok: true });
    },
  });

  await client.get('/flaky');

  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test('network errors are retried', async () => {
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      return json({ ok: true });
    },
  });

  const response = await client.get('/flaky');

  assert.equal(calls, 2);
  assert.deepEqual(response.data, { ok: true });
});

test('budget stops retries before the next attempt', async () => {
  let clock = 0;
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    budgetMs: 1000,
    retries: 10,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    random: () => 0.5,
    fetchImpl: async () => {
      calls += 1;
      return new Response('', { status: 503 });
    },
  });

  await assert.rejects(client.get('/down'), /budget of 1000ms exhausted/);
  assert.equal(calls, 2);
});

test('retry limit is respected', async () => {
  let calls = 0;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    retries: 2,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return new Response('', { status: 502 });
    },
  });

  await assert.rejects(client.get('/down'), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.attempts, 3);
    return true;
  });
  assert.equal(calls, 3);
});

test('baseUrl joins paths and JSON parsing tolerates empty and invalid bodies', async () => {
  const urls = [];
  const responses = [
    new Response(null, { status: 204 }),
    new Response(null, { status: 200, headers: { 'content-type': 'application/json' } }),
    new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
  ];
  const client = createHttpClient({
    baseUrl: 'https://tracker.test/api/',
    fetchImpl: async (url) => {
      urls.push(url);
      return responses.shift();
    },
  });

  const empty = await client.get('/issue/1');
  assert.equal(urls[0], 'https://tracker.test/api/issue/1');
  assert.equal(empty.status, 204);
  assert.equal(empty.data, null);
  assert.equal((await client.get('issue/2')).data, null);
  assert.equal((await client.get('issue/3')).data, 'not json');
});

test('POST serializes a JSON body without exposing request headers', async () => {
  let seen;
  const client = createHttpClient({
    baseUrl: 'https://tracker.test',
    headers: { authorization: 'Bearer secret-token' },
    fetchImpl: async (url, init) => {
      seen = init;
      return json({ id: 1 });
    },
  });

  const response = await client.post('/issue', { body: { summary: 'x' } });

  assert.equal(seen.method, 'POST');
  assert.equal(seen.headers['content-type'], 'application/json');
  assert.equal(seen.body, JSON.stringify({ summary: 'x' }));
  assert.equal(JSON.stringify(response).includes('secret-token'), false);
});
