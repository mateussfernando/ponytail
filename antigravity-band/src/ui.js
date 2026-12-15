import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const LEVELS = ['off', 'lite', 'full', 'ultra'];

const state = {
  pinnedId: null,
  compact: false,
  payload: null,
  pendingMatch: null,
  statusMsg: '',
  inFlight: false,
  canMessage: false,
};

const app = new App({ name: 'Ponytail Band', version: '0.1.0' }, {}, { autoResize: true });

function fmtTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function fmtElapsed(ms) {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
}

function fmtRelTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function testsDisplay(tests) {
  const t = tests || { state: 'none' };
  if (t.state === 'pass') {
    const val = t.passed !== undefined ? `✓ ${t.passed} passed` : '✓ passou';
    const sub = t.command || 'exit 0';
    return { cls: 'pass', val, sub };
  }
  if (t.state === 'fail') {
    const val = t.failed !== undefined ? `✗ ${t.failed} failed` : `✗ exit ${t.exitCode ?? 1}`;
    const sub = t.command || `exit ${t.exitCode ?? 1}`;
    return { cls: 'fail', val, sub };
  }
  if (t.state === 'stale') {
    return { cls: 'stale', val: '⚠ desatualizado', sub: 'código editado após teste' };
  }
  return { cls: '', val: 'não rodou', sub: 'sem teste na conversa' };
}

