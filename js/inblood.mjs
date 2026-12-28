// Runs Blood that nobody trusts, in a browser (best in a worker), Node or another WebAssembly host.
const bytes = new TextEncoder()

/** The program is at fault: `message` is for its author, with the line. */
export class Wrong extends Error {}

/** The most bytes that a packed program, its result or one of its questions may have. jail/jail.c has the same. */
export const MOST = 64 << 20

/**
 * The most bytes of a packed program that an engine takes, unless it's given another `program`, up to `MOST`.
 * Checking has no limit of its own, and takes about 25 times the program's size in memory, and time to match.
 */
export const PROGRAM = 1 << 20

/** The most tokens that a program's source may have, unless the engine is given another `tokens`. A long list costs more than its size. */
export const TOKENS = 100_000

/** The module's memory never shrinks, and its free memory is in pieces, so it grows now and then: past this many bytes, the next run has a new instance. */
export const RENEW = 1 << 30

export class Inblood {
  #running = false

  /**
   * `module` is a WebAssembly.Module of inblood.wasm, and `library` the bytes of library.pack. `program` is the
   * most bytes that a packed program may have, `tokens` the most tokens, `questions` the most that a program may
   * ask, and `renew` the size of memory that makes a new instance.
   */
  constructor(module, library, { program = PROGRAM, tokens = TOKENS, questions = Infinity, renew = RENEW } = {}) {
    if (!(program <= MOST)) throw new Error(`a program may have at most ${MOST} bytes`)
    Object.assign(this, { module, library, program, tokens, questions, renew })
    this.#open()
  }

  #open() {
    // No imports: the program reaches nothing but what `ask` answers.
    this.wasm = new WebAssembly.Instance(this.module, {}).exports
    this.handle = this.wasm.inblood_open(...this.#put(this.library))
    if (!this.handle) throw new Error("that's no library.pack")
    this.buffer = this.#put(new Uint8Array(65536))
  }

  /**
   * Runs `main.run` of the package `main`, and returns its text. `packages` has for each name its
   * `source` and `deps`, and `shown: true` for one besides `main` whose source and values an error may show.
   * `ask` answers a question of `host.ask` with a string, or a promise of one.
   */
  async run(packages, ask = () => { throw new Error('the program asks, and nobody answers') }) {
    // Two at once would share the answers.
    if (this.#running) throw new Error('an engine runs one program at a time')
    const program = packed(packages, this.program)
    if (this.wasm.memory.buffer.byteLength > this.renew) this.#open()
    this.#running = true
    try {
      return await this.#run(program, ask)
    } finally {
      this.#running = false
    }
  }

  async #run(program, ask) {
    // As a u64: Infinity is all of them.
    const questions = BigInt.asUintN(64, this.questions === Infinity ? -1n : BigInt(this.questions))
    this.#give((handle, at, size) => this.wasm.inblood_start(handle, at, size, questions, BigInt(this.program), BigInt(this.tokens)), program)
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
export const packed = (packages, most = MOST) => {
  const out = pack(Object.entries(packages).flatMap(([name, { source, deps = [], shown = false }]) => {
    // A space would make a name into a name and a package that it may use, and a slash into `/shown`.
    for (const n of [name, ...deps]) if (!/^[^\s\/\\]+$/.test(n)) throw new Wrong(`A package can't be named ${JSON.stringify(n)}.`)
    return [[name, ...deps, ...(shown ? ['/shown'] : [])].join(' '), source]
  }))
  if (out.length > most) throw new Wrong(`The program is too big: it may have ${most} bytes.`)
  return out
}

const pack = (parts) => {
  const all = parts.map((p) => bytes.encode(p)), out = new Uint8Array(all.reduce((sum, p) => sum + 4 + p.length, 0)), view = new DataView(out.buffer)
  let at = 0
  for (const p of all) { view.setUint32(at, p.length, true); out.set(p, at + 4); at += 4 + p.length }
  return out
}
