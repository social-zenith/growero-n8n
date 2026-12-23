/**
 * Contract tests for the Growero n8n nodes.
 *
 * The node runs against a real HTTP server started here, standing in for the
 * Growero API. The server records every request, so each case asserts the EXACT
 * request the node sends (method, path, query, headers, JSON body) against the
 * /api/v1 contract, and that the API's refusals reach the workflow with the
 * API's own code.
 *
 *   npm test        (node --test, no dependencies)
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

const { Growero, groweroError, SCHEDULABLE_PLATFORMS } = require('../nodes/Growero/Growero.node.js');
const { GroweroTrigger, verifySignature } = require('../nodes/Growero/GroweroTrigger.node.js');
const { GroweroApi } = require('../credentials/GroweroApi.credentials.js');

const API_KEY = 'growero_test_abcdefghijklmnop';
let server;
let baseUrl;
/** Requests received: { method, path, query, headers, body }. */
let seen = [];
/** The `url` option of every request the action node made, as passed to n8n. */
let sentUrls = [];
/** (request) => { status, body } for the next requests. */
let respond;

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://stub');
      const raw = Buffer.concat(chunks).toString('utf8');
      const request = {
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: raw ? JSON.parse(raw) : undefined,
      };
      seen.push(request);
      const { status = 200, body } = respond(request);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  seen = [];
  sentUrls = [];
  respond = () => ({ status: 200, body: { success: true, data: { id: 'p1' } } });
});

/**
 * What n8n gives a node: parameters per item and an authenticated HTTP helper.
 * A function stands for an expression: it gets the item index and, as in n8n, is
 * evaluated again on every try. `execution` holds what outlives one try: the ids,
 * the run index and the node's context data.
 * The helper applies the credential exactly as GroweroApi.authenticate declares
 * (Authorization: Bearer <key>) and rejects a non-2xx the way n8n does, with the
 * response on the error. Like n8n's, it knows no base URL: a relative URL fails.
 */
