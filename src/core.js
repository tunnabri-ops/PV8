'use strict';
/**
 * PV8 core: contract checking for plain JavaScript functions.
 *
 * A function carries its contract in comments directly above it:
 *
 *   // @domain x: int -10..10
 *   // @domain lo: int -10..10
 *   // @domain hi: int -10..10
 *   // @requires lo <= hi
 *   // @ensures result >= lo && result <= hi
 *   function clamp(x, lo, hi) { ... }
 *
 * PV8 enumerates the declared domains, keeps only the inputs the
 * precondition allows, runs the function, and checks every postcondition.
 * A failure comes back as a shrunk counterexample, not a stack trace.
 * It also mutates the function body and re-checks, so you can see whether
 * the contract is strong enough to catch a wrong implementation.
 *
 * This is bounded checking, not a proof: it covers exactly the domains
 * you declare, and says so in every report. Contract expressions are
 * parsed by the small evaluator below, never eval'd. The function under
 * test runs in a Node vm context with no require/process and a per-call
 * timeout; only run PV8 on code you would run yourself.
 */
const vm = require('node:vm');

/* ------------------------------------------------------------------ */
/* Contract expression language: tokenizer, parser, evaluator          */
/* ------------------------------------------------------------------ */

const TOKEN_RE = /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(===|!==|==|!=|<=|>=|&&|\|\||[()\[\],.?:+\-*\/%<>!])|([A-Za-z_$][A-Za-z0-9_$]*))/y;

