// Runs Blood that nobody trusts, in a browser (best in a worker), Node or another WebAssembly host.
const bytes = new TextEncoder()

/** The program is at fault: `message` is for its author, with the line. */
export class Wrong extends Error {}

export class Inblood {
  /** `module` is a WebAssembly.Module of inblood.wasm, and `library` the bytes of library.pack. */
  constructor(module, library) {
    // No imports: the program reaches nothing but what `ask` answers.
    this.wasm = new WebAssembly.Instance(module, {}).exports
    this.handle = this.wasm.inblood_open(...this.#put(library))
    if (!this.handle) throw new Error("that's no library.pack")
    this.buffer = this.#put(new Uint8Array(65536))
  }

  /**
   * Runs `main.run` of the package `main`, and returns its text. `packages` has for each name its
   * `source` and `deps`. `ask` answers a question of `host.ask` with a string, or a promise of one.
   */
  async run(packages, ask = () => { throw new Error('the program asks, and nobody answers') }) {
    this.wasm.inblood_start(this.handle, ...this.#put(packed(packages)))
    for (;;) {
      const code = this.wasm.inblood_step(this.handle)
      if (code === 0) continue
      const said = this.#read()
      if (code === 1) return said
      if (code === 2) throw new Wrong(said)
      if (code !== 3) throw new Error(`inblood is broken: ${said}`)
      const answer = this.#put(bytes.encode(await ask(said)))
      this.wasm.inblood_answer(this.handle, ...answer)
    }
  }

  #put(data) {
    const at = this.wasm.blood_alloc(data.length || 1, 16) >>> 0
    new Uint8Array(this.wasm.memory.buffer, at, data.length).set(data)
    return [at, data.length]
  }

  #read() {
    const [at, size] = this.buffer, all = new TextDecoder()
    let out = ''
    for (let from = 0, n; (n = this.wasm.inblood_read(this.handle, BigInt(from), at, size)); from += n) out += all.decode(new Uint8Array(this.wasm.memory.buffer, at, n), { stream: true })
    return out + all.decode()
  }
}

/** A program, as `inblood.Program.unpacked` takes it. */
export const packed = (packages) => pack(Object.entries(packages).flatMap(([name, { source, deps = [] }]) => [[name, ...deps].join(' '), source]))

const pack = (parts) => {
  const all = parts.map((p) => bytes.encode(p)), out = new Uint8Array(all.reduce((sum, p) => sum + 4 + p.length, 0)), view = new DataView(out.buffer)
  let at = 0
  for (const p of all) { view.setUint32(at, p.length, true); out.set(p, at + 4); at += 4 + p.length }
  return out
}
