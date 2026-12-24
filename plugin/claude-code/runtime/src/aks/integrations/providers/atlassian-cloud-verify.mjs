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

async function getAtlassianCloud(account, route, {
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
  const [path, valid] = route;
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
  return data;
}


export async function verifyAtlassianCloud(account, options) {
  await getAtlassianCloud(account, ROUTES.get(String(account.provider).toLowerCase()), options);
  return { deployment: 'cloud', capability: 'verify-only' };
}

export async function readAtlassianCloudObject(account, reference, options) {
  const ref = String(reference ?? '').trim();
  if (account.provider.toLowerCase() === 'jira') {
    const key = ref.toUpperCase();
    if (!/^(?:[A-Z][A-Z0-9_]{0,31}-[1-9][0-9]{0,19}|[1-9][0-9]{0,19})$/.test(key)) {
      throw new Error('Jira Cloud read requires an issue key or ID');
    }
    const route = [`/rest/api/3/issue/${key}?fields=summary,status,description`, (data) =>
      (data?.key === key || String(data?.id ?? '') === key) && typeof data?.fields?.summary === 'string'];
    const issue = await getAtlassianCloud(account, route, options);
    const description = issue.fields.description?.type === 'doc' ? issue.fields.description : null;
    return {
      id: String(issue.id), key: issue.key, summary: issue.fields.summary,
      status: typeof issue.fields.status?.name === 'string' ? issue.fields.status.name : null,
      description,
    };
  }
  if (!/^[1-9][0-9]{0,19}$/.test(ref)) throw new Error('Confluence Cloud read requires a numeric page ID');
  const route = [`/wiki/api/v2/pages/${ref}?body-format=storage`, (data) =>
    String(data?.id ?? '') === ref && typeof data?.title === 'string' && data?.status === 'current'];
  const page = await getAtlassianCloud(account, route, options);
  const storage = page.body?.storage;
  return {
    id: String(page.id), title: page.title, status: page.status, spaceId: String(page.spaceId ?? ''),
    version: Number.isSafeInteger(page.version?.number) ? page.version.number : null,
    body: typeof storage?.value === 'string' ? { representation: 'storage', value: storage.value } : null,
  };
}
