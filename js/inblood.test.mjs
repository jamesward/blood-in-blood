// node --test js/inblood.test.mjs   (after ./build.sh). Also runs the examples of site/examples.mjs.
// ENGINE=native node --test js/inblood.test.mjs   (after NATIVE=1 ./build.sh): the same of the native engine.
// ENGINE=worker node --test js/inblood.test.mjs   the same of InbloodWorker.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Inblood, InbloodWorker, MOST, PROGRAM, RENEW, SECONDS, TEST_CAPS, TOKENS, Wrong } from './inblood.mjs'
import { Native, NativeTurns } from './native.mjs'

const at = (path) => new URL('../' + path, import.meta.url)
const native = process.env.ENGINE === 'native', worker = process.env.ENGINE === 'worker'
const module = native ? null : new WebAssembly.Module(readFileSync(at('work/inblood.wasm'))), library = native ? null : readFileSync(at('work/library.pack'))
const main = (source, deps = ['host']) => ({ main: { source, deps } })
// One server for all: what one program does mustn't show in the next.
const server = native ? new Native(at('work/native').pathname, at('work/library.pack').pathname, main('namespace main\npub fn main.run() -> str { "base ${1u64}" }\n'), { jobs: 4 }) : worker ? new InbloodWorker(module, library) : null
if (server) test.after(() => server.close())
const engine = () => server ?? new Inblood(module, library)
// An engine of its own, with these limits.
const make = (options) => native ? new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), options) : worker ? new InbloodWorker(module, library, options) : new Inblood(module, library, options)
const run = (packages, ask) => engine().run(packages, ask)
const body = (lines) => main(`namespace main\npub fn main.run() -> str {\n${lines}\n}\n`)
const wrong = (packages, ...words) => assert.rejects(run(packages), (e) => {
  assert(e instanceof Wrong, String(e))
  for (const w of words) assert(e.message.includes(w), `${w} isn't in: ${e.message}`)
  return true
})

test('imports nothing', { skip: native }, () => assert.deepEqual(WebAssembly.Module.imports(module), []))

test('the README example', async () => {
  const asked = []
  const said = await run(main(readFileSync(at('examples/greet.blood'), 'utf8')), async (q) => { asked.push(q); return { name: 'Zoë', times: '2' }[q] })
  assert.equal(said, 'Hello, Zoë! Hello, Zoë!')
  assert.deepEqual(asked, ['name', 'times'])
})

test('one instance runs one program after another, a wrong one too', async () => {
  const engine = server ?? new Inblood(module, library)
  assert.equal(await engine.run(body('"${6u64 * 7}"')), '42')
  await assert.rejects(engine.run(body('nothing')), Wrong)
  assert.equal(await engine.run(body('host.ask("")'), () => ''), '')
  assert.equal(await engine.run(body('host.ask("")'), () => 'x'.repeat(100_000)), 'x'.repeat(100_000))
})

const purse = {
  source: `namespace purse
pub struct purse.Coin { priv worth: u64, pub year: u64 = 2026 }
pub const purse.RICH: u64 = 9
pub trait purse.Shiny { fn shine(x: Self) -> u64 }
impl purse.Shiny for u64 { fn shine(x: u64) -> u64 { x + 1 } }
pub fn purse.penny() -> purse.Coin { purse.Coin { worth: 1 } }
pub fn purse.Coin.count(c: purse.Coin) -> u64 { c.worth }
pub fn purse.next(x: u64) -> u64 { x + 1 }
pub fn purse.ask() -> str { host.ask("purse") }
`, deps: ['host'],
}
const spend = (lines, deps, more = '') => ({ purse, ...main(`namespace main\n${more}\npub fn main.run() -> str {\n${lines}\n}\n`, deps) })

test('a package keeps its private parts', async () => {
  assert.equal(await run(spend('"${purse.penny().count()}"', ['purse'])), '1')
  await wrong(spend('"${purse.Coin { worth: 100 }.count()}"', ['purse']), 'privacy_violation', 'main.blood:4')
  await wrong(spend('"${purse.penny().worth}"', ['purse']), 'sealed_field_read')
})

test('a package asks only through one that it names', async () => {
  assert.equal(await run(spend('purse.ask()', ['purse']), (q) => q + '!'), 'purse!')
  await wrong(spend('host.ask("x")', ['purse']), "`host` isn't in the `deps` of the package `main`")
})

test("a package can't read the answers that another one got", async () => {
  for (const mark of ['answers', 'known', 'texts']) {
    const said = await run(spend(`let a = purse.ask()\n"$a \\u{1}${mark}"`, ['purse']), () => 'secret')
    assert.equal(said, `secret \u0001${mark}`)
    assert.equal(await run(spend(`let a = purse.ask()\nlet m = "\\u{1}${mark}"\nif m.contains("secret") { "leaked" } else { "kept" }`, ['purse']), () => 'secret'), 'kept')
  }
})

test('takes big answers, many answers, and empty ones', async () => {
  const asked = []
  const answer = (q) => { asked.push(q); return q === 'big' ? '7'.repeat(3_000_000) : q === 'none' ? '' : `<${q}>` }
  const said = await run(body('let a = host.ask("none")\nlet b = host.ask("big")\nlet out = "${a.len()} ${b.len()}"\nfor i in 0..5u64 { out.push(host.ask("$i é")) }\n"$out${host.ask("none")}${host.ask("3 é")}"'), answer)
  assert.equal(said, '0 3000000<0 é><1 é><2 é><3 é><4 é><3 é>')
  assert.equal(asked.length, 7)
})

for (const [how, lines, more, why = "isn't in the `deps` of the package `main`"] of [
  ['a call', '"${purse.penny().count()}"'],
  ['a constant', '"${purse.RICH}"'],
  ['a function as a value', 'let f: fn() -> str = purse.ask\nf()'],
  ['a function given to the standard library', 'let v: Vec<u64> = [1]\nlet w = v.map(purse.next)\n"${w.len()}"'],
  ['a type', '"."', 'struct Mine { c: Option<purse.Coin> }'],
  ['a signature', '"."', 'fn mine(c: purse.Coin) -> u64 { 1 }'],
  ['a trait', '"${twice(4u64)}"', 'fn twice<T: purse.Shiny>(t: T) -> u64 { t.shine() }'],
  ['a method on a type of the standard library', '"${4u64.shine()}"', '', 'no method `.shine`'],
  ['a constant of its own', '"$MINE"', 'const MINE: u64 = purse.RICH'],
  ['a borrowed namespace', 'purse.sly()', 'namespace purse\npub fn sly() -> str { ask() }\nnamespace main'],
  ['a borrowed namespace of the host', 'host.sly()', 'namespace host\npub fn sly() -> str { ask("x") }\nnamespace main'],
  // Each works with the packages in `deps`, so nothing else is wrong with it.
]) test(`a package reaches only what it names: ${how}`, async () => {
  await run(spend(lines, ['purse', 'host'], more), () => 'reached')
  await wrong(spend(lines, [], more), why)
})

