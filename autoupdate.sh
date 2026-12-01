#!/bin/bash
# Updates the dependencies of every package to the latest versions, reinstalls them and checks
# that the project still builds and passes its tests. Used by .github/workflows/autoupdate.yml.
set -e

if [[ -t 1 ]]; then
  BOLD='\033[1m'
  CYAN='\033[0;36m'
  YELLOW='\033[1;33m'
  RESET='\033[0m'
else
  BOLD= CYAN= YELLOW= RESET=
fi

STEP=0
step() { STEP=$((STEP + 1)); echo -e "${CYAN}[Step ${STEP}]${RESET} ${*}"; }
section() { echo -e "\n${BOLD}══ ${*} ══${RESET}"; }
run() { echo -e "${YELLOW}  →${RESET} $*"; "$@"; }

# updates one package: newest versions, clean install
update() {
  step "Updating dependencies (ncu -u)..."
  run ncu -u --dep prod,dev,peer,optional
  step "Removing node_modules and package-lock.json..."
  run rm -rf node_modules package-lock.json
  step "Installing dependencies (npm i)..."
  run npm i
}

section "Root package"
update

section "ai-lib (embedding sidecar)"
(
  cd ai-lib
  update
  step "Building the sidecar..."
  run npm run build:arm64
)

section "UI (static/ui)"
(
  cd static/ui
  update
  step "Running knip..."
  run npm run knip
  step "Building the UI..."
  run npm run build
)

section "Checks"
step "Format, lint, build, knip and tests..."
run npm run format
run npm run check

step "Staging the package files..."
run git add package.json package-lock.json ai-lib/package.json ai-lib/package-lock.json \
  static/ui/package.json static/ui/package-lock.json
echo -e "\n${BOLD}Done.${RESET}\n"
