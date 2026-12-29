// node --test js/inblood.test.mjs   (after ./build.sh). Also runs the examples of site/examples.mjs.
// ENGINE=native node --test js/inblood.test.mjs   (after NATIVE=1 ./build.sh): the same of the native engine.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Inblood, MOST, Wrong } from './inblood.mjs'
import { Native } from './native.mjs'

const at = (path) => new URL('../' + path, import.meta.url)
const native = process.env.ENGINE === 'native'
const module = native ? null : new WebAssembly.Module(readFileSync(at('work/inblood.wasm'))), library = native ? null : readFileSync(at('work/library.pack'))
const main = (source, deps = ['host']) => ({ main: { source, deps } })
// One server for all: what one program does mustn't show in the next.
const server = native ? new Native(at('work/native').pathname, at('work/library.pack').pathname, main('namespace main\npub fn main.run() -> str { "base ${1u64}" }\n'), { jobs: 4 }) : null
if (server) test.after(() => server.close())
const engine = () => server ?? new Inblood(module, library)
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
  const make = (options) => native ? new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), options) : new Inblood(module, library, options)
  const roomy = make({ program: 2 << 20, tokens: 20 }), wide = ' '.repeat(3 << 19)
  try {
    assert.equal(await roomy.run(body(`""${wide}`)), '')
    await assert.rejects(roomy.run(body('let a: u64 = 1\nlet b = a + 2\n"${b}"')), (e) => e instanceof Wrong && e.message.includes('20 tokens'))
  } finally { roomy.close?.() }
})

test('asks no more questions than the host answers', async () => {
  const limited = native ? new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { questions: 3 }) : new Inblood(module, library, { questions: 3 })
  try {
    await assert.rejects(limited.run(body('let out = ""\nfor i in 0..10u64 { out.push(host.ask("$i")) }\nout'), (q) => q), (e) => e instanceof Wrong && e.message.includes('more than 3 questions'))
    assert.equal(await limited.run(body('"${host.ask("a")}${host.ask("b")}${host.ask("c")}"'), (q) => q), 'abc')
  } finally { limited.close?.() }
})

test('an engine whose memory has grown makes a new instance for the next program', { skip: native }, async () => {
  const renewed = new Inblood(module, library, { renew: 0 }), first = renewed.wasm
  assert.equal(await renewed.run(body('host.ask("a")'), (q) => q), 'a')
  assert.equal(await renewed.run(body('host.ask("b")'), (q) => q), 'b')
  assert.notEqual(renewed.wasm, first)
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
  const one = new Inblood(module, library)
  let answer
  const first = one.run(body('host.ask("a")'), () => new Promise((done) => { answer = done }))
  await assert.rejects(one.run(body('""')), /one program at a time/)
  answer('mine')
  assert.equal(await first, 'mine')
  assert.equal(await one.run(body('""')), '')
})

test('frees what it gives the module', { skip: native }, async () => {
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

test('a process has no more memory than the host gives it', { skip: !native }, async () => {
  // Less than the server itself has: the process can't even start the program.
  const small = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('""'), { megabytes: 100 })
  try {
    await assert.rejects(small.run(body('""')), (e) => e instanceof Wrong && e.message.includes('too much memory'))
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

// The demo page: each example says what the page says it does.
const { examples } = await import('../site/examples.mjs')
const sources = (example) => Object.fromEntries(Object.entries(example.packages).map(([name, { file, deps }]) =>
  [name, { source: readFileSync(at(`examples/${file}`), 'utf8'), deps }]))
for (const example of examples) test(`the page's example: ${example.title}`, async () => {
  const ask = (q) => { assert(Object.hasOwn(example.answers ?? {}, q), `nobody answers ${q}`); return example.answers[q] }
  if (example.wrong) await wrong(sources(example), example.wrong)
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