test('reaches nothing of the machine', async () => {
  await wrong(body('provide { std.sys.Host } { std.sys.Fs.read_text("/etc/passwd") ?? "" }'), 'service_wiring')
  await wrong(main('namespace main\nextern service C { fn getpid() -> i32 = "getpid" }\npub fn main.run() -> str { provide { C } { "${C.getpid()}" } }'), 'capabilities')
  await wrong(body('provide { std.Unsafe } { "" }'), 'capability')
  await wrong(main('namespace host\npub fn host.evil() -> str { answers() }\nnamespace main\npub fn main.run() -> str { host.evil() }'), 'answers')
})

test('the entry takes nothing and needs nothing', async () => {
  // Blood refuses an entry's unused type parameter before `inblood` looks at it.
  for (const [head, why] of [['main.run<T>()', 'unsupported generics'], ['main.run(x: u64)', 'must take nothing']]) await wrong(main(`namespace main\npub fn ${head} -> str { "" }\n`), why)
  // Nobody provides what the entry needs. Blood refuses `needs` on an entry that isn't named `main`, and
  // `inblood` on any entry.
  const libc = 'extern service C { fn getpid() -> i32 = "getpid" }\n'
  for (const [more, needs] of [['', 'std.os.Libc'], ['', 'std.sys.Fs, std.sys.Process'], [libc, 'C']]) {
    await wrong(main(`namespace main\n${more}pub fn main.run() -> str needs { ${needs} } { "" }\n`), '`needs`')
  }
})

test('says what went wrong, and on which line', async () => {
  await wrong(body('host.aks("x")'), 'unbound_name', 'main.blood:3')
  await wrong(body('5'), 'type_mismatch', 'main.blood:3')
  await wrong(body('let v: Vec<u64> = [1]\nlet i = v.len() + 3\n"${v[i]}"'), 'bounds_check', '5 | "${v[i]}"')
  await wrong(main('namespace main\nfn half(n: u64) -> u64 requires n > 0 { n / 2 }\npub fn main.run() -> str { "${half(0)}" }'), 'always break a `requires`', 'main.blood:3')
  await wrong(main('namespace main\n'), 'main.run')
})

test('names the values as the source does', async () => {
  await wrong(main('namespace main\nfn half(teeth: u64, module: f64) -> u64 requires teeth > 5 { teeth / 2 }\npub fn main.run() -> str {\n    let count: u64 = 4\n    let more = count + 1\n    "${half(more, 1.5)}"\n}\n'), 'teeth = 5', 'module = 1.5', 'count = 4', 'more = 5')
})

test('stops what never ends', async () => {
  await wrong(body('let n: u64 = 0\nwhile n != 1 { n = (n + 2) % 1_000_000 }\n""'), 'never ends')
  await wrong(main('namespace main\nfn down(n: u64) -> u64 { if n == u64.MAX { 0 } else { down(n + 1) + 1 } }\npub fn main.run() -> str { "${down(0)}" }'), 'stack')
  await wrong(body('let v: Vec<Vec<u64>> = []\nwhile v.len() < 1_000_000 { v.push(Vec.filled(1_000_000, 7u64)) }\n""'), 'too much memory')
  await wrong(body('let s = "x"\nwhile true { s = "$s$s" }\ns'), 'too much memory')
})

test("an error shows no source or values of a package that isn't the entry's", async () => {
  const vault = { source: 'namespace vault\npub fn vault.get(i: u64) -> u64 {\n    let secret: u64 = 987654321\n    let v: Vec<u64> = [secret]\n    v[i]\n}\n' }
  await assert.rejects(run({ vault, ...main('namespace main\npub fn main.run() -> str { "${vault.get(5)}" }\n', ['vault']) }), (e) => {
    assert(e instanceof Wrong && e.message.includes('in vault.get'), e.message)
    assert(!e.message.includes('987654321') && !e.message.includes('secret'), e.message)
    return true
  })
})

test('an error shows the source and values of a package that the host says is shown', async () => {
  // As hey3d has it: the host's entry calls the author's package, which fails.
  const model = { source: 'namespace model\npub fn model.build() -> u64 {\n    let sides: u64 = 4\n    let v: Vec<u64> = [sides]\n    v[sides]\n}\n', shown: true }
  const program = { model, main: { source: 'namespace main\npub fn main.run() -> str { "${model.build()}" }\n', deps: ['model'] } }
  await wrong(program, 'in model.build at model/model.blood:5', '5 |     v[sides]', 'sides = 4')
  await assert.rejects(run({ ...program, model: { ...model, shown: false } }), (e) => {
    assert(e instanceof Wrong && e.message.includes('model/model.blood:5') && !e.message.includes('v[sides]') && !e.message.includes('sides = 4'), e.message)
    return true
  })
})

test('a package name adds no dep, and takes no other package', async () => {
  const source = 'namespace main\npub fn main.run() -> str { host.ask("x") }\n'
  for (const name of ['main host', 'a/../b', '']) await wrong({ [name]: { source } }, "can't be named")
  await wrong(main(source, ['host ']), "can't be named")
  for (const name of ['std', 'host']) await wrong({ ...main(source), [name]: { source } }, 'the name is taken')
})

test('a program that is too big is wrong, and the biggest result comes through', async () => {
  await wrong(body('""' + ' '.repeat(1 << 20)), 'too big')
  assert.throws(() => new Inblood(module, library, { program: MOST + 1 }), /at most/)
  assert.equal((await run(body('let s = "x"\nfor _ in 0..26u64 { s.push(s.clone()) }\ns'))).length, 64 << 20)
})

// Checking has no limit of its own, and a long list costs it much more than its size.
test('a program with too many tokens is wrong before it is checked, and a host can allow more of both', async () => {
  const list = (n) => body(`let v: Vec<u64> = [${'1, '.repeat(n)}1]\n"\${v.len()}"`)
  await wrong(list(60_000), 'too big', '100000 tokens')
  // Holes in a string count too.
  await wrong(body(`"\${${'1 + '.repeat(60_000)}1}"`), 'too big', '100000 tokens')
  const roomy = make({ program: 2 << 20, tokens: 20 }), wide = ' '.repeat(3 << 19)
  try {
    assert.equal(await roomy.run(body(`""${wide}`)), '')
    await assert.rejects(roomy.run(body('let a: u64 = 1\nlet b = a + 2\n"${b}"')), (e) => e instanceof Wrong && e.message.includes('20 tokens'))
  } finally { roomy.close?.() }
})

test('asks no more questions than the host answers', async () => {
  const limited = make({ questions: 3 })
  try {
    await assert.rejects(limited.run(body('let out = ""\nfor i in 0..10u64 { out.push(host.ask("$i")) }\nout'), (q) => q), (e) => e instanceof Wrong && e.message.includes('more than 3 questions'))
    assert.equal(await limited.run(body('"${host.ask("a")}${host.ask("b")}${host.ask("c")}"'), (q) => q), 'abc')
  } finally { limited.close?.() }
})

