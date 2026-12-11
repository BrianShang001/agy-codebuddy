import * as esbuild from 'esbuild';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(__dirname, 'monitor.js');
const outDir = path.resolve(__dirname, '..', 'ui');
const outFile = path.join(outDir, 'monitor.bundle.html');

const built = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  write: false,
  legalComments: 'none',
});

const jsCode = built.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>CodeBuddy 对话工作台</title>
<style>
  :root {
    --bg-1: var(--color-background-primary, #141517);
    --bg-2: var(--color-background-secondary, #1c1e22);
    --bg-3: var(--color-background-tertiary, #25282e);
    --fg-1: var(--color-text-primary, #e9ecf1);
    --fg-2: var(--color-text-secondary, #9aa3b2);
    --fg-3: var(--color-text-tertiary, #6d7583);
    --bd-1: var(--color-border-primary, rgba(255,255,255,0.1));
    --bd-2: var(--color-border-secondary, rgba(255,255,255,0.06));
    --ok: var(--color-text-success, #34d399);
    --err: var(--color-text-danger, #f87171);
    --warn: var(--color-text-warning, #f59e0b);
    --info: var(--color-text-info, #60a5fa);
    --font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%; overflow: hidden;
    background: var(--bg-1); color: var(--fg-1);
    font-family: var(--font); font-size: 13px; line-height: 1.65;
  }

  .app { display: flex; height: 100vh; position: relative; overflow: hidden; }

  /* 抽屉（历史会话） */
  .drawer-backdrop {
    display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 20;
  }
  .drawer-backdrop.open { display: block; }
  .drawer {
    position: fixed; top: 0; bottom: 0; left: 0; width: 276px; max-width: 85vw;
    background: var(--bg-2); border-right: 1px solid var(--bd-1);
    display: flex; flex-direction: column; z-index: 30;
    transform: translateX(-102%); transition: transform 0.18s ease;
  }
  .drawer.open { transform: translateX(0); }
  .drawer-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 12px; border-bottom: 1px solid var(--bd-1); font-weight: 600;
  }
  .drawer-search { padding: 8px 10px; border-bottom: 1px solid var(--bd-2); }
  .drawer-search input {
    width: 100%; padding: 6px 9px; border-radius: 7px; border: 1px solid var(--bd-1);
    background: var(--bg-1); color: var(--fg-1); font-size: 12px; outline: none;
  }
  .drawer-search input:focus { border-color: var(--info); }
  .drawer-body { flex: 1; overflow-y: auto; padding: 6px 8px 14px; }
  .sec-title {
    font-size: 10.5px; color: var(--fg-3); font-weight: 600;
    margin: 10px 6px 5px; letter-spacing: 0.04em; text-transform: uppercase;
  }
  .nav-item {
    width: 100%; text-align: left; border: 1px solid transparent; border-radius: 8px;
    background: transparent; color: var(--fg-1); padding: 7px 9px; margin-bottom: 3px; cursor: pointer;
  }
  .nav-item:hover { background: var(--bg-3); }
  .nav-item.active { background: var(--bg-3); border-color: var(--info); }
  .nav-row { display: flex; align-items: center; gap: 6px; }
  .nav-title {
    font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1;
  }
  .nav-meta {
    display: flex; align-items: center; gap: 6px; margin-top: 3px;
    font-size: 10.5px; color: var(--fg-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .pill-agent, .pill-user {
    font-size: 9.5px; padding: 0 5px; border-radius: 4px; font-weight: 600;
  }
  .pill-agent { background: rgba(96,165,250,0.16); color: var(--info); }
  .pill-user { background: rgba(52,211,153,0.16); color: var(--ok); }
  .empty-mini { font-size: 11.5px; color: var(--fg-3); padding: 6px 8px; }

  /* 宽屏（如左侧全屏 global 模式）自动常驻历史栏 */
  @media (min-width: 860px) {
    .drawer { position: relative; transform: none; z-index: 1; flex-shrink: 0; }
    .drawer-backdrop { display: none !important; }
    #btnDrawer, #btnDrawerClose { display: none !important; }
  }

  /* 主对话区 */
  .stage { flex: 1; min-width: 0; display: flex; flex-direction: column; height: 100%; }
  .topbar {
    display: flex; align-items: center; gap: 8px; padding: 9px 14px;
    border-bottom: 1px solid var(--bd-2); background: var(--bg-1); flex-shrink: 0;
  }
  .icon-btn {
    border: 1px solid var(--bd-1); background: var(--bg-2); color: var(--fg-1);
    border-radius: 7px; padding: 4px 8px; font-size: 12px; cursor: pointer; flex-shrink: 0;
  }
  .icon-btn:hover { background: var(--bg-3); }
  .top-info { flex: 1; min-width: 0; }
  .top-row { display: flex; align-items: center; gap: 7px; }
  .top-title {
    font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .top-sub {
    font-size: 10.5px; color: var(--fg-3); font-family: var(--mono);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .btn-live {
    border: 1px solid var(--ok); background: rgba(52,211,153,0.14); color: var(--ok);
    border-radius: 999px; padding: 3px 9px; font-size: 11px; font-weight: 600; cursor: pointer; flex-shrink: 0;
  }
  .top-credits {
    display: none; align-items: center; padding: 2px 8px; border-radius: 999px;
    background: rgba(245,158,11,0.14); border: 1px solid rgba(245,158,11,0.3);
    color: var(--warn); font-size: 11px; font-weight: 600; font-family: var(--mono); flex-shrink: 0;
  }

  .dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: var(--fg-3); }
  .dot-sm { width: 6px; height: 6px; }
  .dot-running { background: var(--ok); box-shadow: 0 0 0 3px rgba(52,211,153,0.22); animation: pulse 1.5s infinite; }
  .dot-busy-elsewhere { background: var(--warn); }
  .dot-done { background: var(--info); }
  .dot-error, .dot-timeout, .dot-cancelled { background: var(--err); }
  .dot-idle { background: var(--fg-3); }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }

  .error-banner {
    display: none; padding: 6px 14px; background: rgba(248,113,113,0.14);
    color: var(--err); font-size: 11.5px; border-bottom: 1px solid var(--bd-1);
  }

  /* 对话滚动流 */
  .chat-scroll { flex: 1; overflow-y: auto; padding: 14px 16px 22px; }
  .chat-inner { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; gap: 22px; }

  .welcome { text-align: center; padding: 64px 20px; color: var(--fg-2); }
  .welcome-ico { font-size: 26px; color: var(--info); margin-bottom: 8px; }
  .welcome h3 { margin: 0 0 6px; color: var(--fg-1); font-size: 15px; }
  .welcome p { margin: 0; font-size: 12.5px; }

  .turn { display: flex; flex-direction: column; gap: 10px; }
  .user-card {
    background: var(--bg-2); border: 1px solid var(--bd-1); border-radius: 12px;
    padding: 10px 13px; align-self: flex-end; max-width: 92%;
  }
  .user-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
  .origin-tag { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px; }
  .origin-agent { background: rgba(96,165,250,0.16); color: var(--info); }
  .origin-user { background: rgba(52,211,153,0.16); color: var(--ok); }
  .origin-hist { background: var(--bg-3); color: var(--fg-2); }
  .user-time { font-size: 10px; color: var(--fg-3); font-family: var(--mono); }
  .user-body { white-space: pre-wrap; word-break: break-word; font-size: 12.5px; color: var(--fg-1); }
  .text-link {
    margin-top: 5px; padding: 0; border: none; background: none; color: var(--info);
    font-size: 11px; cursor: pointer;
  }

  .assistant-wrap { display: flex; flex-direction: column; gap: 10px; }

  /* 可折叠执行步骤条 */
  .steps-card {
    border: 1px solid var(--bd-1); border-radius: 10px; background: var(--bg-2); overflow: hidden;
  }
  .steps-card.live { border-color: rgba(52,211,153,0.45); }
  .steps-toggle {
    width: 100%; display: flex; align-items: center; gap: 8px; padding: 7px 11px;
    background: transparent; border: none; color: var(--fg-2); font-size: 12px; cursor: pointer; text-align: left;
  }
  .steps-toggle:hover { background: var(--bg-3); }
  .steps-summary { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--fg-1); font-weight: 500; }
  .chev { color: var(--fg-3); font-size: 11px; }
  .steps-body {
    border-top: 1px solid var(--bd-2); padding: 8px 10px; display: flex; flex-direction: column; gap: 6px;
    max-height: 360px; overflow-y: auto; background: var(--bg-1);
  }
  .step-row {
    border-left: 2px solid var(--fg-3); padding: 3px 0 3px 8px; font-size: 11.5px;
  }
  .step-row.st-think { border-left-color: #a78bfa; }
  .step-row.st-tool { border-left-color: var(--warn); }
  .step-row.st-ok { border-left-color: var(--ok); }
  .step-row.st-err { border-left-color: var(--err); }
  .step-head { display: flex; align-items: center; gap: 6px; }
  .step-badge {
    font-size: 9.5px; font-weight: 600; padding: 0 5px; border-radius: 4px;
    background: var(--bg-3); color: var(--fg-2); flex-shrink: 0;
  }
  .step-badge.st-think { color: #a78bfa; }
  .step-badge.st-tool { color: var(--warn); }
  .step-badge.st-ok { color: var(--ok); }
  .step-badge.st-err { color: var(--err); }
  .step-title { flex: 1; word-break: break-word; color: var(--fg-1); }
  .step-time { font-family: var(--mono); font-size: 10px; color: var(--fg-3); flex-shrink: 0; }
  .st-detail { margin-top: 4px; }
  .st-detail summary { cursor: pointer; color: var(--fg-3); font-size: 10.5px; user-select: none; }
  .st-detail pre {
    margin: 4px 0 0; padding: 6px 8px; border-radius: 6px; background: var(--bg-2);
    border: 1px solid var(--bd-2); font-family: var(--mono); font-size: 10.5px;
    white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto;
  }

  /* WorkBuddy 风格 Markdown 正文 */
  .md-body { color: var(--fg-1); font-size: 13px; line-height: 1.72; }
  .md-h { margin: 14px 0 6px; font-weight: 600; color: var(--fg-1); line-height: 1.4; }
  .md-h1 { font-size: 16px; }
  .md-h2 { font-size: 14.5px; }
  .md-h3, .md-h4 { font-size: 13.5px; }
  .md-p { margin: 0 0 9px; word-break: break-word; }
  .md-ul, .md-ol { margin: 4px 0 10px; padding-left: 20px; }
  .md-ul li, .md-ol li { margin: 3px 0; }
  .md-hr { border: none; border-top: 1px solid var(--bd-1); margin: 12px 0; }
  .md-quote {
    margin: 8px 0; padding: 6px 11px; border-left: 3px solid var(--info);
    background: var(--bg-2); border-radius: 0 6px 6px 0; color: var(--fg-2);
  }
  .inline-code {
    font-family: var(--mono); font-size: 11.5px; padding: 1px 5px;
    border-radius: 5px; background: var(--bg-3); border: 1px solid var(--bd-2);
  }
  .path-pill {
    display: inline-flex; align-items: center; gap: 4px; vertical-align: baseline;
    font-family: var(--mono); font-size: 11.5px; padding: 1px 7px; border-radius: 6px;
    background: rgba(59, 130, 246, 0.16); border: 1px solid rgba(96, 165, 250, 0.28);
    color: var(--info); cursor: pointer; max-width: 100%;
  }
  .path-pill:hover { background: rgba(59, 130, 246, 0.25); }
  .path-ico { font-size: 11px; }
  .md-link { color: var(--info); text-decoration: underline; }

  .code-box {
    margin: 8px 0 12px; border: 1px solid var(--bd-1); border-radius: 8px;
    background: var(--bg-2); overflow: hidden;
  }
  .code-bar {
    display: flex; align-items: center; justify-content: space-between;
    padding: 4px 10px; font-size: 10.5px; color: var(--fg-3); border-bottom: 1px solid var(--bd-2);
  }
  .mini-copy {
    border: none; background: transparent; color: var(--fg-2); font-size: 10.5px; cursor: pointer;
  }
  .mini-copy:hover { color: var(--fg-1); }
  .code-box pre {
    margin: 0; padding: 9px 11px; overflow-x: auto; font-family: var(--mono); font-size: 11.5px; line-height: 1.5;
  }

  .table-wrap { overflow-x: auto; margin: 8px 0 12px; }
  .md-table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .md-table th, .md-table td {
    border: 1px solid var(--bd-1); padding: 6px 9px; text-align: left; vertical-align: top;
  }
  .md-table th { background: var(--bg-2); font-weight: 600; }

  .turn-error {
    border: 1px solid rgba(248,113,113,0.4); background: rgba(248,113,113,0.1);
    color: var(--err); border-radius: 8px; padding: 8px 10px; font-size: 12px;
  }
  .turn-error pre { margin: 5px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11px; }

  /* 消息底部 WorkBuddy 元信息工具栏 */
  .msg-footer {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    padding-top: 4px; font-size: 11px; color: var(--fg-3);
  }
  .foot-btn {
    border: none; background: transparent; color: var(--fg-2); padding: 2px 6px;
    border-radius: 5px; font-size: 11px; cursor: pointer;
  }
  .foot-btn:hover { background: var(--bg-2); color: var(--fg-1); }
  .foot-attach { color: var(--info); }
  .foot-sep { width: 1px; height: 11px; background: var(--bd-1); }
  .meta-chip { color: var(--fg-3); font-size: 11px; }
  .meta-credit { color: var(--warn); font-weight: 500; }
  .meta-model { color: var(--fg-2); }

  /* 底部 WorkBuddy 圆角输入卡片 */
  .composer-dock {
    padding: 8px 14px 12px; background: var(--bg-1); border-top: 1px solid var(--bd-2); flex-shrink: 0;
  }
  .composer-card {
    max-width: 780px; margin: 0 auto; background: var(--bg-2);
    border: 1px solid var(--bd-1); border-radius: 16px; padding: 10px 12px 8px;
    transition: border-color 0.15s ease;
  }
  .composer-card:focus-within { border-color: rgba(96,165,250,0.55); }
  .composer-card textarea {
    width: 100%; border: none; outline: none; resize: none; background: transparent;
    color: var(--fg-1); font-family: var(--font); font-size: 13px; line-height: 1.5;
    min-height: 40px; max-height: 140px;
  }
  .composer-bar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 6px; margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--bd-2);
  }
  .bar-left, .bar-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .ctl-select {
    background: var(--bg-3); color: var(--fg-2); border: 1px solid var(--bd-1);
    border-radius: 8px; padding: 3px 7px; font-size: 11px; outline: none; cursor: pointer;
    max-width: 148px;
  }
  .ctl-select:disabled { opacity: 0.7; cursor: default; }
  .ctl-select:hover:not(:disabled) { color: var(--fg-1); }

  .send-btn {
    min-width: 30px; height: 30px; border-radius: 999px; border: none;
    background: var(--bg-3); color: var(--fg-3); font-size: 14px; font-weight: 700;
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    padding: 0 10px; transition: all 0.15s ease;
  }
  .send-btn.ready { background: var(--fg-1); color: var(--bg-1); }
  .send-btn.stop { background: rgba(248,113,113,0.2); color: var(--err); border: 1px solid var(--err); font-size: 11px; }
  .send-btn.intervene {
    background: var(--warn); color: #111; font-size: 11.5px; font-weight: 600; padding: 0 12px;
  }
  .send-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  .toast {
    position: fixed; bottom: 88px; left: 50%; transform: translateX(-50%) translateY(8px);
    background: var(--bg-3); color: var(--fg-1); border: 1px solid var(--bd-1);
    padding: 6px 14px; border-radius: 999px; font-size: 12px; opacity: 0; pointer-events: none;
    transition: all 0.18s ease; z-index: 50; box-shadow: 0 6px 20px rgba(0,0,0,0.3);
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

  /* 顶栏中控按钮与状态点 */
  .btn-console {
    display: inline-flex; align-items: center; gap: 5px; position: relative;
  }
  .btn-console.active {
    background: rgba(96,165,250,0.16); border-color: var(--info); color: var(--info); font-weight: 600;
  }
  .upd-dot {
    display: none; width: 6px; height: 6px; border-radius: 50%; background: var(--info);
    position: absolute; top: -2px; right: -2px; box-shadow: 0 0 0 2px var(--bg-1);
  }
  .upd-dot.show { display: block; }

  /* 流式逐字预览光标 */
  .stream-live {
    border-left: 2px solid var(--ok); padding-left: 10px; opacity: 0.92;
  }
  .stream-cursor {
    display: inline-block; width: 7px; height: 13px; background: var(--ok);
    vertical-align: -2px; margin-left: 3px; animation: pulse 0.9s infinite;
  }

  /* 中控调试台视图 */
  .console-scroll { flex: 1; overflow-y: auto; padding: 14px 16px 28px; background: var(--bg-1); }
  .cc-wrap { max-width: 780px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
  .cc-tabs {
    display: flex; flex-wrap: wrap; gap: 6px; padding: 4px; border-radius: 10px;
    background: var(--bg-2); border: 1px solid var(--bd-1);
  }
  .cc-tab {
    flex: 1; min-width: 110px; border: 1px solid transparent; background: transparent;
    color: var(--fg-2); border-radius: 7px; padding: 6px 10px; font-size: 12px; font-weight: 500;
    cursor: pointer; transition: all 0.14s ease;
  }
  .cc-tab:hover { color: var(--fg-1); background: var(--bg-3); }
  .cc-tab.active {
    background: var(--bg-1); color: var(--fg-1); border-color: var(--bd-1); font-weight: 600;
    box-shadow: 0 1px 4px rgba(0,0,0,0.14);
  }
  .cc-content { display: flex; flex-direction: column; gap: 12px; }
  .cc-card {
    background: var(--bg-2); border: 1px solid var(--bd-1); border-radius: 12px; padding: 13px 15px;
  }
  .cc-card-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    flex-wrap: wrap; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid var(--bd-2);
  }
  .cc-card-head h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--fg-1); }
  .cc-muted { font-size: 11.5px; color: var(--fg-3); }
  .cc-mono { font-family: var(--mono); word-break: break-all; }
  .cc-footnote {
    margin-top: 10px; font-size: 11px; color: var(--fg-3); line-height: 1.55;
  }
  .cc-footnote code {
    font-family: var(--mono); font-size: 10.5px; background: var(--bg-3); padding: 1px 4px; border-radius: 4px;
  }

  .cc-status-box {
    border-radius: 10px; padding: 10px 12px; border: 1px solid var(--bd-1); background: var(--bg-1);
  }
  .cc-status-ok { border-color: rgba(52,211,153,0.38); background: rgba(52,211,153,0.07); }
  .cc-status-warn { border-color: rgba(245,158,11,0.38); background: rgba(245,158,11,0.08); }
  .cc-status-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; }
  .cc-status-meta { margin-top: 4px; font-size: 11.5px; color: var(--fg-2); font-family: var(--mono); }

  .cc-badge {
    font-size: 10px; font-weight: 600; padding: 1px 7px; border-radius: 999px; flex-shrink: 0;
  }
  .cc-badge-ok { background: rgba(52,211,153,0.16); color: var(--ok); }
  .cc-badge-warn { background: rgba(245,158,11,0.16); color: var(--warn); }
  .cc-badge-err { background: rgba(248,113,113,0.16); color: var(--err); }
  .cc-badge-info { background: rgba(96,165,250,0.18); color: var(--info); }

  .cc-method-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 8px;
  }
  .cc-method-btn {
    text-align: left; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--bd-1);
    background: var(--bg-1); color: var(--fg-1); cursor: pointer; display: flex; flex-direction: column; gap: 2px;
  }
  .cc-method-btn:hover { background: var(--bg-3); }
  .cc-method-btn.active { border-color: var(--info); background: rgba(96,165,250,0.12); }
  .cc-method-name { font-size: 12px; font-weight: 600; }
  .cc-method-id { font-size: 10.5px; color: var(--fg-3); font-family: var(--mono); }

  .cc-login-flow {
    margin-top: 10px; padding: 10px 12px; border-radius: 9px;
    background: var(--bg-1); border: 1px dashed rgba(96,165,250,0.45);
  }
  .cc-url-box {
    margin: 7px 0 9px; padding: 7px 9px; border-radius: 6px; background: var(--bg-2);
    border: 1px solid var(--bd-2); font-family: var(--mono); font-size: 11px;
    word-break: break-all; color: var(--info); max-height: 72px; overflow-y: auto;
  }

  .cc-btn-row { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
  .cc-btn {
    border: 1px solid var(--bd-1); background: var(--bg-3); color: var(--fg-1);
    border-radius: 7px; padding: 5px 11px; font-size: 12px; font-weight: 500; cursor: pointer;
  }
  .cc-btn:hover:not(:disabled) { border-color: var(--info); }
  .cc-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .cc-btn-primary {
    background: var(--info); border-color: var(--info); color: #0b1220; font-weight: 600;
  }
  .cc-btn-primary:hover:not(:disabled) { opacity: 0.92; }
  .cc-btn-danger {
    background: rgba(248,113,113,0.14); border-color: rgba(248,113,113,0.4); color: var(--err);
  }

  .cc-alert {
    padding: 8px 10px; border-radius: 8px; font-size: 12px; line-height: 1.5; border: 1px solid var(--bd-1);
  }
  .cc-alert pre { margin: 5px 0 0; font-family: var(--mono); font-size: 10.5px; white-space: pre-wrap; max-height: 140px; overflow-y: auto; }
  .cc-alert-ok { background: rgba(52,211,153,0.1); border-color: rgba(52,211,153,0.35); color: var(--ok); }
  .cc-alert-err { background: rgba(248,113,113,0.1); border-color: rgba(248,113,113,0.35); color: var(--err); }

  .cc-field-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-bottom: 6px;
  }
  .cc-field { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--fg-2); }
  .cc-input {
    width: 100%; padding: 6px 9px; border-radius: 7px; border: 1px solid var(--bd-1);
    background: var(--bg-1); color: var(--fg-1); font-size: 12px; font-family: var(--font); outline: none;
  }
  .cc-input:focus { border-color: var(--info); }
  .cc-textarea { font-family: var(--mono); resize: vertical; }

  .cc-switch-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 8px 0; border-bottom: 1px solid var(--bd-2); cursor: pointer;
  }
  .cc-switch-row:last-of-type { border-bottom: none; }
  .cc-row-text { flex: 1; min-width: 0; }
  .cc-row-title { font-size: 12.5px; font-weight: 500; color: var(--fg-1); }
  .cc-row-desc { font-size: 11px; color: var(--fg-3); margin-top: 1px; line-height: 1.45; }

  .cc-toggle { position: relative; width: 36px; height: 20px; flex-shrink: 0; }
  .cc-toggle input { opacity: 0; width: 0; height: 0; position: absolute; }
  .cc-slider {
    position: absolute; inset: 0; border-radius: 999px; background: var(--bg-3);
    border: 1px solid var(--bd-1); transition: all 0.16s ease;
  }
  .cc-slider::before {
    content: ""; position: absolute; width: 14px; height: 14px; left: 2px; top: 2px;
    border-radius: 50%; background: var(--fg-2); transition: transform 0.16s ease;
  }
  .cc-toggle input:checked + .cc-slider { background: rgba(52,211,153,0.28); border-color: var(--ok); }
  .cc-toggle input:checked + .cc-slider::before { transform: translateX(16px); background: var(--ok); }

  .cc-subbox {
    background: var(--bg-1); border: 1px solid var(--bd-1); border-radius: 9px; padding: 10px 12px; margin-bottom: 10px;
  }
  .cc-mcp-list { display: flex; flex-direction: column; gap: 7px; }
  .cc-mcp-item {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 10px; border-radius: 8px; background: var(--bg-1); border: 1px solid var(--bd-2);
  }
  .cc-mcp-info { min-width: 0; flex: 1; }

  .cc-upd-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
  .cc-upd-box {
    background: var(--bg-1); border: 1px solid var(--bd-1); border-radius: 10px; padding: 11px 12px;
  }
  .cc-upd-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; }
  .cc-upd-meta { margin-top: 5px; font-size: 11.5px; color: var(--fg-2); font-family: var(--mono); }

  .cc-check-list { display: flex; flex-direction: column; gap: 7px; }
  .cc-check-row {
    display: flex; align-items: flex-start; gap: 9px; padding: 7px 9px;
    border-radius: 8px; background: var(--bg-1); border: 1px solid var(--bd-2);
  }
  .cc-check-body { flex: 1; min-width: 0; font-size: 12px; }
  .cc-log-pre {
    margin: 6px 0 0; padding: 6px 8px; border-radius: 6px; background: var(--bg-2);
    border: 1px solid var(--bd-2); font-family: var(--mono); font-size: 10.5px;
    white-space: pre-wrap; word-break: break-word; max-height: 150px; overflow-y: auto; color: var(--fg-2);
  }
  .cc-cat-row { display: flex; flex-wrap: wrap; gap: 7px; }
  .cc-cat-btn {
    flex: 1; min-width: 100px; padding: 7px 10px; border-radius: 8px;
    border: 1px solid var(--bd-1); background: var(--bg-1); color: var(--fg-2);
    font-size: 12px; font-weight: 500; cursor: pointer;
  }
  .cc-cat-btn:hover { background: var(--bg-3); color: var(--fg-1); }
  .cc-cat-btn.active { border-color: var(--info); background: rgba(96,165,250,0.14); color: var(--info); font-weight: 600; }

  /* 多作业并行监控胶囊栏 */
  .multi-job-bar {
    display: none; align-items: center; gap: 6px; padding: 6px 14px; overflow-x: auto;
    background: var(--bg-2); border-bottom: 1px solid var(--bd-2); flex-shrink: 0;
  }
  .multi-job-bar.show { display: flex; }
  .mj-chip {
    display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px;
    border: 1px solid var(--bd-1); background: var(--bg-1); color: var(--fg-2);
    font-size: 11px; cursor: pointer; white-space: nowrap; flex-shrink: 0;
  }
  .mj-chip:hover { border-color: var(--info); color: var(--fg-1); }
  .mj-chip.active { border-color: var(--ok); background: rgba(52,211,153,0.12); color: var(--fg-1); font-weight: 600; }

  /* 排队队列条 */
  .queue-bar {
    display: none; max-width: 780px; margin: 0 auto 6px; padding: 6px 10px;
    border-radius: 10px; background: var(--bg-2); border: 1px dashed rgba(96,165,250,0.45);
    font-size: 11.5px;
  }
  .queue-bar.show { display: block; }
  .queue-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; color: var(--info); font-weight: 600; font-size: 11px; }
  .queue-item {
    display: flex; align-items: center; gap: 7px; padding: 3px 0; border-top: 1px solid var(--bd-2);
  }
  .queue-text { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--fg-1); }
  .queue-del { border: none; background: transparent; color: var(--fg-3); cursor: pointer; font-size: 11px; padding: 1px 5px; }
  .queue-del:hover { color: var(--err); }

  /* Worktree 开关与排队按钮 */
  .wt-label {
    display: none; align-items: center; gap: 4px; font-size: 11px; color: var(--fg-2);
    padding: 2px 7px; border-radius: 8px; background: var(--bg-3); border: 1px solid var(--bd-1); cursor: pointer;
  }
  .wt-label.show { display: inline-flex; }
  .wt-label input { margin: 0; accent-color: var(--ok); }
  .send-btn.queue {
    background: rgba(96,165,250,0.16); color: var(--info); border: 1px solid rgba(96,165,250,0.4);
    font-size: 11px; font-weight: 600; padding: 0 10px;
  }

  /* 改动文件速览与复核菜单 */
  .files-card {
    border: 1px solid var(--bd-1); border-radius: 9px; background: var(--bg-2); padding: 7px 10px; font-size: 11.5px;
  }
  .files-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .files-pills { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .diff-box {
    margin-top: 7px; padding: 7px 9px; border-radius: 7px; background: var(--bg-1);
    border: 1px solid var(--bd-2); font-family: var(--mono); font-size: 10.5px;
    white-space: pre-wrap; max-height: 220px; overflow-y: auto; color: var(--fg-2);
  }
  .review-menu {
    display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap;
    background: var(--bg-2); border: 1px solid var(--bd-1); border-radius: 7px; padding: 2px 5px;
  }
  .foot-review { color: var(--ok); }
  .watchdog-banner {
    border: 1px solid rgba(245,158,11,0.5); background: rgba(245,158,11,0.12);
    color: var(--warn); border-radius: 9px; padding: 7px 10px; font-size: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  }

  /* 高级选项折叠栏与积分图表 */
  .cc-adv-details {
    border: 1px solid var(--bd-1); border-radius: 12px; background: var(--bg-2); overflow: hidden;
  }
  .cc-adv-summary {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 12px 15px; cursor: pointer; font-weight: 600; font-size: 13px; color: var(--fg-1);
    user-select: none; list-style: none;
  }
  .cc-adv-summary::-webkit-details-marker { display: none; }
  .cc-adv-summary:hover { background: var(--bg-3); }
  .cc-adv-body { padding: 4px 15px 15px; border-top: 1px solid var(--bd-2); display: flex; flex-direction: column; gap: 12px; }
  .cc-adv-sec-title { font-size: 12px; font-weight: 600; color: var(--info); margin: 6px 0 4px; }

  .cc-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 9px; }
  .cc-kpi {
    background: var(--bg-1); border: 1px solid var(--bd-1); border-radius: 10px; padding: 10px 12px;
  }
  .cc-kpi-label { font-size: 11px; color: var(--fg-3); }
  .cc-kpi-val { font-size: 18px; font-weight: 700; color: var(--fg-1); font-family: var(--mono); margin-top: 3px; }
  .cc-kpi-sub { font-size: 10.5px; color: var(--fg-2); margin-top: 2px; }
  .cc-bar-list { display: flex; flex-direction: column; gap: 7px; }
  .cc-bar-row { display: flex; flex-direction: column; gap: 3px; font-size: 11.5px; }
  .cc-bar-top { display: flex; justify-content: space-between; gap: 8px; }
  .cc-bar-track { height: 7px; border-radius: 999px; background: var(--bg-1); overflow: hidden; border: 1px solid var(--bd-2); }
  .cc-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #3b82f6, #10b981); }
  .cc-svg-chart { width: 100%; height: 150px; display: block; }
  .cc-prof-item {
    border: 1px solid var(--bd-2); border-radius: 9px; background: var(--bg-1); padding: 9px 11px;
    display: flex; flex-direction: column; gap: 4px;
  }
  .cc-prof-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
</style>
</head>
<body>
<div class="app">
  <div id="drawerBackdrop" class="drawer-backdrop"></div>
  <aside id="drawer" class="drawer">
    <div class="drawer-head">
      <span>CodeBuddy 对话列表</span>
      <button id="btnDrawerClose" class="icon-btn" type="button">✕</button>
    </div>
    <div class="drawer-search">
      <input id="searchInput" type="text" placeholder="搜索历史对话 / 目录 / ID…" />
    </div>
    <div class="drawer-body">
      <div class="sec-title">实时与近期作业</div>
      <div id="jobList"></div>
      <div class="sec-title">全部历史对话</div>
      <div id="sessionList"></div>
    </div>
  </aside>

  <div class="stage">
    <header class="topbar">
      <button id="btnDrawer" class="icon-btn" type="button" title="历史对话列表">☰</button>
      <div class="top-info">
        <div class="top-row">
          <span id="topDot" class="dot dot-idle"></span>
          <span id="topTitle" class="top-title">正在连接 CodeBuddy…</span>
        </div>
        <div id="topSub" class="top-sub"></div>
      </div>
      <span id="topCredits" class="top-credits"></span>
      <button id="btnJumpRunning" class="btn-live" type="button" style="display:none">看运行中</button>
      <button id="btnNewChat" class="icon-btn" type="button" title="开始新对话">＋ 新对话</button>
      <button id="btnConsole" class="icon-btn btn-console" type="button" title="打开可视化中控调试面板（登录 / 个性化设置 / 版本升级）">
        <span id="consoleAuthDot" class="dot dot-sm dot-idle"></span>
        <span id="btnConsoleLabel">⚙ 中控</span>
        <span id="consoleUpdDot" class="upd-dot" title="发现可用新版本"></span>
      </button>
    </header>

    <div id="errorBanner" class="error-banner"></div>
    <div id="multiJobBar" class="multi-job-bar"></div>

    <main id="chatScroll" class="chat-scroll">
      <div id="chatInner" class="chat-inner"></div>
    </main>

    <main id="consoleView" class="console-scroll" style="display:none"></main>

    <footer id="composerDock" class="composer-dock">
      <div id="queueBar" class="queue-bar"></div>
      <div class="composer-card">
        <textarea id="composerInput" rows="1" placeholder="今天帮你做些什么？直接给 CodeBuddy 发指令…"></textarea>
        <div class="composer-bar">
          <div class="bar-left">
            <select id="selectProfile" class="ctl-select" title="场景预设（可在中控高级选项自定义）">
              <option value="">自由配置</option>
            </select>
            <select id="selectPerm" class="ctl-select" title="权限模式">
              <option value="bypassPermissions">允许完全访问</option>
              <option value="acceptEdits">自动批准编辑</option>
              <option value="plan">仅规划只读</option>
              <option value="auto">智能审查</option>
              <option value="default">CLI 默认</option>
            </select>
            <select id="selectWorkDir" class="ctl-select" title="工作区目录"></select>
            <label id="wtWrap" class="wt-label" title="在独立 Git Worktree 隔离分支中试改，不弄脏主工作区">
              <input id="chkWorktree" type="checkbox" />
              <span>🌿 隔离分支</span>
            </label>
          </div>
          <div class="bar-right">
            <select id="selectModel" class="ctl-select" title="模型"></select>
            <select id="selectEffort" class="ctl-select" title="思考强度">
              <option value="minimal">⚡ 极速</option>
              <option value="low">⚡ 快速</option>
              <option value="medium">⚖ 均衡</option>
              <option value="high">🧠 高强度</option>
              <option value="xhigh">🚀 超高强度</option>
              <option value="max">🔥 最大思考</option>
            </select>
            <button id="btnQueue" class="send-btn queue" type="button" style="display:none" title="不打断当前执行，排入下一条自动接力">⏳ 排队</button>
            <button id="btnStopMini" class="send-btn stop" type="button" style="display:none" title="仅停止当前作业">■</button>
            <button id="btnSubmit" class="send-btn" type="button" disabled>↑</button>
          </div>
        </div>
      </div>
    </footer>
  </div>
</div>
<div id="toast" class="toast"></div>
<script>${jsCode}</script>
</body>
</html>`;

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, html, 'utf8');
console.log(`Built ${outFile} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KiB)`);
