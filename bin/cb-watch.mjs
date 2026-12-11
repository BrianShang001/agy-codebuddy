#!/usr/bin/env node
/**
 * cb-watch.mjs
 * ------------------------------------------------------------------
 * 在 Antigravity 右侧栏 Terminal（或任意终端）中以接近原生 CodeBuddy CLI
 * 对话界面的风格实时围观反重力派发的作业，并支持按 r 一键切入真正的
 * `codebuddy --resume <sessionId>` 原版交互界面接管对话。
 *
 * 快捷键：
 *   r  无缝切入原生 CodeBuddy 交互会话（接管当前对话，退出后回到看板）
 *   h  打开历史作业 / 会话选择器（↑/↓ 选择，Enter 确认，Esc 返回）
 *   l  切回实时跟踪最新作业
 *   t  切换展开 / 折叠思考过程与工具详情
 *   c  清屏重绘
 *   q  退出
 * ------------------------------------------------------------------
 */

import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

const HOME = os.homedir();
const CB_ROOT = path.join(HOME, '.codebuddy');
const PROJECTS_DIR = path.join(CB_ROOT, 'projects');
const LOG_DIR = (process.env.CB_FULL_LOG_DIR || '').trim() || path.join(CB_ROOT, 'bridge-logs');
const ACTIVE_META_FILE = path.join(LOG_DIR, 'active.json');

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
const CLI_JS = findCodebuddyCli();

const KEEP_ENV = /^(PATH|Path|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|SystemRoot|WINDIR|TEMP|TMP|PATHEXT|COMSPEC|USERNAME|USERDOMAIN|LANG|LC_ALL|TERM|COLORTERM|WT_SESSION|http_proxy|https_proxy|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|no_proxy)$/;

function cleanEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP_ENV.test(k)) out[k] = v;
  out.CODEBUDDY_DISABLE_IDE = '1';
  return out;
}

// ---------------------------------------------------------------- ANSI 样式

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  brightCyan: '\x1b[96m',
  brightWhite: '\x1b[97m',
  bgPrompt: '\x1b[48;5;236m',
  bgSelect: '\x1b[48;5;24m',
};

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function cols() {
  return Math.max(56, Math.min(120, process.stdout.columns || 88));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtClock(ts) {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fmtShortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtNum(n) {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '');
}

function styleMarkdownLine(line) {
  if (/^#{1,3}\s+/.test(line)) {
    return `${C.bold}${C.brightWhite}${line}${C.reset}`;
  }
  if (/^```/.test(line.trim())) {
    return `${C.gray}${line}${C.reset}`;
  }
  if (/^\s*\|/.test(line)) {
    return `${C.cyan}${line}${C.reset}`;
  }
  return line
    .replace(/\*\*([^*\n]+)\*\*/g, `${C.bold}${C.brightWhite}$1${C.reset}`)
    .replace(/`([^`\n]+)`/g, `${C.brightCyan}$1${C.reset}`);
}

// ---------------------------------------------------------------- 数据读取

function readActiveMeta() {
  if (!existsSync(ACTIVE_META_FILE)) return null;
  try { return JSON.parse(readFileSync(ACTIVE_META_FILE, 'utf8')); } catch { return null; }
}

function listBridgeLogs(limit = 30) {
  if (!existsSync(LOG_DIR)) return [];
  try {
    return readdirSync(LOG_DIR)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => {
        const file = path.join(LOG_DIR, n);
        let st;
        try { st = statSync(file); } catch { return null; }
        const m = n.match(/^(\d{8}-\d{6})_([a-zA-Z0-9]+)\.jsonl$/);
        const jobId = m ? m[2] : n.replace(/\.jsonl$/, '');
        let title = '';
        let sessionId = '';
        let workDir = '';
        let model = '';
        try {
          const head = readFileSync(file, 'utf8').split('\n').slice(0, 6);
          for (const line of head) {
            if (!line.trim()) continue;
            const e = JSON.parse(line);
            if (e.kind === 'prompt' && !title) title = String(e.detail || e.title || '').replace(/\s+/g, ' ').slice(0, 56);
            if (e.kind === 'init') {
              const sm = String(e.detail || '').match(/session=([^\s\n]+)/);
              const cm = String(e.detail || '').match(/cwd=([^\r\n]+)/);
              if (sm) sessionId = sm[1];
              if (cm) workDir = cm[1].trim();
              const mm = String(e.title || '').match(/·\s*(.+)$/);
              if (mm) model = mm[1].trim();
            }
          }
        } catch {}
        return {
          source: 'bridge',
          id: jobId,
          file,
          sessionId,
          workDir,
          model,
          title: title || n,
          mtimeMs: st.mtimeMs,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit);
  } catch {
    return [];
  }
}

function blocksText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim());
  }
  return parts.join('\n');
}

function listProjectSessions(limit = 20) {
  if (!existsSync(PROJECTS_DIR)) return [];
  const out = [];
  try {
    for (const slug of readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
      const dir = path.join(PROJECTS_DIR, slug);
      let names = [];
      try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
      for (const n of names) {
        const file = path.join(dir, n);
        let st;
        try { st = statSync(file); } catch { continue; }
        out.push({ source: 'session', id: n.replace(/\.jsonl$/, ''), sessionId: n.replace(/\.jsonl$/, ''), file, mtimeMs: st.mtimeMs });
      }
    }
  } catch {}
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, limit).map((it) => {
    let title = '';
    let workDir = '';
    let model = '';
    try {
      const lines = readFileSync(it.file, 'utf8').split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        let d;
        try { d = JSON.parse(line); } catch { continue; }
        if (d.cwd && !workDir) workDir = d.cwd;
        if ((d.model || d.providerData?.model) && !model) model = d.model || d.providerData?.model;
        if (!title && d.type === 'message' && d.role === 'user') {
          title = blocksText(d.content).replace(/\s+/g, ' ').slice(0, 56);
        }
        if (title && workDir && model) break;
      }
    } catch {}
    return { ...it, title: title || '(无标题)', workDir, model };
  });
}