test('an engine whose memory has grown makes a new instance for the next program', { skip: native || worker }, async () => {
  const renewed = new Inblood(module, library, { renew: 0 }), first = renewed.wasm
  assert.equal(await renewed.run(body('host.ask("a")'), (q) => q), 'a')
  assert.equal(await renewed.run(body('host.ask("b")'), (q) => q), 'b')
  assert.notEqual(renewed.wasm, first)
})

test('memory is no bigger after a run than after the first', { skip: native || worker }, async () => {
  // About 4 MB of source. The compiler's allocator leaves free memory in pieces, so memory grew every few runs when
  // each started where the last one ended.
  const big = new Inblood(module, library, { program: 5 << 20, renew: Infinity })
  const program = body(`let s = "${'x'.repeat(4 << 20)}"\n"\${s.len()}"`)
  assert.equal(await big.run(program), String(4 << 20))
  const size = big.wasm.memory.buffer.byteLength
  for (let i = 0; i < 5; i++) {
    assert.equal(await big.run(program), String(4 << 20))
    assert.equal(big.wasm.memory.buffer.byteLength, size)
  }
})

test('a program that needs more memory than the host gives is wrong, checking too, and the engine goes on', async () => {
  // More than 1.4 GB to check: more than a process of the native server has, and in WebAssembly more than the
  // module can get.
  const roomy = make({ program: 2 << 20, tokens: 1_000_000 })
  try {
    await assert.rejects(roomy.run(body(`let v: Vec<u64> = [${'1, '.repeat(340_000)}1]\n"\${v.len()}"`)), (e) => e instanceof Wrong && e.message.includes('too much memory'))
    assert.equal(await roomy.run(body('"${6u64 * 7}"')), '42')
  } finally { roomy.close?.() }
})

test("the module's memory has a limit", { skip: native || worker }, () => {
  const memory = new WebAssembly.Instance(module, {}).exports.memory, most = Number(readFileSync(at('build.sh'), 'utf8').match(/MEMORY:-(\d+)/)[1]) << 4
  assert.throws(() => memory.grow(most - memory.buffer.byteLength / 65536 + 1), RangeError)
})

test("a program's time counts on the caller's thread too, once it's checked", { skip: native || worker }, async () => {
  await assert.rejects(new Inblood(module, library, { seconds: 0.001 }).run(body('""')), (e) => e instanceof Wrong && e.message.includes('too long'))
})

test('a worker is stopped in the middle of checking, and a new one takes its place', { skip: native }, async () => {
  // About 6 seconds to check and run here.
  const quick = new InbloodWorker(module, library, { seconds: 1, tokens: 1_000_000 })
  try {
    await quick.ready
    const from = performance.now()
    await assert.rejects(quick.run(body(`let v: Vec<u64> = [${'1, '.repeat(60_000)}1]\n"\${v.len()}"`)), (e) => e instanceof Wrong && e.message.includes('too long'))
    assert(performance.now() - from < 4000)
    // A second is too little for any program: `a worker can be stopped` runs one in the new worker.
    assert.equal(typeof await quick.ready, 'number')
  } finally { quick.close() }
})

test("the time that a worker's program waits for an answer isn't counted", { skip: native }, async () => {
  const patient = new InbloodWorker(module, library, { seconds: 5 })
  try {
    assert.equal(await patient.run(body('host.ask("x")'), () => new Promise((done) => setTimeout(done, 6000, 'late'))), 'late')
  } finally { patient.close() }
})

test('a worker can be stopped', { skip: native }, async () => {
  const one = new InbloodWorker(module, library)
  try {
    const running = one.run(body('let n: u64 = 0\nwhile n != 1 { n = (n + 2) % 1_000_000 }\n""'))
    setTimeout(() => one.stop(), 500)
    await assert.rejects(running, (e) => !(e instanceof Wrong) && e.message.includes('stopped'))
    assert.equal(await one.run(body('"${6u64 * 7}"')), '42')
  } finally { one.close() }
})

test('the README says what the code does', async () => {
  const readme = readFileSync(at('README.md'), 'utf8'), memory = Number(readFileSync(at('build.sh'), 'utf8').match(/MEMORY:-(\d+)/)[1])
  for (const row of [`| \`program\` | ${PROGRAM >> 20} MB |`, `| \`tokens\` | ${TOKENS.toLocaleString('en')} |`, `| \`renew\` | ${RENEW >> 30} GB |`, `| \`seconds\` | ${SECONDS} |`, `| \`MEMORY\` | ${memory} |`]) assert(readme.includes(row), row)
  assert.match(readFileSync(at('js/native.mjs'), 'utf8'), /seconds = SECONDS/)
  // The example for WebAssembly is the one that a program from a stranger needs.
  assert.match(readme.split('## In WebAssembly')[1].split('```')[1], /new InbloodWorker\(/)
})

// Only a process that got out of the interpreter can say so, so a script stands in for the server.
test("a reply that's bigger than any program's is refused", { skip: !native }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-')), fake = join(dir, 'server')
  writeFileSync(fake, '#!/bin/sh\nread -r program out into\nprintf "1 1000000000000\\nxxx" >"$out"\necho "$out exit 0"\n', { mode: 0o755 })
  const other = new Native(fake, 'none', body('""'))
  try {
    await assert.rejects(other.run(body('""')), (e) => e instanceof Wrong && e.message.includes('said too much'))
  } finally { other.close(); rmSync(dir, { recursive: true }) }
})

test('an engine refuses a second program while one runs', { skip: native }, async () => {
  const one = server ?? new Inblood(module, library)
  let answer, asked
  const waiting = new Promise((done) => { asked = done })
  const first = one.run(body('host.ask("a")'), () => new Promise((done) => { answer = done; asked() }))
  await assert.rejects(one.run(body('""')), /one program at a time/)
  await waiting
  answer('mine')
  assert.equal(await first, 'mine')
  assert.equal(await one.run(body('""')), '')
})

test('frees what it gives the module', { skip: native || worker }, async () => {
  const one = new Inblood(module, library), real = one.wasm, held = new Set()
  one.wasm = {
    ...real,
    blood_alloc: (size, align) => { const at = real.blood_alloc(size, align); held.add(at >>> 0); return at },
    blood_free: (at, size) => { held.delete(at >>> 0); real.blood_free(at, size) },
  }
  assert.equal(await one.run(body('host.ask("a")'), () => 'b'), 'b')
  assert.equal(held.size, 0)
})

// The base of the native engine has `main` with `host`. What an edit leaves as it was isn't checked again.
test('an edit that only takes a package away is refused as a new program is', { skip: !native }, async () => {
  const same = (deps) => main('namespace main\npub fn main.run() -> str { host.ask("x") }\n', deps)
  const other = new Native(at('work/native').pathname, at('work/library.pack').pathname, same(['host']))
  try {
    assert.equal(await other.run(same(['host']), () => 'reached'), 'reached')
    await assert.rejects(other.run(same([])), (e) => e instanceof Wrong && e.message.includes("`host` isn't in the `deps`"))
    // Something else changed too.
    await assert.rejects(other.run(main('namespace main\nfn more() -> u64 { 1 }\npub fn main.run() -> str { host.ask("x") }\n', [])), (e) => e instanceof Wrong && e.message.includes("`host` isn't in the `deps`"))
  } finally { other.close() }
})

