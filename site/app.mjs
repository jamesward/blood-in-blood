import { examples } from './examples.mjs'
import { InbloodWorker, Wrong } from './inblood.mjs'

const $ = (id) => document.getElementById(id)
const ui = { example: $('example'), about: $('about'), tabs: $('tabs'), source: $('source'), paint: $('paint'), run: $('run'), test: $('test'), stop: $('stop'), share: $('share'), status: $('status'), output: $('output') }

// What's on the page: for each package its source and deps, and which one is shown.
let packages = {}, shown = 'main', sample = {}

// The module is compiled once, and given to each worker. Stopping a program ends its worker.
const loaded = (async () => {
  const from = performance.now()
  const [module, library] = await Promise.all([
    WebAssembly.compileStreaming(fetch('inblood.wasm')),
    fetch('library.pack').then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)),
  ])
  $('imports').textContent = WebAssembly.Module.imports(module).length || 'none'
  return { module, library, ms: performance.now() - from }
})()
fetch('inblood.wasm', { method: 'HEAD' }).then((r) => { const n = Number(r.headers.get('content-length')); if (n) $('size').textContent = `${(n / 1e6).toFixed(1)} MB` }).catch(() => {})

let engine = null

// --- Highlighting ---------------------------------------------------------------------------
// bloodstain, in a module of its own that imports nothing: Blood's own `syntax` package reads the code.
// Until it has loaded, the code is shown without colours.
const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
let stain = null
const stained = (code) => {
  const w = stain, data = new TextEncoder().encode(code), at = w.blood_alloc(data.length || 1, 16) >>> 0
  new Uint8Array(w.memory.buffer, at, data.length).set(data)
  const handle = w.stain_html(at, data.length)
  w.blood_free(at, data.length || 1)
  const size = 65536, buf = w.blood_alloc(size, 16) >>> 0, text = new TextDecoder()
  let out = ''
  for (let from = 0, n; (n = w.stain_read(handle, BigInt(from), buf, size)); from += n) out += text.decode(new Uint8Array(w.memory.buffer, buf, n), { stream: true })
  w.stain_drop(handle)
  w.blood_free(buf, size)
  return out + text.decode()
}
// Ctrl+Enter calls `main.run` if there's one, and runs the tests if there isn't.
const first = () => (/\bfn\s+(main\.)?run\s*\(/.test(packages.main?.source ?? '') ? ui.run : ui.test)
const repaint = () => {
  for (const b of [ui.run, ui.test]) b.classList.toggle('primary', b === first())
  ui.paint.innerHTML = (stain ? stained(ui.source.value) : escape(ui.source.value)) + '\n'
  ui.paint.scrollTop = ui.source.scrollTop
  ui.paint.scrollLeft = ui.source.scrollLeft
}
WebAssembly.instantiateStreaming(fetch('stain.wasm'), {}).then(({ instance }) => { stain = instance.exports; repaint() }).catch(() => {})

ui.source.addEventListener('input', () => { packages[shown].source = ui.source.value; repaint() })
ui.source.addEventListener('scroll', () => { ui.paint.scrollTop = ui.source.scrollTop; ui.paint.scrollLeft = ui.source.scrollLeft })
ui.source.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); first().click() }
  else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '    ') }
})

// --- Programs ---------------------------------------------------------------------------------
const showTabs = () => {
  const names = Object.keys(packages)
  ui.tabs.replaceChildren(...(names.length < 2 ? [] : names.map((name) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('role', 'tab')
    b.setAttribute('aria-selected', String(name === shown))
    // As text: a shared program chooses the names.
    b.append(`${name}.blood `, el('small', null, `deps: ${packages[name].deps.join(', ') || 'none'}`))
    b.onclick = () => { shown = name; showTabs() }
    return b
  })))
  ui.source.value = packages[shown].source
  repaint()
}

const choose = async (example) => {
  ui.about.textContent = example.about
  sample = example.answers ?? {}
  const entries = await Promise.all(Object.entries(example.packages).map(async ([name, { file, deps }]) =>
    [name, { source: await fetch(`examples/${file}`).then((r) => r.text()), deps }]))
  packages = Object.fromEntries(entries)
  shown = 'main'
  showTabs()
}

for (const group of [...new Set(examples.map((e) => e.group))]) {
  const g = document.createElement('optgroup')
  g.label = group
  for (const e of examples.filter((x) => x.group === group)) g.append(new Option(e.title, e.id))
  ui.example.append(g)
}
ui.example.onchange = () => { history.replaceState(null, '', location.pathname); choose(examples.find((e) => e.id === ui.example.value)) }

// A shared program is in the hash: base64url of its packages as JSON.
const toHash = (p) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(p)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromHash = (h) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(h.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))))
ui.share.onclick = async () => {
  const url = `${location.origin}${location.pathname}#${toHash(packages)}`
  history.replaceState(null, '', url)
  try { await navigator.clipboard.writeText(url); ui.share.textContent = 'Copied' } catch { ui.share.textContent = 'In the address bar' }
  setTimeout(() => { ui.share.textContent = 'Share' }, 1800)
}

