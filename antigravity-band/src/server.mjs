import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  findConversationByRecentMessage,
  isSafeConversationId,
  listConversations,
  readConversationMetrics,
  resolveBrainDir,
} from '../lib/transcript.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://ponytail-band/band.html';
const RESOURCE_MIME = 'text/html;profile=mcp-app';

function readBandHtml() {
  const candidates = [
    process.env.PONYTAIL_BAND_HTML,
    path.join(__dirname, 'band.html'),
    path.join(__dirname, '..', 'dist', 'band.html'),
  ].filter(Boolean);

  for (const filePath of candidates) {
    try {
      return fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
  }
  throw new Error('Ponytail Band HTML bundle not found. Run `npm run build` in antigravity-band.');
}

function extractMetaConversationId(extra) {
  const meta = extra?._meta;
  if (!meta || typeof meta !== 'object') return null;
  for (const key of ['conversationId', 'conversation_id', 'com.google.antigravity/conversationId']) {
    const val = meta[key];
    if (isSafeConversationId(val)) return val;
  }
  return null;
}

function emptyMetrics(conversationId) {
  return {
    conversationId,
    updatedAtMs: Date.now(),
    title: conversationId ? conversationId.slice(0, 8) : '',
    turns: 0,
    level: 'off',
    model: '',
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
    agentMs: 0,
    tests: { state: 'none' },
  };
}

function resolveBandPayload({ requestedId, matchMessageText, matchAfterMs } = {}) {
  const brainDir = resolveBrainDir();
  const conversations = listConversations(brainDir, 15);

  if (requestedId) {
    const metrics = isSafeConversationId(requestedId)
      ? readConversationMetrics(brainDir, requestedId) || emptyMetrics(requestedId)
      : emptyMetrics(requestedId);
    return {
      pinned: true,
      matchedConversationId: null,
      conversationId: requestedId,
      metrics,
      conversations,
    };
  }

  if (typeof matchMessageText === 'string' && matchMessageText.trim() && Number.isFinite(matchAfterMs)) {
    const matched = findConversationByRecentMessage(brainDir, matchMessageText, matchAfterMs);
    if (matched) {
      const metrics = readConversationMetrics(brainDir, matched) || emptyMetrics(matched);
      return {
        pinned: true,
        matchedConversationId: matched,
        conversationId: matched,
        metrics,
        conversations,
      };
    }
  }

  const latestId = conversations[0]?.id ?? null;
  const metrics = latestId
    ? readConversationMetrics(brainDir, latestId) || emptyMetrics(latestId)
    : emptyMetrics(null);

  return {
    pinned: false,
    matchedConversationId: null,
    conversationId: latestId,
    metrics,
    conversations,
  };
}

function formatSummaryText(payload) {
  const m = payload.metrics;
  const idShort = payload.conversationId ? payload.conversationId.slice(0, 8) : 'nenhuma';
  const mode = payload.pinned ? 'fixada' : 'auto';
  return `Ponytail Band (${mode}): conversa ${idShort} · nível ${m.level} · ${m.tokens.total} tokens · testes ${m.tests.state}`;
}

const server = new McpServer({
  name: 'ponytail-band',
  version: '0.1.0',
});

server.registerResource(
  'ponytail-band-ui',
  APP_URI,
  {
    description: 'Ponytail Band side pane UI for Antigravity',
    mimeType: RESOURCE_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME,
        text: readBandHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

server.registerTool(
  'open_band',
  {
    title: 'Ponytail Band',
    description:
      'Open or refresh the Ponytail Band side pane bound to the current conversation. Call this whenever the user asks for /ponytail band, /ponytail band on, ponytail band, or abrir band, passing conversationId from <user_information>.',
    inputSchema: {
      conversationId: z
        .string()
        .optional()
        .describe('Current Antigravity Conversation ID from <user_information>'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'ui/resourceUri': APP_URI,
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'aux_pane', title: 'Ponytail Band' }],
      },
    },
  },
  async (args, extra) => {
    const requestedId =
      (isSafeConversationId(args?.conversationId) ? args.conversationId : null) ||
      extractMetaConversationId(extra);
    const payload = resolveBandPayload({ requestedId });
    return {
      content: [{ type: 'text', text: formatSummaryText(payload) }],
      structuredContent: payload,
    };
  },
);

server.registerTool(
  'get_band_state',
  {
    title: 'Get Ponytail Band State',
    description: 'Internal state poll for the Ponytail Band UI.',
    inputSchema: {
      conversationId: z.string().optional(),
      matchMessageText: z.string().optional(),
      matchAfterMs: z.number().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args, extra) => {
    const requestedId =
      (isSafeConversationId(args?.conversationId) ? args.conversationId : null) ||
      extractMetaConversationId(extra);
    const payload = resolveBandPayload({
      requestedId,
      matchMessageText: args?.matchMessageText,
      matchAfterMs: args?.matchAfterMs,
    });
    return {
      content: [{ type: 'text', text: formatSummaryText(payload) }],
      structuredContent: payload,
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('ponytail-band MCP server error:', err);
  process.exit(1);
});