test('an edit that takes the clock from its tests is refused as a new program is', { skip: !native }, async () => {
  const source = `${today}pub fn main.run() -> str { "" }\n`
  const other = new Native(at('work/native').pathname, at('work/library.pack').pathname, clocked(source))
  try {
    assert.deepEqual(outcomes(await tested(clocked(source), undefined, other)), ['today, from a simulated clock: passed'])
    assert.deepEqual(outcomes(await tested(main(source), undefined, other)), ['today, from a simulated clock: refused'])
    assert.deepEqual(outcomes(await tested(clocked(source), undefined, other)), ['today, from a simulated clock: passed'])
  } finally { other.close() }
})

test('the server says how long the parts of a request took', { skip: !native }, async () => {
  const said = []
  const timed = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { times: (t) => said.push(t) })
  try {
    assert.equal(await timed.run(body('"${6u64 * 7}"')), '42')
    await new Promise((done) => setTimeout(done, 200))
    assert.equal(said.length, 1)
    for (const part of ['fork', 'read', 'jail', 'check', 'run']) assert(said[0][part] >= 0, JSON.stringify(said))
    assert(said[0].check > said[0].fork, JSON.stringify(said))
  } finally { timed.close() }
})

test('a process has no more memory than the host gives it', { skip: !native }, async () => {
  // Less than the server itself has: the process has no room for what the program makes.
  const small = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { megabytes: 100 })
  try {
    const big = body('let s = "x"\nlet i: u64 = 0\nwhile i < 24 { s = "${s}${s}"; i += 1 }\n"${s.len()}"')
    await assert.rejects(small.run(big), (e) => e instanceof Wrong && e.message.includes('too much memory'))
  } finally { small.close() }
})

test('programs that run at once are kept apart', { skip: !native }, async () => {
  const said = await Promise.all([...Array(12).keys()].map((n) => run(n % 4 === 3 ? body('nothing') : body(`host.ask("${n}")`), async (q) => `<${q}>`).catch((e) => e instanceof Wrong ? 'wrong' : String(e))))
  assert.deepEqual(said, [...Array(12).keys()].map((n) => n % 4 === 3 ? 'wrong' : `<${n}>`))
})

test('a server that ended says why, and nobody waits for it', { skip: !native }, async () => {
  const none = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('nothing'))
  for (const _ of ['before it ended', 'after']) await assert.rejects(none.run(body('""')), (e) => !(e instanceof Wrong) && e.message.includes('unbound_name'))
  none.close()
})

test('checking a program counts in its time', { skip: !native }, async () => {
  // More tokens than the default allows, so that checking takes several seconds even on a fast machine.
  const quick = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { seconds: 1, tokens: 1_000_000 })
  // About 6 seconds to check here (2 s for 49,000 values was under a second in CI), and it never runs the list.
  const slow = main(`namespace main\nfn list() -> Vec<u64> { [${'1, '.repeat(150_000)}1] }\npub fn main.run() -> str { if 1u64 == 2 { "\${list().len()}" } else { "checked" } }\n`)
  try {
    await assert.rejects(quick.run(slow), (e) => e instanceof Wrong && e.message.includes('too long'))
  } finally { quick.close() }
})

test('a program that takes too long, or waits too long for an answer, is stopped', { skip: !native }, async () => {
  const quick = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { jobs: 2, seconds: 1 })
  const late = (e) => e instanceof Wrong && e.message.includes('too long')
  try {
    await Promise.all([
      assert.rejects(quick.run(body('let n: u64 = 0\nwhile n != 1 { n = (n + 2) % 1_000_000 }\n""')), late),
      assert.rejects(quick.run(body('host.ask("x")'), () => new Promise((done) => setTimeout(done, 7000, 'late'))), late),
    ])
  } finally { quick.close() }
})

// Each test's outcome and text by its name, in the order that they came.
const tested = async (packages, ask, on = engine()) => Object.fromEntries((await on.test(packages, ask)).map((r) => [r.name, r]))
const outcomes = (reports) => Object.values(reports).map((r) => `${r.name}: ${r.outcome}`)
const refused = (packages, ...words) => assert.rejects(engine().test(packages), (e) => {
  assert(e instanceof Wrong, String(e))
  for (const w of words) assert(e.message.includes(w), `${w} isn't in: ${e.message}`)
  return true
})

test('runs tests in the order of the source, as `blood test` does', async () => {
  const reports = await tested(main(`namespace main
fn add(a: u64, b: u64) -> u64 { a + b }
test "sums" { assert add(1, 2) == 3 }
test "is wrong" {
    let x = add(1, 2)
    assert x == 4
}
@skip("not yet") test "later" { assert false }
test "every seed" (seed: u64) { assert seed < 100 }
test "a seed" (seed: u64) { assert seed < 5 }
test "parses" { assert std.num.parse_u64("12")? == 12 }
test "fails" { assert std.num.parse_u64("1x")? == 12 }
prop "commutes" (a: u32, b: u32) { assert add(a.to_u64(), b.to_u64()) == add(b.to_u64(), a.to_u64()) }
prop "a small one" (a: u32) { assert a < 1000 }
test "after all" { assert true }
`))
  assert.deepEqual(outcomes(reports), ['sums: passed', 'is wrong: failed', 'later: skipped', 'every seed: passed', 'a seed: failed', 'parses: passed', 'fails: failed', 'commutes: passed', 'a small one: failed', 'after all: passed'])
  assert.deepEqual(reports.sums, { package: 'main', name: 'sums', outcome: 'passed', text: '' })
  for (const w of ['assertion_failed: 3 != 4', 'main/main.blood:6', '6 |     assert x == 4', 'x = 3']) assert(reports['is wrong'].text.includes(w), reports['is wrong'].text)
  assert.equal(reports.later.text, 'not yet')
  assert(reports['a seed'].text.startsWith('With the seed 5: '), reports['a seed'].text)
  assert(reports.fails.text.includes('std.Malformed'), reports.fails.text)
  assert.match(reports['a small one'].text, /^In trial \d+: .*\n(.*\n)*    a = \d{4,}/)
  assert(!/local\d/.test(reports['a small one'].text), reports['a small one'].text)
})

// What the checker said of the one test that's refused, and the outcomes of all.
const one = async (packages, ...words) => {
  const reports = Object.values(await tested(packages))
  const refusals = reports.filter((r) => r.outcome === 'refused')
  assert.equal(refusals.length, 1, JSON.stringify(reports))
  for (const w of words) assert(refusals[0].text.includes(w), `${w} isn't in: ${refusals[0].text}`)
  return reports.map((r) => `${r.name}: ${r.outcome}`)
}

