#!/usr/bin/env node
/**
 * codebuddy-full-mcp.mjs  ·  v3 (Live Monitor + Logs)
 * ------------------------------------------------------------------
 * 把 CodeBuddy 当作「全职下属」暴露给 MCP 客户端（Antigravity 等）。
 *
 * 能力分六组：
 *   执行    codebuddy_run / codebuddy_status / codebuddy_cancel
 *   监控    codebuddy_monitor (MCP App 侧边栏/全屏实时看板) + 实时日志落盘
 *   会话    codebuddy_sessions / codebuddy_session_history / codebuddy_session_delete
 *   工作区  codebuddy_workspaces / codebuddy_workspace_create
 *   元信息  codebuddy_models / codebuddy_info
 *   自管理  codebuddy_mcp_list / codebuddy_mcp_add / codebuddy_mcp_remove
 *
 * 设计要点：
 *   - 会话/工作区直接读 ~/.codebuddy/projects/**\/*.jsonl（不依赖 CLI 子命令，
 *     那些子命令在 WorkBuddy 占用端口时会 EADDRINUSE）
 *   - 执行走 `codebuddy -p`，随机 --port，stream-json 完整解析：
 *     init / thinking / tool_use / tool_result / text / usage / result / stderr
 *   - 事件同时写入内存环形队列（供 MCP App 增量拉流）与 ~/.codebuddy/bridge-logs/ 磁盘日志
 *   - 子进程环境白名单，避免宿主 CODEBUDDY_* 变量把账号切走
 *   - 长任务用作业模型：先返回 jobId，再用 status 轮询或在原生面板实时围观
 * ------------------------------------------------------------------
 */

import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  statSync,
  readdirSync,
  mkdirSync,
  unlinkSync,
  cpSync,
  rmSync,
  mkdtempSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

// ---------------------------------------------------------------- 基础

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const REPO_OWNER = 'BrianShang001';
const REPO_NAME = 'agy-codebuddy';
// 配置你部署好的 Cloudflare Worker 反馈中转 URL 后，普通用户即可免登录一键直投反馈
const DEFAULT_FEEDBACK_ENDPOINT = (process.env.CB_FEEDBACK_ENDPOINT || '').trim() || 'https://agy-codebuddy-feedback.brian3393054169.workers.dev';

const HOME = os.homedir();
const CB_ROOT = path.join(HOME, '.codebuddy');
const PROJECTS_DIR = path.join(CB_ROOT, 'projects');
const CB_MCP_FILE = path.join(CB_ROOT, 'mcp.json');
const CB_SETTINGS_FILE = path.join(CB_ROOT, 'settings.json');
const WORKBENCH_SETTINGS_FILE = path.join(CB_ROOT, 'agy-workbench-settings.json');
const PLUGIN_BACKUP_DIR = path.join(CB_ROOT, 'plugin-backups');
const LOG_DIR = (process.env.CB_FULL_LOG_DIR || '').trim() || path.join(CB_ROOT, 'bridge-logs');
const LIVE_LOG_FILE = path.join(LOG_DIR, 'live.log');
const ACTIVE_META_FILE = path.join(LOG_DIR, 'active.json');

const MONITOR_URI = 'ui://codebuddy/monitor.html';
const MONITOR_MIME = 'text/html;profile=mcp-app';
const UI_HTML_PATH = (process.env.CB_FULL_UI_HTML || '').trim() || path.resolve(__dirname, '..', 'ui', 'monitor.bundle.html');

function readLocalPluginVersion() {
  for (const name of ['plugin.json', 'package.json']) {
    try {
      const p = path.join(PLUGIN_ROOT, name);
      if (existsSync(p)) {
        const j = JSON.parse(readFileSync(p, 'utf8'));
        if (typeof j.version === 'string' && j.version.trim()) return j.version.trim();
      }
    } catch {}
  }
  return '1.0.0';
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function findCodebuddyCli() {
  const custom = (process.env.CB_CLI_PATH || '').trim();
  if (custom && existsSync(custom)) return custom;

  const candidates = [
    path.join(HOME, 'AppData/Roaming/npm/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js'),
    path.join(HOME, 'AppData/Roaming/npm/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy-headless.js'),
    '/usr/local/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
    '/opt/homebrew/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
    '/usr/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
  ];
  for (const p of candidates) if (existsSync(p)) return p;

  try {
    const npmRoot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      shell: process.platform === 'win32',
    }).trim();
    if (npmRoot) {
      for (const rel of ['dist/codebuddy.js', 'dist/codebuddy-headless.js']) {
        const full = path.join(npmRoot, '@tencent-ai/codebuddy-code', rel);
        if (existsSync(full)) return full;
      }
    }
  } catch {}
  return null;
}
let CLI_JS = findCodebuddyCli();
let cachedCliVersion = '';

function readCliVersion(force = false) {
  if (!force && cachedCliVersion) return cachedCliVersion;
  if (!CLI_JS) CLI_JS = findCodebuddyCli();
  if (!CLI_JS) return '';
  try {
    cachedCliVersion = execFileSync(process.execPath, [CLI_JS, '--version'], {
      encoding: 'utf8',
      timeout: 12000,
      windowsHide: true,
      env: cleanEnv(),
    }).trim();
  } catch {}
  return cachedCliVersion;
}

const DEFAULT_WORKDIR = (process.env.CB_FULL_WORKDIR || '').trim();
const DEFAULT_MODEL = (process.env.CB_FULL_MODEL || '').trim();
const DEFAULT_EFFORT = (process.env.CB_FULL_EFFORT || '').trim();
const DEFAULT_WAIT_MS = Number(process.env.CB_FULL_WAIT_MS || 180_000);
const JOB_MAX_MS = Number(process.env.CB_FULL_MAX_MS || 3_600_000);
const MAX_EVENTS_PER_JOB = 600;
const MAX_LOG_FILES = 120; // ~60 jobs * (.log + .jsonl)
const LIVE_LOG_MAX_BYTES = 5 * 1024 * 1024;

const VALID_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const VALID_PERMISSIONS = new Set(['bypassPermissions', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'default']);

const DEFAULT_PROFILES = [
  {
    id: 'readonly-audit',
    name: '🔍 只读审计 / 审稿',
    model: 'deepseek-v4.1-flash',
    effort: 'high',
    permissionMode: 'plan',
    allowedTools: 'Read,Glob,Grep',
    alwaysNewSession: true,
    appendSystemPrompt: '仅做只读检查、代码审计或资料核对，禁止修改任何文件，结论附带精确文件路径与行号。',
  },
  {
    id: 'fast-fix',
    name: '⚡ 省积分快修',
    model: 'deepseek-v4.1-flash',
    effort: 'low',
    permissionMode: 'acceptEdits',
    allowedTools: '',
    alwaysNewSession: true,
    appendSystemPrompt: '以最小改动直接修复目标问题，不做无关重构，完成后简洁列出修改文件。',
  },
  {
    id: 'deep-build',
    name: '🧠 深度架构攻坚',
    model: 'deepseek-v4-pro',
    effort: 'high',
    permissionMode: 'bypassPermissions',
    allowedTools: '',
    alwaysNewSession: false,
    appendSystemPrompt: '',
  },
];

const DEFAULT_WORKBENCH_SETTINGS = {
  defaultModel: DEFAULT_MODEL || 'deepseek-v4.1-flash',
  fallbackModelEnabled: false,
  fallbackModel: 'glm-5.3-flash',
  defaultEffort: DEFAULT_EFFORT || 'high',
  defaultPermissionMode: 'bypassPermissions',
  defaultWorkDir: DEFAULT_WORKDIR || '',
  alwaysNewSession: false,
  safeDeleteGuard: false,
  streamPartialMessages: false,
  waitMs: DEFAULT_WAIT_MS,
  jobMaxMs: JOB_MAX_MS,
  uiAutoScroll: true,
  uiExpandStepsByDefault: false,
  uiShowCredits: true,
  uiClickablePaths: true,
  feedbackEndpoint: '',
  // Phase 1 & 2 默认开箱即用 + 高级选项栏
  enableExecutionReceipt: true,
  uiShowReviewHandoff: true,
  // 单任务积分上限已写死为无上限（0），不再触发积分熔断
  maxCreditsPerJob: 0,
  maxTurnsPerJob: 0,
  autoHotUpdate: false,
  stallWatchdogEnabled: false,
  stallTimeoutSec: 180,
  stallErrorThreshold: 4,
  stallAutoStop: false,
  blockRmRf: false,
  blockGitForcePush: false,
  blockGitHardReset: false,
  customDisallowedTools: '',
  enableWorktreeOption: false,
  enableGitRollback: false,
  profiles: DEFAULT_PROFILES,
};

function sanitizeProfiles(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) return DEFAULT_PROFILES.map((p) => ({ ...p }));
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(item.name || id).trim().slice(0, 48),
      model: String(item.model || '').trim().slice(0, 64),
      effort: VALID_EFFORTS.has(String(item.effort || '').trim()) ? String(item.effort).trim() : 'high',
      permissionMode: VALID_PERMISSIONS.has(String(item.permissionMode || '').trim()) ? String(item.permissionMode).trim() : 'bypassPermissions',
      allowedTools: String(item.allowedTools || '').trim().slice(0, 200),
      alwaysNewSession: Boolean(item.alwaysNewSession),
      appendSystemPrompt: String(item.appendSystemPrompt || '').trim().slice(0, 800),
    });
  }
  return out.length ? out : DEFAULT_PROFILES.map((p) => ({ ...p }));
}

