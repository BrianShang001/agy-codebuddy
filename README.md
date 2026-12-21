<p align="center">
  <img src="./assets/logo.png" alt="agy-codebuddy logo" width="128" height="128" />
</p>

<h1 align="center">agy-codebuddy · CodeBuddy Workbench for Antigravity</h1>

<p align="center">
  <a href="./README_EN.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Antigravity-Plugin%20%26%20MCP%20App-3B82F6?style=flat-square" alt="Antigravity Plugin" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-10B981?style=flat-square" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/Runtime%20Deps-Zero-6366F1?style=flat-square" alt="Zero Runtime Deps" />
  <img src="https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square" alt="MIT License" />
</p>

> **大脑规划（Antigravity / Gemini 4）× 高性价比执行（腾讯 CodeBuddy CLI）** 的开源双向编排通道——**支持直接消耗 WorkBuddy / CodeBuddy 账号互通积分**，让 Antigravity 精准、可控、省积分地向 CodeBuddy CLI 派发与验收任务；并在右侧辅助栏提供 **WorkBuddy 风格监工与介入工作台、可视化中控调试台（免终端一键登录 / 积分账本 / 默认开箱即用 + 高级选项栏 / 异步一键升级与可选自动热更新 / 免跳 GitHub 快速反馈）**，以及 **1:1 复刻 CLI 的终端实时监视与接管工具 `cb-watch`**。
>
> 💡 **关于 WorkBuddy 积分**：本插件底层驱动腾讯官方 **CodeBuddy CLI**（`@tencent-ai/codebuddy-code`）。在 WorkBuddy 领取的赠送或套餐积分与 CodeBuddy 同账号互通，安装后登录同一账号即可直接消耗。

---

## 核心特性

### 1. 反重力总控 → CodeBuddy CLI 执行主通道（`codebuddy_run`）
* **结构化执行回执（Execution Receipt）**：每次派单完成自动附带改动文件列表、`git diff --stat` 摘要、耗时与官方真实积分，让 Antigravity 无需翻读长日志即可精准验收并决策下一步；支持透传 `--json-schema` 获取严格结构化输出。
* **场景预设（`profile`）与隔离分支（`worktree`）**：内置 `readonly-audit` / `fast-fix` / `deep-build` 预设（支持在中控高级选项自由增删），并支持 `worktree: true` 在独立 Git Worktree 中并行试改，不弄脏主工作区。
* **总控护栏自动生效**：中控高级选项中配置的 **最大轮数（`--max-turns`）**、**空转/连续报错看门狗** 与 **细粒度危险命令黑名单（`--disallowedTools`）** 会自动约束 Antigravity 派出的每一次任务；**单任务不设积分上限**（写死不触发积分熔断，避免任务执行中被误中断）。

