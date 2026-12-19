'use strict';
/**
 * Minimal MCP stdio server (newline-delimited JSON-RPC).
 * It checks contracts in source the caller supplies and reports
 * counterexamples or surviving mutants. The function under test runs in
 * a vm context without require/process; nothing is written to disk and
 * nothing reaches the network.
 */
const readline = require('node:readline');
const core = require('./core');

const SOURCE = {
  type: 'string',
  description: 'JavaScript source with @domain/@requires/@ensures contract comments above each function.',
};

const TOOLS = [
  {
    name: 'check_contracts',
    description: 'Check every @requires/@ensures contract over its declared @domain. Returns verdict, counts, warnings and a shrunk counterexample for each failing function. Bounded checking, not a proof.',
    inputSchema: { type: 'object', properties: { source: SOURCE }, required: ['source'] },
  },
  {
    name: 'contract_strength',
    description: 'Mutate each contracted function body (operator swaps) and re-check. A survived mutant is a wrong implementation the contract cannot catch; use it to strengthen @ensures.',
    inputSchema: { type: 'object', properties: { source: SOURCE }, required: ['source'] },
  },
  {
    name: 'lint_contracts',
    description: 'List contract quality warnings without running anything: vacuous ensures, ensures that never mention result, missing domains, uncontracted functions.',
    inputSchema: { type: 'object', properties: { source: SOURCE }, required: ['source'] },
  },
  {
    name: 'contract_examples',
    description: 'Return three worked examples: a contract that holds, a bug a contract catches, and a contract too weak to catch a wrong body.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'contract_syntax',
    description: 'Return the contract annotation and expression syntax reference, with the stated limits.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'check_contracts':
      return core.verify(args.source || '');
    case 'contract_strength':
      return core.mutate(args.source || '');
    case 'lint_contracts': {
      const { functions } = core.parseSource(args.source || '');
      return {
        functions: functions.map((fn) => ({
          name: fn.name, hasContract: fn.hasContract, warnings: core.lintFunction(fn),
        })),
      };
    }
    case 'contract_examples':
      return { examples: core.EXAMPLES };
    case 'contract_syntax':
      return core.explain();
    default:
      throw new Error('unknown tool: ' + name);
  }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const reply = (result) => process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    const fail = (message) => process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } }) + '\n');
    try {
      if (msg.method === 'initialize') {
        reply({
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'pv8', version: '1.0.0' },
        });
      } else if (msg.method === 'tools/list') {
        reply({ tools: TOOLS });
      } else if (msg.method === 'tools/call') {
        const result = callTool(msg.params.name, msg.params.arguments || {});
        reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } else if (msg.method === 'ping') {
        reply({});
      } else if (msg.id !== undefined) {
        fail('unknown method: ' + msg.method);
      }
    } catch (err) {
      fail(String(err && err.message || err));
    }
  });
}

module.exports = { start, callTool, TOOLS };
