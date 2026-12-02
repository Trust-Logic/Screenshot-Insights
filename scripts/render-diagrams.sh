#!/bin/bash
# Renders the diagrams of the documentation into SVG (used by README.md) and PNG:
#   docs/uml/*.puml      PlantUML  ->  docs/uml/*.svg, docs/uml/*.png
#   docs/architecture.dot Graphviz ->  docs/architecture.svg, docs/architecture.png
# Needs `plantuml` and `dot` (brew install plantuml graphviz). The output is the same for the same
# source, so an unchanged diagram gives no diff. Without the tools it only warns and exits 0, so a
# machine without them can still commit (the images are then not refreshed).
set -e
cd "$(dirname "$0")/.."

for tool in plantuml dot; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "render-diagrams: '$tool' is not installed, the diagram images were NOT refreshed" >&2
    exit 0
  fi
done

plantuml -tsvg docs/uml/*.puml
plantuml -tpng docs/uml/*.puml
dot -Tsvg docs/architecture.dot -o docs/architecture.svg
dot -Tpng -Gdpi=96 docs/architecture.dot -o docs/architecture.png
echo "render-diagrams: the diagram images are up to date"
