// Runs Blood that nobody trusts in work/native, from Node on Linux. jail/jail.c has the protocol.
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { ASKS, CALLS, DIAGNOSTICS, DONE, KEPT, MOST, PROGRAM, SECONDS, TOKENS, WRONG, answering, packed, wrong, Wrong } from './inblood.mjs'

export class Native {
  #next = 0
  #ended = new Map()
  // Why the server is gone, once it is.
  #gone = ''
  #said = []
  // What the server said that isn't taken yet, and the relayed processes by name.
  #out = Buffer.alloc(0)
  #relays = new Map()

  /**
   * `base` is a small program like those to come, as `run` takes it. `jobs` run at once, each for `seconds` and in
   * `megabytes` of memory, checking included. `program`, `tokens`, `questions`, `steps`, `allocations` and `heap` are
   * as for `Inblood`. `times`, a
   * function, gets for each run how many milliseconds its parts took: `fork`, `read` (the program), `jail` (locking
   * the process in), `check` and `run`, which has the time of the answers too.
   */
  constructor(path, library, base, { jobs = 1, seconds = SECONDS, megabytes = 1100, program = PROGRAM, tokens = TOKENS, questions = Infinity, times = null, steps, allocations, heap } = {}) {
    if (!(program <= MOST)) throw new Error(`a program may have at most ${MOST} bytes`)
    Object.assign(this, { program, questions, limits: { steps, allocations, heap } })
    this.dir = mkdtempSync(join(tmpdir(), 'inblood-'))
    writeFileSync(join(this.dir, 'base'), packed(base))
    const env = times ? { ...process.env, INBLOOD_TIMES: '1' } : process.env
    this.server = spawn(path, [library, join(this.dir, 'base'), String(jobs), String(seconds), String(megabytes), String(program), String(tokens)], { stdio: ['pipe', 'pipe', times ? 'pipe' : 'inherit'], env })
    if (times) {
      createInterface({ input: this.server.stderr }).on('line', (line) => {
        const said = /^inblood times \S+: fork (\S+) read (\S+) jail (\S+) check (\S+) run (\S+) ms$/.exec(line)
        if (!said) return process.stderr.write(line + '\n')
        const [fork, read, jail, check, run] = said.slice(1).map(Number)
        times({ fork, read, jail, check, run })
      })
    }
    this.server.stdout.on('data', (part) => { this.#out = Buffer.concat([this.#out, part]); this.#lines() })
    this.server.stdin.on('error', () => {})
    this.server.on('error', (e) => this.#end(e.message))
    this.server.on('close', () => this.#end(['the server ended', ...this.#said].join('\n')))
  }

  // A line at a time: "OUT exit N" of a run, or "@NAME SIZE" and what a relayed process said, or its end.
  #lines() {
    for (;;) {
      const at = this.#out.indexOf(10)
      if (at < 0) return
      const line = this.#out.subarray(0, at).toString(), [out, how, n] = line.split(' '), relay = this.#relays.get(out)
      if (relay && n === undefined) {
        const size = Number(how)
        if (this.#out.length < at + 1 + size) return
        relay.feed(this.#out.subarray(at + 1, at + 1 + size))
        this.#out = this.#out.subarray(at + 1 + size)
        continue
      }
      this.#out = this.#out.subarray(at + 1)
      if (relay) { this.#relays.delete(out); relay.end(`the process ended: ${how} ${n}`); continue }
      // It says so when it can't check the base.
      if (!this.#ended.has(out)) { if (line !== 'ready') this.#said.push(line); continue }
      this.#ended.get(out)(`${how} ${n}`)
      this.#ended.delete(out)
    }
  }

  #end(why) {
    this.#gone ||= why
    for (const end of this.#ended.values()) end(this.#gone)
    this.#ended.clear()
    for (const relay of this.#relays.values()) relay.end(this.#gone)
    this.#relays.clear()
  }

  /**
   * A program of turns, as `NativeTurns`, in a process of this server's, which relays what it says and hears: many
   * share the server's memory, and don't count among its `jobs`. It lasts `seconds`.
   */
  turns(packages, { seconds = SECONDS, steps, allocations, heap, keep = null } = {}) {
    if (this.#gone) throw new Error(this.#gone)
    const name = `@${this.#next++}`, at = join(this.dir, name.slice(1))
    writeFileSync(at, packed(packages, this.program, false, { steps, allocations, heap, turns: true, keep: !!keep }))
    const server = this.server
    const turns = new Turns(
      (bytes) => { server.stdin.write(`${name} ${bytes.length}\n`); server.stdin.write(bytes) },
      () => { if (this.#relays.has(name)) server.stdin.write(`${name} end\n`); rmSync(at, { force: true }) }, keep)
    this.#relays.set(name, turns)
    server.stdin.write(`${at} ${name} ${Math.max(1, Math.ceil(seconds))}\n`)
    return turns
  }

  /**
   * As `Inblood.run`, but many may run at once. When the server is gone, make a new `Native`. `keep`, a function,
   * gets the program as checked, bytes that a later run takes in place of its source (`{ kept }` as `packages`),
   * and that runs then without being checked again.
   */
  async run(packages, host, { keep = null } = {}) { return this.#run(packages, host, false, keep) }

  /** As `Inblood.test`, but many may run at once. */
  async test(packages, host) { return JSON.parse(await this.#run(packages, host, true)) }

  async #run(packages, host, tests, keep = null) {
    const answer = answering(host)
    if (this.#gone) throw new Error(this.#gone)
    const at = join(this.dir, String(this.#next++)), out = at + '.out', into = at + '.in'
    writeFileSync(at, packed(packages, this.program, tests, { ...this.limits, keep: !!keep }))
    execFileSync('mkfifo', [out, into])
    // Kept open for as long as the process may write: then its end is the end of what's read.
    const held = openSync(out, constants.O_RDWR), heldIn = openSync(into, constants.O_RDWR)
    const from = new Socket({ fd: openSync(out, constants.O_RDONLY | constants.O_NONBLOCK), writable: false })
    const to = new Socket({ fd: openSync(into, constants.O_WRONLY | constants.O_NONBLOCK), readable: false })
    to.on('error', () => {})
    let how = ''
    const ended = new Promise((done) => this.#ended.set(out, done)).then((said) => { how = said; closeSync(held) })
    this.server.stdin.write(`${at} ${out} ${into}\n`)
    try {
      // The parts are joined only when all has come: joining each to the ones before costs this process time
      // that grows with the square of what the program says.
      let parts = [], have = 0, size = -1, code = 0, over = false, asked = 0, diagnostics
      for await (const part of from) {
        // Read to the end, so that the process isn't left waiting to write.
        if (over) continue
        parts.push(part); have += part.length
        // A part can end one message and hold the next, as what's wrong as data comes just before its text.
        for (;;) {
          if (size < 0) {
            const said = Buffer.concat(parts), line = said.indexOf(10)
            parts = [said]
            if (line < 0 && have <= 32) break
            ;[code, size] = said.subarray(0, line).toString().split(' ').map(Number)
            if (line < 0 || !(size >= 0)) throw new Error("inblood is broken: that's no reply")
            if (size > MOST) { over = true; parts = []; break }
            parts = [said.subarray(line + 1)]; have = parts[0].length
          }
          if (have < size) break
          const said = Buffer.concat(parts), text = said.subarray(0, size).toString()
          if (code === KEPT) keep?.(Buffer.from(said.subarray(0, size)))
          parts = [said.subarray(size)]; have = parts[0].length; size = -1
          if (code === KEPT) continue
          if (code === DONE) return text
          if (code === DIAGNOSTICS) { diagnostics = JSON.parse(text); continue }
          if (code === WRONG) throw new Wrong(text, diagnostics)
          if (code !== ASKS && code !== CALLS) throw new Error(`inblood is broken: ${text}`)
          if (++asked > this.questions) throw wrong('questions', `The program asked more than ${this.questions} questions.`)
          const answered = Buffer.from(await answer(code, text))
          to.write(`${answered.length}\n`); to.write(answered)
        }
      }
      if (over) throw wrong('too_big', 'The program said too much.')
      if (how === 'signal 14' || how === 'signal 24') throw wrong('time', 'The program took too long.')
      throw new Error(`the process said nothing more: ${how}`)
    } finally {
      from.destroy(); to.destroy()
      closeSync(heldIn)
      await ended
      for (const f of [at, out, into]) rmSync(f)
    }
  }

  close() { this.server.stdin.end(); rmSync(this.dir, { recursive: true }) }
}

// A program of turns over something that carries its bytes: `send` gives it bytes, and `stop` ends it.
class Turns {
  #said = Buffer.alloc(0)
  // What the process said that nobody has taken yet, and who waits for it.
  #heard = []
  #waiting = []
  #gone = ''

  constructor(send, stop, keep = null) { Object.assign(this, { send, stop, keep }) }

  // What the process said, a message at a time, to whoever waits.
  feed(part) {
    this.#said = Buffer.concat([this.#said, part])
    for (;;) {
      const line = this.#said.indexOf(10)
      if (line < 0) { if (this.#said.length > 32) this.end("inblood is broken: that's no reply"); return }
      const [code, size] = this.#said.subarray(0, line).toString().split(' ').map(Number)
      if (!(size >= 0 && size <= MOST)) return this.end("inblood is broken: that's no reply")
      if (this.#said.length < line + 1 + size) return
      const body = this.#said.subarray(line + 1, line + 1 + size), text = body.toString()
      this.#said = this.#said.subarray(line + 1 + size)
      if (code === KEPT) { this.keep?.(Buffer.from(body)); continue }
      const w = this.#waiting.shift()
      if (w) w.resolve({ code, text }); else this.#heard.push({ code, text })
    }
  }

  end(why) {
    this.#gone ||= why
    for (const w of this.#waiting.splice(0)) w.reject(new Error(this.#gone))
  }

  #next() {
    if (this.#heard.length) return Promise.resolve(this.#heard.shift())
    if (this.#gone) return Promise.reject(new Error(this.#gone))
    return new Promise((resolve, reject) => this.#waiting.push({ resolve, reject }))
  }

  /** Runs one turn: `host` answers it, as `answering` takes it, and what its entry returned comes back. */
  async turn(host) {
    const answer = answering(host)
    let diagnostics
    for (;;) {
      const { code, text } = await this.#next()
      if (code === DONE) return text
      if (code === DIAGNOSTICS) { diagnostics = JSON.parse(text); continue }
      if (code === WRONG) throw new Wrong(text, diagnostics)
      if (code !== ASKS && code !== CALLS) throw new Error(`inblood is broken: ${text}`)
      const answered = Buffer.from(await answer(code, text))
      this.send(Buffer.concat([Buffer.from(`${answered.length}\n`), answered]))
    }
  }

  close() { this.end('closed'); this.stop() }
}

/**
 * A program whose entry runs again each time it ends, as a game's turns, in a server of its own: checked once, as an
 * edit of `base`, and then each `turn` is a run of it from its start, with its own `steps`, `allocations` and `heap`.
 * It lasts `seconds`, checking included, after which `turn` fails: make a new `NativeTurns`. `Native.turns` is the
 * same in a process of a server that many share.
 */
export class NativeTurns {
  constructor(path, library, base, packages, { seconds = SECONDS, megabytes = 1100, program = PROGRAM, tokens = TOKENS, steps, allocations, heap } = {}) {
    this.native = new Native(path, library, base, { jobs: 1, seconds, megabytes, program, tokens })
    this.turns = this.native.turns(packages, { seconds, steps, allocations, heap })
  }

  /** Runs one turn: `host` answers it, as `answering` takes it, and what its entry returned comes back. */
  turn(host) { return this.turns.turn(host) }

  close() { this.turns.close(); this.native.close() }
}