function tokenize(src) {
  const tokens = [];
  let pos = 0;
  while (pos < src.length) {
    if (/^\s+$/.test(src.slice(pos))) break;
    TOKEN_RE.lastIndex = pos;
    const m = TOKEN_RE.exec(src);
    if (!m) throw new Error('cannot parse contract near: ' + src.slice(pos, pos + 20));
    pos = TOKEN_RE.lastIndex;
    if (m[1] !== undefined) tokens.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) tokens.push({ t: 'str', v: JSON.parse(m[2].replace(/^'/, '"').replace(/'$/, '"')) });
    else if (m[3] !== undefined) tokens.push({ t: 'op', v: m[3] });
    else tokens.push({ t: 'id', v: m[4] });
  }
  tokens.push({ t: 'eof', v: '' });
  return tokens;
}

const PRECEDENCE = {
  '||': 1, '&&': 2,
  '==': 3, '!=': 3, '===': 3, '!==': 3,
  '<': 4, '<=': 4, '>': 4, '>=': 4,
  '+': 5, '-': 5, '*': 6, '/': 6, '%': 6,
};

function parseExpr(src) {
  const tokens = tokenize(src);
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const expect = (v) => {
    const tok = next();
    if (tok.v !== v) throw new Error('expected "' + v + '" in contract: ' + src);
  };

  function primary() {
    const tok = next();
    let node;
    if (tok.t === 'num' || tok.t === 'str') node = { k: 'lit', v: tok.v };
    else if (tok.t === 'id') {
      if (tok.v === 'true') node = { k: 'lit', v: true };
      else if (tok.v === 'false') node = { k: 'lit', v: false };
      else if (tok.v === 'null') node = { k: 'lit', v: null };
      else node = { k: 'id', v: tok.v };
    } else if (tok.v === '(') {
      node = ternary();
      expect(')');
    } else if (tok.v === '[') {
      const items = [];
      if (peek().v !== ']') {
        items.push(ternary());
        while (peek().v === ',') { next(); items.push(ternary()); }
      }
      expect(']');
      node = { k: 'arr', items };
    } else if (tok.v === '!' || tok.v === '-') {
      node = { k: 'un', op: tok.v, a: primary() };
    } else {
      throw new Error('unexpected token "' + tok.v + '" in contract: ' + src);
    }
    // postfix: .length, .includes(x), [index], call on plain identifiers
    for (;;) {
      if (peek().v === '.') {
        next();
        const name = next();
        if (name.t !== 'id') throw new Error('expected property name in contract: ' + src);
        if (peek().v === '(') {
          next();
          const args = [];
          if (peek().v !== ')') {
            args.push(ternary());
            while (peek().v === ',') { next(); args.push(ternary()); }
          }
          expect(')');
          node = { k: 'method', obj: node, name: name.v, args };
        } else {
          node = { k: 'prop', obj: node, name: name.v };
        }
      } else if (peek().v === '[') {
        next();
        const idx = ternary();
        expect(']');
        node = { k: 'index', obj: node, idx };
      } else if (peek().v === '(' && node.k === 'id') {
        next();
        const args = [];
        if (peek().v !== ')') {
          args.push(ternary());
          while (peek().v === ',') { next(); args.push(ternary()); }
        }
        expect(')');
        node = { k: 'call', name: node.v, args };
      } else break;
    }
    return node;
  }

  function binary(minPrec) {
    let left = primary();
    for (;;) {
      const tok = peek();
      const prec = PRECEDENCE[tok.v];
      if (prec === undefined || prec < minPrec) break;
      next();
      const right = binary(prec + 1);
      left = { k: 'bin', op: tok.v, a: left, b: right };
    }
    return left;
  }

  function ternary() {
    const cond = binary(1);
    if (peek().v === '?') {
      next();
      const then = ternary();
      expect(':');
      const els = ternary();
      return { k: 'cond', cond, then, els };
    }
    return cond;
  }

  const ast = ternary();
  if (peek().t !== 'eof') throw new Error('trailing text in contract: ' + src);
  return ast;
}

const HELPERS = {
  abs: Math.abs, min: Math.min, max: Math.max, floor: Math.floor,
  ceil: Math.ceil, round: Math.round, sign: Math.sign,
  len: (v) => (v == null ? 0 : v.length),
  isInt: (v) => Number.isInteger(v),
  includes: (v, x) => v != null && v.includes(x),
  startsWith: (v, x) => typeof v === 'string' && v.startsWith(x),
  endsWith: (v, x) => typeof v === 'string' && v.endsWith(x),
};

function evalExpr(node, env) {
  switch (node.k) {
    case 'lit': return node.v;
    case 'arr': return node.items.map((n) => evalExpr(n, env));
    case 'id':
      if (node.v in env) return env[node.v];
      throw new Error('unknown name "' + node.v + '" in contract');
    case 'un': {
      const a = evalExpr(node.a, env);
      return node.op === '!' ? !a : -a;
    }
    case 'cond':
      return evalExpr(node.cond, env) ? evalExpr(node.then, env) : evalExpr(node.els, env);
    case 'prop': {
      const obj = evalExpr(node.obj, env);
      if (obj == null) throw new Error('reading .' + node.name + ' of ' + obj);
      if (node.name === 'length') return obj.length;
      throw new Error('only .length is available in contracts, not .' + node.name);
    }
    case 'index': {
      const obj = evalExpr(node.obj, env);
      if (obj == null) throw new Error('indexing ' + obj);
      return obj[evalExpr(node.idx, env)];
    }
    case 'method': {
      const obj = evalExpr(node.obj, env);
      const args = node.args.map((n) => evalExpr(n, env));
      if (node.name === 'includes' && obj != null && typeof obj.includes === 'function') {
        return obj.includes(args[0]);
      }
      if ((node.name === 'startsWith' || node.name === 'endsWith') && typeof obj === 'string') {
        return obj[node.name](args[0]);
      }
      throw new Error('method .' + node.name + '() is not available in contracts');
    }
    case 'call': {
      const fn = HELPERS[node.name];
      if (!fn) throw new Error('unknown helper "' + node.name + '()" in contract');
      return fn(...node.args.map((n) => evalExpr(n, env)));
    }
    case 'bin': {
      if (node.op === '&&') return Boolean(evalExpr(node.a, env)) && Boolean(evalExpr(node.b, env));
      if (node.op === '||') return Boolean(evalExpr(node.a, env)) || Boolean(evalExpr(node.b, env));
      const a = evalExpr(node.a, env);
      const b = evalExpr(node.b, env);
      switch (node.op) {
        case '==': case '===': return deepEqual(a, b);
        case '!=': case '!==': return !deepEqual(a, b);
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case '%': return a % b;
        default: throw new Error('unknown operator ' + node.op);
      }
    }
    default: throw new Error('bad contract node ' + node.k);
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  return false;
}

function mentionsName(node, name) {
  if (!node || typeof node !== 'object') return false;
  if (node.k === 'id' && node.v === name) return true;
  return Object.values(node).some((v) =>
    Array.isArray(v) ? v.some((n) => mentionsName(n, name)) : mentionsName(v, name));
}

/* ------------------------------------------------------------------ */
/* Source parsing: contract comments + function declarations           */
/* ------------------------------------------------------------------ */

function parseDomainSpec(spec) {
  const s = spec.trim();
  let m = s.match(/^int\s+(-?\d+)\.\.(-?\d+)(?:\s+step\s+(\d+))?$/);
  if (m) {
    const lo = Number(m[1]); const hi = Number(m[2]); const step = Number(m[3] || 1);
    if (hi < lo) throw new Error('empty domain: ' + spec);
    if ((hi - lo) / step > 100000) throw new Error('domain too large: ' + spec);
    const values = [];
    for (let v = lo; v <= hi; v += step) values.push(v);
    return values;
  }
  if (s === 'bool') return [false, true];
  m = s.match(/^(?:int|number|string)\s*\[(.*)\]$/s);
  if (m) {
    const inner = m[1].trim();
    if (!inner) return [];
    return splitTopLevel(inner).map((part) => {
      const p = part.trim();
      if (/^-?\d+(\.\d+)?$/.test(p)) return Number(p);
      if (/^(".*"|'.*')$/s.test(p)) return JSON.parse(p.replace(/^'/, '"').replace(/'$/, '"'));
      if (p === 'true') return true;
      if (p === 'false') return false;
      if (p === 'null') return null;
      throw new Error('cannot read domain value: ' + p);
    });
  }
  throw new Error('cannot read domain "' + spec + '" (use: int -10..10, int [0, 1, 5], number [0, 0.5], string ["", "a"], bool)');
}

function splitTopLevel(s) {
  const parts = [];
  let depth = 0; let quote = null; let cur = '';
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

const FN_RE = /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/;
const ARROW_RE = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(([^)]*)\)\s*(?:=>)?/;

/**
 * Extract every function that carries at least one contract annotation,
 * plus plain functions (reported as uncontracted). Body offsets are kept
 * so mutation can rewrite the body in place.
 */
function parseSource(source) {
  const lines = source.split('\n');
  const lineOffsets = [];
  let offset = 0;
  for (const line of lines) { lineOffsets.push(offset); offset += line.length + 1; }

  const functions = [];
  let pending = null;
  const fresh = () => ({ requires: [], ensures: [], domains: {}, mayThrow: false, line: 0 });

  lines.forEach((line, idx) => {
    const ann = line.match(/^\s*\/\/\s*@(requires|ensures|domain|mayThrow)\b\s*(.*)$/);
    if (ann) {
      if (!pending) { pending = fresh(); pending.line = idx + 1; }
      const [, kind, rest] = ann;
      if (kind === 'mayThrow') pending.mayThrow = true;
      else if (kind === 'domain') {
        const dm = rest.match(/^([A-Za-z_$][\w$]*)\s*:\s*(.+)$/);
        if (!dm) throw new Error('line ' + (idx + 1) + ': @domain needs "name: spec"');
        pending.domains[dm[1]] = parseDomainSpec(dm[2]);
      } else {
        pending[kind].push({ text: rest.trim(), ast: parseExpr(rest.trim()), line: idx + 1 });
      }
      return;
    }
    const fn = line.match(FN_RE) || line.match(ARROW_RE);
    if (fn) {
      const params = fn[2].split(',').map((p) => p.trim().split('=')[0].trim()).filter(Boolean);
      const contract = pending || fresh();
      // Body span: first { at or after this line, brace-matched.
      const start = lineOffsets[idx];
      const braceAt = source.indexOf('{', start);
      let bodyStart = -1; let bodyEnd = -1;
      if (braceAt !== -1) {
        let depth = 0; let quote = null;
        for (let i = braceAt; i < source.length; i++) {
          const ch = source[i];
          if (quote) { if (ch === quote && source[i - 1] !== '\\') quote = null; continue; }
          if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
          if (ch === '{') depth++;
          if (ch === '}') { depth--; if (depth === 0) { bodyStart = braceAt; bodyEnd = i; break; } }
        }
      }
      functions.push({
        name: fn[1], params, line: idx + 1,
        requires: contract.requires, ensures: contract.ensures,
        domains: contract.domains, mayThrow: contract.mayThrow,
        hasContract: contract.requires.length + contract.ensures.length > 0,
        bodyStart, bodyEnd,
      });
      pending = null;
      return;
    }
    if (line.trim() && !line.trim().startsWith('//')) pending = null;
  });
  return { functions };
}

/* ------------------------------------------------------------------ */
/* Running the function under test                                     */
/* ------------------------------------------------------------------ */

function loadFunctions(source, names) {
  const sandbox = { Math, JSON, Number, String, Boolean, Array, Object };
  const context = vm.createContext(sandbox);
  const script = new vm.Script(
    source + '\n;globalThis.__pv8 = {' + names.map((n) => JSON.stringify(n) + ': typeof ' + n + ' === "function" ? ' + n + ' : null').join(',') + '};',
    { filename: 'under-test.js' });
  script.runInContext(context, { timeout: 1000 });
  return { context, fns: sandbox.__pv8 || {} };
}

const callScripts = new WeakMap();

function callFunction(context, name, args) {
  context.__pv8Args = args;
  let byName = callScripts.get(context);
  if (!byName) { byName = new Map(); callScripts.set(context, byName); }
  let script = byName.get(name);
  if (!script) {
    script = new vm.Script('__pv8[' + JSON.stringify(name) + '](...__pv8Args)');
    byName.set(name, script);
  }
  return script.runInContext(context, { timeout: 250 });
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

const DEFAULT_DOMAIN = [-2, -1, 0, 1, 2, 10];

function combinations(domains) {
  let combos = [[]];
  for (const values of domains) {
    const next = [];
    for (const combo of combos) for (const v of values) next.push([...combo, v]);
    combos = next;
  }
  return combos;
}

function checkOne(context, fn, args) {
  const env = {};
  fn.params.forEach((p, i) => { env[p] = args[i]; });
  for (const req of fn.requires) {
    let ok;
    try { ok = evalExpr(req.ast, env); }
    catch (err) { return { status: 'contract-error', where: '@requires ' + req.text, message: err.message }; }
    if (!ok) return { status: 'skipped' };
  }
  let result;
  try {
    result = callFunction(context, fn.name, args);
  } catch (err) {
    if (fn.mayThrow) return { status: 'threw-allowed' };
    return { status: 'fail', kind: 'throw', message: String(err && err.message || err) };
  }
  const fullEnv = { ...env, result };
  for (let i = 0; i < fn.ensures.length; i++) {
    const ens = fn.ensures[i];
    let ok;
    try { ok = evalExpr(ens.ast, fullEnv); }
    catch (err) { return { status: 'contract-error', where: '@ensures ' + ens.text, message: err.message, result }; }
    if (!ok) return { status: 'fail', kind: 'ensures', ensuresIndex: i, ensures: ens.text, result };
  }
  return { status: 'pass', result };
}

/** Shrink integer arguments toward 0 while the same failure reproduces. */
function shrink(context, fn, args, failure) {
  let current = args.slice();
  const stillFails = (candidate) => {
    const r = checkOne(context, fn, candidate);
    return r.status === 'fail' && r.kind === failure.kind &&
      (failure.kind !== 'ensures' || r.ensuresIndex === failure.ensuresIndex);
  };
  for (let round = 0; round < 8; round++) {
    let improved = false;
    for (let i = 0; i < current.length; i++) {
      const v = current[i];
      if (!Number.isInteger(v) || v === 0) continue;
      const candidates = [0, Math.trunc(v / 2), v - Math.sign(v)];
      for (const c of candidates) {
        if (c === v) continue;
        const trial = current.slice();
        trial[i] = c;
        if (stillFails(trial)) { current = trial; improved = true; break; }
      }
    }
    if (!improved) break;
  }
  const final = checkOne(context, fn, current);
  return { args: current, result: final.result, message: final.message };
}

function lintFunction(fn) {
  const warnings = [];
  if (!fn.hasContract) {
    warnings.push('no contract: add @requires/@ensures comments above the function');
    return warnings;
  }
  if (fn.ensures.length === 0) warnings.push('no @ensures: nothing is guaranteed about the result');
  for (const ens of fn.ensures) {
    if (ens.text === 'true') warnings.push('@ensures true is vacuous: it can never fail');
    else if (!mentionsName(ens.ast, 'result')) {
      warnings.push('@ensures "' + ens.text + '" never mentions result, so it says nothing about the output');
    }
  }
  for (const p of fn.params) {
    if (!fn.domains[p]) {
      warnings.push('no @domain for "' + p + '": using the default ' + JSON.stringify(DEFAULT_DOMAIN));
    }
  }
  for (const name of Object.keys(fn.domains)) {
    if (!fn.params.includes(name)) warnings.push('@domain for unknown parameter "' + name + '"');
  }
  return warnings;
}

function verify(source, options = {}) {
  const cap = options.cap || 20000;
  const { functions } = parseSource(source);
  const contracted = functions.filter((f) => f.hasContract);
  const report = {
    tool: 'PV8', verdict: 'pass', functions: [],
    uncontracted: functions.filter((f) => !f.hasContract).map((f) => f.name),
    totals: { checked: 0, skipped: 0, failures: 0 },
    note: 'Bounded checking over the declared domains only. A pass means no counterexample inside those domains, not a proof for all inputs.',
  };
  if (contracted.length === 0) {
    report.verdict = 'error';
    report.error = 'no function carries a @requires/@ensures contract';
    return report;
  }
  let loaded;
  try {
    loaded = loadFunctions(source, contracted.map((f) => f.name));
  } catch (err) {
    report.verdict = 'error';
    report.error = 'could not load the source: ' + String(err && err.message || err);
    return report;
  }

  for (const fn of contracted) {
    const entry = {
      name: fn.name, params: fn.params, line: fn.line,
      requires: fn.requires.map((r) => r.text),
      ensures: fn.ensures.map((e) => e.text),
      domains: {}, checked: 0, skipped: 0, threwAllowed: 0,
      failures: [], warnings: lintFunction(fn), truncated: false,
    };
    if (!loaded.fns[fn.name]) {
      entry.error = 'function "' + fn.name + '" was not found after loading the source';
      report.verdict = 'error';
      report.functions.push(entry);
      continue;
    }
    const domainLists = fn.params.map((p) => {
      const values = fn.domains[p] || DEFAULT_DOMAIN;
      entry.domains[p] = values.length > 12
        ? values[0] + '..' + values[values.length - 1] + ' (' + values.length + ' values)'
        : values;
      return values;
    });
    let combos = combinations(domainLists);
    if (combos.length > cap) {
      const stride = combos.length / cap;
      const sampled = [];
      for (let i = 0; i < cap; i++) sampled.push(combos[Math.floor(i * stride)]);
      combos = sampled;
      entry.truncated = true;
      entry.warnings.push('domain product exceeded the cap of ' + cap + '; checked an evenly spaced sample, so coverage is partial');
    }
    let firstFailure = null;
    for (const args of combos) {
      const r = checkOne(loaded.context, fn, args);
      if (r.status === 'skipped') { entry.skipped++; continue; }
      if (r.status === 'contract-error') {
        entry.contractError = { where: r.where, message: r.message, args: zipArgs(fn, args) };
        break;
      }
      entry.checked++;
      if (r.status === 'threw-allowed') entry.threwAllowed++;
      if (r.status === 'fail' && !firstFailure) {
        firstFailure = { args, failure: r };
      }
      if (r.status === 'fail') entry.failureCount = (entry.failureCount || 0) + 1;
    }
    if (firstFailure) {
      const small = shrink(loaded.context, fn, firstFailure.args, firstFailure.failure);
      entry.failures.push({
        kind: firstFailure.failure.kind,
        ensures: firstFailure.failure.ensures || null,
        message: small.message || firstFailure.failure.message || null,
        counterexample: zipArgs(fn, small.args),
        result: small.result === undefined ? null : small.result,
        originalArgs: zipArgs(fn, firstFailure.args),
      });
    }
    if (entry.checked === 0 && !entry.contractError) {
      entry.warnings.push('vacuous: @requires rejected every input in the domain, so nothing was checked');
    }
    report.totals.checked += entry.checked;
    report.totals.skipped += entry.skipped;
    report.totals.failures += entry.failureCount || 0;
    if (entry.contractError) report.verdict = 'error';
    else if (entry.failures.length && report.verdict === 'pass') report.verdict = 'fail';
    report.functions.push(entry);
  }
  return report;
}

function zipArgs(fn, args) {
  const out = {};
  fn.params.forEach((p, i) => { out[p] = args[i]; });
  return out;
}

/* ------------------------------------------------------------------ */
/* Mutation: is the contract strong enough to catch a wrong body?      */
/* ------------------------------------------------------------------ */

const MUTATIONS = [
  ['<=', '<'], ['>=', '>'], ['<', '<='], ['>', '>='],
  ['===', '!=='], ['!==', '==='], ['==', '!='], ['!=', '=='],
  ['&&', '||'], ['||', '&&'],
  ['+', '-'], ['-', '+'], ['*', '/'], ['/', '*'],
  ['true', 'false'], ['false', 'true'],
];

function mutantSources(source, fn, limit = 40) {
  if (fn.bodyStart < 0) return [];
  const body = source.slice(fn.bodyStart, fn.bodyEnd + 1);
  const mutants = [];
  // Blank out strings/comments so operators inside them are not mutated.
  const masked = body.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/[^\n]*/g,
    (s) => ' '.repeat(s.length));
  for (const [from, to] of MUTATIONS) {
    let at = 0;
    for (;;) {
      const idx = masked.indexOf(from, at);
      if (idx === -1) break;
      at = idx + from.length;
      // Word operators need word boundaries; + and - must not be part of ++/--/+=/-=
      if (/^[a-z]+$/.test(from)) {
        const before = masked[idx - 1] || ' ';
        const after = masked[idx + from.length] || ' ';
        if (/[\w$]/.test(before) || /[\w$]/.test(after)) continue;
      }
      if ((from === '+' || from === '-') &&
          (masked[idx - 1] === from || masked[idx + 1] === from || masked[idx + 1] === '=')) continue;
      // Skip the second character of a two-character operator already covered.
      if ((from === '<' || from === '>') && masked[idx + 1] === '=') continue;
      if ((from === '+' || from === '-') && masked[idx - 1] === 'e') continue;
      const mutatedBody = body.slice(0, idx) + to + body.slice(idx + from.length);
      mutants.push({
        description: fn.name + ': "' + from + '" -> "' + to + '" at body offset ' + idx,
        source: source.slice(0, fn.bodyStart) + mutatedBody + source.slice(fn.bodyEnd + 1),
      });
      if (mutants.length >= limit) return mutants;
    }
  }
  // Return-value mutants: `return expr;` -> `return (expr) + 1;`
  const returnRe = /\breturn\s+([^;{}]+);/g;
  let rm;
  while ((rm = returnRe.exec(masked)) !== null) {
    const exprAt = rm.index + rm[0].indexOf(rm[1]);
    const mutatedBody = body.slice(0, exprAt) + '(' + body.slice(exprAt, exprAt + rm[1].length) +
      ') + 1' + body.slice(exprAt + rm[1].length);
    mutants.push({
      description: fn.name + ': return value + 1 at body offset ' + rm.index,
      source: source.slice(0, fn.bodyStart) + mutatedBody + source.slice(fn.bodyEnd + 1),
    });
    if (mutants.length >= limit) return mutants;
  }
  // Constant mutants: n -> n + 1
  const numRe = /\b\d+(?:\.\d+)?\b/g;
  let nm;
  while ((nm = numRe.exec(masked)) !== null) {
    const mutatedBody = body.slice(0, nm.index) + String(Number(nm[0]) + 1) +
      body.slice(nm.index + nm[0].length);
    mutants.push({
      description: fn.name + ': constant ' + nm[0] + ' -> ' + (Number(nm[0]) + 1) +
        ' at body offset ' + nm.index,
      source: source.slice(0, fn.bodyStart) + mutatedBody + source.slice(fn.bodyEnd + 1),
    });
    if (mutants.length >= limit) return mutants;
  }
  return mutants;
}

function mutate(source, options = {}) {
  const { functions } = parseSource(source);
  const contracted = functions.filter((f) => f.hasContract);
  const baseline = verify(source, options);
  const result = {
    tool: 'PV8', baseline: baseline.verdict, functions: [],
    totals: { mutants: 0, killed: 0, survived: 0, invalid: 0 },
    note: 'A survived mutant is a wrong implementation your contract cannot tell apart from the real one. Strengthen @ensures or widen the domains.',
  };
  if (baseline.verdict !== 'pass') {
    result.error = 'fix the contract failures first: mutation only means something against a passing baseline';
    return result;
  }
  for (const fn of contracted) {
    const entry = { name: fn.name, mutants: [], killed: 0, survived: 0, invalid: 0 };
    for (const mutant of mutantSources(source, fn, options.limit || 40)) {
      const check = verify(mutant.source, { cap: options.cap || 20000 });
      let status;
      if (check.verdict === 'fail') status = 'killed';
      else if (check.verdict === 'pass') status = 'survived';
      else status = 'invalid';
      entry[status]++;
      entry.mutants.push({ description: mutant.description, status });
    }
    entry.score = entry.killed + entry.survived === 0
      ? null
      : Math.round((entry.killed / (entry.killed + entry.survived)) * 100);
    result.totals.mutants += entry.mutants.length;
    result.totals.killed += entry.killed;
    result.totals.survived += entry.survived;
    result.totals.invalid += entry.invalid;
    result.functions.push(entry);
  }
  const { killed, survived } = result.totals;
  result.score = killed + survived === 0 ? null : Math.round((killed / (killed + survived)) * 100);
  return result;
}

/* ------------------------------------------------------------------ */
/* Reports, examples, scaffold                                         */
/* ------------------------------------------------------------------ */

function renderMarkdown(report, mutation) {
  const lines = ['# PV8 contract report', ''];
  lines.push('Verdict: **' + report.verdict.toUpperCase() + '** — ' +
    report.totals.checked + ' inputs checked, ' + report.totals.skipped +
    ' rejected by @requires, ' + report.totals.failures + ' failing inputs.');
  lines.push('', '> ' + report.note, '');
  if (report.error) lines.push('Error: ' + report.error, '');
  for (const fn of report.functions) {
    lines.push('## ' + fn.name + '(' + fn.params.join(', ') + ')', '');
    for (const r of fn.requires) lines.push('- requires: `' + r + '`');
    for (const e of fn.ensures) lines.push('- ensures: `' + e + '`');
    lines.push('- checked ' + fn.checked + ', skipped ' + fn.skipped +
      (fn.truncated ? ' (sampled: domain over cap)' : ''));
    for (const f of fn.failures) {
      lines.push('- **counterexample**: `' + JSON.stringify(f.counterexample) + '` -> `' +
        JSON.stringify(f.result) + '`' +
        (f.ensures ? ' breaks ensures `' + f.ensures + '`' : ' threw: ' + f.message));
    }
    if (fn.contractError) {
      lines.push('- **contract error** in `' + fn.contractError.where + '`: ' + fn.contractError.message);
    }
    for (const w of fn.warnings) lines.push('- warning: ' + w);
    lines.push('');
  }
  if (report.uncontracted.length) {
    lines.push('Functions without a contract: ' + report.uncontracted.join(', '), '');
  }
  if (mutation && !mutation.error) {
    lines.push('## Contract strength (mutation)', '');
    lines.push('Score: **' + (mutation.score === null ? 'n/a' : mutation.score + '/100') + '** — ' +
      mutation.totals.killed + ' mutants killed, ' + mutation.totals.survived +
      ' survived, ' + mutation.totals.invalid + ' invalid.');
    for (const fn of mutation.functions) {
      for (const m of fn.mutants.filter((x) => x.status === 'survived')) {
        lines.push('- survived: ' + m.description);
      }
    }
    lines.push('', '> ' + mutation.note, '');
  }
  return lines.join('\n');
}

const EXAMPLES = {
  clamp: {
    title: 'clamp — a contract that holds',
    source: [
      '// @domain x: int -12..12',
      '// @domain lo: int -6..6',
      '// @domain hi: int -6..6',
      '// @requires lo <= hi',
      '// @ensures result >= lo && result <= hi',
      '// @ensures x < lo ? result == lo : x > hi ? result == hi : result == x',
      'function clamp(x, lo, hi) {',
      '  if (x < lo) return lo;',
      '  if (x > hi) return hi;',
      '  return x;',
      '}',
      '',
    ].join('\n'),
  },
  discount: {
    title: 'discount — a bug the contract catches',
    source: [
      '// @domain price: int 0..100',
      '// @domain percent: int 0..100',
      '// @ensures result >= 0 && result <= price',
      '// @ensures percent == 0 ? result == price : true',
      '// @ensures percent == 100 ? result == 0 : true',
      'function discount(price, percent) {',
      '  return price - Math.round(price * percent / 100) + (percent > 50 ? 1 : 0);',
      '}',
      '',
    ].join('\n'),
  },
  weak: {
    title: 'weak — passes, but the contract is too weak to notice a wrong body',
    source: [
      '// @domain a: int -10..10',
      '// @domain b: int -10..10',
      '// @ensures result >= a || result >= b',
      'function larger(a, b) {',
      '  return a > b ? a : b;',
      '}',
      '',
    ].join('\n'),
  },
};

function explain() {
  return {
    annotations: [
      '@domain name: int -10..10 | int [0, 1, 5] | number [0, 0.5, 1] | string ["", "a"] | bool',
      '@requires <expr>   precondition: inputs that fail it are skipped, not failed',
      '@ensures <expr>    postcondition over the parameters and `result`',
      '@mayThrow          throwing is an acceptable outcome for allowed inputs',
    ],
    expressions: 'Numbers, strings, true/false/null, parameters, result, + - * / %, comparisons, && || !, ternary ?:, .length, [index], .includes(x), helpers abs/min/max/floor/ceil/round/sign/len/isInt/includes/startsWith/endsWith. == compares arrays by value.',
    limits: 'Bounded checking over declared domains, not a proof. Pure functions only: no IO, no async, no mutation of arguments is observed. The function runs in a vm context without require/process, but only check code you would run yourself.',
  };
}

module.exports = {
  parseExpr, evalExpr, parseDomainSpec, parseSource, lintFunction,
  verify, mutate, renderMarkdown, EXAMPLES, explain, DEFAULT_DOMAIN,
};