function summarizeInput(toolName, input) {
  if (!input || typeof input !== 'object') return String(input || '').slice(0, 72);
  const pick = [input.file_path, input.path, input.command, input.pattern, input.query, input.url, input.description].find(
    (v) => typeof v === 'string' && v.trim()
  );
  if (pick) {
    const clean = pick.replace(/\s+/g, ' ').trim();
    return clean.length > 76 ? clean.slice(0, 76) + '…' : clean;
  }
  try { return JSON.stringify(input).slice(0, 76); } catch { return ''; }
}

function extractResultText(output) {
  if (output == null) return '';
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) return output.map((x) => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean).join('\n');
  if (typeof output === 'object') return typeof output.text === 'string' ? output.text : JSON.stringify(output, null, 2);
  return String(output);
}

function parseEventsFromFile(item) {
  if (!item?.file || !existsSync(item.file)) return [];
  let raw = '';
  try { raw = readFileSync(item.file, 'utf8'); } catch { return []; }
  const lines = raw.split('\n');
  const events = [];

  if (item.source === 'bridge') {
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      try { events.push(JSON.parse(s)); } catch {}
    }
    return events;
  }

  let seq = 0;
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    let d;
    try { d = JSON.parse(s); } catch { continue; }
    const at = Number(d.timestamp) || 0;
    if (d.type === 'message') {
      const txt = blocksText(d.content);
      if (!txt) continue;
      events.push({ seq: ++seq, at, kind: d.role === 'user' ? 'prompt' : 'text', title: d.role === 'user' ? '派发指令' : '模型输出', detail: txt });
    } else if (d.type === 'reasoning') {
      const txt = blocksText(d.content) || d.text || d.reasoning || d.summary || d.providerData?.reasoning || '';
      if (!txt) continue;
      events.push({ seq: ++seq, at, kind: 'thinking', title: `思考过程（${String(txt).length} 字）`, detail: String(txt) });
    } else if (d.type === 'function_call') {
      const toolName = d.name || d.providerData?.name || 'Tool';
      let args = d.arguments ?? d.input ?? '';
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch {} }
      const brief = summarizeInput(toolName, args);
      events.push({
        seq: ++seq, at, kind: 'tool_use', toolName,
        title: brief ? `${toolName} · ${brief}` : toolName,
        detail: typeof args === 'object' ? JSON.stringify(args, null, 2) : String(args),
      });
    } else if (d.type === 'function_call_result') {
      const toolName = d.name || 'Tool';
      const outTxt = extractResultText(d.output).replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, '').trim();
      const isError = d.status === 'error' || d.is_error === true;
      events.push({ seq: ++seq, at, kind: 'tool_result', toolName, isError, title: `${toolName} ${isError ? '失败' : '完成'}`, detail: outTxt });
    }
  }
  return events;
}