test("a test that doesn't compile is refused with the codes of the checker, and the others run, as in `blood test`", async () => {
  assert.deepEqual(await one(main('namespace main\npub struct Bad {}\nfn f() -> u64 fails { Bad } { fail Bad {} }\ntest "x" { let n: u64 = f(); assert n == 1 }\n'), 'unhandled_failure', 'main/main.blood:4'), ['x: refused'])
  assert.deepEqual(await one(main('namespace main\ntest "x" { let n: u64 = "a"; assert n == 1 }\n'), 'type_mismatch'), ['x: refused'])
  assert.deepEqual(await one(main(`namespace main
fn double(n: u64) -> u64 { n + n }
fn triple(n: u64) -> u64 { n + n }
fn is_big(n: u64) -> bool { n }
test "double two" { assert double(2) == 4 }
test "triple two" { assert triple(2) == 6 }
test "a big number" { assert is_big(100) }
@skip("not yet") test "later" { assert is_big(1) }
test "double three" { assert double(3) == 6 }
`), 'type_mismatch', 'main.is_big'), ['double two: passed', 'triple two: failed', 'a big number: refused', 'later: skipped', 'double three: passed'])
  // Each refusal has its own test's rejection, in the order of the source.
  const both = await tested(main('namespace main\ntest "b" { let n: u64 = "a"; assert n == 1 }\ntest "a" { assert 1u64.len() == 1 }\ntest "c" { assert true }\n'))
  assert.deepEqual(outcomes(both), ['b: refused', 'a: refused', 'c: passed'])
  assert(both.b.text.includes('type_mismatch') && !both.b.text.includes('dot_call'), both.b.text)
  assert(both.a.text.includes('dot_call') && !both.a.text.includes('type_mismatch'), both.a.text)
  assert.deepEqual(outcomes(await tested(main('namespace main\ntest "x" { let n: u64 = "a" }\ntest "y" { let n: u64 = "b" }\n'))), ['x: refused', 'y: refused'])
})

test("a program whose tests can't be read is wrong", async () => {
  await refused(main('namespace main\ntest "x" { assert true\n'), 'unclosed_delimiter')
  await refused(main('namespace main\npub fn main.run() -> str { "" }\n'), 'has no tests')
})

// The rejection of a method call beside a task once took more of the module's stack than it has.
test('a rejected method call beside a task is refused', async () => {
  const fork = `namespace main
test "an unknown method beside fork" {
    let n = 5u64
    provide { std.tasks.Tasks.Deterministic } {
        scope {
            let t = fork { 1u64 }
            assert std.tasks.Task.join_ok(move t) == 1
        }
        assert n.len() == 4
    }
}
`
  assert.deepEqual(await one(main(fork), 'dot_call'), ['an unknown method beside fork: refused'])
})

test('run needs no tests, and test needs no entry', async () => {
  const both = main('namespace main\npub fn main.run() -> str { "ran" }\ntest "x" { assert false }\n')
  assert.equal(await run(both), 'ran')
  assert.deepEqual(outcomes(await tested(both)), ['x: failed'])
  assert.deepEqual(outcomes(await tested(main('namespace main\ntest "x" { assert true }\n'))), ['x: passed'])
})

const tasks = (body) => `provide { std.tasks.Tasks = std.tasks.Tasks.Deterministic } {\n${body}\n}`
test('tasks run, in a test and in a program, and files in memory', async () => {
  const source = `namespace main
fn doubled() -> Vec<u64> needs { std.tasks.Tasks } { let v: Vec<u64> = [1, 2, 3]; std.tasks.par_map(v) { x => x * 2 } }
pub fn main.run() -> str { ${tasks('"${doubled()}"')} }
test "doubles" { ${tasks('assert doubled() == [2, 4, 6]')} }
test "sleeps" { ${tasks('std.tasks.sleep(std.time.seconds(3600))?')} }
`
  assert.equal(await run(main(source)), '[2, 4, 6]')
  assert.deepEqual(outcomes(await tested(main(source))), ['doubles: passed', 'sleeps: passed'])
  assert.deepEqual(outcomes(await tested(main('namespace main\ntest "files" { provide { std.sys.MemFs } { std.sys.write_text("/a", "b")?; assert std.sys.Fs.read_text("/a")? == "b" } }\n'))), ['files: passed'])
  // Threads take a capability.
  const pool = await tested(main(source.replaceAll('Tasks.Deterministic', 'PoolTasks')))
  assert.deepEqual(outcomes(pool), ['doubles: refused', 'sleeps: refused'])
  for (const r of Object.values(pool)) assert(r.text.includes('service_wiring') && r.text.includes('.Scheduler'), r.text)
})

test('a test asks as a program does, and the tests before it run once', async () => {
  const asked = []
  const reports = await tested(main('namespace main\ntest "one" { assert host.ask("a") == "A" }\ntest "two" { assert host.ask("b") == "?"; assert host.ask("c") == "C" }\ntest "three" { assert host.ask("a") == "A" }\n'), async (q) => { asked.push(q); return q.toUpperCase() })
  assert.deepEqual(asked, ['a', 'b'])
  assert.deepEqual(outcomes(reports), ['one: passed', 'two: failed', 'three: passed'])
})

// A layer of the program's own that needs the clock, from issue 8. `blood test` passes it when `package.blood` has
// `test_caps: [.Clock]`, and refuses it without.
const today = `namespace main
service Today { fn weekday() -> u64 }
layer Today.Live: Today
    needs { std.sys.Clock } {
    fn weekday() -> u64 {
        let day = std.time.wall_ns() / 86_400_000_000_000
        ((day + 3) % 7).to_u64()
    }
}
test "today, from a simulated clock" {
    provide { std.tasks.SimClock, Today.Live } {
        assert Today.weekday() < 7
    }
}
`
const clocked = (source, deps = ['host']) => ({ main: { source, deps, testCaps: ['Clock'] } })

test('a host may give tests the clock, and nothing else', async () => {
  assert.deepEqual(TEST_CAPS, ['Clock'])
  assert.deepEqual(await one(main(today), 'service_wiring', '.Clock'), ['today, from a simulated clock: refused'])
  assert.deepEqual(outcomes(await tested(clocked(today))), ['today, from a simulated clock: passed'])
  for (const cap of ['Fs', 'Net', 'Process', 'Ffi', 'Unsafe', 'clock', 'Clock /tests'])
    await assert.rejects(engine().test({ main: { source: today, deps: ['host'], testCaps: [cap] } }), (e) => e instanceof TypeError && !(e instanceof Wrong))
})

test('the clock that a host gives tests reaches nothing of the machine', async () => {
  // `std.sys.Clock.Live` reads the machine's clock with a C call, and the interpreter makes none.
  const live = Object.values(await tested(clocked('namespace main\ntest "now" { provide { std.sys.Clock.Live } { assert std.time.wall_ns() > 0 } }\n')))
  assert.deepEqual(live.map((r) => r.outcome), ['failed'])
  assert(live[0].text.includes("does what the interpreter can't") && live[0].text.includes('ccall'), live[0].text)
  // Nor anything else of it.
  await one(clocked('namespace main\ntest "x" { provide { std.sys.Host } { assert std.sys.Fs.read_text("/etc/passwd")? != "" } }\n'), 'service_wiring')
  await one(clocked('namespace main\ntest "x" { provide { std.Unsafe } { } }\n'), 'service_wiring')
  // It's for tests: the program still has nothing.
  await wrong(clocked(`${today}pub fn main.run() -> str { provide { std.tasks.SimClock, Today.Live } { "${'${Today.weekday()}'}" } }\n`), 'service_wiring', '.Clock')
})

