const GATEWAY = 'api.atlassian.com';
const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const ROUTES = new Map([
  ['jira', ['/rest/api/3/myself', (data) => typeof data?.accountId === 'string' && data.accountId !== '']],
  ['confluence', ['/wiki/api/v2/spaces?limit=1', (data) => Array.isArray(data?.results)]],
]);

export function isAtlassianCloudGateway(account) {
  try {
    return ROUTES.has(String(account?.provider ?? '').toLowerCase())
      && new URL(account.base_url).hostname === GATEWAY;
  } catch {
    return false;
  }
}

export async function verifyAtlassianCloud(account, {
  secret,
  authorization,
  fetchImpl = globalThis.fetch,
  timeoutMs = 12_000,
}) {
  const product = String(account.provider).toLowerCase();
  const base = new URL(account.base_url);
  const scope = new RegExp('^/ex/' + product + '/' + UUID + '/?$', 'i');
  if (base.origin !== 'https://' + GATEWAY || base.username || base.password
    || base.search || base.hash || !scope.test(base.pathname)) {
    throw new Error('Invalid Atlassian Cloud gateway URL; expected https://api.atlassian.com/ex/' + product + '/<cloud-id>');
  }
  if (!secret || !authorization?.startsWith('Basic ')) {
    throw new Error('Atlassian Cloud verification requires Basic email and a scoped API token');
  }
  const [path, valid] = ROUTES.get(product);
  let response;
  try {
    response = await fetchImpl(base.origin + base.pathname.replace(/\/$/, '') + path, {
      method: 'GET',
      redirect: 'error',
      headers: { accept: 'application/json', authorization },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Atlassian Cloud API request failed');
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Atlassian Cloud API returned HTTP ' + Number(response.status));
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Unexpected Cloud API response');
  }
  if (!valid(data)) throw new Error('Unexpected Cloud API response');
  return { deployment: 'cloud', capability: 'verify-only' };
}
