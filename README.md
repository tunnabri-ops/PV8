# PV8

**Contracts you can check before you ship.** Write what a function needs and
what it guarantees in comments above it; PV8 runs every input in the declared
domain, shrinks any counterexample to the smallest failing case, and mutates
the function body to measure whether the contract is strong enough to catch a
wrong implementation.

Zero dependencies, no account, no network. The same source always produces the
same verdict, so it works as a CI gate for code you (or your coding agent)
just wrote.

![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen)
![Dependencies](https://img.shields.io/badge/dependencies-0-blue)
![License](https://img.shields.io/badge/license-MIT-green)

## Why

"Looks right" is not a check. A contract states the deal in a form a machine
can test:

```js
// @domain x: int -12..12
// @domain lo: int -6..6
// @domain hi: int -6..6
// @requires lo <= hi
// @ensures result >= lo && result <= hi
// @ensures x < lo ? result == lo : x > hi ? result == hi : result == x
function clamp(x, lo, hi) {
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}
```

```console
$ pv8 check examples/clamp.js
PV8 verdict: PASS  (2275 checked, 1950 skipped by @requires, 0 failing)
```

When the deal is broken, you get the smallest witness, not a stack trace:

```console
$ pv8 check examples/discount.js
PV8 verdict: FAIL  (10201 checked, 0 skipped by @requires, 150 failing)
  counterexample: {"price":0,"percent":51} -> 1  breaks ensures: result >= 0 && result <= price
```

And when the contract itself is too weak to mean anything, mutation says so.
PV8 rewrites the body (operator swaps, return value + 1, constant + 1) and
re-checks: a **survived mutant** is a wrong implementation your contract
cannot tell apart from the real one.

```console
$ pv8 mutate examples/weak.js
PV8 contract strength: 0/100  (0 killed, 2 survived, 0 invalid)
```

## Install and use

Requires Node.js 18 or newer. No dependencies to install.

```bash
git clone https://github.com/tunnabri-ops/PV8.git
cd PV8
node src/cli.js demo
node src/cli.js check examples/clamp.js
node src/cli.js mutate examples/weak.js
node src/cli.js init          # writes an editable contracts.js
node src/cli.js serve         # local studio on http://127.0.0.1:4178
node --test                   # 23 tests
```

Exit codes for CI: `check` exits 0 on pass, 2 when a counterexample is found,
1 on error. `--json` and `--md` produce machine- and human-readable reports;
`--cap N` raises or lowers the input cap (default 20,000 per function; larger
domain products are evenly sampled and the report says coverage is partial).

## Contract syntax

Annotations go in `//` comments directly above a function declaration or a
`const name = (args) => { ... }` arrow function:

| Annotation | Meaning |
|---|---|
| `@domain x: int -10..10` | Values to try for `x`. Also `int 0..100 step 5`, `int [0, 1, 5]`, `number [0, 0.5, 1]`, `string ["", "a"]`, `bool` |
| `@requires <expr>` | Precondition. Inputs that fail it are skipped, not failed |
| `@ensures <expr>` | Postcondition over the parameters and `result`. Repeatable |
| `@mayThrow` | Throwing is an acceptable outcome for allowed inputs |

Expressions support numbers, strings, `true`/`false`/`null`, parameters,
`result`, `+ - * / %`, comparisons, `&& || !`, ternary `?:`, `.length`,
`[index]`, `.includes(x)`, `.startsWith(x)`, and the helpers `abs`, `min`,
`max`, `floor`, `ceil`, `round`, `sign`, `len`, `isInt`, `includes`,
`startsWith`, `endsWith`. `==` compares arrays by value. Contract expressions
are parsed by PV8's own evaluator, never `eval`'d.

PV8 also lints the contract itself: vacuous `@ensures true`, an `@ensures`
that never mentions `result`, a `@requires` that rejects the whole domain,
missing `@domain`s, and functions with no contract at all.

## MCP server

```bash
node src/cli.js mcp
```

Five stdio tools for coding agents: `check_contracts`, `contract_strength`,
`lint_contracts`, `contract_examples`, `contract_syntax`. The intended loop:
the agent writes a function plus its contract, checks it, and strengthens
`@ensures` until no mutant survives.

## Honest limits

- **Bounded checking, not a proof.** A pass means no counterexample inside
  the domains you declared. Widen the domains or add boundary values if you
  want more confidence; PV8 never claims more than it checked.
- **Pure functions only.** No IO, no async, and mutation of arguments is not
  observed. The function runs in a Node `vm` context without
  `require`/`process` and with a per-call timeout, but that is a seatbelt,
  not a sandbox: only check code you would run yourself. The studio binds
  127.0.0.1 for the same reason.
- **Equivalent mutants exist.** Some body rewrites (for example `<` to `<=`
  where both branches return the same value) behave identically, so they
  survive every contract. Read survived mutants before chasing 100/100.
- One file at a time; contracts attach to top-level function declarations and
  arrow functions with block bodies.

## Layout

```
src/core.js     contract parser/evaluator, verifier, shrinker, mutation, reports
src/cli.js      check / mutate / demo / init / serve / mcp / explain
src/server.js   local studio API (127.0.0.1)
src/mcp.js      MCP stdio server, 5 tools
public/         studio page
examples/       clamp (holds), discount (bug caught), weak (too weak)
test/           node --test suite
SKILL.md        agent skill file
```

Inspired by [anthropics/rattle](https://github.com/anthropics/rattle), whose
`requires`/`ensures` contracts aim to prove what code does. PV8 is an
independent, much smaller take for plain JavaScript: bounded checking and
contract-strength measurement instead of formal proof. No code, name, or text
was copied.

## License

MIT — see [LICENSE](LICENSE).
