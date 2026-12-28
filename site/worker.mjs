// Runs one program at a time, off the page's thread. The page terminates this worker to stop one.
import { Inblood, Wrong } from './inblood.mjs'

let engine = null, module = null, library = null, answer = null
// Each question starts the program over, and a person answers it.
const make = () => new Inblood(module, library, { questions: 100 })

const ask = (question) => new Promise((resolve) => { answer = resolve; postMessage({ type: 'ask', question }) })

onmessage = async ({ data }) => {
  if (data.type === 'init') {
    ({ module, library } = data)
    const from = performance.now()
    engine = make()
    postMessage({ type: 'ready', ms: performance.now() - from })
  } else if (data.type === 'answer') {
    answer?.(data.text)
    answer = null
  } else if (data.type === 'run') {
    const from = performance.now()
    try {
      const text = await engine.run(data.packages, ask)
      postMessage({ type: 'done', text, ms: performance.now() - from })
    } catch (e) {
      const wrong = e instanceof Wrong
      // After anything but Wrong, an engine can't be trusted to run another program.
      if (!wrong) engine = make()
      postMessage({ type: wrong ? 'wrong' : 'broken', text: e.message, ms: performance.now() - from })
    }
  }
}
