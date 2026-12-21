/**
 * CodeBuddy 中控调试台模块（Auth / Prefs / CLI & MCP / Diagnostics & Update）
 */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MiB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KiB';
  return `${n} B`;
}

export function createConsoleController({ container, callServer, openExternalUrl, copyText, showToast, onWorkbenchSettingsUpdated, onModelsUpdated, onAuthSummaryUpdated, onUpdateBadge }) {
  const cState = {
    activeTab: 'auth', // 'auth' | 'prefs' | 'cli' | 'debug'
    loadedOnce: false,

    // Auth
    authLoading: false,
    authData: null,
    selectedAuthMethod: 'internal',
    loginBusy: false,
    loginPollTimer: null,

    // Settings
    settingsLoading: false,
    workbench: null,
    cli: null,
    workbenchFile: '',
    cliFile: '',
    models: [],

    // MCP
    mcpLoading: false,
    mcpFile: '',
    mcpServers: {},
    mcpAddOpen: false,

    // Debug & Update
    doctorLoading: false,
    doctorData: null,
    smokeBusy: false,
    smokeResult: null,
    updateChecking: false,
    updateData: null,
    activeUpgrade: { state: 'idle' },
    upgradePollTimer: null,

    // Feedback
    feedbackLoading: false,
    feedbackInfo: null,
    feedbackCategory: 'bug',
    feedbackTitle: '',
    feedbackBody: '',
    feedbackContact: '',
    feedbackIncludeEnv: true,
    feedbackBusy: false,
    feedbackResult: null,

    // Analytics & Advanced UI state
    analyticsLoading: false,
    analyticsData: null,
    advOpen: false,
    profAddOpen: false,
  };

  function stopLoginPoll() {
    if (cState.loginPollTimer) {
      clearInterval(cState.loginPollTimer);
      cState.loginPollTimer = null;
    }
  }

  function startLoginPoll() {
    stopLoginPoll();
    cState.loginPollTimer = setInterval(async () => {
      try {
        const res = await callServer('codebuddy_ui_auth', { action: 'login_poll' });
        const al = res?.activeLogin;
        if (!al) return;
        if (cState.authData) cState.authData.activeLogin = al;
        else cState.authData = { activeLogin: al };
        if (al.state === 'success') {
          stopLoginPoll();
          showToast(`登录成功${al.userInfo?.userName ? ` · ${al.userInfo.userName}` : ''}`, 3000);
          await refreshAuth();
          await refreshModels(true);
        } else if (al.state === 'error' || al.state === 'cancelled' || al.state === 'idle') {
          stopLoginPoll();
          render();
        } else {
          render();
        }
      } catch {
        stopLoginPoll();
      }
    }, 1500);
  }

  async function refreshAuth() {
    cState.authLoading = true;
    render();
    try {
      const data = await callServer('codebuddy_ui_auth', { action: 'status' });
      cState.authData = data;
      onAuthSummaryUpdated?.({
        loggedIn: Boolean(data?.loggedIn),
        authSource: data?.authSource || 'none',
        userName: data?.userInfo?.userName || data?.envKeySource || '',
        authType: data?.userInfo?.authType || '',
      });
      const al = data?.activeLogin;
      if (al && (al.state === 'starting' || al.state === 'awaiting_browser')) {
        startLoginPoll();
      }
    } catch (err) {
      showToast(`查询登录态失败：${err?.message || err}`, 3000);
    } finally {
      cState.authLoading = false;
      render();
    }
  }

  async function refreshSettings() {
    cState.settingsLoading = true;
    render();
    try {
      const res = await callServer('codebuddy_ui_settings', { action: 'get' });
      if (res?.ok) {
        cState.workbench = res.workbench;
        cState.cli = res.cli;
        cState.workbenchFile = res.workbenchFile || '';
        cState.cliFile = res.cliFile || '';
        if (Array.isArray(res.models) && res.models.length) {
          cState.models = res.models;
          onModelsUpdated?.(res.models);
        }
        onWorkbenchSettingsUpdated?.(res.workbench);
      }
    } catch (err) {
      showToast(`加载配置失败：${err?.message || err}`, 3000);
    } finally {
      cState.settingsLoading = false;
      render();
    }
  }

  async function saveWorkbenchPatch(patch, toastMsg = '偏好已保存并即时生效') {
    try {
      const res = await callServer('codebuddy_ui_settings', { action: 'save_workbench', patch });
      if (res?.ok && res.workbench) {
        cState.workbench = res.workbench;
        onWorkbenchSettingsUpdated?.(res.workbench);
        if (toastMsg) showToast(toastMsg);
        render();
      }
    } catch (err) {
      showToast(`保存失败：${err?.message || err}`, 3000);
    }
  }

  async function saveCliPatch(patch, toastMsg = 'CodeBuddy CLI 设置已保存') {
    try {
      const res = await callServer('codebuddy_ui_settings', { action: 'save_cli', patch });
      if (res?.ok && res.cli) {
        cState.cli = res.cli;
        if (toastMsg) showToast(toastMsg);
        render();
      }
    } catch (err) {
      showToast(`保存 CLI 设置失败：${err?.message || err}`, 3000);
    }
  }

  async function refreshMcpList() {
    cState.mcpLoading = true;
    render();
    try {
      const res = await callServer('codebuddy_ui_debug', { action: 'mcp_list' });
      if (res?.ok) {
        cState.mcpFile = res.file || '';
        cState.mcpServers = res.servers || {};
      }
    } catch (err) {
      showToast(`读取子 MCP 失败：${err?.message || err}`, 3000);
    } finally {
      cState.mcpLoading = false;
      render();
    }
  }

  async function refreshDoctor() {
    cState.doctorLoading = true;
    render();
    try {
      cState.doctorData = await callServer('codebuddy_ui_debug', { action: 'doctor' });
    } catch (err) {
      showToast(`体检失败：${err?.message || err}`, 3000);
    } finally {
      cState.doctorLoading = false;
      render();
    }
  }

  async function refreshModels(silent = false) {
    try {
      const res = await callServer('codebuddy_ui_debug', { action: 'refresh_models' });
      if (res?.ok && Array.isArray(res.models)) {
        cState.models = res.models;
        onModelsUpdated?.(res.models);
        if (!silent) showToast(`已刷新 ${res.models.length} 个可用模型`);
        render();
      }
    } catch (err) {
      if (!silent) showToast(`刷新模型失败：${err?.message || err}`, 3000);
    }
  }

  function stopUpgradePoll() {
    if (cState.upgradePollTimer) {
      clearInterval(cState.upgradePollTimer);
      cState.upgradePollTimer = null;
    }
  }

  function startUpgradePoll() {
    stopUpgradePoll();
    cState.upgradePollTimer = setInterval(async () => {
      try {
        const res = await callServer('codebuddy_ui_update', { action: 'upgrade_poll' });
        const au = res?.activeUpgrade;
        if (!au) return;
        cState.activeUpgrade = au;
        if (au.state === 'success') {
          stopUpgradePoll();
          if (au.kind === 'cli') {
            showToast(`CodeBuddy CLI 已升级至 v${au.newVersion}`, 4000);
          } else if (au.restartRequired) {
            showToast(`插件已热更新至 v${au.newVersion}（重开看板加载新版 UI，后端变更需刷新 MCP）`, 4500);
          } else {
            showToast(`插件已热更新至 v${au.newVersion}，重开看板即可生效`, 4500);
          }
          await checkUpdates(true);
          await refreshDoctor();
          if (au.kind === 'cli') await refreshModels(true);
        } else if (au.state === 'error' || au.state === 'idle' || au.state === 'skipped') {
          stopUpgradePoll();
          if (au.state === 'error') showToast(`升级失败：${au.error || '未知错误'}`, 4000);
          render();
        } else {
          render();
        }
      } catch {
        stopUpgradePoll();
      }
    }, 1500);
  }

  async function checkUpdates(silent = false) {
    cState.updateChecking = true;
    render();
    try {
      const data = await callServer('codebuddy_ui_update', { action: 'check' });
      cState.updateData = data;
      if (data?.activeUpgrade) {
        cState.activeUpgrade = data.activeUpgrade;
        if (data.activeUpgrade.state === 'running') startUpgradePoll();
      }
      const anyUpdate = Boolean(data?.plugin?.hasUpdate || data?.cli?.hasUpdate);
      onUpdateBadge?.(anyUpdate);
      if (!silent) {
        showToast(data?.plugin?.hasUpdate ? `发现插件新版本 v${data.plugin.latest}` : (data?.plugin?.note || '版本检查完成'));
      }
    } catch (err) {
      if (!silent) showToast(`检查更新失败：${err?.message || err}`, 3000);
    } finally {
      cState.updateChecking = false;
      render();
    }
  }

  async function handleStartLogin() {
    if (cState.loginBusy) return;
    cState.loginBusy = true;
    render();
    try {
      const res = await callServer('codebuddy_ui_auth', {
        action: 'login_start',
        method_id: cState.selectedAuthMethod,
      });
      if (!cState.authData) cState.authData = {};
      cState.authData.activeLogin = res?.activeLogin || { state: 'error', error: res?.error || '发起登录失败' };
      if (res?.activeLogin?.authUrl) {
        startLoginPoll();
        const opened = await openExternalUrl(res.activeLogin.authUrl);
        showToast(opened ? '已在浏览器打开登录页，请扫码或授权完成登录' : '请点击下方按钮打开或复制登录链接', 3600);
      } else if (res?.activeLogin?.state === 'success') {
        showToast('登录已完成');
        await refreshAuth();
      } else if (res?.activeLogin?.state === 'starting') {
        startLoginPoll();
        showToast('正在向 CodeBuddy 请求登录链接…');
      } else {
        showToast(res?.error || res?.activeLogin?.error || '发起登录失败', 3500);
      }
    } catch (err) {
      showToast(`发起登录失败：${err?.message || err}`, 3500);
    } finally {
      cState.loginBusy = false;
      render();
    }
  }

  async function handleCancelLogin() {
    stopLoginPoll();
    try {
      const res = await callServer('codebuddy_ui_auth', { action: 'login_cancel' });
      if (cState.authData) cState.authData.activeLogin = res?.activeLogin || { state: 'cancelled' };
      showToast('已取消登录流程');
    } catch {}
    render();
  }

  async function handleSmokeTest() {
    if (cState.smokeBusy) return;
    cState.smokeBusy = true;
    cState.smokeResult = null;
    render();
    try {
      const model = cState.workbench?.defaultModel || '';
      const res = await callServer('codebuddy_ui_debug', { action: 'smoke_test', model });
      cState.smokeResult = res;
      showToast(res?.ok ? `连通性正常（${res.latencyMs}ms）` : `连通性异常：${res?.error || '未知'}`, 3000);
    } catch (err) {
      cState.smokeResult = { ok: false, error: err?.message || String(err) };
    } finally {
      cState.smokeBusy = false;
      render();
    }
  }

  async function handleCleanLogs() {
    try {
      const res = await callServer('codebuddy_ui_debug', { action: 'clean_logs' });
      showToast(`已清理 ${res?.removed || 0} 个日志文件，释放 ${fmtBytes(res?.freedBytes || 0)}`);
      await refreshDoctor();
    } catch (err) {
      showToast(`清理失败：${err?.message || err}`, 3000);
    }
  }

  async function handleUpgradePlugin() {
    if (cState.activeUpgrade?.state === 'running') return;
    try {
      const res = await callServer('codebuddy_ui_update', { action: 'upgrade_plugin_start' });
      cState.activeUpgrade = res?.activeUpgrade || { state: 'error', kind: 'plugin', error: res?.error || '启动失败' };
      if (cState.activeUpgrade.state === 'running') {
        startUpgradePoll();
        showToast('已启动后台插件升级，正在实时同步进度…');
      }
    } catch (err) {
      cState.activeUpgrade = { state: 'error', kind: 'plugin', error: err?.message || String(err) };
    }
    render();
  }

  async function handleUpgradeCli() {
    if (cState.activeUpgrade?.state === 'running') return;
    try {
      const res = await callServer('codebuddy_ui_update', { action: 'upgrade_cli_start' });
      cState.activeUpgrade = res?.activeUpgrade || { state: 'error', kind: 'cli', error: res?.error || '启动失败' };
      if (cState.activeUpgrade.state === 'running') {
        startUpgradePoll();
        showToast('已启动后台 CLI 升级，请稍候（不会超时中断）…', 3000);
      }
    } catch (err) {
      cState.activeUpgrade = { state: 'error', kind: 'cli', error: err?.message || String(err) };
    }
    render();
  }

  async function refreshAnalytics(force = false) {
    cState.analyticsLoading = true;
    render();
    try {
      cState.analyticsData = await callServer('codebuddy_ui_analytics', { force });
    } catch (err) {
      showToast(`加载积分账本失败：${err?.message || err}`, 3000);
    } finally {
      cState.analyticsLoading = false;
      render();
    }
  }

  async function refreshFeedbackInfo() {
    cState.feedbackLoading = true;
    render();
    try {
      cState.feedbackInfo = await callServer('codebuddy_ui_feedback', { action: 'info' });
    } catch (err) {
      showToast(`加载反馈通道信息失败：${err?.message || err}`, 3000);
    } finally {
      cState.feedbackLoading = false;
      render();
    }
  }

  function syncFeedbackInputsFromDom() {
    const t = container.querySelector('#ccFbTitle');
    const b = container.querySelector('#ccFbBody');
    const c = container.querySelector('#ccFbContact');
    const envCk = container.querySelector('#ccFbIncludeEnv');
    if (t) cState.feedbackTitle = t.value;
    if (b) cState.feedbackBody = b.value;
    if (c) cState.feedbackContact = c.value;
    if (envCk) cState.feedbackIncludeEnv = Boolean(envCk.checked);
  }

  function buildFeedbackCopyText() {
    syncFeedbackInputsFromDom();
    const catMap = { bug: 'Bug 反馈', feature: '功能建议', question: '使用咨询' };
    const lines = [
      `[${catMap[cState.feedbackCategory] || '反馈'}] ${cState.feedbackTitle.trim() || '（未填标题）'}`,
      '',
      cState.feedbackBody.trim() || '（未填内容）',
    ];
    if (cState.feedbackContact.trim()) lines.push('', `联系方式：${cState.feedbackContact.trim()}`);
    if (cState.feedbackIncludeEnv && cState.feedbackInfo?.envSummary) {
      lines.push('', '### 环境信息（已脱敏）', cState.feedbackInfo.envSummary);
    }
    return lines.join('\n');
  }

  async function handleFeedbackSubmit(channel = 'auto') {
    if (cState.feedbackBusy) return;
    syncFeedbackInputsFromDom();
    const title = cState.feedbackTitle.trim();
    const body = cState.feedbackBody.trim();
    if (!title) { showToast('请先填写简短标题'); return; }
    if (!body) { showToast('请先填写详细描述'); return; }

    cState.feedbackBusy = true;
    cState.feedbackResult = null;
    render();
    try {
      const res = await callServer('codebuddy_ui_feedback', {
        action: 'submit',
        category: cState.feedbackCategory,
        title,
        body,
        contact: cState.feedbackContact.trim(),
        include_env: cState.feedbackIncludeEnv,
        channel,
      });
      cState.feedbackResult = res;
      if (res?.ok) {
        cState.feedbackTitle = '';
        cState.feedbackBody = '';
        showToast(res.message || '反馈已发送，感谢支持！', 3800);
      } else {
        showToast(res?.error || '提交失败', 3800);
      }
    } catch (err) {
      cState.feedbackResult = { ok: false, error: err?.message || String(err) };
      showToast(`发送失败：${err?.message || err}`, 3800);
    } finally {
      cState.feedbackBusy = false;
      render();
    }
  }

  function renderSwitchRow(key, title, desc, checked, scope = 'wb') {
    return `
      <label class="cc-row cc-switch-row">
        <div class="cc-row-text">
          <div class="cc-row-title">${esc(title)}</div>
          ${desc ? `<div class="cc-row-desc">${esc(desc)}</div>` : ''}
        </div>
        <span class="cc-toggle">
          <input type="checkbox" data-cc-toggle="${esc(key)}" data-cc-scope="${scope}" ${checked ? 'checked' : ''} />
          <span class="cc-slider"></span>
        </span>
      </label>
    `;
  }

  function renderAuthTab() {
    const d = cState.authData;
    const al = d?.activeLogin || { state: 'idle' };
    const methods = (d?.authMethods?.length ? d.authMethods : [
      { id: 'internal', name: 'Login with WeChat' },
      { id: 'external', name: 'Login with Google/GitHub' },
      { id: 'selfhosted', name: 'Login with Enterprise Domain' },
      { id: 'iOA', name: 'Login with iOA' },
    ]);
    const labelMap = {
      internal: '微信扫码登录（国内版）',
      external: 'Google / GitHub 登录（国际版）',
      selfhosted: '企业私有域登录',
      iOA: 'iOA 登录',
    };

    let statusHtml = '<div class="cc-muted">正在探测当前 CodeBuddy CLI 登录状态…</div>';
    if (d) {
      if (!d.cliFound) {
        statusHtml = `
          <div class="cc-alert cc-alert-err">
            未检测到 CodeBuddy CLI。请先在终端安装：<code>npm i -g @tencent-ai/codebuddy-code</code>
          </div>
        `;
      } else if (d.loggedIn) {
        const who = d.authSource === 'env'
          ? `环境变量鉴权（${d.envKeySource}）`
          : `${d.userInfo?.userName || '已登录用户'}${d.userInfo?.enterpriseName ? ` · ${d.userInfo.enterpriseName}` : ''}`;
        statusHtml = `
          <div class="cc-status-box cc-status-ok">
            <div class="cc-status-head">
              <span class="dot dot-running"></span>
              <strong>已登录 · ${esc(who)}</strong>
              <span class="cc-badge cc-badge-ok">${esc(d.userInfo?.authType || d.authSource)}</span>
            </div>
            <div class="cc-status-meta">
              CLI v${esc(d.cliVersion || 'unknown')}${d.userInfo?.userId ? ` · UID ${esc(d.userInfo.userId.slice(0, 8))}…` : ''}
            </div>
          </div>
        `;
      } else {
        statusHtml = `
          <div class="cc-status-box cc-status-warn">
            <div class="cc-status-head">
              <span class="dot dot-busy-elsewhere"></span>
              <strong>尚未登录 CodeBuddy 账号</strong>
              <span class="cc-badge cc-badge-warn">未认证</span>
            </div>
            <div class="cc-status-meta">
              CLI v${esc(d.cliVersion || 'unknown')} · 请在下方选择渠道完成浏览器扫码登录${d.error ? `（${esc(d.error)}）` : ''}
            </div>
          </div>
        `;
      }
    }

    let loginFlowHtml = '';
    if (al.state === 'starting' || al.state === 'awaiting_browser') {
      loginFlowHtml = `
        <div class="cc-login-flow">
          <div class="cc-row-title">
            ${al.state === 'awaiting_browser' ? '⏳ 等待你在浏览器完成授权 / 扫码…' : '⏳ 正在向 CodeBuddy 申请登录链接…'}
            <span class="cc-muted">（已等待 ${al.elapsedSec || 0}s）</span>
          </div>
          ${al.authUrl ? `
            <div class="cc-url-box">${esc(al.authUrl)}</div>
            <div class="cc-btn-row">
              <button class="cc-btn cc-btn-primary" type="button" data-cc-open-url="${esc(al.authUrl)}">🌐 在浏览器打开登录页</button>
              <button class="cc-btn" type="button" data-cc-copy="${esc(al.authUrl)}">📋 复制链接</button>
              <button class="cc-btn cc-btn-danger" type="button" data-cc-action="login_cancel">取消登录</button>
            </div>
          ` : `
            <div class="cc-btn-row">
              <button class="cc-btn cc-btn-danger" type="button" data-cc-action="login_cancel">取消</button>
            </div>
          `}
        </div>
      `;
    } else if (al.state === 'success') {
      loginFlowHtml = `
        <div class="cc-alert cc-alert-ok">
          ✓ 登录完成${al.userInfo?.userName ? `（${esc(al.userInfo.userName)}）` : ''}，凭证已自动写入本地 CodeBuddy 状态，所有任务即刻可用。
        </div>
      `;
    } else if (al.state === 'error' && al.error) {
      loginFlowHtml = `<div class="cc-alert cc-alert-err">✗ 登录失败：${esc(al.error)}</div>`;
    }

    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>当前账号状态</h3>
          <button class="cc-btn" type="button" data-cc-action="refresh_auth" ${cState.authLoading ? 'disabled' : ''}>
            ${cState.authLoading ? '探测中…' : '↻ 刷新状态'}
          </button>
        </div>
        ${statusHtml}
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>面板一键登录 / 切换账号</h3>
          <span class="cc-muted">原生 ACP 授权流 · 无需手动敲命令</span>
        </div>
        <div class="cc-method-grid">
          ${methods.map((m) => `
            <button type="button" class="cc-method-btn ${cState.selectedAuthMethod === m.id ? 'active' : ''}" data-cc-auth-method="${esc(m.id)}">
              <span class="cc-method-name">${esc(labelMap[m.id] || m.name)}</span>
              <span class="cc-method-id">${esc(m.id)}</span>
            </button>
          `).join('')}
        </div>
        <div class="cc-btn-row" style="margin-top:10px">
          <button class="cc-btn cc-btn-primary" type="button" data-cc-action="login_start" ${(cState.loginBusy || !d?.cliFound) ? 'disabled' : ''}>
            ${cState.loginBusy ? '正在拉起登录…' : (d?.loggedIn ? '🔄 切换账号 / 重新登录' : '🚀 发起浏览器登录')}
          </button>
          <button class="cc-btn" type="button" data-cc-copy="codebuddy" title="复制交互式终端启动命令（进入后可执行 /logout）">复制终端命令</button>
        </div>
        ${loginFlowHtml}
        <div class="cc-footnote">
          提示：切换账号会自动安全注销旧会话并拉起官方 OAuth 授权页；登录凭证仅保存在本机 <code>~/.codebuddy/local_storage</code>，绝不经由面板日志外泄。如需彻底登出不重登，可在终端运行 <code>codebuddy</code> 后执行 <code>/logout</code>。
        </div>
      </section>
    `;
  }

  function renderPrefsTab() {
    const wb = cState.workbench;
    if (!wb) return `<div class="cc-card"><div class="cc-muted">正在加载偏好设置…</div></div>`;
    const models = cState.models.length ? cState.models : [wb.defaultModel || 'deepseek-v4.1-flash', 'glm-5.3-flash'];
    const modelOpts = (cur) => {
      const list = cur && !models.includes(cur) ? [cur, ...models] : models;
      return `<option value="">（跟随 CLI 默认）</option>` + list.map((m) => `<option value="${esc(m)}" ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join('');
    };

    const efforts = [
      ['minimal', '极速 (minimal)'],
      ['low', '快速 (low)'],
      ['medium', '均衡 (medium)'],
      ['high', '高强度 (high)'],
      ['xhigh', '超高强度 (xhigh)'],
      ['max', '最大思考 (max)'],
    ];
    const perms = [
      ['bypassPermissions', '允许完全访问 (bypassPermissions)'],
      ['acceptEdits', '自动批准编辑 (acceptEdits)'],
      ['plan', '仅规划只读 (plan)'],
      ['auto', '智能审查 (auto)'],
      ['default', 'CLI 默认 (default)'],
    ];

    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>默认模型与自动回退</h3>
          <button class="cc-btn" type="button" data-cc-action="refresh_models">↻ 刷新模型列表</button>
        </div>
        <div class="cc-field-grid">
          <label class="cc-field">
            <span>默认模型</span>
            <select class="cc-input" data-cc-select="defaultModel">${modelOpts(wb.defaultModel)}</select>
          </label>
          <label class="cc-field">
            <span>默认思考强度 (--effort)</span>
            <select class="cc-input" data-cc-select="defaultEffort">
              ${efforts.map(([v, l]) => `<option value="${v}" ${wb.defaultEffort === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </label>
        </div>
        ${renderSwitchRow('fallbackModelEnabled', '启用 429 / 过载自动回退备用模型 (--fallback-model)', '当主模型限流或过载时，自动无缝切换至下方备用模型继续完成任务', wb.fallbackModelEnabled)}
        ${wb.fallbackModelEnabled ? `
          <div class="cc-field-grid" style="margin-top:8px">
            <label class="cc-field">
              <span>备用回退模型</span>
              <select class="cc-input" data-cc-select="fallbackModel">${modelOpts(wb.fallbackModel)}</select>
            </label>
          </div>
        ` : ''}
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>派单策略、安全护栏与流式输出</h3>
          <span class="cc-muted">实时生效 · 无需重启服务</span>
        </div>
        <div class="cc-field-grid">
          <label class="cc-field">
            <span>默认权限模式</span>
            <select class="cc-input" data-cc-select="defaultPermissionMode">
              ${perms.map(([v, l]) => `<option value="${v}" ${wb.defaultPermissionMode === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </label>
          <label class="cc-field">
            <span>默认工作目录（留空则用当前目录）</span>
            <input id="ccInputWorkDir" class="cc-input" type="text" value="${esc(wb.defaultWorkDir)}" placeholder="如 D:\\Projects\\my-app" />
          </label>
        </div>
        ${renderSwitchRow('alwaysNewSession', '每任务默认新开独立会话（省积分防滚雪球）', '当 codebuddy_run 未显式传 session 时自动新建会话，避免跨任务上下文膨胀', wb.alwaysNewSession)}
        ${renderSwitchRow('safeDeleteGuard', '开启高危删除安全护栏（CODEBUDDY_SAFE_DELETE_ENABLED）', '为所有派发子进程启用 CodeBuddy 内置安全删除保护', wb.safeDeleteGuard)}
        ${renderSwitchRow('streamPartialMessages', '开启逐字流式输出预览（--include-partial-messages）', '实时推送增量文本片段，长回复期间不用干等整段完成', wb.streamPartialMessages)}

        <div class="cc-field-grid" style="margin-top:8px">
          <label class="cc-field">
            <span>同步等待超时（秒，0=立刻转后台）</span>
            <input id="ccInputWaitSec" class="cc-input" type="number" min="0" max="3600" value="${Math.round((wb.waitMs || 0) / 1000)}" />
          </label>
          <label class="cc-field">
            <span>单个作业最大运行时间（分钟）</span>
            <input id="ccInputMaxMin" class="cc-input" type="number" min="1" max="240" value="${Math.round((wb.jobMaxMs || 3600000) / 60000)}" />
          </label>
        </div>
        <div class="cc-btn-row" style="margin-top:10px">
          <button class="cc-btn cc-btn-primary" type="button" data-cc-action="save_wb_inputs">💾 保存目录与超时设置</button>
          <button class="cc-btn" type="button" data-cc-action="reset_wb">恢复默认偏好</button>
        </div>
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>看板界面个性化开关</h3>
        </div>
        ${renderSwitchRow('uiAutoScroll', '自动滚动至最新回复', '任务运行输出新内容时自动跟随滚动到底部', wb.uiAutoScroll)}
        ${renderSwitchRow('uiExpandStepsByDefault', '默认展开思考过程与工具步骤', '查看已完成回复时自动展开执行步骤卡片', wb.uiExpandStepsByDefault)}
        ${renderSwitchRow('uiShowCredits', '显示官方精确积分与用量徽章', '在顶栏、每轮回复底部及历史列表展示积分消耗', wb.uiShowCredits)}
        ${renderSwitchRow('uiClickablePaths', '本地文件路径渲染为蓝色可点击胶囊', '点击回复中的路径可直接调用 Antigravity 侧栏打开文件', wb.uiClickablePaths)}
        ${cState.workbenchFile ? `<div class="cc-footnote">配置文件：<code>${esc(cState.workbenchFile)}</code></div>` : ''}
      </section>

      <details class="cc-adv-details" ${cState.advOpen ? 'open' : ''} data-cc-adv-box>
        <summary class="cc-adv-summary">
          <span>🔧 高级选项（轮数护栏 · 空转看门狗 · 危险命令黑名单 · 场景预设 · 实验协同）</span>
          <span class="cc-muted">按需展开 · 默认开箱即用</span>
        </summary>
        <div class="cc-adv-body">
          <div class="cc-adv-sec-title">1. 轮数护栏与空转看门狗（自动约束反重力派单与面板）</div>
          <div class="cc-field-grid">
            <label class="cc-field">
              <span>单任务最大轮数（--max-turns，0 = 不限制）</span>
              <input id="ccAdvMaxTurns" class="cc-input" type="number" min="0" max="500" value="${wb.maxTurnsPerJob || 0}" />
            </label>
          </div>
          <div class="cc-footnote" style="margin-top:4px">单任务积分上限已写死为无上限（不触发积分熔断，避免长任务执行中被误中断）。</div>
          ${renderSwitchRow('stallWatchdogEnabled', '开启空转 / 连续报错看门狗', '长时间无新工具/输出进展或连续多次报错时立即告警提醒', wb.stallWatchdogEnabled)}
          ${wb.stallWatchdogEnabled ? `
            <div class="cc-field-grid" style="margin-top:6px">
              <label class="cc-field">
                <span>无进展告警阈值（秒）</span>
                <input id="ccAdvStallSec" class="cc-input" type="number" min="30" max="3600" value="${wb.stallTimeoutSec || 180}" />
              </label>
              <label class="cc-field">
                <span>连续工具失败告警阈值（次）</span>
                <input id="ccAdvStallErr" class="cc-input" type="number" min="2" max="20" value="${wb.stallErrorThreshold || 4}" />
              </label>
            </div>
            ${renderSwitchRow('stallAutoStop', '触发看门狗后自动终止止损', '关闭时仅弹出告警条；开启后自动中止疑似卡死的进程', wb.stallAutoStop)}
          ` : ''}

          <div class="cc-adv-sec-title">2. 细粒度危险命令黑名单（--disallowedTools）</div>
          ${renderSwitchRow('blockRmRf', '禁止 rm -rf / 强制递归删除命令', '拦截 Bash(rm -rf:*) 与 Remove-Item -Recurse -Force', wb.blockRmRf)}
          ${renderSwitchRow('blockGitForcePush', '禁止 Git 强推（git push --force / -f）', '防止执行模型误强推覆盖远端分支', wb.blockGitForcePush)}
          ${renderSwitchRow('blockGitHardReset', '禁止 Git 硬重置（git reset --hard）', '防止误清空尚未提交的工作区代码', wb.blockGitHardReset)}
          <label class="cc-field" style="margin-top:4px">
            <span>自定义追加禁用规则（空格分隔，如 Bash(drop table:*)）</span>
            <input id="ccAdvCustomDisallow" class="cc-input cc-mono" type="text" value="${esc(wb.customDisallowedTools || '')}" placeholder="留空表示仅使用上方勾选规则" />
          </label>
          <div class="cc-btn-row">
            <button class="cc-btn cc-btn-primary" type="button" data-cc-action="save_adv_inputs">💾 保存高级护栏数值与规则</button>
          </div>

          <div class="cc-adv-sec-title">3. 双 AI 协同与安全实验开关</div>
          ${renderSwitchRow('enableExecutionReceipt', '向 Antigravity 返回结构化执行回执', '在 codebuddy_run 结果末尾附带改动文件列表、耗时与真实积分，便于 Gemini 4 精准验收', wb.enableExecutionReceipt !== false)}
          ${renderSwitchRow('uiShowReviewHandoff', '在回复底部显示「⚡ 交反重力复核」快捷按钮', '一键将 CodeBuddy 产出发回左侧 Antigravity 进行交叉审校', wb.uiShowReviewHandoff !== false)}
          ${renderSwitchRow('enableWorktreeOption', '在新建对话栏显示「🌿 Git Worktree 隔离分支」选项', '允许让 CodeBuddy 在独立 git worktree 副本里试改，不弄脏主工作区（codebuddy_run 始终支持显式传参）', wb.enableWorktreeOption)}
          ${renderSwitchRow('enableGitRollback', '在改动文件栏启用「↩ 一键撤销本轮已追踪改动」', '需二次确认；仅撤销已追踪文件的未提交修改（git checkout --）', wb.enableGitRollback)}

          <div class="cc-adv-sec-title" style="display:flex;align-items:center;justify-content:space-between">
            <span>4. 场景预设卡（供 Antigravity 传 profile 与侧栏一键套用）</span>
            <button class="cc-btn" type="button" data-cc-action="toggle_prof_add">${cState.profAddOpen ? '收起表单' : '＋ 新增/修改预设'}</button>
          </div>
          ${cState.profAddOpen ? `
            <div class="cc-subbox">
              <div class="cc-field-grid">
                <label class="cc-field">
                  <span>预设 ID（英文短标识）*</span>
                  <input id="ccProfId" class="cc-input cc-mono" type="text" placeholder="如 writer 或 code-review" />
                </label>
                <label class="cc-field">
                  <span>显示名称 *</span>
                  <input id="ccProfName" class="cc-input" type="text" placeholder="如 ✍️ 长文润色" />
                </label>
                <label class="cc-field">
                  <span>模型</span>
                  <select id="ccProfModel" class="cc-input">${modelOpts(wb.defaultModel)}</select>
                </label>
                <label class="cc-field">
                  <span>思考强度</span>
                  <select id="ccProfEffort" class="cc-input">${efforts.map(([v, l]) => `<option value="${v}" ${v === 'high' ? 'selected' : ''}>${l}</option>`).join('')}</select>
                </label>
                <label class="cc-field">
                  <span>权限模式</span>
                  <select id="ccProfPerm" class="cc-input">${perms.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
                </label>
                <label class="cc-field">
                  <span>工具白名单（可选，如 Read,Glob,Grep）</span>
                  <input id="ccProfTools" class="cc-input cc-mono" type="text" placeholder="留空表示全部工具" />
                </label>
              </div>
              <label class="cc-field">
                <span>附加系统提示词（--append-system-prompt，可选）</span>
                <textarea id="ccProfPrompt" class="cc-input" rows="2" placeholder="套用此预设时自动附带的执行约束…"></textarea>
              </label>
              <div class="cc-btn-row" style="margin-top:8px">
                <button class="cc-btn cc-btn-primary" type="button" data-cc-action="prof_add_submit">保存预设</button>
              </div>
            </div>
          ` : ''}
          <div style="display:flex;flex-direction:column;gap:7px">
            ${(wb.profiles || []).map((p) => `
              <div class="cc-prof-item">
                <div class="cc-prof-head">
                  <div><strong>${esc(p.name)}</strong> <code class="cc-muted">${esc(p.id)}</code></div>
                  <button class="cc-btn cc-btn-danger" type="button" data-cc-prof-rm="${esc(p.id)}">移除</button>
                </div>
                <div class="cc-muted cc-mono">${esc([p.model || '默认模型', p.effort, p.permissionMode, p.allowedTools ? `tools:${p.allowedTools}` : '全工具'].join(' · '))}</div>
                ${p.appendSystemPrompt ? `<div class="cc-muted">${esc(p.appendSystemPrompt.slice(0, 120))}</div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      </details>
    `;
  }

  function renderAnalyticsTab() {
    const a = cState.analyticsData;
    const fmtCr = (n) => Number(n || 0).toFixed(2);
    const fmtTok = (n) => {
      const v = Number(n) || 0;
      if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M';
      if (v >= 1_000) return (v / 1_000).toFixed(1) + 'k';
      return String(v);
    };

    if (!a) {
      return `<section class="cc-card"><div class="cc-muted">正在统计历史真实积分账单…</div></section>`;
    }

    const daily = a.daily || [];
    const maxCr = Math.max(0.1, ...daily.map((d) => Number(d.credits) || 0));
    const W = 680;
    const H = 148;
    const padL = 10;
    const padR = 10;
    const padT = 22;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = daily.length ? plotW / daily.length : plotW;
    const barW = Math.max(10, Math.min(28, step * 0.56));

    const barsSvg = daily.map((d, i) => {
      const val = Number(d.credits) || 0;
      const bh = val > 0 ? Math.max(4, (val / maxCr) * plotH) : 2;
      const x = padL + i * step + (step - barW) / 2;
      const y = padT + plotH - bh;
      const showLabel = i % 2 === 1 || i === daily.length - 1;
      return `
        <g>
          <title>${esc(d.date)}：◇ ${fmtCr(val)}（${d.sessions} 个会话）</title>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${val > 0 ? 'url(#cbBarGrad)' : 'rgba(148,163,184,0.22)'}" />
          ${val > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" fill="var(--fg-2)" font-size="9.5" font-family="var(--mono)">${val >= 10 ? val.toFixed(1) : val.toFixed(2)}</text>` : ''}
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--fg-3)" font-size="10" font-family="var(--mono)">${esc(d.label)}</text>` : ''}
        </g>
      `;
    }).join('');

    const maxProjCr = Math.max(0.01, ...(a.byProject || []).map((p) => p.credits || 0));
    const maxModelCr = Math.max(0.01, ...(a.byModel || []).map((m) => m.credits || 0));

    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>积分财务总览（真实 rawUsage.credit 汇总）</h3>
          <button class="cc-btn" type="button" data-cc-action="refresh_analytics" ${cState.analyticsLoading ? 'disabled' : ''}>
            ${cState.analyticsLoading ? '统计中…' : '↻ 重新统计'}
          </button>
        </div>
        <div class="cc-kpi-grid">
          <div class="cc-kpi">
            <div class="cc-kpi-label">历史累计积分</div>
            <div class="cc-kpi-val" style="color:var(--warn)">◇ ${fmtCr(a.totalCredits)}</div>
            <div class="cc-kpi-sub">扫描 ${a.scannedSessions} 个会话</div>
          </div>
          <div class="cc-kpi">
            <div class="cc-kpi-label">今日消耗</div>
            <div class="cc-kpi-val">◇ ${fmtCr(a.todayCredits)}</div>
            <div class="cc-kpi-sub">${esc(a.todayKey)}</div>
          </div>
          <div class="cc-kpi">
            <div class="cc-kpi-label">近 7 天消耗</div>
            <div class="cc-kpi-val">◇ ${fmtCr(a.last7Credits)}</div>
            <div class="cc-kpi-sub">日均 ◇ ${fmtCr((a.last7Credits || 0) / 7)}</div>
          </div>
          <div class="cc-kpi">
            <div class="cc-kpi-label">平均缓存命中率</div>
            <div class="cc-kpi-val" style="color:var(--ok)">${a.avgCacheRate}%</div>
            <div class="cc-kpi-sub">缓存 ${fmtTok(a.totalCacheReadTokens)} / 输入 ${fmtTok(a.totalInputTokens)}</div>
          </div>
        </div>
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>近 14 天每日积分趋势</h3>
          <span class="cc-muted">鼠标悬停柱体查看当日会话数</span>
        </div>
        <svg class="cc-svg-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          <defs>
            <linearGradient id="cbBarGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#38bdf8" />
              <stop offset="100%" stop-color="#10b981" />
            </linearGradient>
          </defs>
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--bd-1)" stroke-width="1" />
          ${barsSvg}
        </svg>
      </section>

      <div class="cc-upd-grid">
        <section class="cc-card">
          <div class="cc-card-head">
            <h3>按工作区项目消耗 Top 8</h3>
          </div>
          ${(a.byProject || []).length ? `
            <div class="cc-bar-list">
              ${a.byProject.map((p) => `
                <div class="cc-bar-row" title="${esc(p.cwd)}">
                  <div class="cc-bar-top">
                    <span><strong>${esc(p.name)}</strong> <span class="cc-muted">(${p.sessions} 会话 · 缓存 ${p.cacheRate}%)</span></span>
                    <span class="cc-mono" style="color:var(--warn)">◇ ${fmtCr(p.credits)}</span>
                  </div>
                  <div class="cc-bar-track"><div class="cc-bar-fill" style="width:${Math.max(3, Math.round((p.credits / maxProjCr) * 100))}%"></div></div>
                </div>
              `).join('')}
            </div>
          ` : '<div class="cc-muted">暂无项目积分记录</div>'}
        </section>

        <section class="cc-card">
          <div class="cc-card-head">
            <h3>按模型消耗分布 Top 8</h3>
          </div>
          ${(a.byModel || []).length ? `
            <div class="cc-bar-list">
              ${a.byModel.map((m) => `
                <div class="cc-bar-row">
                  <div class="cc-bar-top">
                    <span class="cc-mono"><strong>${esc(m.model)}</strong> <span class="cc-muted">(${m.calls} 次)</span></span>
                    <span class="cc-mono" style="color:var(--warn)">◇ ${fmtCr(m.credits)}</span>
                  </div>
                  <div class="cc-bar-track"><div class="cc-bar-fill" style="width:${Math.max(3, Math.round((m.credits / maxModelCr) * 100))}%"></div></div>
                </div>
              `).join('')}
            </div>
          ` : '<div class="cc-muted">暂无模型调用记录</div>'}
        </section>
      </div>
    `;
  }

  function renderCliTab() {
    const cli = cState.cli;
    const servers = Object.entries(cState.mcpServers || {});
    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>CodeBuddy CLI 全局开关</h3>
          <span class="cc-muted">直连 ~/.codebuddy/settings.json</span>
        </div>
        ${cli ? `
          ${renderSwitchRow('alwaysThinkingEnabled', '始终开启深度思考 (alwaysThinkingEnabled)', '默认激活模型推理链输出', cli.alwaysThinkingEnabled, 'cli')}
          ${renderSwitchRow('autoCompactEnabled', '长对话自动上下文压缩 (autoCompactEnabled)', '接近上下文窗口上限时自动压缩历史摘要', cli.autoCompactEnabled, 'cli')}
          ${renderSwitchRow('fileCheckpointingEnabled', '文件修改检查点保护 (fileCheckpointingEnabled)', '允许在文件改动后按检查点回溯', cli.fileCheckpointingEnabled, 'cli')}
          ${renderSwitchRow('sandboxEnabled', '启用 CLI 沙箱模式 (sandbox.enabled)', '在隔离沙箱策略下执行高风险命令', cli.sandboxEnabled, 'cli')}
          ${renderSwitchRow('sandboxAutoAllowBash', '沙箱内自动放行 Bash (sandbox.autoAllowBashIfSandboxed)', '开启沙箱后免逐条确认 Bash 命令', cli.sandboxAutoAllowBash, 'cli')}
          ${renderSwitchRow('includeCoAuthoredBy', 'Git Commit 附带 Co-Authored-By', '由 CodeBuddy 提交代码时附加共同作者署名', cli.includeCoAuthoredBy, 'cli')}
          ${renderSwitchRow('enableAllProjectMcpServers', '自动启用项目级 MCP Server', '进入工作区时自动加载项目内声明的 MCP 服务', cli.enableAllProjectMcpServers, 'cli')}
          <div class="cc-field-grid" style="margin-top:8px">
            <label class="cc-field">
              <span>本地历史记录保留天数 (cleanupPeriodDays)</span>
              <div style="display:flex;gap:6px">
                <input id="ccInputCleanupDays" class="cc-input" type="number" min="1" max="365" value="${cli.cleanupPeriodDays ?? 30}" />
                <button class="cc-btn" type="button" data-cc-action="save_cli_days">保存</button>
              </div>
            </label>
          </div>
          ${cState.cliFile ? `<div class="cc-footnote">安全合并写入：<code>${esc(cState.cliFile)}</code>（保留已安装的插件与信任目录设置）</div>` : ''}
        ` : `<div class="cc-muted">正在加载 CLI 配置…</div>`}
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>CodeBuddy 子 MCP 服务器（~/.codebuddy/mcp.json）</h3>
          <div class="cc-btn-row">
            <button class="cc-btn" type="button" data-cc-action="refresh_mcp">↻ 刷新</button>
            <button class="cc-btn cc-btn-primary" type="button" data-cc-action="toggle_mcp_add">${cState.mcpAddOpen ? '收起表单' : '＋ 添加 MCP'}</button>
          </div>
        </div>
        ${cState.mcpAddOpen ? `
          <div class="cc-subbox">
            <label class="cc-field">
              <span>服务器名称</span>
              <input id="ccMcpName" class="cc-input" type="text" placeholder="例如 context7 或 fetch" />
            </label>
            <label class="cc-field" style="margin-top:6px">
              <span>JSON 配置</span>
              <textarea id="ccMcpJson" class="cc-input cc-textarea" rows="4" placeholder='{"command": "npx", "args": ["-y", "@upstash/context7-mcp"]}'></textarea>
            </label>
            <div class="cc-btn-row" style="margin-top:8px">
              <button class="cc-btn cc-btn-primary" type="button" data-cc-action="mcp_add_submit">保存并挂载</button>
            </div>
          </div>
        ` : ''}
        ${servers.length ? `
          <div class="cc-mcp-list">
            ${servers.map(([name, spec]) => {
              const summary = spec?.url || [spec?.command, ...(Array.isArray(spec?.args) ? spec.args : [])].filter(Boolean).join(' ');
              return `
                <div class="cc-mcp-item">
                  <div class="cc-mcp-info">
                    <strong>${esc(name)}</strong>
                    <div class="cc-muted cc-mono">${esc(summary || JSON.stringify(spec))}</div>
                  </div>
                  <button class="cc-btn cc-btn-danger" type="button" data-cc-mcp-remove="${esc(name)}">移除</button>
                </div>
              `;
            }).join('')}
          </div>
        ` : `<div class="cc-muted">当前 CodeBuddy 未额外挂载子 MCP 服务器。</div>`}
      </section>
    `;
  }

  function renderUpgradeBoxStatus(kind) {
    const au = cState.activeUpgrade;
    if (!au || au.state === 'idle' || au.kind !== kind) return '';
    if (au.state === 'running') {
      return `
        <div class="cc-login-flow" style="margin-top:8px">
          <div class="cc-row-title">⏳ ${esc(au.stage || '正在升级…')} <span class="cc-muted">（已耗时 ${au.elapsedSec || 0}s，后台持续执行不超时）</span></div>
          ${au.logTail ? `<pre class="cc-log-pre">${esc(au.logTail.trim().slice(-800))}</pre>` : ''}
        </div>
      `;
    }
    if (au.state === 'success') {
      return `
        <div class="cc-alert cc-alert-ok" style="margin-top:8px">
          ✓ ${esc(au.message || '升级完成')}
          ${au.logTail ? `<pre>${esc(au.logTail.trim().slice(-600))}</pre>` : ''}
        </div>
      `;
    }
    if (au.state === 'skipped') {
      return `
        <div class="cc-alert" style="margin-top:8px">
          ℹ ${esc(au.message || '自动热更新已跳过')}
        </div>
      `;
    }
    if (au.state === 'error') {
      return `
        <div class="cc-alert cc-alert-err" style="margin-top:8px">
          ✗ ${esc(au.error || '升级失败')}
        </div>
      `;
    }
    return '';
  }

  function renderDebugTab() {
    const upd = cState.updateData;
    const plug = upd?.plugin;
    const cliUpd = upd?.cli;
    const doc = cState.doctorData;
    const wb = cState.workbench || {};
    const anyUpgrading = cState.activeUpgrade?.state === 'running';
    const upgradingPlugin = anyUpgrading && cState.activeUpgrade.kind === 'plugin';
    const upgradingCli = anyUpgrading && cState.activeUpgrade.kind === 'cli';

    const statusBadge = (st) =>
      st === 'ok'
        ? '<span class="cc-badge cc-badge-ok">OK</span>'
        : st === 'warn'
          ? '<span class="cc-badge cc-badge-warn">WARN</span>'
          : '<span class="cc-badge cc-badge-err">FAIL</span>';

    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>版本检查与一键升级</h3>
          <button class="cc-btn" type="button" data-cc-action="check_updates" ${cState.updateChecking ? 'disabled' : ''}>
            ${cState.updateChecking ? '检查中…' : '🔍 检查最新版本'}
          </button>
        </div>
        <div style="margin-bottom:10px">
          ${renderSwitchRow('autoHotUpdate', '启用自动热更新（后台静默检查并升级插件）', '开启后服务启动、每 30 分钟定时及打开面板时自动检查 GitHub 最新版本并静默更新（升级前自动备份，任务运行中自动跳过）；关闭时仅保留手动一键升级', Boolean(wb.autoHotUpdate))}
        </div>

        <div class="cc-upd-grid">
          <div class="cc-upd-box">
            <div class="cc-upd-title">
              <strong>agy-codebuddy 插件</strong>
              ${plug ? `<span class="cc-badge ${plug.hasUpdate ? 'cc-badge-info' : 'cc-badge-ok'}">${plug.hasUpdate ? `有新版 v${esc(plug.latest)}` : `v${esc(plug.current)}`}</span>` : ''}
            </div>
            <div class="cc-upd-meta">
              ${plug
                ? `当前：v${esc(plug.current)} · 远端：${plug.latest ? 'v' + esc(plug.latest) : '未获取'} · 模式：${plug.installMode === 'git' ? 'Git 仓库' : '插件目录'}`
                : '点击右上角「检查最新版本」检测 GitHub 发布状态'}
            </div>
            ${plug?.note ? `<div class="cc-muted" style="margin-top:4px">${esc(plug.note)}</div>` : ''}
            <div class="cc-btn-row" style="margin-top:8px">
              <button class="cc-btn cc-btn-primary" type="button" data-cc-action="upgrade_plugin" ${anyUpgrading ? 'disabled' : ''}>
                ${upgradingPlugin ? '正在升级插件…' : '⬆ 一键升级插件最新版'}
              </button>
              ${plug?.releaseUrl ? `<button class="cc-btn" type="button" data-cc-open-url="${esc(plug.releaseUrl)}">查看更新日志</button>` : ''}
            </div>
            ${renderUpgradeBoxStatus('plugin')}
          </div>

          <div class="cc-upd-box">
            <div class="cc-upd-title">
              <strong>CodeBuddy CLI（@tencent-ai/codebuddy-code）</strong>
              ${cliUpd ? `<span class="cc-badge ${cliUpd.hasUpdate ? 'cc-badge-info' : 'cc-badge-ok'}">${cliUpd.hasUpdate ? `有新版 v${esc(cliUpd.latest)}` : `v${esc(cliUpd.current)}`}</span>` : ''}
            </div>
            <div class="cc-upd-meta">
              ${cliUpd
                ? `当前：v${esc(cliUpd.current)} · npm 最新：${cliUpd.latest ? 'v' + esc(cliUpd.latest) : (cliUpd.error || '未获取')}`
                : '同步检测 npm 官方包最新版本'}
            </div>
            <div class="cc-btn-row" style="margin-top:8px">
              <button class="cc-btn" type="button" data-cc-action="upgrade_cli" ${anyUpgrading ? 'disabled' : ''}>
                ${upgradingCli ? '后台升级 CLI 中…' : '⬆ 一键升级 CodeBuddy CLI'}
              </button>
            </div>
            ${renderUpgradeBoxStatus('cli')}
          </div>
        </div>
        <div class="cc-footnote">
          安全机制：升级任务在后台异步执行并实时回传进度，不会因安装耗时较长而超时中断。非 Git 安装目录升级前自动备份旧版本至 <code>~/.codebuddy/plugin-backups/</code>；升级不会影响个人偏好、登录凭证与历史会话。开启自动热更新后，仅 UI/文档变更时重开看板即热生效，若后端脚本有变更会提示刷新 MCP 服务。
        </div>
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>环境体检与调试工具</h3>
          <button class="cc-btn" type="button" data-cc-action="refresh_doctor" ${cState.doctorLoading ? 'disabled' : ''}>
            ${cState.doctorLoading ? '体检中…' : '↻ 重新体检'}
          </button>
        </div>
        ${doc?.checks ? `
          <div class="cc-check-list">
            ${doc.checks.map((ck) => `
              <div class="cc-check-row">
                ${statusBadge(ck.status)}
                <div class="cc-check-body">
                  <strong>${esc(ck.name)}</strong>
                  <div class="cc-muted cc-mono">${esc(ck.detail)}</div>
                </div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="cc-muted">正在执行环境体检…</div>`}

        <div class="cc-btn-row" style="margin-top:10px">
          <button class="cc-btn cc-btn-primary" type="button" data-cc-action="smoke_test" ${cState.smokeBusy ? 'disabled' : ''}>
            ${cState.smokeBusy ? '测试连通性中…' : '⚡ 连通性烟雾测试'}
          </button>
          <button class="cc-btn" type="button" data-cc-action="refresh_models">↻ 刷新模型列表</button>
          <button class="cc-btn" type="button" data-cc-action="clean_logs">🧹 清理旧桥接日志</button>
          <button class="cc-btn" type="button" data-cc-copy="cb-watch">📋 复制 cb-watch 命令</button>
        </div>
        ${cState.smokeResult ? `
          <div class="cc-alert ${cState.smokeResult.ok ? 'cc-alert-ok' : 'cc-alert-err'}" style="margin-top:8px">
            ${cState.smokeResult.ok
              ? `✓ 连通性正常 · 模型 ${esc(cState.smokeResult.model || '默认')} · 延迟 ${cState.smokeResult.latencyMs}ms${cState.smokeResult.credits != null ? ` · 积分 ◇ ${cState.smokeResult.credits}` : ''} · 回复：${esc(cState.smokeResult.reply || 'OK')}`
              : `✗ 测试失败（${cState.smokeResult.latencyMs || 0}ms）：${esc(cState.smokeResult.error || '未知错误')}`}
          </div>
        ` : ''}
      </section>
    `;
  }

  function renderFeedbackTab() {
    const info = cState.feedbackInfo;
    const cats = [
      ['bug', '🐛 Bug 反馈'],
      ['feature', '💡 功能建议'],
      ['question', '❓ 使用咨询'],
    ];

    let channelBanner = '<div class="cc-muted">正在检测可用的快速反馈通道…</div>';
    if (info) {
      if (info.endpointConfigured) {
        channelBanner = `
          <div class="cc-status-box cc-status-ok">
            <div class="cc-status-head">
              <span class="dot dot-running"></span>
              <strong>云端快速通道已就绪（免登录 GitHub 直达）</strong>
              <span class="cc-badge cc-badge-ok">${esc(info.endpointHost || 'Worker')}</span>
            </div>
            <div class="cc-status-meta">填写下方表单点一次即可直接提交给作者，无需跳转浏览器。</div>
          </div>
        `;
      } else if (info.ghAvailable) {
        channelBanner = `
          <div class="cc-status-box cc-status-ok">
            <div class="cc-status-head">
              <span class="dot dot-done"></span>
              <strong>本机 gh CLI 直投通道已就绪（免开浏览器）</strong>
              <span class="cc-badge cc-badge-info">gh CLI</span>
            </div>
            <div class="cc-status-meta">云端中转 Worker 尚未配置，但已检测到本机已登录 gh，可直接一键建 Issue；也可在下方配置自建 Cloudflare Worker 地址。</div>
          </div>
        `;
      } else {
        channelBanner = `
          <div class="cc-status-box cc-status-warn">
            <div class="cc-status-head">
              <span class="dot dot-busy-elsewhere"></span>
              <strong>云端中转通道待配置（支持一键复制脱敏反馈包）</strong>
              <span class="cc-badge cc-badge-warn">本地兜底</span>
            </div>
            <div class="cc-status-meta">作者部署 <code>scripts/feedback-worker.js</code> 到 Cloudflare Workers（免费 10 万次/天）后，所有用户即可免登录直投。</div>
          </div>
        `;
      }
    }

    const canDirectSubmit = Boolean(info?.endpointConfigured || info?.ghAvailable);

    return `
      <section class="cc-card">
        <div class="cc-card-head">
          <h3>免跳转快速反馈</h3>
          <button class="cc-btn" type="button" data-cc-action="refresh_feedback" ${cState.feedbackLoading ? 'disabled' : ''}>
            ${cState.feedbackLoading ? '检测中…' : '↻ 刷新通道'}
          </button>
        </div>
        ${channelBanner}

        <div class="cc-cat-row" style="margin-top:10px">
          ${cats.map(([id, label]) => `
            <button type="button" class="cc-cat-btn ${cState.feedbackCategory === id ? 'active' : ''}" data-cc-fb-cat="${id}">${label}</button>
          `).join('')}
        </div>

        <div class="cc-field-grid" style="margin-top:10px;grid-template-columns:1fr">
          <label class="cc-field">
            <span>简短标题 *</span>
            <input id="ccFbTitle" class="cc-input" type="text" maxlength="120" value="${esc(cState.feedbackTitle)}" placeholder="一句话概括遇到的问题或想要的功能…" />
          </label>
          <label class="cc-field">
            <span>详细描述 *</span>
            <textarea id="ccFbBody" class="cc-input" rows="5" maxlength="4000" placeholder="复现步骤、现象截图说明、期望效果或建议…">${esc(cState.feedbackBody)}</textarea>
          </label>
          <label class="cc-field">
            <span>联系方式（选填，便于作者回复跟进）</span>
            <input id="ccFbContact" class="cc-input" type="text" maxlength="120" value="${esc(cState.feedbackContact)}" placeholder="邮箱 / 微信 / GitHub ID（完全可选）" />
          </label>
        </div>

        <label class="cc-row cc-switch-row" style="margin-top:4px">
          <div class="cc-row-text">
            <div class="cc-row-title">附带脱敏环境信息（推荐）</div>
            <div class="cc-row-desc">仅包含 OS、Node、插件版本与 CLI 版本，绝不含本机路径、用户名或任何 Token</div>
          </div>
          <span class="cc-toggle">
            <input id="ccFbIncludeEnv" type="checkbox" ${cState.feedbackIncludeEnv ? 'checked' : ''} />
            <span class="cc-slider"></span>
          </span>
        </label>

        ${info?.envSummary ? `
          <details class="st-detail" style="margin-top:6px">
            <summary>预览即将附带的脱敏环境信息</summary>
            <pre>${esc(info.envSummary)}</pre>
          </details>
        ` : ''}

        <div class="cc-btn-row" style="margin-top:12px">
          ${info?.endpointConfigured ? `
            <button class="cc-btn cc-btn-primary" type="button" data-cc-action="fb_submit_cloud" ${cState.feedbackBusy ? 'disabled' : ''}>
              ${cState.feedbackBusy ? '正在发送…' : '🚀 一键发送反馈（免登录直达）'}
            </button>
          ` : ''}
          ${info?.ghAvailable ? `
            <button class="cc-btn ${info?.endpointConfigured ? '' : 'cc-btn-primary'}" type="button" data-cc-action="fb_submit_gh" ${cState.feedbackBusy ? 'disabled' : ''}>
              ${cState.feedbackBusy ? '正在提交…' : '🐙 本机 gh 免浏览器直投'}
            </button>
          ` : ''}
          ${!canDirectSubmit ? `
            <button class="cc-btn cc-btn-primary" type="button" data-cc-action="fb_copy">📋 一键复制脱敏反馈包</button>
          ` : `
            <button class="cc-btn" type="button" data-cc-action="fb_copy">📋 复制脱敏文本</button>
          `}
        </div>

        ${cState.feedbackResult ? `
          <div class="cc-alert ${cState.feedbackResult.ok ? 'cc-alert-ok' : 'cc-alert-err'}" style="margin-top:10px">
            ${cState.feedbackResult.ok
              ? `✓ ${esc(cState.feedbackResult.message || '反馈已送达')}`
              : `✗ ${esc(cState.feedbackResult.error || '发送失败')}`}
            ${cState.feedbackResult.issueUrl ? `
              <div class="cc-btn-row" style="margin-top:6px">
                <button class="cc-btn" type="button" data-cc-open-url="${esc(cState.feedbackResult.issueUrl)}">查看 Issue #${esc(cState.feedbackResult.issueNumber || '')}</button>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </section>

      <section class="cc-card">
        <div class="cc-card-head">
          <h3>自定义云端中转地址（开发者 / 自建团队可选）</h3>
          <span class="cc-muted">Cloudflare Workers · 免费 10 万次/天</span>
        </div>
        <div class="cc-field-grid" style="grid-template-columns:1fr">
          <label class="cc-field">
            <span>Feedback Worker Endpoint URL（留空使用内置默认地址）</span>
            <div style="display:flex;gap:6px">
              <input id="ccInputFbEndpoint" class="cc-input" type="url" value="${esc(cState.workbench?.feedbackEndpoint || '')}" placeholder="https://agy-codebuddy-feedback.your-name.workers.dev" />
              <button class="cc-btn" type="button" data-cc-action="save_fb_endpoint">保存</button>
            </div>
          </label>
        </div>
        <div class="cc-footnote">
          仓库已内置即用模板 <code>scripts/feedback-worker.js</code>：粘贴部署到 Cloudflare Workers 并配置 <code>GITHUB_TOKEN</code> 或企微/飞书 <code>WEBHOOK_URL</code> 即可上线。
        </div>
      </section>
    `;
  }

  function render() {
    if (!container) return;
    const tabs = [
      ['auth', '🔐 账号登录'],
      ['prefs', '🎛️ 派单偏好'],
      ['analytics', '📊 积分账本'],
      ['cli', '⚙️ CLI & MCP'],
      ['debug', '🩺 体检与升级'],
      ['feedback', '💬 快速反馈'],
    ];
    let body = '';
    if (cState.activeTab === 'auth') body = renderAuthTab();
    else if (cState.activeTab === 'prefs') body = renderPrefsTab();
    else if (cState.activeTab === 'analytics') body = renderAnalyticsTab();
    else if (cState.activeTab === 'cli') body = renderCliTab();
    else if (cState.activeTab === 'debug') body = renderDebugTab();
    else body = renderFeedbackTab();

    container.innerHTML = `
      <div class="cc-wrap">
        <div class="cc-tabs">
          ${tabs.map(([id, label]) => `
            <button type="button" class="cc-tab ${cState.activeTab === id ? 'active' : ''}" data-cc-tab="${id}">${label}</button>
          `).join('')}
        </div>
        <div class="cc-content">${body}</div>
      </div>
    `;
  }

  // 事件委托
  container.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-cc-tab]');
    if (tabBtn) {
      await openTab(tabBtn.dataset.ccTab);
      return;
    }

    const methodBtn = e.target.closest('[data-cc-auth-method]');
    if (methodBtn) {
      cState.selectedAuthMethod = methodBtn.dataset.ccAuthMethod;
      render();
      return;
    }

    const openUrlBtn = e.target.closest('[data-cc-open-url]');
    if (openUrlBtn) {
      const url = openUrlBtn.dataset.ccOpenUrl;
      if (url) {
        const ok = await openExternalUrl(url);
        if (!ok) {
          await copyText(url);
          showToast('已复制链接，请在浏览器粘贴打开');
        }
      }
      return;
    }

    const copyBtn = e.target.closest('[data-cc-copy]');
    if (copyBtn) {
      await copyText(copyBtn.dataset.ccCopy);
      showToast('已复制到剪贴板');
      return;
    }

    const rmMcp = e.target.closest('[data-cc-mcp-remove]');
    if (rmMcp) {
      const name = rmMcp.dataset.ccMcpRemove;
      try {
        const res = await callServer('codebuddy_ui_debug', { action: 'mcp_remove', name });
        if (res?.ok) {
          cState.mcpServers = res.servers || {};
          showToast(`已移除子 MCP：${name}`);
          render();
        }
      } catch (err) {
        showToast(`移除失败：${err?.message || err}`, 3000);
      }
      return;
    }

    const profRm = e.target.closest('[data-cc-prof-rm]');
    if (profRm) {
      const id = profRm.dataset.ccProfRm;
      const cur = (cState.workbench?.profiles || []).filter((p) => p.id !== id);
      cState.advOpen = true;
      await saveWorkbenchPatch({ profiles: cur }, `已移除预设：${id}`);
      return;
    }

    const fbCatBtn = e.target.closest('[data-cc-fb-cat]');
    if (fbCatBtn) {
      syncFeedbackInputsFromDom();
      cState.feedbackCategory = fbCatBtn.dataset.ccFbCat;
      render();
      return;
    }

    const actBtn = e.target.closest('[data-cc-action]');
    if (!actBtn) return;
    const act = actBtn.dataset.ccAction;
    if (act === 'refresh_auth') await refreshAuth();
    else if (act === 'login_start') await handleStartLogin();
    else if (act === 'login_cancel') await handleCancelLogin();
    else if (act === 'refresh_models') await refreshModels(false);
    else if (act === 'save_wb_inputs') {
      const wd = container.querySelector('#ccInputWorkDir')?.value?.trim() || '';
      const waitSec = Number(container.querySelector('#ccInputWaitSec')?.value ?? 180);
      const maxMin = Number(container.querySelector('#ccInputMaxMin')?.value ?? 60);
      await saveWorkbenchPatch({
        defaultWorkDir: wd,
        waitMs: Math.max(0, Math.round(waitSec * 1000)),
        jobMaxMs: Math.max(60_000, Math.round(maxMin * 60_000)),
      }, '目录与超时设置已保存');
    } else if (act === 'reset_wb') {
      try {
        const res = await callServer('codebuddy_ui_settings', { action: 'reset_workbench' });
        if (res?.ok && res.workbench) {
          cState.workbench = res.workbench;
          onWorkbenchSettingsUpdated?.(res.workbench);
          showToast('已恢复默认插件偏好');
          render();
        }
      } catch (err) {
        showToast(`重置失败：${err?.message || err}`, 3000);
      }
    } else if (act === 'save_cli_days') {
      const days = Number(container.querySelector('#ccInputCleanupDays')?.value ?? 30);
      await saveCliPatch({ cleanupPeriodDays: days }, `保留周期已设为 ${days} 天`);
    } else if (act === 'refresh_mcp') await refreshMcpList();
    else if (act === 'toggle_mcp_add') {
      cState.mcpAddOpen = !cState.mcpAddOpen;
      render();
    } else if (act === 'mcp_add_submit') {
      const name = container.querySelector('#ccMcpName')?.value?.trim() || '';
      const json = container.querySelector('#ccMcpJson')?.value?.trim() || '';
      try {
        const res = await callServer('codebuddy_ui_debug', { action: 'mcp_add', name, json });
        if (res?.ok) {
          cState.mcpServers = res.servers || {};
          cState.mcpAddOpen = false;
          showToast(`已挂载子 MCP：${name}`);
          render();
        } else {
          showToast(res?.error || '添加失败', 3000);
        }
      } catch (err) {
        showToast(`添加失败：${err?.message || err}`, 3000);
      }
    } else if (act === 'refresh_doctor') await refreshDoctor();
    else if (act === 'smoke_test') await handleSmokeTest();
    else if (act === 'clean_logs') await handleCleanLogs();
    else if (act === 'check_updates') await checkUpdates(false);
    else if (act === 'upgrade_plugin') await handleUpgradePlugin();
    else if (act === 'upgrade_cli') await handleUpgradeCli();
    else if (act === 'refresh_feedback') await refreshFeedbackInfo();
    else if (act === 'fb_submit_cloud') await handleFeedbackSubmit('cloud');
    else if (act === 'fb_submit_gh') await handleFeedbackSubmit('gh');
    else if (act === 'fb_copy') {
      const txt = buildFeedbackCopyText();
      await copyText(txt);
      showToast('已复制脱敏反馈包到剪贴板');
    } else if (act === 'save_fb_endpoint') {
      const ep = container.querySelector('#ccInputFbEndpoint')?.value?.trim() || '';
      if (ep && !/^https?:\/\//i.test(ep)) {
        showToast('请输入以 http:// 或 https:// 开头的有效地址', 3000);
        return;
      }
      await saveWorkbenchPatch({ feedbackEndpoint: ep }, ep ? '已保存自定义反馈中转地址' : '已恢复默认反馈地址');
      await refreshFeedbackInfo();
    } else if (act === 'save_adv_inputs') {
      cState.advOpen = true;
      const patch = {
        maxTurnsPerJob: Number(container.querySelector('#ccAdvMaxTurns')?.value ?? 0),
        customDisallowedTools: container.querySelector('#ccAdvCustomDisallow')?.value?.trim() || '',
      };
      const secEl = container.querySelector('#ccAdvStallSec');
      const errEl = container.querySelector('#ccAdvStallErr');
      if (secEl) patch.stallTimeoutSec = Number(secEl.value ?? 180);
      if (errEl) patch.stallErrorThreshold = Number(errEl.value ?? 4);
      await saveWorkbenchPatch(patch, '高级护栏参数已保存并即时生效');
    } else if (act === 'toggle_prof_add') {
      cState.advOpen = true;
      cState.profAddOpen = !cState.profAddOpen;
      render();
    } else if (act === 'prof_add_submit') {
      cState.advOpen = true;
      const id = (container.querySelector('#ccProfId')?.value || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const name = (container.querySelector('#ccProfName')?.value || '').trim();
      if (!id || !name) {
        showToast('请填写预设 ID（英文/数字/连字符）与显示名称', 3000);
        return;
      }
      const nextItem = {
        id,
        name,
        model: container.querySelector('#ccProfModel')?.value || '',
        effort: container.querySelector('#ccProfEffort')?.value || 'high',
        permissionMode: container.querySelector('#ccProfPerm')?.value || 'bypassPermissions',
        allowedTools: (container.querySelector('#ccProfTools')?.value || '').trim(),
        alwaysNewSession: true,
        appendSystemPrompt: (container.querySelector('#ccProfPrompt')?.value || '').trim(),
      };
      const existing = (cState.workbench?.profiles || []).filter((p) => p.id !== id);
      cState.profAddOpen = false;
      await saveWorkbenchPatch({ profiles: [...existing, nextItem] }, `已保存场景预设：${name}`);
    } else if (act === 'refresh_analytics') {
      await refreshAnalytics(true);
    }
  });

  container.addEventListener('toggle', (e) => {
    if (e.target?.matches?.('[data-cc-adv-box]')) {
      cState.advOpen = Boolean(e.target.open);
    }
  }, true);

  container.addEventListener('change', async (e) => {
    const tgl = e.target.closest('[data-cc-toggle]');
    if (tgl) {
      const key = tgl.dataset.ccToggle;
      const scope = tgl.dataset.ccScope;
      const val = Boolean(tgl.checked);
      if (scope === 'cli') {
        await saveCliPatch({ [key]: val });
      } else {
        await saveWorkbenchPatch({ [key]: val });
        if (key === 'autoHotUpdate' && val) {
          setTimeout(() => { checkUpdates(true); }, 1600);
        }
      }
      return;
    }

    const sel = e.target.closest('[data-cc-select]');
    if (sel) {
      const key = sel.dataset.ccSelect;
      await saveWorkbenchPatch({ [key]: sel.value });
    }
  });

  async function openTab(tab = 'auth') {
    if (cState.activeTab === 'feedback') syncFeedbackInputsFromDom();
    cState.activeTab = ['auth', 'prefs', 'analytics', 'cli', 'debug', 'feedback'].includes(tab) ? tab : 'auth';
    render();
    if (cState.activeTab === 'auth' && !cState.authData) await refreshAuth();
    if (cState.activeTab === 'prefs' && !cState.workbench) await refreshSettings();
    if (cState.activeTab === 'analytics' && !cState.analyticsData) await refreshAnalytics(false);
    if (cState.activeTab === 'cli') {
      if (!cState.cli) await refreshSettings();
      await refreshMcpList();
    }
    if (cState.activeTab === 'debug') {
      if (!cState.workbench) await refreshSettings();
      if (!cState.doctorData) await refreshDoctor();
      if (!cState.updateData) await checkUpdates(true);
    }
    if (cState.activeTab === 'feedback') {
      if (!cState.workbench) await refreshSettings();
      if (!cState.feedbackInfo) await refreshFeedbackInfo();
    }
  }

  async function onOpen(initialTab = 'auth') {
    cState.loadedOnce = true;
    await openTab(initialTab);
    // 后台轻拉一次版本与配置（非阻塞当前 tab）
    if (!cState.workbench) refreshSettings();
    if (!cState.updateData) checkUpdates(true);
  }

  function syncModels(models) {
    if (Array.isArray(models) && models.length) cState.models = models;
  }

  function syncWorkbench(wb) {
    if (wb) cState.workbench = wb;
  }

  return { onOpen, openTab, refreshAuth, checkUpdates, syncModels, syncWorkbench, stopLoginPoll };
}
