import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { createConsoleController } from './console.js';

const state = {
  connected: false,
  hostCaps: {},
  viewMode: 'chat', // 'chat' | 'console'
  pluginVersion: '1.0.0',
  authSummary: null,
  workbenchSettings: {
    defaultModel: 'deepseek-v4.1-flash',
    defaultEffort: 'high',
    defaultPermissionMode: 'bypassPermissions',
    uiAutoScroll: true,
    uiExpandStepsByDefault: false,
    uiShowCredits: true,
    uiClickablePaths: true,
    uiShowReviewHandoff: true,
    enableWorktreeOption: false,
    enableGitRollback: false,
    profiles: [],
  },
  userTouchedComposer: false,
  selectedProfile: '',
  queues: {},
  diffPreview: null,
  diffOpenTurn: -1,
  reviewMenuTurn: -1,
  streamingText: '',
  jobs: [],
  recentSessions: [],
  models: ['deepseek-v4.1-flash', 'glm-5.3-flash', 'deepseek-v4-pro', 'glm-5.4', 'kimi-k3.1-pro', 'minimax-m4'],
  workspaces: [],
  defaultWorkDir: '',
  defaultModel: 'deepseek-v4.1-flash',
  defaultEffort: 'high',
  knownJobIds: new Set(),
  logDir: '',
  liveLogFile: '',

  // 当前视角：'job' | 'session' | 'new'
  selectedType: 'job',
  selectedId: '',
  selectedMeta: null,
  selectionToken: 0,
  userPinned: false,

  // 对话数据
  priorEvents: [],
  events: [],
  lastSeq: 0,
  lastRenderSig: '',
  expandedSteps: new Set(),
  expandedPrompts: new Set(),

  // UI 控制
  drawerOpen: false,
  searchQuery: '',
  autoScroll: true,
  sending: false,
  cancelling: false,
  selectedModel: 'deepseek-v4.1-flash',
  selectedEffort: 'high',
  selectedPermission: 'bypassPermissions',
  selectedWorkDir: '',

  // 轮询控制
  polling: false,
  pendingImmediatePoll: false,
  pollTimer: null,
  toastTimer: null,
};

const els = {
  drawerBackdrop: document.getElementById('drawerBackdrop'),
  drawer: document.getElementById('drawer'),
  btnDrawer: document.getElementById('btnDrawer'),
  btnDrawerClose: document.getElementById('btnDrawerClose'),
  btnNewChat: document.getElementById('btnNewChat'),
  btnConsole: document.getElementById('btnConsole'),
  btnConsoleLabel: document.getElementById('btnConsoleLabel'),
  consoleAuthDot: document.getElementById('consoleAuthDot'),
  consoleUpdDot: document.getElementById('consoleUpdDot'),
  btnJumpRunning: document.getElementById('btnJumpRunning'),
  topTitle: document.getElementById('topTitle'),
  topDot: document.getElementById('topDot'),
  topSub: document.getElementById('topSub'),
  topCredits: document.getElementById('topCredits'),
  searchInput: document.getElementById('searchInput'),
  jobList: document.getElementById('jobList'),
  sessionList: document.getElementById('sessionList'),
  chatScroll: document.getElementById('chatScroll'),
  chatInner: document.getElementById('chatInner'),
  consoleView: document.getElementById('consoleView'),
  multiJobBar: document.getElementById('multiJobBar'),
  queueBar: document.getElementById('queueBar'),
  composerDock: document.getElementById('composerDock'),
  composerInput: document.getElementById('composerInput'),
  selectProfile: document.getElementById('selectProfile'),
  selectPerm: document.getElementById('selectPerm'),
  selectWorkDir: document.getElementById('selectWorkDir'),
  wtWrap: document.getElementById('wtWrap'),
  chkWorktree: document.getElementById('chkWorktree'),
  selectModel: document.getElementById('selectModel'),
  selectEffort: document.getElementById('selectEffort'),
  btnQueue: document.getElementById('btnQueue'),
  btnSubmit: document.getElementById('btnSubmit'),
  btnStopMini: document.getElementById('btnStopMini'),
  errorBanner: document.getElementById('errorBanner'),
  toast: document.getElementById('toast'),
};

const app = new App({ name: 'codebuddy-workbuddy-chat', version: '2.0.0' }, {});

function applyContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function showToast(msg, ms = 2200) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
}

function setBanner(msg) {
  if (!msg) {
    els.errorBanner.style.display = 'none';
    els.errorBanner.textContent = '';
  } else {
    els.errorBanner.style.display = 'block';
    els.errorBanner.textContent = msg;
  }
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtShortDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtNum(n) {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

function shortPathLabel(p) {
  const s = String(p || '').trim();
  if (s.length <= 42) return s;
  const sep = s.includes('\\') ? '\\' : '/';
  const prefix = s.startsWith('/') ? '/' : '';
  const parts = s.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    return `${prefix}${parts[0]}${sep}…${sep}${parts[parts.length - 2]}${sep}${parts[parts.length - 1]}`;
  }
  return s.slice(0, 18) + '…' + s.slice(-20);
}

function toFileUri(winPath) {
  let p = String(winPath || '').trim().replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(p)) return 'file:///' + encodeURI(p);
  if (p.startsWith('/')) return 'file://' + encodeURI(p);
  return '';
}

// ---------------------------------------------------------------- 安全 Markdown 渲染器（带蓝色路径胶囊）

function formatInline(rawEscaped) {
  // 1. 提取行内代码 `...` 占位，防止内部被重复替换
  const clickablePaths = state.workbenchSettings?.uiClickablePaths !== false;
  const codes = [];
  let s = rawEscaped.replace(/`([^`\n]+)`/g, (_, inner) => {
    const idx = codes.length;
    const isLocalPath = clickablePaths && /^([a-zA-Z]:\\|\/(?:Users|home|opt|var|tmp|etc|mnt|Volumes)\/)[^\s<>"]+$/.test(inner.trim());
    if (isLocalPath) {
      codes.push(
        `<button class="path-pill" type="button" data-path="${inner.trim()}" title="点击在侧边栏打开或复制：${inner.trim()}">` +
          `<span class="path-ico">📄</span><span>${shortPathLabel(inner.trim())}</span></button>`
      );
    } else {
      codes.push(`<code class="inline-code">${inner}</code>`);
    }
    return `\u0000C${idx}\u0000`;
  });

  // 2. 识别正文里的裸 Windows/Unix 路径
  if (clickablePaths) {
    s = s.replace(/(^|[\s(（：:])((?:[a-zA-Z]:\\|\/(?:Users|home|opt|mnt|Volumes)\/)[^\s<>`"')）\]，。；！？、]+)/g, (m, pre, fp) => {
      const clean = fp.replace(/[.,;:]+$/, '');
      const trail = fp.slice(clean.length);
      const isDir = !/\.[a-zA-Z0-9]{1,8}$/.test(clean);
      return (
        `${pre}<button class="path-pill" type="button" data-path="${clean}" title="点击打开或复制：${clean}">` +
        `<span class="path-ico">${isDir ? '📁' : '📄'}</span><span>${shortPathLabel(clean)}</span></button>${trail}`
      );
    });
  }

  // 3. 粗体 / 斜体 / 链接
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a class="md-link" href="$2" data-url="$2">$1</a>');

  // 4. 还原行内代码
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, idx) => codes[Number(idx)] || '');
  return s;
}

function renderMarkdown(text) {
  const src = String(text ?? '').replace(/\r\n/g, '\n');
  if (!src.trim()) return '';

  // 先切分代码块 ```...```
  const blocks = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let last = 0;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    if (m.index > last) blocks.push({ type: 'md', text: src.slice(last, m.index) });
    blocks.push({ type: 'code', lang: m[1] || '', code: m[2] });
    last = m.index + m[0].length;
  }
  if (last < src.length) blocks.push({ type: 'md', text: src.slice(last) });

  return blocks.map((blk) => {
    if (blk.type === 'code') {
      const codeId = 'cb_' + Math.random().toString(36).slice(2, 9);
      return `
        <div class="code-box">
          <div class="code-bar">
            <span>${esc(blk.lang || 'text')}</span>
            <button class="mini-copy" type="button" data-copy-target="${codeId}">复制代码</button>
          </div>
          <pre id="${codeId}"><code>${esc(blk.code)}</code></pre>
        </div>
      `;
    }
    return renderMdLines(blk.text);
  }).join('');
}