// ---------------------------------------------------------------- 渲染器

const appState = {
  mode: 'live', // 'live' | 'view' | 'history'
  currentItem: null,
  printedSeq: 0,
  verbose: false,
  spinnerIdx: 0,
  statusShown: false,
  historyItems: [],
  historyCursor: 0,
  paused: false,
  activeMeta: null,
};

function clearStatusLine() {
  if (appState.statusShown) {
    process.stdout.write('\r\x1b[2K');
    appState.statusShown = false;
  }
}

function writeLine(str = '') {
  clearStatusLine();
  process.stdout.write(str + '\n');
}

function printBanner(item, meta) {
  const w = cols();
  const inner = w - 2;
  const modeTag = appState.mode === 'live' ? `${C.green}● 实时监听${C.reset}` : `${C.cyan}◎ 历史回放${C.reset}`;
  const model = meta?.model || item?.model || '默认模型';
  const sessionId = meta?.sessionId || item?.sessionId || '-';
  const workDir = meta?.workDir || item?.workDir || '-';
  const idLabel = item ? `${item.source === 'bridge' ? '作业' : '会话'} ${item.id}` : '等待新作业';

  const hrTop = `${C.gray}╭─ ${C.bold}${C.brightCyan}CodeBuddy Terminal View${C.reset} ${C.gray}${'─'.repeat(Math.max(4, inner - 26))}╮${C.reset}`;
  const hrBot = `${C.gray}╰${'─'.repeat(inner)}╯${C.reset}`;

  writeLine(hrTop);
  writeLine(`${C.gray}│${C.reset} ${modeTag}  ${C.bold}${idLabel}${C.reset}  ${C.gray}·${C.reset}  模型 ${C.brightWhite}${model}${C.reset}`);
  writeLine(`${C.gray}│${C.reset} ${C.gray}工作区:${C.reset} ${workDir}`);
  writeLine(`${C.gray}│${C.reset} ${C.gray}会话ID:${C.reset} ${C.cyan}${sessionId}${C.reset}  ${C.gray}·  [r]原版对话接管  [h]历史  [t]详情:${appState.verbose ? '开' : '关'}  [q]退出${C.reset}`);
  writeLine(hrBot);
  writeLine('');
}

