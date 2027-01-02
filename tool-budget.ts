import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';

export function reviewAck(m: AgentMessage) {
  return m.role === 'assistant' &&
    m.content.filter(b => b.type === 'text').map(b => b.text).join('').trim() === 'BH_REVIEW_OK';
}

export function toolBudget(messages: AgentMessage[], limit: number,
  estimate: (message: AgentMessage) => number, refs: Map<string, string>,
  model?: { contextWindow?: number }, getBranch?: () => SessionEntry[]) {
  let user = 0, assistant = 0;
  const ceiling = (model?.contextWindow || Infinity) * 0.9;
  const turns = [15, 10, 8, 5, 4, 3, 1];
  let announced = -1;
  let tokens = 0, cutoff = 0, remaining = 0;
  let boundary = 0, reserved = 0, lastRef = '', through = '';
  let branch: SessionEntry[] | undefined;
  function purgeThrough(end: number) {
    for (; cutoff < end; cutoff++) {
      const m = messages[cutoff];
      if (m.role !== 'assistant' || reviewAck(m)) continue;
      const content = m.content.filter(b => b.type === 'text');
      if (m.content.some(b => b.type === 'toolCall')) {
        if (content.length) assistant -= estimate({ ...m, content });
        continue;
      }
      if (!getBranch) continue;
      const body = content.map(b => b.text).join('\n');
      const lines = body.split('\n');
      if (lines.at(-1) === '') lines.pop();
      if (lines.length <= 8) continue;
      branch ??= getBranch();
      const entry = branch.find(e => e.type === 'message' && e.message.role === 'assistant' &&
        e.message.timestamp === m.timestamp &&
        e.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n') === body);
      if (!entry) continue;
      const link = `… ${lines.length - 8} lines omitted. cat "$tmp/chat/${entry.id}"`;
      const text = [...lines.slice(0, 3), link, ...lines.slice(-5)].join('\n');
      const preview = { ...m, content: [{ type: 'text' as const, text }] };
      assistant += estimate(preview) - estimate({ ...m, content });
      if (messages === original) messages = messages.slice();
      messages[cutoff] = preview;
    }
  }
  // Only the model projection changes. Session entries remain readable by ID.
  const original = messages;
  // Replay completed LLM turns, grouping parallel calls with all their results.
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'custom' && m.customType === 'tool-purge') {
      purgeThrough(i + 1);
      tokens = remaining = 0;
      lastRef = '';
      continue;
    }
    if (m.role === 'user' || m.role === 'assistant') {
      if (!reviewAck(m)) {
        const text = typeof m.content === 'string' ? m : { ...m, content: m.content.filter(b => b.type === 'text') };
        const n = text.content.length ? estimate(text) : 0;
        if (m.role === 'user') user += n;
        else assistant += n;
      }
    }
    if (m.role !== 'assistant') continue;
    const calls = m.content.filter(b => b.type === 'toolCall');
    if (calls.length) tokens += estimate({ ...m, content: calls });
    while (messages[i + 1]?.role === 'toolResult') {
      const result = messages[++i];
      tokens += estimate(result);
      if (result.role === 'toolResult') lastRef = refs.get(result.toolCallId)?.split(' ').at(-1) ?? lastRef;
    }

    // Expire the previous notice before considering this turn's new output.
    if (remaining && --remaining === 0) {
      purgeThrough(boundary);
      tokens -= reserved;
      if (lastRef === through) lastRef = '';
    }
    if (limit === Infinity || !tokens) continue;
    const total = user + assistant + tokens;
    if (total >= ceiling) {
      purgeThrough(i + 1);
      tokens = remaining = 0;
      lastRef = '';
      continue;
    }
    const stage = Math.floor((total - limit) / 10_000);
    if (stage >= 0 && (!remaining || stage > announced)) {
      announced = stage;
      const grace = turns[Math.min(stage, turns.length - 1)];
      remaining = remaining ? Math.min(remaining, grace) : grace;
      boundary = i + 1;
      reserved = tokens;
      through = lastRef;
    }
  }
  const when = remaining === 1 ? 'next turn' : `in ${remaining} turns`;
  const notice = remaining ? `[tool purge ${when}${through ? ` through ${through}` : ''}. Save essential findings if needed.]` : '';
  const left = limit === Infinity ? Infinity : Math.max(0, Math.min(limit, ceiling) - user - assistant - tokens);
  const eta = remaining ? `@${remaining}t` : left === Infinity ? '' : left < 1000 ? '@1k<' : `@${Math.ceil(left / 1000)}k`;
  const counts = `U${Math.ceil(user / 1000)}k A${Math.ceil(assistant / 1000)}k`;
  const status = { tokens, remaining, notice, left, eta, counts, user, assistant };
  if (!cutoff) return { messages, ...status, cutoff, boundaryIndex: 0 };

  const kept: AgentMessage[] = [];
  let hasOutputs = false;
  for (const m of messages.slice(0, cutoff)) {
    if (m.role === 'custom' && (m.customType === 'tool-purge' || m.customType === 'bh-review' || m.customType === 'bh-memo')) continue;
    if (reviewAck(m)) continue;
    if (m.role === 'toolResult') {
      if (refs.has(m.toolCallId)) hasOutputs = true;
    } else if (m.role === 'assistant') {
      if (m.content.some(b => b.type === 'toolCall')) continue;
      const content = m.content.filter(b => b.type === 'text');
      if (content.length) kept.push({ ...m, content });
    } else kept.push(m);
  }
  if (hasOutputs) kept.push({
    role: 'custom', customType: 'tool-refs', display: false, timestamp: messages[cutoff - 1].timestamp,
    content: 'Earlier Bash output: bh history or cat "$tmp/ID/log".',
  });
  const boundaryIndex = kept.length;
  kept.push(...messages.slice(cutoff));
  return { messages: kept, ...status, cutoff, boundaryIndex };
}
