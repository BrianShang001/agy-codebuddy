#!/usr/bin/env node
/**
 * agy-codebuddy environment doctor
 * Zero-dependency diagnostic script for Windows / macOS / Linux.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOME = os.homedir();
const CB_ROOT = path.join(HOME, '.codebuddy');
const CRED_FILE = path.join(CB_ROOT, '.credentials.json');
const UI_BUNDLE = path.join(ROOT, 'ui', 'monitor.bundle.html');
const MCP_SCRIPT = path.join(ROOT, 'bin', 'codebuddy-mcp.mjs');
const WATCH_SCRIPT = path.join(ROOT, 'bin', 'cb-watch.mjs');

let failed = 0;
function ok(label, detail = '') {
  console.log(`  [OK]   ${label}${detail ? ' — ' + detail : ''}`);
}
function warn(label, detail = '') {
  console.log(`  [WARN] ${label}${detail ? ' — ' + detail : ''}`);
}
function fail(label, detail = '') {
  failed++;
  console.log(`  [FAIL] ${label}${detail ? ' — ' + detail : ''}`);
}

console.log('\nagy-codebuddy doctor\n' + '='.repeat(48));

// 1. Node version
const major = Number(process.versions.node.split('.')[0]);
if (major >= 20) ok('Node.js', `v${process.versions.node}`);
else fail('Node.js', `v${process.versions.node} (requires >= 20.0.0)`);

// 2. Plugin files
for (const [name, p] of [
  ['plugin.json', path.join(ROOT, 'plugin.json')],
  ['mcp_config.json', path.join(ROOT, 'mcp_config.json')],
  ['assets/logo.png', path.join(ROOT, 'assets', 'logo.png')],
  ['bin/codebuddy-mcp.mjs', MCP_SCRIPT],
  ['bin/cb-watch.mjs', WATCH_SCRIPT],
  ['ui/monitor.bundle.html', UI_BUNDLE],
]) {
  if (existsSync(p)) {
    const kb = (statSync(p).size / 1024).toFixed(1);
    ok(name, `${kb} KiB`);
  } else {
    fail(name, `Missing: ${p}`);
  }
}

// 3. CodeBuddy CLI detection
let cliPath = (process.env.CB_CLI_PATH || '').trim();
if (!cliPath || !existsSync(cliPath)) {
  const candidates = [
    path.join(HOME, 'AppData/Roaming/npm/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js'),
    path.join(HOME, 'AppData/Roaming/npm/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy-headless.js'),
    '/usr/local/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
    '/opt/homebrew/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
    '/usr/lib/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy.js',
  ];
  cliPath = candidates.find((p) => existsSync(p)) || '';
  if (!cliPath) {
    try {
      const npmRoot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
        encoding: 'utf8',
        timeout: 8000,
        windowsHide: true,
        shell: process.platform === 'win32',
      }).trim();
      const full = path.join(npmRoot, '@tencent-ai/codebuddy-code', 'dist', 'codebuddy.js');
      if (existsSync(full)) cliPath = full;
    } catch {}
  }
}

if (cliPath) {
  let ver = 'unknown';
  try {
    ver = execFileSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
  } catch {}
  ok('CodeBuddy CLI', `v${ver} (${cliPath})`);
} else {
  fail('CodeBuddy CLI', 'Not found. Install via: npm i -g @tencent-ai/codebuddy-code');
}

// 4. Local CodeBuddy config / state directory check
if (existsSync(CRED_FILE)) {
  ok('CodeBuddy Auth', `Found ${CRED_FILE}`);
} else if (existsSync(CB_ROOT)) {
  ok('CodeBuddy Home', `Found ${CB_ROOT} (auth may be stored in OS keyring; run "codebuddy" -> /login if unauthenticated)`);
} else {
  warn('CodeBuddy Home', `No ${CB_ROOT} detected yet. Run "codebuddy" once and execute /login to sign in.`);
}

// 5. Antigravity plugin install location
const installedDir = path.join(HOME, '.gemini', 'config', 'plugins', 'agy-codebuddy');
if (existsSync(path.join(installedDir, 'plugin.json'))) {
  ok('Antigravity Plugin', `Installed at ${installedDir}`);
} else {
  warn('Antigravity Plugin', `Not yet copied to ${installedDir} (run scripts/install.ps1 on Windows or scripts/install.sh on macOS/Linux)`);
}

console.log('='.repeat(48));
console.log(failed === 0 ? 'All required checks passed.\n' : `${failed} check(s) failed.\n`);
process.exit(failed === 0 ? 0 : 1);
