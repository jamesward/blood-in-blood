# blood-in-blood

Runs [Blood](https://github.com/anomalyco/blood) source that you don't trust, from Blood or from JavaScript, without a container or a virtual machine.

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
./build.sh
```

This needs Blood 0.0.24, git, Python 3, Clang and `wasm-ld-18`, and about 16 GB of memory. It takes about 8 minutes, and writes to `work/`:

- `inblood.wasm`: the checker and the interpreter, for a WebAssembly host. It has no imports.
- `library.pack`: Blood's standard library, already checked.
- `demo`: a command that does the same.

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

## Packages of your own

A program can have several packages. Each reaches only the packages in its `deps`, and what's `priv` in one stays there. So you can write a package that turns your operations into questions, and give the untrusted package that one and not `host`.

`inblood` checks `deps` itself: Blood 0.0.24 accepts a call to a package that isn't in them.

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

The last one doesn't hold for the native library: there a bug in the compiler is a bug in your process. For source from strangers use the WebAssembly module, and limit its time and memory from outside too.

## Limits of this version

- It's tied to Blood 0.0.24. `open.sh` makes three private functions of the compiler public and changes one line of its tracing.
- The entry returns a `str`, and questions and answers are `str`.
- One file of source for each package.

## Test

```bash
node --test js/inblood.test.mjs
```

Apache 2.0. [`NOTICE`](NOTICE) has the license of the compiler, which is MIT. This came out of [blood-cad](https://github.com/jamesward/blood-cad), which runs people's 3D models.
