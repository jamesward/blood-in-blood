// Runs Blood that nobody trusts, in a browser (best in a worker), Node or another WebAssembly host.
const bytes = new TextEncoder()

/** The program is at fault: `message` is for its author, with the line. */
export class Wrong extends Error {}

/** The most bytes that a packed program, its result or one of its questions may have. jail/jail.c has the same. */
export const MOST = 64 << 20

export class Inblood {
  #running = false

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
    // Two at once would share the answers.
    if (this.#running) throw new Error('an engine runs one program at a time')
    const program = packed(packages)
    this.#running = true
    try {
      return await this.#run(program, ask)
    } finally {
      this.#running = false
    }
  }

  async #run(program, ask) {
    this.#give(this.wasm.inblood_start, program)
    for (;;) {
      const code = this.wasm.inblood_step(this.handle)
      if (code === 0) continue
      const said = this.#read()
      if (code === 1) return said
      if (code === 2) throw new Wrong(said)
      if (code !== 3) throw new Error(`inblood is broken: ${said}`)
      this.#give(this.wasm.inblood_answer, bytes.encode(await ask(said)))
    }
  }

  // The module copies what it's given, so it's freed after the call.
  #give(to, data) {
    const [at, size] = this.#put(data)
    to(this.handle, at, size)
    this.wasm.blood_free(at, size || 1)
  }

  #put(data) {
    const at = this.wasm.blood_alloc(data.length || 1, 16) >>> 0
    if (!at) throw new Error('inblood is out of memory')
    new Uint8Array(this.wasm.memory.buffer, at, data.length).set(data)
    return [at, data.length]
  }

  #read() {
    const [at, size] = this.buffer, all = new TextDecoder()
    let out = ''
    for (let from = 0, n; (n = this.wasm.inblood_read(this.handle, BigInt(from), at, size)); from += n) {
      if (from + n > MOST) throw new Wrong('The program said too much.')
      out += all.decode(new Uint8Array(this.wasm.memory.buffer, at, n), { stream: true })
    }
    return out + all.decode()
  }
}

/** A program, as `inblood.Program.unpacked` takes it. */
export const packed = (packages) => {
  const out = pack(Object.entries(packages).flatMap(([name, { source, deps = [] }]) => {
    // A space would make a name into a name and a package that it may use.
    for (const n of [name, ...deps]) if (!/^[^\s\/\\]+$/.test(n)) throw new Wrong(`A package can't be named ${JSON.stringify(n)}.`)
    return [[name, ...deps].join(' '), source]
  }))
  if (out.length > MOST) throw new Wrong('The program is too big.')
  return out
}

const pack = (parts) => {
  const all = parts.map((p) => bytes.encode(p)), out = new Uint8Array(all.reduce((sum, p) => sum + 4 + p.length, 0)), view = new DataView(out.buffer)
  let at = 0
  for (const p of all) { view.setUint32(at, p.length, true); out.set(p, at + 4); at += 4 + p.length }
  return out
}