function buildMarkdown(metrics, conversationId) {
  const m = metrics || {};
  const t = m.tokens || { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
  const td = testsDisplay(m.tests);
  const avgMs = m.turns > 0 ? m.agentMs / m.turns : 0;
  return [
    `## ${m.title || 'Sessão Antigravity'}`,
    '',
    '| Métrica | Valor |',
    '|---|---|',
    `| Nível Ponytail | ${m.level || 'off'} |`,
    `| Modelo | ${m.model || '–'} |`,
    `| Turnos | ${m.turns || 0} |`,
    `| Tempo de agente | ${fmtElapsed(m.agentMs)} (⌀ ${fmtElapsed(avgMs)} / turno) |`,
    `| Tokens | ${fmtTokens(t.total)} (in ${fmtTokens(t.input)}, cache ${fmtTokens(t.cacheRead + t.cacheWrite)}, out ${fmtTokens(t.output)}) |`,
    `| Testes | ${td.val} |`,
    `| Conversa | \`${conversationId || '–'}\` |`,
  ].join('\n');
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function applyContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const ctxId = ctx.conversationId || ctx.toolInfo?.conversationId;
  if (typeof ctxId === 'string' && ctxId) {
    state.pinnedId = ctxId;
  }
}

function consumePayload(structured) {
  if (!structured || typeof structured !== 'object') return;
  state.payload = structured;
  if (structured.matchedConversationId) {
    state.pinnedId = structured.matchedConversationId;
    state.pendingMatch = null;
  } else if (structured.pinned && structured.conversationId) {
    state.pinnedId = structured.conversationId;
  }
}

async function refresh() {
  if (state.inFlight) return;
  state.inFlight = true;
  try {
    const args = {};
    if (state.pinnedId) {
      args.conversationId = state.pinnedId;
    } else if (state.pendingMatch) {
      if (Date.now() > state.pendingMatch.expiresAt) {
        state.pendingMatch = null;
      } else {
        args.matchMessageText = state.pendingMatch.text;
        args.matchAfterMs = state.pendingMatch.afterMs;
      }
    }
    const res = await app.callServerTool({ name: 'get_band_state', arguments: args });
    if (res?.structuredContent) {
      consumePayload(res.structuredContent);
      if (document.activeElement?.tagName !== 'SELECT') {
        render();
      }
    }
  } catch {
    // Ignore transient poll errors; next tick will retry.
  } finally {
    state.inFlight = false;
  }
}

async function dispatchChat(text) {
  if (!state.canMessage) return;
  if (!state.pinnedId) {
    const now = Date.now();
    state.pendingMatch = { text, afterMs: now, expiresAt: now + 8000 };
  }
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    if (res?.isError) {
      state.statusMsg = 'Mensagem recusada pelo host';
      state.pendingMatch = null;
    } else {
      state.statusMsg = `Enviado: ${text}`;
      setTimeout(() => refresh(), 600);
    }
  } catch {
    state.statusMsg = 'Erro ao enviar mensagem';
    state.pendingMatch = null;
  }
  render();
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in node && typeof v === 'boolean') node[k] = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  const payload = state.payload;
  const m = payload?.metrics || {
    title: '',
    turns: 0,
    level: 'off',
    model: '',
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
    agentMs: 0,
    tests: { state: 'none' },
  };
  const convId = state.pinnedId || payload?.conversationId || '';
  const conversations = payload?.conversations || [];
  const isPinned = Boolean(state.pinnedId);
  const td = testsDisplay(m.tests);
  const cacheTotal = (m.tokens?.cacheRead || 0) + (m.tokens?.cacheWrite || 0);
  const avgMs = m.turns > 0 ? m.agentMs / m.turns : 0;

  const select = el('select', {
    title: 'Selecionar conversa',
    onblur: () => render(),
    onchange: (e) => {
      const val = e.target.value;
      state.pinnedId = val || null;
      state.pendingMatch = null;
      refresh();
      render();
    },
  },
  el('option', { value: '', selected: !isPinned }, 'Auto (mais recente)'),
  ...conversations.map((c) =>
    el('option', { value: c.id, selected: isPinned && c.id === state.pinnedId },
      `${c.title || c.id.slice(0, 8)} (${fmtRelTime(c.updatedAtMs)})`)),
  );

  if (isPinned && !conversations.some((c) => c.id === state.pinnedId)) {
    select.appendChild(
      el('option', { value: state.pinnedId, selected: true }, `${m.title || state.pinnedId.slice(0, 8)} (atual)`),
    );
  }

  const header = el('div', { className: 'header' },
    el('span', { className: 'brand' },
      el('span', { className: `dot ${m.level !== 'off' ? 'active' : ''}` }),
      'Ponytail'),
    el('span', { className: `pin-badge ${isPinned ? 'pinned' : ''}` }, isPinned ? '📌 Fixada' : 'Auto'),
    select,
    el('button', {
      className: 'icon',
      title: 'Atualizar agora',
      onclick: () => refresh(),
    }, '↻'),
    el('button', {
      className: 'icon',
      onclick: () => {
        state.compact = !state.compact;
        render();
      },
    }, state.compact ? 'Detalhes' : 'Compacto'),
  );

  const levelBar = el('div', { className: 'row between' },
    el('div', { className: 'segmented' },
      ...LEVELS.map((lvl) =>
        el('button', {
          className: m.level === lvl ? 'active' : '',
          disabled: !state.canMessage,
          title: state.canMessage ? `Mudar para ${lvl}` : 'Indisponível fora de conversa',
          onclick: () => dispatchChat(lvl === 'off' ? 'stop ponytail' : `/ponytail ${lvl}`),
        }, lvl))),
    el('div', { className: 'row' },
      el('button', {
        disabled: !state.canMessage,
        onclick: () => dispatchChat('/ponytail-review'),
      }, 'Review'),
      el('button', {
        disabled: !state.canMessage,
        onclick: () => dispatchChat('/ponytail-audit'),
      }, 'Audit'),
      el('button', {
        onclick: async () => {
          const ok = await copyText(buildMarkdown(m, convId));
          state.statusMsg = ok ? 'Markdown copiado!' : 'Falha ao copiar';
          render();
          setTimeout(() => {
            if (state.statusMsg === 'Markdown copiado!') {
              state.statusMsg = '';
              render();
            }
          }, 2000);
        },
      }, 'Copiar MD'),
    ),
  );

  const body = state.compact
    ? el('div', { className: 'compact-bar' },
        el('strong', {}, `${fmtTokens(m.tokens?.total)} tok`),
        el('span', { className: 'sep' }, '·'),
        el('span', {}, fmtElapsed(m.agentMs)),
        el('span', { className: 'sep' }, '·'),
        el('span', { className: td.cls ? `value ${td.cls}` : '', style: 'font-size:12px' }, td.val),
      )
    : el('div', { className: 'grid' },
        el('div', { className: 'card' },
          el('span', { className: 'label' }, 'tokens'),
          el('span', { className: 'value' }, fmtTokens(m.tokens?.total)),
          el('span', { className: 'sub' }, `in ${fmtTokens(m.tokens?.input)} · cache ${fmtTokens(cacheTotal)} · out ${fmtTokens(m.tokens?.output)}`),
        ),
        el('div', { className: 'card' },
          el('span', { className: 'label' }, 'tempo de agente'),
          el('span', { className: 'value' }, fmtElapsed(m.agentMs)),
          el('span', { className: 'sub' }, `${m.turns} ${m.turns === 1 ? 'turno' : 'turnos'}${m.turns > 0 ? ` · ⌀ ${fmtElapsed(avgMs)}` : ''}`),
        ),
        el('div', { className: `card ${td.cls}` },
          el('span', { className: 'label' }, 'testes'),
          el('span', { className: `value ${td.cls}` }, td.val),
          el('span', { className: 'sub' }, td.sub),
        ),
      );

  const footer = el('div', { className: 'footer' },
    el('span', {}, `${m.model || 'modelo –'}${convId ? ` · ${convId.slice(0, 8)}` : ''}`),
    el('span', {}, state.statusMsg || (payload ? 'atualiza a cada 3s' : 'carregando...')),
  );

  root.replaceChildren(header, levelBar, body, footer);
}

app.ontoolinput = ({ arguments: args }) => {
  if (typeof args?.conversationId === 'string' && args.conversationId) {
    state.pinnedId = args.conversationId;
    render();
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    consumePayload(result.structuredContent);
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  applyContext(ctx);
};

async function init() {
  render();
  await app.connect();
  state.canMessage = Boolean(app.getHostCapabilities()?.message);
  applyContext(app.getHostContext());
  render();
  if (!state.payload) refresh();
  setInterval(() => refresh(), 3000);
}

init().catch((err) => {
  state.statusMsg = `Erro: ${err?.message || err}`;
  render();
});
