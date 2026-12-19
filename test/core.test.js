'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../src/core');
const mcp = require('../src/mcp');
const { createServer } = require('../src/server');

test('contract expressions evaluate without eval', () => {
  const ast = core.parseExpr('result >= lo && abs(x) <= 10 ? len(name) > 0 : false');
  assert.equal(core.evalExpr(ast, { result: 5, lo: 1, x: -3, name: 'ab' }), true);
  assert.equal(core.evalExpr(ast, { result: 0, lo: 1, x: -3, name: 'ab' }), false);
});

test('array equality, index, includes and length work in contracts', () => {
  assert.equal(core.evalExpr(core.parseExpr('result == [1, 2]'), { result: [1, 2] }), true);
  assert.equal(core.evalExpr(core.parseExpr('result[0] == 1 && result.includes(2) && result.length == 2'),
    { result: [1, 2] }), true);
});

test('unknown names and helpers are contract errors, not crashes', () => {
  assert.throws(() => core.evalExpr(core.parseExpr('nope > 1'), {}), /unknown name/);
  assert.throws(() => core.evalExpr(core.parseExpr('evil(1)'), {}), /unknown helper/);
});

test('domains parse ranges, steps, lists, strings and bool', () => {
  assert.deepEqual(core.parseDomainSpec('int -2..2'), [-2, -1, 0, 1, 2]);
  assert.deepEqual(core.parseDomainSpec('int 0..10 step 5'), [0, 5, 10]);
  assert.deepEqual(core.parseDomainSpec('number [0, 0.5, 1]'), [0, 0.5, 1]);
  assert.deepEqual(core.parseDomainSpec('string ["", "a"]'), ['', 'a']);
  assert.deepEqual(core.parseDomainSpec('bool'), [false, true]);
  assert.throws(() => core.parseDomainSpec('int 5..1'), /empty domain/);
});

test('clamp example passes with requires skipping invalid inputs', () => {
  const report = core.verify(core.EXAMPLES.clamp.source);
  assert.equal(report.verdict, 'pass');
  assert.ok(report.totals.checked > 1000);
  assert.ok(report.totals.skipped > 0);
  assert.equal(report.totals.failures, 0);
});

test('discount example fails with a shrunk counterexample', () => {
  const report = core.verify(core.EXAMPLES.discount.source);
  assert.equal(report.verdict, 'fail');
  const failure = report.functions[0].failures[0];
  assert.equal(failure.counterexample.price, 0);
  assert.ok(failure.counterexample.percent > 50);
  assert.equal(failure.result, 1);
});

test('a throwing function fails unless @mayThrow is declared', () => {
  const strict = [
    '// @domain x: int -2..2',
    '// @ensures result >= 0',
    'function f(x) { if (x === 0) throw new Error("zero"); return x * x; }',
  ].join('\n');
  const report = core.verify(strict);
  assert.equal(report.verdict, 'fail');
  assert.equal(report.functions[0].failures[0].kind, 'throw');

  const allowed = strict.replace('// @ensures', '// @mayThrow\n// @ensures');
  assert.equal(core.verify(allowed).verdict, 'pass');
});

test('vacuous requires and vacuous ensures are warned about', () => {
  const source = [
    '// @domain x: int 0..3',
    '// @requires x > 100',
    '// @ensures true',
    'function f(x) { return x; }',
  ].join('\n');
  const report = core.verify(source);
  const warnings = report.functions[0].warnings.join('\n');
  assert.match(warnings, /vacuous/);
  assert.match(warnings, /never fail/);
  assert.equal(report.functions[0].checked, 0);
});

test('ensures that never mention result are flagged', () => {
  const { functions } = core.parseSource(
    '// @domain x: int 0..3\n// @ensures x >= 0\nfunction f(x) { return x; }');
  assert.match(core.lintFunction(functions[0]).join('\n'), /never mentions result/);
});

test('missing domains fall back with a warning', () => {
  const report = core.verify('// @ensures result == x\nfunction id(x) { return x; }');
  assert.equal(report.verdict, 'pass');
  assert.match(report.functions[0].warnings.join('\n'), /no @domain/);
});

test('uncontracted functions are listed, not checked', () => {
  const report = core.verify(core.EXAMPLES.clamp.source + '\nfunction helper() { return 1; }\n');
  assert.deepEqual(report.uncontracted, ['helper']);
});

test('no contract at all is an error verdict', () => {
  const report = core.verify('function f(x) { return x; }');
  assert.equal(report.verdict, 'error');
});

test('contract errors are reported with the offending clause', () => {
  const source = '// @domain x: int 0..3\n// @ensures result > missing\nfunction f(x) { return x; }';
  const report = core.verify(source);
  assert.equal(report.verdict, 'error');
  assert.match(report.functions[0].contractError.where, /missing/);
});

test('arrow functions can carry contracts', () => {
  const source = [
    '// @domain x: int -5..5',
    '// @ensures result == x * 2',
    'const twice = (x) => { return x * 2; };',
  ].join('\n');
  assert.equal(core.verify(source).verdict, 'pass');
});

test('string domains and length contracts work', () => {
  const source = [
    '// @domain s: string ["", "a", "abcd"]',
    '// @ensures result == s.length',
    'function size(s) { return s.length; }',
  ].join('\n');
  assert.equal(core.verify(source).verdict, 'pass');
});

test('mutation kills return-value mutants under a strong contract', () => {
  const mutation = core.mutate(core.EXAMPLES.clamp.source);
  assert.ok(mutation.totals.killed >= 3);
  assert.ok(mutation.score >= 50);
});

test('mutation exposes the weak contract: every mutant survives', () => {
  const mutation = core.mutate(core.EXAMPLES.weak.source);
  assert.equal(mutation.score, 0);
  assert.ok(mutation.totals.survived >= 2);
});

test('mutation refuses a failing baseline', () => {
  const mutation = core.mutate(core.EXAMPLES.discount.source);
  assert.match(mutation.error, /passing baseline/);
});

test('markdown report carries verdict, counterexample and limits', () => {
  const report = core.verify(core.EXAMPLES.discount.source);
  const md = core.renderMarkdown(report);
  assert.match(md, /FAIL/);
  assert.match(md, /counterexample/);
  assert.match(md, /not a proof/);
});

test('bundled example files match the built-in examples', () => {
  for (const name of ['clamp', 'discount', 'weak']) {
    const file = fs.readFileSync(path.join(__dirname, '..', 'examples', name + '.js'), 'utf8');
    assert.equal(file, core.EXAMPLES[name].source);
  }
});

test('the function under test has no require or process', () => {
  const source = [
    '// @domain x: int 0..1',
    '// @ensures result == "undefined"',
    'function probe(x) { return typeof process; }',
  ].join('\n');
  assert.equal(core.verify(source).verdict, 'pass');
});

test('mcp tools check, lint and explain', () => {
  assert.equal(mcp.callTool('check_contracts', { source: core.EXAMPLES.clamp.source }).verdict, 'pass');
  assert.equal(mcp.callTool('lint_contracts', { source: 'function f() {}' }).functions[0].hasContract, false);
  assert.ok(mcp.callTool('contract_syntax').annotations.length >= 4);
  assert.equal(mcp.TOOLS.length, 5);
});

test('studio server serves health, examples and checks', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.tool, 'PV8');
    const home = await (await fetch(base + '/')).text();
    assert.match(home, /PV8/);
    const res = await fetch(base + '/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: core.EXAMPLES.discount.source }),
    });
    const data = await res.json();
    assert.equal(data.report.verdict, 'fail');
    const bad = await fetch(base + '/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});