function sanitizeWorkbenchSettings(raw) {
  const base = { ...DEFAULT_WORKBENCH_SETTINGS, profiles: DEFAULT_PROFILES.map((p) => ({ ...p })) };
  if (!raw || typeof raw !== 'object') return base;
  if (typeof raw.defaultModel === 'string') base.defaultModel = raw.defaultModel.trim();
  if (typeof raw.fallbackModelEnabled === 'boolean') base.fallbackModelEnabled = raw.fallbackModelEnabled;
  if (typeof raw.fallbackModel === 'string') base.fallbackModel = raw.fallbackModel.trim();
  if (typeof raw.defaultEffort === 'string' && VALID_EFFORTS.has(raw.defaultEffort.trim())) {
    base.defaultEffort = raw.defaultEffort.trim();
  }
  if (typeof raw.defaultPermissionMode === 'string' && VALID_PERMISSIONS.has(raw.defaultPermissionMode.trim())) {
    base.defaultPermissionMode = raw.defaultPermissionMode.trim();
  }
  if (typeof raw.defaultWorkDir === 'string') base.defaultWorkDir = raw.defaultWorkDir.trim();
  if (typeof raw.alwaysNewSession === 'boolean') base.alwaysNewSession = raw.alwaysNewSession;
  if (typeof raw.safeDeleteGuard === 'boolean') base.safeDeleteGuard = raw.safeDeleteGuard;
  if (typeof raw.streamPartialMessages === 'boolean') base.streamPartialMessages = raw.streamPartialMessages;
  if (Number.isFinite(Number(raw.waitMs))) {
    base.waitMs = Math.max(0, Math.min(3_600_000, Math.round(Number(raw.waitMs))));
  }
  if (Number.isFinite(Number(raw.jobMaxMs))) {
    base.jobMaxMs = Math.max(60_000, Math.min(14_400_000, Math.round(Number(raw.jobMaxMs))));
  }
  if (typeof raw.uiAutoScroll === 'boolean') base.uiAutoScroll = raw.uiAutoScroll;
  if (typeof raw.uiExpandStepsByDefault === 'boolean') base.uiExpandStepsByDefault = raw.uiExpandStepsByDefault;
  if (typeof raw.uiShowCredits === 'boolean') base.uiShowCredits = raw.uiShowCredits;
  if (typeof raw.uiClickablePaths === 'boolean') base.uiClickablePaths = raw.uiClickablePaths;
  if (typeof raw.feedbackEndpoint === 'string') {
    const ep = raw.feedbackEndpoint.trim();
    if (!ep || /^https?:\/\//i.test(ep)) base.feedbackEndpoint = ep;
  }
  if (typeof raw.enableExecutionReceipt === 'boolean') base.enableExecutionReceipt = raw.enableExecutionReceipt;
  if (typeof raw.uiShowReviewHandoff === 'boolean') base.uiShowReviewHandoff = raw.uiShowReviewHandoff;
  // 写死单任务无积分上限：忽略历史配置里残留的任何 maxCreditsPerJob 数值，杜绝误触发积分熔断
  base.maxCreditsPerJob = 0;
  if (typeof raw.autoHotUpdate === 'boolean') base.autoHotUpdate = raw.autoHotUpdate;
  if (Number.isFinite(Number(raw.maxTurnsPerJob))) {
    base.maxTurnsPerJob = Math.max(0, Math.min(500, Math.round(Number(raw.maxTurnsPerJob))));
  }
  if (typeof raw.stallWatchdogEnabled === 'boolean') base.stallWatchdogEnabled = raw.stallWatchdogEnabled;
  if (Number.isFinite(Number(raw.stallTimeoutSec))) {
    base.stallTimeoutSec = Math.max(30, Math.min(3600, Math.round(Number(raw.stallTimeoutSec))));
  }
  if (Number.isFinite(Number(raw.stallErrorThreshold))) {
    base.stallErrorThreshold = Math.max(2, Math.min(20, Math.round(Number(raw.stallErrorThreshold))));
  }
  if (typeof raw.stallAutoStop === 'boolean') base.stallAutoStop = raw.stallAutoStop;
  if (typeof raw.blockRmRf === 'boolean') base.blockRmRf = raw.blockRmRf;
  if (typeof raw.blockGitForcePush === 'boolean') base.blockGitForcePush = raw.blockGitForcePush;
  if (typeof raw.blockGitHardReset === 'boolean') base.blockGitHardReset = raw.blockGitHardReset;
  if (typeof raw.customDisallowedTools === 'string') base.customDisallowedTools = raw.customDisallowedTools.trim().slice(0, 600);
  if (typeof raw.enableWorktreeOption === 'boolean') base.enableWorktreeOption = raw.enableWorktreeOption;
  if (typeof raw.enableGitRollback === 'boolean') base.enableGitRollback = raw.enableGitRollback;
  if (Array.isArray(raw.profiles)) base.profiles = sanitizeProfiles(raw.profiles);
  return base;
}

function buildEffectiveDisallowedTools(wb, overrideStr = '') {
  const parts = [];
  if (wb.blockRmRf) parts.push('Bash(rm -rf:*)', 'Bash(rm -fr:*)', 'Bash(Remove-Item*-Recurse*-Force:*)');
  if (wb.blockGitForcePush) parts.push('Bash(git push --force:*)', 'Bash(git push -f:*)');
  if (wb.blockGitHardReset) parts.push('Bash(git reset --hard:*)');
  if (wb.customDisallowedTools) parts.push(wb.customDisallowedTools);
  if (overrideStr) parts.push(String(overrideStr).trim());
  return parts.filter(Boolean).join(' ');
}

function resolveProfile(wb, profileId) {
  const id = String(profileId || '').trim();
  if (!id) return null;
  const list = Array.isArray(wb.profiles) ? wb.profiles : DEFAULT_PROFILES;
  return list.find((p) => p.id === id) || null;
}

function loadWorkbenchSettings() {
  try {
    if (existsSync(WORKBENCH_SETTINGS_FILE)) {
      const parsed = JSON.parse(readFileSync(WORKBENCH_SETTINGS_FILE, 'utf8'));
      return sanitizeWorkbenchSettings(parsed);
    }
  } catch {}
  return { ...DEFAULT_WORKBENCH_SETTINGS };
}

function saveWorkbenchSettings(patch) {
  const cur = loadWorkbenchSettings();
  const next = sanitizeWorkbenchSettings({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) });
  mkdirSync(CB_ROOT, { recursive: true });
  writeFileSync(WORKBENCH_SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function resetWorkbenchSettings() {
  const next = { ...DEFAULT_WORKBENCH_SETTINGS };
  mkdirSync(CB_ROOT, { recursive: true });
  writeFileSync(WORKBENCH_SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

const CLI_SETTINGS_DEFAULTS = {
  alwaysThinkingEnabled: true,
  autoCompactEnabled: true,
  fileCheckpointingEnabled: true,
  includeCoAuthoredBy: false,
  enableAllProjectMcpServers: false,
  cleanupPeriodDays: 30,
  sandboxEnabled: false,
  sandboxAutoAllowBash: true,
};

function readRawCliSettingsFile() {
  try {
    if (existsSync(CB_SETTINGS_FILE)) {
      const parsed = JSON.parse(readFileSync(CB_SETTINGS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return {};
}

function readCliSettings() {
  const raw = readRawCliSettingsFile();
  return {
    alwaysThinkingEnabled: typeof raw.alwaysThinkingEnabled === 'boolean' ? raw.alwaysThinkingEnabled : CLI_SETTINGS_DEFAULTS.alwaysThinkingEnabled,
    autoCompactEnabled: typeof raw.autoCompactEnabled === 'boolean' ? raw.autoCompactEnabled : CLI_SETTINGS_DEFAULTS.autoCompactEnabled,
    fileCheckpointingEnabled: typeof raw.fileCheckpointingEnabled === 'boolean' ? raw.fileCheckpointingEnabled : CLI_SETTINGS_DEFAULTS.fileCheckpointingEnabled,
    includeCoAuthoredBy: typeof raw.includeCoAuthoredBy === 'boolean' ? raw.includeCoAuthoredBy : CLI_SETTINGS_DEFAULTS.includeCoAuthoredBy,
    enableAllProjectMcpServers: typeof raw.enableAllProjectMcpServers === 'boolean' ? raw.enableAllProjectMcpServers : CLI_SETTINGS_DEFAULTS.enableAllProjectMcpServers,
    cleanupPeriodDays: Number.isFinite(Number(raw.cleanupPeriodDays)) ? Number(raw.cleanupPeriodDays) : CLI_SETTINGS_DEFAULTS.cleanupPeriodDays,
    sandboxEnabled: typeof raw.sandbox?.enabled === 'boolean' ? raw.sandbox.enabled : CLI_SETTINGS_DEFAULTS.sandboxEnabled,
    sandboxAutoAllowBash: typeof raw.sandbox?.autoAllowBashIfSandboxed === 'boolean' ? raw.sandbox.autoAllowBashIfSandboxed : CLI_SETTINGS_DEFAULTS.sandboxAutoAllowBash,
  };
}

function patchCliSettings(patch) {
  const raw = readRawCliSettingsFile();
  if (!patch || typeof patch !== 'object') return readCliSettings();
  for (const key of [
    'alwaysThinkingEnabled',
    'autoCompactEnabled',
    'fileCheckpointingEnabled',
    'includeCoAuthoredBy',
    'enableAllProjectMcpServers',
  ]) {
    if (typeof patch[key] === 'boolean') raw[key] = patch[key];
  }
  if (Number.isFinite(Number(patch.cleanupPeriodDays))) {
    raw.cleanupPeriodDays = Math.max(1, Math.min(365, Math.round(Number(patch.cleanupPeriodDays))));
  }
  if (typeof patch.sandboxEnabled === 'boolean' || typeof patch.sandboxAutoAllowBash === 'boolean') {
    raw.sandbox = raw.sandbox && typeof raw.sandbox === 'object' ? { ...raw.sandbox } : {};
    if (typeof patch.sandboxEnabled === 'boolean') raw.sandbox.enabled = patch.sandboxEnabled;
    if (typeof patch.sandboxAutoAllowBash === 'boolean') raw.sandbox.autoAllowBashIfSandboxed = patch.sandboxAutoAllowBash;
  }
  mkdirSync(CB_ROOT, { recursive: true });
  writeFileSync(CB_SETTINGS_FILE, JSON.stringify(raw, null, 2), 'utf8');
  return readCliSettings();
}

const KEEP_ENV = /^(PATH|Path|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|SystemRoot|WINDIR|TEMP|TMP|PATHEXT|COMSPEC|USERNAME|USERDOMAIN|LANG|LC_ALL|http_proxy|https_proxy|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|no_proxy)$/;

function cleanEnv(extra = undefined) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.test(k)) out[k] = v;
  out.CODEBUDDY_DISABLE_IDE = '1';
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
  }
  return out;
}

function resolveWorkDir(input) {
  const raw = String(input || '').trim();
  if (raw) return path.resolve(raw);
  const wb = loadWorkbenchSettings();
  return path.resolve(wb.defaultWorkDir || DEFAULT_WORKDIR || process.cwd() || HOME);
}

function makeSessionId(key) {
  const norm = path.resolve(key || HOME).toLowerCase();
  return 'cb-' + createHash('sha1').update(norm).digest('hex').slice(0, 12);
}

function newSessionId() {
  return 'cb-' + randomUUID().replace(/-/g, '').slice(0, 16);
}

function isValidSessionId(id) {
  return /^[A-Za-z0-9][A-Za-z0-9_:-]{0,80}$/.test(String(id || ''));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatStamp(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function formatClock(ts = Date.now()) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function clipText(str, maxLen = 4000) {
  const s = String(str ?? '');
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + `\n…（已截断，共 ${s.length} 字）`;
}

function ensureLogDir() {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function pruneOldLogs() {
  try {
    if (!existsSync(LOG_DIR)) return;
    const files = readdirSync(LOG_DIR)
      .filter((n) => n !== 'live.log' && (n.endsWith('.log') || n.endsWith('.jsonl')))
      .map((n) => {
        const full = path.join(LOG_DIR, n);
        try { return { full, mtimeMs: statSync(full).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of files.slice(MAX_LOG_FILES)) {
      try { unlinkSync(item.full); } catch {}
    }
  } catch {}
}

function rotateLiveLogIfNeeded() {
  try {
    if (!existsSync(LIVE_LOG_FILE)) return;
    const st = statSync(LIVE_LOG_FILE);
    if (st.size > LIVE_LOG_MAX_BYTES) {
      const tail = readFileSync(LIVE_LOG_FILE, 'utf8').slice(-Math.floor(LIVE_LOG_MAX_BYTES / 3));
      writeFileSync(LIVE_LOG_FILE, `--- 日志已自动轮转 (${new Date().toLocaleString()}) ---\n` + tail, 'utf8');
    }
  } catch {}
}

function summarizeToolInput(toolName, input) {
  if (!input || typeof input !== 'object') return '';
  const pick = [
    input.file_path,
    input.path,
    input.command,
    input.pattern,
    input.query,
    input.url,
    input.description,
    input.prompt,
  ].find((v) => typeof v === 'string' && v.trim());
  if (pick) {
    const clean = pick.replace(/\s+/g, ' ').trim();
    if ((toolName === 'Read' || toolName === 'Write' || toolName === 'Edit') && clean.length > 48) {
      const base = path.basename(clean);
      const parent = path.basename(path.dirname(clean));
      return parent ? `${parent}/${base}` : base;
    }
    return clean.length > 88 ? clean.slice(0, 88) + '…' : clean;
  }
  try {
    const s = JSON.stringify(input);
    return s.length > 88 ? s.slice(0, 88) + '…' : s;
  } catch {
    return '';
  }
}

function extractToolResultText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (typeof item === 'string') parts.push(item);
      else if (item && typeof item === 'object') {
        if (typeof item.text === 'string') parts.push(item.text);
        else if (item.type) parts.push(`[${item.type}]`);
      }
    }
    return parts.join('\n');
  }
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    try { return JSON.stringify(content, null, 2); } catch { return String(content); }
  }
  return String(content);
}

// ---------------------------------------------------------------- 会话文件

function sessionFiles({ cwd = '', limit = 200 } = {}) {
  if (!existsSync(PROJECTS_DIR)) return [];
  const slugs = readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const wantCwd = cwd ? path.resolve(cwd).toLowerCase() : '';
  const out = [];
  for (const slug of slugs) {
    const dir = path.join(PROJECTS_DIR, slug);
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      let st;
      try { st = statSync(file); } catch { continue; }
      const item = { file, slug, id: name.replace(/\.jsonl$/, ''), mtimeMs: st.mtimeMs, size: st.size };
      if (wantCwd) {
        const meta = readSessionMeta(file);
        const metaCwd = meta.cwd ? path.resolve(meta.cwd).toLowerCase() : '';
        if (metaCwd !== wantCwd) continue;
        item.meta = meta;
      }
      out.push(item);
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit);
}

function blocksText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim());
    else if (b.type === 'tool_use') parts.push(`[工具 ${b.name || ''}]`);
  }
  return parts.join('\n');
}

function roundCredit(v) {
  return Math.round((Number(v) || 0) * 1000) / 1000;
}

function readSessionMeta(file) {
  const meta = { id: path.basename(file, '.jsonl'), cwd: '', title: '', messages: 0, lastRole: '', lastAt: 0, model: '', totalCredits: null };
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return meta; }
  const seenMsgIds = new Set();
  let creditSum = 0;
  let hasCredit = false;
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    if (d.cwd && !meta.cwd) meta.cwd = d.cwd;
    const pd = d.providerData || {};
    if ((d.model || pd.model) && !meta.model) meta.model = d.model || pd.model;
    if (d.timestamp) meta.lastAt = Math.max(meta.lastAt, Number(d.timestamp) || 0);
    const ru = pd.rawUsage;
    if (ru && typeof ru.credit === 'number') {
      const mid = pd.messageId || d.id || `${d.timestamp}_${creditSum}`;
      if (!seenMsgIds.has(mid)) {
        seenMsgIds.add(mid);
        creditSum += ru.credit;
        hasCredit = true;
      }
    }
    if (d.type !== 'message') continue;
    meta.messages += 1;
    const text = blocksText(d.content);
    if (!meta.title && d.role === 'user' && text) meta.title = text.replace(/\s+/g, ' ').slice(0, 68);
    if (d.role) meta.lastRole = d.role;
  }
  if (hasCredit) meta.totalCredits = roundCredit(creditSum);
  return meta;
}

function readSessionTail(file, limit = 20) {
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    if (d.type !== 'message') continue;
    rows.push({
      role: d.role || '',
      at: Number(d.timestamp) || 0,
      text: blocksText(d.content).slice(0, 1200),
    });
  }
  return rows.slice(-limit);
}

function readSessionTimeline(file, limit = 250) {
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return []; }
  const events = [];
  let seq = 0;
  const seenUsageMsgIds = new Set();
  let curUsage = null;

  const flushTurnUsage = (at) => {
    if (!curUsage) return;
    if (curUsage.hasCredit || curUsage.inputTokens || curUsage.outputTokens) {
      events.push({
        seq: ++seq,
        at: at || curUsage.lastAt || 0,
        kind: 'turn_usage',
        title: curUsage.hasCredit ? `积分 ${roundCredit(curUsage.credits)}` : '用量统计',
        usage: {
          inputTokens: curUsage.inputTokens,
          outputTokens: curUsage.outputTokens,
          cacheReadTokens: curUsage.cacheReadTokens,
          credits: curUsage.hasCredit ? roundCredit(curUsage.credits) : null,
          model: curUsage.model || '',
        },
      });
    }
    curUsage = null;
  };

  const recordUsage = (d, at) => {
    const pd = d.providerData || {};
    const ru = pd.rawUsage;
    const u = pd.usage || d.usage;
    if (!ru && !u) return;
    const mid = pd.messageId || d.id;
    if (mid && seenUsageMsgIds.has(mid)) return;
    if (mid) seenUsageMsgIds.add(mid);
    if (!curUsage) {
      curUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, credits: 0, hasCredit: false, model: '', lastAt: at };
    }
    curUsage.lastAt = at || curUsage.lastAt;
    if (pd.model || d.model) curUsage.model = pd.model || d.model;
    if (ru && typeof ru === 'object') {
      if (Number.isFinite(ru.prompt_tokens)) curUsage.inputTokens += ru.prompt_tokens;
      if (Number.isFinite(ru.completion_tokens)) curUsage.outputTokens += ru.completion_tokens;
      const cacheHit = Number.isFinite(ru.prompt_cache_hit_tokens)
        ? ru.prompt_cache_hit_tokens
        : Number(ru.prompt_tokens_details?.cached_tokens || 0);
      if (Number.isFinite(cacheHit)) curUsage.cacheReadTokens += cacheHit;
      if (typeof ru.credit === 'number') {
        curUsage.credits += ru.credit;
        curUsage.hasCredit = true;
      }
    } else if (u && typeof u === 'object') {
      if (Number.isFinite(u.inputTokens)) curUsage.inputTokens += u.inputTokens;
      if (Number.isFinite(u.outputTokens)) curUsage.outputTokens += u.outputTokens;
      const cached = Number(u.inputTokensDetails?.[0]?.cached_tokens || 0);
      if (Number.isFinite(cached)) curUsage.cacheReadTokens += cached;
    }
  };

  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    const at = Number(d.timestamp) || 0;
    if (d.type === 'message' && d.role === 'user') {
      flushTurnUsage(at);
      const txt = blocksText(d.content);
      if (!txt) continue;
      events.push({
        seq: ++seq,
        at,
        kind: 'prompt',
        title: '派发指令',
        detail: clipText(txt, 4000),
      });
      continue;
    }

    recordUsage(d, at);

    if (d.type === 'message') {
      const txt = blocksText(d.content);
      if (!txt) continue;
      events.push({
        seq: ++seq,
        at,
        kind: 'text',
        title: '模型输出',
        detail: clipText(txt, 4000),
      });
    } else if (d.type === 'reasoning') {
      const txt = blocksText(d.content) || d.text || d.reasoning || d.summary || d.providerData?.reasoning || '';
      if (!txt) continue;
      events.push({
        seq: ++seq,
        at,
        kind: 'thinking',
        title: `思考过程（${String(txt).length} 字）`,
        detail: clipText(txt, 3000),
      });
    } else if (d.type === 'function_call') {
      const toolName = d.name || d.providerData?.name || 'Tool';
      let parsedArgs = d.arguments ?? d.input ?? '';
      if (typeof parsedArgs === 'string') {
        try { parsedArgs = JSON.parse(parsedArgs); } catch {}
      }
      const brief = typeof parsedArgs === 'object' ? summarizeToolInput(toolName, parsedArgs) : String(parsedArgs).slice(0, 80);
      events.push({
        seq: ++seq,
        at,
        kind: 'tool_use',
        toolName,
        toolId: d.callId || d.id || '',
        title: brief ? `${toolName} · ${brief}` : toolName,
        detail: clipText(typeof parsedArgs === 'object' ? JSON.stringify(parsedArgs, null, 2) : String(parsedArgs), 3000),
      });
    } else if (d.type === 'function_call_result') {
      const toolName = d.name || 'Tool';
      const outTxt = extractToolResultText(d.output).replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, '').trim();
      const isError = d.status === 'error' || d.is_error === true;
      const preview = outTxt.replace(/\s+/g, ' ').slice(0, 72);
      events.push({
        seq: ++seq,
        at,
        kind: 'tool_result',
        toolName,
        toolId: d.callId || '',
        isError,
        title: isError
          ? `${toolName} 失败${preview ? ' · ' + preview : ''}`
          : `${toolName} 完成${preview ? ' · ' + preview : ''}`,
        detail: clipText(outTxt, 3000),
      });
    }
  }
  flushTurnUsage(0);
  return events.slice(-limit);
}

function findSessionFile(sessionId) {
  for (const item of sessionFiles({ limit: 2000 })) {
    if (item.id === sessionId) return item.file;
  }
  return '';
}

// ---------------------------------------------------------------- 作业与事件流

const jobs = new Map();

function appendJobLog(job, evt) {
  if (!job.logReady) return;
  try {
    appendFileSync(job.jsonlFile, JSON.stringify(evt) + '\n', 'utf8');
    const tagMap = {
      prompt: '指令',
      init: '启动',
      thinking: '思考',
      tool_use: '工具',
      tool_result: evt.isError ? '失败' : '结果',
      text: '输出',
      usage: '用量',
      stderr: 'STDERR',
      result: evt.isError ? '异常' : '完成',
      system: '系统',
    };
    const tag = tagMap[evt.kind] || evt.kind;
    const head = `[${formatClock(evt.at)}] [${job.id}] [${tag}] ${evt.title}`;
    const body = evt.detail && evt.kind !== 'usage'
      ? '\n  ' + clipText(evt.detail, 1200).replace(/\r?\n/g, '\n  ')
      : '';
    const block = `${head}${body}\n`;
    appendFileSync(job.logFile, block, 'utf8');
    appendFileSync(LIVE_LOG_FILE, block, 'utf8');
  } catch {}
}

