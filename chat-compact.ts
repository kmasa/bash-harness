import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { reviewAck } from './tool-budget.ts';

export const chatLimit = 30_000;

function chat(entry: SessionEntry) {
  if (entry.type !== 'message') return;
  const m = entry.message;
  if (reviewAck(m)) return;
  if (m.role !== 'assistant' && m.role !== 'user') return;
  if (typeof m.content === 'string') return m.content ? { ...m, content: m.content } : undefined;
  const content = m.content.filter(b => b.type === 'text');
  if (content.some(b => b.text)) return { ...m, content };
}

function chatText(entry: SessionEntry) {
  const m = chat(entry);
  if (m) return typeof m.content === 'string' ? m.content : m.content.map(b => b.text).join('\n');
}

export function syncChat(dir: string, branch: SessionEntry[]) {
  const stale = new Set(readdirSync(dir));
  for (const entry of branch) {
    if (!entry.id || !/^[\w-]+$/.test(entry.id) || stale.delete(entry.id)) continue;
    const text = chatText(entry);
    if (text) writeFileSync(join(dir, entry.id), text, { mode: 0o600, flag: 'wx' });
  }
  for (const id of stale) unlinkSync(join(dir, id));
}

export function readChat(branch: SessionEntry[], id: string, first: number, last: number) {
  const entry = branch.find(e => e.id === id);
  const text = entry && chatText(entry);
  if (!text) return 'read error: chat message not found';
  if (last < first) return 'read error: range end precedes start';
  const lines = text.split('\n');
  return first > lines.length ? 'read error: requested range is past EOF' : lines.slice(first - 1, last).join('\n');
}

type Checkpoint = { bhChat: 1; recent: string[]; tools?: string[]; archived: string[]; prior: string };

function checkpoint(entry: SessionEntry | undefined) {
  if (entry?.type !== 'compaction') return;
  const data = entry.details as Checkpoint | undefined;
  return data?.bhChat === 1 ? data : undefined;
}

export function compactChat(branch: SessionEntry[], estimate: (m: AgentMessage) => number, refs: Map<string, string>) {
  const previous = branch.findLast(e => e.type === 'compaction');
  const saved = checkpoint(previous);
  const start = !previous ? 0 : saved ? branch.indexOf(previous) + 1 :
    branch.findIndex(e => e.id === previous.firstKeptEntryId);
  const recent = new Set(saved?.recent);
  const archived = [...(saved?.archived ?? [])];
  const prior = saved?.prior ?? previous?.summary ?? '';
  const oldTools = new Set(saved?.tools);
  const rows: { id: string; tokens: number }[] = [];
  const groups: { ids: string[]; calls: Set<string>; tokens: number }[] = [];
  for (const [i, entry] of branch.entries()) {
    if (entry.type === 'custom_message' && entry.customType === 'tool-purge') groups.length = 0;
    if (entry.type !== 'message') continue;
    if (i >= start || recent.has(entry.id)) {
      const m = chat(entry);
      if (m) rows.push({ id: entry.id, tokens: estimate(m as AgentMessage) });
    }
    if (i < start && !oldTools.has(entry.id)) continue;
    const m = entry.message;
    if (m.role === 'assistant') {
      const calls = m.content.filter(b => b.type === 'toolCall');
      if (calls.length) groups.push({
        ids: [entry.id], calls: new Set(calls.map(c => c.id)), tokens: estimate({ ...m, content: calls }),
      });
    } else if (m.role === 'toolResult') {
      const group = groups.at(-1);
      if (group?.calls.delete(m.toolCallId)) {
        group.ids.push(entry.id);
        group.tokens += estimate(m);
      }
    }
  }
  // The opening message is outside the rolling text allowance.
  let cut = rows.length, left = 5_000;
  while (cut > 1 && rows[cut - 1].tokens <= left) left -= rows[--cut].tokens;
  archived.push(...rows.splice(1, cut - 1).map(row => row.id));
  const tools: string[] = [];
  left = 2_000;
  for (const group of groups.reverse()) {
    if (group.calls.size || group.tokens > left) break;
    tools.push(...group.ids);
    left -= group.tokens;
  }
  const details: Checkpoint = { bhChat: 1, prior, archived, tools, recent: rows.map(row => row.id) };
  const links = new Set(archived);
  const index: string[] = [], outputs: string[] = [];
  for (const e of branch) {
    if (e.type !== 'message') continue;
    if (links.has(e.id)) index.push(`${e.message.role} [chat:${e.id}]`);
    if (e.message.role === 'toolResult') {
      const ref = refs.get(e.message.toolCallId);
      if (ref) outputs.push(ref);
    }
  }
  const summary = [
    prior,
    'Tool history cut. Earlier Bash output: bh history or cat "$bh/ID".',
    outputs.length ? `Bash outputs: ${outputs.join(' ')}` : '',
    ...index.length ? ['Archived chat in order (cat "$bh/chat/ID"):', ...index] : [],
  ].filter(Boolean).join('\n');
  return { summary, details };
}

// Restore text with its original role, not as instructions inside a generated summary.
export function restoreChat(branch: SessionEntry[], messages: AgentMessage[]) {
  const at = messages.findIndex(m => m.role === 'compactionSummary');
  if (at < 0) return messages;
  const saved = checkpoint(branch.findLast(e => e.type === 'compaction'));
  if (!saved) return messages;
  const ids = new Set(saved.recent);
  const tools = new Set(saved.tools);
  const restored: AgentMessage[] = [];
  for (const e of branch) {
    if (tools.has(e.id) && e.type === 'message') {
      const m = e.message;
      if (m.role === 'toolResult') restored.push(m);
      if (m.role === 'assistant') restored.push({
        ...m, content: m.content.filter(b => b.type === 'toolCall' || (b.type === 'text' && ids.has(e.id))),
      });
    } else if (ids.has(e.id)) {
      const m = chat(e);
      if (m) restored.push(m as AgentMessage);
    }
  }
  return [...messages.slice(0, at + 1), ...restored, ...messages.slice(at + 1)];
}
