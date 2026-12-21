import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocAdapter, createTrackerAdapter, verifyTrackerAccount,
} from '../../src/aks/integrations/registry.mjs';

const cloud = '12345678-1234-1234-1234-123456789012';
const secret = 'fixture-token';
const auth = 'Basic ' + Buffer.from('qa@example.invalid:' + secret).toString('base64');
const account = (product, overrides = {}) => ({
  id: 'qa', provider: product, auth_kind: 'basic', config: '{"email":"qa@example.invalid"}',
  base_url: 'https://api.atlassian.com/ex/' + product + '/' + cloud,
  ...overrides,
});

for (const [product, path, body] of [
  ['jira', '/rest/api/3/myself', { accountId: 'fixture-only', emailAddress: 'private@example.invalid' }],
  ['confluence', '/wiki/api/v2/spaces?limit=1', { results: [{ name: 'private-space' }] }],
]) {
  test(product + ' Cloud verifies through exact scoped gateway without surfacing payload', async () => {
    const calls = [];
    const result = await verifyTrackerAccount(account(product), {
      secret,
      fetchImpl: async (url, opts) => {
        calls.push([url, opts.method, opts.redirect, opts.headers.authorization]);
        return Response.json(body);
      },
    });
    assert.deepEqual(calls, [[account(product).base_url + path, 'GET', 'error', auth]]);
    assert.equal(result.ok, true);
    assert.equal(result.account, 'qa');
    assert.equal(result.deployment, 'cloud');
    assert.equal(result.capability, 'verify-only');
    assert.doesNotMatch(JSON.stringify(result), /private|fixture-only/);
  });
}

test('invalid API gateway paths and non-Basic auth fail before network', async () => {
  for (const input of [
    account('jira', { base_url: 'https://api.atlassian.com/ex/confluence/' + cloud }),
    account('jira', { base_url: account('jira').base_url + '?next=other' }),
    account('jira', { base_url: 'http://api.atlassian.com/ex/jira/' + cloud }),
    account('confluence', { auth_kind: 'pat' }),
  ]) {
    await assert.rejects(verifyTrackerAccount(input, {
      secret, fetchImpl: () => { throw new Error('unexpected network call'); },
    }), /invalid Atlassian Cloud gateway URL|requires basic/i);
  }
});

test('auth failures and transport exceptions never include token or response bodies', async () => {
  for (const [fetchImpl, pattern] of [
    [async () => new Response(secret, { status: 401 }), /HTTP 401/],
    [async () => { throw new Error(secret); }, /Cloud API request failed/],
    [async () => Response.json({ unexpected: secret }), /unexpected Cloud API response/i],
  ]) {
    await assert.rejects(verifyTrackerAccount(account('jira'), { secret, fetchImpl }), (error) => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /fixture-token/);
      return true;
    });
  }
});

test('verify-only Cloud accounts cannot create normal Data Center adapters', () => {
  assert.throws(() => createTrackerAdapter({ account: account('jira'), secret }), /verify-only/);
  assert.throws(() => createDocAdapter({ account: account('confluence'), secret }), /verify-only/);
});
