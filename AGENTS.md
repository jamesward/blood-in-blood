This is `blood-in-blood`: runs untrusted Blood in the compiler's interpreter, as a Blood package and a WebAssembly module.

## Skills

Follow the `zen-of-projects` Skill (its "Blood Projects" section); this file records only project facts and exceptions. For the Blood language, follow the `blood` Skill; for design, domain modeling, effects and testing strategy, follow `zen-of-james`. They come from the MCP servers `skills` and `blood-skill`, declared in `.mcp.json` (Claude Code) and `.kiro/settings/mcp.json` (Kiro). Their tools may be deferred (load them with ToolSearch). Read the relevant ones before working.

## Build and test

```bash
./build.sh && node --test js/inblood.test.mjs
```

The root and the compiler's workspace have no pin, so `blood` there is the machine's default, which in a cloud session can be an older release: set `BLOOD_TOOLCHAIN` to the version that `build.sh` pins (and `BLOOD_TOOLCHAIN_AUTO=1`, or install it first), as CI's `setup-blood` does.

`ENGINE=worker node --test js/inblood.test.mjs` runs the same tests of `InbloodWorker`. `MEMORY` sets the most MB of the module's memory (2048).

`NATIVE=1 ./build.sh` also builds `work/native`, for Linux: test it with `ENGINE=native node --test js/inblood.test.mjs`, and the jail with `jail/test.sh`. `NO_WASM=1 ./build.sh` leaves out the WebAssembly module. To only check: copy the packages into `work/blood/apps/`, and run `blood check inblood wasm demo jail native` and `blood lint inblood wasm demo jail native` in `work/blood`. Both have to report nothing.

## Maintenance routine

`.factory/MAINTENANCE.md`, run by a scheduled routine.

## Layout

- `inblood/`: the library. `library.blood` seals the standard library, `check.blood` checks a program, `run.blood` runs it and has the source of the package `host`, `suite.blood` finds and runs its tests, and `diagnostics.blood` has what's wrong as data. (Not `tests.blood`: the compiler leaves a file of that name out of the build.)
- `wasm/`: the exports. `js/inblood.mjs` calls them, and `js/worker.mjs` is its worker. `stubs.c` stands in for the C functions that WebAssembly doesn't have. `build.sh` writes `work/ld.sh`, which links it.
- `jail/`: a locked process for each program (`jail.c`), and `inblood.Next` for it. `native/`: the server made of it. `js/native.mjs` is a host of that, and `node js/times.mjs` times the parts of its requests, for the README.
- `demo/`: the command.
- `site/`: the demo page, at https://jamesward.github.io/blood-in-blood/. It runs programs with `InbloodWorker`. `./site.sh` puts it with what `build.sh` built in `work/site`: serve that with `python3 -m http.server -d work/site`. `site/examples.mjs` lists its programs, from `examples/`, and the tests run each. For a program with `verify` in its `deps`, the page adds `verify.blood`. CI publishes it to GitHub Pages from `main`.
- `stain/`: the page's highlighter, [bloodstain](https://github.com/jamesward/bloodstain) as `stain.wasm`. A package of its own, with its own `package.lock`, since it needs none of the compiler.
- `open.sh`: the changes to the compiler. `build.sh` clones it into `work/`, which git ignores.

## Exceptions

- There's no `workspace.blood` and no `package.lock`: the packages are built inside the compiler's workspace, since it's no package that others can depend on. `build.sh` pins the version.
- `only_deps` stays: Blood 0.0.30, as 0.0.26 to 0.0.29, refuses a function body's use of a package that isn't in `deps` (`undeclared_dep`), but not a type's or a signature's. The tests `a package reaches only what it names: a type` and `: a signature` fail without it.
- `check_next` reuses the compiler's session between the base and the edit, but not its cache: Blood 0.0.26 removed `QuerySession.check_resident` with `blood daemon`, and 0.0.27 to 0.0.30 have nothing in its place.

