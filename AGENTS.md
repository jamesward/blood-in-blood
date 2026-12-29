This is `blood-in-blood`: runs untrusted Blood in the compiler's interpreter, as a Blood package and a WebAssembly module.

## Skills

Follow the `zen-of-projects` Skill (its "Blood Projects" section); this file records only project facts and exceptions. For the Blood language, follow the `blood` Skill; for design, domain modeling, effects and testing strategy, follow `zen-of-james`. They come from the MCP servers in `.mcp.json`. Read the relevant ones before working.

## Build and test

```bash
./build.sh && node --test js/inblood.test.mjs
```

`NATIVE=1 ./build.sh` also builds `work/native`, for Linux: test it with `ENGINE=native node --test js/inblood.test.mjs`, and the jail with `jail/test.sh`. `NO_WASM=1 ./build.sh` leaves out the WebAssembly module. To only check: copy the packages into `work/blood/apps/`, and run `blood check inblood wasm demo jail native` in `work/blood`.

## Maintenance routine

`.factory/MAINTENANCE.md`, run by a scheduled routine.

## Layout

- `inblood/`: the library. `library.blood` seals the standard library, `check.blood` checks a program, `run.blood` runs it and has the source of the package `host`.
- `wasm/`: the exports. `js/inblood.mjs` calls them. `stubs.c` stands in for the C functions that WebAssembly doesn't have.
- `jail/`: a locked process for each program (`jail.c`), and `inblood.Next` for it. `native/`: the server made of it. `js/native.mjs` is a host of that.
- `demo/`: the command.
- `site/`: the demo page, at https://jamesward.github.io/blood-in-blood/. `./site.sh` puts it with what `build.sh` built in `work/site`: serve that with `python3 -m http.server -d work/site`. `site/examples.mjs` lists its programs, from `examples/`, and the tests run each. CI publishes it to GitHub Pages from `main`.
- `stain/`: the page's highlighter, [bloodstain](https://github.com/jamesward/bloodstain) as `stain.wasm`. A package of its own, with its own `package.lock`, since it needs none of the compiler.
- `open.sh`: the changes to the compiler. `build.sh` clones it into `work/`, which git ignores.

## Exceptions

- There's no `workspace.blood` and no `package.lock`: the packages are built inside the compiler's workspace, since it's no package that others can depend on. `build.sh` pins the version.
- `only_deps` stays: Blood 0.0.26 refuses a function body's use of a package that isn't in `deps` (`undeclared_dep`), but not a type's or a signature's. The tests `a package reaches only what it names: a type` and `: a signature` fail without it.
- `check_next` reuses the compiler's session between the base and the edit, but not its cache: Blood 0.0.26 removed `QuerySession.check_resident` with `blood daemon`.

## Rules

- A program's packages get no capabilities, and `inblood.wasm` no imports. A package reaches only what's in its `deps`, which the compiler doesn't check and `only_deps` does. Tests in `js/inblood.test.mjs` hold all three.
- `check_next` has to refuse all that `check` does. What an edit leaves as it was isn't checked again, so anything that a check depends on beside the source has to be compared with the base, as `deps` are.
- Nothing is added to what `jail.c` allows without a reason beside it and a line in `jail/test.sh`.
- A fault of the program is `Wrong`, with a message for its author. A fault of this library is `Broken`. Never swap them.

## Hostile input

The attacker writes the packages' source and so chooses the questions, the result and the errors.

- `js/` holds nothing that grows with the square of what a program says, and takes no more than `MOST` bytes of it. What it gives the WebAssembly module it frees.
- The jail reads only fd 0 and writes only fds 1 and 2: fd 2 is the host's.
- An error shows source and values only of the entry's package and those in `Program.shown`.
- The checker allows `needs` on an entry named `main` or `<ns>.main`, and nobody provides them: `entry_shape` refuses them on any entry, and what the linker would refuse as if it were at fault.
- Checking has no limit of its own, so `Program.bytes` and `Program.tokens` bound the source before it's checked. The jail's limits on time and memory start before checking.
- Still open: the WebAssembly module's memory grows by a few MB now and then with large programs, so `Inblood` makes a new instance past `renew` bytes. Nothing leaks: what's in use after each run is the same. The compiler's allocator for WebAssembly (`compiler/llvm/runtime/freestanding.blood`) leaves free memory in pieces, and memory never shrinks. In WebAssembly, where there's no clock, the host stops a worker that takes too long. `deps` don't cover method calls on values that a dep returns.
