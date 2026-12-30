// node js/times.mjs [RUNS]   (after NATIVE=1 ./build.sh): how long the parts of a request to the native server take,
// as medians in milliseconds, for a program that's the same as the base and for another that's an edit of it.
import { Native } from './native.mjs'

const at = (path) => new URL('../' + path, import.meta.url).pathname
const runs = Number(process.argv[2] ?? 20)
const program = (body) => ({ main: { source: `namespace main\npub fn main.run() -> str {\n${body}\n}\n`, deps: ['host'] } })
const base = program('"base ${1u64}"')
const kinds = { 'the same as the base': base, 'an edit of the base': program('let n: u64 = 6\n"${n * 7}"') }

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1] }
const said = []
const engine = new Native(at('work/native'), at('work/library.pack'), base, { times: (t) => said.push(t) })
try {
  console.log('| | fork | read | jail | check | run | all, from Node |')
  console.log('|---|---|---|---|---|---|---|')
  for (const [name, packages] of Object.entries(kinds)) {
    said.length = 0
    const all = []
    for (let i = 0; i < runs; i++) {
      const from = performance.now()
      await engine.run(packages)
      all.push(performance.now() - from)
      // Its times come on standard error, just before the answer.
      await new Promise((done) => setTimeout(done, 20))
    }
    const parts = ['fork', 'read', 'jail', 'check', 'run'].map((p) => median(said.map((t) => t[p])).toFixed(1))
    console.log(`| ${name} | ${parts.join(' | ')} | ${median(all).toFixed(1)} |`)
  }
} finally { engine.close() }
