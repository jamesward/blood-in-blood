// The other side of `InbloodWorker` in inblood.mjs: an `Inblood` in a worker thread, of Node or of a browser. It runs
// one program at a time, and `InbloodWorker` ends it to stop one.
import { Inblood, Wrong } from './inblood.mjs'

const web = typeof WorkerGlobalScope !== 'undefined'
const port = web ? globalThis : (await import('node:worker_threads')).parentPort
const say = (m) => port.postMessage(m)
let make = null, engine = null, answer = null

const ask = (question) => new Promise((resolve) => { answer = resolve; say({ type: 'ask', question }) })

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
      say({ type: 'done', text: data.tests ? JSON.stringify(await engine.test(data.packages, ask)) : await engine.run(data.packages, ask) })
    } catch (e) {
      const wrong = e instanceof Wrong
      // After anything but Wrong, an engine can't be trusted to run another program.
      if (!wrong) engine = make()
      say({ type: wrong ? 'wrong' : 'broken', text: e.message })
    }
  }
}
if (web) onmessage = ({ data }) => hear(data)
else port.on('message', hear)
