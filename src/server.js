'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const core = require('./core');

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) reject(new Error('request body too large (2 MB limit)'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

/**
 * Local studio server. The CLI binds 127.0.0.1 only, because checking
 * runs the pasted function in a vm context on this machine.
 */
function createServer() {
  const indexFile = path.join(__dirname, '..', 'public', 'index.html');
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(indexFile, 'utf8'));
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, tool: 'PV8' });
      }
      if (req.method === 'GET' && url.pathname === '/api/examples') {
        return sendJson(res, 200, { examples: core.EXAMPLES, explain: core.explain() });
      }
      if (req.method === 'POST' && (url.pathname === '/api/check' || url.pathname === '/api/mutate')) {
        const body = await readBody(req);
        if (!body.source || !String(body.source).trim()) {
          return sendJson(res, 400, { error: 'source is required' });
        }
        const source = String(body.source);
        const report = core.verify(source);
        const mutation = url.pathname === '/api/mutate' ? core.mutate(source) : null;
        return sendJson(res, 200, { report, mutation, markdown: core.renderMarkdown(report, mutation) });
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      return sendJson(res, 400, { error: String(err && err.message || err) });
    }
  });
}

module.exports = { createServer };