- JavaScript, each file with the API that it needs:
  - `js/inblood.mjs`: `WebAssembly`, `Worker` and `node:worker_threads`. It's the library's API for a host in JavaScript.
  - `js/worker.mjs`: the other side of that worker.
  - `js/native.mjs`: `node:child_process`, `node:fs` and `node:net`. It's the API for a host of the native server in Node.
  - `js/times.mjs`: times `js/native.mjs`, from Node.
  - `js/inblood.test.mjs`: `node:test`. It tests those hosts.
  - `site/app.mjs`: the DOM, `fetch`, `WebAssembly`, the clipboard and `history`. It's more than glue: it has the page's logic too.
  - `site/examples.mjs`: no API. It's the list of programs that the page and the tests import.

## Rules

- A program's packages get no capabilities, and `inblood.wasm` no imports. The one exception is `TestCap`, the `test_caps` that a host opts into for a package's tests: each only lets the checker accept what needs it, and is in `TestCap` only if the interpreter has nothing of the machine behind it (`Clock`: `std.sys.Clock.Live` reads the clock with a C call, and the interpreter makes none). A package reaches only what's in its `deps`, which the compiler doesn't check: `only_deps` checks the names that it bound, and `only_calls` the calls that it resolved, methods too. Tests in `js/inblood.test.mjs` hold all three.
- `check_next` has to refuse all that `check` does. What an edit leaves as it was isn't checked again, so anything that a check depends on beside the source has to be compared with the base, as `deps` are.
- Nothing is added to what `jail.c` allows without a reason beside it and a line in `jail/test.sh`.
- A fault of the program is `Wrong`, with a message for its author. A fault of this library is `Broken`. Never swap them.

## Hostile input

The attacker writes the packages' source and so chooses the questions, the result and the errors.

- `js/` holds nothing that grows with the square of what a program says, and takes no more than `MOST` bytes of it. What it gives the WebAssembly module it frees.
- The jail reads only fd 0 and writes only fds 1 and 2: fd 2 is the host's.
- An error shows source and values only of the entry's package and those in `Program.shown`. A trap's detail has values too, so it's shown only when the first function outside `std` is of one of these. Only the tests of these run.
- The checker allows `needs` on an entry named `main` or `<ns>.main`, and nobody provides them: `entry_shape` refuses them on any entry, and what the linker would refuse as if it were at fault.
- The host provides layers by naming them in a package's `provides`: the entry then runs inside `provide { .. }` of them, in the package `inblood` that `rooted` writes, and the checker refuses a `needs` that they don't answer. Only such a package may call `host.call`, as its source is the host's. A call is a question (`\u{1}call ` in the trace, which `open.sh` keeps whole), and its arguments are the program's.
- Checking has no limit of its own, so `Program.bytes` and `Program.tokens` bound the source before it's checked, and each host bounds its time and memory from outside:
  - The native server: the jail's limits on CPU time, the clock and address space start before checking.
  - WebAssembly: the module's memory has at most `MEMORY` MB (`--max-memory` in `work/ld.sh`), and the trap past it is `Wrong`, as in `native/main.c`. `InbloodWorker` ends its worker past `seconds`. `Inblood` on the caller's thread can't be interrupted, and holds `seconds` only after checking and at questions.
  - The Blood library (`inblood.check` called in a host's own process) has nothing but `bytes` and `tokens`: it's for programs that the host trusts, or inside the jail. hey3d calls it only inside the jail.
- Each run of `Inblood` starts from a copy of the memory and the exported globals (the stack pointer) as they were once the library was open, so nothing of a run is left in the next. That's all of the module's state: the allocator's is in memory, and the table never changes.
- Still open: the compiler's allocator for WebAssembly (`compiler/llvm/runtime/freestanding.blood`) leaves free memory in pieces, and memory never shrinks. Starting each run from the same memory keeps that from adding up, and `renew` makes a new instance after a run that grew it past 1 GB.
