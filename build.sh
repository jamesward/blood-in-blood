#!/bin/sh
# Builds into work/: `demo`, library.pack and, unless NO_WASM is set, inblood.wasm. About 8 minutes.
# Needs blood 0.0.24, git, python3 and 16 GB of memory, and for WebAssembly clang and wasm-ld 18.
set -eu
cd "$(dirname "$0")"; here=$PWD; mkdir -p work
[ -d work/blood ] || git clone -q --depth 1 -b v0.0.24 https://github.com/anomalyco/blood work/blood
sh open.sh work/blood
# The compiler is no package that others can depend on, so these are built inside its workspace.
for p in inblood wasm demo; do rm -rf "work/blood/apps/$p"; cp -r "$p" work/blood/apps/; done
cd work/blood
blood check inblood wasm demo
blood build --dev demo.main -o "$here/work/demo"
python3 "$here/pack.py" std "$here/work/std.pack"
"$here/work/demo" seal "$here/work/std.pack" "$here/work/library.pack"
[ -z "${NO_WASM:-}" ] || exit 0
clang --target=wasm32-unknown-unknown -O2 -Wno-everything -fno-builtin -c "$here/wasm/stubs.c" -o "$here/work/stubs.o"
printf '#!/bin/sh\nexec wasm-ld-18 "$@" "%s/work/stubs.o"\n' "$here" >"$here/work/ld.sh"; chmod +x "$here/work/ld.sh"
BLOOD_WASM_LD="$here/work/ld.sh" blood build wasm --target wasm32-unknown-unknown --emit cdylib -o "$here/work/inblood.wasm"
