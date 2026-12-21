<p align="center">
  <img src="./assets/logo.png" alt="agy-codebuddy logo" width="128" height="128" />
</p>

<h1 align="center">agy-codebuddy · CodeBuddy Workbench for Antigravity</h1>

<p align="center">
  <strong>English</strong> | <a href="./README.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%26%20MCP%20App-3B82F6?style=flat-square" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-10B981?style=flat-square" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/Runtime%20Deps-Zero-6366F1?style=flat-square" alt="Zero Runtime Deps" />
  <img src="https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square" alt="MIT License" />
</p>

An open-source **Google Antigravity Plugin & MCP App** that bridges **Tencent CodeBuddy CLI** (`@tencent-ai/codebuddy-code`) into Antigravity — letting you put shared **WorkBuddy / CodeBuddy account credits** to work with a WorkBuddy-style interactive chat workbench, a visual Control Console for browser sign-in, personalized toggles, diagnostics & one-click / optional auto hot-updates, exact official credit tracking, and 1:1 terminal takeover.

> 💡 **Using WorkBuddy credits?** Only CodeBuddy provides an official CLI (`@tencent-ai/codebuddy-code`), and it shares the same account credit pool as WorkBuddy—simply sign in with the same account to use your WorkBuddy credits.

---

## Key Features

- **Planner-to-Executor Orchestration (`codebuddy_run`)**: Pairs Antigravity's planning/review models with CodeBuddy CLI's cost-efficient execution. Supports named **Profiles** (`readonly-audit`, `fast-fix`, `deep-build`, or custom), **Git Worktree isolation** (`worktree: true`), **`--json-schema`**, **structured Execution Receipts** (touched files, git diff stat, duration, exact credits), and automatic global guardrails.
- **Native Side-Panel Glass-Box Workbench (`codebuddy_monitor`)**: Built on SEP-1865 MCP Apps (`ui://` + `aux_pane` & `global`) with automatic dark/light theming, parallel multi-job status bar, **Queue Follow-Up (`⏳`)** & **Interrupt & Intervene**, inline touched-files & Git Diff viewer (with optional confirmed rollback), collapsible thinking/tool steps, optional partial streaming, clickable local path pills, and one-click **"Attach to Antigravity"** / **"Send to Antigravity for Review"** handoff.
- **Visual Control Console (`codebuddy_console` / top-bar `⚙` toggle)**: Clean out-of-the-box defaults with an expandable **Advanced Options** drawer:
  - **In-Panel Browser Sign-In & Account Switch**: Native `--acp` auth flow (`internal` WeChat / `external` Google & GitHub / `selfhosted` / `iOA`) with zero token leakage.
  - **Preferences & Advanced Guardrails**: Default model, automatic `--fallback-model`, 6-level `--effort`, safe-delete guard, streaming toggle, plus expandable **Advanced Options** for **`--max-turns`**, **stall/error-loop watchdog**, **fine-grained `--disallowedTools` command blacklist**, **custom Profile editor**, and **Worktree / Git rollback toggles**. Per-job credit limits are hardwired unlimited (no automatic credit circuit breaker).
  - **Credit Analytics Dashboard (`📊`)**: Pure-SVG 14-day daily credit chart, cumulative/today/7-day KPIs, average cache-hit rate, and breakdowns by workspace & model.
  - **CodeBuddy CLI Global Switches & Child MCP Manager**: Toggle `~/.codebuddy/settings.json` flags safely and visually manage `~/.codebuddy/mcp.json`.
  - **Diagnostics, Smoke Test & Async One-Click Updates**: Built-in doctor, read-only connectivity smoke test, log cleanup, and background async updates with live progress for both `agy-codebuddy` (with auto-backup) and `@tencent-ai/codebuddy-code` — plus an optional **Auto Hot-Update** toggle for silent background checks and updates (UI changes take effect on reopening the panel).
  - **In-Panel Quick Feedback (`💬`)**: Zero-GitHub-login feedback via Cloudflare Workers (100k req/day; ready template at `scripts/feedback-worker.js`), local `gh` direct submission, or one-click sanitized diagnostic copy.
