// The other side of `InbloodWorker` in inblood.mjs: an `Inblood` in a worker thread, of Node or of a browser. It runs
// one program at a time, and `InbloodWorker` ends it to stop one.
import { ASKS, CALLS, Inblood, Wrong } from './inblood.mjs'

const web = typeof WorkerGlobalScope !== 'undefined'
const port = web ? globalThis : (await import('node:worker_threads')).parentPort
const say = (m) => port.postMessage(m)
let make = null, engine = null, answer = null

// Questions and calls cross as the text that they came in, and are answered where the host is.
const asking = (code) => (...said) => new Promise((resolve) => {
  answer = code === ASKS ? resolve : (text) => resolve(JSON.parse(text))
  say({ type: 'ask', code, question: code === ASKS ? said[0] : `${said[0]}\n${JSON.stringify(said[1])}` })
})
const host = { ask: asking(ASKS), call: asking(CALLS) }

const hear = async (data) => {
  if (data.type === 'init') {
    const { module, library, options } = data
    make = () => new Inblood(module, library, options)
    try { engine = make() } catch (e) { return say({ type: 'gone', text: e.message }) }
    say({ type: 'ready' })
  } else if (data.type === 'answer') {
    answer?.(data.text)
    answer = null
  } else if (data.type === 'run') {
    try {
      // The reports of the tests cross as the text that they came in.
      say({ type: 'done', text: data.tests ? JSON.stringify(await engine.test(data.packages, host)) : await engine.run(data.packages, host) })
    } catch (e) {
      const wrong = e instanceof Wrong
      // After anything but Wrong, an engine can't be trusted to run another program.
      if (!wrong) engine = make()
      say({ type: wrong ? 'wrong' : 'broken', text: e.message, diagnostics: e.diagnostics })
    }
  }
}
if (web) onmessage = ({ data }) => hear(data)
else port.on('message', hear)
