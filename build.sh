#!/bin/sh
# Builds into work/: `demo`, library.pack, verify.blood and, unless NO_WASM is set, inblood.wasm and stain.wasm. About 8 minutes.
# With NATIVE set, also `native`, for Linux: about 4 minutes more.
# Needs blood 0.0.27, git, python3 and 16 GB of memory, clang, and for WebAssembly wasm-ld 18.
set -eu
cd "$(dirname "$0")"; here=$PWD; mkdir -p work
# A clone of another release is no use.
[ "$(git -C work/blood describe --tags --exact-match 2>/dev/null)" = v0.0.27 ] || rm -rf work/blood
[ -d work/blood ] || git clone -q --depth 1 -b v0.0.27 https://github.com/anomalyco/blood work/blood
sh open.sh work/blood
# The compiler is no package that others can depend on, so these are built inside its workspace.
for p in inblood wasm demo jail native; do rm -rf "work/blood/apps/$p"; cp -r "$p" work/blood/apps/; done
cd work/blood
blood check inblood wasm demo
blood build --dev demo.main -o "$here/work/demo"
python3 "$here/pack.py" std "$here/work/std.pack"
"$here/work/demo" seal "$here/work/std.pack" "$here/work/library.pack"
# Blood's package `verify`, for models and properties, as the one file that a package has here.
(cd pkg/verify; for f in *.blood internal/*.blood; do case $f in package.blood | *_tests.blood) ;; *) cat "$f"; echo ;; esac; done) >"$here/work/verify.blood"
if [ -n "${NATIVE:-}" ]; then
    # Blood takes a program with this much of the compiler for the compiler, and won't link it. A library it does.
    blood build native --emit staticlib -o "$here/work/libnative.a"
    clang -O2 "$here/native/main.c" "$here/work/libnative.a" -lm -lpthread -ldl -o "$here/work/native"
fi
[ -z "${NO_WASM:-}" ] || exit 0
clang --target=wasm32-unknown-unknown -O2 -Wno-everything -fno-builtin -c "$here/wasm/stubs.c" -o "$here/work/stubs.o"
# The module's memory may grow to MEMORY MB, 2048 unless it's set, so that a program that needs more is wrong. The stack
# pointer is exported, so that js/inblood.mjs can start each run from where the first one started. The stack has 8 MB,
# as a native thread does: Blood's 1 MB ran out while checking a program with a task (issue 8). It's first in memory,
# so running out of it traps, and changes nothing.
printf '#!/bin/sh\nexec wasm-ld-18 "$@" --max-memory=%s --export=__stack_pointer -z stack-size=8388608 "%s/work/stubs.o"\n' "$((${MEMORY:-2048} << 20))" "$here" >"$here/work/ld.sh"; chmod +x "$here/work/ld.sh"
# The demo page's highlighter: bloodstain, its own package, since it needs none of the compiler. A store in BLOOD_DB
# belongs to one workspace, the compiler's, so stain has one of its own beside it.
(cd "$here/stain" && if [ -n "${BLOOD_DB:-}" ]; then export BLOOD_DB="$BLOOD_DB-stain"; fi && blood pkg fetch && BLOOD_WASM_LD=wasm-ld-18 blood build stain --target wasm32-unknown-unknown --emit cdylib -o "$here/work/stain.wasm")
BLOOD_WASM_LD="$here/work/ld.sh" blood build wasm --target wasm32-unknown-unknown --emit cdylib -o "$here/work/inblood.wasm"
