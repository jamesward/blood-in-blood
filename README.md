# blood-in-blood

Runs [Blood](https://github.com/anomalyco/blood) source that you don't trust, without a container or a virtual machine: from Blood, in WebAssembly, or on Linux in processes that lock themselves in.

The compiler's own front end checks the source, and its interpreter runs it. The program gets no capabilities, so it has no files, network, C or raw memory. The one thing it can do is ask you:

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

It's an experiment. It has had no security review: read [What keeps a program in](#what-keeps-a-program-in) first.

## Build

```bash
./build.sh             # NATIVE=1 also builds `native`, and NO_WASM=1 leaves out `inblood.wasm`
```

This needs Blood 0.0.25, git, Python 3, Clang, `wasm-ld-18` for WebAssembly, and about 16 GB of memory. It takes about 8 minutes, and `native` about 4 more. It writes to `work/`:

- `inblood.wasm`: the checker and the interpreter, for a WebAssembly host. It has no imports.
- `library.pack`: Blood's standard library, already checked.
- `demo`: a command that runs a program: `work/demo run work/library.pack examples/greet.blood`.
- `native`: a server for Linux that runs each program in a process of its own. See [Natively](#natively).

## From JavaScript

```js
import { Inblood, Wrong } from './js/inblood.mjs'

const engine = new Inblood(module, library)   // a WebAssembly.Module, and library.pack's bytes
const text = await engine.run(
  { main: { source, deps: ['host'] } },
  async (question) => ({ name: 'Zoë', times: '2' })[question],
)
```

A program at fault throws `Wrong`, and its message is for the author:

```
The program failed: bounds_check
in main.run at main/main.blood:5:4
5 | "${v[i]}"
    local1 = 4
```

`run` blocks while the program computes, so in a browser put it in a worker. Terminate the worker to stop a program early. After an error that isn't `Wrong`, or one that `ask` throws, make a new `Inblood`.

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

[`demo/main.blood`](demo/main.blood) is a whole program. The compiler isn't published as a package, so `build.sh` copies these packages into a clone of its repository and builds them there. Yours has to be built there too.

## Natively

`work/native` runs each program in a process that has locked itself in. It's faster than WebAssembly: it checks a small program of yours, the base, when it starts, and then each program as an edit of that. They needn't be alike, but the more of the standard library they share, the more it saves. The smallest program takes about 0.3 seconds, and in WebAssembly 1.8.

```js
import { Native } from './js/native.mjs'

const engine = new Native('work/native', 'work/library.pack', { main: { source, deps: ['host'] } }, { jobs: 2, seconds: 25 })
const text = await engine.run({ main: { source, deps: ['host'] } }, async (question) => 'an answer')
engine.close()
```

`jobs` is how many run at once: more wait. A program may take `seconds` of processor time, and 5 seconds more than that in all, with the wait for answers. Its process may have 1.1 GB of memory. One that takes too long or too much is `Wrong`.

It needs Linux on x86-64 or arm64, and has only been tried on x86-64. `jail/test.sh` shows whether a machine lets a process lock itself in: where it can't, `native` runs nothing.

[`jail/jail.c`](jail/jail.c) has the protocol, for hosts in other languages, and what a process may do. From Blood, `inblood.check_next` checks one program after another, and `jail` has the processes.

## Packages of your own

A program can have several packages. Each reaches only the packages in its `deps`, and what's `priv` in one stays there. So you can write a package that turns your operations into questions, and give the untrusted package that one and not `host`.

`inblood` checks `deps` itself: Blood 0.0.25 accepts a call to a package that isn't in them.

## How asking works

The interpreter can't pause. At a question without an answer the program stops, and starts over once it has the answer. So:

- The same question always gets the same answer in a run.
- Every new question costs the time up to it again. Ask for much at once rather than for little many times.
- `Limits.steps` counts all these starts together.

## What keeps a program in

- **Capabilities:** Blood's checker refuses a package that uses what it wasn't given, and a program's packages are given nothing.
- **Packages:** every name that the compiler bound is checked against `deps`.
- **The interpreter:** it runs the program's code as data, and no machine code is made from it.
- **Limits:** 400 million steps, 20 million allocations and 256 MB, or your own `Limits`. They don't cover checking the source, or all of the interpreter's own memory.
- **WebAssembly:** the module imports nothing. Even a bug in the checker or the interpreter only reaches the module's own memory.
- **The jail**, for `native`: a process for each program, with nothing of your environment and only its own input and output. Linux ends it at any call to the kernel but those to read, write, use memory and exit. A bug in the checker or the interpreter reaches that process's memory, which has the library and the base. This is a thinner wall than WebAssembly: it's the kernel's.

WebAssembly doesn't hold for the native library: there a bug in the compiler is a bug in your process. The jail doesn't hold for it either, unless you use `inblood.check_next` with `jail`. For source from strangers use the WebAssembly module or `native`, and limit its time and memory from outside too.

## Limits of this version

- It's tied to Blood 0.0.25. `open.sh` makes three private functions of the compiler public and changes one line of its tracing.
- The entry returns a `str`, and questions and answers are `str`.
- One file of source for each package.

## Test

```bash
node --test js/inblood.test.mjs
ENGINE=native node --test js/inblood.test.mjs   # the same tests, of work/native
jail/test.sh                                    # the jail by itself: needs only clang
```

Apache 2.0. [`NOTICE`](NOTICE) has the license of the compiler, which is MIT. This came out of [blood-cad](https://github.com/jamesward/blood-cad), which runs people's 3D models.