- **Full History Replay & Mid-Run Intervention**: Search and continue any historical CodeBuddy session from the drawer, or type a correction mid-run and click **Interrupt & Intervene** to safely cancel the drifting process and continue under the exact same `sessionId`.
- **Exact Official Credit & Token Tracking**: Parses live `turnUsage.total.credits` and persisted `providerData.rawUsage.credit` (deduplicated by `messageId`) to display per-turn, per-session, and cumulative credits alongside input/cache/output tokens.
- **Zero-Token UI Operations**: All 11 internal app-only tools use `visibility: ["app"]` so they remain completely hidden from the host LLM and burn zero conversation tokens.
- **Terminal Watcher & Native TUI Takeover (`cb-watch`)**: Run `cb-watch` inside Antigravity's side-panel Terminal for a 1:1 CLI conversation view, and press `r` to seamlessly jump into interactive `codebuddy --resume <sessionId>`.

---

## Prerequisites

- **Node.js** `>= 20.0.0`
- **Tencent CodeBuddy CLI** (shares account credits with WorkBuddy):
  ```bash
  npm i -g @tencent-ai/codebuddy-code
  ```
  > Sign in either by running `codebuddy` -> `/login`, or directly inside Antigravity's **CodeBuddy Control Console** after installing this plugin.
- **Google Antigravity** (Desktop App `v2.34.0+` for interactive MCP App views; Antigravity CLI & IDE run the same MCP tools in plain-text mode)

---

## Installation

### Option 1: Let Your Antigravity Agent Install It Automatically (Recommended)

Copy and paste the prompt below directly into Antigravity:

```text
Please install the Antigravity plugin https://github.com/BrianShang001/agy-codebuddy: clone the repo, read its README, ensure Node.js >= 20 and @tencent-ai/codebuddy-code are installed, run the OS install script (scripts/install.ps1 on Windows or scripts/install.sh on macOS/Linux), then run scripts/doctor.mjs to verify and show me how to sign in via the Control Console.
```

### Option 2: Manual Install Scripts (Prebuilt UI included — no `npm install` needed)

**Windows (PowerShell)**:
```powershell
git clone https://github.com/BrianShang001/agy-codebuddy.git
cd agy-codebuddy
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
# Or with PowerShell 7+: pwsh -File .\scripts\install.ps1
```

**macOS / Linux**:
```bash
git clone https://github.com/BrianShang001/agy-codebuddy.git
cd agy-codebuddy
bash ./scripts/install.sh
```

### Option 3: Standalone MCP Server
Add to `~/.gemini/config/mcp_config.json`:
```json
{
  "mcpServers": {
    "codebuddy": {
      "command": "node",
      "args": ["/path/to/agy-codebuddy/bin/codebuddy-mcp.mjs"],
      "env": {
        "CB_FULL_WAIT_MS": "180000",
        "CB_FULL_MAX_MS": "3600000"
      },
      "timeoutSeconds": -1
    }
  }
}
```

---

## MCP Tools Overview

| Category | Tools | Purpose |
| --- | --- | --- |
| **Execution** | `codebuddy_run` / `codebuddy_status` / `codebuddy_cancel` | Dispatch tasks (inheriting Control Console defaults), poll status, cancel jobs |
| **Native UI Views** | `codebuddy_monitor` / `codebuddy_console` | Open Live Workbench or Control Console in `aux_pane` / `global` |
| **App-Only (Hidden)** | `codebuddy_ui_snapshot` / `codebuddy_ui_feed` / `codebuddy_ui_send` / `codebuddy_ui_queue` / `codebuddy_ui_git` / `codebuddy_ui_analytics` / `codebuddy_ui_auth` / `codebuddy_ui_settings` / `codebuddy_ui_debug` / `codebuddy_ui_update` / `codebuddy_ui_feedback` | `visibility: ["app"]` internal endpoints (0 model tokens) |
| **Sessions** | `codebuddy_sessions` / `codebuddy_session_history` / `codebuddy_session_delete` | List, read, and delete CodeBuddy sessions |
| **Workspaces & Info** | `codebuddy_workspaces` / `codebuddy_workspace_create` / `codebuddy_models` / `codebuddy_info` | Manage workspaces, inspect models and CLI/log health |
| **Child MCPs** | `codebuddy_mcp_list` / `codebuddy_mcp_add` / `codebuddy_mcp_remove` | Manage CodeBuddy's `~/.codebuddy/mcp.json` |

---

## Development

```bash
npm install
npm run build:ui   # Bundle ui-src/monitor.js + console.js -> ui/monitor.bundle.html
npm run check      # Syntax check server, watcher, and doctor scripts
npm run doctor     # Run environment diagnostics
```

---

## License

[MIT](./LICENSE)
