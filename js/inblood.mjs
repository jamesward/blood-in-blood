// Runs Blood that nobody trusts, in a browser, Node or another WebAssembly host. For a program from a stranger, use
// InbloodWorker: Inblood runs on the caller's thread, and can't stop a program that computes.
const bytes = new TextEncoder()

/**
 * The program is at fault: `message` is for its author, with the line. `diagnostics` has the same as data, at least one:
 * each `{ file, line, column, code, message }`, as `inblood.Diagnostic` has them. `file` is '' and `line` 0 for one with
 * no place in the source.
 */
export class Wrong extends Error {
  constructor(message, diagnostics = [{ file: '', line: 0, column: 0, code: 'wrong', message }]) {
    super(message)
    this.diagnostics = diagnostics
  }
}

// One of the host's own, with its code.
const wrong = (code, message) => new Wrong(message, [{ file: '', line: 0, column: 0, code, message }])

/** The most bytes that a packed program, its result or one of its questions may have. jail/jail.c has the same. */
export const MOST = 64 << 20

/**
 * The most bytes of a packed program that an engine takes, unless it's given another `program`, up to `MOST`.
 * Checking has no limit of its own, and takes about 25 times the program's size in memory, and time to match.
 */
export const PROGRAM = 1 << 20

/** The most tokens that a program's source may have, unless the engine is given another `tokens`. A long list costs more than its size. */
export const TOKENS = 100_000

/** Past this many bytes of memory, the next run has a new instance: memory never shrinks, and one run may have grown it. */
export const RENEW = 1 << 30

/** How many seconds a program may compute, checking included, unless the engine is given another `seconds`. As for `Native`. */
export const SECONDS = 25

// The code of the trap at which the module had no more memory: `arena_out_of_memory`, as in native/main.c.
const NO_MEMORY = 7

const late = (seconds) => wrong('time', `The program took too long: it may compute for ${seconds === 1 ? 'a second' : `${seconds} seconds`}.`)
const nobody = () => { throw new Error('the program asks, and nobody answers') }
const uncalled = (op) => { throw new Error(`a layer calls ${op}, and nobody answers`) }

/**
 * What answers a program: `ask` answers a question of `host.ask` with a string, or a promise of one, and `call` a
 * call of a layer that the host provides, as `call(op, args)`, with `op` such as 'party.Videos.list' and `args`
 * parsed from JSON, with a value that `JSON.stringify` writes as what the operation returns, or a promise of one.
 * A function is `ask`. Numbers of more than 53 bits lose their precision in JSON of JavaScript.
 */
export const answering = (host = {}) => {
  const { ask = nobody, call = uncalled } = typeof host === 'function' ? { ask: host } : host
  return async (code, text) => {
    if (code === ASKS) return ask(text)
    const line = text.indexOf('\n'), op = text.slice(0, line)
    const answer = JSON.stringify(await call(op, JSON.parse(text.slice(line + 1))))
    if (answer === undefined) throw new TypeError(`the answer to ${op} isn't JSON`)
    return answer
  }
}

// What `inblood_step` and the native server say: as in wasm/exports.blood.
export const DONE = 1, WRONG = 2, ASKS = 3, BROKEN = 4, CALLS = 5, DIAGNOSTICS = 6, KEPT = 7

/** A Wrong of the host's, as the engines make them. */
export { wrong }

export class Inblood {
  #running = false
  // Where every run starts: the memory and the module's mutable globals once the library is open.
  #start = null
  #used = false
  // A trap left a global as it was, and the module exports none to set back.
  #stale = false

  /**
   * `module` is a WebAssembly.Module of inblood.wasm, and `library` the bytes of library.pack. `program` is the
   * most bytes that a packed program may have, `tokens` the most tokens, `questions` the most that a program may
   * ask, `renew` the size of memory that makes a new instance, and `seconds` how long a program may compute.
   * This thread can't be interrupted, so `seconds` is held only once checking is done and at each question:
   * `InbloodWorker` stops a program on time. `steps`, `allocations` and `heap` (bytes) are how far a run may go,
   * all its starts together, unless they're those of `inblood.Limits`: 400 million, 20 million and 256 MB.
   */
  constructor(module, library, { program = PROGRAM, tokens = TOKENS, questions = Infinity, renew = RENEW, seconds = SECONDS, steps, allocations, heap } = {}) {
    if (!(program <= MOST)) throw new Error(`a program may have at most ${MOST} bytes`)
    Object.assign(this, { module, library, program, tokens, questions, renew, seconds, limits: { steps, allocations, heap } })
    this.#open()
  }

