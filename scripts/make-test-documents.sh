#!/usr/bin/env bash
# Renders the test documents (test/fixtures/documents) from their SVG sources:
#   invoice.png / invoice.jpg   a clean page (PNG and JPEG)
#   invoice-scan.jpg            the same page as a rough scan: skewed 2.2 degrees, blurred, noisy, grey paper
#   contract.jpg                another document, to check that unrelated pages do not match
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
echo "make-test-documents: done"
