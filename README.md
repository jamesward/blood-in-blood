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

Inside are the front end of Blood's own compiler, which checks the source, and its interpreter, which runs it.

**[Try it in your browser](https://jamesward.github.io/blood-in-blood/)**: write a program, run it, and try to get it out.

**This is an experiment, and has had no security review.** Read [What keeps a program in](#what-keeps-a-program-in) before you rely on it.

## Three ways to run it

| | Runs on | Smallest program | What keeps it in, if the checker or the interpreter has a bug |
|---|---|---|---|
| [WebAssembly](#in-webassembly) | Browsers, Node, any WebAssembly host | 1.8 s | The module, which imports nothing |
| [Native server](#as-a-native-server) | Linux | 0.3 s | The Linux kernel: each program has a process of its own, locked in with seccomp |
| [Blood library](#from-blood) | Wherever Blood does | | **Nothing** |

For source from strangers, take one of the first two. WebAssembly is the thicker wall, and the native server the faster one. The times are from a 4-core cloud machine, after the engine has started.

## Build

```bash
NATIVE=1 ./build.sh
```

| Needs | |
|---|---|
| Blood 0.0.26, git, Python 3, Clang | always |
| `wasm-ld-18` | for WebAssembly. `NO_WASM=1` leaves it out |
| Linux | for the native server. Without `NATIVE=1` it's left out |
| 16 GB of memory, about 12 minutes | 8 minutes without the native server |

There's nothing to install: the compiler isn't published as a package, so `build.sh` clones it, and builds these in `work/`:

- `library.pack`: Blood's standard library, already checked. All three ways need it.
- `inblood.wasm`: the WebAssembly module.
- `native`: the native server.
- `demo`: a command to try it with. It prints each question, and reads the answers from standard input:

```console
$ printf 'Zoë\n2\n' | work/demo run work/library.pack examples/greet.blood
? name
? times
Hello, Zoë! Hello, Zoë!
```

## In WebAssembly

```js
import { readFileSync } from 'node:fs'
import { Inblood, Wrong } from './js/inblood.mjs'

const module = new WebAssembly.Module(readFileSync('work/inblood.wasm'))
const engine = new Inblood(module, readFileSync('work/library.pack'))

const source = readFileSync('examples/greet.blood', 'utf8')
const answers = { name: 'Zoë', times: '2' }
const text = await engine.run({ main: { source, deps: ['host'] } }, async (question) => Object.hasOwn(answers, question) ? answers[question] : '')
```

`run` takes the program's packages by name, and calls `main.run` in the package `main`. `deps` are the packages that it may use, and `host` is the one with `host.ask`.

- One engine runs one program at a time, refuses a second, and runs as many after another as you like.
- The program chooses the questions. Look them up with `Object.hasOwn`, or in a `Map`. After an error that isn't [`Wrong`](#when-a-program-is-wrong), or one that your own function throws, make a new engine.
- `run` blocks while the program computes, and the module has no clock. In a browser, call it in a worker, and terminate the worker when a program takes too long: the demo page does after 30 seconds.
- The module's memory never shrinks. What a program leaves in use is freed, but the free memory is in pieces, so with large programs the memory grows by a few MB now and then. Once it has more than `renew` bytes, the engine makes a new instance before the next program.

The third argument has the limits, all of them optional:

```js
new Inblood(module, library, { program: 1 << 20, tokens: 100_000, questions: 100, renew: 1 << 30 })
```

| | Default | |
|---|---|---|
| `program` | 1 MB | The most bytes of a packed program, up to 64 MB. Checking has no limit of its own: a program of 64 MB took 1.6 GB of memory to check |
| `tokens` | 100,000 | The most tokens of its source. A list of 340,000 values, in 1 MB, takes more than 1.4 GB to check |
| `questions` | none | The most questions that a program may ask. Each starts the program over, so set it if answering costs something |
| `renew` | 1 GB | The size of the module's memory that makes a new instance |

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
- `program`, `tokens` and `questions` are as for `Inblood`.
- It runs on x86-64 and is written for arm64 too, where nobody has tried it. Some hosts don't let a process lock itself in, and then the server runs no program at all. `jail/test.sh` tells whether yours does, and needs only Clang.
- `js/native.mjs` is for Node. For a host in another language, [`jail/jail.c`](jail/jail.c) describes the protocol: lines on standard input, and files or named pipes. The server takes the limits as arguments: `native LIBRARY.pack BASE.pack [JOBS [SECONDS [MEGABYTES [BYTES [TOKENS]]]]]`.

## From Blood

```blood
let run = inblood.check(lib, inblood.Program { packages: [
    inblood.Package { name: "main", source, deps: ["host"] },
] })?.start(inblood.Limits {})
loop {
    match run.go()? {
        .Done(text) => return text
        .Asks(question) => run.answer(answer_to(question))
    }
}
```

A `Program` also has `bytes` and `tokens`, the most of its source, as `program` and `tokens` are from JavaScript, and `shown`, which the next section has.

[`demo/main.blood`](demo/main.blood) is a whole program. Yours has to be built where `build.sh` builds these: copy it into `work/blood/apps/`.

To make a native server of your own, `inblood.check_next` checks a program as an edit of another, and the package `jail` has the locked processes. [`native/`](native) puts the two together.

## When a program is wrong

From JavaScript, a program at fault throws `Wrong`. That's one that doesn't compile, fails, or takes too much time or memory. The message is for its author:

```
The program failed: bounds_check
in main.run at main/main.blood:5:4
5 | "${v[i]}"
    local1 = 4
```

Any other error is a fault of this library or of the host. In Blood the two are the failures `Wrong` and `Broken`. One difference: a WebAssembly host has no clock, so there you stop what takes too long yourself.

## How asking works

The interpreter can't pause. At a question without an answer the program stops, and starts over once it has the answer. So:

- The same question always gets the same answer in a run, and you're asked only once.
- Every new question costs the time up to it again. Better one that asks for much than many that ask for little.
- The limit on steps counts all these starts together.

## Give a program more than questions

A program can have several packages, and some can be yours. Each reaches only the packages in its `deps`, and what's `priv` in one stays there. So write a package that turns your operations into questions, and give the untrusted package that one in place of `host`:

```js
{
  shapes: { source: yours, deps: ['host'] },
  main: { source: theirs, deps: ['shapes'] },
}
```

`theirs` can now call `shapes.circle(5.0)`, if you wrote that, and can't ask you anything else.

`deps` limit the names that a package writes. A value that one of your functions returns still has its methods, whichever package its type is from, so return no value whose methods the program mustn't call.

An error shows source lines and values only of the entry's package, `main`, and of those that you give `shown: true`, from Blood those in the `Program`'s `shown`. It still names the functions of the others that it went through, with their lines.

## What keeps a program in

These hold for every way of running it:

- **Capabilities:** Blood's checker refuses a package that uses what it wasn't given, and a program's packages are given nothing. It refuses `needs` only on an entry that isn't named `main`, and nobody provides them anyway, so `inblood` refuses an entry with any `needs`, parameters or type parameters.
- **Packages:** every name that the compiler bound is checked against `deps`. `inblood` does this itself, as Blood 0.0.26 checks the names in a function's body but not those in a type or a signature.
- **The interpreter:** it runs the program's code as data. No machine code is made from it.
- **Sizes:** a program's source may have 1 MB and 100,000 tokens unless you allow more, from JavaScript up to 64 MB, and its result and each question 64 MB.
- **Limits:** 400 million steps, 20 million allocations and 256 MB, and as many questions as you allow. From Blood you can set your own `Limits`. They don't cover checking the source, or all of the interpreter's own memory: the size of the program bounds those, and in the native server its time and memory do too.

That's a whole compiler, so expect it to have holes. What stops a program that finds one depends on the way:

- **WebAssembly:** the module imports nothing, so a hole reaches only the module's own memory.
- **The native server:** a hole reaches the memory of that one process. It holds the library and the base, and nothing of your environment or of other programs. Linux ends the process at any call but those to read and write what's open, use memory, look at the clock and exit. Only its own input, output and standard error are open. A hole in the kernel, in one of those few calls, would let a program out.
- **The Blood library:** a hole reaches your process, and all that it can do.

Limit time and memory from outside too, as you would for any program that you don't trust.

## Limits of this version

- It's tied to Blood 0.0.26. `open.sh` makes four private functions of the compiler public, and adds a line to each of two functions of its tracing.
- A program returns a `str`, and questions and answers are `str`.
- A package is one file of source.

## Test

```bash
node --test js/inblood.test.mjs
ENGINE=native node --test js/inblood.test.mjs   # the same tests, of the native server
jail/test.sh                                    # the locked processes by themselves
```

## License

Apache 2.0. [`NOTICE`](NOTICE) has the license of the compiler, which is MIT. This came out of [blood-cad](https://github.com/jamesward/blood-cad), which runs people's 3D models.
