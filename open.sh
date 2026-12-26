#!/bin/sh
# Opens what inblood needs of the compiler in $1 and other packages can't reach. Changes nothing else, but
# that a trace has a question to the host whole.
set -eu
open() { grep -q "^\(pub\|priv\) fn $2(" "$1" || { echo "$1 has no $2" >&2; exit 1; }; sed -i "s/^priv fn $2(/pub fn $2(/" "$1"; }
cd "$1/compiler"
open eval/interp.blood eval_run_traced
open eval/interp.blood eval_callees
open drive/qv2/capture.blood qv2_import_text
grep -q 'u{1}ask' eval/trace.blood || sed -i '/^priv fn trace_str_val(/a\    if s.starts_with("\\u{1}ask ") { return s.clone() }' eval/trace.blood
grep -q 'u{1}ask' eval/trace.blood