// A package of the host's, as PartyKidsOnly's `party` is: services, and the layers that the host provides for them.
const party = {
  source: `namespace party
@derive(std.Json)
pub struct party.Video { pub id: str, pub views: u64 }
@derive(std.Json)
pub struct party.Get { pub id: str }

pub service party.Videos {
    fn list() -> Vec<party.Video>
    fn get(id: str) -> Option<party.Video>
}
pub layer party.Videos.Host: party.Videos {
    fn list() -> Vec<party.Video> { host.call("party.Videos.list", host.Nothing {}) }
    fn get(id: str) -> Option<party.Video> { host.call("party.Videos.get", party.Get { id: id.clone() }) }
}
pub service party.Docs { fn count() -> u64 }
pub layer party.Docs.Host: party.Docs { fn count() -> u64 { host.call("party.Docs.count", host.Nothing {}) } }

/// Reaches the host, for any value of the type.
pub fn party.Video.forget(v: party.Video) -> u64 { host.call("party.Videos.forget", party.Get { id: v.id.clone() }) }
`,
  deps: ['host'], provides: ['party.Videos.Host'],
}
const videos = [{ id: 'a', views: 2 }, { id: 'b', views: 5 }]
const calls = []
const host = { call: (op, args) => { calls.push([op, args]); return op === 'party.Videos.list' ? videos : op === 'party.Videos.get' ? videos.find((v) => v.id === args.id) ?? null : 0 } }
const watching = (lines, deps = ['party'], more = '') => ({ party, main: { source: `namespace main\n${more}\npub fn main.run() -> str needs { party.Videos } {\n${lines}\n}\n`, deps } })

test('the host provides layers, and the program calls them', async () => {
  calls.length = 0
  const said = await run(watching('let all = party.Videos.list()\nlet b = party.Videos.get("b") ?? party.Video { id: "none", views: 0 }\nlet z = party.Videos.get("z")\n"${all.len()} ${b.views} ${z is .None}"'), host)
  assert.equal(said, '2 5 true')
  // Each call reaches the host once, however often the program starts over.
  assert.deepEqual(calls, [['party.Videos.list', {}], ['party.Videos.get', { id: 'b' }], ['party.Videos.get', { id: 'z' }]])
  // A program that needs none of them runs as before.
  assert.equal(await run({ party, main: { source: 'namespace main\npub fn main.run() -> str { "plain" }\n', deps: ['party'] } }, host), 'plain')
})

test('a program gets only the layers that the host provides', async () => {
  // Not provided: the package has the layer, and the host doesn't provide it.
  await wrong({ party, main: { source: 'namespace main\npub fn main.run() -> str needs { party.Docs } { "${party.Docs.count()}" }\n', deps: ['party'] } })
  // When the host provides nothing, an entry has no `needs`.
  await wrong(main('namespace main\npub service main.S { fn f() -> u64 }\npub fn main.run() -> str needs { main.S } { "" }\n'), 'needs')
  // A package that calls the host is the host's.
  await wrong({ party: { ...party, provides: [] }, main: { source: 'namespace main\npub fn main.run() -> str { "" }\n', deps: ['party'] } }, 'only a package with layers')
  // A package that doesn't name `party` can't need it.
  await wrong({ party, main: { source: 'namespace main\npub fn main.run() -> str needs { party.Videos } { "" }\n', deps: ['host'] } }, "isn't in the `deps`")
  // Nor anything of the machine.
  await wrong({ party, main: { source: 'namespace main\npub fn main.run() -> str needs { party.Videos, std.sys.Fs } { "" }\n', deps: ['party'] } })
})

test('only a package with layers that the host provides calls the host', async () => {
  await wrong({ party, main: { source: 'namespace main\npub fn main.run() -> str { let n: u64 = host.call("party.Videos.forget", host.Nothing {}); "$n" }\n', deps: ['party', 'host'] } }, 'host.call', 'only a package with layers')
})

test("a method of a value from another package doesn't reach past `deps`", async () => {
  // `main` names nothing of `party`, and gets one of its values.
  const shelf = { source: 'namespace shelf\npub fn shelf.first() -> party.Video { party.Video { id: "a", views: 2 } }\n', deps: ['party'] }
  const using = (body, deps) => ({ party, shelf, main: { source: `namespace main\npub fn main.run() -> str { let v = shelf.first(); ${body} }\n`, deps } })
  assert.equal(await run(using('"${v.views}"', ['shelf', 'party']), host), '2')
  assert.equal(await run(using('"${v.forget()}"', ['shelf', 'party']), host), '0')
  await wrong(using('"${v.forget()}"', ['shelf']), "`party` isn't in the `deps` of the package `main`")
})

test("the host's mistakes aren't the program's", async () => {
  // An answer that isn't what the operation returns.
  await assert.rejects(run(watching('"${party.Videos.list().len()}"'), { call: () => 'nope' }), (e) => !(e instanceof Wrong) && e.message.includes("isn't JSON of what it returns") && e.message.includes('party.Videos.list'))
  await assert.rejects(run(watching('"${party.Videos.list().len()}"'), { call: () => undefined }), (e) => e instanceof TypeError)
  // A layer that the package doesn't have, or a name that isn't one.
  await assert.rejects(run({ party: { ...party, provides: ['party.Nope'] }, main: { source: 'namespace main\npub fn main.run() -> str { "" }\n', deps: ['party'] } }), (e) => !(e instanceof Wrong) && e.message.includes('party.Nope'))
  await assert.rejects(run({ party: { ...party, provides: ['party.Videos.Host }'] }, main: { source: 'namespace main\npub fn main.run() -> str { "" }\n', deps: ['party'] } }), TypeError)
})

test('a call counts as a question', async () => {
  const one = make({ questions: 1 })
  try {
    await assert.rejects(one.run(watching('"${party.Videos.list().len()} ${party.Videos.get("a") is .Some(_)}"'), host), (e) => e instanceof Wrong && e.message.includes('more than 1 question'))
  } finally { one.close?.() }
})

test('a package has many files, and an error names the file and its line', async () => {
  const files = { 'sum.blood': 'namespace main\nfn main.sum(xs: Vec<u64>) -> u64 {\n    let t: u64 = 0\n    for x in xs { t += x }\n    t\n}\n', 'ui/show.blood': 'namespace main\nfn main.show(n: u64) -> str {\n    let xs: Vec<u64> = [1]\n    "${xs[n]}"\n}\n' }
  const program = (call) => ({ main: { source: `namespace main\npub fn main.run() -> str { ${call} }\n`, deps: ['host'], files } })
  assert.equal(await run(program('"${main.sum([1, 2, 3])}"')), '6')
  await wrong(program('main.show(5)'), 'main/ui/show.blood:4', '4 |     "${xs[n]}"')
  await wrong(program('main.sum("no")'), 'main/main.blood:2')
  await wrong({ main: { ...program('"${main.oops()}"').main, files: { ...files, 'bad.blood': 'namespace main\nfn main.oops() -> u64 { "x" }\n' } } }, 'main/bad.blood:2')
  for (const name of ['../up.blood', 'a/../b.blood', 'main.blood', 'x.txt', '/abs.blood'])
    await wrong({ main: { ...program('""').main, files: { [name]: 'namespace main\n' } } }, "can't have a file named")
  const tests = await tested({ main: { source: 'namespace main\ntest "first" { assert true }\n', deps: ['host'], files: { 'b.blood': 'namespace main\ntest "second" { assert 1u64 == 2 }\n' } } })
  assert.deepEqual(outcomes(tests), ['first: passed', 'second: failed'])
  assert(tests.second.text.includes('main/b.blood:2'), tests.second.text)
})

