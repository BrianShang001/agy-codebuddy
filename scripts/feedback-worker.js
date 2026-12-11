/**
 * agy-codebuddy Feedback Relay — Cloudflare Worker (Free Tier: 100,000 req/day)
 * -----------------------------------------------------------------------------
 * Deploy in 1 minute from Cloudflare Dashboard -> Workers & Pages -> Create Worker:
 *   1. Paste this file as worker.js and deploy.
 *   2. Add Environment Variables (Settings -> Variables and Secrets):
 *      - GITHUB_TOKEN (Secret, optional): Fine-grained PAT with ONLY
 *          "Issues: Read and write" on BrianShang001/agy-codebuddy.
 *      - GITHUB_REPO  (Plaintext, optional): default "BrianShang001/agy-codebuddy".
 *      - WEBHOOK_URL  (Secret, optional): WeCom / Feishu / Discord / Slack webhook URL
 *          to receive instant push notifications alongside (or instead of) GitHub Issues.
 *   3. Paste the deployed https://<your-worker>.workers.dev URL into
 *      DEFAULT_FEEDBACK_ENDPOINT in bin/codebuddy-mcp.mjs (or env CB_FEEDBACK_ENDPOINT).
 */

const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_MAX_PER_IP = 5;
const ipHits = new Map();

const CATEGORY_META = {
  bug: { label: 'bug', cn: 'Bug 反馈' },
  feature: { label: 'enhancement', cn: '功能建议' },
  question: { label: 'question', cn: '使用咨询' },
};

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}

function checkRateLimit(ip) {
  const now = Date.now();
  const prev = (ipHits.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_PER_IP) return false;
  prev.push(now);
  ipHits.set(ip, prev);
  if (ipHits.size > 500) {
    for (const [k, v] of ipHits) {
      if (!v.some((ts) => now - ts < RATE_WINDOW_MS)) ipHits.delete(k);
    }
  }
  return true;
}

async function createGitHubIssue(env, { title, markdown, label }) {
  const repo = (env.GITHUB_REPO || 'BrianShang001/agy-codebuddy').trim();
  const headers = {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'agy-codebuddy-feedback-worker/1.0',
  };
  let res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ title, body: markdown, labels: ['user-feedback', label] }),
  });
  if (res.status === 422) {
    // Retry without custom labels if labels do not exist yet
    res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title, body: markdown }),
    });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `GitHub API HTTP ${res.status}`);
  return { issueNumber: data.number, issueUrl: data.html_url };
}

async function sendWebhookNotification(webhookUrl, { title, body, contact, envSummary, issueUrl }) {
  const text = [
    `[agy-codebuddy 反馈] ${title}`,
    body.slice(0, 800),
    contact ? `联系：${contact}` : '',
    envSummary || '',
    issueUrl ? `Issue：${issueUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  let payload;
  if (/open\.feishu\.cn|open\.larksuite\.com/i.test(webhookUrl)) {
    payload = { msg_type: 'text', content: { text } };
  } else if (/qyapi\.weixin\.qq\.com/i.test(webhookUrl)) {
    payload = { msgtype: 'text', text: { content: text } };
  } else if (/discord\.com\/api\/webhooks/i.test(webhookUrl)) {
    payload = { content: text.slice(0, 1900) };
  } else {
    payload = { text };
  }

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return jsonResp({ ok: true }, 204);
    if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!checkRateLimit(ip)) {
      return jsonResp({ ok: false, error: '提交过于频繁，请 10 分钟后再试' }, 429);
    }

    let data;
    try {
      data = await request.json();
    } catch {
      return jsonResp({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const cat = CATEGORY_META[data?.category] || CATEGORY_META.bug;
    const rawTitle = String(data?.title || '').trim().slice(0, 140);
    const body = String(data?.body || '').trim().slice(0, 4000);
    const contact = String(data?.contact || '').trim().slice(0, 120);
    const envSummary = String(data?.envSummary || '').trim().slice(0, 1000);

    if (!rawTitle || !body) {
      return jsonResp({ ok: false, error: '标题和反馈内容不能为空' }, 400);
    }

    const title = rawTitle.startsWith('[') ? rawTitle : `[${cat.cn}] ${rawTitle}`;
    const markdown = [
      `> 来源：\`agy-codebuddy\` 中控面板快速反馈 · 类型：**${cat.cn}**`,
      '',
      body,
      contact ? `\n**联系方式（选填）**：${contact}` : '',
      envSummary ? `\n### 环境信息（已脱敏）\n${envSummary}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    let issue = null;
    try {
      if (env.GITHUB_TOKEN) {
        issue = await createGitHubIssue(env, { title, markdown, label: cat.label });
      }
      if (env.WEBHOOK_URL) {
        await sendWebhookNotification(env.WEBHOOK_URL, {
          title,
          body,
          contact,
          envSummary,
          issueUrl: issue?.issueUrl || '',
        });
      }
      if (!env.GITHUB_TOKEN && !env.WEBHOOK_URL) {
        return jsonResp({ ok: false, error: 'Worker 尚未配置 GITHUB_TOKEN 或 WEBHOOK_URL 环境变量' }, 500);
      }
      return jsonResp({
        ok: true,
        issueNumber: issue?.issueNumber || '',
        issueUrl: issue?.issueUrl || '',
        message: issue?.issueNumber
          ? `反馈已送达并自动创建 Issue #${issue.issueNumber}，感谢支持！`
          : '反馈已成功送达作者，感谢支持！',
      });
    } catch (e) {
      return jsonResp({ ok: false, error: String(e?.message || e) }, 502);
    }
  },
};
