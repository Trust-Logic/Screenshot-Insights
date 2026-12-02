#!/usr/bin/env bash
# Renders the test documents (test/fixtures/documents) from their SVG sources:
#   invoice.png / invoice.jpg   a clean page (PNG and JPEG)
#   invoice-scan.jpg            the same page as a rough scan: skewed 2.2 degrees, blurred, noisy, grey paper
#   contract.jpg                another document, to check that unrelated pages do not match
#   *.pdf                       the same pages as PDF files (vector text, a scan, two pages, seven pages)
# Needs rsvg-convert and ffmpeg. The images are committed, so this runs only to change a document.
set -euo pipefail
cd "$(dirname "$0")/../test/fixtures/documents"
for tool in rsvg-convert ffmpeg; do
  command -v "$tool" >/dev/null || { echo "make-test-documents: $tool is not installed" >&2; exit 1; }
done
rsvg-convert invoice.svg -o invoice.png
ffmpeg -y -v error -i invoice.png -q:v 3 invoice.jpg
ffmpeg -y -v error -i invoice.png \
  -vf "rotate=2.2*PI/180:fillcolor=0xdddddd:ow=iw:oh=ih,gblur=sigma=1.3,noise=alls=18:allf=t,eq=contrast=0.85:brightness=-0.06" \
  -q:v 12 invoice-scan.jpg
rsvg-convert contract.svg -o contract.png
ffmpeg -y -v error -i contract.png -q:v 3 contract.jpg
rm contract.png

# PDF: text made of vectors (invoice.pdf), the rough scan as the only content of the page, an image
# (invoice-scan.pdf), two pages (invoice and contract), and seven pages, each with its own word (only the first
# five are read)
rsvg-convert -f pdf invoice.svg -o invoice.pdf
cat > invoice-scan.svg <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1240" height="1754"><image xlink:href="invoice-scan.jpg" width="1240" height="1754"/></svg>
SVG
rsvg-convert -f pdf invoice-scan.svg -o invoice-scan.pdf
rm invoice-scan.svg
rsvg-convert -f pdf invoice.svg contract.svg -o two-pages.pdf
tmp="$(mktemp -d)"
pages=()
for word in Alpha Bravo Charlie Delta Echo Foxtrot Golf; do
  printf '<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1754"><rect width="1240" height="1754" fill="#fff"/><text x="100" y="300" font-family="Times New Roman, serif" font-size="64" fill="#111">Chapter %s begins here</text></svg>' "$word" > "$tmp/page$word.svg"
  pages+=("$tmp/page$word.svg")
done
rsvg-convert -f pdf "${pages[@]}" -o seven-pages.pdf
rm -rf "$tmp"
echo "make-test-documents: done"