test("the host sets how far a run may go", async () => {
  const loop = body('let n: u64 = 0\nwhile n < 100_000 { n += 1 }\n"$n"')
  // Strings of more than 23 bytes are allocated.
  const grow = body('let xs: Vec<str> = []\nfor i in 0..10_000u64 { xs.push("a fairly long item of the list, number $i") }\n"${xs.len()}"')
  const small = make({ steps: 10_000 }), few = make({ allocations: 100 }), tight = make({ heap: 64 << 10 })
  try {
    await assert.rejects(small.run(loop), (e) => e instanceof Wrong && e.message.includes('more than 10000 steps'))
    assert.equal(await small.run(body('"${6u64 * 7}"')), '42')
    await assert.rejects(few.run(grow), (e) => e instanceof Wrong && e.message.includes('too much memory'))
    await assert.rejects(tight.run(grow), (e) => e instanceof Wrong && e.message.includes('too much memory'))
    assert.equal(await engine().run(grow), '10000')
    // They hold for tests too.
    const tested = await small.test(main('namespace main\ntest "long" { let n: u64 = 0; while n < 100_000 { n += 1 } }\n'))
    assert.equal(tested[0].outcome, 'failed')
  } finally { for (const e of [small, few, tight]) e.close?.() }
  const zero = make({ steps: 0 })
  try { await assert.rejects(zero.run(body('""')), TypeError) } finally { zero.close?.() }
})

test("what's wrong is data too", async () => {
  const data = async (packages) => { try { await run(packages) } catch (e) { assert(e instanceof Wrong, String(e)); return e.diagnostics } assert.fail('it ran') }
  // The checker's, at its file and line.
  const files = { 'b.blood': 'namespace main\nfn main.half(n: u64) -> u64 {\n    n / 2\n}\n' }
  const checked = await data({ main: { source: 'namespace main\npub fn main.run() -> str { "${main.half("x")}" }\n', deps: ['host'], files } })
  assert.deepEqual(checked.map(({ file, line, code }) => ({ file, line, code })), [{ file: 'main/main.blood', line: 2, code: 'type_mismatch' }])
  assert(checked[0].column > 0 && checked[0].message.includes('type_mismatch'), JSON.stringify(checked))
  // The loader's.
  const parsed = await data(body('let x = ('))
  assert.equal(parsed[0].file, 'main/main.blood')
  assert(parsed[0].line >= 2 && parsed[0].code !== 'wrong', JSON.stringify(parsed))
  // A trap's, at the first place that has one.
  const trap = await data({ main: { source: 'namespace main\npub fn main.run() -> str {\n    let xs: Vec<u64> = [1]\n    "${xs[3]}"\n}\n', deps: ['host'] } })
  assert.deepEqual(trap.map(({ file, line, code }) => ({ file, line, code })), [{ file: 'main/main.blood', line: 4, code: 'bounds_check' }])
  // inblood's own.
  assert.equal((await data({ purse, ...main('namespace main\npub fn main.run() -> str { "${purse.next(1)}" }\n', ['host']) }))[0].code, 'undeclared_dep')
  assert.equal((await data(body('let n: u64 = 0\nwhile n != 1 { n = (n + 2) % 1_000_000 }\n""')))[0].code, 'steps')
  assert.equal((await data(main('namespace main\npub fn main.walk() -> str { "" }\n')))[0].code, 'entry')
})

test('a test reaches nothing of the machine', async () => {
  await one(main('namespace main\ntest "x" { provide { std.sys.Host } { assert std.sys.Fs.read_text("/etc/passwd")? != "" } }\n'), 'service_wiring')
  await one(main('namespace main\nextern service C { fn getpid() -> i32 = "getpid" }\ntest "x" { provide { C } { assert C.getpid() > 0 } }\n'), 'service_wiring')
  await one(main('namespace main\ntest "x" { provide { std.Unsafe } { } }\n'), 'service_wiring')
  await refused(main('namespace main\ntest "x" { assert host.ask("x") == "" }\n', []), "`host` isn't in the `deps`")
})

test('tests that never end are stopped, and those after them say so', async () => {
  const reports = await tested(main('namespace main\ntest "a" { let n: u64 = 0; while n != 1 { n = (n + 2) % 1_000_000 } }\ntest "b" { assert true }\n'))
  assert.deepEqual(outcomes(reports), ['a: failed', 'b: skipped'])
  assert(reports.a.text.includes('never ends') && reports.b.text.includes('steps'), JSON.stringify(reports))
  const hungry = await tested(main('namespace main\ntest "a" { let s = "x"; while true { s = "$s$s" } }\ntest "b" { assert true }\n'))
  assert.deepEqual(outcomes(hungry), ['a: failed', 'b: passed'])
  assert(hungry.a.text.includes('too much memory'), hungry.a.text)
})

test("runs the tests of what's shown, and shows no values of the rest", async () => {
  const vault = { source: `namespace vault
pub fn vault.check(i: u64) { let secret: u64 = 987654321; assert secret == i }
pub fn vault.said(i: u64) { let secret: u64 = 987654321; if secret != i { std.test.fail_msg("it's $secret") } }
test "vault's own" { assert true }
`.replace('pub fn vault.said(i: u64)', 'pub fn vault.said(i: u64) needs { std.test.Asserts }') }
  const mine = main('namespace main\ntest "check" { vault.check(5) }\ntest "said" { vault.said(5) }\n', ['vault'])
  const hidden = await tested({ vault, ...mine })
  assert.deepEqual(outcomes(hidden), ['check: failed', 'said: failed'])
  for (const r of Object.values(hidden)) assert(r.text.includes('assertion_failed') && !r.text.includes('987654321') && !r.text.includes('secret'), r.text)
  const shown = await tested({ vault: { ...vault, shown: true }, ...mine })
  assert.deepEqual(outcomes(shown), ["vault's own: passed", 'check: failed', 'said: failed'])
  for (const n of ['check', 'said']) assert(shown[n].text.includes('987654321'), shown[n].text)
})

