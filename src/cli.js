#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');
const { createServer } = require('./server');

const HELP = `PV8 — contracts you can check before you ship

Usage:
  pv8 check <file.js> [--json] [--md] [--cap N]
      Check every @requires/@ensures contract over its @domain.
      Exit 0 = pass, 2 = counterexample found, 1 = error.
  pv8 mutate <file.js> [--json]
      Mutate each contracted function body and re-check. A survived
      mutant is a wrong implementation your contract cannot catch.
  pv8 demo
      Run the three bundled examples (holds / bug caught / too weak).
  pv8 init [dir]
      Write an example contracts.js you can edit (default: current dir).
  pv8 serve [--port 4178]
      Local web studio on 127.0.0.1.
  pv8 mcp
      MCP stdio server (check / mutate / lint / examples / explain).
  pv8 explain
      Contract syntax reference.

Contract comments go directly above a function:
  // @domain x: int -10..10
  // @requires x != 0
  // @ensures result * x == 1
  function inverse(x) { return 1 / x; }

Bounded checking over declared domains, not a proof for all inputs.
Only check code you would run yourself.`;

function readSource(file) {
  if (!file) throw new Error('a file path is required');
  return fs.readFileSync(file, 'utf8');
}

function printReport(report) {
  console.log('PV8 verdict: ' + report.verdict.toUpperCase() +
    '  (' + report.totals.checked + ' checked, ' + report.totals.skipped +
    ' skipped by @requires, ' + report.totals.failures + ' failing)');
  if (report.error) console.log('  error: ' + report.error);
  for (const fn of report.functions) {
    console.log('\n' + fn.name + '(' + fn.params.join(', ') + ')');
    for (const r of fn.requires) console.log('  requires  ' + r);
    for (const e of fn.ensures) console.log('  ensures   ' + e);
    console.log('  checked ' + fn.checked + ', skipped ' + fn.skipped +
      (fn.truncated ? ' (sampled over cap)' : ''));
    for (const f of fn.failures) {
      console.log('  counterexample: ' + JSON.stringify(f.counterexample) +
        ' -> ' + JSON.stringify(f.result) +
        (f.ensures ? '  breaks ensures: ' + f.ensures : '  threw: ' + f.message));
    }
    if (fn.contractError) {
      console.log('  contract error in ' + fn.contractError.where + ': ' + fn.contractError.message);
    }
    for (const w of fn.warnings) console.log('  warning: ' + w);
  }
  if (report.uncontracted.length) {
    console.log('\nno contract: ' + report.uncontracted.join(', '));
  }
  console.log('\n' + report.note);
}

function printMutation(mutation) {
  if (mutation.error) {
    console.log('PV8 mutate: ' + mutation.error);
    return;
  }
  console.log('PV8 contract strength: ' +
    (mutation.score === null ? 'n/a' : mutation.score + '/100') +
    '  (' + mutation.totals.killed + ' killed, ' + mutation.totals.survived +
    ' survived, ' + mutation.totals.invalid + ' invalid)');
  for (const fn of mutation.functions) {
    console.log('\n' + fn.name + ': ' + (fn.score === null ? 'n/a' : fn.score + '/100'));
    for (const m of fn.mutants) {
      if (m.status !== 'killed') console.log('  ' + m.status + ': ' + m.description);
    }
  }
  console.log('\n' + mutation.note);
}

function main(argv) {
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith('--')));
  const positional = rest.filter((a) => !a.startsWith('--'));
  const capAt = rest.indexOf('--cap');
  const cap = capAt !== -1 ? Number(rest[capAt + 1]) : undefined;
  const portAt = rest.indexOf('--port');
  const port = portAt !== -1 ? Number(rest[portAt + 1]) : 4178;

  switch (command) {
    case 'check': {
      const report = core.verify(readSource(positional[0]), { cap });
      if (flags.has('--json')) console.log(JSON.stringify(report, null, 2));
      else if (flags.has('--md')) console.log(core.renderMarkdown(report));
      else printReport(report);
      process.exitCode = report.verdict === 'pass' ? 0 : report.verdict === 'fail' ? 2 : 1;
      return;
    }
    case 'mutate': {
      const source = readSource(positional[0]);
      const mutation = core.mutate(source, { cap });
      if (flags.has('--json')) console.log(JSON.stringify(mutation, null, 2));
      else if (flags.has('--md')) console.log(core.renderMarkdown(core.verify(source, { cap }), mutation));
      else printMutation(mutation);
      process.exitCode = mutation.error ? 1 : 0;
      return;
    }
    case 'demo': {
      for (const [name, example] of Object.entries(core.EXAMPLES)) {
        console.log('=== ' + example.title + ' ===');
        printReport(core.verify(example.source));
        printMutation(core.mutate(example.source));
        console.log('');
      }
      return;
    }
    case 'init': {
      const dir = positional[0] || '.';
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'contracts.js');
      if (fs.existsSync(target)) throw new Error(target + ' already exists; not overwriting');
      fs.writeFileSync(target, core.EXAMPLES.clamp.source + '\n' + core.EXAMPLES.discount.source);
      console.log('wrote ' + target + ' — run: pv8 check ' + target);
      return;
    }
    case 'serve': {
      const server = createServer();
      server.listen(port, '127.0.0.1', () => {
        console.log('PV8 studio: http://127.0.0.1:' + port + '  (local only)');
      });
      return;
    }
    case 'mcp':
      require('./mcp').start();
      return;
    case 'explain': {
      const info = core.explain();
      for (const line of info.annotations) console.log(line);
      console.log('\n' + info.expressions);
      console.log('\n' + info.limits);
      return;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return;
    default:
      console.error('unknown command: ' + command + '\n');
      console.log(HELP);
      process.exitCode = 1;
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error('pv8: ' + String(err && err.message || err));
    process.exitCode = 1;
  }
}

module.exports = { main };