function printEvent(evt) {
  const time = `${C.gray}${fmtClock(evt.at)}${C.reset}`;

  if (evt.kind === 'prompt') {
    const raw = String(evt.detail || evt.title || '').trim();
    const lines = raw.split(/\r?\n/);
    const show = appState.verbose ? lines : lines.slice(0, 6);
    writeLine(`${C.bgPrompt}${C.bold}${C.brightCyan} ❯ ${C.brightWhite}${show[0] || ''}${C.reset}`);
    for (const l of show.slice(1)) {
      writeLine(`${C.bgPrompt}   ${C.white}${l}${C.reset}`);
    }
    if (!appState.verbose && lines.length > 6) {
      writeLine(`${C.gray}   …（还有 ${lines.length - 6} 行指令，按 t 展开）${C.reset}`);
    }
    writeLine('');
    return;
  }

  if (evt.kind === 'init') {
    writeLine(`${C.gray}  [init] ${evt.title} (${fmtClock(evt.at)})${C.reset}`);
    return;
  }

  if (evt.kind === 'thinking') {
    const txt = String(evt.detail || '').trim();
    const lines = txt.split(/\r?\n/);
    const maxL = appState.verbose ? 40 : 4;
    writeLine(`${C.magenta}∴ ${C.italic}${evt.title}${C.reset} ${time}`);
    for (const l of lines.slice(0, maxL)) {
      writeLine(`${C.gray}${C.italic}  ${l}${C.reset}`);
    }
    if (lines.length > maxL) {
      writeLine(`${C.gray}  …（省略 ${lines.length - maxL} 行思考，按 t 展开）${C.reset}`);
    }
    return;
  }

  if (evt.kind === 'tool_use') {
    const toolName = evt.toolName || 'Tool';
    const brief = String(evt.title || '').replace(new RegExp(`^${toolName}\\s*·\\s*`), '');
    const argPreview = brief && brief !== toolName ? `(${brief})` : '()';
    writeLine(`${C.yellow}⏺${C.reset} ${C.bold}${C.brightWhite}${toolName}${C.reset}${C.gray}${argPreview}${C.reset} ${time}`);
    if (appState.verbose && evt.detail) {
      for (const l of String(evt.detail).split(/\r?\n/).slice(0, 20)) {
        writeLine(`${C.gray}    ${l}${C.reset}`);
      }
    }
    return;
  }

  if (evt.kind === 'tool_result') {
    const detail = String(evt.detail || '').trim();
    const lines = detail ? detail.split(/\r?\n/) : [];
    const maxL = appState.verbose ? 24 : 3;
    const prefix = evt.isError ? `${C.red}  ⎿  ✗ ` : `${C.gray}  ⎿  `;
    if (!lines.length) {
      writeLine(`${prefix}${evt.title}${C.reset}`);
    } else {
      writeLine(`${prefix}${lines[0].slice(0, 140)}${C.reset}`);
      for (const l of lines.slice(1, maxL)) {
        writeLine(`${evt.isError ? C.red : C.gray}     ${l.slice(0, 140)}${C.reset}`);
      }
      if (lines.length > maxL) {
        writeLine(`${C.gray}     … +${lines.length - maxL} lines${appState.verbose ? '' : '（按 t 展开）'}${C.reset}`);
      }
    }
    return;
  }

  if (evt.kind === 'text') {
    const lines = String(evt.detail || '').split(/\r?\n/);
    writeLine(`${C.brightCyan}●${C.reset} ${styleMarkdownLine(lines[0] || '')}`);
    for (const l of lines.slice(1)) {
      writeLine(`  ${styleMarkdownLine(l)}`);
    }
    writeLine('');
    return;
  }

  if (evt.kind === 'stderr') {
    writeLine(`${C.red}  ! [stderr] ${evt.title}${C.reset}`);
    if (appState.verbose && evt.detail) {
      for (const l of String(evt.detail).split(/\r?\n/).slice(0, 12)) {
        writeLine(`${C.red}    ${l}${C.reset}`);
      }
    }
    return;
  }

  if (evt.kind === 'result') {
    const icon = evt.isError ? `${C.red}✗` : `${C.green}✓`;
    const color = evt.isError ? C.red : C.green;
    const u = appState.activeMeta?.usage;
    const usageStr = u && (u.inputTokens || u.credits !== null)
      ? ` · in ${fmtNum(u.inputTokens)} / cache ${fmtNum(u.cacheReadTokens)} / out ${fmtNum(u.outputTokens)}${u.credits !== null && u.credits !== undefined ? ` · 积分 ${u.credits}` : ''}`
      : '';
    writeLine(`${C.gray}─── ${icon} ${color}${evt.title}${C.reset}${C.gray}${usageStr} ───${C.reset}`);
    writeLine('');
    return;
  }

  writeLine(`${C.gray}  · ${evt.title} (${fmtClock(evt.at)})${C.reset}`);
}

function renderStatusBar() {
  if (appState.paused || appState.mode === 'history' || !process.stdout.isTTY) return;
  const meta = appState.activeMeta;
  const isRunning = appState.mode === 'live' && meta && meta.state === 'running' && appState.currentItem?.id === meta.jobId;
  let line = '';
  if (isRunning) {
    const spin = SPINNER[appState.spinnerIdx++ % SPINNER.length];
    const sec = Math.max(0, Math.round((Date.now() - (meta.startedAt || Date.now())) / 1000));
    const u = meta.usage || {};
    const cred = u.credits !== null && u.credits !== undefined ? ` · 积分 ${u.credits}` : '';
    const tok = u.inputTokens ? ` · ${fmtNum(u.inputTokens)} in` : '';
    line = `${C.green}${spin} 运行中 ${sec}s${C.reset} ${C.gray}· ${meta.model || 'CodeBuddy'} · ${meta.toolCount || 0} 工具${tok}${cred}  |  [r]接管 [h]历史 [t]详情 [q]退出${C.reset}`;
  } else {
    const label = appState.mode === 'live' ? '实时监听中（空闲）' : '历史回放模式（按 l 回实时）';
    line = `${C.gray}● ${label}  |  [r]原版终端接管  [h]历史  [t]详情:${appState.verbose ? '开' : '关'}  [c]清屏  [q]退出${C.reset}`;
  }
  const maxW = cols() - 1;
  const plain = stripAnsi(line);
  const clipped = plain.length > maxW ? line.slice(0, line.length - (plain.length - maxW)) + C.reset : line;
  process.stdout.write(`\r\x1b[2K${clipped}`);
  appState.statusShown = true;
}

