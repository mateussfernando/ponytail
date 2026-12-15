import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  findConversationByRecentMessage,
  isTestCommand,
  parseTranscript,
  readConversationMetrics,
  testCounts,
} from '../lib/transcript.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '..', 'dist');

test('isTestCommand accepts real test runners and rejects search/read commands', () => {
  const positives = [
    'npm test',
    'npm run test:unit',
    'pnpm --prefix app test',
    'yarn test',
    'yarn vitest run',
    'bun test',
    'npx vitest run',
    'jest --watchAll=false',
    'pytest -q',
    'python -m unittest discover',
    'node --test test/*.test.mjs',
    'cd app && cargo test',
    'Set-Location C:\\repo; go test ./...',
    'dotnet test',
  ];
  for (const cmd of positives) {
    assert.equal(isTestCommand(cmd), true, `expected true for: ${cmd}`);
  }

  const negatives = [
    'Select-String -Pattern "npm test" -Path README.md',
    'grep -rn "pytest" src/',
    'rg "vitest" package.json',
    'cat package.json',
    'echo "npm test"',
    'npm install vitest',
    'git status',
  ];
  for (const cmd of negatives) {
    assert.equal(isTestCommand(cmd), false, `expected false for: ${cmd}`);
  }
});

test('testCounts extracts passed and failed counts across formats', () => {
  assert.deepEqual(testCounts('Tests  12 passed (12)'), { passed: 12 });
  assert.deepEqual(testCounts('Tests: 2 failed, 8 passed, 10 total'), { passed: 8, failed: 2 });
  assert.deepEqual(testCounts('ℹ pass 9\nℹ fail 1'), { passed: 9, failed: 1 });
  assert.deepEqual(testCounts('14 passing\n3 failing'), { passed: 14, failed: 3 });
  assert.deepEqual(testCounts('Passed: 5, Failed: 0'), { passed: 5, failed: 0 });
});

test('parseTranscript computes tokens, turns, agentMs, level transitions, and test lifecycle', () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-15T17:00:00Z',
      content: '<USER_REQUEST>\nFix bug in parser\n</USER_REQUEST>',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-15T17:00:05Z',
      model: 'gemini-4-neon',
      input_tokens: 1000,
      cache_read_tokens: 500,
      output_tokens: 120,
      tool_calls: [
        { name: 'read_file', args: { Path: '"C:\\\\plugins\\\\ponytail\\\\skills\\\\ponytail\\\\SKILL.md"' } },
        { name: 'run_command', args: { CommandLine: '"npm test"' } },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-15T17:00:06Z',
      content: 'Created At: 2026-12-15T14:00:06-03:00\nCompleted At: 2026-12-15T14:00:07-03:00\n# SKILL.md',
    }),
    JSON.stringify({
      step_index: 3,
      type: 'GENERIC',
      status: 'DONE',
      exit_code: 0,
      created_at: '2026-12-15T17:00:08Z',
      content: 'Created At: 2026-12-15T14:00:08-03:00\nCompleted At: 2026-12-15T14:00:12-03:00\nℹ pass 7\nℹ fail 0',
    }),
    JSON.stringify({
      step_index: 4,
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-15T17:01:00Z',
      content: '<USER_REQUEST>\n/ponytail ultra\n</USER_REQUEST>',
    }),
    JSON.stringify({
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-15T17:01:04Z',
      model: 'claude-opus-5-5-high',
      input_tokens: 400,
      cache_read_tokens: 100,
      output_tokens: 80,
      tool_calls: [{ name: 'edit_file', args: { Path: '"src/app.ts"' } }],
    }),
    JSON.stringify({
      step_index: 6,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-15T17:01:05Z',
      content: 'Created At: 2026-12-15T14:01:05-03:00\nCompleted At: 2026-12-15T14:01:06-03:00\nEdited.',
    }),
  ].join('\n');

  const res = parseTranscript(lines);
  assert.equal(res.title, 'Fix bug in parser');
  assert.equal(res.turns, 2);
  assert.equal(res.level, 'ultra');
  assert.equal(res.model, 'claude-opus-5-5-high');
  assert.deepEqual(res.tokens, {
    input: 1400,
    cacheRead: 600,
    cacheWrite: 0,
    output: 200,
    total: 2200,
  });
  assert.equal(res.agentMs, 12_000 + 6_000);
  assert.equal(res.tests.state, 'stale');
  assert.equal(res.tests.passed, 7);
  assert.equal(res.tests.failed, 0);

  const offRes = parseTranscript(
    lines +
      '\n' +
      JSON.stringify({
        step_index: 7,
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-15T17:02:00Z',
        content: '<USER_REQUEST>\nstop ponytail\n</USER_REQUEST>',
      }),
  );
  assert.equal(offRes.level, 'off');
});

