import test from 'node:test';
import assert from 'node:assert/strict';
import { compactChat, restoreChat, readChat } from '../chat-compact.ts';
import { conversationTokens, toolBudget } from '../tool-budget.ts';

const text = text => ({ type: 'text', text });
const call = id => ({ type: 'toolCall', id });
function session() {
  const branch = [];
  const add = (id, role, content, toolCallId) => branch.push({ type: 'message', id, message: { role, content, toolCallId } });
  const compact = () => {
    const result = compactChat(branch, m => m.content.reduce((n, b) => n + (b.text?.length ?? 1), 0), new Map());
    branch.push({ type: 'compaction', ...result });
    return restoreChat(branch, [{ role: 'compactionSummary', summary: result.summary }]);
  };
  return { branch, add, compact };
}

test('purge and compact discard review metadata but retain corrected answers', () => {
  const { branch, add, compact } = session();
  add('a', 'user', [text('task')]);
  add('b', 'assistant', [text('answer')]);
  branch.push({ type: 'custom_message', customType: 'bh-review' });
  add('c', 'assistant', [{ type: 'thinking' }, text('BH_REVIEW_OK')]);
  add('d', 'user', [text('again')]);
  branch.push({ type: 'custom_message', customType: 'bh-review' });
  add('e', 'assistant', [text('corrected')]);
  const messages = branch.map(e => e.message ?? { role: 'custom', customType: e.customType });
  const expected = [messages[0], messages[1], messages[4], messages[6]];
  const budget = ms => toolBudget(ms, 30000, () => 1, new Map()).messages;
  assert.equal(budget(messages), messages);
  assert.equal(conversationTokens(messages, () => 1), 4);
  assert.deepEqual(budget([...messages, { role: 'custom', customType: 'tool-purge' }]), expected);
  assert.deepEqual(compact().slice(1), expected);
  assert.deepEqual(branch.at(-1).details.archived, []);
});
test('opening text plus 5k; archive intermediate text without losing its tool call', () => {
  const { branch, add, compact } = session();
  add('a', 'user', [text('x'.repeat(6000))]);
  add('b', 'assistant', [text('one\ntwo'), call('t')]);
  add('c', 'toolResult', [text('output')], 't');
  add('d', 'assistant', [text('y'.repeat(5000))]);
  const after = compact();
  assert.match(after[0].summary, /assistant \[chat:b\]/);
  assert.equal(after[1].content[0].text.length, 6000);
  assert.deepEqual(after[2].content, [call('t')]);
  assert.equal(after[3].role, 'toolResult');
  assert.equal(after[4].content[0].text.length, 5000);
  assert.equal(readChat(branch, 'b', 2, 2), 'two');
  assert.deepEqual(compact(), after);
});

test('2k includes calls and parallel results; purge is not undone', () => {
  const { branch, add, compact } = session();
  add('a', 'user', [text('first')]);
  add('b', 'assistant', [text('progress'), call('old')]);
  add('c', 'toolResult', [text('old')], 'old');
  add('d', 'assistant', [call('x'), call('y')]);
  add('e', 'toolResult', [text('x'.repeat(999))], 'x');
  add('f', 'toolResult', [text('y'.repeat(999))], 'y');
  const kept = compact();
  assert.deepEqual(kept[2].content, [text('progress')]);
  assert.deepEqual(kept.slice(4).map(m => m.toolCallId), ['x', 'y']);
  add('g', 'assistant', [call('z')]);
  add('h', 'toolResult', [text('new')], 'z');
  assert.deepEqual(compact().slice(4).map(m => m.toolCallId), ['z']);
  branch.push({ type: 'custom_message', customType: 'tool-purge' });
  assert.equal(compact().length, 3);
});
