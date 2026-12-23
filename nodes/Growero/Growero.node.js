/**
 * Growero n8n node — action node.
 *
 * Operations:
 *   posts: list, get, create, update, delete
 *
 * Real-time event subscription is in the separate GroweroTrigger node.
 *
 * What POST /api/v1/posts accepts today, and so what this node offers:
 *   - LinkedIn, text only. Any other platform is refused by the API with
 *     422 UNSUPPORTED_SCHEDULED_DESTINATION, and media with 422
 *     MEDIA_NOT_SUPPORTED; nothing is scheduled.
 *   - accountId picks the LinkedIn account when more than one is connected
 *     (422 AMBIGUOUS_SCHEDULED_ACCOUNT without it).
 *   - Idempotency-Key makes a retried create return the original post. The node
 *     sends one of its own when the field is empty, for n8n's Retry On Fail.
 *   - list supports cursor pagination + status / platform / from / to / q.
 *   - update edits a post only while it is still scheduled.
 *
 * A workflow saved with an older version of this node may still carry other
 * platforms or media URLs. They are sent as saved, so the API refuses them and
 * the node fails with the API's code: nothing is silently dropped or posted to
 * LinkedIn instead.
 */

// The platforms the API will schedule to. A list, so adding one is one line.
const SCHEDULABLE_PLATFORMS = [
  { name: 'LinkedIn', value: 'linkedin' },
];

/**
 * Turn a failed API call into an error that names the API's own `code` and
 * message, e.g. "Growero API 422 AMBIGUOUS_SCHEDULED_ACCOUNT: ...". n8n's
 * default message for a non-2xx is only the status line.
 */
function groweroError(err) {
  const response = (err && (err.response || (err.cause && err.cause.response))) || {};
  const status = response.status || response.statusCode || (err && (err.httpCode || err.statusCode));
  let body = response.body !== undefined ? response.body : response.data;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = { error: body }; }
  }
  if (!body || typeof body !== 'object') return err;
  const message = body.message || body.error || 'Request failed';
  const out = new Error(`Growero API ${status || ''} ${body.code || ''}: ${message}`.replace(/\s+/g, ' ').trim());
  out.code = body.code || null;
  out.httpCode = status ? String(status) : undefined;
  out.response = body;
  out.cause = err;
  return out;
}