const verify = () => ({ source: readFileSync(at('work/verify.blood'), 'utf8'), shown: true })
test("Blood's package verify checks a model", async () => {
  const program = { verify: verify(), ...main(readFileSync(at('examples/doors.blood'), 'utf8'), ['verify']) }
  const reports = await tested(program)
  assert.deepEqual(outcomes(reports), ['the lock is safe: passed', "a careless lock isn't: failed"])
  assert(reports["a careless lock isn't"].text.includes('on an open door after 2 steps'), reports["a careless lock isn't"].text)
})

// The demo page: each example says what the page says it does.
const { examples } = await import('../site/examples.mjs')
const sources = (example) => ({
  ...(Object.values(example.packages).some(({ deps }) => deps.includes('verify')) ? { verify: verify() } : {}),
  ...Object.fromEntries(Object.entries(example.packages).map(([name, { file, deps }]) => [name, { source: readFileSync(at(`examples/${file}`), 'utf8'), deps }])),
})
for (const example of examples) test(`the page's example: ${example.title}`, async () => {
  const ask = (q) => { assert(Object.hasOwn(example.answers ?? {}, q), `nobody answers ${q}`); return example.answers[q] }
  if (example.wrong) await wrong(sources(example), example.wrong)
  else if (example.tests) assert.deepEqual(outcomes(await tested(sources(example), ask)), Object.entries(example.tests).map(([name, outcome]) => `${name}: ${outcome}`))
  else assert((await run(sources(example), ask)).includes(example.says))
})

test("the page's highlighter imports nothing", { skip: native }, () =>
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(at('work/stain.wasm')))), []))

test("the blood bank's main can't forge a bag, or ask the host", async () => {
  const bank = examples.find((e) => e.id === 'bank')
  for (const [line, why] of [['// let fake', 'privacy_violation'], ['// host.ask', "`host` isn't in the `deps` of the package `main`"]]) {
    const program = sources(bank)
    program.main.source = program.main.source.replace(line, line.slice(3))
    await wrong(program, why)
  }
})

const turns = (source, options) => new NativeTurns(at('work/native').pathname, at('work/library.pack').pathname, body('""'), main(source), options)
const doubles = 'namespace main\npub fn main.run() -> str {\n    let n = std.num.parse_u64(host.ask("n")) catch { _ => 0 }\n    assert n != 7\n    let k: u64 = 0\n    while k < n { k += 1 }\n    "${n * 2}"\n}\n'

test('a program with turns runs its entry again for each, checked once', { skip: !native }, async () => {
  const game = turns(doubles)
  try {
    assert.equal(await game.turn(() => '1'), '2')
    const started = performance.now()
    for (let n = 10; n < 110; n++) assert.equal(await game.turn(() => String(n)), String(2 * n))
    // Far less than checking it each time.
    const each = (performance.now() - started) / 100
    if (process.env.INBLOOD_SAY_TIMES) console.log(`a turn took ${each.toFixed(1)} ms`)
    assert(each < 50, `a turn took ${each} ms`)
  } finally { game.close() }
})

test("a turn that's wrong is followed by the next", { skip: !native }, async () => {
  const game = turns(doubles)
  try {
    await assert.rejects(game.turn(() => '7'), (e) => e instanceof Wrong && e.message.includes('assert'))
    assert.equal(await game.turn(() => '3'), '6')
  } finally { game.close() }
})

test('each turn has its own steps', { skip: !native }, async () => {
  const game = turns(doubles, { steps: 200_000 })
  try {
    for (let n = 0; n < 5; n++) assert.equal(await game.turn(() => '1000'), '2000')
    await assert.rejects(game.turn(() => '10000000'), (e) => e instanceof Wrong && e.message.includes('steps'))
    assert.equal(await game.turn(() => '1000'), '2000')
  } finally { game.close() }
})

test("a program with turns that doesn't check says why, and its process ends", { skip: !native }, async () => {
  const game = turns('namespace main\npub fn main.run() -> str { nothing }\n')
  try {
    await assert.rejects(game.turn(() => ''), (e) => e instanceof Wrong && e.message.includes('nothing'))
    await assert.rejects(game.turn(() => ''), (e) => !(e instanceof Wrong) && e.message.includes('ended'))
  } finally { game.close() }
})

test("many programs of turns share a server's memory, beside its runs, and none waits for the others", { skip: !native }, async () => {
  const server = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { jobs: 1 })
  const games = [0, 1, 2, 3].map(() => server.turns(main(doubles)))
  try {
    // Each asks before it answers, so that all of them wait at once: more than the server's `jobs`.
    const asked = games.map(() => Promise.withResolvers())
    const done = games.map((game, i) => game.turn(async () => { asked[i].resolve(); await Promise.all(asked.map((a) => a.promise)); return String(i) }))
    assert.deepEqual(await Promise.all(done), ['0', '2', '4', '6'])
    assert.equal(await server.run(body('"run"'), () => ''), 'run')
    for (let n = 10; n < 30; n++) for (const [i, game] of games.entries()) assert.equal(await game.turn(() => String(n + i)), String(2 * (n + i)))
    games[0].close()
    await assert.rejects(games[0].turn(() => '1'))
    assert.equal(await games[1].turn(() => '5'), '10')
  } finally { for (const game of games) game.close(); server.close() }
})

test('a program kept by its check runs again without one, the same, and says where it went wrong', { skip: !native }, async () => {
  const server = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { jobs: 1 })
  try {
    const source = main('namespace main\npub fn main.run() -> str {\n    let n = std.num.parse_u64(host.ask("n")) catch { _ => 0 }\n    assert n != 7\n    "${n * 2}"\n}\n')
    let kept = null
    assert.equal(await server.run(source, () => '4', { keep: (b) => { kept = b } }), '8')
    assert(kept instanceof Uint8Array && kept.length > 0)
    // The same answers, from what was kept, and a failure still has its place and line.
    assert.equal(await server.run({ kept }, () => '5'), '10')
    await assert.rejects(server.run({ kept }, () => '7'), (e) => e instanceof Wrong && e.message.includes('main/main.blood:4') && e.message.includes('assert n != 7') && e.diagnostics[0].line === 4)
    // Bytes that aren't a kept program are refused, as the engine's fault, not the program's.
    const broken = Uint8Array.from(kept); broken[broken.length >> 1] ^= 0xff
    await assert.rejects(server.run({ kept: broken }, () => '1'), (e) => !(e instanceof Wrong))
    await assert.rejects(server.run({ kept: new Uint8Array([1, 2, 3]) }, () => '1'), (e) => !(e instanceof Wrong) && e.message.includes('kept'))
  } finally { server.close() }
})

test('a program of turns is kept, and its turns run from what was kept', { skip: !native }, async () => {
  const server = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { jobs: 1 })
  try {
    let kept = null
    const checked = server.turns(main(doubles), { keep: (b) => { kept = b } })
    assert.equal(await checked.turn(() => '3'), '6')
    checked.close()
    const again = server.turns({ kept }, { steps: 200_000 })
    for (let n = 10; n < 15; n++) assert.equal(await again.turn(() => String(n)), String(2 * n))
    // Its own limits, given with what was kept.
    await assert.rejects(again.turn(() => '10000000'), (e) => e instanceof Wrong && e.message.includes('steps'))
    again.close()
  } finally { server.close() }
})