function renderMdLines(text) {
  const lines = text.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trim = line.trim();
    if (!trim) {
      i++;
      continue;
    }

    // 表格检测
    if (trim.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
      out.push(renderMdTable(tableLines));
      continue;
    }

    // 标题
    const hm = line.match(/^(#{1,4})\s+(.*)$/);
    if (hm) {
      const lvl = Math.min(4, hm[1].length);
      out.push(`<h${lvl + 1} class="md-h md-h${lvl}">${formatInline(esc(hm[2]))}</h${lvl + 1}>`);
      i++;
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,})$/.test(trim)) {
      out.push('<hr class="md-hr" />');
      i++;
      continue;
    }

    // 引用块
    if (trim.startsWith('>')) {
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        q.push(formatInline(esc(lines[i].trim().replace(/^>\s?/, ''))));
        i++;
      }
      out.push(`<blockquote class="md-quote">${q.join('<br/>')}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(esc(lines[i].replace(/^\s*[-*•]\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ul class="md-ul">${items.join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInline(esc(lines[i].replace(/^\s*\d+\.\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ol class="md-ol">${items.join('')}</ol>`);
      continue;
    }

    // 普通段落
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('|') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('>')
    ) {
      pLines.push(formatInline(esc(lines[i])));
      i++;
    }
    out.push(`<p class="md-p">${pLines.join('<br/>')}</p>`);
  }
  return out.join('');
}

