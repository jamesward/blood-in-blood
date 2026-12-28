// node --test js/inblood.test.mjs   (after ./build.sh)
// ENGINE=native node --test js/inblood.test.mjs   (after NATIVE=1 ./build.sh): the same of the native engine.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Inblood, Wrong } from './inblood.mjs'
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

test('says what went wrong, and on which line', async () => {
  await wrong(body('host.aks("x")'), 'unbound_name', 'main.blood:3')
  await wrong(body('5'), 'type_mismatch', 'main.blood:3')
  await wrong(body('let v: Vec<u64> = [1]\nlet i = v.len() + 3\n"${v[i]}"'), 'bounds_check', '5 | "${v[i]}"')
  await wrong(main('namespace main\nfn half(n: u64) -> u64 requires n > 0 { n / 2 }\npub fn main.run() -> str { "${half(0)}" }'), 'always break a `requires`', 'main.blood:3')
  await wrong(main('namespace main\n'), 'main.run')
})

test('stops what never ends', async () => {
  await wrong(body('let n: u64 = 0\nwhile n != 1 { n = (n + 2) % 1_000_000 }\n""'), 'never ends')
  await wrong(main('namespace main\nfn down(n: u64) -> u64 { if n == u64.MAX { 0 } else { down(n + 1) + 1 } }\npub fn main.run() -> str { "${down(0)}" }'), 'stack')
  await wrong(body('let v: Vec<Vec<u64>> = []\nwhile v.len() < 1_000_000 { v.push(Vec.filled(1_000_000, 7u64)) }\n""'), 'too much memory')
  await wrong(body('let s = "x"\nwhile true { s = "$s$s" }\ns'), 'too much memory')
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

test('programs that run at once are kept apart', { skip: !native }, async () => {
  const said = await Promise.all([...Array(12).keys()].map((n) => run(n % 4 === 3 ? body('nothing') : body(`host.ask("${n}")`), async (q) => `<${q}>`).catch((e) => e instanceof Wrong ? 'wrong' : String(e))))
  assert.deepEqual(said, [...Array(12).keys()].map((n) => n % 4 === 3 ? 'wrong' : `<${n}>`))
})

test('a server that ended says why, and nobody waits for it', { skip: !native }, async () => {
  const none = new Native(at('work/native').pathname, at('work/library.pack').pathname, body('nothing'))
  for (const _ of ['before it ended', 'after']) await assert.rejects(none.run(body('""')), (e) => !(e instanceof Wrong) && e.message.includes('unbound_name'))
  none.close()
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
