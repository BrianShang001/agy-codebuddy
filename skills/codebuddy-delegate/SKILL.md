---
name: codebuddy-delegate
description: >-
  Delegate coding, review, research, or writing tasks from Antigravity (planner &
  reviewer) to Tencent CodeBuddy CLI (cost-efficient executor) with
  structured execution receipts, profiles, worktree isolation, budget guards,
  live side-panel monitoring, and safe intervention. Use when the user asks to
  run a task on CodeBuddy, open the CodeBuddy workbench or control console, or
  inspect CodeBuddy sessions and credits.
---

# Orchestrating CodeBuddy from Antigravity

This plugin pairs **Antigravity's planning and review strength** with **CodeBuddy CLI's cost-efficient execution**. Follow these practices for tight control, high reliability, and low credit spend:

## 1. Open the Live Workbench Before Long Tasks

Before dispatching a multi-step or long-running task with `codebuddy_run`, call `codebuddy_monitor` once (with `{}`) so the side panel opens the **CodeBuddy 实时看板**. The user can watch live thinking, tool calls, parallel jobs, token/credit usage, queue follow-up prompts (`⏳ 排队`), inspect file diffs, or click **中断并干预** (Interrupt & Intervene) at any time.

## 2. Use Profiles, Worktrees, and Structured Receipts

- **Profiles (`profile`)**: Reuse named presets configured in the Control Console (`readonly-audit`, `fast-fix`, `deep-build`, or user-defined presets) so model, effort, permission mode, tool allowlist, and extra system rules stay consistent.
- **Session Hygiene**: Start each independent task, module, or chapter with `session: "new"` to avoid context snowballing; reuse a `sessionId` only for tight revision loops on the same task.
- **Worktree Isolation (`worktree: true`)**: When delegating risky refactors or parallel sub-tasks in a Git repo, pass `worktree: true` (or a branch name) so CodeBuddy works in an isolated git worktree without dirtying the active workspace.
- **Structured Output (`json_schema`) & Execution Receipts**: Pass `json_schema` when you need machine-validated JSON. Every completed `codebuddy_run` appends an `[Execution Receipt]` summarizing touched files, Git diff stat, duration, and exact credits so you can verify results quickly without reading raw logs.

## 3. Cost & Safety Guardrails

- Prefer fast, cost-efficient models (e.g. `deepseek-v4.1-flash`) with fallback configured in the Control Console (`--fallback-model`).
- For sensitive or bounded tasks, pass `max_turns`, `allowed_tools: "Read,Glob,Grep"`, or `disallowed_tools` (global guardrails configured in the Control Console's Advanced Options apply automatically to every `codebuddy_run`). Per-job credit limits are hardwired unlimited and do not trigger a credit circuit breaker.
- Check progress with `codebuddy_status` and cancel with `codebuddy_cancel` if a task stalls.

## 4. Visual Control Console (`codebuddy_console`)

When the user needs to sign in to CodeBuddy CLI, inspect the **Credit Analytics** dashboard, customize default settings or **Advanced Options** (max turns, stall watchdog, dangerous command blacklist, profiles, worktree/rollback toggles), manage child MCP servers, run a connectivity smoke test, toggle **Auto Hot-Update** or manually upgrade `agy-codebuddy` / CodeBuddy CLI, or send quick feedback, call `codebuddy_console` (with optional `tab: "auth" | "prefs" | "analytics" | "cli" | "debug" | "feedback"`).

## 5. Terminal Takeover (`cb-watch`)

If the user prefers a native CLI view in Antigravity's side-panel **Terminal**, tell them to run `cb-watch`. Pressing `r` inside `cb-watch` hands the terminal directly to interactive `codebuddy --resume <sessionId>`.