function writeActiveMeta(job) {
  if (!job?.logReady) return;
  try {
    const payload = {
      jobId: job.id,
      sessionId: job.sessionId,
      workDir: job.workDir,
      model: job.model || '',
      effort: job.effort || '',
      state: job.state,
      startedAt: job.startedAt,
      endedAt: job.endedAt || 0,
      toolCount: job.tools.length,
      lastAction: job.lastAction || '',
      usage: job.usage,
      logFile: job.logFile,
      jsonlFile: job.jsonlFile,
      updatedAt: Date.now(),
    };
    writeFileSync(ACTIVE_META_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch {}
}

function pushJobEvent(job, payload) {
  const evt = {
    seq: ++job.seq,
    at: payload.at || Date.now(),
    kind: payload.kind || 'system',
    title: String(payload.title || ''),
    detail: payload.detail !== undefined ? clipText(payload.detail, 4000) : '',
    toolName: payload.toolName || undefined,
    toolId: payload.toolId || undefined,
    isError: Boolean(payload.isError) || undefined,
  };
  job.events.push(evt);
  if (job.events.length > MAX_EVENTS_PER_JOB) {
    job.events.shift();
  }
  job.lastActivityAt = evt.at;
  if (evt.kind !== 'usage') {
    job.lastAction = evt.title;
  }
  appendJobLog(job, evt);
  writeActiveMeta(job);
  return evt;
}

function updateUsageFromMeta(job, meta, usageObj) {
  const turnTotal = meta?.['codebuddy.ai/turnUsage']?.total;
  const u = turnTotal?.usage || usageObj;
  if (u && typeof u === 'object') {
    if (Number.isFinite(u.input_tokens)) job.usage.inputTokens = u.input_tokens;
    if (Number.isFinite(u.output_tokens)) job.usage.outputTokens = u.output_tokens;
    if (Number.isFinite(u.cache_read_input_tokens)) job.usage.cacheReadTokens = u.cache_read_input_tokens;
    if (Number.isFinite(u.cache_creation_input_tokens)) job.usage.cacheCreateTokens = u.cache_creation_input_tokens;
  }
  if (turnTotal && Number.isFinite(turnTotal.credits)) {
    job.usage.credits = turnTotal.credits;
  }
  writeActiveMeta(job);
}

// ---------------------------------------------------------------- 服务端会话队列（排入下一条自动接力）

const sessionQueues = new Map(); // sessionId -> [{ id, prompt, workDir, model, effort, permissionMode, profile, createdAt }]

function getQueuesSnapshot() {
  const out = {};
  for (const [sid, list] of sessionQueues.entries()) {
    if (list.length) out[sid] = list.map((it) => ({ ...it }));
  }
  return out;
}

function enqueueSessionPrompt({ sessionId, prompt, workDir, model, effort, permissionMode, profile }) {
  const sid = String(sessionId || '').trim();
  if (!sid) return null;
  const list = sessionQueues.get(sid) || [];
  const item = {
    id: randomUUID().slice(0, 8),
    sessionId: sid,
    prompt: String(prompt || '').trim(),
    workDir: workDir || '',
    model: model || '',
    effort: effort || '',
    permissionMode: permissionMode || '',
    profile: profile || '',
    createdAt: Date.now(),
  };
  list.push(item);
  if (list.length > 10) list.shift();
  sessionQueues.set(sid, list);
  return item;
}

function removeQueuedPrompt(sessionId, itemId) {
  const list = sessionQueues.get(sessionId);
  if (!list) return false;
  const next = list.filter((x) => x.id !== itemId);
  if (next.length) sessionQueues.set(sessionId, next);
  else sessionQueues.delete(sessionId);
  return next.length !== list.length;
}

function clearSessionQueue(sessionId) {
  sessionQueues.delete(sessionId);
}

function drainSessionQueueIfIdle(sessionId) {
  if (!sessionId) return;
  const list = sessionQueues.get(sessionId);
  if (!list || !list.length) return;
  const stillRunning = [...jobs.values()].some((j) => j.sessionId === sessionId && j.state === 'running');
  if (stillRunning) return;
  const next = list.shift();
  if (!list.length) sessionQueues.delete(sessionId);
  if (!next || !next.prompt || !CLI_JS) return;
  const wd = resolveWorkDir(next.workDir);
  if (!existsSync(wd)) return;
  setTimeout(() => {
    try {
      startJob({
        prompt: next.prompt,
        workDir: wd,
        sessionId,
        model: next.model,
        effort: next.effort,
        permissionMode: next.permissionMode,
        profile: next.profile,
        origin: 'user',
      });
    } catch {}
  }, 450);
}

function collectGitSummarySync(workDir) {
  const info = { isGit: false, branch: '', changedFiles: [], diffStat: '' };
  if (!workDir || !existsSync(workDir)) return info;
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (inside !== 'true') return info;
    info.isGit = true;
    try {
      info.branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: workDir,
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {}
    try {
      const st = execFileSync('git', ['status', '--short'], {
        cwd: workDir,
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      info.changedFiles = st
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .slice(0, 30)
        .map((line) => ({
          status: line.slice(0, 2).trim() || 'M',
          path: line.slice(3).trim().replace(/^"|"$/g, ''),
        }));
    } catch {}
    try {
      info.diffStat = execFileSync('git', ['diff', '--stat'], {
        cwd: workDir,
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim().slice(0, 1200);
    } catch {}
  } catch {}
  return info;
}

function buildExecutionReceiptText(job) {
  const durSec = Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000);
  const git = collectGitSummarySync(job.workDir);
  job.gitSummary = git;
  const touched = [...job.touchedFiles];
  const lines = [];
  const metaParts = [
    `session=${job.sessionId}`,
    `job=${job.id}`,
    job.model ? `model=${job.model}` : '',
    job.profile ? `profile=${job.profile}` : '',
    `duration=${durSec}s`,
    job.usage.credits !== null ? `credits=◇${job.usage.credits}` : '',
    `tools=${job.tools.length}`,
  ].filter(Boolean);
  lines.push(`[Execution Receipt] ${metaParts.join(' | ')}`);
  if (touched.length) {
    lines.push(`本轮触碰文件 (${touched.length}): ${touched.slice(0, 12).join(', ')}${touched.length > 12 ? ' …' : ''}`);
  }
  if (git.isGit && git.diffStat) {
    const statLines = git.diffStat.split(/\r?\n/);
    const summaryLine = statLines[statLines.length - 1] || '';
    if (summaryLine) lines.push(`Git (${git.branch || 'HEAD'}): ${summaryLine.trim()}`);
  }
  if (job.watchdogAlert) lines.push(`看门狗提醒: ${job.watchdogAlert}`);
  lines.push(`log=${job.logFile}`);
  return lines.join('\n');
}

function startJob({
  prompt,
  workDir,
  sessionId,
  model,
  effort,
  allowedTools,
  permissionMode,
  addDirs,
  profile = '',
  jsonSchema = '',
  worktree = '',
  maxTurns = 0,
  disallowedTools = '',
  appendSystemPrompt = '',
  origin = 'agent',
}) {
  const wb = loadWorkbenchSettings();
  const prof = resolveProfile(wb, profile);
  const effectivePerm = permissionMode || prof?.permissionMode || wb.defaultPermissionMode || 'bypassPermissions';
  const effectiveModel = model || prof?.model || wb.defaultModel || '';
  const effectiveEffort = effort || prof?.effort || wb.defaultEffort || '';
  const effectiveAllowed = allowedTools || prof?.allowedTools || '';
  const effectiveDisallowed = buildEffectiveDisallowedTools(wb, disallowedTools);
  const effectiveMaxTurns = Number(maxTurns) > 0 ? Math.round(Number(maxTurns)) : (wb.maxTurnsPerJob || 0);
  const effectiveAppendPrompt = [prof?.appendSystemPrompt || '', appendSystemPrompt || ''].filter(Boolean).join('\n\n');
  const effectiveMaxMs = wb.jobMaxMs || JOB_MAX_MS;

  const startedAt = Date.now();
  const id = randomUUID().slice(0, 8);
  const stamp = formatStamp(startedAt);
  const logReady = ensureLogDir();
  if (logReady) {
    pruneOldLogs();
    rotateLiveLogIfNeeded();
  }

  const job = {
    id,
    origin,
    profile: prof?.id || '',
    worktree: typeof worktree === 'string' ? worktree.trim() : (worktree === true ? `cb-${id}` : ''),
    prompt,
    workDir,
    sessionId,
    model: effectiveModel,
    effort: effectiveEffort,
    permissionMode: effectivePerm,
    allowedTools: effectiveAllowed,
    disallowedTools: effectiveDisallowed,
    maxTurns: effectiveMaxTurns,
    // 写死单任务无积分上限，防止任何调用方或历史配置误触发积分熔断
    maxCredits: 0,
    state: 'running',
    startedAt,
    endedAt: 0,
    lastActivityAt: startedAt,
    lastProgressAt: startedAt,
    consecutiveErrors: 0,
    watchdogAlert: '',
    lastAction: '正在启动 CodeBuddy CLI…',
    text: '',
    streamingText: '',
    tools: [],
    touchedFiles: new Set(),
    gitSummary: null,
    toolNameById: new Map(),
    events: [],
    seq: 0,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreateTokens: 0,
      credits: null,
      turns: 0,
    },
    logReady,
    logFile: path.join(LOG_DIR, `${stamp}_${id}.log`),
    jsonlFile: path.join(LOG_DIR, `${stamp}_${id}.jsonl`),
    stderr: '',
    error: null,
    child: null,
    timer: null,
    watchdogTimer: null,
  };

  jobs.set(job.id, job);
  if (jobs.size > 30) {
    const done = [...jobs.values()].filter((j) => j.state !== 'running').sort((a, b) => a.startedAt - b.startedAt)[0];
    if (done) jobs.delete(done.id);
  }

  const tagParts = [origin === 'user' ? '用户干预' : '反重力派发', path.basename(workDir) || workDir];
  if (job.profile) tagParts.push(`preset:${job.profile}`);
  if (job.worktree) tagParts.push(`worktree:${job.worktree}`);
  pushJobEvent(job, {
    kind: 'prompt',
    title: tagParts.join(' · '),
    detail: prompt,
  });

  const port = 40000 + Math.floor(Math.random() * 20000);
  const args = [CLI_JS, '-p', '--port', String(port), '--output-format', 'stream-json', '--verbose'];
  if (wb.streamPartialMessages) args.push('--include-partial-messages');
  args.push('--permission-mode', effectivePerm);
  if (effectiveModel) args.push('--model', effectiveModel);
  if (wb.fallbackModelEnabled && wb.fallbackModel && wb.fallbackModel !== effectiveModel) {
    args.push('--fallback-model', wb.fallbackModel);
  }
  if (effectiveEffort) args.push('--effort', effectiveEffort);
  if (sessionId) args.push('--session-id', sessionId);
  if (effectiveAllowed) {
    args.push('--tools', effectiveAllowed);
    args.push('--allowedTools', effectiveAllowed);
  }
  if (effectiveDisallowed) {
    args.push('--disallowedTools', effectiveDisallowed);
  }
  if (effectiveMaxTurns > 0) {
    args.push('--max-turns', String(effectiveMaxTurns));
  }
  if (jsonSchema) {
    args.push('--json-schema', typeof jsonSchema === 'string' ? jsonSchema : JSON.stringify(jsonSchema));
  }
  if (job.worktree) {
    args.push('--worktree', job.worktree);
  }
  if (effectiveAppendPrompt) {
    args.push('--append-system-prompt', effectiveAppendPrompt);
  }
  args.push('--add-dir', workDir);
  for (const d of addDirs || []) args.push('--add-dir', d);

  const extraEnv = wb.safeDeleteGuard ? { CODEBUDDY_SAFE_DELETE_ENABLED: '1' } : undefined;
  const child = spawn(process.execPath, args, { cwd: workDir, env: cleanEnv(extraEnv), windowsHide: true });
  job.child = child;

  let buf = '';
  const handleLine = (line) => {
    const s = line.trim();
    if (!s.startsWith('{')) return;
    let evt;
    try { evt = JSON.parse(s); } catch { return; }

    if (evt.type === 'system') {
      if (evt.subtype === 'init') {
        if (evt.session_id) job.sessionId = evt.session_id;
        if (evt.model) job.model = evt.model;
        pushJobEvent(job, {
          kind: 'init',
          title: `会话就绪 · ${job.model || '默认模型'}`,
          detail: `session=${job.sessionId}\ncwd=${evt.cwd || job.workDir}\npermission=${evt.permissionMode || job.permissionMode}`,
        });
      } else if (evt.subtype === 'usage_update') {
        updateUsageFromMeta(job, evt._meta, null);
      } else if (evt.subtype === 'status' && evt.status) {
        pushJobEvent(job, {
          kind: 'system',
          title: `状态更新 · ${String(evt.status)}`,
        });
      }
      return;
    }

    if (evt.type === 'stream_event') {
      const inner = evt.event || evt;
      const delta = inner?.delta;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        job.streamingText += delta.text;
        job.lastActivityAt = Date.now();
      } else if (inner?.type === 'message_stop') {
        job.streamingText = '';
      }
      return;
    }

    if (evt.type === 'assistant') {
      job.streamingText = '';
      if (evt.message?.model) job.model = evt.message.model;
      if (evt.message?.usage) updateUsageFromMeta(job, evt._meta, evt.message.usage);
      const content = evt.message?.content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || typeof b !== 'object') continue;
          if ((b.type === 'thinking' || b.type === 'reasoning') && (b.thinking || b.text)) {
            const thought = b.thinking || b.text;
            pushJobEvent(job, {
              kind: 'thinking',
              title: `思考过程（${thought.length} 字）`,
              detail: thought,
            });
          } else if (b.type === 'tool_use') {
            const toolName = b.name || 'Tool';
            const brief = summarizeToolInput(toolName, b.input);
            if (b.id) job.toolNameById.set(b.id, toolName);
            if (/^(Write|Edit|MultiEdit|NotebookEdit|Patch|CreateFile)$/i.test(toolName)) {
              const fp = b.input?.file_path || b.input?.path || '';
              if (typeof fp === 'string' && fp.trim()) job.touchedFiles.add(fp.trim());
            }
            job.lastProgressAt = Date.now();
            job.tools.push({ name: toolName, input: brief, at: Date.now() });
            if (job.tools.length > 120) job.tools.shift();
            pushJobEvent(job, {
              kind: 'tool_use',
              toolName,
              toolId: b.id || '',
              title: brief ? `${toolName} · ${brief}` : toolName,
              detail: b.input ? JSON.stringify(b.input, null, 2) : '',
            });
          } else if (b.type === 'text' && b.text) {
            job.lastProgressAt = Date.now();
            job.text += b.text;
            pushJobEvent(job, {
              kind: 'text',
              title: `模型输出（${b.text.length} 字）`,
              detail: b.text,
            });
          }
        }
      }
      return;
    }

    if (evt.type === 'user') {
      const content = evt.message?.content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_result') {
            const toolName = job.toolNameById.get(b.tool_use_id) || 'Tool';
            const rawText = extractToolResultText(b.content);
            const cleaned = rawText.replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, '').trim();
            const isError = Boolean(b.is_error);
            if (isError) {
              job.consecutiveErrors += 1;
              if (wb.stallWatchdogEnabled && job.consecutiveErrors >= wb.stallErrorThreshold && !job.watchdogAlert) {
                job.watchdogAlert = `看门狗告警：工具连续失败 ${job.consecutiveErrors} 次（最近：${toolName}），疑似陷入重试死循环`;
                pushJobEvent(job, {
                  kind: 'system',
                  isError: true,
                  title: job.watchdogAlert,
                  detail: cleaned.slice(0, 600),
                });
                if (wb.stallAutoStop && job.state === 'running') {
                  job.state = 'stalled';
                  job.error = job.watchdogAlert + '（已按设置自动止损）';
                  try { child.kill('SIGKILL'); } catch {}
                  job.endedAt = Date.now();
                }
              }
            } else {
              job.consecutiveErrors = 0;
              job.lastProgressAt = Date.now();
            }
            const preview = cleaned.replace(/\s+/g, ' ').slice(0, 72);
            pushJobEvent(job, {
              kind: 'tool_result',
              toolName,
              toolId: b.tool_use_id || '',
              isError,
              title: isError
                ? `${toolName} 失败${preview ? ' · ' + preview : ''}`
                : `${toolName} 完成${preview ? ' · ' + preview : ''}`,
              detail: cleaned || rawText,
            });
          }
        }
      }
      return;
    }

    if (evt.type === 'result') {
      job.streamingText = '';
      if (typeof evt.result === 'string' && evt.result.trim()) job.text = evt.result;
      if (evt.session_id) job.sessionId = evt.session_id;
      if (Number.isFinite(evt.num_turns)) job.usage.turns = evt.num_turns;
      updateUsageFromMeta(job, evt._meta, evt.usage);
      job.state = evt.is_error ? 'error' : 'done';
      if (evt.is_error && Array.isArray(evt.errors)) job.error = evt.errors.join('; ');
      const dur = Number.isFinite(evt.duration_ms) ? `${(evt.duration_ms / 1000).toFixed(1)}s` : `${Math.round((Date.now() - job.startedAt) / 1000)}s`;
      const creditNote = job.usage.credits !== null ? ` · 积分 ${job.usage.credits}` : '';
      pushJobEvent(job, {
        kind: 'result',
        isError: Boolean(evt.is_error),
        title: evt.is_error ? `任务失败（${dur}）` : `任务完成（${dur}${creditNote}）`,
        detail: evt.is_error ? (job.error || evt.result || '') : (evt.result || job.text.slice(-1000)),
      });
    }
  };

  child.stdout.on('data', (b) => {
    buf += b.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      handleLine(buf.slice(0, idx));
      buf = buf.slice(idx + 1);
    }
  });

  child.stderr.on('data', (b) => {
    const chunk = b.toString('utf8');
    job.stderr = (job.stderr + chunk).slice(-4000);
    const trimmed = chunk.trim();
    if (trimmed) {
      pushJobEvent(job, {
        kind: 'stderr',
        isError: true,
        title: `STDERR · ${trimmed.split(/\r?\n/)[0].slice(0, 72)}`,
        detail: trimmed,
      });
    }
  });

  child.on('error', (e) => {
    job.state = 'error';
    job.error = `启动失败：${e.message}`;
    job.endedAt = Date.now();
    pushJobEvent(job, { kind: 'result', isError: true, title: '进程启动失败', detail: job.error });
  });

  child.on('close', (code) => {
    if (buf.trim()) handleLine(buf);
    if (job.state === 'running') {
      job.state = code === 0 ? 'done' : 'error';
      if (code !== 0 && !job.error) job.error = job.stderr.slice(-600) || `退出码 ${code}`;
      pushJobEvent(job, {
        kind: 'result',
        isError: job.state !== 'done',
        title: job.state === 'done' ? '进程已结束' : `进程异常退出（code=${code}）`,
        detail: job.error || '',
      });
    }
    job.endedAt = Date.now();
    clearTimeout(job.timer);
    if (job.watchdogTimer) clearInterval(job.watchdogTimer);
    if (job.state === 'done') {
      job.gitSummary = collectGitSummarySync(job.workDir);
      drainSessionQueueIfIdle(job.sessionId);
    }
  });

  child.stdin.on('error', () => {});
  child.stdin.end(prompt, 'utf8');

  if (wb.stallWatchdogEnabled) {
    const stallMs = (wb.stallTimeoutSec || 180) * 1000;
    job.watchdogTimer = setInterval(() => {
      if (job.state !== 'running') {
        clearInterval(job.watchdogTimer);
        return;
      }
      const idleMs = Date.now() - job.lastProgressAt;
      if (idleMs >= stallMs && !job.watchdogAlert) {
        const sec = Math.round(idleMs / 1000);
        job.watchdogAlert = `看门狗告警：已连续 ${sec} 秒无新进展，疑似空转或卡死`;
        pushJobEvent(job, {
          kind: 'system',
          isError: true,
          title: job.watchdogAlert,
          detail: '建议在下方输入框中断干预，或在右侧点击停止止损。',
        });
        if (wb.stallAutoStop) {
          job.state = 'stalled';
          job.error = job.watchdogAlert + '（已按设置自动止损）';
          try { child.kill('SIGKILL'); } catch {}
          job.endedAt = Date.now();
          clearTimeout(job.timer);
          clearInterval(job.watchdogTimer);
          pushJobEvent(job, { kind: 'result', isError: true, title: '看门狗自动止损', detail: job.error });
        }
      }
    }, 15_000);
  }

  job.timer = setTimeout(() => {
    if (job.state === 'running') {
      job.state = 'timeout';
      job.error = `超过 ${Math.round(effectiveMaxMs / 60000)} 分钟未结束，已终止`;
      try { child.kill('SIGKILL'); } catch {}
      job.endedAt = Date.now();
      if (job.watchdogTimer) clearInterval(job.watchdogTimer);
      pushJobEvent(job, { kind: 'result', isError: true, title: '作业超时已终止', detail: job.error });
    }
  }, effectiveMaxMs);

  return job;
}

