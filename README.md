# blood-in-blood

Runs [Blood](https://github.com/anomalyco/blood) source that you don't trust, without a container or a virtual machine.

The program gets no files, network, C or raw memory. All it can do is compute, return a text, and ask you questions:

```blood
namespace main

pub fn main.run() -> str {
    let name = host.ask("name")
    let times = std.num.parse_u64(host.ask("times")) ?? 1
    let out = ""
    for _ in 0..times { out.push("Hello, $name! ") }
    out.trim()
}
```

You decide what a question means: `name` here could read a database, or draw a shape. The program sees only your answer.

blood-in-blood can also [run a program's tests](#running-tests), and tell you how each ended.

Inside are the front end of Blood's own compiler, which checks the source, and its interpreter, which runs it.

**[Try it in your browser](https://jamesward.github.io/blood-in-blood/)**: write a program, run it or its tests, and try to get it out.

**This is an experiment, and has had no security review.** Read [What keeps a program in](#what-keeps-a-program-in) before you rely on it.

## Three ways to run it

| | Runs on | Smallest program | What keeps it in, if the checker or the interpreter has a bug |
|---|---|---|---|
| [WebAssembly](#in-webassembly) | Browsers, Node, any WebAssembly host | 1.8 s | The module, which imports nothing |
| [Native server](#as-a-native-server) | Linux | 0.3 s | The Linux kernel: each program has a process of its own, locked in with seccomp |
| [Blood library](#from-blood) | Wherever Blood does | | **Nothing** |

For source from strangers, take one of the first two: in WebAssembly with `InbloodWorker`, which stops a program that takes too long. WebAssembly is the thicker wall, and the native server the faster one. The times are from a 4-core cloud machine, after the engine has started.

## Build

```bash
NATIVE=1 ./build.sh
```

| Needs | |
|---|---|
| Blood 0.0.28, git, Python 3, Clang | always |
| `wasm-ld-18` | for WebAssembly. `NO_WASM=1` leaves it out |
| Linux | for the native server. Without `NATIVE=1` it's left out |
| 16 GB of memory, about 12 minutes | 8 minutes without the native server |

There's nothing to install: the compiler isn't published as a package, so `build.sh` clones it, and builds these in `work/`:

- `library.pack`: Blood's standard library, already checked. All three ways need it.
- `inblood.wasm`: the WebAssembly module.
- `native`: the native server.
- `verify.blood`: Blood's package `verify`, for [tests](#running-tests) that use it.
- `demo`: a command to try it with. It prints each question, and reads the answers from standard input:

```console
$ printf 'Zoë\n2\n' | work/demo run work/library.pack examples/greet.blood
? name
? times
Hello, Zoë! Hello, Zoë!
```

## Running tests

`test` runs a program's `test` and `prop` blocks as `blood test` does, instead of calling `main.run`, which it doesn't need. All three ways have it, and `run`'s limits and `ask` hold for it too:

```js
const reports = await engine.test({ main: { source, deps: ['host'] } })
// [{ package: 'main', name: 'sums', outcome: 'failed', text: 'The test failed: assertion_failed: 3 != 4\nin main.sums at …' }, …]
```

- There's a report for each test, in the order of the source, with `passed`, `failed`, `skipped` or `refused` as its `outcome`. `text` says why, for the program's author. A failed test isn't an error of `test`.
- As in `blood test`, a test that doesn't compile, or reaches a function that doesn't, is `refused`, with what the checker said of it, and the others run. A program that doesn't parse, or whose tests compile one by one but not together, is [`Wrong`](#when-a-program-is-wrong), and then none of its tests run. Finding the refused tests checks the program twice more, and once more for each half of the tests whose cause the compiler can't tell, as `blood test` does, so a program with refused tests takes longer to check.
- It runs the tests of `main`, and of the packages that you give `shown: true`.
- A test that takes a `seed` runs with 0 to 7, and a `prop` with its `trials`, 100 unless it says. The first input that fails is reported as it is, where `blood test` looks for a smaller one.
- `@skip` holds, and `@timeout` doesn't: the limits are the engine's. All tests share the limit on steps, so once one has used it up those after it are `skipped`, and their `text` says so.
- Tests get no capabilities, as programs don't, so a test can't use the files or the clock of the machine. `std.sys.MemFs`, `std.tasks.SimClock` and `std.tasks.Tasks.Deterministic` need none.
- A host may give a package's tests `Clock`, as `test_caps: [.Clock]` in a `package.blood` does, with `testCaps`. Then a layer of the program may need `std.sys.Clock`, and a test that provides `std.tasks.SimClock` passes as in `blood test`. It's off unless you give it, and it's the only one: the interpreter has no clock, so a test that provides `std.sys.Clock.Live` doesn't pass. The program's `main.run` still gets nothing.

```js
const reports = await engine.test({ main: { source, deps: ['host'], testCaps: ['Clock'] } })
```

A program can use Blood's package `verify`, which checks models and properties. `work/verify.blood` has it as one file, so give it as a package, `shown` so that a failure says what `verify` found. It takes some 350 kB and fewer than 70,000 tokens of the program's limits:

```js
const verify = { source: readFileSync('work/verify.blood', 'utf8'), shown: true }
const reports = await engine.test({ verify, main: { source, deps: ['verify'] } })
```

[`examples/tests.blood`](examples/tests.blood) has tests of each kind, and [`examples/doors.blood`](examples/doors.blood) checks a model with `verify`. Both are on the [demo page](https://jamesward.github.io/blood-in-blood/), under "Run tests". The second says:

```console
$ work/demo test work/library.pack examples/doors.blood work/verify.blood
passed the lock is safe
failed a careless lock isn't: The test failed: assertion_failed: expected proved, got violated doors lock custom:on an open door: doors breaks lock custom:on an open door after 2 steps
…
```

## In WebAssembly

```js
import { readFileSync } from 'node:fs'
import { InbloodWorker, Wrong } from './js/inblood.mjs'

const module = new WebAssembly.Module(readFileSync('work/inblood.wasm'))
const engine = new InbloodWorker(module, readFileSync('work/library.pack'))

const source = readFileSync('examples/greet.blood', 'utf8')
const answers = { name: 'Zoë', times: '2' }
const text = await engine.run({ main: { source, deps: ['host'] } }, async (question) => Object.hasOwn(answers, question) ? answers[question] : '')
engine.close()
```

`run` takes the program's packages by name, and calls `main.run` in the package `main`. `deps` are the packages that it may use, and `host` is the one with `host.ask`.

- `InbloodWorker` runs the program in a worker: a worker thread in Node, a `Worker` in a browser. It needs `js/worker.mjs` beside `js/inblood.mjs`. When a program computes for more than `seconds`, checking included, it ends the worker, and the program is [`Wrong`](#when-a-program-is-wrong). A new worker takes its place, and `ready` says when it has opened the library. `stop()` ends a program in the same way, and its `run` throws. The demo page uses it.
- `Inblood` is the same engine on your own thread. It can't be stopped while it computes, so it holds `seconds` only once the program is checked, and at each question: a big program's checking alone can take minutes. Give it only programs that you trust, or run it in a worker that you end yourself.
- One engine runs one program at a time, refuses a second, and runs as many after another as you like.
- The program chooses the questions. Look them up with `Object.hasOwn`, or in a `Map`. After an error that isn't `Wrong`, or one that your own function throws, make a new engine.
- Each run starts from the memory that the engine had once it opened the library, so nothing of one program is left in the next, and the memory is no bigger than the largest run needed. It never shrinks, so once it has more than `renew` bytes, the engine makes a new instance before the next program.
- The module's memory has at most 2 GB, `MEMORY` MB when you build it. A program that needs more, to check or to run, is `Wrong`.

The third argument has the limits, all of them optional, for `InbloodWorker` and `Inblood` alike:

```js
new InbloodWorker(module, library, { program: 1 << 20, tokens: 100_000, questions: 100, renew: 1 << 30, seconds: 25 })
```

| | Default | |
|---|---|---|
| `program` | 1 MB | The most bytes of a packed program, up to 64 MB. A program of 64 MB took 1.6 GB of memory to check |
| `tokens` | 100,000 | The most tokens of its source. A list of 340,000 values, in 1 MB, takes more than 1.4 GB to check |
| `questions` | none | The most questions that a program may ask. Each starts the program over, so set it if answering costs something |
| `renew` | 1 GB | The size of the module's memory that makes a new instance |
| `seconds` | 25 | How long a program may compute, checking included. The time that it waits for answers doesn't count |
| `steps` | 400 million | How many steps a run may take, all its starts and tests together |
| `allocations` | 20 million | How many allocations it may make |
| `heap` | 256 MB | How many bytes it may have allocated at once |
| `MEMORY` | 2048 | Not an option, but what `build.sh` takes: the most MB of the module's memory |

## As a native server

```js
import { readFileSync } from 'node:fs'
import { Native } from './js/native.mjs'

const source = readFileSync('examples/greet.blood', 'utf8')
const program = { main: { source, deps: ['host'] } }
const engine = new Native('work/native', 'work/library.pack', program, { jobs: 2, seconds: 25, megabytes: 1100 })

const answers = { name: 'Zoë', times: '2' }
const text = await engine.run(program, async (question) => Object.hasOwn(answers, question) ? answers[question] : '')
engine.close()
```

It's fast because the server checks one program when it starts, the *base*, and forks a process for each program after that, which only checks what's different. The base is the third argument: any small program that's right. The others needn't be like it. If it's wrong the server ends, and `run` throws why.

- `jobs` programs run at once, and more wait for their turn.
- A program may compute for `seconds`. With the time that it waits for answers, it has 5 seconds more.
- Its process may have `megabytes` of memory, counted as address space, and starts with what the server has: about 270 MB here. Past that, the program is `Wrong`.
- `seconds` and `megabytes` count checking too.
- `program`, `tokens`, `questions`, `steps`, `allocations` and `heap` are as for `Inblood`.
- `times`, a function, gets for each run how long its parts took, in milliseconds: `fork`, `read` (the program), `jail` (locking the process in), `check` and `run`, which has the time of the answers too. `node js/times.mjs` prints them. With `INBLOOD_TIMES=1` in its environment, the server writes them to standard error.

On a laptop (Intel i9-10885H), with `node js/times.mjs`, as medians of 20 runs in milliseconds:

| | fork | read | jail | check | run | all, from Node |
|---|---|---|---|---|---|---|
| A program that's the same as the base | 5.7 | 0.0 | 0.1 | 159.4 | 16.1 | 190.1 |
| A trivial program as an edit of the base | 5.6 | 0.0 | 0.1 | 179.5 | 16.6 | 210.6 |

Checking is most of a request, whatever the program is, even one that's the same as the base: `check_next` has the compiler's answers for the base, and still checks the edit's roots and links them. Running a trivial program takes 16 ms. Forking takes 6 ms, and reading the program and locking the process in less than one. What's left, some 9 ms, is Node's: the named pipes, the files and the messages.
- It runs on x86-64 and is written for arm64 too, where nobody has tried it. Some hosts don't let a process lock itself in, and then the server runs no program at all. `jail/test.sh` tells whether yours does, and needs only Clang.
- `js/native.mjs` is for Node. For a host in another language, [`jail/jail.c`](jail/jail.c) describes the protocol: lines on standard input, and files or named pipes. The server takes the limits as arguments: `native LIBRARY.pack BASE.pack [JOBS [SECONDS [MEGABYTES [BYTES [TOKENS]]]]]`.

### Turns

A program can stay, as a game does: checked once, and then its entry runs again each time it ends, for as long as the host answers it. Each run is a *turn*, from the entry's start, with no answers but those it's given, and with `steps`, `allocations` and `heap` of its own. What a turn keeps for the next, such as a game's state, the host gives it as an answer, so the host can keep it, look at it, and give it to another version of the program.

```js
import { NativeTurns } from './js/native.mjs'

const counter = { main: { source: 'namespace main\npub fn main.run() -> str { "${(std.num.parse_u64(host.ask("n")) ?? 0) + 1}" }\n', deps: ['host'] } }
const game = new NativeTurns('work/native', 'work/library.pack', counter, counter, { seconds: 600, steps: 1_000_000 })
let n = '0'
for (let i = 0; i < 3; i++) n = await game.turn(() => n)   // '1', '2', '3'
game.close()
```

- Many programs of turns can share one server, beside its runs: `native.turns(packages, options)` of a `Native` is the same as a `NativeTurns`, in a process that the server forks from the base it has checked. What's checked is shared until one writes it, so each game costs only its own program's memory, not a server's: with PartyKidsOnly's starter app as the base, the server has 143 MB (PSS) and a process of Block Party 59 MB once it's checked, or 50 MB run from what was kept. The server relays what each process says and hears on its own standard input and output (the request `PROGRAM @NAME [SECONDS]`, in `jail/jail.c`), and they don't count among its `jobs`. A `NativeTurns` is one of those, in a server of its own. `/turns` in a packed program, beside any package's name, makes it a program of turns (`Program.turns`).
- A turn that's wrong says so, and the next one starts. A program that doesn't check ends its process.
- The process lasts `seconds`, checking included, and then `turn` fails: make a new one.
- A turn of the program in the test `a program with turns runs its entry again for each, checked once`, which asks once, so that it runs from its start twice, takes 0.4 ms on the laptop above.

### Kept programs

A program the native server has checked can be kept, and run later without checking it again, as a published version of an app or a game is: checking is most of a run's time, and of its memory.

```js
let kept
const answer = await native.run(packages, host, { keep: (bytes) => { kept = bytes } })   // checked, and kept
const again = await native.run({ kept }, host)                                          // run as it was checked
const game = native.turns({ kept }, { steps: 1_000_000 })                              // a program of turns too
```

- `keep` gets the program as checked, about 2 MB for one that uses `party` of PartyKidsOnly, before it runs. `{ kept }` in place of the packages runs it with the limits and `turns` given now. What goes wrong still says where, with the line: the places of the program's definitions are kept with it.
- The process says it as message 7 (bytes, not text), when the packed program has `/keep` beside any package's name, and takes it back as a part named `/kept` (`packedKept` in `js/inblood.mjs`).
- What's kept isn't checked again: the engine trusts its own check. Give back only what a check of the same engine made, and keep it where nobody else can change it. A kept program of another library or engine (`Kept.stamp`, a hash of the library and of the formats), or bytes that aren't one, are refused as the engine's fault, not the program's: check the program again.
- Block Party, checked from its source as an edit of PartyKidsOnly's starter, has its first turn in 7.4 s; run from what was kept, in 94 ms, its turns as fast as before. A page of the starter: 305 ms checked as an edit of itself, 80 ms kept. A kept run's process peaks at 143 MB where a checked one's peaks at 230 to 340, and keeps 42 MB of its own (PSS 50).

## From Blood

```blood
let run = inblood.check(lib, inblood.Program { packages: [
    inblood.Package { name: "main", source, deps: ["host"] },
] })?.start(inblood.Limits {})
loop {
    match run.go()? {
        .Done(text) => return text
        .Asks(question) => run.answer(answer_to(question))
        .Calls(call) => run.answer(json_of(call.op, call.args))
        .Tested(_) => return ""
    }
}
```

A `Program` also has `bytes` and `tokens`, the most of its source, as `program` and `tokens` are from JavaScript, `shown`, which [Give a program more than questions](#give-a-program-more-than-questions) has, and `goal`. With `.Tests` as its goal, `go` returns `.Tested` with an `inblood.Report` for each test, and never `.Done`.

This is for programs that you trust. It runs in your process, and nothing limits the time and memory of checking but the size of the program: in WebAssembly, one of 4 MB took 2.4 GB and two minutes to check. For a program from a stranger, call it inside the jail, as [`native/`](native) does, or take one of the other two ways.

[`demo/main.blood`](demo/main.blood) is a whole program. Yours has to be built where `build.sh` builds these: copy it into `work/blood/apps/`.

To make a native server of your own, `inblood.check_next` checks a program as an edit of another, and the package `jail` has the locked processes. [`native/`](native) puts the two together.

## When a program is wrong

From JavaScript, a program at fault throws `Wrong`. That's one that doesn't compile, fails, or takes too much time or memory. The message is for its author:

```
The program failed: bounds_check
in main.run at main/main.blood:7:33
7 |     for i in 0..4u64 { total += pints[i] }
    total = 6
    i = 3
```

`Wrong` has the same as data in `diagnostics`, for an author that's a program, such as an agent. Each is `{ file, line, column, code, message }`:

```js
[{ file: 'main/main.blood', line: 7, column: 33, code: 'bounds_check', message: 'The program failed: bounds_check …' }]
```

`code` is the checker's (`type_mismatch`, `unbound_name`), a trap's (`bounds_check`, `assertion_failed`), or one of `inblood`'s: `undeclared_dep`, `too_big`, `steps`, `memory`, `stack`, `time`, `questions`, `entry`, `name`, `file` and `tests`. One with no place in the source has `file: ''` and `line: 0`. A refused test's `text` has only the text. From Blood it's `Wrong.diagnostics`, and `Wrong.data_json` for a host in another language.

Any other error is a fault of this library or of the host. In Blood the two are the failures `Wrong` and `Broken`. One difference: the module has no clock, and nor has Blood a limit on the time of checking, so `InbloodWorker` and the native server stop what takes too long from outside.

## How asking works

The interpreter can't pause. At a question without an answer the program stops, and starts over once it has the answer. So:

- The same question always gets the same answer in a run, and you're asked only once.
- Every new question costs the time up to it again. Better one that asks for much than many that ask for little.
- The limit on steps counts all these starts together.

## Give a program more than questions

A package is one file, `source`, or more: `files` has the others by their paths in it, and an error names the file and its line:

```js
{ main: { source, deps: ['host'], files: { 'ui/view.blood': view, 'rules.blood': rules } } }
```

Each file has its own `namespace` line. A path has names of letters, digits, `_` and `-`, with `/` between, and ends with `.blood`. From Blood it's `Package.files`.

A program can have several packages, and some can be yours. Each reaches only the packages in its `deps`, and what's `priv` in one stays there. So write a package that turns your operations into questions, and give the untrusted package that one in place of `host`:

```js
{
  shapes: { source: yours, deps: ['host'] },
  main: { source: theirs, deps: ['shapes'] },
}
```

`theirs` can now call `shapes.circle(5.0)`, if you wrote that, and can't ask you anything else.

`deps` limit the names that a package writes, and the functions that it calls: a method of a value from a package that isn't in its `deps` is refused too.

### Provide layers

A package of yours can declare services, as Blood does, and you provide its layers to the program. The program's `main.run` then has `needs` of their services, as a Blood program's `main` has, and calls them:

```blood
namespace party

@derive(std.Json)
pub struct party.Video { pub id: str, pub views: u64 }
@derive(std.Json)
pub struct party.Get { pub id: str }

pub service party.Videos {
    fn list() -> Vec<party.Video>
    fn get(id: str) -> Option<party.Video>
}

pub layer party.Videos.Host: party.Videos {
    fn list() -> Vec<party.Video> { host.call("party.Videos.list", host.Nothing {}) }
    fn get(id: str) -> Option<party.Video> { host.call("party.Videos.get", party.Get { id: id.clone() }) }
}
```

```blood
namespace main

pub fn main.run() -> str needs { party.Videos } { "${party.Videos.list().len()} videos" }
```

```js
const program = {
  party: { source: party, deps: ['host'], provides: ['party.Videos.Host'] },
  main: { source, deps: ['party'] },
}
const text = await engine.run(program, { call: async (op, args) => op === 'party.Videos.list' ? await videos() : find(args.id) })
```

- `provides` names the package's layers that you provide. `main.run` runs inside `provide { .. }` of all of them, so the checker refuses a `needs` that they don't answer, and nothing else is provided.
- `host.call(op, args)` crosses to you: `call` gets `op` and the arguments as a JavaScript value, and answers with a value that's JSON of what the operation returns. Arguments and answers are data, of types with `@derive(std.Json)`: scalars, `str`, `Vec`, `Option`, and structs and enums of those. JSON of JavaScript has numbers of 53 bits, so a `u64` past that needs a `str`.
- Only a package with layers in `provides` may call `host.call`: its source is yours. Give it `deps: ['host']`. The program's packages name its services and types.
- A call is a question: it counts in `questions`, and the program starts over once it has the answer, so the same call in a run is answered once. A call's arguments are the program's, so check them as you would a question.
- An answer that isn't JSON of what the operation returns is your mistake, and an `Error`, not `Wrong`.
- A test provides what it needs itself, as in Blood: a layer of yours for tests, or the one that calls you.
- From Blood, `Package.provides`, and `go` returns `.Calls(call)`, to answer with `run.answer` as a question.

An error shows source lines and values only of the entry's package, `main`, and of those that you give `shown: true`, from Blood those in the `Program`'s `shown`. It still names the functions of the others that it went through, with their lines.

## What keeps a program in

These hold for every way of running it:

- **Capabilities:** Blood's checker refuses a package that uses what it wasn't given, and a program's packages are given nothing but the `Clock` that a host may give their tests, which the interpreter has nothing behind. It refuses `needs` only on an entry that isn't named `main`, and nobody provides them anyway, so `inblood` refuses an entry with any `needs`, parameters or type parameters, but those that the layers you provide answer.
- **Packages:** every name that the compiler bound is checked against `deps`, and every call that it resolved. `inblood` does this itself, as Blood 0.0.28 checks the names in a function's body but not those in a type or a signature, nor the methods of a value.
- **The interpreter:** it runs the program's code as data. No machine code is made from it.
- **Sizes:** a program's source may have 1 MB and 100,000 tokens unless you allow more, from JavaScript up to 64 MB, and its result and each question 64 MB.
- **Limits:** 400 million steps, 20 million allocations and 256 MB, and as many questions as you allow. From JavaScript `steps`, `allocations` and `heap` set others, and from Blood your own `Limits`. They don't cover checking the source, or all of the interpreter's own memory. Around those, from outside: in the native server the time and memory of its process, and in WebAssembly the module's 2 GB, and the time that `InbloodWorker` allows. The Blood library has only the size of the program.

That's a whole compiler, so expect it to have holes. What stops a program that finds one depends on the way:

- **WebAssembly:** the module imports nothing, so a hole reaches only the module's own memory.
- **The native server:** a hole reaches the memory of that one process. It holds the library and the base, and nothing of your environment or of other programs. Linux ends the process at any call but those to read and write what's open, use memory, look at the clock and exit. Only its own input, output and standard error are open. A hole in the kernel, in one of those few calls, would let a program out.
- **The Blood library:** a hole reaches your process, and all that it can do.

Limit time and memory from outside too, as you would for any program that you don't trust.

## Limits of this version

- It's tied to Blood 0.0.28. `open.sh` makes six private functions of the compiler public, and adds a line to each of two functions of its tracing.
- Tasks run one after another, with `std.tasks.Tasks.Deterministic`: threads need a capability. A program with tasks takes about 3 s longer in WebAssembly, to check that part of the standard library for it.
- A program returns a `str`, and questions are `str`. Calls of the layers that you provide cross as JSON.
- An entry takes no arguments, and a program runs once: it keeps nothing between runs.
- The compiler's allocator for WebAssembly leaves free memory in pieces. Since each run starts from the same memory, that no longer adds up from one run to the next.

## Test

```bash
node --test js/inblood.test.mjs
ENGINE=native node --test js/inblood.test.mjs   # the same tests, of the native server
ENGINE=worker node --test js/inblood.test.mjs   # and of InbloodWorker
jail/test.sh                                    # the locked processes by themselves
```

## License

Apache 2.0. [`NOTICE`](NOTICE) has the license of the compiler, which is MIT. This came out of [blood-cad](https://github.com/jamesward/blood-cad), which runs people's 3D models.