class Growero {
  constructor() {
    this.description = {
      displayName: 'Growero',
      name: 'growero',
      icon: 'file:growero.png',
      group: ['output'],
      version: 1,
      description: 'Schedule and manage Growero social posts via the public API.',
      defaults: { name: 'Growero' },
      inputs: ['main'],
      outputs: ['main'],
      credentials: [
        { name: 'groweroApi', required: true },
      ],
      properties: [
        {
          displayName: 'Resource',
          name: 'resource',
          type: 'options',
          noDataExpression: true,
          options: [{ name: 'Post', value: 'post' }],
          default: 'post',
        },
        {
          displayName: 'Operation',
          name: 'operation',
          type: 'options',
          noDataExpression: true,
          displayOptions: { show: { resource: ['post'] } },
          options: [
            { name: 'List', value: 'list', action: 'List posts' },
            { name: 'Get', value: 'get', action: 'Get a post' },
            { name: 'Create', value: 'create', action: 'Schedule a new post' },
            { name: 'Update', value: 'update', action: 'Update a scheduled post' },
            { name: 'Delete', value: 'delete', action: 'Delete a post' },
          ],
          default: 'list',
        },

        // -------- LIST --------
        {
          displayName: 'Return all',
          name: 'returnAll',
          type: 'boolean',
          default: false,
          description: 'Whether to follow pagination until the end (uses cursor)',
          displayOptions: { show: { resource: ['post'], operation: ['list'] } },
        },
        {
          displayName: 'Limit',
          name: 'limit',
          type: 'number',
          typeOptions: { minValue: 1, maxValue: 200 },
          default: 50,
          displayOptions: { show: { resource: ['post'], operation: ['list'], returnAll: [false] } },
        },
        {
          displayName: 'Filters',
          name: 'filters',
          type: 'collection',
          placeholder: 'Add filter',
          default: {},
          displayOptions: { show: { resource: ['post'], operation: ['list'] } },
          options: [
            {
              displayName: 'Status',
              name: 'status',
              type: 'options',
              default: '',
              options: [
                { name: 'Any', value: '' },
                { name: 'Scheduled', value: 'scheduled' },
                { name: 'Publishing', value: 'publishing' },
                { name: 'Published', value: 'published' },
                { name: 'Partially published', value: 'partially_published' },
                { name: 'Failed', value: 'failed' },
                { name: 'Unknown', value: 'unknown' },
              ],
            },
            {
              displayName: 'Platform',
              name: 'platform',
              type: 'options',
              default: '',
              options: [
                { name: 'Any', value: '' },
                { name: 'LinkedIn', value: 'linkedin' },
                { name: 'X (Twitter)', value: 'x' },
                { name: 'Facebook', value: 'facebook' },
                { name: 'Instagram', value: 'instagram' },
                { name: 'Threads', value: 'threads' },
                { name: 'Bluesky', value: 'bluesky' },
                { name: 'TikTok', value: 'tiktok' },
                { name: 'Reddit', value: 'reddit' },
                { name: 'Pinterest', value: 'pinterest' },
              ],
            },
            { displayName: 'From (ISO 8601)', name: 'from', type: 'string', default: '' },
            { displayName: 'To (ISO 8601)', name: 'to', type: 'string', default: '' },
            { displayName: 'Search text', name: 'q', type: 'string', default: '' },
          ],
        },

        // -------- GET / DELETE --------
        {
          displayName: 'Post ID',
          name: 'postId',
          type: 'string',
          required: true,
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['get', 'delete', 'update'] } },
        },

        // -------- CREATE --------
        {
          displayName: 'Text',
          name: 'text',
          type: 'string',
          typeOptions: { rows: 4 },
          required: true,
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
        },
        {
          displayName: 'Platforms',
          name: 'platforms',
          type: 'multiOptions',
          required: true,
          options: SCHEDULABLE_PLATFORMS,
          default: ['linkedin'],
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
          description: 'The API schedules LinkedIn posts only today. Any other platform is refused (UNSUPPORTED_SCHEDULED_DESTINATION) and nothing is scheduled.',
        },
        {
          displayName: 'LinkedIn account ID',
          name: 'accountId',
          type: 'string',
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
          description: 'The LinkedIn member ID to publish as. Required when more than one LinkedIn account is connected to Growero (the API answers AMBIGUOUS_SCHEDULED_ACCOUNT without it); leave empty with one account.',
        },
        {
          displayName: 'Workspace ID',
          name: 'workspaceId',
          type: 'string',
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
          description: 'Optional. A Growero workspace you can edit.',
        },
        {
          displayName: 'Scheduled at (ISO 8601)',
          name: 'scheduledAt',
          type: 'string',
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
          description: 'Leave empty to publish on the next cron tick.',
        },
        {
          displayName: 'Media URLs (not supported yet)',
          name: 'mediaUrls',
          type: 'string',
          typeOptions: { rows: 3 },
          default: '',
          placeholder: 'Leave empty',
          displayOptions: { show: { resource: ['post'], operation: ['create', 'update'] } },
          description: 'Leave empty. The API schedules text-only posts today: a post with media is refused (MEDIA_NOT_SUPPORTED) and nothing is scheduled.',
        },
        {
          displayName: 'Idempotency key',
          name: 'idempotencyKey',
          type: 'string',
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['create'] } },
          description: 'Optional. When empty, the node makes a key per item for the current execution, so Retry On Fail does not schedule an item twice. Set your own to cover separate executions too: repeating the same key with the same post returns the original post instead of scheduling a second one. The same key with a different post is refused (IDEMPOTENCY_KEY_REUSED).',
        },

        // -------- UPDATE --------
        {
          displayName: 'Text (leave blank to keep)',
          name: 'updateText',
          type: 'string',
          typeOptions: { rows: 4 },
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['update'] } },
        },
        {
          displayName: 'Reschedule to (ISO 8601, blank to keep)',
          name: 'updateScheduledAt',
          type: 'string',
          default: '',
          displayOptions: { show: { resource: ['post'], operation: ['update'] } },
        },
        {
          displayName: 'Replace platforms (blank to keep)',
          name: 'updatePlatforms',
          type: 'multiOptions',
          default: [],
          options: SCHEDULABLE_PLATFORMS,
          description: 'The API schedules LinkedIn posts only today.',
          displayOptions: { show: { resource: ['post'], operation: ['update'] } },
        },
      ],
    };
  }

  async execute() {
    const items = this.getInputData();
    const out = [];

    const parseMediaCsv = (s) => {
      if (!s) return [];
      return String(s).split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    };

    // Every API call goes through here: n8n's helper needs a full URL and knows no
    // base URL, and a refusal has to carry the API's code.
    const call = async ({ path, ...options }) => {
      const { baseUrl } = await this.getCredentials('groweroApi');
      const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
      try {
        return await this.helpers.httpRequestWithAuthentication.call(this, 'groweroApi', { ...options, url });
      } catch (err) {
        throw groweroError(err);
      }
    };

    for (let i = 0; i < items.length; i++) {
      const resource = this.getNodeParameter('resource', i);
      const operation = this.getNodeParameter('operation', i);

      if (resource !== 'post') throw new Error(`Unsupported resource ${resource}`);

      if (operation === 'list') {
        const filters = this.getNodeParameter('filters', i) || {};
        const returnAll = this.getNodeParameter('returnAll', i);
        const limit = returnAll ? 200 : this.getNodeParameter('limit', i);
        let cursor = null;
        let pageNo = 0;
        const collected = [];
        do {
          const qs = { limit };
          if (filters.status) qs.status = filters.status;
          if (filters.platform) qs.platform = filters.platform;
          if (filters.from) qs.from = filters.from;
          if (filters.to) qs.to = filters.to;
          if (filters.q) qs.q = filters.q;
          if (cursor) qs.cursor = cursor;

          const resp = await call({ method: 'GET', path: '/api/v1/posts', qs });
          for (const row of (resp.data || [])) collected.push(row);
          cursor = resp.pagination && resp.pagination.nextCursor;
          pageNo += 1;
          // Hard ceiling to prevent runaway loops.
          if (pageNo > 50) break;
        } while (returnAll && cursor);

        for (const row of collected) out.push({ json: row });
        continue;
      }

      let response;
      if (operation === 'get') {
        const postId = this.getNodeParameter('postId', i);
        response = await call({ method: 'GET', path: `/api/v1/posts/${encodeURIComponent(postId)}` });
      } else if (operation === 'create') {
        let body = {
          text: this.getNodeParameter('text', i),
          platforms: this.getNodeParameter('platforms', i) || [],
        };
        const scheduledAt = this.getNodeParameter('scheduledAt', i);
        if (scheduledAt) body.scheduledAt = scheduledAt;
        const accountId = this.getNodeParameter('accountId', i, '');
        if (accountId) body.accountId = String(accountId).trim();
        const workspaceId = this.getNodeParameter('workspaceId', i, '');
        if (workspaceId) body.workspaceId = String(workspaceId).trim();
        // Sent as saved (see the file header): the API refuses media today.
        const mediaUrls = parseMediaCsv(this.getNodeParameter('mediaUrls', i, ''));
        if (mediaUrls.length) body.mediaUrls = mediaUrls;

        let key = this.getNodeParameter('idempotencyKey', i, '');
        if (!key) {
          // Retry On Fail runs every item again, the scheduled ones included, so an
          // item keeps the key and the body of its first try. The body too: {{ $now }}
          // gives a new time on every try, and the API refuses a known key with a
          // different body. The time in the key separates two n8n databases that
          // reach the same execution id with a copy of one workflow.
          const { $runIndex } = this.getWorkflowDataProxy(i);
          const item = `${this.getExecutionId()}-${this.getNode().id}-${$runIndex}-${i}`;
          const firstTries = this.getContext('node');
          firstTries[item] ??= { key: `${item}-${Date.now()}`, body };
          ({ key, body } = firstTries[item]);
        }

        response = await call({ method: 'POST', path: '/api/v1/posts', body, json: true, headers: { 'Idempotency-Key': key } });
      } else if (operation === 'update') {
        const postId = this.getNodeParameter('postId', i);
        const body = {};
        const t = this.getNodeParameter('updateText', i);
        if (t) body.text = t;
        const s = this.getNodeParameter('updateScheduledAt', i);
        if (s) body.scheduledAt = s;
        const p = this.getNodeParameter('updatePlatforms', i);
        if (Array.isArray(p) && p.length) body.platforms = p;
        const mediaUrls = parseMediaCsv(this.getNodeParameter('mediaUrls', i, ''));
        if (mediaUrls.length) body.mediaUrls = mediaUrls;

        response = await call({ method: 'PATCH', path: `/api/v1/posts/${encodeURIComponent(postId)}`, body, json: true });
      } else if (operation === 'delete') {
        const postId = this.getNodeParameter('postId', i);
        response = await call({ method: 'DELETE', path: `/api/v1/posts/${encodeURIComponent(postId)}` });
        response = response || { deleted: true };
      } else {
        throw new Error(`Unsupported ${resource}/${operation}`);
      }

      out.push({ json: response });
    }
    return [out];
  }
}

module.exports = { Growero, groweroError, SCHEDULABLE_PLATFORMS };
