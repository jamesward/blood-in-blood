#!/bin/sh
# Puts the demo page in $1 (default work/site), from site/, examples/ and what ./build.sh built.
set -eu
cd "$(dirname "$0")"
out=${1:-work/site}
rm -rf "$out"; mkdir -p "$out/examples"
cp site/* "$out/"
cp js/inblood.mjs js/worker.mjs work/inblood.wasm work/library.pack work/stain.wasm work/verify.blood "$out/"
cp examples/*.blood "$out/examples/"