function loadAndRenderItem(item, fullRedraw = true) {
  appState.currentItem = item;
  const events = parseEventsFromFile(item);
  // 补齐 sessionId / workDir / model（如果从 activeMeta 里有更全信息）
  if (appState.activeMeta && item?.source === 'bridge' && appState.activeMeta.jobId === item.id) {
    item.sessionId = appState.activeMeta.sessionId || item.sessionId;
    item.workDir = appState.activeMeta.workDir || item.workDir;
    item.model = appState.activeMeta.model || item.model;
  }
  if (fullRedraw) {
    clearStatusLine();
    if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
    printBanner(item, appState.activeMeta?.jobId === item?.id ? appState.activeMeta : null);
    appState.printedSeq = 0;
  }
  for (const evt of events) {
    const seq = Number(evt.seq) || 0;
    if (seq > appState.printedSeq) {
      printEvent(evt);
      appState.printedSeq = seq;
    }
  }
  renderStatusBar();
}

function getLatestLiveItem() {
  const active = readActiveMeta();
  appState.activeMeta = active;
  if (active?.jsonlFile && existsSync(active.jsonlFile)) {
    return {
      source: 'bridge',
      id: active.jobId,
      file: active.jsonlFile,
      sessionId: active.sessionId || '',
      workDir: active.workDir || '',
      model: active.model || '',
      title: active.lastAction || '',
      mtimeMs: active.updatedAt || active.startedAt || Date.now(),
    };
  }
  const logs = listBridgeLogs(1);
  if (logs.length) return logs[0];
  const sessions = listProjectSessions(1);
  if (sessions.length) return sessions[0];
  return null;
}

function tick() {
  if (appState.paused || appState.mode === 'history') return;
  const active = readActiveMeta();
  appState.activeMeta = active;

  if (appState.mode === 'live') {
    const latest = getLatestLiveItem();
    if (!latest) {
      if (!appState.currentItem) {
        if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
        printBanner(null, null);
        writeLine(`${C.gray}暂无作业日志。请在反重力中派发一次任务，这里会自动接管直播。${C.reset}`);
      }
      renderStatusBar();
      return;
    }
    const switched = !appState.currentItem || appState.currentItem.file !== latest.file;
    loadAndRenderItem(latest, switched);
    return;
  }

  // view 模式下如果正在看某个还在跑的 bridge 作业，也同步刷最新行
  if (appState.currentItem) {
    loadAndRenderItem(appState.currentItem, false);
  }
}

// ---------------------------------------------------------------- 历史选择界面

function openHistoryPicker() {
  const bridges = listBridgeLogs(12);
  const sessions = listProjectSessions(12);
  appState.historyItems = [...bridges, ...sessions];
  appState.historyCursor = 0;
  appState.mode = 'history';
  renderHistoryPicker();
}

function renderHistoryPicker() {
  clearStatusLine();
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
  writeLine(`${C.bold}${C.brightCyan}选择要查看的作业或历史会话${C.reset}  ${C.gray}(↑/↓ 移动 · Enter 打开 · r 直接原生接管 · Esc 返回)${C.reset}`);
  writeLine(`${C.gray}${'─'.repeat(cols())}${C.reset}`);
  if (!appState.historyItems.length) {
    writeLine(`${C.gray}暂无历史记录。按 Esc 返回。${C.reset}`);
    return;
  }
  const maxShow = 18;
  const start = Math.max(0, Math.min(appState.historyCursor - 8, appState.historyItems.length - maxShow));
  const slice = appState.historyItems.slice(start, start + maxShow);
  slice.forEach((it, idx) => {
    const realIdx = start + idx;
    const sel = realIdx === appState.historyCursor;
    const tag = it.source === 'bridge' ? `${C.yellow}[作业]${C.reset}` : `${C.cyan}[会话]${C.reset}`;
    const line = `${sel ? `${C.bgSelect}${C.brightWhite} ▸ ` : '   '}${tag} ${C.bold}${it.id}${C.reset}${sel ? C.bgSelect : ''} ${C.gray}${fmtShortDate(it.mtimeMs)}${C.reset}${sel ? C.bgSelect : ''}  ${it.title}${C.reset}`;
    writeLine(line);
  });
}

// ---------------------------------------------------------------- 原生 CodeBuddy 交互接管

