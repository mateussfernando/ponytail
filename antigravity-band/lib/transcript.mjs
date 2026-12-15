import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;

const CODE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|c|cc|cpp|h|hpp|swift|dart|vue|svelte|astro|css|scss|html|sql|sh|ps1)$/i;

const READ_ONLY_CMD_RE = /^(?:select-string|grep|rg|findstr|get-content|get-childitem|cat|echo|write-output)\b/i;

const TEST_SEGMENT_RE = /^(?:(?:npm|pnpm)\s+(?:(?:--prefix|--filter|-C)\s+\S+\s+)*(?:run\s+)?test(?:\b|:)|yarn\s+test(?:\b|:)|bun\s+test\b|(?:jest|vitest|mocha|pytest|rspec|phpunit)\b|py(?:thon3?)?\s+-m\s+(?:pytest|unittest)\b|(?:go|cargo|dotnet|deno|make|mix|flutter|ng|composer)\s+test\b|playwright\s+test\b|cypress\s+run\b|node\s+--test\b|mvn\s+test\b|(?:\.[\\/])?gradlew?\s+test\b)/i;

const SKILL_PATH_RE = /ponytail[\\/]skills[\\/]ponytail[\\/]SKILL\.md$/i;

export function resolveBrainDir() {
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  return path.join(appData, 'brain');
}

export function isSafeConversationId(id) {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

export function unquoteArg(val) {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'string') return String(val);
  if (val.startsWith('"') && val.endsWith('"')) {
    try {
      const parsed = JSON.parse(val);
      return typeof parsed === 'string' ? parsed : val;
    } catch {
      return val;
    }
  }
  return val;
}

export function extractUserRequest(content) {
  if (typeof content !== 'string') return '';
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(content);
  return (m ? m[1] : content).trim();
}

export function isCodeFile(filePath) {
  return typeof filePath === 'string' && CODE_EXT_RE.test(filePath.trim());
}

function normalizeSegment(segment) {
  let s = segment.trim();
  while (s) {
    const prev = s;
    s = s.replace(/^&\s+/, '');
    s = s.replace(/^(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*/i, '');
    s = s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '');
    s = s.replace(/^(?:npx|pnpm\s+(?:exec|dlx)|yarn(?!\s+test(?:\b|:))|uv\s+run|poetry\s+run|bundle\s+exec)\s+/i, '');
    s = s.trim();
    if (s === prev) break;
  }
  return s;
}

export function isTestCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const segments = command.split(/(?:;|&&|\|\||\r?\n)/);
  for (const raw of segments) {
    const seg = normalizeSegment(raw);
    if (!seg || READ_ONLY_CMD_RE.test(seg)) continue;
    if (TEST_SEGMENT_RE.test(seg)) return true;
  }
  return false;
}

