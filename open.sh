#!/bin/sh
# Opens what inblood needs of the compiler in $1 and other packages can't reach. Changes nothing else, but
# that a trace has a question to the host whole, as a string or as a span of one.
set -eu
open() { grep -q "^\(pub\|priv\) fn $2(" "$1" || { echo "$1 has no $2" >&2; exit 1; }; sed -i "s/^priv fn $2(/pub fn $2(/" "$1"; }
cd "$1/compiler"
open eval/interp.blood eval_run_traced_seeded
open runner/selected_test_exec.blood vm_test_error_name
open eval/interp.blood eval_callees
open drive/qv2/capture.blood qv2_import_text
open eval/value/str.blood heap_str_to_owned
grep -q 'u{1}ask' eval/trace.blood || {
    sed -i '/^priv fn trace_str_val(/a\    if s.starts_with("\\u{1}ask ") { return s.clone() }' eval/trace.blood
    sed -i '/^priv fn trace_str_ref_val(/a\    if len >= 5 \&\& heap_str_ref_bank_opt(h, id, start, len) is .Some(bk) \&\& std.text.from_utf8_lossy(h.bytes[bk].view_of()[start..(start + 5)]) == "\\u{1}ask " { return std.text.from_utf8_lossy(h.bytes[bk].view_of()[start..(start + len)]) }' eval/trace.blood
}
[ "$(grep -c 'u{1}ask' eval/trace.blood)" = 2 ]