function jobView(job, withText = false) {
  const v = {
    jobId: job.id,
    origin: job.origin || 'agent',
    profile: job.profile || undefined,
    worktree: job.worktree || undefined,
    state: job.state,
    elapsedSec: Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000),
    startedAt: job.startedAt,
    endedAt: job.endedAt || undefined,
    sessionId: job.sessionId,
    workDir: job.workDir,
    model: job.model || undefined,
    effort: job.effort || undefined,
    permissionMode: job.permissionMode || 'bypassPermissions',
    promptPreview: job.prompt.replace(/\s+/g, ' ').slice(0, 120),
    toolCount: job.tools.length,
    eventCount: job.seq,
    lastAction: job.lastAction,
    recentTools: job.tools.slice(-8).map((t) => (t.input ? `${t.name}(${t.input.slice(0, 32)})` : t.name)),
    touchedFiles: [...(job.touchedFiles || [])].slice(0, 30),
    gitSummary: job.gitSummary || undefined,
    watchdogAlert: job.watchdogAlert || undefined,
    usage: job.usage,
    logFile: job.logReady ? job.logFile : undefined,
    error: job.error || undefined,
  };
  if (withText) v.text = job.text;
  else v.textTail = job.text.slice(-400);
  return v;
}

function buildSnapshotPayload(focusJobId = '', initialView = 'chat') {
  const wb = loadWorkbenchSettings();
  const jobList = [...jobs.values()]
    .sort((a, b) => {
      if (a.state === 'running' && b.state !== 'running') return -1;
      if (b.state === 'running' && a.state !== 'running') return 1;
      return b.startedAt - a.startedAt;
    })
    .map((j) => jobView(j, false));

  const recentSessions = sessionFiles({ limit: 25 }).map((it) => {
    const m = readSessionMeta(it.file);
    return {
      sessionId: m.id,
      title: m.title || '(无标题)',
      cwd: m.cwd || '',
      model: m.model || '',
      messages: m.messages,
      totalCredits: m.totalCredits,
      mtimeMs: it.mtimeMs,
    };
  });

  const wsSet = new Set();
  if (wb.defaultWorkDir && existsSync(wb.defaultWorkDir)) wsSet.add(path.resolve(wb.defaultWorkDir));
  if (DEFAULT_WORKDIR && existsSync(DEFAULT_WORKDIR)) wsSet.add(path.resolve(DEFAULT_WORKDIR));
  for (const j of jobList) if (j.workDir) wsSet.add(j.workDir);
  for (const s of recentSessions) if (s.cwd) wsSet.add(s.cwd);

  return {
    now: Date.now(),
    initialView,
    focusJobId: focusJobId || '',
    pluginVersion: readLocalPluginVersion(),
    cliFound: Boolean(CLI_JS),
    cliVersion: readCliVersion(false),
    authSummary: cachedAuthSummary,
    workbenchSettings: wb,
    runningCount: jobList.filter((j) => j.state === 'running').length,
    logDir: LOG_DIR,
    liveLogFile: LIVE_LOG_FILE,
    defaultWorkDir: resolveWorkDir(''),
    defaultModel: wb.defaultModel || DEFAULT_MODEL || 'deepseek-v4.1-flash',
    defaultEffort: wb.defaultEffort || DEFAULT_EFFORT || 'high',
    models: readModels().models,
    workspaces: [...wsSet].slice(0, 12),
    queues: getQueuesSnapshot(),
    jobs: jobList,
    recentSessions,
  };
}

// ---------------------------------------------------------------- 模型列表

let modelCache = null;

function readModels(force = false) {
  if (!force && modelCache) return modelCache;
  if (!CLI_JS) CLI_JS = findCodebuddyCli();
  const fallback = ['fast-model', 'balanced-model', 'deep-model', 'deepseek-v4-pro', 'deepseek-v4.1-flash', 'glm-5.4', 'glm-5.3-flash', 'kimi-k3.1-pro', 'minimax-m3.1-flash'];
  if (!CLI_JS) return (modelCache = { source: 'fallback', models: fallback });
  try {
    const out = execFileSync(process.execPath, [CLI_JS, '--help'], { encoding: 'utf8', timeout: 20000, windowsHide: true, env: cleanEnv() });
    const m = out.match(/Currently supported:\s*\(([^)]+)\)/);
    if (m) {
      const models = m[1].split(',').map((s) => s.trim()).filter(Boolean);
      if (models.length) return (modelCache = { source: 'cli-help', models });
    }
  } catch {}
  return (modelCache = { source: 'fallback', models: fallback });
}

// ---------------------------------------------------------------- ACP 登录与账号管理

let cachedAuthSummary = null;

function sanitizeUserInfo(u) {
  if (!u || typeof u !== 'object') return null;
  const userName = String(u.userNickname || u.userName || u.nickname || '').trim();
  const userId = String(u.userId || u.uid || '').trim();
  if (!userName && !userId) return null;
  return {
    userId,
    userName,
    enterpriseName: u.enterpriseName ? String(u.enterpriseName) : '',
    authType: u.authType ? String(u.authType) : 'personal',
  };
}

function defaultAuthMethods() {
  return [
    { id: 'internal', name: '微信扫码登录（国内版）' },
    { id: 'external', name: 'Google / GitHub 登录（国际版）' },
    { id: 'selfhosted', name: '企业私有域登录' },
    { id: 'iOA', name: 'iOA 企业登录' },
  ];
}

function runAcpProbe(timeoutMs = 12000) {
  return new Promise((resolve) => {
    if (!CLI_JS) CLI_JS = findCodebuddyCli();
    if (!CLI_JS) {
      resolve({ ok: false, error: '未找到 CodeBuddy CLI，请先安装 @tencent-ai/codebuddy-code' });
      return;
    }

    const child = spawn(process.execPath, [CLI_JS, '--acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: cleanEnv(),
    });

    let buf = '';
    let settled = false;
    let authMethods = defaultAuthMethods();
    let stderrTail = '';

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      resolve(payload);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: '探测账号状态超时（12s）', authMethods });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          if (Array.isArray(msg.result?.authMethods) && msg.result.authMethods.length) {
            authMethods = msg.result.authMethods.map((m) => ({
              id: String(m.id || ''),
              name: String(m.name || m.id || ''),
            }));
          }
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: '_codebuddy.ai/getUserInfo', params: {} }) + '\n');
          } catch (e) {
            finish({ ok: false, error: String(e?.message || e), authMethods });
          }
        } else if (msg.id === 2) {
          const userInfo = sanitizeUserInfo(msg.result?.userInfo);
          finish({ ok: true, userInfo, authMethods });
        }
      }
    });

    child.stderr.on('data', (c) => {
      stderrTail = (stderrTail + c.toString('utf8')).slice(-800);
    });

    child.on('error', (e) => finish({ ok: false, error: e.message, authMethods }));
    child.on('close', () => {
      if (!settled) finish({ ok: false, error: stderrTail.trim() || 'ACP 探测进程提前退出', authMethods });
    });

    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: 1,
            clientCapabilities: {},
            clientInfo: { name: 'agy-codebuddy', version: readLocalPluginVersion() },
          },
        }) + '\n'
      );
    } catch (e) {
      finish({ ok: false, error: String(e?.message || e), authMethods });
    }
  });
}

async function getAuthStatusPayload() {
  if (!CLI_JS) CLI_JS = findCodebuddyCli();
  const envKeySource = process.env.CODEBUDDY_AUTH_TOKEN
    ? 'CODEBUDDY_AUTH_TOKEN'
    : process.env.CODEBUDDY_API_KEY
      ? 'CODEBUDDY_API_KEY'
      : '';
  const cliVersion = readCliVersion(false);
  const probe = CLI_JS ? await runAcpProbe(12000) : { ok: false, error: '未安装 CodeBuddy CLI', authMethods: defaultAuthMethods() };
  const userInfo = probe.userInfo || null;
  const loggedIn = Boolean(userInfo || envKeySource);
  const authSource = userInfo ? 'login' : envKeySource ? 'env' : 'none';

  const summary = {
    checkedAt: Date.now(),
    cliFound: Boolean(CLI_JS),
    cliPath: CLI_JS || '',
    cliVersion,
    loggedIn,
    authSource,
    envKeySource,
    userInfo,
    authMethods: probe.authMethods || defaultAuthMethods(),
    error: probe.ok ? '' : (probe.error || ''),
    activeLogin: activeLoginView(),
  };
  cachedAuthSummary = {
    checkedAt: summary.checkedAt,
    loggedIn: summary.loggedIn,
    authSource: summary.authSource,
    userName: userInfo?.userName || '',
    authType: userInfo?.authType || '',
  };
  return summary;
}

let activeLogin = null;

function activeLoginView() {
  if (!activeLogin) return { state: 'idle' };
  return {
    state: activeLogin.state,
    methodId: activeLogin.methodId,
    authUrl: activeLogin.authUrl || '',
    startedAt: activeLogin.startedAt,
    elapsedSec: Math.round((Date.now() - activeLogin.startedAt) / 1000),
    userInfo: activeLogin.userInfo || null,
    error: activeLogin.error || '',
  };
}

function cleanupActiveLogin(nextState = 'cancelled') {
  if (!activeLogin) return;
  const cur = activeLogin;
  clearTimeout(cur.timer);
  try { cur.child?.kill('SIGKILL'); } catch {}
  cur.child = null;
  if (cur.state === 'starting' || cur.state === 'awaiting_browser') {
    cur.state = nextState;
  }
}

async function startAcpLogin(methodId = 'internal') {
  if (!CLI_JS) CLI_JS = findCodebuddyCli();
  if (!CLI_JS) {
    return { ok: false, error: '找不到 CodeBuddy CLI，请先安装 @tencent-ai/codebuddy-code', activeLogin: { state: 'error', error: '找不到 CodeBuddy CLI' } };
  }
  const allowed = new Set(['internal', 'external', 'selfhosted', 'iOA']);
  const method = allowed.has(methodId) ? methodId : 'internal';

  cleanupActiveLogin('cancelled');

  const session = {
    state: 'starting',
    methodId: method,
    authUrl: '',
    startedAt: Date.now(),
    userInfo: null,
    error: '',
    child: null,
    timer: null,
  };
  activeLogin = session;

  const child = spawn(process.execPath, [CLI_JS, '--acp'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: cleanEnv(),
  });
  session.child = child;

  // 最多等待 5 分钟完成浏览器扫码/授权
  session.timer = setTimeout(() => {
    if (session.state === 'starting' || session.state === 'awaiting_browser') {
      session.state = 'error';
      session.error = '登录等待超时（5 分钟），请重新发起登录';
      try { child.kill('SIGKILL'); } catch {}
      session.child = null;
    }
  }, 300_000);

  let urlResolver = null;
  const waitUrlPromise = new Promise((resolve) => {
    urlResolver = resolve;
    setTimeout(() => resolve('timeout'), 15_000);
  });

  let buf = '';
  let stderrTail = '';

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }

      if (msg.id === 1 && !msg.error) {
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: method } }) + '\n');
        } catch (e) {
          session.state = 'error';
          session.error = String(e?.message || e);
          urlResolver?.('error');
        }
        continue;
      }

      if (msg.method === '_codebuddy.ai/authUrl' && msg.params?.authUrl) {
        session.authUrl = String(msg.params.authUrl);
        if (session.state === 'starting') session.state = 'awaiting_browser';
        urlResolver?.('url');
        continue;
      }

      if (msg.id === 2) {
        clearTimeout(session.timer);
        if (msg.error) {
          session.state = 'error';
          session.error = String(msg.error?.message || JSON.stringify(msg.error));
        } else {
          const ui = sanitizeUserInfo(msg.result?._meta?.['codebuddy.ai/userinfo'] || msg.result?.userInfo);
          session.state = 'success';
          session.userInfo = ui;
          modelCache = null;
          cachedAuthSummary = {
            checkedAt: Date.now(),
            loggedIn: true,
            authSource: 'login',
            userName: ui?.userName || '已登录用户',
            authType: ui?.authType || 'personal',
          };
        }
        try { child.kill('SIGKILL'); } catch {}
        session.child = null;
        urlResolver?.('done');
      }
    }
  });

  child.stderr.on('data', (c) => {
    stderrTail = (stderrTail + c.toString('utf8')).slice(-800);
  });

  child.on('error', (e) => {
    session.state = 'error';
    session.error = e.message;
    clearTimeout(session.timer);
    session.child = null;
    urlResolver?.('error');
  });

  child.on('close', () => {
    if (session.state === 'starting' || session.state === 'awaiting_browser') {
      session.state = 'error';
      session.error = stderrTail.trim() || '登录流程已中断';
      clearTimeout(session.timer);
      session.child = null;
      urlResolver?.('closed');
    }
  });

  try {
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'agy-codebuddy', version: readLocalPluginVersion() },
        },
      }) + '\n'
    );
  } catch (e) {
    session.state = 'error';
    session.error = String(e?.message || e);
    return { ok: false, error: session.error, activeLogin: activeLoginView() };
  }

  await waitUrlPromise;
  return {
    ok: session.state !== 'error',
    error: session.error || '',
    activeLogin: activeLoginView(),
  };
}

// ---------------------------------------------------------------- 环境体检、烟雾测试与日志清理

function getDirStats(dirPath) {
  let files = 0;
  let bytes = 0;
  try {
    if (!existsSync(dirPath)) return { files, bytes };
    for (const name of readdirSync(dirPath)) {
      const full = path.join(dirPath, name);
      try {
        const st = statSync(full);
        if (st.isFile()) {
          files++;
          bytes += st.size;
        }
      } catch {}
    }
  } catch {}
  return { files, bytes };
}

function runDoctorReport() {
  if (!CLI_JS) CLI_JS = findCodebuddyCli();
  const checks = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'Node.js 运行时',
    status: nodeMajor >= 20 ? 'ok' : 'fail',
    detail: `v${process.versions.node}（要求 >= 20.0.0）`,
  });

  const cliVer = readCliVersion(true);
  checks.push({
    name: 'CodeBuddy CLI',
    status: CLI_JS ? 'ok' : 'fail',
    detail: CLI_JS ? `v${cliVer || 'unknown'} · ${CLI_JS}` : '未检测到，请执行 npm i -g @tencent-ai/codebuddy-code',
  });

  const uiReady = existsSync(UI_HTML_PATH);
  checks.push({
    name: 'MCP App UI 资源',
    status: uiReady ? 'ok' : 'fail',
    detail: uiReady ? `${(statSync(UI_HTML_PATH).size / 1024).toFixed(1)} KiB · ${UI_HTML_PATH}` : `缺失：${UI_HTML_PATH}`,
  });

  const isGitRepo = existsSync(path.join(PLUGIN_ROOT, '.git'));
  checks.push({
    name: '插件运行目录',
    status: 'ok',
    detail: `v${readLocalPluginVersion()} (${isGitRepo ? 'Git 仓库模式' : '插件目录模式'}) · ${PLUGIN_ROOT}`,
  });

  const logStats = getDirStats(LOG_DIR);
  checks.push({
    name: '实时日志目录',
    status: 'ok',
    detail: `${logStats.files} 个文件 · ${(logStats.bytes / 1024).toFixed(1)} KiB · ${LOG_DIR}`,
  });

  const runningCount = [...jobs.values()].filter((j) => j.state === 'running').length;
  checks.push({
    name: '活跃作业与模型列表',
    status: 'ok',
    detail: `运行中作业 ${runningCount} 个 · 可用模型 ${readModels().models.length} 个`,
  });

  return {
    checkedAt: Date.now(),
    pluginVersion: readLocalPluginVersion(),
    pluginRoot: PLUGIN_ROOT,
    installMode: isGitRepo ? 'git' : 'plugin-dir',
    logDir: LOG_DIR,
    logStats,
    settingsFile: WORKBENCH_SETTINGS_FILE,
    cliSettingsFile: CB_SETTINGS_FILE,
    checks,
  };
}

function cleanBridgeLogs() {
  const activeLogFiles = new Set();
  for (const j of jobs.values()) {
    if (j.state === 'running') {
      if (j.logFile) activeLogFiles.add(path.resolve(j.logFile));
      if (j.jsonlFile) activeLogFiles.add(path.resolve(j.jsonlFile));
    }
  }
  let removed = 0;
  let freedBytes = 0;
  if (existsSync(LOG_DIR)) {
    for (const name of readdirSync(LOG_DIR)) {
      if (name === 'active.json') continue;
      const full = path.resolve(LOG_DIR, name);
      if (activeLogFiles.has(full)) continue;
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        if (name === 'live.log') {
          freedBytes += st.size;
          writeFileSync(full, '', 'utf8');
          removed++;
        } else if (name.endsWith('.log') || name.endsWith('.jsonl')) {
          freedBytes += st.size;
          unlinkSync(full);
          removed++;
        }
      } catch {}
    }
  }
  return { ok: true, removed, freedBytes, logStats: getDirStats(LOG_DIR) };
}

function runSmokeTest(requestedModel = '') {
  return new Promise((resolve) => {
    if (!CLI_JS) CLI_JS = findCodebuddyCli();
    if (!CLI_JS) {
      resolve({ ok: false, error: '找不到 CodeBuddy CLI' });
      return;
    }
    const wb = loadWorkbenchSettings();
    const model = String(requestedModel || wb.defaultModel || '').trim();
    const port = 40000 + Math.floor(Math.random() * 20000);
    const args = [
      CLI_JS,
      '-p',
      '--port', String(port),
      '--output-format', 'stream-json',
      '--permission-mode', 'plan',
      '--tools', '',
      '--no-session-persistence',
    ];
    if (model) args.push('--model', model);
    const startedAt = Date.now();
    const child = spawn(process.execPath, args, {
      cwd: resolveWorkDir(''),
      env: cleanEnv(),
      windowsHide: true,
    });

    let buf = '';
    let stderr = '';
    let settled = false;
    let reply = '';
    let resolvedModel = model;
    let credits = null;

    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      resolve({ ...res, latencyMs: Date.now() - startedAt });
    };

    const timer = setTimeout(() => {
      done({ ok: false, model: resolvedModel, error: '连通性测试超时（35s）' });
    }, 35_000);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let evt;
        try { evt = JSON.parse(line); } catch { continue; }
        if (evt.type === 'system' && evt.subtype === 'init' && evt.model) resolvedModel = evt.model;
        if (evt.type === 'assistant') {
          if (evt.message?.model) resolvedModel = evt.message.model;
          for (const b of evt.message?.content || []) {
            if (b?.type === 'text' && b.text) reply += b.text;
          }
        }
        if (evt.type === 'result') {
          const tt = evt._meta?.['codebuddy.ai/turnUsage']?.total;
          if (tt && Number.isFinite(tt.credits)) credits = tt.credits;
          if (typeof evt.result === 'string' && evt.result.trim()) reply = evt.result.trim();
          if (evt.is_error) {
            const errMsg = Array.isArray(evt.errors) ? evt.errors.join('; ') : (evt.result || '请求返回错误');
            done({ ok: false, model: resolvedModel, credits, error: errMsg });
          } else {
            done({ ok: true, model: resolvedModel, credits, reply: reply.slice(0, 200) });
          }
        }
      }
    });

    child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-800); });
    child.on('error', (e) => done({ ok: false, model: resolvedModel, error: e.message }));
    child.on('close', (code) => {
      if (!settled) {
        done({ ok: code === 0 && Boolean(reply), model: resolvedModel, credits, reply: reply.slice(0, 200), error: code !== 0 ? (stderr.trim() || `退出码 ${code}`) : '' });
      }
    });

    child.stdin.on('error', () => {});
    child.stdin.end('Reply with exactly: OK', 'utf8');
  });
}