export function testCounts(output) {
  if (typeof output !== 'string' || !output) return {};
  const firstNum = (...patterns) => {
    for (const re of patterns) {
      const m = re.exec(output);
      if (m) return Number(m[1]);
    }
    return undefined;
  };
  const passed = firstNum(
    /(\d+)\s+(?:passed|passing)\b/i,
    /(?:ℹ|#)\s*pass\s+(\d+)\b/i,
    /\bPassed:\s*(\d+)\b/i,
  );
  const failed = firstNum(
    /(\d+)\s+(?:failed|failing)\b/i,
    /(?:ℹ|#)\s*fail\s+(\d+)\b/i,
    /\bFailed:\s*(\d+)\b/i,
  );
  const out = {};
  if (Number.isFinite(passed)) out.passed = passed;
  if (Number.isFinite(failed)) out.failed = failed;
  return out;
}

function parseMs(iso) {
  if (typeof iso !== 'string' || !iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

function detectLevel(text, current) {
  const lower = text.trim().toLowerCase();
  if (!lower) return current;
  if (/\bstop\s+ponytail\b|\bnormal\s+mode\b|(?:^|\s)\/?ponytail\s+off\b/.test(lower)) {
    return 'off';
  }
  const explicit = /(?:^|\s)\/?ponytail\s+(lite|full|ultra)\b/.exec(lower);
  if (explicit) return explicit[1];
  if (/^\/?ponytail$/.test(lower) || /(?:^|\s)\/?ponytail\s+(?:mode\s+)?on\b/.test(lower)) {
    return 'full';
  }
  return current;
}

function readTail(filePath, maxBytes = 8192) {
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (size <= 0) return '';
    const length = Math.min(size, maxBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(length);
      fs.readSync(fd, buf, 0, length, size - length);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function readTruncatedStepOutput(brainConvDir, content) {
  if (!brainConvDir || typeof content !== 'string') return '';
  const m = /steps[\\/](\d+)[\\/]output\.txt\b/i.exec(content);
  if (!m) return '';
  const convRoot = path.resolve(brainConvDir);
  const candidate = path.resolve(convRoot, '.system_generated', 'steps', m[1], 'output.txt');
  const rel = path.relative(convRoot, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return readTail(candidate);
}

function parseExitCode(step) {
  if (typeof step.exit_code === 'number') return step.exit_code;
  if (typeof step.content === 'string') {
    const m = /Command exited with code (\d+)/.exec(step.content);
    if (m) return Number(m[1]);
  }
  return undefined;
}

function firstTitleLine(text) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line) return line.slice(0, 56);
  }
  return '';
}

export function parseTranscript(jsonlText, options = {}) {
  const { brainConvDir, mtimeMs, nowMs = Date.now() } = options;
  let title = '';
  let turns = 0;
  let level = 'off';
  let model = '';
  const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
  let agentMs = 0;
  let tests = { state: 'none' };

  let turnStart;
  let turnEnd;
  let pendingCalls = [];
  let lastStep;

  const finalizeTurn = () => {
    if (turnStart !== undefined && turnEnd !== undefined && turnEnd >= turnStart) {
      agentMs += turnEnd - turnStart;
    }
    turnStart = undefined;
    turnEnd = undefined;
  };

  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let step;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }
    if (!step || typeof step !== 'object') continue;
    lastStep = step;

    const createdMs = parseMs(step.created_at);

    if (step.type === 'USER_INPUT') {
      finalizeTurn();
      turns += 1;
      pendingCalls = [];
      if (createdMs !== undefined) {
        turnStart = createdMs;
        turnEnd = createdMs;
      }
      const req = extractUserRequest(step.content || '');
      if (!title && req) title = firstTitleLine(req);
      level = detectLevel(req, level);
      continue;
    }

    if (step.type === 'PLANNER_RESPONSE') {
      if (createdMs !== undefined) {
        if (turnStart === undefined) turnStart = createdMs;
        turnEnd = turnEnd === undefined ? createdMs : Math.max(turnEnd, createdMs);
      }
      if (typeof step.model === 'string' && step.model.trim()) {
        model = step.model.trim();
      }
      const input = Number(step.input_tokens) || 0;
      const cacheRead = Number(step.cache_read_tokens) || 0;
      const cacheWrite = Number(step.cache_creation_tokens ?? step.cache_write_tokens ?? 0) || 0;
      const output = Number(step.output_tokens) || 0;
      tokens.input += input;
      tokens.cacheRead += cacheRead;
      tokens.cacheWrite += cacheWrite;
      tokens.output += output;
      tokens.total += input + cacheRead + cacheWrite + output;

      if (Array.isArray(step.tool_calls)) {
        for (const call of step.tool_calls) {
          pendingCalls.push(call);
          if (call?.name === 'read_file' && level === 'off') {
            const p = unquoteArg(call.args?.Path);
            if (SKILL_PATH_RE.test(p)) level = 'full';
          }
        }
      }
      continue;
    }

    if (step.type === 'GENERIC') {
      if (createdMs !== undefined) {
        turnEnd = turnEnd === undefined ? createdMs : Math.max(turnEnd, createdMs);
      }
      if (typeof step.content === 'string') {
        const comp = /Completed At:\s*(\S+)/.exec(step.content);
        const compMs = comp ? parseMs(comp[1]) : undefined;
        if (compMs !== undefined) {
          turnEnd = turnEnd === undefined ? compMs : Math.max(turnEnd, compMs);
        }
      }

      const call = pendingCalls.shift();
      if (!call) continue;

      if (call.name === 'run_command') {
        const cmd = unquoteArg(call.args?.CommandLine);
        if (isTestCommand(cmd)) {
          const exitCode = parseExitCode(step);
          if (exitCode !== undefined) {
            let counts = testCounts(step.content || '');
            if (counts.passed === undefined && counts.failed === undefined) {
              const tail = readTruncatedStepOutput(brainConvDir, step.content);
              if (tail) counts = testCounts(tail);
            }
            tests = {
              state: exitCode === 0 ? 'pass' : 'fail',
              ...counts,
              exitCode,
              command: cmd.trim().slice(0, 80),
            };
          }
        }
      } else if (call.name === 'edit_file' || call.name === 'write_file') {
        const filePath = unquoteArg(call.args?.Path ?? call.args?.TargetFile);
        if (
          isCodeFile(filePath) &&
          step.status === 'DONE' &&
          !step.error &&
          (tests.state === 'pass' || tests.state === 'fail')
        ) {
          tests = { ...tests, state: 'stale' };
        }
      }
    }
  }

  if (
    lastStep &&
    mtimeMs !== undefined &&
    nowMs - mtimeMs <= 120_000 &&
    (lastStep.type === 'USER_INPUT' ||
      (lastStep.type === 'PLANNER_RESPONSE' && Array.isArray(lastStep.tool_calls) && lastStep.tool_calls.length > 0) ||
      lastStep.status !== 'DONE')
  ) {
    if (turnStart !== undefined) {
      turnEnd = turnEnd === undefined ? mtimeMs : Math.max(turnEnd, mtimeMs);
    }
  }
  finalizeTurn();

  return { title, turns, level, model, tokens, agentMs, tests };
}

function transcriptPathFor(brainDir, conversationId) {
  return path.join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

function readHead(filePath, maxBytes = 4096) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytes = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

function extractTitleFromHead(headText) {
  for (const line of headText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const step = JSON.parse(line);
      if (step?.type === 'USER_INPUT') {
        const t = firstTitleLine(extractUserRequest(step.content || ''));
        if (t) return t;
      }
    } catch {
      continue;
    }
  }
  return '';
}

function sortedTranscriptEntries(brainDir) {
  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !isSafeConversationId(ent.name)) continue;
    const tPath = transcriptPathFor(brainDir, ent.name);
    try {
      const st = fs.statSync(tPath);
      if (st.isFile()) found.push({ id: ent.name, path: tPath, mtimeMs: st.mtimeMs });
    } catch {
      continue;
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

export function listConversations(brainDir, limit = 15) {
  const entries = sortedTranscriptEntries(brainDir).slice(0, limit);
  return entries.map((entry) => {
    let title = '';
    try {
      title = extractTitleFromHead(readHead(entry.path));
    } catch {
      title = '';
    }
    return {
      id: entry.id,
      title: title || entry.id.slice(0, 8),
      updatedAtMs: entry.mtimeMs,
    };
  });
}

export function readConversationMetrics(brainDir, conversationId) {
  if (!isSafeConversationId(conversationId)) return null;
  const tPath = transcriptPathFor(brainDir, conversationId);
  try {
    const st = fs.statSync(tPath);
    const jsonl = fs.readFileSync(tPath, 'utf8');
    const brainConvDir = path.join(brainDir, conversationId);
    const parsed = parseTranscript(jsonl, { brainConvDir, mtimeMs: st.mtimeMs });
    return {
      conversationId,
      updatedAtMs: st.mtimeMs,
      ...parsed,
    };
  } catch {
    return null;
  }
}

export function findConversationByRecentMessage(brainDir, text, afterMs) {
  if (typeof text !== 'string' || !Number.isFinite(afterMs)) return null;
  const needle = text.trim();
  if (!needle) return null;

  const candidates = sortedTranscriptEntries(brainDir)
    .filter((entry) => entry.mtimeMs >= afterMs - 10_000)
    .slice(0, 10);

  const matches = [];
  for (const entry of candidates) {
    let raw;
    try {
      raw = fs.readFileSync(entry.path, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim() || !line.includes('"USER_INPUT"')) continue;
      let step;
      try {
        step = JSON.parse(line);
      } catch {
        continue;
      }
      if (step?.type !== 'USER_INPUT') continue;
      const ms = parseMs(step.created_at);
      if (ms !== undefined && ms < afterMs - 5_000) continue;
      if (extractUserRequest(step.content || '') === needle) {
        matches.push(entry.id);
        break;
      }
    }
  }

  return matches.length === 1 ? matches[0] : null;
}
