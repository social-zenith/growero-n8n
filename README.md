# n8n-nodes-growero

[n8n](https://n8n.io) community node for [Growero](https://growero.io) — schedule social posts, list scheduled posts, and react to publish events from any n8n workflow.

**What it schedules today:** LinkedIn text posts. That is what the Growero API accepts; other platforms and media are refused by the API and are not offered by the node. Posts you made in the Growero app on any platform still show up in **List**.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![n8n community node](https://img.shields.io/badge/n8n-community%20node-orange)](https://docs.n8n.io/integrations/community-nodes/)

---

## Why this exists

Growero is an AI-powered social media management platform. This node lets you wire Growero into n8n workflows so you can:

- **Auto-publish** content from any source (RSS feeds, databases, AI generators) to LinkedIn
- **Trigger downstream automations** when a post publishes (notify Slack, log to a sheet, generate a follow-up draft)
- **Bulk-import** scheduled posts from CSVs, spreadsheets, or another scheduler you're migrating from

---

## Installation

### From n8n UI (recommended)
1. Open your n8n instance.
2. Go to **Settings → Community Nodes**.
3. Click **Install**.
4. Enter `n8n-nodes-growero` and confirm the install consent.
5. Wait ~10 seconds; the node appears in the workflow palette.

### From a tarball (self-hosted, advanced)
```bash
docker exec -it <n8n-container> sh -c "cd /home/node/.n8n/nodes && npm install /path/to/n8n-nodes-growero-0.1.0.tgz"
docker restart <n8n-container>
```

### Requirements
- n8n version ≥ 1.0
- Node.js ≥ 18

---

## Authentication

Generate an API key at https://app.growero.io/settings/api-keys.

In n8n:
1. Add a new **Growero API** credential.
2. Paste your API key (format: `growero_live_<...>` for production, `growero_test_<...>` for sandbox).
3. (Optional) Override the **Base URL** if you self-host Growero.
4. n8n automatically tests the credential against `/api/v1/whoami` — green check means good to go.

Your key is stored encrypted in n8n's credential store and is never logged.

---

## Operations

### Resource: **Post**

| Operation | What it does | Required scope |
|---|---|---|
| **List** | Get posts (cursor pagination), filtered by status, platform, date range or text | `posts:read` |
| **Get** | Fetch a single post by ID | `posts:read` |
| **Create** | Schedule a LinkedIn text post | `posts:write` |
| **Update** | Edit the text or time of a post that is still scheduled | `posts:write` |
| **Delete** | Delete a scheduled post | `posts:write` |

API keys need the Growero **Pro** or **Business** plan.

#### Create: fields

| Field | Notes |
|---|---|
| **Text** | Required, up to 3000 characters. |
| **Platforms** | LinkedIn. |
| **LinkedIn account ID** | Required when more than one LinkedIn account is connected to Growero; leave empty with one. |
| **Workspace ID** | Optional. |
| **Scheduled at** | ISO 8601. Empty publishes on the next scheduler tick. |
| **Idempotency key** | Optional. Empty, the node makes a key per item for the current execution, so n8n's **Retry On Fail** does not schedule an item twice. Set your own to cover separate executions too: repeating the key with the same post returns the original post instead of scheduling a second one. |

#### When the API refuses a request

The node fails with the API's own code and message, for example `Growero API 422 AMBIGUOUS_SCHEDULED_ACCOUNT: ...`. Nothing is scheduled when a request is refused.

| Code | Meaning |
|---|---|
| `UNSUPPORTED_SCHEDULED_DESTINATION` | A platform other than LinkedIn was sent (a workflow saved with an older version of this node). |
| `MEDIA_NOT_SUPPORTED` | Media URLs were sent. The API schedules text-only posts today. |
| `AMBIGUOUS_SCHEDULED_ACCOUNT` | Several LinkedIn accounts are connected: set **LinkedIn account ID**. |
| `LINKEDIN_NOT_CONNECTED` | Connect LinkedIn in the Growero app first. |
| `IDEMPOTENCY_KEY_REUSED` | The idempotency key was already used for a different post. |
| `PRO_PLAN_REQUIRED` | The key's account is not on Pro or Business. |
| `MISSING_SCOPE` | The key lacks `posts:read` / `posts:write`. |
| `RATE_LIMITED` | Over 60 requests/min, or 30 writes/min, for this key. |

### Node: **Growero Trigger**

Starts a workflow when a Growero event fires (`post.published`, `post.failed`, `post.created`, `post.updated`, `post.deleted`). Activating the workflow registers a webhook with Growero (the key needs `webhooks:write`); deactivating removes it. Every delivery is verified against its `X-Growero-Signature` before the workflow runs.

### Example workflow — RSS-to-Growero
```
Schedule Trigger (every hour)
  ↓
RSS Feed Read (your blog)
  ↓
Filter (only items < 1 hour old)
  ↓
OpenAI (rewrite for LinkedIn tone)
  ↓
Growero (Post → Create, platform: linkedin)
```

### Example workflow — react to publishes
```
Growero Trigger (event: post.published)
  ↓
Slack (post a message in #marketing)
```

---

## Security

**This package has zero runtime dependencies.** The published tarball contains 5 files (~3.7 KB):
- 1 LICENSE
- 1 credential definition
- 1 node definition
- 1 SVG icon
- 1 package.json

There is no postinstall/preinstall script. Nothing executes at install time. See [SECURITY.md](./SECURITY.md) for the responsible-disclosure process and our supply-chain hardening notes.

### Verifying provenance
Once published with `--provenance`, you can verify the package came from the linked GitHub repo by running:
```bash
npm audit signatures n8n-nodes-growero
```

---

## Roadmap

- [x] **Trigger node**: real-time webhook trigger when a post publishes
- [ ] **More platforms and media**: offered here when the Growero API schedules them
- [ ] **Resource: Webhook** — manage Growero outbound webhooks from n8n
- [ ] **Resource: Inbox** — read comments / mentions, suggest AI replies
- [ ] **Resource: RSS feed** — wire Growero RSS AutoPost from n8n

---

## Support

- 🐛 **Bugs**: https://github.com/social-zenith/growero-n8n/issues
- 📖 **API docs**: https://api.growero.io/api/v1/docs
- 💬 **Help**: support@growero.io

---

## License

[MIT](./LICENSE) © 2026 Yash Khivasara / Growero