### 2. 原生右侧栏监工与介入工作台（`codebuddy_monitor`）
基于 Antigravity 原生 [MCP Apps](https://antigravity.google/docs/mcp-apps)（SEP-1865 `ui://` + `aux_pane` / `global` 入口），**零本地 HTTP 端口、零额外窗口、自动跟随浅色/深色主题**：
* **多作业并行胶囊 & 实时对话流**：并行派发多个任务时顶部自动显示状态胶囊一键切换；思考与工具调用折叠呈现；支持按需开启 `--include-partial-messages` 逐字流式输出；正文支持 Markdown 表格、代码复制与可点击的蓝色本地路径胶囊。
* **运行中「⏳ 排队接力」与「中断并干预」**：不想打断当前任务可点 **「⏳ 排队」** 自动入服务端队列、跑完无缝接力；发现跑偏可直接点 **「中断并干预」** 安全终止并在同一 `sessionId` 续发纠偏。
* **改动文件 Diff 速览 & 双向回流反重力**：任务完成自动汇总本轮触碰文件、一键查看 Git Diff（高级选项可开启二次确认回滚）；回复底部提供 **「📎 引用到反重力」** 与 **「⚡ 交反重力复核」**（全面审校 / 代码安全 / 逻辑核对模板），一键把成果回传左侧 Antigravity。
* **零 Token 轮询消耗**：全部 11 个内部拉流、队列、登录、配置、账本、体检、升级与反馈工具均声明 `visibility: ["app"]`，对宿主模型完全隐藏。

### 3. 可视化中控调试台（`codebuddy_console` / 顶栏 `⚙ 中控`）
坚持 **「开箱即用清爽默认 + 高级选项栏按需展开」**：
* **🔐 免终端一键登录 & 换号**：基于 CodeBuddy CLI 原生 `--acp` 认证流，支持微信扫码（国内版）、Google / GitHub（国际版）、企业私有域、iOA 四种官方渠道一键呼起浏览器授权（严格脱敏，绝不外泄 Token）。
* **🎛️ 派单偏好 & 🔧 高级选项折叠栏**：常用项（默认模型、429/过载 `--fallback-model` 自动回退、6 档 `--effort`、权限模式、独立新会话、安全删除护栏、逐字流式、UI 开关）即改即生效；底部默认收起的 **「🔧 高级选项」** 提供最大轮数、空转看门狗、危险命令黑名单、场景预设管理及 Worktree/Git 回滚等极客自由度。
* **📊 积分财务账本（Credit Analytics）**：纯 SVG 近 14 天每日积分柱状图、历史累计/今日/近 7 天消耗、平均缓存命中率，以及按项目目录与按模型的消耗分布排行。
* **⚙️ CLI 全局开关 & 子 MCP 管理**：可视化安全开关 `~/.codebuddy/settings.json` 与增删 `~/.codebuddy/mcp.json`。
* **🩺 体检、烟雾测试与异步一键升级**：内置环境自检、只读连通性测试、日志清理，以及 **后台异步 + 实时进度** 的 `agy-codebuddy` 插件（升级前自动备份）与 CodeBuddy CLI 一键升级；支持在「体检与升级」页开启可选的 **自动热更新** 开关，开启后后台定时静默检查并更新，UI 变更重开看板即热生效。
* **💬 免跳转快速反馈**：支持 Cloudflare Workers 免费中转（10 万次/天，内置 `scripts/feedback-worker.js`）、本机 `gh` 直投以及一键复制脱敏诊断包。

### 4. 官方真实积分透明账单
直接解析 CodeBuddy CLI `stream-json` 的 `turnUsage.total.credits` 与历史 `.jsonl` 的 `providerData.rawUsage.credit`（按 `messageId` 去重累加，非估算）：
* **每轮回复底部**：`共消耗 ◇ x.xx` + 输入/缓存/输出 Token + 模型名
* **顶部栏**：当前会话累计总积分徽章
* **历史会话列表**：每条会话直接标出总积分消耗

### 5. 终端 1:1 实时监视与原生接管（`cb-watch`）
喜欢命令行体验？在 Antigravity 右侧栏打开 **Terminal** 输入 `cb-watch`：
* 1:1 复刻 CodeBuddy CLI 终端对话视觉（`❯` 指令、`∴` 思考、`⏺ Tool(...)`、`⎿` 结果树、`●` 回复与底部动态 Spinner 状态条）；
* **按 `r` 键**：直接把当前会话无缝切入真正的原版交互式 `codebuddy --resume <sessionId>`，退出后自动返回 `cb-watch`；
* **按 `h` / `t` / `l` / `q`**：历史选择器、展开/折叠详情、切回实时、退出。

### 6. 实时日志落盘
所有派发作业自动落盘至 `~/.codebuddy/bridge-logs/`（按作业拆分 `.log` 中文可读日志 + `.jsonl` 结构化事件，外加全局滚动 `live.log`，自动轮转清理）。

---

## 环境要求

* **Node.js** `>= 20.0.0`
* **腾讯 CodeBuddy CLI**（与 WorkBuddy 同账号积分互通）：
  ```bash
  npm i -g @tencent-ai/codebuddy-code
  ```
  > 登录既可在终端运行 `codebuddy` 后执行 `/login`，也可安装本插件后直接在 Antigravity **「CodeBuddy 中控调试台」** 里一键浏览器扫码完成登录。
* **Google Antigravity**（桌面 App `v2.34.0+` 支持原生 MCP Apps 侧边栏；CLI / IDE 同样可作为标准文本 MCP Server 运行）

---

## 安装方式

### 方式一：直接发给 Antigravity Agent 自动安装（推荐）

无需手敲命令，直接把下面这句话复制发给你的 Antigravity：

```text
帮我安装 Antigravity 插件 https://github.com/BrianShang001/agy-codebuddy ：请克隆仓库并阅读 README，检查补齐 Node.js >= 20 与 @tencent-ai/codebuddy-code 依赖，运行对应系统的安装脚本（Windows 用 scripts/install.ps1，macOS/Linux 用 scripts/install.sh），最后执行环境体检并告诉我如何打开中控台登录。
```

### 方式二：手动克隆并运行安装脚本

**Windows（PowerShell）**：
```powershell
git clone https://github.com/BrianShang001/agy-codebuddy.git
cd agy-codebuddy
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
# 如已安装 PowerShell 7，也可执行：pwsh -File .\scripts\install.ps1
```

**macOS / Linux**：
```bash
git clone https://github.com/BrianShang001/agy-codebuddy.git
cd agy-codebuddy
bash ./scripts/install.sh
```

> 安装脚本会将插件安装至 `~/.gemini/config/plugins/agy-codebuddy`（仓库已自带预编译的 `ui/monitor.bundle.html`，**无需 `npm install`** 开箱即用），并自动注册 `cb-watch` 全局命令及运行环境体检 `doctor.mjs`。

### 方式三：作为独立 MCP Server 挂载
如不想以 Plugin 形式安装，可直接向 `~/.gemini/config/mcp_config.json` 添加：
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
> 建议保留 `"timeoutSeconds": -1` 关闭 Antigravity 默认 3 分钟工具超时，避免长耗时任务被客户端截断。

---

## 快速上手

1. 安装完成后，打开 Antigravity **Customizations > Installed**，确认 **CodeBuddy Workbench** 已启用；
2. 点击右侧辅助栏 **`+`**（或 `⋯ > Plugins`）：
   * 打开 **「CodeBuddy 中控调试台」** 完成登录、默认模型/安全开关配置、连通性测试与版本检查；
   * 打开 **「CodeBuddy 实时看板」** 直接对话、围观派单任务或中途干预；
3. 也可以直接对 Antigravity 说：
   * 「打开 CodeBuddy 中控调试台」
   * 「打开 CodeBuddy 实时看板」
   * 「让 CodeBuddy 以只读模式帮我 review 当前项目结构」
4. 如需终端视角，在右侧栏打开 **Terminal** 执行 `cb-watch`（或 `cb-watch -r` 直接进入最新会话的原生 CodeBuddy CLI 交互界面）。

---

## 暴露的 MCP 工具一览

| 类别 | 工具 | 说明 |
| --- | --- | --- |
| **执行与控制** | `codebuddy_run` / `codebuddy_status` / `codebuddy_cancel` | 派发任务（支持 `profile` / `worktree` / `json_schema` / `max_turns` / `disallowed_tools` 与结构化回执；单任务无积分上限）、查进度、取消作业 |
| **原生 UI 入口** | `codebuddy_monitor` / `codebuddy_console` | 分别直达 Antigravity 右侧栏 (`aux_pane`) 或全屏 (`global`) 的「实时看板」与「中控调试台」 |
| **App 内部（隐藏）** | `codebuddy_ui_snapshot` / `codebuddy_ui_feed` / `codebuddy_ui_send` / `codebuddy_ui_queue` / `codebuddy_ui_git` / `codebuddy_ui_analytics` / `codebuddy_ui_auth` / `codebuddy_ui_settings` / `codebuddy_ui_debug` / `codebuddy_ui_update` / `codebuddy_ui_feedback` | `visibility: ["app"]`，仅供面板拉流、排队、Diff/回滚、账本、登录、配置、体检、异步升级与快速反馈，对宿主模型不可见（0 Token 占用） |
| **会话管理** | `codebuddy_sessions` / `codebuddy_session_history` / `codebuddy_session_delete` | 列出、读取、删除 CodeBuddy 历史会话 |
| **工作区与自检** | `codebuddy_workspaces` / `codebuddy_workspace_create` / `codebuddy_models` / `codebuddy_info` | 管理工作区、列出可用模型、自检 CLI 与日志状态 |
| **子 MCP 管理** | `codebuddy_mcp_list` / `codebuddy_mcp_add` / `codebuddy_mcp_remove` | 管理 CodeBuddy 自身挂载的 `~/.codebuddy/mcp.json` |

---

## 环境变量说明

> 面板中修改的个性化偏好保存在 `~/.codebuddy/agy-workbench-settings.json` 并优先生效；以下环境变量可作为初始默认值或无界面模式配置。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CB_CLI_PATH` | 自动探测 | 手动指定 `@tencent-ai/codebuddy-code/dist/codebuddy.js` 路径 |
| `CB_FULL_WORKDIR` | 当前目录 / `$HOME` | 未传 `work_dir` 时的默认工作目录 |
| `CB_FULL_MODEL` | `deepseek-v4.1-flash` | 初始默认模型 ID |
| `CB_FULL_EFFORT` | `high` | 初始默认思考强度（`minimal` / `low` / `medium` / `high` / `xhigh` / `max`） |
| `CB_FULL_WAIT_MS` | `180000` | `codebuddy_run` 同步等待上限（毫秒），超时自动转后台返回 `jobId` |
| `CB_FULL_MAX_MS` | `3600000` | 单个作业最大存活时间（毫秒，默认 1 小时） |
| `CB_FULL_LOG_DIR` | `~/.codebuddy/bridge-logs` | 实时日志与状态索引落盘目录 |

---

## 安全提示

* `codebuddy_run` 默认使用 `permission_mode: "bypassPermissions"` 以便无人值守执行。对于代码审查或只读调研场景，建议传入 `allowed_tools: "Read,Glob,Grep"`、在面板底部切换为 **「仅规划只读」**，或在中控调试台开启 **「高危删除安全护栏」**（`CODEBUDDY_SAFE_DELETE_ENABLED=1`）。
* 如在任务运行期间点击右侧栏 **「中断并干预」**，若左侧 Antigravity 主对话此刻正在同步阻塞等待该次 `codebuddy_run`，主对话会收到「已取消」返回，随后右侧栏会接手沿用同一 `sessionId` 继续执行你的纠偏指令。
* 一键登录过程中凭证由官方 CodeBuddy CLI 直接持久化至 `~/.codebuddy/local_storage`，面板后端与日志系统严格脱敏，不记录任何 Token。

---

## 二次开发（修改 UI）

```bash
npm install
npm run build:ui   # 将 ui-src/monitor.js + console.js 打包为单文件 ui/monitor.bundle.html
npm run check      # 校验脚本语法
npm run doctor     # 运行环境体检
```

修改 `ui/monitor.bundle.html` 后，关闭并重新打开 Antigravity 右侧看板标签页即可热加载生效。

---

## License

[MIT](./LICENSE)