function renderMdTable(tableLines) {
  const splitRow = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const headers = splitRow(tableLines[0]);
  const rows = tableLines.slice(2).map(splitRow);
  const thead = `<thead><tr>${headers.map((h) => `<th>${formatInline(esc(h))}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${formatInline(esc(c))}</td>`).join('')}</tr>`).join('')}</tbody>`;
  return `<div class="table-wrap"><table class="md-table">${thead}${tbody}</table></div>`;
}

// ---------------------------------------------------------------- 将事件流组装成对话轮次

function fmtCredits(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  const n = Math.round(Number(v) * 1000) / 1000;
  return String(n);
}

function buildTurns() {
  const combined = [
    ...state.priorEvents.map((e, idx) => ({ ...e, _key: `p_${idx}_${e.seq}`, _prior: true })),
    ...state.events.map((e, idx) => ({ ...e, _key: `e_${idx}_${e.seq}`, _prior: false })),
  ];

  const turns = [];
  let cur = null;

  for (const evt of combined) {
    if (evt.kind === 'prompt') {
      const isUser = String(evt.title || '').includes('用户干预');
      cur = {
        key: evt._key,
        promptText: evt.detail || evt.title || '',
        promptAt: evt.at || 0,
        origin: isUser ? 'user' : (evt._prior ? 'history' : (state.selectedMeta?.origin || 'agent')),
        steps: [],
        texts: [],
        usage: null,
        resultEvent: null,
        isPrior: evt._prior,
      };
      turns.push(cur);
      continue;
    }

    if (!cur) {
      cur = {
        key: evt._key,
        promptText: '',
        promptAt: evt.at || 0,
        origin: 'history',
        steps: [],
        texts: [],
        usage: null,
        resultEvent: null,
        isPrior: evt._prior,
      };
      turns.push(cur);
    }

    if (evt.kind === 'text') {
      if (evt.detail) cur.texts.push(evt.detail);
    } else if (evt.kind === 'turn_usage') {
      if (evt.usage) cur.usage = evt.usage;
    } else if (evt.kind === 'result') {
      cur.resultEvent = evt;
    } else {
      cur.steps.push(evt);
    }
  }

  return turns;
}

function computeTotalCredits(turns) {
  const meta = state.selectedMeta || {};
  let sum = 0;
  let has = false;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const isLiveLast = (i === turns.length - 1) && !t.isPrior && state.selectedType === 'job';
    const c = isLiveLast ? meta.usage?.credits : t.usage?.credits;
    if (c !== null && c !== undefined && Number.isFinite(Number(c))) {
      sum += Number(c);
      has = true;
    }
  }
  if (!has && meta.totalCredits !== null && meta.totalCredits !== undefined) {
    return Number(meta.totalCredits);
  }
  if (!has && meta.usage?.credits !== null && meta.usage?.credits !== undefined) {
    return Number(meta.usage.credits);
  }
  return has ? Math.round(sum * 1000) / 1000 : null;
}

function getActiveContext() {
  if (state.selectedType === 'new') {
    return {
      sessionId: '',
      workDir: state.selectedWorkDir || state.defaultWorkDir,
      runningJobId: '',
      isRunning: false,
      title: '新对话',
      model: state.selectedModel,
    };
  }
  const meta = state.selectedMeta || {};
  const sessionId = meta.sessionId || (state.selectedType === 'session' ? state.selectedId : '');
  const workDir = meta.workDir || meta.cwd || state.defaultWorkDir;
  const runningJob = state.jobs.find(
    (j) => j.state === 'running' && ((state.selectedType === 'job' && j.jobId === state.selectedId) || (sessionId && j.sessionId === sessionId))
  );
  const title = meta.title || meta.promptPreview || (sessionId ? `会话 ${sessionId}` : 'CodeBuddy 对话');
  return {
    sessionId,
    workDir,
    runningJobId: runningJob?.jobId || '',
    isRunning: Boolean(runningJob),
    title,
    model: meta.model || state.selectedModel,
  };
}

// ---------------------------------------------------------------- UI 渲染

function renderControls() {
  const ctx = getActiveContext();
  const anyRunning = state.jobs.find((j) => j.state === 'running');

  if (state.viewMode === 'console') {
    els.topTitle.textContent = `CodeBuddy 中控调试台 · v${state.pluginVersion}`;
    els.topSub.textContent = '账号登录 · 派单偏好 · 积分账本 · CLI & MCP · 升级 · 快速反馈';
    els.topDot.className = 'dot ' + (anyRunning ? 'dot-running' : 'dot-done');
    els.topCredits.style.display = 'none';
    els.btnJumpRunning.style.display = anyRunning ? 'inline-flex' : 'none';
    if (anyRunning) els.btnJumpRunning.dataset.jobId = anyRunning.jobId;
    if (els.multiJobBar) els.multiJobBar.classList.remove('show');
    return;
  }

  // 多作业并行监控胶囊栏：当存在 >=2 个运行中作业，或有后台运行中作业不在当前视角时展示
  const runningJobs = state.jobs.filter((j) => j.state === 'running');
  if (els.multiJobBar) {
    const showBar = runningJobs.length >= 2 || (runningJobs.length === 1 && runningJobs[0].jobId !== ctx.runningJobId);
    els.multiJobBar.classList.toggle('show', showBar);
    if (showBar) {
      els.multiJobBar.innerHTML = runningJobs.map((j) => {
        const active = state.selectedType === 'job' && state.selectedId === j.jobId;
        const ws = shortPathLabel(j.workDir || '').split(/[\\/]/).pop() || j.jobId;
        return `
          <button type="button" class="mj-chip ${active ? 'active' : ''}" data-jump-job="${esc(j.jobId)}" title="${esc(j.lastAction || j.promptPreview)}">
            <span class="dot dot-sm dot-running"></span>
            <span>${esc(ws)}${j.profile ? ` · ${esc(j.profile)}` : ''}</span>
            <span class="cc-muted">${j.elapsedSec}s</span>
          </button>
        `;
      }).join('');
    }
  }

  els.topTitle.textContent = ctx.title;
  els.topDot.className = 'dot ' + (ctx.isRunning ? 'dot-running' : (anyRunning ? 'dot-busy-elsewhere' : 'dot-idle'));
  els.topSub.textContent = ctx.sessionId
    ? `${ctx.workDir ? shortPathLabel(ctx.workDir) + ' · ' : ''}${ctx.sessionId}`
    : (ctx.workDir ? `工作区：${shortPathLabel(ctx.workDir)}` : '准备发起新的 CodeBuddy 对话');

  const showCredits = state.workbenchSettings?.uiShowCredits !== false;
  const totalCr = (state.selectedType === 'new' || !showCredits) ? null : computeTotalCredits(buildTurns());
  if (totalCr !== null) {
    els.topCredits.style.display = 'inline-flex';
    els.topCredits.textContent = `◇ ${fmtCredits(totalCr)}`;
    els.topCredits.title = `当前会话累计消耗积分：${fmtCredits(totalCr)}`;
  } else {
    els.topCredits.style.display = 'none';
  }

  els.btnJumpRunning.style.display = (anyRunning && anyRunning.jobId !== ctx.runningJobId) ? 'inline-flex' : 'none';
  if (anyRunning) els.btnJumpRunning.dataset.jobId = anyRunning.jobId;

  // 模型下拉
  const modelList = state.models.length ? state.models : ['deepseek-v4.1-flash'];
  if (!modelList.includes(state.selectedModel)) modelList.unshift(state.selectedModel);
  const modelKey = modelList.join('|');
  if (els.selectModel.dataset.sig !== modelKey) {
    els.selectModel.dataset.sig = modelKey;
    els.selectModel.innerHTML = modelList.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  }
  els.selectModel.value = state.selectedModel;
  els.selectEffort.value = state.selectedEffort;
  els.selectPerm.value = state.selectedPermission;

  // 工作区下拉（新建对话时可选，续聊时锁定显示当前会话目录）
  const wsList = [...new Set([ctx.workDir, ...state.workspaces, state.defaultWorkDir].filter(Boolean))];
  const wsKey = wsList.join('|');
  if (els.selectWorkDir.dataset.sig !== wsKey) {
    els.selectWorkDir.dataset.sig = wsKey;
    els.selectWorkDir.innerHTML = wsList
      .map((w) => `<option value="${esc(w)}">${esc(shortPathLabel(w))}</option>`)
      .join('');
  }
  els.selectWorkDir.value = ctx.workDir || wsList[0] || '';
  els.selectWorkDir.disabled = state.selectedType !== 'new';
  els.selectWorkDir.title = ctx.workDir || '';

  // 场景预设下拉
  if (els.selectProfile) {
    const profs = Array.isArray(state.workbenchSettings?.profiles) ? state.workbenchSettings.profiles : [];
    const pSig = profs.map((p) => `${p.id}:${p.name}`).join('|');
    if (els.selectProfile.dataset.sig !== pSig) {
      els.selectProfile.dataset.sig = pSig;
      els.selectProfile.innerHTML = `<option value="">自由配置</option>` + profs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    }
    els.selectProfile.value = state.selectedProfile || '';
  }

  // 高级选项：Worktree 隔离分支开关（仅新建对话且高级开关开启时可见）
  if (els.wtWrap) {
    const showWt = Boolean(state.workbenchSettings?.enableWorktreeOption && state.selectedType === 'new');
    els.wtWrap.classList.toggle('show', showWt);
    if (!showWt && els.chkWorktree) els.chkWorktree.checked = false;
  }

  // 待执行队列条
  renderQueueBar(ctx.sessionId);

  // 输入框状态与按钮切换（空闲发送 / 运行中停止 / 运行中打字可「排入下一条」或「中断并干预」）
  const hasDraft = Boolean(els.composerInput.value.trim());
  els.composerInput.placeholder = ctx.isRunning
    ? '补充新要求？可点「⏳ 排队」等跑完接力，或「中断并干预」立刻纠偏…'
    : (state.selectedType === 'new'
        ? '今天帮你做些什么？直接给 CodeBuddy 发指令… (Enter 发送，Shift+Enter 换行)'
        : '继续追问或干预当前对话… (Enter 发送，Shift+Enter 换行)');

  if (els.btnQueue) {
    els.btnQueue.style.display = (ctx.isRunning && hasDraft && ctx.sessionId) ? 'inline-flex' : 'none';
    els.btnQueue.disabled = state.sending;
  }

  if (state.sending) {
    els.btnSubmit.className = 'send-btn sending';
    els.btnSubmit.textContent = '…';
    els.btnSubmit.disabled = true;
    els.btnStopMini.style.display = 'none';
  } else if (ctx.isRunning && hasDraft) {
    els.btnSubmit.className = 'send-btn intervene';
    els.btnSubmit.textContent = '中断并干预';
    els.btnSubmit.disabled = false;
    els.btnStopMini.style.display = 'inline-flex';
  } else if (ctx.isRunning) {
    els.btnSubmit.className = 'send-btn stop';
    els.btnSubmit.textContent = '■';
    els.btnSubmit.title = '停止当前运行中的作业';
    els.btnSubmit.disabled = state.cancelling;
    els.btnStopMini.style.display = 'none';
  } else {
    els.btnSubmit.className = 'send-btn' + (hasDraft ? ' ready' : '');
    els.btnSubmit.textContent = '↑';
    els.btnSubmit.title = '发送 (Enter)';
    els.btnSubmit.disabled = !hasDraft;
    els.btnStopMini.style.display = 'none';
  }
}

function renderQueueBar(sessionId) {
  if (!els.queueBar) return;
  const list = sessionId ? (state.queues?.[sessionId] || []) : [];
  els.queueBar.classList.toggle('show', list.length > 0);
  if (!list.length) {
    els.queueBar.innerHTML = '';
    return;
  }
  els.queueBar.innerHTML = `
    <div class="queue-head">
      <span>⏳ 待接力执行队列（${list.length} 条，当前任务完成后自动按序发送）</span>
      <button type="button" class="queue-del" data-queue-clear="${esc(sessionId)}">清空</button>
    </div>
    ${list.map((it, i) => `
      <div class="queue-item">
        <span class="cc-muted">#${i + 1}</span>
        <span class="queue-text" title="${esc(it.prompt)}">${esc(it.prompt)}</span>
        <button type="button" class="queue-del" data-queue-rm="${esc(it.id)}" data-queue-sid="${esc(sessionId)}" title="移除该排队项">✕</button>
      </div>
    `).join('')}
  `;
}

function renderDrawerLists() {
  const q = state.searchQuery.trim().toLowerCase();
  const match = (s) => !q || String(s || '').toLowerCase().includes(q);

  const filteredJobs = state.jobs.filter((j) => match(j.jobId) || match(j.sessionId) || match(j.promptPreview) || match(j.workDir));
  if (!filteredJobs.length) {
    els.jobList.innerHTML = '<div class="empty-mini">暂无近期作业</div>';
  } else {
    els.jobList.innerHTML = filteredJobs.map((j) => {
      const active = state.selectedType === 'job' && state.selectedId === j.jobId;
      const tag = j.origin === 'user' ? '<span class="pill-user">干预</span>' : '<span class="pill-agent">反重力</span>';
      const cr = fmtCredits(j.usage?.credits);
      return `
        <button class="nav-item ${active ? 'active' : ''}" type="button" data-type="job" data-id="${esc(j.jobId)}">
          <div class="nav-row">
            <span class="dot dot-sm dot-${esc(j.state)}"></span>
            <span class="nav-title">${esc(j.promptPreview || j.jobId)}</span>
          </div>
          <div class="nav-meta">${tag}<span>${j.elapsedSec ?? 0}s</span>${cr ? `<span class="meta-credit">◇ ${cr}</span>` : ''}<span>${esc(j.model || '')}</span></div>
        </button>
      `;
    }).join('');
  }

  const filteredSessions = state.recentSessions.filter((s) => match(s.sessionId) || match(s.title) || match(s.cwd));
  if (!filteredSessions.length) {
    els.sessionList.innerHTML = '<div class="empty-mini">暂无匹配的历史对话</div>';
  } else {
    els.sessionList.innerHTML = filteredSessions.map((s) => {
      const active = state.selectedType === 'session' && state.selectedId === s.sessionId;
      const cr = fmtCredits(s.totalCredits);
      return `
        <button class="nav-item ${active ? 'active' : ''}" type="button" data-type="session" data-id="${esc(s.sessionId)}">
          <div class="nav-row">
            <span class="nav-title">${esc(s.title || s.sessionId)}</span>
          </div>
          <div class="nav-meta">
            <span>${esc(fmtShortDate(s.mtimeMs))}</span>
            ${cr ? `<span class="meta-credit">◇ ${cr}</span>` : ''}
            <span>${esc(shortPathLabel(s.cwd || ''))}</span>
          </div>
        </button>
      `;
    }).join('');
  }
}

function renderStepItem(step) {
  const isErr = Boolean(step.isError) || step.kind === 'stderr';
  let badge = '步骤';
  let cls = 'st-sys';
  if (step.kind === 'thinking') { badge = '思考'; cls = 'st-think'; }
  else if (step.kind === 'tool_use') { badge = step.toolName || '工具'; cls = 'st-tool'; }
  else if (step.kind === 'tool_result') { badge = isErr ? '失败' : '结果'; cls = isErr ? 'st-err' : 'st-ok'; }
  else if (step.kind === 'stderr') { badge = 'STDERR'; cls = 'st-err'; }
  else if (step.kind === 'init') { badge = '启动'; cls = 'st-sys'; }

  const detailHtml = step.detail
    ? `<details class="st-detail" ${isErr ? 'open' : ''}>
         <summary>查看详情（${step.detail.length} 字）</summary>
         <pre>${esc(step.detail)}</pre>
       </details>`
    : '';

  return `
    <div class="step-row ${cls}">
      <div class="step-head">
        <span class="step-badge ${cls}">${esc(badge)}</span>
        <span class="step-title">${esc(step.title)}</span>
        <span class="step-time">${esc(fmtClock(step.at))}</span>
      </div>
      ${detailHtml}
    </div>
  `;
}

function renderChat(force = false) {
  const ctx = getActiveContext();
  const turns = buildTurns();
  const meta = state.selectedMeta || {};
  const sig = JSON.stringify({
    t: state.selectedType,
    id: state.selectedId,
    st: meta.state || '',
    el: meta.elapsedSec || 0,
    cr: meta.usage?.credits,
    inT: meta.usage?.inputTokens,
    pe: state.priorEvents.length,
    ev: state.events.length,
    ls: state.lastSeq,
    stm: state.streamingText.length,
    tf: (meta.touchedFiles || []).length,
    wa: meta.watchdogAlert || '',
    diffT: state.diffOpenTurn,
    diffL: state.diffPreview?.diffPreview?.length || 0,
    revT: state.reviewMenuTurn,
    exS: [...state.expandedSteps].sort(),
    exP: [...state.expandedPrompts].sort(),
    uiS: [
      state.workbenchSettings?.uiExpandStepsByDefault,
      state.workbenchSettings?.uiShowCredits,
      state.workbenchSettings?.uiClickablePaths,
      state.workbenchSettings?.uiShowReviewHandoff,
      state.workbenchSettings?.enableGitRollback,
    ],
  });
  if (!force && sig === state.lastRenderSig) return;
  state.lastRenderSig = sig;

  if (state.selectedType === 'new') {
    els.chatInner.innerHTML = `
      <div class="welcome">
        <div class="welcome-ico">✦</div>
        <h3>开始新的 CodeBuddy 对话</h3>
        <p>直接在下方输入指令，CodeBuddy 将在选定工作区执行并实时流式展示思考、工具调用与回复。</p>
      </div>
    `;
    return;
  }

  if (!turns.length) {
    els.chatInner.innerHTML = `
      <div class="welcome">
        <div class="welcome-ico">◎</div>
        <h3>${state.selectedId ? '正在加载对话记录…' : '暂无对话'}</h3>
        <p>点左上角「☰」查看任意历史对话，或直接在下方输入消息与 CodeBuddy 对话。</p>
      </div>
    `;
    return;
  }

  const canAttach = Boolean(state.hostCaps?.updateModelContext);
  const canSendMsg = Boolean(state.hostCaps?.message && state.workbenchSettings?.uiShowReviewHandoff !== false);
  const allowRollback = Boolean(state.workbenchSettings?.enableGitRollback);

  const watchdogHtml = (state.selectedType === 'job' && meta.watchdogAlert)
    ? `<div class="watchdog-banner"><span>⚠️ ${esc(meta.watchdogAlert)}</span>${ctx.isRunning ? `<button class="cc-btn cc-btn-danger" type="button" data-stop-job="${esc(ctx.runningJobId)}">立即停止止损</button>` : ''}</div>`
    : '';

  const html = watchdogHtml + turns.map((turn, idx) => {
    const isLastTurn = idx === turns.length - 1;
    const isLiveTurn = isLastTurn && ctx.isRunning && !turn.isPrior;

    // 1. 提问气泡
    let promptHtml = '';
    if (turn.promptText) {
      const originBadge = turn.origin === 'user'
        ? '<span class="origin-tag origin-user">你的指令</span>'
        : turn.origin === 'agent'
          ? '<span class="origin-tag origin-agent">反重力派发</span>'
          : '<span class="origin-tag origin-hist">对话指令</span>';
      const longPrompt = turn.promptText.length > 260;
      const expanded = state.expandedPrompts.has(turn.key);
      const shownText = (longPrompt && !expanded) ? turn.promptText.slice(0, 260) + '…' : turn.promptText;
      promptHtml = `
        <div class="user-card">
          <div class="user-head">${originBadge}<span class="user-time">${esc(fmtClock(turn.promptAt))}</span></div>
          <div class="user-body">${esc(shownText)}</div>
          ${longPrompt ? `<button class="text-link" type="button" data-toggle-prompt="${esc(turn.key)}">${expanded ? '收起指令' : '展开全部指令'}</button>` : ''}
        </div>
      `;
    }

    // 2. 步骤折叠卡片（思考 + 工具调用）
    let stepsHtml = '';
    if (turn.steps.length || isLiveTurn) {
      const toolNames = [...new Set(turn.steps.filter((s) => s.kind === 'tool_use' && s.toolName).map((s) => s.toolName))];
      const latestStep = turn.steps[turn.steps.length - 1];
      const defaultExpand = Boolean(state.workbenchSettings?.uiExpandStepsByDefault);
      const isExpanded = isLiveTurn
        ? !state.expandedSteps.has('!_' + turn.key)
        : (defaultExpand ? !state.expandedSteps.has('!_' + turn.key) : state.expandedSteps.has(turn.key));
      const summaryText = isLiveTurn
        ? (latestStep ? `正在执行 · ${latestStep.title}` : 'CodeBuddy 正在启动并思考…')
        : `已完成 ${turn.steps.length} 个步骤${toolNames.length ? ` · ${toolNames.slice(0, 5).join(' / ')}` : ''}`;

      stepsHtml = `
        <div class="steps-card ${isLiveTurn ? 'live' : ''}">
          <button class="steps-toggle" type="button" data-toggle-steps="${esc(turn.key)}" data-is-live="${isLiveTurn ? '1' : '0'}">
            <span class="dot dot-sm ${isLiveTurn ? 'dot-running' : 'dot-done'}"></span>
            <span class="steps-summary">${esc(summaryText)}</span>
            <span class="chev">${isExpanded ? '▾' : '▸'}</span>
          </button>
          ${isExpanded ? `<div class="steps-body">${turn.steps.map(renderStepItem).join('') || '<div class="empty-mini">等待事件流…</div>'}</div>` : ''}
        </div>
      `;
    }

    // 3. 正文 Markdown 渲染
    let bodyText = turn.texts.join('\n\n').trim();
    if (!bodyText && turn.resultEvent?.detail && !turn.resultEvent.isError) {
      bodyText = String(turn.resultEvent.detail).trim();
    }
    const errBox = turn.resultEvent?.isError
      ? `<div class="turn-error">✗ ${esc(turn.resultEvent.title)}${turn.resultEvent.detail ? `<pre>${esc(turn.resultEvent.detail)}</pre>` : ''}</div>`
      : '';
    const liveStreamHtml = (isLiveTurn && state.streamingText)
      ? `<div class="md-body stream-live">${renderMarkdown(state.streamingText)}<span class="stream-cursor"></span></div>`
      : '';
    const replyHtml = bodyText ? `<div class="md-body">${renderMarkdown(bodyText)}</div>` : '';

    // 3.5 本轮改动文件速览 & Git Diff 预览 / 可选一键回滚（仅最新作业轮次）
    const isLiveJobTurn = isLastTurn && !turn.isPrior && state.selectedType === 'job';
    let filesCardHtml = '';
    if (isLiveJobTurn && !isLiveTurn) {
      const touched = Array.isArray(meta.touchedFiles) ? meta.touchedFiles : [];
      const gitFiles = Array.isArray(meta.gitSummary?.changedFiles) ? meta.gitSummary.changedFiles : [];
      if (touched.length || gitFiles.length) {
        const displayPaths = touched.length ? touched : gitFiles.map((g) => g.path);
        const diffVisible = state.diffOpenTurn === idx && state.diffPreview;
        filesCardHtml = `
          <div class="files-card">
            <div class="files-head">
              <strong>📝 本轮涉及 ${displayPaths.length} 个文件${meta.gitSummary?.branch ? `（Git: ${esc(meta.gitSummary.branch)}）` : ''}</strong>
              <div class="cc-btn-row">
                ${meta.gitSummary?.isGit ? `<button class="foot-btn" type="button" data-toggle-diff="${idx}" data-workdir="${esc(meta.workDir || '')}">${diffVisible ? '收起 Diff' : '🔍 查看 Diff'}</button>` : ''}
                ${(allowRollback && meta.gitSummary?.isGit) ? `<button class="foot-btn" style="color:var(--err)" type="button" data-git-rollback="${idx}" data-workdir="${esc(meta.workDir || '')}">↩ 撤销本轮改动</button>` : ''}
              </div>
            </div>
            <div class="files-pills">
              ${displayPaths.slice(0, 12).map((fp) => `<button class="path-pill" type="button" data-path="${esc(fp)}" title="点击在侧栏打开：${esc(fp)}"><span class="path-ico">📄</span><span>${esc(shortPathLabel(fp))}</span></button>`).join('')}
            </div>
            ${diffVisible ? `<pre class="diff-box">${esc(state.diffPreview.diffStat || '')}${state.diffPreview.diffPreview ? '\n\n' + esc(state.diffPreview.diffPreview) : '\n（当前无未提交的文本 diff）'}</pre>` : ''}
          </div>
        `;
      }
    }

    // 4. WorkBuddy 同款消息底部工具栏（实时作业与历史回放每一轮均显示积分与用量）
    const u = isLiveJobTurn ? (meta.usage || turn.usage) : turn.usage;
    const showCredits = state.workbenchSettings?.uiShowCredits !== false;
    const showFooter = Boolean(bodyText) || Boolean(u) || isLiveJobTurn;
    let footerHtml = '';
    if (showFooter) {
      const crStr = showCredits ? fmtCredits(u?.credits) : '';
      const creditHtml = crStr
        ? `<span class="meta-chip meta-credit">共消耗 ◇ ${crStr}</span>`
        : '';
      const tokHtml = u && (u.inputTokens || u.outputTokens)
        ? `<span class="meta-chip">${fmtNum(u.inputTokens || 0)} in${u.cacheReadTokens ? ` / ${fmtNum(u.cacheReadTokens)} cache` : ''}${u.outputTokens ? ` / ${fmtNum(u.outputTokens)} out` : ''}</span>`
        : '';
      const turnModel = u?.model || (isLiveJobTurn ? meta.model : meta.model) || '';
      const modelChip = turnModel ? `<span class="meta-chip meta-model">✦ ${esc(turnModel)}</span>` : '';
      const timeChip = (isLiveJobTurn && Number.isFinite(meta.elapsedSec))
        ? `<span class="meta-chip">${meta.elapsedSec}s</span>`
        : '';
      const reviewMenuHtml = (bodyText && canSendMsg && state.reviewMenuTurn === idx)
        ? `<span class="review-menu">
             <button class="foot-btn foot-review" type="button" data-send-review="${idx}" data-review-mode="general">全面审校</button>
             <button class="foot-btn foot-review" type="button" data-send-review="${idx}" data-review-mode="security">代码安全</button>
             <button class="foot-btn foot-review" type="button" data-send-review="${idx}" data-review-mode="logic">逻辑核对</button>
           </span>`
        : '';

      footerHtml = `
        <div class="msg-footer">
          ${bodyText ? `<button class="foot-btn" type="button" data-copy-turn="${idx}" title="复制回复">📋 复制</button>` : ''}
          ${(bodyText && canAttach) ? `<button class="foot-btn foot-attach" type="button" data-attach-turn="${idx}" title="作为上下文挂到左侧反重力输入框">📎 引用到反重力</button>` : ''}
          ${(bodyText && canSendMsg) ? `<button class="foot-btn foot-review" type="button" data-toggle-review="${idx}" title="把这段 CodeBuddy 输出直接发给左侧 Antigravity 审校">⚡ 交反重力复核</button>` : ''}
          ${reviewMenuHtml}
          ${(bodyText && (creditHtml || tokHtml || modelChip)) ? '<span class="foot-sep"></span>' : ''}
          ${creditHtml}${tokHtml}${modelChip}${timeChip}
        </div>
      `;
    }

    return `
      <section class="turn" data-turn-idx="${idx}">
        ${promptHtml}
        <div class="assistant-wrap">
          ${stepsHtml}
          ${replyHtml}
          ${liveStreamHtml}
          ${filesCardHtml}
          ${errBox}
          ${footerHtml}
        </div>
      </section>
    `;
  }).join('');

  els.chatInner.innerHTML = html;
  els.chatInner._turnTexts = turns.map((t) => t.texts.join('\n\n').trim() || String(t.resultEvent?.detail || ''));

  if (state.autoScroll) {
    els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
  }
}

// ---------------------------------------------------------------- 数据拉取与状态同步

async function callServer(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError && !res?.structuredContent) {
    const txt = (res.content || []).map((c) => c.text || '').join('\n');
    throw new Error(txt || `${name} failed`);
  }
  return res?.structuredContent ?? null;
}

function ingestSnapshot(snap, explicitFocusId = '') {
  if (!snap) return;
  const prevKnown = state.knownJobIds;
  const nextJobs = Array.isArray(snap.jobs) ? snap.jobs : [];
  const newlyStartedRunning = nextJobs.find((j) => j.state === 'running' && !prevKnown.has(j.jobId));
  for (const j of nextJobs) state.knownJobIds.add(j.jobId);

  state.jobs = nextJobs;
  state.recentSessions = Array.isArray(snap.recentSessions) ? snap.recentSessions : [];
  if (snap.queues && typeof snap.queues === 'object') state.queues = snap.queues;
  if (snap.pluginVersion) state.pluginVersion = snap.pluginVersion;
  if (snap.authSummary) updateAuthDot(snap.authSummary);
  if (snap.workbenchSettings) applyWorkbenchSettings(snap.workbenchSettings, false);
  if (Array.isArray(snap.models) && snap.models.length) {
    state.models = snap.models;
    consoleCtrl.syncModels(snap.models);
  }
  if (Array.isArray(snap.workspaces)) state.workspaces = snap.workspaces;
  if (snap.defaultWorkDir) state.defaultWorkDir = snap.defaultWorkDir;
  if (snap.defaultModel && !state.userTouchedComposer) state.selectedModel = snap.defaultModel;
  if (snap.defaultEffort && !state.userTouchedComposer) state.selectedEffort = snap.defaultEffort;
  if (snap.logDir) state.logDir = snap.logDir;
  if (snap.liveLogFile) state.liveLogFile = snap.liveLogFile;

  const hasRunning = state.jobs.find((j) => j.state === 'running');

  if (explicitFocusId && state.jobs.some((j) => j.jobId === explicitFocusId)) {
    state.userPinned = false;
    if (state.selectedType !== 'job' || state.selectedId !== explicitFocusId) {
      selectTarget('job', explicitFocusId, false, false);
    }
  } else if (state.selectedType !== 'new' && !state.selectedId) {
    if (hasRunning) selectTarget('job', hasRunning.jobId, false, false);
    else if (state.jobs.length) selectTarget('job', state.jobs[0].jobId, false, false);
    else if (state.recentSessions.length) selectTarget('session', state.recentSessions[0].sessionId, false, false);
  } else if (newlyStartedRunning && !state.userPinned && state.selectedType === 'job') {
    selectTarget('job', newlyStartedRunning.jobId, false, false);
  } else if (state.selectedType === 'job') {
    const found = state.jobs.find((j) => j.jobId === state.selectedId);
    if (found) state.selectedMeta = found;
  } else if (state.selectedType === 'session') {
    const found = state.recentSessions.find((s) => s.sessionId === state.selectedId);
    if (found) state.selectedMeta = { ...(state.selectedMeta || {}), ...found };
  }

  renderDrawerLists();
  renderControls();
}

function selectTarget(type, id, triggerFetch = true, byUser = true) {
  if (byUser) state.userPinned = true;
  if (type === 'new') {
    state.selectionToken += 1;
    state.selectedType = 'new';
    state.selectedId = '';
    state.selectedMeta = null;
    state.priorEvents = [];
    state.events = [];
    state.lastSeq = 0;
    state.lastRenderSig = '';
    closeDrawer();
    renderDrawerLists();
    renderControls();
    renderChat(true);
    els.composerInput.focus();
    return;
  }

  const same = state.selectedType === type && state.selectedId === id;
  if (same && (state.events.length || state.priorEvents.length)) {
    closeDrawer();
    return;
  }

  state.selectionToken += 1;
  state.selectedType = type;
  state.selectedId = id;
  state.priorEvents = [];
  state.events = [];
  state.lastSeq = 0;
  state.lastRenderSig = '';
  state.autoScroll = true;
  state.selectedMeta = type === 'job'
    ? state.jobs.find((j) => j.jobId === id) || null
    : state.recentSessions.find((s) => s.sessionId === id) || null;
  if (state.selectedMeta?.model && state.models.includes(state.selectedMeta.model)) {
    state.selectedModel = state.selectedMeta.model;
  }

  closeDrawer();
  renderDrawerLists();
  renderControls();
  renderChat(true);

  if (triggerFetch) {
    if (state.polling) state.pendingImmediatePoll = true;
    else schedulePoll(0);
  }
}

async function pollOnce() {
  if (!state.connected) return;
  if (state.polling) {
    state.pendingImmediatePoll = true;
    return;
  }
  state.polling = true;
  state.pendingImmediatePoll = false;
  try {
    const snap = await callServer('codebuddy_ui_snapshot', {});
    ingestSnapshot(snap, '');

    const targetType = state.selectedType;
    const targetId = state.selectedId;
    const myToken = state.selectionToken;

    if (targetType === 'job' && targetId) {
      const feed = await callServer('codebuddy_ui_feed', {
        job_id: targetId,
        after_seq: state.lastSeq,
      });
      if (myToken === state.selectionToken && feed?.found) {
        state.selectedMeta = feed.job || state.selectedMeta;
        state.streamingText = typeof feed.streamingText === 'string' ? feed.streamingText : '';
        if (state.lastSeq === 0 && Array.isArray(feed.priorEvents)) {
          state.priorEvents = feed.priorEvents;
        }
        const incoming = Array.isArray(feed.events) ? feed.events : [];
        if (state.lastSeq === 0) {
          state.events = incoming;
          state.lastSeq = feed.lastSeq || 0;
        } else if (incoming.length) {
          state.events.push(...incoming);
          if (state.events.length > 600) state.events = state.events.slice(-600);
          state.lastSeq = feed.lastSeq || state.lastSeq;
        }
        renderControls();
        renderChat(false);
      }
    } else if (targetType === 'session' && targetId && state.lastSeq === 0) {
      const feed = await callServer('codebuddy_ui_feed', { session_id: targetId });
      if (myToken === state.selectionToken) {
        if (feed?.found) {
          if (feed.activeJobId) {
            selectTarget('job', feed.activeJobId, true, false);
            return;
          }
          state.selectedMeta = feed.session || state.selectedMeta;
          state.events = Array.isArray(feed.events) ? feed.events : [];
          state.lastSeq = feed.lastSeq || 1;
        } else {
          state.events = [];
          state.lastSeq = 1;
        }
        renderControls();
        renderChat(true);
      }
    }

    setBanner('');
    renderDrawerLists();
    renderControls();
  } catch (err) {
    setBanner(`同步异常：${err?.message || err}`);
  } finally {
    state.polling = false;
    if (state.pendingImmediatePoll) {
      state.pendingImmediatePoll = false;
      schedulePoll(0);
    } else {
      const anyRunning = state.jobs.some((j) => j.state === 'running');
      schedulePoll(anyRunning ? 900 : 3200);
    }
  }
}

function schedulePoll(delayMs) {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(() => { pollOnce(); }, delayMs);
}

// ---------------------------------------------------------------- 发送 / 中断干预 / 停止

async function handleSendOrIntervene() {
  const ctx = getActiveContext();
  const prompt = els.composerInput.value.trim();

  if (ctx.isRunning && !prompt) {
    await handleStop(ctx.runningJobId);
    return;
  }
  if (!prompt || state.sending) return;

  state.sending = true;
  renderControls();
  try {
    const payload = {
      prompt,
      session_id: state.selectedType === 'new' ? 'new' : (ctx.sessionId || 'new'),
      work_dir: state.selectedType === 'new' ? (els.selectWorkDir.value || state.defaultWorkDir) : (ctx.workDir || ''),
      model: state.selectedModel,
      effort: state.selectedEffort,
      permission_mode: state.selectedPermission,
      profile: state.selectedProfile || '',
    };
    if (state.selectedType === 'new' && els.chkWorktree?.checked) {
      payload.worktree = true;
    }
    if (ctx.isRunning && ctx.runningJobId) {
      payload.interrupt_job_id = ctx.runningJobId;
    }

    const res = await callServer('codebuddy_ui_send', payload);
    if (!res?.ok) throw new Error(res?.error || '发送失败');

    els.composerInput.value = '';
    autoResizeComposer();
    if (res.job) {
      state.jobs = [res.job, ...state.jobs.filter((j) => j.jobId !== res.jobId)];
      state.knownJobIds.add(res.jobId);
    }
    showToast(res.interruptedJobId ? '已中断旧任务并下发你的干预指令' : '已发送给 CodeBuddy');
    selectTarget('job', res.jobId, true, true);
  } catch (err) {
    setBanner(`发送失败：${err?.message || err}`);
  } finally {
    state.sending = false;
    renderControls();
  }
}

async function handleQueuePrompt() {
  const ctx = getActiveContext();
  const prompt = els.composerInput.value.trim();
  if (!prompt || !ctx.sessionId || state.sending) return;
  state.sending = true;
  renderControls();
  try {
    const res = await callServer('codebuddy_ui_queue', {
      action: 'enqueue',
      session_id: ctx.sessionId,
      prompt,
      work_dir: ctx.workDir || '',
      model: state.selectedModel,
      effort: state.selectedEffort,
      permission_mode: state.selectedPermission,
      profile: state.selectedProfile || '',
    });
    if (!res?.ok) throw new Error(res?.error || '入队失败');
    state.queues = res.queues || state.queues;
    els.composerInput.value = '';
    autoResizeComposer();
    showToast('已排入下一条，当前任务完成后自动接力执行');
  } catch (err) {
    setBanner(`排队失败：${err?.message || err}`);
  } finally {
    state.sending = false;
    renderControls();
  }
}

async function handleStop(jobId) {
  if (!jobId || state.cancelling) return;
  state.cancelling = true;
  renderControls();
  try {
    await callServer('codebuddy_cancel', { job_id: jobId });
    showToast('已停止当前作业');
  } catch (err) {
    setBanner(`停止失败：${err?.message || err}`);
  } finally {
    state.cancelling = false;
    schedulePoll(100);
  }
}

// ---------------------------------------------------------------- 抽屉与交互事件

function openDrawer() {
  state.drawerOpen = true;
  els.drawer.classList.add('open');
  els.drawerBackdrop.classList.add('open');
}

function closeDrawer() {
  state.drawerOpen = false;
  els.drawer.classList.remove('open');
  els.drawerBackdrop.classList.remove('open');
}

function autoResizeComposer() {
  const el = els.composerInput;
  el.style.height = 'auto';
  el.style.height = Math.min(140, Math.max(40, el.scrollHeight)) + 'px';
}

async function copyText(str) {
  try {
    await navigator.clipboard.writeText(str);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}

async function openFileInSidePane(filePath) {
  const uri = toFileUri(filePath);
  if (!uri) {
    await copyText(filePath);
    showToast('已复制路径');
    return;
  }
  try {
    const res = await app.request({
      method: 'com.google.antigravity/toggle-aux-pane',
      params: { tabType: 'fileView', uri },
    });
    if (res?.isError) {
      await copyText(filePath);
      showToast('无法直接打开（可能是目录），已复制路径');
    }
  } catch {
    await copyText(filePath);
    showToast('已复制路径到剪贴板');
  }
}

els.btnDrawer.addEventListener('click', () => (state.drawerOpen ? closeDrawer() : openDrawer()));
els.btnDrawerClose.addEventListener('click', closeDrawer);
els.drawerBackdrop.addEventListener('click', closeDrawer);
els.btnNewChat.addEventListener('click', () => {
  setViewMode('chat');
  selectTarget('new', '', false, true);
});
els.btnConsole.addEventListener('click', () => {
  if (state.viewMode === 'console') setViewMode('chat');
  else setViewMode('console', 'auth');
});

els.btnJumpRunning.addEventListener('click', () => {
  setViewMode('chat');
  const jid = els.btnJumpRunning.dataset.jobId;
  if (jid) selectTarget('job', jid, true, false);
});

els.searchInput.addEventListener('input', () => {
  state.searchQuery = els.searchInput.value;
  renderDrawerLists();
});

els.selectModel.addEventListener('change', () => { state.userTouchedComposer = true; state.selectedModel = els.selectModel.value; });
els.selectEffort.addEventListener('change', () => { state.userTouchedComposer = true; state.selectedEffort = els.selectEffort.value; });
els.selectPerm.addEventListener('change', () => { state.userTouchedComposer = true; state.selectedPermission = els.selectPerm.value; });
els.selectWorkDir.addEventListener('change', () => { state.userTouchedComposer = true; state.selectedWorkDir = els.selectWorkDir.value; renderControls(); });
if (els.selectProfile) {
  els.selectProfile.addEventListener('change', () => {
    state.selectedProfile = els.selectProfile.value;
    const prof = (state.workbenchSettings?.profiles || []).find((p) => p.id === state.selectedProfile);
    if (prof) {
      state.userTouchedComposer = true;
      if (prof.model) state.selectedModel = prof.model;
      if (prof.effort) state.selectedEffort = prof.effort;
      if (prof.permissionMode) state.selectedPermission = prof.permissionMode;
      showToast(`已套用场景预设：${prof.name}`);
      renderControls();
    }
  });
}
if (els.btnQueue) els.btnQueue.addEventListener('click', handleQueuePrompt);

els.composerInput.addEventListener('input', () => {
  autoResizeComposer();
  renderControls();
});

els.composerInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    handleSendOrIntervene();
  }
});

els.btnSubmit.addEventListener('click', handleSendOrIntervene);
els.btnStopMini.addEventListener('click', () => {
  const ctx = getActiveContext();
  if (ctx.runningJobId) handleStop(ctx.runningJobId);
});

els.chatScroll.addEventListener('scroll', () => {
  const el = els.chatScroll;
  state.autoScroll = (el.scrollHeight - el.scrollTop - el.clientHeight) < 60;
});

document.addEventListener('click', async (e) => {
  const jumpJob = e.target.closest('[data-jump-job]');
  if (jumpJob) {
    setViewMode('chat');
    selectTarget('job', jumpJob.dataset.jumpJob, true, false);
    return;
  }

  const stopJobBtn = e.target.closest('[data-stop-job]');
  if (stopJobBtn) {
    await handleStop(stopJobBtn.dataset.stopJob);
    return;
  }

  const qRm = e.target.closest('[data-queue-rm]');
  if (qRm) {
    try {
      const res = await callServer('codebuddy_ui_queue', { action: 'remove', session_id: qRm.dataset.queueSid, item_id: qRm.dataset.queueRm });
      if (res?.queues) state.queues = res.queues;
      renderControls();
    } catch {}
    return;
  }

  const qClear = e.target.closest('[data-queue-clear]');
  if (qClear) {
    try {
      const res = await callServer('codebuddy_ui_queue', { action: 'clear', session_id: qClear.dataset.queueClear });
      if (res?.queues) state.queues = res.queues;
      renderControls();
    } catch {}
    return;
  }

  const diffBtn = e.target.closest('[data-toggle-diff]');
  if (diffBtn) {
    const idx = Number(diffBtn.dataset.toggleDiff);
    if (state.diffOpenTurn === idx) {
      state.diffOpenTurn = -1;
      state.diffPreview = null;
      renderChat(true);
      return;
    }
    try {
      const res = await callServer('codebuddy_ui_git', { action: 'status', work_dir: diffBtn.dataset.workdir || '' });
      state.diffOpenTurn = idx;
      state.diffPreview = res;
      renderChat(true);
    } catch (err) {
      showToast(`获取 Diff 失败：${err?.message || err}`);
    }
    return;
  }

  const rbBtn = e.target.closest('[data-git-rollback]');
  if (rbBtn) {
    const workDir = rbBtn.dataset.workdir || '';
    const touched = Array.isArray(state.selectedMeta?.touchedFiles) && state.selectedMeta.touchedFiles.length
      ? state.selectedMeta.touchedFiles
      : (state.selectedMeta?.gitSummary?.changedFiles || []).map((g) => g.path);
    if (!touched.length) return;
    if (!window.confirm(`确认撤销以下 ${touched.length} 个已追踪文件的未提交改动？（此操作将执行 git checkout --，不可恢复）\n\n${touched.slice(0, 8).join('\n')}`)) return;
    try {
      const res = await callServer('codebuddy_ui_git', { action: 'rollback', work_dir: workDir, files: touched });
      if (res?.ok) {
        showToast(res.message || '已撤销本轮改动');
        state.diffOpenTurn = -1;
        state.diffPreview = null;
        schedulePoll(100);
      } else {
        showToast(res?.error || '撤销失败', 3500);
      }
    } catch (err) {
      showToast(`撤销失败：${err?.message || err}`, 3500);
    }
    return;
  }

  const toggleRev = e.target.closest('[data-toggle-review]');
  if (toggleRev) {
    const idx = Number(toggleRev.dataset.toggleReview);
    state.reviewMenuTurn = state.reviewMenuTurn === idx ? -1 : idx;
    renderChat(true);
    return;
  }

  const sendRev = e.target.closest('[data-send-review]');
  if (sendRev) {
    const idx = Number(sendRev.dataset.sendReview);
    const mode = sendRev.dataset.reviewMode || 'general';
    const txt = els.chatInner._turnTexts?.[idx] || '';
    state.reviewMenuTurn = -1;
    renderChat(true);
    if (txt && state.hostCaps?.message) {
      const prompts = {
        general: '请交叉审校以下 CodeBuddy 的执行结果，指出潜在问题、遗漏项并给出下一步建议：',
        security: '请重点审查以下 CodeBuddy 产出中的代码安全性、边界条件、命令风险与并发隐患：',
        logic: '请核对以下 CodeBuddy 产出中的事实准确性、推理严密性与逻辑漏洞：',
      };
      const filesNote = (state.selectedMeta?.touchedFiles?.length)
        ? `\n\n本轮触碰文件：${state.selectedMeta.touchedFiles.slice(0, 12).join(', ')}`
        : '';
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: `${prompts[mode] || prompts.general}${filesNote}\n\n---\n${txt.slice(0, 6000)}` }],
        });
        showToast('已发送给左侧 Antigravity 进行复核');
      } catch (err) {
        showToast(`发送复核失败：${err?.message || err}`, 3200);
      }
    }
    return;
  }

  const nav = e.target.closest('.nav-item');
  if (nav) {
    setViewMode('chat');
    selectTarget(nav.dataset.type, nav.dataset.id, true, true);
    return;
  }

  const stepBtn = e.target.closest('[data-toggle-steps]');
  if (stepBtn) {
    const k = stepBtn.dataset.toggleSteps;
    const isLive = stepBtn.dataset.isLive === '1';
    const defaultExpand = Boolean(state.workbenchSettings?.uiExpandStepsByDefault);
    if (isLive || defaultExpand) {
      if (state.expandedSteps.has('!_' + k)) state.expandedSteps.delete('!_' + k);
      else state.expandedSteps.add('!_' + k);
    } else {
      if (state.expandedSteps.has(k)) state.expandedSteps.delete(k);
      else state.expandedSteps.add(k);
    }
    renderChat(true);
    return;
  }

  const promptBtn = e.target.closest('[data-toggle-prompt]');
  if (promptBtn) {
    const k = promptBtn.dataset.togglePrompt;
    if (state.expandedPrompts.has(k)) state.expandedPrompts.delete(k);
    else state.expandedPrompts.add(k);
    renderChat(true);
    return;
  }

  const pathBtn = e.target.closest('.path-pill');
  if (pathBtn) {
    await openFileInSidePane(pathBtn.dataset.path);
    return;
  }

  const codeCopy = e.target.closest('[data-copy-target]');
  if (codeCopy) {
    const pre = document.getElementById(codeCopy.dataset.copyTarget);
    if (pre) {
      await copyText(pre.textContent || '');
      showToast('已复制代码块');
    }
    return;
  }

  const turnCopy = e.target.closest('[data-copy-turn]');
  if (turnCopy) {
    const idx = Number(turnCopy.dataset.copyTurn);
    const txt = els.chatInner._turnTexts?.[idx] || '';
    if (txt) {
      await copyText(txt);
      showToast('已复制回复内容');
    }
    return;
  }

  const turnAttach = e.target.closest('[data-attach-turn]');
  if (turnAttach) {
    const idx = Number(turnAttach.dataset.attachTurn);
    const txt = els.chatInner._turnTexts?.[idx] || '';
    if (txt && state.hostCaps?.updateModelContext) {
      try {
        await app.updateModelContext({
          content: [{
            type: 'text',
            text: `[来自 CodeBuddy 对话的回复]\n${txt}`,
            _meta: { 'com.google.antigravity/ui': { label: 'CodeBuddy 回复' } },
          }],
        });
        showToast('已引用到左侧反重力输入框');
      } catch (err) {
        showToast(`引用失败：${err?.message || err}`);
      }
    }
    return;
  }

  const link = e.target.closest('.md-link');
  if (link) {
    e.preventDefault();
    const url = link.dataset.url;
    if (url && state.hostCaps?.openLinks) {
      try { await app.openLink({ url }); } catch {}
    } else if (url) {
      await copyText(url);
      showToast('已复制链接');
    }
  }
});

// ---------------------------------------------------------------- 中控调试台控制器与视图切换

async function openExternalUrl(url) {
  if (!url) return false;
  if (state.hostCaps?.openLinks) {
    try {
      await app.openLink({ url });
      return true;
    } catch {}
  }
  return false;
}

function updateAuthDot(summary) {
  state.authSummary = summary;
  if (!els.consoleAuthDot) return;
  if (summary?.loggedIn) {
    els.consoleAuthDot.className = 'dot dot-sm dot-running';
    els.consoleAuthDot.title = `已登录：${summary.userName || summary.authSource || 'CodeBuddy'}`;
  } else if (summary) {
    els.consoleAuthDot.className = 'dot dot-sm dot-busy-elsewhere';
    els.consoleAuthDot.title = 'CodeBuddy 尚未登录';
  } else {
    els.consoleAuthDot.className = 'dot dot-sm dot-idle';
    els.consoleAuthDot.title = '打开中控调试台查看登录态';
  }
}

function applyWorkbenchSettings(wb, fromUserSave = false) {
  if (!wb || typeof wb !== 'object') return;
  state.workbenchSettings = { ...state.workbenchSettings, ...wb };
  if (fromUserSave || !state.userTouchedComposer) {
    if (wb.defaultModel) state.selectedModel = wb.defaultModel;
    if (wb.defaultEffort) state.selectedEffort = wb.defaultEffort;
    if (wb.defaultPermissionMode) state.selectedPermission = wb.defaultPermissionMode;
    if (wb.defaultWorkDir) state.selectedWorkDir = wb.defaultWorkDir;
  }
  if (typeof wb.uiAutoScroll === 'boolean') state.autoScroll = wb.uiAutoScroll;
  consoleCtrl.syncWorkbench(state.workbenchSettings);
  if (state.workbenchSettings.uiShowCredits === false && els.topCredits) {
    els.topCredits.style.display = 'none';
  }
  if (fromUserSave) {
    renderControls();
    renderChat(true);
  }
}

const consoleCtrl = createConsoleController({
  container: els.consoleView,
  callServer,
  openExternalUrl,
  copyText,
  showToast,
  onWorkbenchSettingsUpdated: (wb) => applyWorkbenchSettings(wb, true),
  onModelsUpdated: (models) => {
    state.models = models;
    renderControls();
  },
  onAuthSummaryUpdated: (summary) => updateAuthDot(summary),
  onUpdateBadge: (hasUpdate) => {
    if (els.consoleUpdDot) els.consoleUpdDot.classList.toggle('show', Boolean(hasUpdate));
  },
});

function setViewMode(mode, consoleTab = 'auth') {
  state.viewMode = mode === 'console' ? 'console' : 'chat';
  const isConsole = state.viewMode === 'console';
  els.chatScroll.style.display = isConsole ? 'none' : '';
  els.composerDock.style.display = isConsole ? 'none' : '';
  els.consoleView.style.display = isConsole ? '' : 'none';
  els.btnConsole.classList.toggle('active', isConsole);
  els.btnConsoleLabel.textContent = isConsole ? '← 对话' : '⚙ 中控';
  if (isConsole) {
    closeDrawer();
    els.topTitle.textContent = `CodeBuddy 中控调试台 · v${state.pluginVersion}`;
    els.topSub.textContent = '账号登录 · 个性化开关 · CLI & MCP · 升级 · 快速反馈';
    els.topDot.className = 'dot dot-done';
    if (els.topCredits) els.topCredits.style.display = 'none';
    if (state.connected) consoleCtrl.onOpen(consoleTab);
  } else {
    renderControls();
    renderChat(true);
  }
}

// ---------------------------------------------------------------- MCP App 生命周期

let pendingConsoleTab = null;

app.ontoolinput = ({ arguments: args }) => {
  if (args?.job_id) {
    state.selectedType = 'job';
    state.selectedId = String(args.job_id);
    state.lastSeq = 0;
  }
  if (args?.tab) {
    pendingConsoleTab = String(args.tab);
  }
};

app.ontoolresult = (result) => {
  const snap = result?.structuredContent;
  if (snap && Array.isArray(snap.jobs)) {
    ingestSnapshot(snap, snap.focusJobId || '');
    if (snap.initialView === 'console') {
      setViewMode('console', snap.initialConsoleTab || pendingConsoleTab || 'auth');
      pendingConsoleTab = null;
    }
    schedulePoll(50);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyContext(ctx);
};

async function boot() {
  try {
    await app.connect();
    state.connected = true;
    state.hostCaps = app.getHostCapabilities() || {};
    applyContext(app.getHostContext());
    renderControls();
    if (state.viewMode === 'console') {
      consoleCtrl.onOpen(pendingConsoleTab || 'auth');
    }
    schedulePoll(40);
  } catch (err) {
    setBanner(`无法连接到宿主：${err?.message || err}`);
  }
}

boot();
