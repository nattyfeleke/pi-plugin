#!/usr/bin/env bash
# One command: install the pinned Pi (0.73.1) and register this repo's extension with it.
#   bash scripts/install.sh
# (Harbor runs do NOT need this: harbor_agent/routed_pi.py installs Pi 0.73.1 and the
#  extension inside each task container.)
set -euo pipefail
cd "$(dirname "$0")/.."
npm install -g @mariozechner/pi-coding-agent@0.73.1
REPO="$(pwd -W 2>/dev/null || pwd)"   # pwd -W gives a Windows path in Git Bash
pi install "$REPO"
# Pi 0.73.1 predates Gemini 3.5 Flash Lite and Claude Haiku 5.5: add them via Pi's models.json (the Harbor agent does the same in each container).
mkdir -p ~/.pi/agent
if [ ! -f ~/.pi/agent/models.json ]; then cp policy/pi-models.json ~/.pi/agent/models.json; echo "Added Gemini 3.5 Flash Lite and Claude Haiku 5.5 to ~/.pi/agent/models.json";
else echo "NOTE: ~/.pi/agent/models.json exists; merge policy/pi-models.json into it by hand to use Gemini 3.5 Flash Lite and Claude Haiku 5.5 locally."; fi
echo "Installed. Pi version: $(pi --version). Start pi and type /route to check the router is loaded."