// ---------------------------------------------------------------- 版本检查与一键升级

async function fetchJsonSafe(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': `agy-codebuddy/${readLocalPluginVersion()}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } catch (fetchErr) {
    if (fetchErr?.status) throw fetchErr;
    // 国内/企业代理环境下 Node fetch 可能未读取代理，自动回退至系统自带 curl
    const sec = Math.max(3, Math.ceil(timeoutMs / 1000));
    const r = await runCommandAsync(
      'curl',
      ['-sS', '-L', '--max-time', String(sec), '-H', `User-Agent: agy-codebuddy/${readLocalPluginVersion()}`, '-H', 'Accept: application/json', '-w', '\n%{http_code}', url],
      { timeout: timeoutMs + 3000 }
    );
    if (!r.ok) throw fetchErr;
    const idx = r.stdout.lastIndexOf('\n');
    const body = idx >= 0 ? r.stdout.slice(0, idx) : r.stdout;
    const status = Number((idx >= 0 ? r.stdout.slice(idx + 1) : '').trim());
    if (status && (status < 200 || status >= 300)) {
      const err = new Error(`HTTP ${status}`);
      err.status = status;
      throw err;
    }
    return JSON.parse(body);
  }
}

async function downloadFileSafe(url, destPath, timeoutMs = 45000) {
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': `agy-codebuddy/${readLocalPluginVersion()}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      const err = new Error(resp.status === 404 ? `远端仓库 ${REPO_OWNER}/${REPO_NAME} 尚未发布 main 分支（HTTP 404）` : `下载更新包失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      throw err;
    }
    const arrBuf = await resp.arrayBuffer();
    writeFileSync(destPath, Buffer.from(arrBuf));
    return;
  } catch (fetchErr) {
    if (fetchErr?.status) throw fetchErr;
    const sec = Math.max(10, Math.ceil(timeoutMs / 1000));
    const r = await runCommandAsync(
      'curl',
      ['-fsSL', '--max-time', String(sec), '-H', `User-Agent: agy-codebuddy/${readLocalPluginVersion()}`, '-o', destPath, url],
      { timeout: timeoutMs + 4000 }
    );
    if (!r.ok) throw new Error(`下载更新包失败：${r.stderr.trim() || fetchErr.message}`);
  }
}

function hashBackendSnapshot() {
  const hash = createHash('sha256');
  const files = [
    path.join(PLUGIN_ROOT, 'mcp_config.json'),
    path.join(PLUGIN_ROOT, 'bin', 'codebuddy-mcp.mjs'),
    path.join(PLUGIN_ROOT, 'bin', 'cb-watch.mjs'),
  ];
  for (const f of files) {
    try {
      hash.update(f + '\0');
      hash.update(readFileSync(f));
    } catch {
      hash.update(f + '\0MISSING');
    }
  }
  return hash.digest('hex');
}

async function checkUpdates(opts = {}) {
  const { skipCli = false } = opts || {};
  const currentPlugin = readLocalPluginVersion();
  const isGitRepo = existsSync(path.join(PLUGIN_ROOT, '.git'));
  const currentCli = skipCli ? readCliVersion(false) : readCliVersion(true);

  const pluginInfo = {
    current: currentPlugin,
    latest: '',
    hasUpdate: false,
    installMode: isGitRepo ? 'git' : 'plugin-dir',
    pluginRoot: PLUGIN_ROOT,
    repoUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}`,
    releaseUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`,
    releaseNotes: '',
    commitSha: '',
    commitDate: '',
    repoReachable: false,
    note: '',
  };

  const cliInfo = {
    current: currentCli || '未安装',
    latest: '',
    hasUpdate: false,
    error: '',
  };

  const checks = [
    (async () => {
      // 1. 优先查 GitHub Releases latest
      try {
        const rel = await fetchJsonSafe(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`, 8000);
        const tag = String(rel.tag_name || '').replace(/^v/i, '').trim();
        if (tag) {
          pluginInfo.latest = tag;
          pluginInfo.hasUpdate = compareSemver(tag, currentPlugin) > 0;
          pluginInfo.releaseUrl = rel.html_url || pluginInfo.releaseUrl;
          pluginInfo.releaseNotes = String(rel.body || '').slice(0, 600);
          pluginInfo.commitDate = rel.published_at || '';
          pluginInfo.repoReachable = true;
          pluginInfo.note = pluginInfo.hasUpdate ? `发现新版本 v${tag}` : '当前已是最新正式版';
          return;
        }
      } catch (e) {
        // 404 时继续尝试 main 分支 plugin.json
        if (e.status && e.status !== 404) {
          pluginInfo.note = `检查 GitHub Releases 失败（${e.message}），尝试回退检查 main 分支…`;
        }
      }

      // 2. 兜底查 main 分支 plugin.json + 最新 commit
      try {
        const pj = await fetchJsonSafe(`https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/plugin.json`, 8000);
        const ver = String(pj.version || '').trim();
        pluginInfo.latest = ver || currentPlugin;
        pluginInfo.hasUpdate = compareSemver(pluginInfo.latest, currentPlugin) > 0;
        pluginInfo.repoReachable = true;
        try {
          const cm = await fetchJsonSafe(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits/main`, 6000);
          pluginInfo.commitSha = String(cm.sha || '').slice(0, 7);
          pluginInfo.commitDate = cm.commit?.committer?.date || '';
        } catch {}
        pluginInfo.note = pluginInfo.hasUpdate
          ? `main 分支发现新版本 v${pluginInfo.latest}`
          : `已同步至最新版本${pluginInfo.commitSha ? ` (main@${pluginInfo.commitSha})` : ''}`;
      } catch (e) {
        pluginInfo.repoReachable = false;
        pluginInfo.note = e.status === 404
          ? `远端仓库 ${REPO_OWNER}/${REPO_NAME} 尚未公开或暂无 main 分支，当前本地版本 v${currentPlugin}`
          : `无法连接 GitHub 检查更新：${e.message}`;
      }
    })(),
  ];

  if (!skipCli) {
    checks.push((async () => {
      try {
        const npmMeta = await fetchJsonSafe('https://registry.npmjs.org/@tencent-ai/codebuddy-code/latest', 8000);
        const ver = String(npmMeta.version || '').trim();
        cliInfo.latest = ver;
        cliInfo.hasUpdate = Boolean(ver && (!currentCli || compareSemver(ver, currentCli) > 0));
      } catch (e) {
        cliInfo.error = `检查 npm 失败：${e.message}`;
      }
    })());
  }

  await Promise.all(checks);

  return { checkedAt: Date.now(), plugin: pluginInfo, cli: cliInfo };
}

function runCommandAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err?.code ?? 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? err.message : '',
      });
    });
  });
}

let activeUpgrade = null;

function activeUpgradeView() {
  if (!activeUpgrade) return { state: 'idle' };
  return {
    state: activeUpgrade.state,
    kind: activeUpgrade.kind,
    trigger: activeUpgrade.trigger || 'manual',
    stage: activeUpgrade.stage || '',
    startedAt: activeUpgrade.startedAt,
    endedAt: activeUpgrade.endedAt || 0,
    elapsedSec: Math.round(((activeUpgrade.endedAt || Date.now()) - activeUpgrade.startedAt) / 1000),
    oldVersion: activeUpgrade.oldVersion || '',
    newVersion: activeUpgrade.newVersion || '',
    backupDir: activeUpgrade.backupDir || '',
    backendChanged: Boolean(activeUpgrade.backendChanged),
    restartRequired: Boolean(activeUpgrade.restartRequired),
    logTail: activeUpgrade.logTail || '',
    message: activeUpgrade.message || '',
    error: activeUpgrade.error || '',
  };
}

function appendUpgradeLog(task, chunk) {
  const txt = String(chunk || '').replace(/\r\n/g, '\n');
  if (!txt) return;
  task.logTail = (task.logTail + txt).slice(-2400);
}

