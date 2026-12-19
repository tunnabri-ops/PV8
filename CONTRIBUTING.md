# Contributing

Thanks for looking at PV8. A few ground rules keep it small and honest:

- **Zero dependencies.** Node 18+ standard library only.
- **Tests first.** Run `node --test`; every behaviour change needs a test
  that fails before the change and passes after.
- **Never overclaim.** Bounded checking is not a proof. Reports, README and
  CLI output must keep saying exactly what was checked.
- **Contracts stay data.** Contract expressions go through PV8's own
  parser/evaluator; do not add `eval` or `Function` for them.
- **Local only.** The studio binds 127.0.0.1 because checking executes the
  pasted function. Do not add a hosted mode.

Bug reports with a minimal contracted function that PV8 judges wrongly are
the most useful kind.
