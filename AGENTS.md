# AGENTS.md

PV8 checks `@requires`/`@ensures` contracts on plain JavaScript functions
over declared `@domain`s, shrinks counterexamples, and measures contract
strength by mutating the function body.

- Run tests with `node --test` (23 tests, zero dependencies, Node >= 18).
- Core logic lives in `src/core.js`; CLI, studio server and MCP server are
  thin wrappers. Keep it that way.
- Contract expressions are parsed by the evaluator in `src/core.js`, never
  `eval`'d. The function under test runs in a `vm` context without
  `require`/`process`.
- A pass covers the declared domains only. Never describe it as a proof in
  code, docs, or reports.
- Examples in `examples/` must match `EXAMPLES` in `src/core.js` (a test
  enforces this).