// --- Running -----------------------------------------------------------------------------------
const status = (text, running = false) => { ui.status.textContent = text; document.body.classList.toggle('running', running) }
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`

const asked = (question) => new Promise((resolve) => {
  const row = el('form', 'answer')
  const input = el('input')
  input.value = Object.hasOwn(sample, question) ? sample[question] : ''
  input.setAttribute('aria-label', question)
  row.append(el('span', 'q', `? ${question}`), input, el('button', null, 'Answer'))
  row.onsubmit = (e) => {
    e.preventDefault()
    row.classList.add('given')
    input.readOnly = true
    row.querySelector('button').remove()
    resolve(input.value)
  }
  ui.output.append(row)
  input.focus()
  input.select()
  status('The program asks you a question.')
})

let frames = null
const play = (all) => {
  const pre = el('pre', 'art')
  ui.output.append(pre)
  let i = 0
  const tick = () => { pre.textContent = all[i]; i = (i + 1) % all.length }
  tick()
  frames = setInterval(tick, 120)
}

// How long a program may compute, not counting the time that it waits for an answer. A WebAssembly module has no
// clock, so InbloodWorker ends the worker that runs it.
const LIMIT = 30
let stopped = false

// Blood's own `verify`, for a program that names it and doesn't bring one. It's 350 kB, so no tab or link has it.
let verify = null
const whole = async () => {
  const program = Object.fromEntries(Object.entries(packages).map(([name, { source, deps }]) => [name, { source, deps }]))
  if (program.verify || !Object.values(program).some(({ deps }) => deps.includes('verify'))) return program
  verify ??= await fetch('verify.blood').then((r) => { if (!r.ok) throw new Error(`verify.blood: ${r.status}`); return r.text() })
  return { verify: { source: verify, deps: [], shown: true }, ...program }
}

const MARKS = { passed: '✓', failed: '✗', skipped: '–', refused: '⊘' }
const told = (reports) => {
  for (const { name, outcome, text } of reports) {
    const row = el('div', `report ${outcome}`)
    row.append(el('p', null, `${MARKS[outcome]} ${name}`))
    if (text) row.append(el('pre', null, text))
    ui.output.append(row)
  }
  return ['passed', 'failed', 'skipped', 'refused'].map((o) => [reports.filter((r) => r.outcome === o).length, o]).filter(([n]) => n).map(([n, o]) => `${n} ${o}`).join(', ')
}

const run = async (tests) => {
  clearInterval(frames)
  ui.output.replaceChildren()
  ui.run.disabled = ui.test.disabled = true
  ui.stop.disabled = false
  status('Checking and running…', true)
  const from = performance.now(), ready = engine.ready
  stopped = false
  try {
    const program = await whole(), ask = async (question) => {
      const answer = await asked(question)
      status('Checking and running…', true)
      return answer
    }
    if (tests) {
      const count = told(await engine.test(program, ask))
      status(`${count} in ${seconds(performance.now() - from)}.`)
    } else {
      const text = await engine.run(program, ask)
      const all = text.split('\f').filter((f) => f.length)
      if (all.length > 1) play(all)
      else ui.output.append(el('pre', /[@#%●]/.test(text) && text.includes('\n') ? 'said art' : 'said', text))
      status(`Done in ${seconds(performance.now() - from)}.`)
    }
  } catch (e) {
    if (stopped) ui.output.append(el('p', 'note', 'Stopped. The worker that ran it is gone, and a new one takes its place.'))
    else if (e instanceof Wrong) {
      const box = el('pre', 'wrong')
      box.append(el('span', 'label', 'Wrong: the program is at fault'), e.message)
      ui.output.append(box)
      status(`Refused in ${seconds(performance.now() - from)}.`)
    } else {
      const box = el('pre', 'broken')
      box.append(el('span', 'label', 'Broken: a fault of inblood, or of this page'), e.message)
      ui.output.append(box)
      status('Broken.')
    }
  } finally {
    // A program that took too long, or was stopped, ended its worker.
    if (engine.ready !== ready) {
      ui.stop.disabled = true
      status('Starting a new worker…', true)
      try { status(`Ready again in ${seconds(await engine.ready)}.`) } catch (e) { status(`Couldn't start: ${e.message}`) }
    }
    ui.run.disabled = ui.test.disabled = false
    ui.stop.disabled = true
  }
}

ui.run.onclick = () => run(false)
ui.test.onclick = () => run(true)
ui.stop.onclick = () => { stopped = true; engine.stop() }

// --- Start ---------------------------------------------------------------------------------------
if (location.hash.length > 1) {
  try {
    packages = fromHash(location.hash.slice(1))
    if (!packages.main) throw new Error('no main')
    ui.about.textContent = 'A shared program.'
    ui.example.value = ''
    showTabs()
  } catch { await choose(examples[0]) }
} else await choose(examples[0])

try {
  const { module, library, ms: load } = await loaded
  status('Opening the library…', true)
  // Each question starts the program over, and a person answers it.
  engine = new InbloodWorker(module, library, { questions: 100, seconds: LIMIT })
  const ms = await engine.ready
  status(`Ready. Downloaded and compiled in ${seconds(load)}, library opened in ${seconds(ms)}.`)
  ui.run.disabled = ui.test.disabled = false
} catch (e) {
  status(`Couldn't start: ${e.message}`)
}
