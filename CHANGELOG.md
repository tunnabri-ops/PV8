# Changelog

## 1.0.0

- Contract annotations for plain JavaScript: `@domain`, `@requires`,
  `@ensures`, `@mayThrow` in comments above a function.
- Bounded verification over declared domains with an input cap, even
  sampling beyond the cap, and shrunk counterexamples.
- Contract lint: vacuous ensures, ensures that never mention `result`,
  vacuous requires, missing domains, uncontracted functions.
- Mutation testing of the function body (operator swaps, return value + 1,
  constant + 1) with a 0–100 contract-strength score.
- CLI (`check`/`mutate`/`demo`/`init`/`serve`/`mcp`/`explain`) with CI exit
  codes and JSON/Markdown reports, local web studio on 127.0.0.1, and an
  MCP stdio server with 5 tools.
- Three worked examples and a 23-test suite. Zero dependencies.
