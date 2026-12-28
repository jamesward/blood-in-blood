// Runs Blood that nobody trusts in work/native, from Node on Linux. jail/jail.c has the protocol.
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, constants, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { packed, Wrong } from './inblood.mjs'

export class Native {
  #next = 0
  #ended = new Map()
  // Why the server is gone, once it is.
  #gone = ''
  #said = []

  /** `base` is a small program like those to come, as `run` takes it. */
  constructor(path, library, base, { jobs = 1, seconds = 25 } = {}) {
    this.dir = mkdtempSync(join(tmpdir(), 'inblood-'))
    writeFileSync(join(this.dir, 'base'), packed(base))
    this.server = spawn(path, [library, join(this.dir, 'base'), String(jobs), String(seconds)], { stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: this.server.stdout }).on('line', (line) => {
      const [out, how, n] = line.split(' ')
      // It says so when it can't check the base.
      if (!this.#ended.has(out)) { if (line !== 'ready') this.#said.push(line); return }
      this.#ended.get(out)(`${how} ${n}`)
      this.#ended.delete(out)
    })
    this.server.stdin.on('error', () => {})
    this.server.on('error', (e) => this.#end(e.message))
    this.server.on('close', () => this.#end(['the server ended', ...this.#said].join('\n')))
  }

  #end(why) {
    this.#gone ||= why
    for (const end of this.#ended.values()) end(this.#gone)
    this.#ended.clear()
  }

  /** As `Inblood.run`, but many may run at once. When the server is gone, make a new `Native`. */
  async run(packages, ask = () => { throw new Error('the program asks, and nobody answers') }) {
    if (this.#gone) throw new Error(this.#gone)
    const at = join(this.dir, String(this.#next++)), out = at + '.out', into = at + '.in'
    writeFileSync(at, packed(packages))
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
      let said = Buffer.alloc(0), size = -1, code = 0
      for await (const part of from) {
        said = Buffer.concat([said, part])
        if (size < 0) {
          const line = said.indexOf(10)
          if (line < 0) continue
          ;[code, size] = said.subarray(0, line).toString().split(' ').map(Number)
          said = said.subarray(line + 1)
        }
        if (said.length < size) continue
        const text = said.subarray(0, size).toString()
        said = said.subarray(size); size = -1
        if (code === 1) return text
        if (code === 2) throw new Wrong(text)
        if (code !== 3) throw new Error(`inblood is broken: ${text}`)
        const answer = Buffer.from(await ask(text))
        to.write(`${answer.length}\n`); to.write(answer)
      }
      if (how === 'signal 14' || how === 'signal 24') throw new Wrong('The program took too long.')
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