  #open() {
    // No imports: the program reaches nothing but what `ask` answers.
    this.wasm = new WebAssembly.Instance(this.module, {}).exports
    this.handle = this.wasm.inblood_open(...this.#put(this.library))
    if (!this.handle) throw new Error("that's no library.pack")
    this.buffer = this.#put(new Uint8Array(65536))
    const globals = Object.values(this.wasm).filter((g) => g instanceof WebAssembly.Global && mutable(g))
    this.#start = { memory: new Uint8Array(this.wasm.memory.buffer).slice(), globals: globals.map((g) => [g, g.value]) }
    this.#used = this.#stale = false
  }

  // The compiler's allocator leaves free memory in pieces, so a run that starts where the last one ended may need
  // more memory than the one before. Each starts where the first one did, and needs no more memory than that one.
  #restore() {
    const memory = new Uint8Array(this.wasm.memory.buffer), { memory: start, globals } = this.#start
    memory.set(start)
    memory.fill(0, start.length)
    for (const [g, value] of globals) g.value = value
  }

  /**
   * Runs `main.run` of the package `main`, and returns its text. `packages` has for each name its
   * `source` and `deps`, and `shown: true` for one besides `main` whose source and values an error may show.
   * `testCaps`, from `TEST_CAPS`, are the capabilities that its tests have, as `test_caps` in a `package.blood`.
   * `provides` are names of layers of the package that the host provides: `main.run` runs inside a `provide` of all
   * of them, so it may have `needs` of their services, and only such a package may call `host.call`.
   * `files` has the package's other files by their paths in it, as `{ 'ui/view.blood': source }`: `source` is `NAME.blood`.
   * `host` answers the program, as `answering` takes it: `ask` for `host.ask`, and `call` for `host.call`.
   */
  async run(packages, host) { return this.#go(packages, host, false) }

  /**
   * Runs each `test` and `prop` of the package `main` and of those that are `shown`, as `blood test` does, and returns
   * a list of `{ package, name, outcome, text }` in the order of the source. `outcome` is 'passed', 'failed',
   * 'skipped' or 'refused', and `text` says why, for the program's author. A test that doesn't compile is 'refused',
   * and the others run. Throws `Wrong` when the program can't be read, or when the tests don't compile together.
   */
  async test(packages, host) { return JSON.parse(await this.#go(packages, host, true)) }

  async #go(packages, host, tests) {
    // Two at once would share the answers.
    if (this.#running) throw new Error('an engine runs one program at a time')
    const program = packed(packages, this.program, tests, this.limits)
    if (this.#stale || this.wasm.memory.buffer.byteLength > this.renew) this.#open()
    else if (this.#used) this.#restore()
    this.#used = this.#running = true
    try {
      return await this.#run(program, answering(host))
    } catch (e) {
      if (e instanceof Wrong) throw e
      // What stops the module in a call leaves its stack pointer where it was: it's set back before the next run, if
      // the module exports it.
      this.#stale = !this.#start.globals.length
      if (!(e instanceof WebAssembly.RuntimeError)) throw e
      if (this.#trap() === NO_MEMORY) throw wrong('memory', 'The program used too much memory.')
      throw new Error(`inblood is broken: ${e.message}`)
    } finally {
      this.#running = false
    }
  }

  async #run(program, answer) {
    // As a u64: Infinity is all of them.
    const questions = BigInt.asUintN(64, this.questions === Infinity ? -1n : BigInt(this.questions))
    // The time that the program computes, and not that of the answers.
    let spent = 0, from = performance.now()
    const count = () => { const now = performance.now(); spent += now - from; from = now; if (spent > this.seconds * 1000) throw late(this.seconds) }
    this.#give((handle, at, size) => this.wasm.inblood_start(handle, at, size, questions, BigInt(this.program), BigInt(this.tokens)), program)
    for (;;) {
      const code = this.wasm.inblood_step(this.handle)
      count()
      if (code === 0) continue
      const said = this.#read()
      if (code === DONE) return said
      if (code === WRONG) { this.wasm.inblood_detail(this.handle); throw new Wrong(said, JSON.parse(this.#read())) }
      if (code !== ASKS && code !== CALLS) throw new Error(`inblood is broken: ${said}`)
      const answered = bytes.encode(await answer(code, said))
      from = performance.now()
      this.#give(this.wasm.inblood_answer, answered)
    }
  }

  #trap() { return new DataView(this.wasm.memory.buffer).getUint32(this.wasm.__blood_last_trap_ptr() >>> 0, true) }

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
      if (from + n > MOST) throw wrong('too_big', 'The program said too much.')
      out += all.decode(new Uint8Array(this.wasm.memory.buffer, at, n), { stream: true })
    }
    return out + all.decode()
  }
}

const mutable = (g) => { try { g.value = g.value; return true } catch { return false } }

/**
 * An `Inblood` in a worker thread, of Node or of a browser. When a program computes for more than `seconds`,
 * checking included, this ends the worker, the program is `Wrong`, and a new worker opens the library again.
 * Use this one for programs that nobody trusts. The options are those of `Inblood`.
 */
export class InbloodWorker {
  #worker = null
  #running = false
  #stop = null
  #closed = false

  constructor(module, library, options = {}) {
    const { seconds = SECONDS, program = PROGRAM } = options
    if (!(program <= MOST)) throw new Error(`a program may have at most ${MOST} bytes`)
    Object.assign(this, { module, library, options, seconds })
    this.#open()
  }

  /** `ready` has the milliseconds that the worker took to open the library, once it has. A new worker has a new one. */
  #open() {
    const from = performance.now()
    this.ready = spawn(new URL('./worker.mjs', import.meta.url)).then((worker) => {
      this.#worker = worker
      return new Promise((resolve, reject) => {
        worker.listen((m) => m.type === 'ready' ? resolve(performance.now() - from) : reject(new Error(m.text)))
        // The worker's clock is this one.
        worker.send({ type: 'init', module: this.module, library: this.library, options: { ...this.options, seconds: Infinity } })
      }).finally(() => worker.idle())
    })
    this.ready.catch(() => {})
  }

  /** As `Inblood.run`. */
  async run(packages, host) { return this.#go(packages, host, false) }

  /** As `Inblood.test`. */
  async test(packages, host) { return JSON.parse(await this.#go(packages, host, true)) }

  async #go(packages, host, tests) {
    if (this.#running) throw new Error('an engine runs one program at a time')
    // Here, so that the host's mistake is a `TypeError` as it is of `Inblood`, and not the worker's.
    packed(packages, MOST, tests, this.options)
    this.#running = true
    try {
      await this.ready
      return await this.#run(packages, answering(host), tests)
    } finally {
      this.#running = false
    }
  }

  #run(packages, answer, tests) {
    const worker = this.#worker
    return new Promise((resolve, reject) => {
      let clock = null, over = false
      const end = (e, text) => { over = true; clearTimeout(clock); this.#stop = null; worker.idle(); e ? reject(e) : resolve(text) }
      // The worker may be in the middle of the program, so a new one takes its place.
      const anew = (e) => { worker.end(); if (!this.#closed) this.#open(); end(e) }
      // The clock stops while the program waits for an answer.
      const wind = () => { clock = setTimeout(() => anew(late(this.seconds)), this.seconds * 1000) }
      this.#stop = anew
      worker.listen(async (m) => {
        if (over) return
        clearTimeout(clock)
        if (m.type === 'ask') {
          let text
          try { text = await answer(m.code, m.question) } catch (e) { if (!over) anew(e); return }
          if (over) return
          wind()
          worker.send({ type: 'answer', text })
        } else if (m.type === 'done') end(null, m.text)
        else if (m.type === 'wrong') end(new Wrong(m.text, m.diagnostics))
        else if (m.type === 'broken') end(new Error(m.text))
        else anew(new Error(m.text))
      })
      worker.hold()
      wind()
      worker.send({ type: 'run', packages, tests })
    })
  }

  /** Stops the program that runs, whose `run` throws. A new worker takes the place of this one. */
  stop() { this.#stop?.(new Error('the program was stopped')) }

  /** Ends the worker, and the program that runs. */
  close() {
    this.#closed = true
    this.#stop?.(new Error('the engine is closed'))
    this.ready.then(() => this.#worker.end(), () => {})
  }
}

// A worker of the browser's, or of Node's, as one: messages in and out, and its end.
const spawn = async (url) => {
  if (globalThis.Worker) {
    const w = new Worker(url, { type: 'module' })
    return {
      send: (m) => w.postMessage(m),
      listen: (f) => { w.onmessage = ({ data }) => f(data); w.onerror = (e) => { e.preventDefault(); f({ type: 'gone', text: e.message || 'the worker failed' }) } },
      end: () => { w.onmessage = w.onerror = null; w.terminate() }, hold: () => {}, idle: () => {},
    }
  }
  const { Worker: NodeWorker } = await import('node:worker_threads')
  const w = new NodeWorker(url)
  let to = () => {}
  w.on('message', (m) => to(m))
  w.on('error', (e) => to({ type: 'gone', text: e.message }))
  w.on('exit', (code) => to({ type: 'gone', text: `the worker ended with ${code}` }))
  // Node waits for a worker only while it runs a program.
  return { send: (m) => w.postMessage(m), listen: (f) => { to = f }, end: () => { to = () => {}; w.terminate() }, hold: () => w.ref(), idle: () => w.unref() }
}

/** The capabilities that a host may give a package's tests with `testCaps`, as `inblood.TestCap` has them. */
export const TEST_CAPS = Object.freeze(['Clock'])

// The host's, not the program's: a mistake here isn't the program's author's.
const givable = (testCaps) => { for (const c of testCaps) if (!TEST_CAPS.includes(c)) throw new TypeError(`inblood can give tests only ${TEST_CAPS.join(', ')}, not ${JSON.stringify(c)}`) }

/**
 * A program, as `inblood.Program.unpacked` takes it: to call `main.run`, or with `tests` to run its tests. With
 * `turns`, its entry runs again each time it ends (`NativeTurns`).
 */
export const packed = (packages, most = MOST, tests = false, { steps, allocations, heap, turns = false, keep = false } = {}) => {
  // A program kept by a check before (`{ kept }`) runs without its source, with the limits given now.
  if (packages.kept instanceof Uint8Array) return packedKept(packages.kept, { steps, allocations, heap, turns })
  // Of the whole program, beside the first package's name.
  const limits = Object.entries({ steps, pieces: allocations, heap }).filter(([, n]) => n !== undefined).map(([k, n]) => {
    if (!Number.isSafeInteger(n) || n < 1) throw new TypeError(`${k} must be a whole number of at least 1`)
    return `/${k}:${n}`
  })
  if (turns) limits.push('/turns')
  if (keep) limits.push('/keep')
  const out = pack(Object.entries(packages).flatMap(([name, { source, deps = [], shown = false, testCaps = [], provides = [], files = {} }], i) => {
    // A space would make a name into a name and a package that it may use, and a slash into `/shown` or `/tests`.
    for (const n of [name, ...deps]) if (!/^[^\s\/\\]+$/.test(n)) throw wrong('name', `A package can't be named ${JSON.stringify(n)}.`)
    givable(testCaps)
    for (const l of provides) if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(l)) throw new TypeError(`${JSON.stringify(l)} isn't the name of a layer`)
    const more = Object.entries(files).flatMap(([path, text]) => {
      if (/[\s]/.test(path)) throw wrong('file', `The package ${name} can't have a file named ${JSON.stringify(path)}.`)
      return [`${name} /file:${path}`, text]
    })
    return [[name, ...deps, ...(shown ? ['/shown'] : []), ...(tests ? ['/tests'] : []), ...testCaps.map((c) => `/test_cap:${c}`), ...provides.map((l) => `/provide:${l}`), ...(i === 0 ? limits : [])].join(' '), source, ...more]
  }))
  if (out.length > most) throw wrong('too_big', `The program is too big: it may have ${most} bytes.`)
  return out
}

/** A program kept by a check of the native server's (what `keep` gave), with the limits of this run. */
export const packedKept = (kept, { steps, allocations, heap, turns = false } = {}) => {
  const words = Object.entries({ steps, pieces: allocations, heap }).filter(([, n]) => n !== undefined).map(([k, n]) => `/${k}:${n}`)
  return pack([['/kept', ...words, ...(turns ? ['/turns'] : [])].join(' '), kept])
}

const pack = (parts) => {
  const all = parts.map((p) => (p instanceof Uint8Array ? p : bytes.encode(p))), out = new Uint8Array(all.reduce((sum, p) => sum + 4 + p.length, 0)), view = new DataView(out.buffer)
  let at = 0
  for (const p of all) { view.setUint32(at, p.length, true); out.set(p, at + 4); at += 4 + p.length }
  return out
}