function startPluginUpgradeAsync(opts = {}) {
  const trigger = opts?.trigger === 'auto' ? 'auto' : 'manual';
  if (activeUpgrade && activeUpgrade.state === 'running') {
    return { ok: true, alreadyRunning: true, activeUpgrade: activeUpgradeView() };
  }
  const oldVersion = readLocalPluginVersion();
  const oldBackendHash = hashBackendSnapshot();
  const task = {
    state: 'running',
    kind: 'plugin',
    trigger,
    stage: '正在检查本地安装模式…',
    startedAt: Date.now(),
    endedAt: 0,
    oldVersion,
    newVersion: '',
    backupDir: '',
    backendChanged: false,
    restartRequired: false,
    logTail: '',
    message: '',
    error: '',
  };
  activeUpgrade = task;

  (async () => {
    try {
      const isGitRepo = existsSync(path.join(PLUGIN_ROOT, '.git'));
      if (isGitRepo) {
        task.stage = '正在检查 Git 工作区状态…';
        const st = await runCommandAsync('git', ['status', '--porcelain'], { cwd: PLUGIN_ROOT, timeout: 15_000 });
        if (!st.ok) throw new Error(`执行 git status 失败：${st.stderr || st.error}`);
        if (st.stdout.trim()) {
          throw new Error('检测到当前 Git 仓库存在未提交的本地修改，为避免覆盖你的代码已中止自动更新。请先提交或暂存后再试。');
        }
        task.stage = '正在拉取远端 main 分支（git fetch）…';
        const ft = await runCommandAsync('git', ['fetch', 'origin', 'main'], { cwd: PLUGIN_ROOT, timeout: 45_000 });
        if (!ft.ok) throw new Error(`git fetch 失败：${ft.stderr || ft.error}`);
        task.stage = '正在合并更新（git pull --ff-only）…';
        const pl = await runCommandAsync('git', ['pull', '--ff-only', 'origin', 'main'], { cwd: PLUGIN_ROOT, timeout: 45_000 });
        if (!pl.ok) throw new Error(`git pull --ff-only 失败：${pl.stderr || pl.error}`);
        appendUpgradeLog(task, pl.stdout || pl.stderr || 'Already up to date.');
        task.newVersion = readLocalPluginVersion();
        task.backendChanged = hashBackendSnapshot() !== oldBackendHash;
        task.restartRequired = task.backendChanged;
        task.state = 'success';
        task.stage = '升级完成';
        task.message = task.backendChanged
          ? `Git 仓库已更新（v${oldVersion} → v${task.newVersion}）。请重开看板标签页加载新版 UI；后端脚本有变更，请在 Antigravity MCP Servers 中刷新重启本服务生效。`
          : `Git 仓库已热更新（v${oldVersion} → v${task.newVersion}），后端脚本未变更，重开看板标签页即可生效。`;
        return;
      }

      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-codebuddy-upd-'));
      const tarUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/main.tar.gz`;
      const tarPath = path.join(tmpDir, 'main.tar.gz');
      const extractDir = path.join(tmpDir, 'extracted');
      mkdirSync(extractDir, { recursive: true });
      try {
        task.stage = '正在从 GitHub 下载最新版压缩包…';
        await downloadFileSafe(tarUrl, tarPath, 60_000);

        task.stage = '正在解压并校验更新包完整性…';
        const untar = await runCommandAsync('tar', ['-xzf', tarPath, '-C', extractDir], { timeout: 30_000 });
        if (!untar.ok) throw new Error(`解压更新包失败（tar）：${untar.stderr || untar.error}`);

        const entries = readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
        if (!entries.length) throw new Error('更新包内容异常：未找到解压目录');
        const srcRoot = path.join(extractDir, entries[0].name);
        if (!existsSync(path.join(srcRoot, 'plugin.json')) || !existsSync(path.join(srcRoot, 'bin', 'codebuddy-mcp.mjs'))) {
          throw new Error('更新包校验失败：缺少 plugin.json 或 bin/codebuddy-mcp.mjs');
        }

        task.stage = '正在备份当前版本至 ~/.codebuddy/plugin-backups/…';
        const backupDir = path.join(PLUGIN_BACKUP_DIR, `agy-codebuddy-${formatStamp()}`);
        mkdirSync(backupDir, { recursive: true });
        const items = ['plugin.json', 'mcp_config.json', 'package.json', 'README.md', 'README_EN.md', 'LICENSE', 'assets', 'bin', 'ui', 'skills', 'scripts'];
        for (const item of items) {
          const curPath = path.join(PLUGIN_ROOT, item);
          if (existsSync(curPath)) cpSync(curPath, path.join(backupDir, item), { recursive: true, force: true });
        }

        task.stage = '正在写入新版本文件…';
        for (const item of items) {
          const nextPath = path.join(srcRoot, item);
          if (existsSync(nextPath)) cpSync(nextPath, path.join(PLUGIN_ROOT, item), { recursive: true, force: true });
        }

        task.newVersion = readLocalPluginVersion();
        task.backupDir = backupDir;
        task.backendChanged = hashBackendSnapshot() !== oldBackendHash;
        task.restartRequired = task.backendChanged;
        task.state = 'success';
        task.stage = '升级完成';
        task.message = task.backendChanged
          ? `插件已热更新至 v${task.newVersion}（原版已备份至 ${backupDir}）。请重开看板标签页加载新版 UI；后端脚本有变更，请在 Antigravity MCP Servers 刷新重启本服务生效。`
          : `插件已热更新至 v${task.newVersion}（原版已备份至 ${backupDir}），后端脚本未变更，重开看板标签页即可生效。`;
      } finally {
        try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
    } catch (e) {
      if (task.trigger === 'auto') {
        task.state = 'skipped';
        task.stage = '自动热更新已跳过';
        task.message = String(e?.message || e);
      } else {
        task.state = 'error';
        task.stage = '升级失败';
        task.error = String(e?.message || e);
      }
    } finally {
      task.endedAt = Date.now();
    }
  })();

  return { ok: true, activeUpgrade: activeUpgradeView() };
}

function startCliUpgradeAsync() {
  if (activeUpgrade && activeUpgrade.state === 'running') {
    return { ok: true, alreadyRunning: true, activeUpgrade: activeUpgradeView() };
  }
  const oldVersion = readCliVersion(true) || '未安装';
  const task = {
    state: 'running',
    kind: 'cli',
    stage: '正在执行 npm install -g @tencent-ai/codebuddy-code@latest…',
    startedAt: Date.now(),
    endedAt: 0,
    oldVersion,
    newVersion: '',
    backupDir: '',
    restartRequired: false,
    logTail: '',
    message: '',
    error: '',
  };
  activeUpgrade = task;

  const isWin = process.platform === 'win32';
  const cmd = isWin ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  const args = isWin
    ? ['/d', '/s', '/c', 'npm', 'install', '-g', '@tencent-ai/codebuddy-code@latest', '--no-audit', '--no-fund']
    : ['install', '-g', '@tencent-ai/codebuddy-code@latest', '--no-audit', '--no-fund'];

  const child = spawn(cmd, args, {
    env: cleanEnv(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const timer = setTimeout(() => {
    if (task.state === 'running') {
      try { child.kill('SIGKILL'); } catch {}
      task.state = 'error';
      task.stage = '升级超时';
      task.error = 'npm 安装超过 5 分钟未完成，已自动中止，请检查网络或代理设置后重试。';
      task.endedAt = Date.now();
    }
  }, 300_000);

  child.stdout.on('data', (c) => appendUpgradeLog(task, c.toString('utf8')));
  child.stderr.on('data', (c) => appendUpgradeLog(task, c.toString('utf8')));
  child.on('error', (e) => {
    clearTimeout(timer);
    if (task.state !== 'running') return;
    task.state = 'error';
    task.stage = '启动失败';
    task.error = `启动 npm 失败：${e.message}`;
    task.endedAt = Date.now();
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (task.state !== 'running') return;
    task.endedAt = Date.now();
    if (code !== 0) {
      task.state = 'error';
      task.stage = '安装失败';
      task.error = (task.logTail.trim() || `npm 退出码 ${code}`).slice(-800);
      return;
    }
    CLI_JS = findCodebuddyCli();
    modelCache = null;
    const newVersion = readCliVersion(true) || 'unknown';
    task.newVersion = newVersion;
    task.state = 'success';
    task.stage = '升级完成';
    task.message = `CodeBuddy CLI 已更新（v${oldVersion} → v${newVersion}），模型列表缓存已自动刷新。`;
  });

  return { ok: true, activeUpgrade: activeUpgradeView() };
}

// ---------------------------------------------------------------- 插件自动热更新（开关控制）

const AUTO_HOT_UPDATE_INTERVAL_MS = 30 * 60 * 1000;
let lastAutoHotUpdateCheckAt = 0;
let autoHotUpdateInFlight = false;

function hasRunningJobs() {
  for (const j of jobs.values()) {
    if (j.state === 'running') return true;
  }
  return false;
}

async function maybeAutoHotUpdate(trigger = 'timer', opts = {}) {
  const { force = false, prefetchedCheck = null } = opts || {};
  const wb = loadWorkbenchSettings();
  if (!wb.autoHotUpdate) return { ok: true, skipped: true, reason: 'disabled' };
  if (autoHotUpdateInFlight || (activeUpgrade && activeUpgrade.state === 'running')) {
    return { ok: true, skipped: true, reason: 'busy', activeUpgrade: activeUpgradeView() };
  }
  if (!force && !prefetchedCheck && Date.now() - lastAutoHotUpdateCheckAt < AUTO_HOT_UPDATE_INTERVAL_MS) {
    return { ok: true, skipped: true, reason: 'throttled' };
  }
  if (hasRunningJobs()) {
    return { ok: true, skipped: true, reason: 'active_jobs' };
  }
  autoHotUpdateInFlight = true;
  lastAutoHotUpdateCheckAt = Date.now();
  try {
    const check = prefetchedCheck || await checkUpdates({ skipCli: true });
    if (!check?.plugin?.hasUpdate) {
      return { ok: true, skipped: true, reason: 'up_to_date', plugin: check?.plugin || null };
    }
    if (hasRunningJobs()) {
      return { ok: true, skipped: true, reason: 'active_jobs', plugin: check.plugin };
    }
    const started = startPluginUpgradeAsync({ trigger: 'auto' });
    return { ok: true, started: true, trigger, plugin: check.plugin, activeUpgrade: started.activeUpgrade };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  } finally {
    autoHotUpdateInFlight = false;
  }
}

function startAutoHotUpdateTimers() {
  const startupTimer = setTimeout(() => {
    maybeAutoHotUpdate('startup').catch(() => {});
  }, 3000);
  startupTimer.unref?.();
  const intervalTimer = setInterval(() => {
    maybeAutoHotUpdate('timer').catch(() => {});
  }, AUTO_HOT_UPDATE_INTERVAL_MS);
  intervalTimer.unref?.();
}

// ---------------------------------------------------------------- 快速反馈通道（Cloudflare Worker / 本机 gh / 脱敏诊断包）

function resolveFeedbackEndpoint() {
  const wb = loadWorkbenchSettings();
  return String(wb.feedbackEndpoint || DEFAULT_FEEDBACK_ENDPOINT || '').trim();
}

function buildSanitizedEnvSummary() {
  const isGitRepo = existsSync(path.join(PLUGIN_ROOT, '.git'));
  return [
    `- Plugin: \`agy-codebuddy\` v${readLocalPluginVersion()} (${isGitRepo ? 'git' : 'plugin-dir'})`,
    `- CodeBuddy CLI: v${readCliVersion(false) || 'not-detected'}`,
    `- Node.js: v${process.versions.node}`,
    `- OS: ${process.platform} ${os.release()} (${process.arch})`,
  ].join('\n');
}

async function checkGhAuthReady() {
  const r = await runCommandAsync('gh', ['auth', 'status'], { timeout: 6000 });
  return r.ok;
}

async function getFeedbackInfoPayload() {
  const endpoint = resolveFeedbackEndpoint();
  let endpointHost = '';
  if (endpoint) {
    try { endpointHost = new URL(endpoint).host; } catch { endpointHost = endpoint.slice(0, 48); }
  }
  const ghAvailable = await checkGhAuthReady();
  return {
    ok: true,
    endpointConfigured: Boolean(endpoint),
    endpointHost,
    ghAvailable,
    repoUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}`,
    envSummary: buildSanitizedEnvSummary(),
  };
}

async function postJsonSafe(url, bodyObj, timeoutMs = 15000) {
  const payloadStr = JSON.stringify(bodyObj);
  const runCurl = async () => {
    const sec = Math.max(5, Math.ceil(timeoutMs / 1000));
    const r = await runCommandAsync(
      'curl',
      [
        '-sS', '-L', '--max-time', String(sec),
        '-X', 'POST',
        '-H', 'Content-Type: application/json',
        '-H', `User-Agent: agy-codebuddy/${readLocalPluginVersion()}`,
        '-H', 'Accept: application/json',
        '--data-raw', payloadStr,
        '-w', '\n%{http_code}',
        url,
      ],
      { timeout: timeoutMs + 3000 }
    );
    if (!r.ok) throw new Error(r.stderr || r.error || 'curl failed');
    const idx = r.stdout.lastIndexOf('\n');
    const body = idx >= 0 ? r.stdout.slice(0, idx) : r.stdout;
    const status = Number((idx >= 0 ? r.stdout.slice(idx + 1) : '').trim());
    let json = null;
    try { json = JSON.parse(body); } catch {}
    if (status && (status < 200 || status >= 300)) {
      const err = new Error(json?.error || `HTTP ${status}: ${body.slice(0, 200)}`);
      err.status = status;
      throw err;
    }
    return json || { ok: true, message: body.slice(0, 200) };
  };

  // 若存在代理环境变量，Node fetch 默认不走系统代理，优先用 curl 避免干等 10s 超时
  const hasProxy = Boolean(
    process.env.HTTPS_PROXY || process.env.https_proxy ||
    process.env.HTTP_PROXY || process.env.http_proxy ||
    process.env.ALL_PROXY || process.env.all_proxy
  );
  if (hasProxy) {
    try {
      return await runCurl();
    } catch (curlErr) {
      if (curlErr?.status) throw curlErr;
    }
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `agy-codebuddy/${readLocalPluginVersion()}`,
        Accept: 'application/json',
      },
      body: payloadStr,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      const err = new Error(json?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return json || { ok: true, message: text.slice(0, 200) };
  } catch (fetchErr) {
    if (fetchErr?.status) throw fetchErr;
    try {
      return await runCurl();
    } catch (curlErr) {
      if (curlErr?.status) throw curlErr;
      throw fetchErr;
    }
  }
}

async function submitFeedback(args) {
  const categoryMap = { bug: 'Bug 反馈', feature: '功能建议', question: '使用咨询' };
  const labelMap = { bug: 'bug', feature: 'enhancement', question: 'question' };
  const category = categoryMap[args?.category] ? args.category : 'bug';
  const title = String(args?.title || '').trim().slice(0, 120);
  const body = String(args?.body || '').trim().slice(0, 4000);
  const contact = String(args?.contact || '').trim().slice(0, 120);
  const includeEnv = args?.include_env !== false;
  const channel = String(args?.channel || 'auto').trim();

  if (!title) return { ok: false, error: '请填写简短标题' };
  if (!body) return { ok: false, error: '请填写具体反馈内容' };

  const envBlock = includeEnv ? buildSanitizedEnvSummary() : '';
  const mdLines = [
    `> 来源：\`agy-codebuddy\` 中控面板快速反馈 · 类型：**${categoryMap[category]}**`,
    '',
    body,
  ];
  if (contact) mdLines.push('', `**联系方式（选填）**：${contact}`);
  if (envBlock) mdLines.push('', '### 环境信息（已脱敏）', envBlock);
  const fullMarkdown = mdLines.join('\n');

  const endpoint = resolveFeedbackEndpoint();
  const useCloud = channel === 'cloud' || (channel === 'auto' && Boolean(endpoint));
  if (useCloud) {
    if (!endpoint) return { ok: false, error: '尚未配置云端反馈接口（Cloudflare Worker URL）。' };
    try {
      const resp = await postJsonSafe(endpoint, {
        project: `${REPO_OWNER}/${REPO_NAME}`,
        category,
        title: `[${categoryMap[category]}] ${title}`,
        body,
        contact,
        envSummary: envBlock,
        pluginVersion: readLocalPluginVersion(),
        cliVersion: readCliVersion(false) || '',
      }, 18_000);
      if (resp?.ok === false) return { ok: false, error: resp.error || '云端反馈接口返回失败' };
      return {
        ok: true,
        channel: 'cloud',
        issueNumber: resp?.issueNumber || '',
        issueUrl: resp?.issueUrl || '',
        message: resp?.message || (resp?.issueNumber ? `反馈已直达并创建 Issue #${resp.issueNumber}` : '反馈已成功送达作者，感谢支持！'),
      };
    } catch (e) {
      return { ok: false, error: `云端反馈提交失败：${e.message}` };
    }
  }

  const useGh = channel === 'gh' || (channel === 'auto' && !endpoint);
  if (useGh) {
    const ghReady = await checkGhAuthReady();
    if (!ghReady) {
      return {
        ok: false,
        error: '云端反馈接口尚未配置，且本机未检测到已登录的 gh CLI。你可以先点下方「一键复制脱敏反馈包」。',
      };
    }
    const ghRes = await runCommandAsync(
      'gh',
      [
        'issue', 'create',
        '--repo', `${REPO_OWNER}/${REPO_NAME}`,
        '--title', `[${categoryMap[category]}] ${title}`,
        '--body', fullMarkdown,
        '--label', labelMap[category],
      ],
      { timeout: 25_000 }
    );
    if (!ghRes.ok) {
      // 如果仓库还没建标签导致 --label 失败，自动不带 --label 重试一次
      const retry = await runCommandAsync(
        'gh',
        [
          'issue', 'create',
          '--repo', `${REPO_OWNER}/${REPO_NAME}`,
          '--title', `[${categoryMap[category]}] ${title}`,
          '--body', fullMarkdown,
        ],
        { timeout: 25_000 }
      );
      if (!retry.ok) {
        return { ok: false, error: `通过 gh 提交失败：${(retry.stderr || ghRes.stderr || retry.error).trim().slice(0, 300)}` };
      }
      const url = retry.stdout.trim().split(/\s+/).find((s) => s.startsWith('http')) || '';
      const num = url.match(/\/issues\/(\d+)/)?.[1] || '';
      return { ok: true, channel: 'gh', issueNumber: num, issueUrl: url, message: num ? `已通过本机 gh 创建 Issue #${num}` : '已通过本机 gh 成功提交反馈！' };
    }
    const url = ghRes.stdout.trim().split(/\s+/).find((s) => s.startsWith('http')) || '';
    const num = url.match(/\/issues\/(\d+)/)?.[1] || '';
    return { ok: true, channel: 'gh', issueNumber: num, issueUrl: url, message: num ? `已通过本机 gh 创建 Issue #${num}` : '已通过本机 gh 成功提交反馈！' };
  }

  return { ok: false, error: '未选择有效的提交通道' };
}

// ---------------------------------------------------------------- 积分财务统计仪表盘（Credit Analytics）

let analyticsCache = null;

function computeCreditAnalytics(force = false) {
  if (!force && analyticsCache && Date.now() - analyticsCache.computedAt < 30_000) {
    return analyticsCache;
  }

  const allFiles = sessionFiles({ limit: 400 });
  const dayMap = new Map(); // YYYY-MM-DD -> { date, credits, sessions: Set, inputTokens, cacheReadTokens, outputTokens }
  const projMap = new Map(); // cwd -> { cwd, credits, sessions, inputTokens, cacheReadTokens }
  const modelMap = new Map(); // model -> { model, credits, calls, inputTokens, outputTokens }

  let totalCredits = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let sessionsWithCredit = 0;

  // 预先准备最近 14 天日期桶
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400_000);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    dayMap.set(key, { date: key, credits: 0, sessions: new Set(), inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
  }

  for (const item of allFiles) {
    let raw = '';
    try { raw = readFileSync(item.file, 'utf8'); } catch { continue; }
    const seenIds = new Set();
    let cwd = '';
    let sessionCredit = 0;
    let sessionInput = 0;
    let sessionCache = 0;
    let hasCredit = false;

    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      let d;
      try { d = JSON.parse(s); } catch { continue; }
      if (d.cwd && !cwd) cwd = d.cwd;
      const pd = d.providerData || {};
      const ru = pd.rawUsage;
      if (!ru || typeof ru !== 'object') continue;
      const mid = pd.messageId || d.id || `${d.timestamp}_${sessionCredit}`;
      if (seenIds.has(mid)) continue;
      seenIds.add(mid);

      const cr = typeof ru.credit === 'number' && Number.isFinite(ru.credit) ? ru.credit : 0;
      const inp = Number.isFinite(ru.prompt_tokens) ? ru.prompt_tokens : 0;
      const out = Number.isFinite(ru.completion_tokens) ? ru.completion_tokens : 0;
      const cache = Number.isFinite(ru.prompt_cache_hit_tokens)
        ? ru.prompt_cache_hit_tokens
        : Number(ru.prompt_tokens_details?.cached_tokens || 0);
      const mdl = String(pd.model || d.model || 'unknown').trim() || 'unknown';
      const ts = Number(d.timestamp) || item.mtimeMs;
      const dt = new Date(ts);
      const dayKey = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;

      if (cr > 0) hasCredit = true;
      sessionCredit += cr;
      sessionInput += inp;
      sessionCache += cache;
      totalCredits += cr;
      totalInput += inp;
      totalCacheRead += cache;
      totalOutput += out;

      if (dayMap.has(dayKey)) {
        const b = dayMap.get(dayKey);
        b.credits += cr;
        b.sessions.add(item.id);
        b.inputTokens += inp;
        b.cacheReadTokens += cache;
        b.outputTokens += out;
      }

      const mr = modelMap.get(mdl) || { model: mdl, credits: 0, calls: 0, inputTokens: 0, outputTokens: 0 };
      mr.credits += cr;
      mr.calls += 1;
      mr.inputTokens += inp;
      mr.outputTokens += out;
      modelMap.set(mdl, mr);
    }

    if (hasCredit) sessionsWithCredit += 1;
    const projKey = cwd || '(未记录工作区)';
    const pr = projMap.get(projKey) || { cwd: projKey, credits: 0, sessions: 0, inputTokens: 0, cacheReadTokens: 0 };
    pr.credits += sessionCredit;
    pr.sessions += 1;
    pr.inputTokens += sessionInput;
    pr.cacheReadTokens += sessionCache;
    projMap.set(projKey, pr);
  }

  const daily = [...dayMap.values()].map((b) => ({
    date: b.date,
    label: b.date.slice(5),
    credits: roundCredit(b.credits),
    sessions: b.sessions.size,
  }));

  const byProject = [...projMap.values()]
    .map((p) => ({
      cwd: p.cwd,
      name: p.cwd === '(未记录工作区)' ? p.cwd : (path.basename(p.cwd) || p.cwd),
      credits: roundCredit(p.credits),
      sessions: p.sessions,
      cacheRate: p.inputTokens > 0 ? Math.round((p.cacheReadTokens / p.inputTokens) * 100) : 0,
    }))
    .sort((a, b) => b.credits - a.credits)
    .slice(0, 8);

  const byModel = [...modelMap.values()]
    .map((m) => ({
      model: m.model,
      credits: roundCredit(m.credits),
      calls: m.calls,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
    }))
    .sort((a, b) => b.credits - a.credits)
    .slice(0, 8);

  const todayKey = daily[daily.length - 1]?.date || '';
  const todayCredits = daily[daily.length - 1]?.credits || 0;
  const last7Credits = roundCredit(daily.slice(-7).reduce((s, d) => s + d.credits, 0));
  const avgCacheRate = totalInput > 0 ? Math.round((totalCacheRead / totalInput) * 100) : 0;

  analyticsCache = {
    ok: true,
    computedAt: Date.now(),
    scannedSessions: allFiles.length,
    sessionsWithCredit,
    totalCredits: roundCredit(totalCredits),
    todayKey,
    todayCredits,
    last7Credits,
    totalInputTokens: totalInput,
    totalCacheReadTokens: totalCacheRead,
    totalOutputTokens: totalOutput,
    avgCacheRate,
    daily,
    byProject,
    byModel,
  };
  return analyticsCache;
}

// ---------------------------------------------------------------- Git Diff 预览与可选安全回滚

async function handleGitAction(args) {
  const action = String(args?.action || 'status').trim();
  const workDir = resolveWorkDir(args?.work_dir);
  if (!existsSync(workDir)) return { ok: false, error: `目录不存在：${workDir}` };
  const summary = collectGitSummarySync(workDir);
  if (!summary.isGit) return { ok: true, isGit: false, workDir, changedFiles: [], diffStat: '' };

  if (action === 'status') {
    let diffPreview = '';
    try {
      diffPreview = execFileSync('git', ['diff', '--unified=2'], {
        cwd: workDir,
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
      }).slice(0, 12000);
    } catch {}
    return { ok: true, workDir, ...summary, diffPreview };
  }

  if (action === 'rollback') {
    const wb = loadWorkbenchSettings();
    if (!wb.enableGitRollback) {
      return { ok: false, error: '当前未在中控「高级选项」中开启「允许面板一键撤销 Git 改动」，已拒绝执行。' };
    }
    const rawFiles = Array.isArray(args?.files) ? args.files : [];
    const targets = [];
    for (const f of rawFiles) {
      const s = String(f || '').trim();
      if (!s) continue;
      const abs = path.isAbsolute(s) ? path.resolve(s) : path.resolve(workDir, s);
      const rel = path.relative(workDir, abs);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      targets.push(rel.replace(/\\/g, '/'));
    }
    if (!targets.length) return { ok: false, error: '没有可安全回滚的仓库内已追踪文件' };
    const r = await runCommandAsync('git', ['checkout', '--', ...targets], { cwd: workDir, timeout: 15_000 });
    if (!r.ok) {
      return { ok: false, error: `回滚失败（新创建尚未 git add 的文件无法 checkout）：${(r.stderr || r.error).trim().slice(0, 300)}` };
    }
    return {
      ok: true,
      rolledBack: targets,
      summary: collectGitSummarySync(workDir),
      message: `已撤销 ${targets.length} 个已追踪文件的未提交改动`,
    };
  }

  return { ok: false, error: `未知 git action: ${action}` };
}

// ---------------------------------------------------------------- 工具定义

