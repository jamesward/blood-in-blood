#!/bin/sh
# Tests the jail by itself: a program here is a word that says what to try. Needs only clang.
set -eu
cd "$(dirname "$0")"; dir=$(mktemp -d); trap 'rm -rf "${dir:?}"' EXIT
clang -Wall -Wextra -O2 test.c jail.c -o "$dir/test"
bad=0
# what to try, how it has to end, and what it says. 31 is the signal of a forbidden call, and 14 that of the clock.
expect() {
    echo "$1" >"$dir/p"
    got=$(printf '%s\n' "$dir/p $dir/out ${4:-}" | SECRET=x "$dir/test" 2>/dev/null | sed -n 's/^.*out //p')
    if [ "$got" = "$2" ] && [ "$(cat "$dir/out")" = "$(printf "$3")" ]; then echo "ok    $1: $2"; else echo "WRONG $1: $got, $(cat "$dir/out")"; bad=1; fi
}
printf '3\nyes' >"$dir/in"
expect nothing 'exit 0' '1 2\nhi'
expect hear 'exit 0' '1 3\nyes' "$dir/in"
expect memory 'exit 0' '1 4\nnone'
for what in open socket exec fork kill ptrace executable protect alarm unlink stderr stdin files; do expect $what 'signal 31' ''; done
expect spin 'signal 24' ''
mkfifo "$dir/never"; exec 9<>"$dir/never"
expect hear 'signal 14' '' "$dir/never"
# Two at once, one after the other's fault, and a request that's none.
echo nothing >"$dir/a"; echo open >"$dir/b"
got=$(printf '%s\n' "$dir/a $dir/1" "$dir/b $dir/2" nonsense "$dir/none $dir/3" "$dir/a $dir/4" | "$dir/test" 2>/dev/null | sed "s#$dir/##" | sort | tr '\n' ',')
[ "$got" = '1 exit 0,2 signal 31,3 exit 70,4 exit 0,ready,' ] && echo 'ok    many' || { echo "WRONG many: $got"; bad=1; }
# `-`: the process says on the server's standard output and hears on its input, and the server takes no request
# until it has ended, even one that came with the answer.
echo hear >"$dir/h"
got=$(printf '%s\n3\nyes%s\n' "$dir/h - -" "$dir/a $dir/5" | "$dir/test" 2>/dev/null | sed "s#$dir/##" | tr '\n' ',')
[ "$got" = 'ready,1 3,yes- exit 0,5 exit 0,' ] && echo "ok    hear on the server's own" || { echo "WRONG hear on the server's own: $got"; bad=1; }
got=$(printf '%s\n' "$dir/a -" | "$dir/test" 2>/dev/null | tr '\n' ',')
[ "$got" = 'ready,1 2,hi- exit 0,' ] && echo "ok    say on the server's own" || { echo "WRONG say on the server's own: $got"; bad=1; }
# `@NAME`: relayed, with what each process says and hears on the server's own, in pieces of "@NAME SIZE\n". Three
# that hear run at once though JOBS is 2, beside one that writes its file, one that breaks the rules and one whose
# input ends.
got=$({ printf '%s\n' "$dir/h @x" "$dir/h @y" "$dir/h @z" "$dir/b @bad" "$dir/a $dir/6"
        for name in z y x; do printf '@%s 5\n3\nyes' $name; done; printf '%s\n' "$dir/h @w" '@w end'; sleep 0.5; } | "$dir/test" 2>/dev/null |
  while read -r name what; do
    case $what in
      [0-9]*) dd bs=1 count="$what" 2>/dev/null >>"$dir/said-${name#@}";;
      *) echo "$name $what";;
    esac
  done | sed "s#$dir/##" | LC_ALL=C sort | tr '\n' ',')
said=$(for name in x y z; do cat "$dir/said-$name"; echo; done | tr '\n' ',')
[ "$got" = '6 exit 0,@bad signal 31,@w exit 72,@x exit 0,@y exit 0,@z exit 0,ready ,' ] && [ "$said" = '1 3,yes,1 3,yes,1 3,yes,' ] &&
  echo 'ok    relayed' || { echo "WRONG relayed: $got $said"; bad=1; }
exit $bad