test('parseTranscript reads truncated step output.txt and blocks traversal', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-band-trunc-'));
  try {
    const convDir = path.join(tmp, 'conv-12345678');
    const stepDir = path.join(convDir, '.system_generated', 'steps', '3');
    fs.mkdirSync(stepDir, { recursive: true });
    fs.writeFileSync(path.join(stepDir, 'output.txt'), 'some log\nTests: 1 failed, 4 passed\n', 'utf8');

    const jsonl = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-15T17:00:00Z',
        content: '<USER_REQUEST>\nrun\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T17:00:01Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"npx jest"' } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        exit_code: 1,
        created_at: '2026-12-15T17:00:03Z',
        content: 'Truncated. See file:///x/.system_generated/steps/3/output.txt',
      }),
    ].join('\n');

    const parsed = parseTranscript(jsonl, { brainConvDir: convDir });
    assert.equal(parsed.tests.state, 'fail');
    assert.equal(parsed.tests.passed, 4);
    assert.equal(parsed.tests.failed, 1);

    // Unsafe conversation ID must be rejected by readConversationMetrics.
    assert.equal(readConversationMetrics(tmp, '../conv-12345678'), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('findConversationByRecentMessage returns unique match and null when ambiguous', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-band-match-'));
  try {
    const now = Date.now();
    const iso = new Date(now + 100).toISOString();
    const writeConv = (id, msg) => {
      const logs = path.join(tmp, id, '.system_generated', 'logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(
        path.join(logs, 'transcript.jsonl'),
        JSON.stringify({ type: 'USER_INPUT', created_at: iso, content: `<USER_REQUEST>\n${msg}\n</USER_REQUEST>` }) + '\n',
        'utf8',
      );
    };
    writeConv('conv-aaaa1111', '/ponytail ultra');
    writeConv('conv-bbbb2222', '/ponytail-review');

    assert.equal(findConversationByRecentMessage(tmp, '/ponytail ultra', now), 'conv-aaaa1111');
    writeConv('conv-cccc3333', '/ponytail ultra');
    assert.equal(findConversationByRecentMessage(tmp, '/ponytail ultra', now), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dist/band.html is self-contained and under 10 MiB', () => {
  const htmlPath = path.join(distDir, 'band.html');
  assert.ok(fs.existsSync(htmlPath), 'dist/band.html must exist');
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(html.length > 500 && Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i);
});

test('bundled dist/server.mjs serves MCP Apps metadata and tools over stdio', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-band-mcp-'));
  const convId = 'conv-9eb8302a-test';
  const logsDir = path.join(tmp, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-15T17:10:00Z',
        content: '<USER_REQUEST>\n/ponytail full\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T17:10:04Z',
        model: 'gemini-4-neon',
        input_tokens: 300,
        cache_read_tokens: 200,
        output_tokens: 50,
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  const serverPath = path.join(distDir, 'server.mjs');
  assert.ok(fs.existsSync(serverPath), 'dist/server.mjs must exist');

  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: tmp },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let buf = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout for ${method}. stderr=${stderr}`));
      }, 5000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke-test', version: '1.0.0' },
    });
    assert.ok(init.capabilities?.tools);
    assert.ok(init.capabilities?.resources);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const listed = await rpc('tools/list');
    const openTool = listed.tools.find((t) => t.name === 'open_band');
    const pollTool = listed.tools.find((t) => t.name === 'get_band_state');
    assert.ok(openTool, 'open_band tool missing');
    assert.ok(pollTool, 'get_band_state tool missing');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://ponytail-band/band.html');
    assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: 'Ponytail Band' },
    ]);
    assert.deepEqual(pollTool._meta?.ui?.visibility, ['app']);

    const res = await rpc('resources/read', { uri: 'ui://ponytail-band/band.html' });
    assert.equal(res.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(res.contents[0].text.includes('<div id="app"'));

    const openRes = await rpc('tools/call', {
      name: 'open_band',
      arguments: { conversationId: convId },
    });
    assert.equal(openRes.structuredContent.pinned, true);
    assert.equal(openRes.structuredContent.conversationId, convId);
    assert.equal(openRes.structuredContent.metrics.level, 'full');
    assert.equal(openRes.structuredContent.metrics.tokens.total, 550);

    const pollRes = await rpc('tools/call', {
      name: 'get_band_state',
      arguments: {},
    });
    assert.equal(pollRes.structuredContent.pinned, false);
    assert.equal(pollRes.structuredContent.conversationId, convId);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