const TOOLS = [
  {
    name: 'codebuddy_run',
    description:
      '把任务交给 CodeBuddy 执行（由 Antigravity 总控规划、CodeBuddy 高性价比执行）。' +
      '支持 profile 场景预设（如 readonly-audit / fast-fix / deep-build）、session 隔离（"new" 或已有 sessionId）、' +
      'worktree 隔离分支、json_schema 结构化输出、max_turns 轮数护栏与 allowed_tools/disallowed_tools 权限精细控制（单任务不设积分上限）。' +
      '完成时自动附带精简结构化回执单（改动文件、耗时、积分）。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '任务描述，写清目标、范围、验收标准' },
        work_dir: { type: 'string', description: '工作目录绝对路径，默认中控配置目录' },
        session: { type: 'string', description: '"new" 开新对话；或传 sessionId 延续；省略则按中控偏好决定' },
        profile: { type: 'string', description: '可选，套用中控场景预设 ID，如 readonly-audit / fast-fix / deep-build' },
        allowed_tools: { type: 'string', description: '可选，收窄工具白名单，如 "Read,Glob,Grep"；省略=全部' },
        disallowed_tools: { type: 'string', description: '可选，禁止工具/命令规则，如 "Bash(rm -rf:*)"' },
        permission_mode: { type: 'string', description: '默认跟随中控/预设；可选 bypassPermissions/acceptEdits/plan/auto/dontAsk/default' },
        worktree: { type: ['boolean', 'string'], description: '可选，true 或分支名：在独立 git worktree 隔离分支中执行，不弄脏主工作区' },
        json_schema: { type: 'string', description: '可选，要求 CodeBuddy 严格按该 JSON Schema 输出结构化结果' },
        max_turns: { type: 'number', description: '可选，单任务最大代理轮数上限' },
        append_system_prompt: { type: 'string', description: '可选，向本次执行追加的系统级约束提示' },
        add_dirs: { type: 'array', items: { type: 'string' }, description: '额外允许访问的目录' },
        model: { type: 'string' },
        effort: { type: 'string' },
        wait_ms: { type: 'number', description: '同步等待上限，默认 180000；0=立刻返回 jobId' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'codebuddy_monitor',
    title: 'CodeBuddy 实时看板',
    description:
      '打开 Antigravity 原生 CodeBuddy 实时执行监控面板（右侧辅助栏或全屏），' +
      '实时展示 CodeBuddy 作业的思考过程、工具调用、参数与结果、流式文本、Token/积分消耗，并支持一键取消与中途干预。所有参数均可选。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: '可选，打开时聚焦指定 jobId' },
      },
    },
    _meta: {
      ui: { resourceUri: MONITOR_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'CodeBuddy 实时看板' },
          { type: 'global', title: 'CodeBuddy 实时看板' },
        ],
      },
    },
  },
  {
    name: 'codebuddy_console',
    title: 'CodeBuddy 中控调试台',
    description:
      '打开 CodeBuddy 可视化中控调试面板（右侧辅助栏或全屏），支持面板内一键完成 CodeBuddy CLI 登录/换号、' +
      '个性化开关与派单默认参数配置、CLI 原生设置与子 MCP 可视化管理、环境体检、连通性测试及插件/CLI 一键升级。所有参数均可选。',
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: '可选默认打开标签页：auth | prefs | analytics | cli | debug | feedback' },
      },
    },
    _meta: {
      ui: { resourceUri: MONITOR_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'CodeBuddy 中控调试台' },
          { type: 'global', title: 'CodeBuddy 中控调试台' },
        ],
      },
    },
  },
  {
    name: 'codebuddy_ui_auth',
    description: '内部中控面板专用：查询 CodeBuddy CLI 登录状态，或通过原生 ACP 发起/轮询/取消浏览器登录。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'status | login_start | login_poll | login_cancel' },
        method_id: { type: 'string', description: 'internal | external | selfhosted | iOA' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_settings',
    description: '内部中控面板专用：读取、保存或重置插件个性化偏好与 CodeBuddy CLI 原生全局配置。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'get | save_workbench | reset_workbench | save_cli' },
        patch: { type: 'object' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_debug',
    description: '内部中控面板专用：环境体检、刷新模型列表、只读连通性测试、清理桥接日志及子 MCP 管理。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'doctor | refresh_models | smoke_test | clean_logs | mcp_list | mcp_add | mcp_remove' },
        model: { type: 'string' },
        name: { type: 'string' },
        json: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_update',
    description: '内部中控面板专用：检查 agy-codebuddy 插件与 CodeBuddy CLI 最新版本，并异步启动/轮询一键升级。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'check | upgrade_plugin_start | upgrade_cli_start | upgrade_poll' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_feedback',
    description: '内部中控面板专用：免跳转 GitHub 的快速反馈通道（Cloudflare Worker 云端中转 / 本机 gh 直投 / 脱敏诊断包）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'info | submit' },
        category: { type: 'string', description: 'bug | feature | question' },
        title: { type: 'string' },
        body: { type: 'string' },
        contact: { type: 'string' },
        include_env: { type: 'boolean' },
        channel: { type: 'string', description: 'auto | cloud | gh' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_analytics',
    description: '内部中控面板专用：按天、项目目录和模型聚合历史真实积分与缓存命中率。',
    inputSchema: {
      type: 'object',
      properties: { force: { type: 'boolean' } },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_queue',
    description: '内部监控面板专用：管理会话待执行队列（排入下一条自动接力）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list | enqueue | remove | clear' },
        session_id: { type: 'string' },
        item_id: { type: 'string' },
        prompt: { type: 'string' },
        work_dir: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        permission_mode: { type: 'string' },
        profile: { type: 'string' },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_git',
    description: '内部监控面板专用：查看工作区 Git Diff 摘要，或在高级选项开启后安全撤销指定已追踪文件改动。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'status | rollback' },
        work_dir: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'codebuddy_ui_snapshot',
    description: '内部监控面板专用：获取当前所有作业摘要与最近会话列表。',
    inputSchema: {
      type: 'object',
      properties: {
        focus_job_id: { type: 'string' },
      },
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'codebuddy_ui_feed',
    description: '内部监控面板专用：按游标增量拉取指定作业的实时事件流，或回放指定历史会话的时间线。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        session_id: { type: 'string' },
        after_seq: { type: 'number' },
      },
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'codebuddy_ui_send',
    description: '内部监控面板专用：由用户在右侧栏直接向 CodeBuddy 发送消息、续聊历史对话、新建对话，或中断正在运行的作业并立刻续发干预指令。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        session_id: { type: 'string' },
        work_dir: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        permission_mode: { type: 'string' },
        profile: { type: 'string' },
        worktree: { type: ['boolean', 'string'] },
        interrupt_job_id: { type: 'string' },
      },
      required: ['prompt'],
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'codebuddy_status',
    description: '查作业状态与最近动作。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string' }, with_text: { type: 'boolean' } },
      required: ['job_id'],
    },
  },
  {
    name: 'codebuddy_cancel',
    description: '取消作业。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string' } },
      required: ['job_id'],
    },
  },
  {
    name: 'codebuddy_sessions',
    description: '列出 CodeBuddy 的对话（按最近活动排序）。可按 work_dir 过滤，返回 sessionId、标题、消息数、时间。',
    inputSchema: { type: 'object', properties: { work_dir: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'codebuddy_session_history',
    description: '读取某个对话的最近消息（role + 文本），用于了解它之前做了什么。',
    inputSchema: { type: 'object', properties: { session_id: { type: 'string' }, limit: { type: 'number' } }, required: ['session_id'] },
  },
  {
    name: 'codebuddy_session_delete',
    description: '删除一个对话记录（不可恢复）。',
    inputSchema: { type: 'object', properties: { session_id: { type: 'string' } }, required: ['session_id'] },
  },
  {
    name: 'codebuddy_workspaces',
    description: '列出 CodeBuddy 用过的所有工作区（目录），含会话数与最近活动时间。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'codebuddy_workspace_create',
    description: '新建一个工作目录（可选 git init），之后就能对它指派任务。',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, git: { type: 'boolean' } }, required: ['path'] },
  },
  { name: 'codebuddy_models', description: '列出 CodeBuddy 可用模型 id。', inputSchema: { type: 'object', properties: {} } },
  { name: 'codebuddy_info', description: '自检：CLI 路径、版本、默认工作目录、日志目录、监控 UI 状态、在跑作业数。', inputSchema: { type: 'object', properties: {} } },
  { name: 'codebuddy_mcp_list', description: '列出 CodeBuddy 自己挂载的 MCP 服务器（读 ~/.codebuddy/mcp.json）。', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'codebuddy_mcp_add',
    description: '给 CodeBuddy 挂一个 MCP 服务器（stdio 或 sse），写 ~/.codebuddy/mcp.json。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        json: { type: 'string', description: '服务器配置 JSON，如 {"command":"npx","args":["-y","xxx"]}' },
      },
      required: ['name', 'json'],
    },
  },
  { name: 'codebuddy_mcp_remove', description: '移除 CodeBuddy 的一个 MCP 服务器。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
];

function textResult(text, isError = false, structuredContent = undefined) {
  const res = { content: [{ type: 'text', text }], isError };
  if (structuredContent !== undefined) res.structuredContent = structuredContent;
  return res;
}

function readCbMcp() {
  try { return JSON.parse(readFileSync(CB_MCP_FILE, 'utf8')); } catch { return { mcpServers: {} }; }
}

