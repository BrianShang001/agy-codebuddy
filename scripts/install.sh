#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/agy-codebuddy"

echo "Installing agy-codebuddy into: ${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"

for item in plugin.json mcp_config.json package.json README.md README_EN.md LICENSE assets bin ui skills scripts; do
  if [ -e "${REPO_ROOT}/${item}" ]; then
    cp -R "${REPO_ROOT}/${item}" "${TARGET_DIR}/"
  fi
done

chmod +x "${TARGET_DIR}/bin/codebuddy-mcp.mjs" "${TARGET_DIR}/bin/cb-watch.mjs" "${TARGET_DIR}/scripts/doctor.mjs"

# Optional global symlink for cb-watch if /usr/local/bin or ~/.local/bin is writable
if [ -d "${HOME}/.local/bin" ]; then
  ln -sf "${TARGET_DIR}/bin/cb-watch.mjs" "${HOME}/.local/bin/cb-watch"
  echo "Linked cb-watch -> ${HOME}/.local/bin/cb-watch"
elif [ -w "/usr/local/bin" ]; then
  ln -sf "${TARGET_DIR}/bin/cb-watch.mjs" "/usr/local/bin/cb-watch"
  echo "Linked cb-watch -> /usr/local/bin/cb-watch"
fi

node "${TARGET_DIR}/scripts/doctor.mjs" || true
echo ""
echo "Done! Open Antigravity -> Customizations -> Installed to verify 'CodeBuddy Workbench', then open '+' -> 'CodeBuddy 实时看板' or 'CodeBuddy 中控调试台'."