function context(parameters, { items = [{ json: {} }], credentialBaseUrl = baseUrl, execution = newExecution() } = {}) {
  const credential = new GroweroApi();
  assert.equal(credential.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
  return {
    getInputData: () => items,
    getNodeParameter: (name, i, fallback) => {
      const value = name in parameters ? parameters[name] : fallback;
      return typeof value === 'function' ? value(i) : value;
    },
    getExecutionId: () => execution.id,
    getNode: () => ({ id: 'node-1', name: 'Growero' }),
    getWorkflowDataProxy: () => ({ $runIndex: execution.runIndex }),
    getContext: (type) => {
      assert.equal(type, 'node');
      return execution.nodeContext;
    },
    getCredentials: async (credentialName) => {
      assert.equal(credentialName, 'groweroApi');
      return { apiKey: API_KEY, baseUrl: credentialBaseUrl };
    },
    helpers: {
      async httpRequestWithAuthentication(credentialName, options) {
        assert.equal(credentialName, 'groweroApi');
        sentUrls.push(options.url);
        const url = new URL(options.url);
        for (const [k, v] of Object.entries(options.qs || {})) url.searchParams.set(k, String(v));
        const response = await fetch(url, {
          method: options.method,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${API_KEY}`,
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(options.headers || {}),
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });
        const text = await response.text();
        const body = text ? JSON.parse(text) : undefined;
        if (!response.ok) {
          throw Object.assign(new Error(`Request failed with status code ${response.status}`), {
            response: { status: response.status, body },
          });
        }
        return body;
      },
    },
  };
}
const newExecution = () => ({ id: '7', runIndex: 0, nodeContext: {} });
const run = (parameters) => new Growero().execute.call(context({ resource: 'post', ...parameters }));
const refusal = (status, code, error) => () => ({ status, body: { success: false, code, error, message: error } });

test('the credential test calls GET /api/v1/whoami with the key as a Bearer token', () => {
  const { request } = new GroweroApi().test;
  assert.equal(request.method, 'GET');
  assert.equal(request.url, '/api/v1/whoami');
  assert.equal(request.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
});

test('create offers only the platforms the API schedules to', () => {
  const properties = new Growero().description.properties;
  const platforms = properties.find((p) => p.name === 'platforms');
  assert.deepEqual(platforms.options, [{ name: 'LinkedIn', value: 'linkedin' }]);
  assert.deepEqual(platforms.default, ['linkedin']);
  assert.deepEqual(properties.find((p) => p.name === 'updatePlatforms').options, SCHEDULABLE_PLATFORMS);
  assert.match(properties.find((p) => p.name === 'mediaUrls').displayName, /not supported/i);
  assert.ok(properties.find((p) => p.name === 'accountId'));
});

test('create sends exactly { text, platforms } for a minimal post', async () => {
  const [[out]] = await run({ operation: 'create', text: 'Hello', platforms: ['linkedin'], scheduledAt: '', mediaUrls: '', idempotencyKey: '' });
  assert.equal(seen.length, 1);
  const [request] = seen;
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/api/v1/posts');
  assert.equal(request.headers.authorization, `Bearer ${API_KEY}`);
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(request.body, { text: 'Hello', platforms: ['linkedin'] });
  assert.deepEqual(out.json, { success: true, data: { id: 'p1' } });
});

test('create sends accountId, workspaceId, scheduledAt and the Idempotency-Key header', async () => {
  await run({
    operation: 'create',
    text: 'Hello',
    platforms: ['linkedin'],
    scheduledAt: '2099-05-11T12:00:00Z',
    accountId: ' urn-li-abc123 ',
    workspaceId: 'ws_1',
    mediaUrls: '',
    idempotencyKey: 'run-42',
  });
  const [request] = seen;
  assert.deepEqual(request.body, {
    text: 'Hello',
    platforms: ['linkedin'],
    scheduledAt: '2099-05-11T12:00:00Z',
    accountId: 'urn-li-abc123',
    workspaceId: 'ws_1',
  });
  assert.equal(request.headers['idempotency-key'], 'run-42');
});

/**
 * Creates posts by the API's idempotency rule: a known key returns the original
 * post for the same body and 422 for another one. The request numbered `failOn`
 * gets a 503. Returns the texts of the posts created.
 */
function schedulingApi({ failOn } = {}) {
  const created = [];
  const byKey = new Map();
  let requests = 0;
  respond = ({ headers, body }) => {
    requests += 1;
    if (requests === failOn) return refusal(503, 'STORAGE_UNAVAILABLE', 'Try again.')();
    const key = headers['idempotency-key'];
    const known = key && byKey.get(key);
    if (known && known.body !== JSON.stringify(body)) return refusal(422, 'IDEMPOTENCY_KEY_REUSED', 'Used with a different request.')();
    if (known) return { status: 200, body: { success: true, data: { id: known.id }, idempotent: true } };
    const id = `p${created.push(body.text)}`;
    if (key) byKey.set(key, { id, body: JSON.stringify(body) });
    return { status: 201, body: { success: true, data: { id } } };
  };
  return created;
}
/** One try of a create node with an item per text, as n8n runs it. */
function createPosts(texts, execution, parameters = {}) {
  return new Growero().execute.call(context(
    { resource: 'post', operation: 'create', platforms: ['linkedin'], idempotencyKey: '', text: (i) => texts[i], ...parameters },
    { items: texts.map((text) => ({ json: { text } })), execution },
  ));
}

test('Retry On Fail schedules each item once when the idempotency key is empty', async () => {
  let clock = 0;
  const expressions = {
    'a fixed time': '2099-05-11T12:00:00Z',
    'a time from $now, new on every try': () => new Date(Date.UTC(2099, 0, 1) + (clock += 1000)).toISOString(),
  };
  for (const [name, scheduledAt] of Object.entries(expressions)) {
    const created = schedulingApi({ failOn: 2 });
    const execution = newExecution();
    const texts = ['Monday', 'Tuesday', 'Wednesday'];
    await assert.rejects(createPosts(texts, execution, { scheduledAt }), /503 STORAGE_UNAVAILABLE/, name);
    const [out] = await createPosts(texts, execution, { scheduledAt });
    assert.deepEqual(created, texts, name);
    assert.deepEqual(out.map((o) => o.json.data.id), ['p1', 'p2', 'p3'], name);
  }
});

test('a node that runs twice in one execution schedules every item of both runs', async () => {
  const created = schedulingApi();
  const execution = newExecution();
  await createPosts(['Monday', 'Tuesday'], execution);
  execution.runIndex = 1; // a loop, or a second branch into the node
  await createPosts(['Thursday', 'Friday'], execution);
  await createPosts(['Saturday'], { ...execution, runIndex: 2 });
  assert.deepEqual(created, ['Monday', 'Tuesday', 'Thursday', 'Friday', 'Saturday']);
});

test('the default key of one execution never matches another\'s, even with the same execution id', async (t) => {
  // A copy of the workflow on a second n8n, or n8n with a new database, counts its
  // executions from 1 again and keeps the node id.
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2099, 0, 1) });
  const created = schedulingApi();
  await createPosts(['Good morning'], newExecution());
  t.mock.timers.tick(1000);
  await createPosts(['Good morning'], newExecution());
  t.mock.timers.tick(1000);
  await createPosts(['Good evening'], newExecution());
  assert.deepEqual(created, ['Good morning', 'Good morning', 'Good evening']);
});

test('a workflow saved with another platform or media is sent as saved and fails with the API\'s code', async () => {
  respond = refusal(422, 'UNSUPPORTED_SCHEDULED_DESTINATION', 'Only LinkedIn can be scheduled through the API.');
  await assert.rejects(
    run({ operation: 'create', text: 'Hello', platforms: ['linkedin', 'x'], mediaUrls: '' }),
    (err) => {
      assert.match(err.message, /^Growero API 422 UNSUPPORTED_SCHEDULED_DESTINATION: Only LinkedIn/);
      assert.equal(err.code, 'UNSUPPORTED_SCHEDULED_DESTINATION');
      return true;
    },
  );
  assert.deepEqual(seen[0].body.platforms, ['linkedin', 'x']); // not rewritten to LinkedIn

  seen = [];
  respond = refusal(422, 'MEDIA_NOT_SUPPORTED', 'Media is not supported through the API yet.');
  await assert.rejects(
    run({ operation: 'create', text: 'Hello', platforms: ['linkedin'], mediaUrls: 'https://a.example/1.png, https://a.example/2.png' }),
    /Growero API 422 MEDIA_NOT_SUPPORTED/,
  );
  assert.deepEqual(seen[0].body.mediaUrls, ['https://a.example/1.png', 'https://a.example/2.png']); // not dropped
});

test('the account refusal a multi-account user gets names accountId', async () => {
  respond = refusal(422, 'AMBIGUOUS_SCHEDULED_ACCOUNT', 'Several LinkedIn accounts are connected. Pass accountId.');
  await assert.rejects(
    run({ operation: 'create', text: 'Hello', platforms: ['linkedin'] }),
    /Growero API 422 AMBIGUOUS_SCHEDULED_ACCOUNT: Several LinkedIn accounts are connected\. Pass accountId\./,
  );
});

test('every operation calls the full URL built from the credential\'s base URL', async () => {
  // n8n applies requestDefaults only to nodes without execute(), so the node has to
  // build the whole URL itself.
  assert.equal(new Growero().description.requestDefaults, undefined);
  const operations = [
    [{ operation: 'list', limit: 5 }, 'GET', '/api/v1/posts'],
    [{ operation: 'get', postId: 'p1' }, 'GET', '/api/v1/posts/p1'],
    [{ operation: 'create', text: 'Hello', platforms: ['linkedin'] }, 'POST', '/api/v1/posts'],
    [{ operation: 'update', postId: 'p1', updateText: 'x' }, 'PATCH', '/api/v1/posts/p1'],
    [{ operation: 'delete', postId: 'p1' }, 'DELETE', '/api/v1/posts/p1'],
  ];
  // The credential test accepts a base URL with a trailing slash, so the node must too.
  for (const credentialBaseUrl of [baseUrl, `${baseUrl}/`]) {
    for (const [parameters, method, path] of operations) {
      seen = [];
      sentUrls = [];
      respond = () => ({ status: 200, body: { success: true, data: [] } });
      await new Growero().execute.call(context({ resource: 'post', ...parameters }, { credentialBaseUrl }));
      assert.deepEqual(sentUrls, [`${baseUrl}${path}`]);
      assert.deepEqual(seen.map((r) => [r.method, r.path]), [[method, path]]);
    }
  }
});

test('list sends limit and filters as query parameters and follows the cursor', async () => {
  const pages = [
    { success: true, data: [{ id: 'a' }, { id: 'b' }], pagination: { nextCursor: 'CUR2', hasMore: true } },
    { success: true, data: [{ id: 'c' }], pagination: { nextCursor: null, hasMore: false } },
  ];
  respond = () => ({ status: 200, body: pages.shift() });
  const [out] = await run({
    operation: 'list',
    returnAll: true,
    filters: { status: 'scheduled', platform: 'linkedin', from: '2099-01-01T00:00:00Z', q: 'launch' },
  });
  assert.deepEqual(out.map((o) => o.json.id), ['a', 'b', 'c']);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].path, '/api/v1/posts');
  assert.deepEqual(seen[0].query, { limit: '200', status: 'scheduled', platform: 'linkedin', from: '2099-01-01T00:00:00Z', q: 'launch' });
  assert.equal(seen[1].query.cursor, 'CUR2');
  assert.equal(seen[0].body, undefined);
});

test('the status filter offers the API\'s whole status vocabulary', () => {
  const filters = new Growero().description.properties.find((p) => p.name === 'filters');
  const statuses = filters.options.find((o) => o.name === 'status').options.map((o) => o.value);
  assert.deepEqual(statuses, ['', 'scheduled', 'publishing', 'published', 'partially_published', 'failed', 'unknown']);
});

test('get, update and delete address one post by its escaped id', async () => {
  await run({ operation: 'get', postId: 'a/b' });
  assert.equal(seen[0].method, 'GET');
  assert.equal(seen[0].path, '/api/v1/posts/a%2Fb');

  seen = [];
  await run({ operation: 'update', postId: 'p1', updateText: 'Edited', updateScheduledAt: '', updatePlatforms: [], mediaUrls: '' });
  assert.equal(seen[0].method, 'PATCH');
  assert.equal(seen[0].path, '/api/v1/posts/p1');
  assert.deepEqual(seen[0].body, { text: 'Edited' });

  seen = [];
  respond = () => ({ status: 204 });
  const [[out]] = await run({ operation: 'delete', postId: 'p1' });
  assert.equal(seen[0].method, 'DELETE');
  assert.equal(seen[0].path, '/api/v1/posts/p1');
  assert.deepEqual(out.json, { deleted: true });
});

test('an edit conflict reaches the workflow with its code', async () => {
  respond = refusal(409, 'IMMUTABLE_STATUS', 'Cannot edit a post in status PUBLISHED');
  await assert.rejects(run({ operation: 'update', postId: 'p1', updateText: 'x' }), (err) => err.code === 'IMMUTABLE_STATUS' && err.httpCode === '409');
});

test('groweroError leaves an error without an API body untouched', () => {
  const network = new Error('getaddrinfo ENOTFOUND api.growero.io');
  assert.equal(groweroError(network), network);
});

test('the trigger verifies the signature Growero sends, over the raw body', () => {
  const secret = 'whsec_test_secret';
  const body = JSON.stringify({ id: 'evt_1', type: 'post.published', created: 1, data: { b: 1, 1: 2 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  assert.equal(verifySignature(secret, body, `t=${t},v1=${v1}`), true);
  assert.equal(verifySignature('whsec_other', body, `t=${t},v1=${v1}`), false);
  assert.equal(verifySignature(secret, body.replace('evt_1', 'evt_2'), `t=${t},v1=${v1}`), false);
  const old = t - 6 * 60;
  const stale = crypto.createHmac('sha256', secret).update(`${old}.${body}`).digest('hex');
  assert.equal(verifySignature(secret, body, `t=${old},v1=${stale}`), false);
});

test('the trigger accepts a signed delivery and emits the event; a forged one gets 401', async () => {
  const secret = 'whsec_test_secret';
  // Integer-like keys: re-serialising the parsed body would reorder them and
  // break the signature, which is why the raw body is what gets verified.
  const raw = '{"id":"evt_9","type":"post.published","created":5,"data":{"b":1,"1":2}}';
  const t = Math.floor(Date.now() / 1000);
  const header = `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
  const ctx = (headers, staticData) => ({
    getRequestObject: () => ({ headers, body: JSON.parse(raw), rawBody: Buffer.from(raw) }),
    getWorkflowStaticData: () => staticData,
  });
  const trigger = new GroweroTrigger();

  const ok = await trigger.webhook.call(ctx({ 'x-growero-signature': header }, { signingSecret: secret }));
  assert.deepEqual(ok.workflowData[0][0].json, { eventId: 'evt_9', eventType: 'post.published', created: 5, data: { 1: 2, b: 1 } });

  const forged = await trigger.webhook.call(ctx({ 'x-growero-signature': `t=${t},v1=${'0'.repeat(64)}` }, { signingSecret: secret }));
  assert.equal(forged.webhookResponse.statusCode, 401);
  const unsigned = await trigger.webhook.call(ctx({}, { signingSecret: secret }));
  assert.equal(unsigned.webhookResponse.statusCode, 401);
});

/** What n8n gives the trigger's webhook methods, with node static data to inspect. */
function triggerContext(staticData, { credentialBaseUrl = baseUrl } = {}) {
  return {
    getNodeWebhookUrl: () => 'https://n8n.example/webhook/growero',
    getNodeParameter: (name) => ({ events: ['post.published', 'post.failed'], description: 'n8n trigger' }[name]),
    getCredentials: async () => ({ baseUrl: credentialBaseUrl, apiKey: API_KEY }),
    getWorkflowStaticData: () => staticData,
    helpers: {
      httpRequest: async (options) => {
        const response = await fetch(options.url, {
          method: options.method,
          headers: { 'Content-Type': 'application/json', ...options.headers },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        if (!response.ok) throw new Error(`Request failed with status code ${response.status}`);
        return response.status === 204 ? undefined : response.json();
      },
    },
  };
}
const { checkExists, create, delete: remove } = new GroweroTrigger().webhookMethods.default;

test('activating the trigger registers the webhook URL and keeps the returned secret', async () => {
  respond = () => ({ status: 201, body: { success: true, data: { id: 'ep_1', signingSecret: 'whsec_once' } } });
  const staticData = {};
  assert.equal(await create.call(triggerContext(staticData)), true);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].path, '/api/v1/webhooks/endpoints');
  assert.equal(seen[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(seen[0].body, {
    url: 'https://n8n.example/webhook/growero', events: ['post.published', 'post.failed'], description: 'n8n trigger',
  });
  assert.deepEqual(staticData, { endpointId: 'ep_1', signingSecret: 'whsec_once' });
});

test('the trigger looks its endpoint up and forgets one Growero no longer has', async () => {
  respond = () => ({ status: 200, body: { success: true, data: [{ id: 'ep_1' }] } });
  assert.equal(await checkExists.call(triggerContext({})), false);
  assert.equal(seen.length, 0); // nothing registered yet, nothing to ask

  const known = { endpointId: 'ep_1', signingSecret: 'whsec_once' };
  assert.equal(await checkExists.call(triggerContext(known)), true);
  assert.deepEqual([seen[0].method, seen[0].path], ['GET', '/api/v1/webhooks/endpoints']);
  assert.equal(seen[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(known, { endpointId: 'ep_1', signingSecret: 'whsec_once' });

  const gone = { endpointId: 'ep_2', signingSecret: 'whsec_old' };
  assert.equal(await checkExists.call(triggerContext(gone)), false);
  assert.deepEqual(gone, {});

  // An API that cannot answer is not proof the endpoint is gone: keep the secret.
  respond = () => ({ status: 500, body: { success: false } });
  assert.equal(await checkExists.call(triggerContext(known)), false);
  assert.deepEqual(known, { endpointId: 'ep_1', signingSecret: 'whsec_once' });
});

test('deactivating the trigger deletes its endpoint and always clears the stored secret', async () => {
  for (const status of [204, 500]) {
    seen = [];
    respond = () => ({ status });
    const staticData = { endpointId: 'ep_1', signingSecret: 'whsec_once' };
    assert.equal(await remove.call(triggerContext(staticData)), true);
    assert.deepEqual([seen[0].method, seen[0].path], ['DELETE', '/api/v1/webhooks/endpoints/ep_1']);
    assert.equal(seen[0].headers.authorization, `Bearer ${API_KEY}`);
    assert.deepEqual(staticData, {});
  }
});

test('the trigger accepts a base URL with a trailing slash, as the credential test does', async () => {
  respond = () => ({ status: 201, body: { success: true, data: { id: 'ep_1', signingSecret: 'whsec_once' } } });
  await create.call(triggerContext({}, { credentialBaseUrl: `${baseUrl}/` }));
  assert.equal(seen[0].path, '/api/v1/webhooks/endpoints');
});
