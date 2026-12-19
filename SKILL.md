---
name: pv8-contracts
description: Check @requires/@ensures contracts on plain JavaScript functions over declared domains, get shrunk counterexamples, and measure contract strength by mutation. Use after writing or changing a pure function, before claiming it is correct.
---

# PV8 contracts

When you write a pure function, state its deal and check it:

```js
// @domain price: int 0..100
// @domain percent: int 0..100
// @ensures result >= 0 && result <= price
// @ensures percent == 100 ? result == 0 : true
function discount(price, percent) { /* ... */ }
```

## Loop

1. Write the function and its contract together. `@domain` per parameter
   (`int -10..10`, `int [0, 1, 5]`, `number [0, 0.5]`, `string ["", "a"]`,
   `bool`), `@requires` for inputs the caller must guarantee, `@ensures`
   for what the result guarantees, `@mayThrow` if throwing is acceptable.
2. Check: `node src/cli.js check <file.js>` (exit 2 = counterexample), or the
   MCP `check_contracts` tool. Fix the body or the contract — decide which
   one is wrong from the counterexample, do not just widen `@requires`.
3. Measure strength: `node src/cli.js mutate <file.js>`, or the MCP
   `contract_strength` tool. A survived mutant is a wrong implementation the
   contract cannot catch; strengthen `@ensures` (exact values beat ranges)
   until survivors are only equivalent mutants you can explain.
4. Report honestly: a pass covers the declared domains only. Never call it
   a proof.

## Contract expressions

Parameters, `result`, arithmetic, comparisons, `&& || !`, ternary,
`.length`, `[index]`, `.includes(x)`, helpers `abs/min/max/floor/ceil/round/
sign/len/isInt`. `==` compares arrays by value.

## Limits

Pure functions only, one file, top-level declarations or arrow functions with
block bodies. Only check code you would run yourself.
