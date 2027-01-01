#!/bin/sh
# Opens what inblood needs of the compiler in $1 and other packages can't reach. Changes nothing else, but
# that a trace has a question or a call to the host whole, as a string or as a span of one.
set -eu
open() { grep -q "^\(pub\|priv\) fn $2(" "$1" || { echo "$1 has no $2" >&2; exit 1; }; sed -i "s/^priv fn $2(/pub fn $2(/" "$1"; }
cd "$1/compiler"
open eval/interp.blood eval_run_traced_seeded
open runner/selected_test_exec.blood vm_test_error_name
open eval/interp.blood eval_callees
open drive/qv2/capture.blood qv2_import_text
open eval/value/str.blood heap_str_to_owned
open query/dag_wave.blood dag_pool_width
open drive/qv2/evidence.blood qv2_messages
# A question to the host is `\u{1}ask ` or `\u{1}call ` and the rest, as inblood/run.blood writes it. A tree that an
# older open.sh opened has only the first: it's taken back to the compiler's first.
grep -q 'u{1}call' eval/trace.blood || {
    git checkout -q -- eval/trace.blood
    sed -i '/^priv fn trace_str_val(/a\    if s.starts_with("\\u{1}ask ") || s.starts_with("\\u{1}call ") { return s.clone() }' eval/trace.blood
    sed -i '/^priv fn trace_str_ref_val(/a\    if len >= 5 \&\& heap_str_ref_bank_opt(h, id, start, len) is .Some(bk) \&\& h.bytes[bk].view_of()[start] == 1u8 { let whole = std.text.from_utf8_lossy(h.bytes[bk].view_of()[start..(start + len)]); if whole.starts_with("\\u{1}ask ") || whole.starts_with("\\u{1}call ") { return whole } }' eval/trace.blood
}
[ "$(grep -c 'u{1}call' eval/trace.blood)" = 2 ]