function readMonitorHtml() {
  if (existsSync(UI_HTML_PATH)) {
    return readFileSync(UI_HTML_PATH, 'utf8');
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>CodeBuddy Monitor</title></head><body style="font-family:system-ui,sans-serif;padding:24px;"><h3>未找到监控面板资源文件</h3><p>预期路径：${UI_HTML_PATH}</p></body></html>`;
}

async function callTool(name, args) {
  if (name === 'codebuddy_monitor') {
    const focusJobId = String(args?.job_id || '').trim();
    const snap = buildSnapshotPayload(focusJobId, 'chat');
    const lines = [
      `CodeBuddy 实时看板已就绪（运行中作业：${snap.runningCount}，内存中作业：${snap.jobs.length}）。`,
      `实时日志目录：${LOG_DIR}`,
      `全局滚动日志：${LIVE_LOG_FILE}`,
    ];
    if (snap.jobs.length) {
      lines.push(
        '最近作业：\n' +
          snap.jobs
            .slice(0, 5)
            .map((j) => `- [${j.state}] ${j.jobId} (${j.elapsedSec}s) ${j.lastAction || j.promptPreview}`)
            .join('\n')
      );
    }
    return textResult(lines.join('\n'), false, snap);
  }

  if (name === 'codebuddy_console') {
    const tab = String(args?.tab || 'auth').trim();
    const snap = buildSnapshotPayload('', 'console');
    snap.initialConsoleTab = ['auth', 'prefs', 'analytics', 'cli', 'debug', 'feedback'].includes(tab) ? tab : 'auth';
    return textResult(
      `CodeBuddy 中控调试台已打开（插件 v${snap.pluginVersion} · CLI ${snap.cliVersion || '未检测'}）。请在面板中完成登录、个性化开关调整、查看积分账本、检查升级或提交反馈。`,
      false,
      snap
    );
  }

  if (name === 'codebuddy_ui_auth') {
    const action = String(args?.action || 'status').trim();
    if (action === 'status') {
      const payload = await getAuthStatusPayload();
      return textResult(payload.loggedIn ? `loggedIn:${payload.userInfo?.userName || payload.envKeySource}` : 'not_logged_in', false, payload);
    }
    if (action === 'login_start') {
      const res = await startAcpLogin(String(args?.method_id || 'internal').trim());
      return textResult(res.ok ? `login:${res.activeLogin?.state}` : `error:${res.error}`, !res.ok, res);
    }
    if (action === 'login_poll') {
      const view = activeLoginView();
      return textResult(`login:${view.state}`, false, { ok: true, activeLogin: view });
    }
    if (action === 'login_cancel') {
      cleanupActiveLogin('cancelled');
      return textResult('login:cancelled', false, { ok: true, activeLogin: activeLoginView() });
    }
    return textResult(`未知 auth action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_settings') {
    const action = String(args?.action || 'get').trim();
    if (action === 'get') {
      const workbench = loadWorkbenchSettings();
      const cli = readCliSettings();
      return textResult('settings_loaded', false, {
        ok: true,
        workbench,
        cli,
        workbenchFile: WORKBENCH_SETTINGS_FILE,
        cliFile: CB_SETTINGS_FILE,
        models: readModels().models,
      });
    }
    if (action === 'save_workbench') {
      const patch = args?.patch || {};
      const workbench = saveWorkbenchSettings(patch);
      if (patch?.autoHotUpdate === true) {
        const t = setTimeout(() => {
          maybeAutoHotUpdate('enabled', { force: true }).catch(() => {});
        }, 600);
        t.unref?.();
      }
      return textResult('workbench_saved', false, { ok: true, workbench });
    }
    if (action === 'reset_workbench') {
      const workbench = resetWorkbenchSettings();
      return textResult('workbench_reset', false, { ok: true, workbench });
    }
    if (action === 'save_cli') {
      const cli = patchCliSettings(args?.patch || {});
      return textResult('cli_saved', false, { ok: true, cli });
    }
    return textResult(`未知 settings action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_debug') {
    const action = String(args?.action || 'doctor').trim();
    if (action === 'doctor') {
      const report = runDoctorReport();
      return textResult('doctor_ok', false, report);
    }
    if (action === 'refresh_models') {
      const r = readModels(true);
      return textResult(`models=${r.models.length}`, false, { ok: true, source: r.source, models: r.models });
    }
    if (action === 'smoke_test') {
      const res = await runSmokeTest(String(args?.model || '').trim());
      return textResult(res.ok ? `smoke_ok:${res.latencyMs}ms` : `smoke_err:${res.error}`, !res.ok, res);
    }
    if (action === 'clean_logs') {
      const res = cleanBridgeLogs();
      return textResult(`cleaned=${res.removed}`, false, res);
    }
    if (action === 'mcp_list') {
      const cfg = readCbMcp();
      return textResult('mcp_list', false, { ok: true, file: CB_MCP_FILE, servers: cfg.mcpServers || {} });
    }
    if (action === 'mcp_add') {
      const srvName = String(args?.name || '').trim();
      if (!srvName) return textResult('缺少名称', true, { ok: false, error: '请输入 MCP 名称' });
      let spec;
      try { spec = JSON.parse(String(args?.json || '')); } catch (e) { return textResult(`JSON 解析失败：${e.message}`, true, { ok: false, error: `JSON 解析失败：${e.message}` }); }
      const cfg = readCbMcp();
      cfg.mcpServers = cfg.mcpServers || {};
      cfg.mcpServers[srvName] = spec;
      mkdirSync(CB_ROOT, { recursive: true });
      writeFileSync(CB_MCP_FILE, JSON.stringify(cfg, null, 2), 'utf8');
      return textResult(`mcp_added:${srvName}`, false, { ok: true, file: CB_MCP_FILE, servers: cfg.mcpServers });
    }
    if (action === 'mcp_remove') {
      const srvName = String(args?.name || '').trim();
      const cfg = readCbMcp();
      if (!cfg.mcpServers || !cfg.mcpServers[srvName]) return textResult('未找到该 MCP', true, { ok: false, error: `没有这个 MCP：${srvName}` });
      delete cfg.mcpServers[srvName];
      writeFileSync(CB_MCP_FILE, JSON.stringify(cfg, null, 2), 'utf8');
      return textResult(`mcp_removed:${srvName}`, false, { ok: true, file: CB_MCP_FILE, servers: cfg.mcpServers });
    }
    return textResult(`未知 debug action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_update') {
    const action = String(args?.action || 'check').trim();
    if (action === 'check') {
      const res = await checkUpdates();
      res.activeUpgrade = activeUpgradeView();
      if (loadWorkbenchSettings().autoHotUpdate && res.plugin.hasUpdate && res.activeUpgrade?.state !== 'running') {
        const autoRes = await maybeAutoHotUpdate('ui_check', { prefetchedCheck: res });
        if (autoRes?.activeUpgrade) res.activeUpgrade = autoRes.activeUpgrade;
        res.autoHotUpdate = autoRes;
      }
      return textResult(`plugin=${res.plugin.current}->${res.plugin.latest || '?'}`, false, res);
    }
    if (action === 'upgrade_plugin_start' || action === 'upgrade_plugin') {
      const res = startPluginUpgradeAsync();
      return textResult(`upgrade_plugin:${res.activeUpgrade.state}`, false, res);
    }
    if (action === 'upgrade_cli_start' || action === 'upgrade_cli') {
      const res = startCliUpgradeAsync();
      return textResult(`upgrade_cli:${res.activeUpgrade.state}`, false, res);
    }
    if (action === 'upgrade_poll') {
      const view = activeUpgradeView();
      return textResult(`upgrade:${view.state}`, false, { ok: true, activeUpgrade: view });
    }
    return textResult(`未知 update action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_feedback') {
    const action = String(args?.action || 'info').trim();
    if (action === 'info') {
      const info = await getFeedbackInfoPayload();
      return textResult(`feedback_ready:${info.endpointConfigured ? 'cloud' : (info.ghAvailable ? 'gh' : 'copy')}`, false, info);
    }
    if (action === 'submit') {
      const res = await submitFeedback(args || {});
      return textResult(res.ok ? res.message : res.error, !res.ok, res);
    }
    return textResult(`未知 feedback action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_analytics') {
    const data = computeCreditAnalytics(Boolean(args?.force));
    return textResult(`credits=${data.totalCredits} sessions=${data.scannedSessions}`, false, data);
  }

  if (name === 'codebuddy_ui_queue') {
    const action = String(args?.action || 'list').trim();
    const sid = String(args?.session_id || '').trim();
    if (action === 'list') {
      return textResult('queue_list', false, { ok: true, queues: getQueuesSnapshot() });
    }
    if (action === 'enqueue') {
      const prompt = String(args?.prompt || '').trim();
      if (!sid || !prompt) return textResult('缺少 session_id 或 prompt', true, { ok: false, error: '队列指令不能为空' });
      const item = enqueueSessionPrompt({
        sessionId: sid,
        prompt,
        workDir: String(args?.work_dir || '').trim(),
        model: String(args?.model || '').trim(),
        effort: String(args?.effort || '').trim(),
        permissionMode: String(args?.permission_mode || '').trim(),
        profile: String(args?.profile || '').trim(),
      });
      drainSessionQueueIfIdle(sid);
      return textResult(`queued:${item.id}`, false, { ok: true, item, queues: getQueuesSnapshot() });
    }
    if (action === 'remove') {
      removeQueuedPrompt(sid, String(args?.item_id || '').trim());
      return textResult('queue_removed', false, { ok: true, queues: getQueuesSnapshot() });
    }
    if (action === 'clear') {
      clearSessionQueue(sid);
      return textResult('queue_cleared', false, { ok: true, queues: getQueuesSnapshot() });
    }
    return textResult(`未知 queue action: ${action}`, true, { ok: false, error: `未知 action: ${action}` });
  }

  if (name === 'codebuddy_ui_git') {
    const res = await handleGitAction(args || {});
    return textResult(res.ok ? (res.message || 'git_ok') : res.error, !res.ok, res);
  }

  if (name === 'codebuddy_ui_snapshot') {
    const snap = buildSnapshotPayload(String(args?.focus_job_id || '').trim());
    return textResult(`jobs=${snap.jobs.length} running=${snap.runningCount}`, false, snap);
  }

  if (name === 'codebuddy_ui_feed') {
    const jobId = String(args?.job_id || '').trim();
    const sessionId = String(args?.session_id || '').trim();
    const afterSeq = Number.isFinite(Number(args?.after_seq)) ? Number(args.after_seq) : 0;

    if (jobId) {
      const job = jobs.get(jobId);
      if (!job) {
        return textResult(`找不到作业：${jobId}`, true, { found: false, jobId });
      }
      const events = afterSeq > 0 ? job.events.filter((e) => e.seq > afterSeq) : job.events.slice(-250);
      let priorEvents = undefined;
      if (afterSeq === 0 && job.sessionId) {
        const sFile = findSessionFile(job.sessionId);
        if (sFile) {
          const hist = readSessionTimeline(sFile, 200).filter((e) => e.at > 0 && e.at < job.startedAt - 1500);
          if (hist.length) priorEvents = hist;
        }
      }
      const payload = {
        found: true,
        mode: 'job',
        job: jobView(job, false),
        prompt: job.prompt,
        priorEvents,
        events,
        streamingText: job.streamingText || '',
        lastSeq: job.seq,
        totalBuffered: job.events.length,
      };
      return textResult(`job=${job.id} state=${job.state} events=${events.length}`, false, payload);
    }

    if (sessionId) {
      if (!isValidSessionId(sessionId)) return textResult('session_id 不合法', true, { found: false });
      const activeJob = [...jobs.values()].find((j) => j.sessionId === sessionId && j.state === 'running');
      const file = findSessionFile(sessionId);
      if (!file && !activeJob) return textResult(`找不到会话：${sessionId}`, true, { found: false, sessionId });
      const meta = file ? readSessionMeta(file) : { id: sessionId, title: '', cwd: activeJob?.workDir || '', model: activeJob?.model || '', messages: 0 };
      const events = file ? readSessionTimeline(file, 250) : [];
      const payload = {
        found: true,
        mode: 'session',
        activeJobId: activeJob?.id || '',
        session: {
          sessionId: meta.id,
          title: meta.title || '(无标题)',
          cwd: meta.cwd || activeJob?.workDir || '',
          model: meta.model || activeJob?.model || '',
          messages: meta.messages,
          totalCredits: meta.totalCredits,
          file: file || '',
        },
        events,
        lastSeq: events.length ? events[events.length - 1].seq : 0,
      };
      return textResult(`session=${sessionId} events=${events.length}`, false, payload);
    }

    return textResult('缺少 job_id 或 session_id', true, { found: false });
  }

  if (name === 'codebuddy_ui_send') {
    if (!CLI_JS) return textResult('找不到 CodeBuddy CLI', true, { ok: false, error: '找不到 CodeBuddy CLI' });
    const prompt = String(args?.prompt || '').trim();
    if (!prompt) return textResult('缺少 prompt', true, { ok: false, error: '消息不能为空' });

    let interruptedJobId = '';
    const interruptId = String(args?.interrupt_job_id || '').trim();
    if (interruptId) {
      const oldJob = jobs.get(interruptId);
      if (oldJob && oldJob.state === 'running') {
        try { oldJob.child?.kill('SIGKILL'); } catch {}
        oldJob.state = 'cancelled';
        oldJob.endedAt = Date.now();
        oldJob.error = '已被用户中断并插入干预指令';
        clearTimeout(oldJob.timer);
        pushJobEvent(oldJob, { kind: 'result', isError: true, title: '已中断当前执行，切换至用户干预指令', detail: prompt.slice(0, 300) });
        interruptedJobId = oldJob.id;
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    const rawSession = String(args?.session_id || '').trim();
    const sessionId =
      !rawSession || rawSession === 'new'
        ? newSessionId()
        : isValidSessionId(rawSession)
          ? rawSession
          : newSessionId();

    let workDirInput = String(args?.work_dir || '').trim();
    if (!workDirInput && rawSession && rawSession !== 'new') {
      const sFile = findSessionFile(sessionId);
      if (sFile) {
        const meta = readSessionMeta(sFile);
        if (meta.cwd && existsSync(meta.cwd)) workDirInput = meta.cwd;
      }
    }
    const workDir = resolveWorkDir(workDirInput);
    if (!existsSync(workDir)) {
      return textResult(`工作目录不存在：${workDir}`, true, { ok: false, error: `工作目录不存在：${workDir}` });
    }

    const wb = loadWorkbenchSettings();
    const prof = resolveProfile(wb, args?.profile);
    const model = String(args?.model || prof?.model || wb.defaultModel || DEFAULT_MODEL || 'deepseek-v4.1-flash').trim();
    const effort = String(args?.effort || prof?.effort || wb.defaultEffort || DEFAULT_EFFORT || 'high').trim();
    const permissionMode = String(args?.permission_mode || prof?.permissionMode || wb.defaultPermissionMode || 'bypassPermissions').trim();

    const job = startJob({
      prompt,
      workDir,
      sessionId,
      model,
      effort,
      permissionMode,
      profile: prof?.id || '',
      worktree: args?.worktree || '',
      origin: 'user',
    });

    return textResult(
      `已发送。jobId=${job.id} session=${job.sessionId}`,
      false,
      {
        ok: true,
        jobId: job.id,
        sessionId: job.sessionId,
        workDir: job.workDir,
        model: job.model,
        effort: job.effort,
        interruptedJobId: interruptedJobId || undefined,
        job: jobView(job, false),
      }
    );
  }

  if (name === 'codebuddy_info') {
    let version = 'unknown';
    try {
      version = execFileSync(process.execPath, [CLI_JS, '--version'], { encoding: 'utf8', timeout: 15000, env: cleanEnv() }).trim();
    } catch {}
    return textResult(
      JSON.stringify(
        {
          cli: CLI_JS,
          version,
          defaultWorkDir: DEFAULT_WORKDIR || '(未设置，用用户主目录)',
          defaultWaitMs: DEFAULT_WAIT_MS,
          jobMaxMs: JOB_MAX_MS,
          runningJobs: [...jobs.values()].filter((j) => j.state === 'running').length,
          logDir: LOG_DIR,
          liveLogFile: LIVE_LOG_FILE,
          uiHtmlPath: UI_HTML_PATH,
          uiHtmlReady: existsSync(UI_HTML_PATH),
          cbMcpFile: CB_MCP_FILE,
          projectsDir: PROJECTS_DIR,
        },
        null,
        1
      )
    );
  }

  if (name === 'codebuddy_models') {
    const r = readModels();
    return textResult(`来源：${r.source}\n` + r.models.join('\n'));
  }

  if (name === 'codebuddy_workspaces') {
    const map = new Map();
    for (const item of sessionFiles({ limit: 2000 })) {
      const meta = readSessionMeta(item.file);
      const cwd = meta.cwd || '';
      if (!cwd) continue;
      const row = map.get(cwd) || { cwd, sessions: 0, lastAt: 0 };
      row.sessions += 1;
      row.lastAt = Math.max(row.lastAt, meta.lastAt || item.mtimeMs);
      map.set(cwd, row);
    }
    const rows = [...map.values()].sort((a, b) => b.lastAt - a.lastAt);
    if (!rows.length) return textResult('还没有任何工作区记录。');
    return textResult(rows.map((r) => `${r.cwd}\n  会话 ${r.sessions} 个，最近 ${new Date(r.lastAt).toLocaleString()}`).join('\n'));
  }

  if (name === 'codebuddy_workspace_create') {
    const dir = path.resolve(String(args?.path || ''));
    if (!args?.path) return textResult('缺少 path', true);
    try { mkdirSync(dir, { recursive: true }); } catch (e) { return textResult(`建目录失败：${e.message}`, true); }
    let gitNote = '';
    if (args?.git) {
      const ok = await new Promise((resolve) => {
        execFile('git', ['init'], { cwd: dir, windowsHide: true }, (err) => resolve(!err));
      });
      gitNote = ok ? '\n已 git init' : '\n（git init 失败，可能没装 git）';
    }
    return textResult(`已就绪：${dir}${gitNote}\n可以直接对它指派任务。`);
  }

  if (name === 'codebuddy_sessions') {
    const cwd = args?.work_dir ? resolveWorkDir(args.work_dir) : '';
    const limit = Math.min(Number(args?.limit) || 20, 100);
    const items = sessionFiles({ cwd, limit });
    if (!items.length) return textResult(cwd ? `该目录下没有对话记录：${cwd}` : '没有对话记录。');
    const lines = items.map((it) => {
      const m = readSessionMeta(it.file);
      return `${m.id}\n  ${m.title || '(无标题)'}\n  ${m.messages} 条消息 · 最近 ${new Date(it.mtimeMs).toLocaleString()}${m.model ? ' · ' + m.model : ''}`;
    });
    return textResult(lines.join('\n\n'));
  }

  if (name === 'codebuddy_session_history') {
    const id = String(args?.session_id || '');
    if (!isValidSessionId(id)) return textResult('session_id 不合法', true);
    const file = findSessionFile(id);
    if (!file) return textResult(`找不到对话：${id}`, true);
    const limit = Math.min(Number(args?.limit) || 20, 100);
    const rows = readSessionTail(file, limit);
    if (!rows.length) return textResult('这个对话里还没有消息。');
    return textResult(rows.map((r) => `[${r.role}] ${r.text}`).join('\n\n---\n\n'));
  }

  if (name === 'codebuddy_session_delete') {
    const id = String(args?.session_id || '');
    if (!isValidSessionId(id)) return textResult('session_id 不合法', true);
    const file = findSessionFile(id);
    if (!file) return textResult(`找不到对话：${id}`, true);
    try { unlinkSync(file); } catch (e) { return textResult(`删除失败：${e.message}`, true); }
    return textResult(`已删除对话 ${id}`);
  }

  if (name === 'codebuddy_mcp_list') {
    const cfg = readCbMcp();
    const names = Object.keys(cfg.mcpServers || {});
    if (!names.length) return textResult('CodeBuddy 当前没有挂载任何 MCP。');
    return textResult(JSON.stringify(cfg.mcpServers, null, 1));
  }

  if (name === 'codebuddy_mcp_add') {
    const srvName = String(args?.name || '').trim();
    if (!srvName) return textResult('缺少 name', true);
    let spec;
    try { spec = JSON.parse(String(args?.json || '')); } catch (e) { return textResult(`json 解析失败：${e.message}`, true); }
    const cfg = readCbMcp();
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers[srvName] = spec;
    try { writeFileSync(CB_MCP_FILE, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { return textResult(`写入失败：${e.message}`, true); }
    return textResult(`已写入 ${srvName} 到 ${CB_MCP_FILE}\n下次 CodeBuddy 启动生效。`);
  }

  if (name === 'codebuddy_mcp_remove') {
    const srvName = String(args?.name || '').trim();
    const cfg = readCbMcp();
    if (!cfg.mcpServers || !cfg.mcpServers[srvName]) return textResult(`没有这个 MCP：${srvName}`, true);
    delete cfg.mcpServers[srvName];
    try { writeFileSync(CB_MCP_FILE, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { return textResult(`写入失败：${e.message}`, true); }
    return textResult(`已移除 ${srvName}`);
  }

  // ------- 执行类 -------
  if (!CLI_JS) return textResult('找不到 CodeBuddy CLI，请先 npm i -g @tencent-ai/codebuddy-code', true);

  if (name === 'codebuddy_run') {
    const prompt = String(args?.prompt || '').trim();
    if (!prompt) return textResult('缺少 prompt', true);
    const workDir = resolveWorkDir(args?.work_dir);
    if (!existsSync(workDir)) return textResult(`工作目录不存在：${workDir}（可先用 codebuddy_workspace_create）`, true);

    const wb = loadWorkbenchSettings();
    const prof = resolveProfile(wb, args?.profile);
    const rawSession = String(args?.session || '').trim();
    const sessionId =
      rawSession === 'new'
        ? newSessionId()
        : rawSession && isValidSessionId(rawSession)
          ? rawSession
          : (prof?.alwaysNewSession || wb.alwaysNewSession)
            ? newSessionId()
            : makeSessionId(workDir);

    const waitMs = Number.isFinite(args?.wait_ms) ? Math.max(0, Number(args.wait_ms)) : (wb.waitMs ?? DEFAULT_WAIT_MS);

    const job = startJob({
      prompt,
      workDir,
      sessionId,
      model: (args?.model || prof?.model || wb.defaultModel || DEFAULT_MODEL) || '',
      effort: (args?.effort || prof?.effort || wb.defaultEffort || DEFAULT_EFFORT) || '',
      allowedTools: args?.allowed_tools ? String(args.allowed_tools) : '',
      disallowedTools: args?.disallowed_tools ? String(args.disallowed_tools) : '',
      permissionMode: args?.permission_mode ? String(args.permission_mode) : '',
      profile: prof?.id || '',
      jsonSchema: args?.json_schema ? String(args.json_schema) : '',
      worktree: args?.worktree || '',
      maxTurns: Number.isFinite(Number(args?.max_turns)) ? Number(args.max_turns) : 0,
      appendSystemPrompt: args?.append_system_prompt ? String(args.append_system_prompt) : '',
      addDirs: Array.isArray(args?.add_dirs) ? args.add_dirs.map(String) : [],
    });

    if (waitMs === 0) {
      return textResult(
        `已提交。jobId=${job.id}\nsession=${sessionId}${job.profile ? `\nprofile=${job.profile}` : ''}${job.worktree ? `\nworktree=${job.worktree}` : ''}\n实时日志=${job.logFile}\n` +
          `可在右侧「CodeBuddy 实时看板」实时查看执行过程，或用 codebuddy_status 查进度。`
      );
    }

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && job.state === 'running') {
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (job.state === 'running') {
      return textResult(
        `还在跑（已 ${Math.round((Date.now() - job.startedAt) / 1000)}s）。jobId=${job.id}，session=${job.sessionId}\n` +
          `最近动作：${job.tools.slice(-5).map((t) => t.name).join(' → ') || '（还没调用工具）'}\n` +
          `实时日志：${job.logFile}\n` +
          `用 codebuddy_status 查或在「CodeBuddy 实时看板」围观，别重复提交同一任务。`
      );
    }

    const v = jobView(job, true);
    if (job.state !== 'done') {
      return textResult(
        `执行未成功（${job.state}）：${job.error || '未知'}\n实时日志：${job.logFile}\n\n已产生文本：\n${v.text.slice(-1200)}`,
        true
      );
    }
    const receipt = wb.enableExecutionReceipt !== false
      ? `\n\n${buildExecutionReceiptText(job)}`
      : `\n\n[session=${job.sessionId} | job=${job.id} | log=${job.logFile}]`;
    return textResult(
      (v.text.trim() || '（完成，无文本输出；可能只做了文件改动）') + receipt
    );
  }

  if (name === 'codebuddy_status') {
    const job = jobs.get(String(args?.job_id || ''));
    if (!job) return textResult('没有这个 jobId（进程重启后作业会丢）', true);
    return textResult(JSON.stringify(jobView(job, Boolean(args?.with_text)), null, 1));
  }

  if (name === 'codebuddy_cancel') {
    const job = jobs.get(String(args?.job_id || ''));
    if (!job) return textResult('没有这个 jobId', true);
    if (job.state !== 'running') return textResult(`作业已结束（${job.state}）`);
    try { job.child?.kill('SIGKILL'); } catch {}
    job.state = 'cancelled';
    job.endedAt = Date.now();
    clearTimeout(job.timer);
    pushJobEvent(job, { kind: 'result', isError: true, title: '作业已被用户取消', detail: '已发送 SIGKILL 终止子进程。' });
    return textResult('已取消');
  }

  return textResult(`未知工具：${name}`, true);
}

// ---------------------------------------------------------------- 传输层

let buf = '';
let pending = 0;
let stdinClosed = false;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;
  pending++;
  try {
    switch (method) {
      case 'initialize': {
        const clientProto = typeof params?.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : '2025-03-26';
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientProto,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: { name: 'agy-codebuddy', version: readLocalPluginVersion() },
          },
        });
        break;
      }
      case 'tools/list':
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        break;
      case 'tools/call': {
        const res = await callTool(params?.name, params?.arguments || {});
        send({ jsonrpc: '2.0', id, result: res });
        break;
      }
      case 'resources/list':
        send({
          jsonrpc: '2.0',
          id,
          result: {
            resources: [
              {
                uri: MONITOR_URI,
                name: 'CodeBuddy 实时看板',
                description: '实时监控 CodeBuddy 执行过程、工具调用、思考与日志落盘',
                mimeType: MONITOR_MIME,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        });
        break;
      case 'resources/read': {
        const uri = String(params?.uri || '');
        if (uri !== MONITOR_URI) {
          send({ jsonrpc: '2.0', id, error: { code: -32002, message: `Resource not found: ${uri}` } });
          break;
        }
        send({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: MONITOR_URI,
                mimeType: MONITOR_MIME,
                text: readMonitorHtml(),
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          },
        });
        break;
      }
      case 'ping':
        send({ jsonrpc: '2.0', id, result: {} });
        break;
      default:
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message || e) } });
  } finally {
    pending--;
    if (stdinClosed && pending === 0) process.exit(0);
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    handleMessage(msg);
  }
});

process.stdin.on('end', () => {
  stdinClosed = true;
  if (pending === 0) process.exit(0);
});

startAutoHotUpdateTimers();