function launchNativeResume(targetItem) {
  const item = targetItem || appState.currentItem || getLatestLiveItem();
  if (!CLI_JS) {
    writeLine(`${C.red}未找到 CodeBuddy CLI，无法启动交互会话。${C.reset}`);
    return;
  }
  const sessionId = item?.sessionId || '';
  const workDir = (item?.workDir && existsSync(item.workDir)) ? item.workDir : process.cwd();

  appState.paused = true;
  clearStatusLine();
  if (process.stdin.isTTY) {
    try { process.stdin.setRawMode(false); } catch {}
    process.stdin.pause();
  }

  process.stdout.write('\x1b[2J\x1b[H');
  console.log(`${C.brightCyan}正在切入原生 CodeBuddy CLI 交互界面…${C.reset}`);
  console.log(`${C.gray}工作区: ${workDir}${sessionId ? `  ·  会话: ${sessionId}` : ''}${C.reset}`);
  console.log(`${C.gray}（退出 CodeBuddy 后将自动返回 cb-watch）${C.reset}\n`);

  const args = [CLI_JS];
  if (sessionId) args.push('--resume', sessionId);

  spawnSync(process.execPath, args, {
    cwd: workDir,
    env: cleanEnv(),
    stdio: 'inherit',
  });

  // 恢复监视器
  appState.paused = false;
  if (process.stdin.isTTY) {
    process.stdin.resume();
    try { process.stdin.setRawMode(true); } catch {}
  }
  appState.mode = 'live';
  const latest = getLatestLiveItem();
  if (latest) loadAndRenderItem(latest, true);
}

// ---------------------------------------------------------------- 启动入口

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  console.log('用法: cb-watch [--once] [--resume|-r] [--history|-h]');
  process.exit(0);
}

if (argv.includes('--once')) {
  const item = getLatestLiveItem();
  if (!item) {
    console.log('暂无 CodeBuddy 作业或历史会话。');
  } else {
    loadAndRenderItem(item, true);
  }
  process.exit(0);
}

if (argv.includes('--resume') || argv.includes('-r')) {
  const item = getLatestLiveItem();
  if (!CLI_JS) {
    console.error('找不到 CodeBuddy CLI');
    process.exit(1);
  }
  const args = [CLI_JS];
  if (item?.sessionId) args.push('--resume', item.sessionId);
  const res = spawnSync(process.execPath, args, {
    cwd: (item?.workDir && existsSync(item.workDir)) ? item.workDir : process.cwd(),
    env: cleanEnv(),
    stdio: 'inherit',
  });
  process.exit(res.status ?? 0);
}

// 交互模式
if (process.stdin.isTTY) {
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();

  process.stdin.on('keypress', (str, key) => {
    if (appState.paused) return;
    if (key?.ctrl && key.name === 'c') {
      clearStatusLine();
      process.exit(0);
    }

    if (appState.mode === 'history') {
      if (key?.name === 'escape' || str === 'q' || str === 'h') {
        appState.mode = appState.currentItem ? 'view' : 'live';
        if (appState.currentItem) loadAndRenderItem(appState.currentItem, true);
        else tick();
        return;
      }
      if (key?.name === 'up' || str === 'k') {
        appState.historyCursor = Math.max(0, appState.historyCursor - 1);
        renderHistoryPicker();
        return;
      }
      if (key?.name === 'down' || str === 'j') {
        appState.historyCursor = Math.min(Math.max(0, appState.historyItems.length - 1), appState.historyCursor + 1);
        renderHistoryPicker();
        return;
      }
      if (key?.name === 'return') {
        const picked = appState.historyItems[appState.historyCursor];
        if (picked) {
          appState.mode = 'view';
          loadAndRenderItem(picked, true);
        }
        return;
      }
      if (str === 'r') {
        const picked = appState.historyItems[appState.historyCursor];
        if (picked) launchNativeResume(picked);
        return;
      }
      return;
    }

    if (str === 'q') {
      clearStatusLine();
      process.exit(0);
    } else if (str === 't') {
      appState.verbose = !appState.verbose;
      if (appState.currentItem) loadAndRenderItem(appState.currentItem, true);
    } else if (str === 'c') {
      if (appState.currentItem) loadAndRenderItem(appState.currentItem, true);
    } else if (str === 'l') {
      appState.mode = 'live';
      const latest = getLatestLiveItem();
      if (latest) loadAndRenderItem(latest, true);
    } else if (str === 'h') {
      openHistoryPicker();
    } else if (str === 'r') {
      launchNativeResume(appState.currentItem);
    }
  });
}

if (argv.includes('--history') || argv.includes('-h')) {
  openHistoryPicker();
} else {
  tick();
}

setInterval(tick, 350);
