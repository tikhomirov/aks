import test from 'node:test';
import assert from 'node:assert/strict';
import * as registry from '../../src/aks/integrations/registry.mjs';

const cloud = '12345678-1234-1234-1234-123456789012';
const secret = 'fixture-token';
const auth = 'Basic ' + Buffer.from('qa@example.invalid:' + secret).toString('base64');
const account = (product, overrides = {}) => ({
  id: 'qa', provider: product, auth_kind: 'basic', config: '{"email":"qa@example.invalid"}',
  base_url: 'https://api.atlassian.com/ex/' + product + '/' + cloud,
  ...overrides,
});

test('read one Jira Cloud issue, never return unexpected or credential fields', async () => {
  const calls = [];
  const response = {
    id: '10001', key: 'QA-12', ignored: 'unexpected', fields: {
      summary: 'Synthetic note', description: { type: 'doc', version: 1, content: [] }, status: { name: 'To Do' },
      reporter: 'private-reporter',
    },
  };
  const result = await registry.readTrackerCloudObject(account('jira'), 'qa-12', {
    secret,
    fetchImpl: async (url,opt) => {
      calls.push([url,opt.method,opt.redirect,opt.headers.authorization]);
      return Response.json(response);
    },
  });
  assert.deepEqual(calls, [[account('jira').base_url + '/rest/api/3/issue/QA-12?fields=summary,status,description','GET','error',auth]]);
  assert.deepEqual(result, { ok:true, provider:'jira', account:'qa',
    item:{ id:'10001',key:'QA-12',summary:'Synthetic note',status:'To Do',description:response.fields.description } });
});

test('read one Confluence Cloud page and keep only selected fields', async () => {
  const result = await registry.readTrackerCloudObject(account('confluence'), '425987', {
    secret,
    fetchImpl: async (url,opt) => {
      assert.equal(url,account('confluence').base_url + '/wiki/api/v2/pages/425987?body-format=storage');
      assert.equal(opt.method,'GET');
      return Response.json({ id:'425987',title:'Synthetic page',status:'current',spaceId:'10',version:{number:4,authorId:'hidden'},
        authorId:'hidden', body:{storage:{representation:'storage',value:'<p>Text</p>'}} });
    },
  });
  assert.deepEqual(result, { ok:true, provider:'confluence',account:'qa',
    item:{ id:'425987',title:'Synthetic page',status:'current',spaceId:'10',version:4,body:{representation:'storage',value:'<p>Text</p>'} } });
});

test('invalid selectors and deployment settings fail without network', async () => {
  for (const [source,ref,re] of [
    [account('jira'),'../field',/issue key or ID/i],
    [account('confluence'),'12?body-format=atlas_doc_format',/numeric page ID/i],
    [account('jira',{base_url:'https://example.invalid'}),'QA-12',/Cloud gateway/i],
    [account('jira',{auth_kind:'pat'}),'QA-12',/requires Basic/i],
  ]) {
    await assert.rejects(registry.readTrackerCloudObject(source,ref,{
      secret, fetchImpl:()=> {throw new Error('unexpected network call');},
    }),re);
  }
});

test('HTTP errors and mismatched returned IDs do not expose response bodies', async () => {
  for (const [fetchImpl,pattern] of [
    [async()=>new Response(secret,{status:403}),/HTTP 403/],
    [async()=>Response.json({id:'10002',key:'QA-13',fields:{summary:secret}}),/unexpected Cloud API response/i],
  ]) {
    await assert.rejects(registry.readTrackerCloudObject(account('jira'),'QA-12',{secret,fetchImpl}),error=>{
      assert.match(error.message,pattern);
      assert.doesNotMatch(error.message,/fixture-token/);
      return true;
    });
  }
});
