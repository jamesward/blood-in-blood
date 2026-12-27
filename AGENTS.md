This is `blood-in-blood`: runs untrusted Blood in the compiler's interpreter, as a Blood package and a WebAssembly module.

## Skills

Follow the `zen-of-projects` Skill (its "Blood Projects" section); this file records only project facts and exceptions. For the Blood language, follow the `blood` Skill; for design, domain modeling, effects and testing strategy, follow `zen-of-james`. They come from the MCP servers in `.mcp.json`. Read the relevant ones before working.

## Build and test

```bash
./build.sh && node --test js/inblood.test.mjs
```

`NO_WASM=1 ./build.sh` leaves out the WebAssembly module. To only check: copy the packages into `work/blood/apps/`, and run `blood check inblood wasm demo` in `work/blood`.

## Maintenance routine

`.factory/MAINTENANCE.md`, run by a scheduled routine.

## Layout

- `inblood/`: the library. `library.blood` seals the standard library, `check.blood` checks a program, `run.blood` runs it and has the source of the package `host`.
- `wasm/`: the exports. `js/inblood.mjs` calls them. `stubs.c` stands in for the C functions that WebAssembly doesn't have.
- `demo/`: the command.
- `open.sh`: the changes to the compiler. `build.sh` clones it into `work/`, which git ignores.

## Exceptions

- There's no `workspace.blood` and no `package.lock`: the packages are built inside the compiler's workspace, since it's no package that others can depend on. `build.sh` pins the version.

## Rules

- A program's packages get no capabilities, and `inblood.wasm` no imports. A package reaches only what's in its `deps`, which the compiler doesn't check and `only_deps` does. Tests in `js/inblood.test.mjs` hold all three.
- A fault of the program is `Wrong`, with a message for its author. A fault of this library is `Broken`. Never swap them.
