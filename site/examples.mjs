// The programs on the page, from examples/. js/inblood.test.mjs runs each with `answers`, and
// checks that it says `says`, or that it's wrong with `wrong` in the message. One with `tests` has no `main.run`:
// its tests are run, and end as `tests` has them. Blood's package `verify` is there for one that has it in its `deps`.
export const examples = [
  {
    id: 'mandelbrot', group: 'Compute', title: 'Mandelbrot',
    about: 'Floating point, loops and strings: 1,728 points, each up to 50 steps.',
    packages: { main: { file: 'mandelbrot.blood', deps: [] } },
    says: '@',
  },
  {
    id: 'cells', group: 'Compute', title: 'Blood cells',
    about: "Conway's Life, 40 generations. The program returns every frame at once, and the page plays them.",
    packages: { main: { file: 'cells.blood', deps: ['host'] } },
    answers: { seed: '7' },
    says: '●',
  },
  {
    id: 'types', group: 'Compute', title: 'Blood types',
    about: 'Enums, structs, methods and bit sets: who can give red cells to whom. It asks for your type.',
    packages: { main: { file: 'types.blood', deps: ['host'] } },
    answers: { 'your blood type, like O- or AB+': 'AB+' },
    says: 'AB+ takes from O- O+ A- A+ B- B+ AB- AB+',
  },
  {
    id: 'greet', group: 'Ask the host', title: 'Hello',
    about: 'host.ask is all that a program can reach. The page answers, and the program sees only the answer.',
    packages: { main: { file: 'greet.blood', deps: ['host'] } },
    answers: { name: 'Zoë', times: '2' },
    says: 'Hello, Zoë! Hello, Zoë!',
  },
  {
    id: 'bank', group: 'Ask the host', title: 'Blood bank',
    about: "Two packages. bank is yours: it asks the host, and keeps a bag's contents private. main is theirs, and gets only bank.",
    packages: { bank: { file: 'bank.blood', deps: ['host'] }, main: { file: 'donor.blood', deps: ['bank'] } },
    answers: { 'blood type of Vlad': 'AB-', 'may Vlad give 450 ml? (yes or no)': 'no', 'blood type of Mina': 'O-', 'may Mina give 450 ml? (yes or no)': 'yes' },
    says: 'Vlad: refused\nMina: O-, 450 ml',
  },
  {
    id: 'tests', group: 'Run tests', title: 'Test a blood draw',
    about: 'test and prop blocks run as the blood test command runs them, tasks too. One finds a bug: mend it, and test again.',
    packages: { main: { file: 'tests.blood', deps: [] } },
    tests: { 'a donor gives a bag': 'passed', "a donor can't give too much": 'passed', 'pooling loses nothing': 'failed', 'no bag is bigger than 500 ml': 'passed', 'three donors at once': 'passed', 'the blood is typed': 'skipped' },
  },
  {
    id: 'doors', group: 'Run tests', title: 'Check a model',
    about: "Blood's package verify tries every state that a door and its lock can reach. It proves one design, and finds how the careless one fails.",
    packages: { main: { file: 'doors.blood', deps: ['verify'] } },
    tests: { 'the lock is safe': 'passed', "a careless lock isn't": 'failed' },
  },
  {
    id: 'escape', group: 'Try to get out', title: 'Read a file',
    about: 'A program is given no capabilities, so the checker refuses it before it runs.',
    packages: { main: { file: 'escape.blood', deps: [] } },
    wrong: 'service_wiring',
  },
  {
    id: 'ffi', group: 'Try to get out', title: 'Call C',
    about: 'An extern needs a capability too. And the module has no C to call: it imports nothing.',
    packages: { main: { file: 'ffi.blood', deps: [] } },
    wrong: 'capabilities',
  },
  {
    id: 'forever', group: 'Try to get out', title: 'Run forever',
    about: 'The interpreter counts steps, and stops at 400 million.',
    packages: { main: { file: 'forever.blood', deps: [] } },
    wrong: 'never ends',
  },
  {
    id: 'hunger', group: 'Try to get out', title: 'Eat all memory',
    about: 'The interpreter counts what the program allocates, and stops at 256 MB.',
    packages: { main: { file: 'hunger.blood', deps: [] } },
    wrong: 'too much memory',
  },
  {
    id: 'bounds', group: 'Try to get out', title: 'Read past the end',
    about: 'A fault of the program gets a message for its author, with the line and the locals.',
    packages: { main: { file: 'bounds.blood', deps: [] } },
    wrong: 'bounds_check',
  },
]
