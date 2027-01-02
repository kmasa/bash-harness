import test from 'node:test';
import assert from 'node:assert/strict';
import { compactChat, restoreChat, readChat } from '../chat-compact.ts';
import { toolBudget } from '../tool-budget.ts';

const text = text => ({ type: 'text', text });
const call = id => ({ type: 'toolCall', id });
function session() {
  const branch = [];
  const add = (id, role, content, toolCallId) => branch.push({ type: 'message', id, message: { role, content, toolCallId } });
  const compact = () => {
    const result = compactChat(branch, m => m.content.reduce((n, b) => n + (b.text?.length ?? 1), 0));
    branch.push({ type: 'compaction', ...result });
    return restoreChat(branch, [{ role: 'compactionSummary', summary: result.summary }]);
  };
  return { branch, add, compact };
}

test('purge clips only older long answers, with readable originals and updated counts', () => {
  const { branch, add } = session();
  const lines = Array.from({ length: 35 }, (_, i) => `${i + 1} ${'x'.repeat(80)}`);
  const body = lines.join('\n');
  add('u', 'user', [text(body)]);
  add('short', 'assistant', [text(lines.slice(0, 8).join('\n') + '\n')]);
  add('long', 'assistant', [text(lines.slice(0, 12).join('\n')), text(lines.slice(12).join('\n'))]);
  add('progress', 'assistant', [text('working'), call('a')]);
  add('out', 'toolResult', [text('x'.repeat(90000))], 'a');
  add('recent', 'assistant', [text(body)]);
  branch.forEach((e, i) => e.message.timestamp = i);
  const messages = branch.map(e => e.message);
  const estimate = m => m.content.map(b => b.text ?? '').join('\n').length;
  const budget = ms => toolBudget(ms, 2, estimate, new Map([['a','[009]']]), undefined, () => branch);
  const preview = [...lines.slice(0, 3), '… 27 lines omitted. cat "$tmp/chat/long"', ...lines.slice(-5)].join('\n');
  const result = budget(messages);
  assert.deepEqual(result.messages.slice(0, 3), [messages[0], messages[1], { ...messages[2], content: [text(preview)] }]);
  assert.match(result.messages[3].content, /bh history/);
  assert.doesNotMatch(result.messages[3].content, /009/);
  assert.deepEqual(result.messages.slice(4), [messages[5]]);
  assert.equal(result.assistant, estimate(messages[1]) + preview.length + body.length);
  assert.equal(readChat(branch, 'progress', 1, 1), 'working');
  assert.equal(readChat(branch, 'long', 11, 15), lines.slice(10, 15).join('\n'));
  assert.equal(readChat(branch, 'long', 1, Infinity), body);
  const again = budget([...messages, { role: 'custom', customType: 'tool-purge' }]);
  assert.deepEqual(again.messages[2], result.messages[2]);
  assert.match(again.messages[3].content[0].text, /chat\/recent/);
});
test('combined budget updates the announced boundary but preserves the final turn', () => {
  const messages = [{ role: 'user', content: 'u'.repeat(2000) }, { role: 'assistant', content: [text('a'.repeat(12000))] }];
  const estimate = m => typeof m.content === 'string' ? m.content.length : m.content[0].text?.length ?? 0;
  const refs = new Map();
  const add = (id, n) => {
    refs.set(id, `[${id}]`);
    messages.push({ role: 'assistant', content: [call(id)] }, { role: 'toolResult', toolCallId: id, content: [text('x'.repeat(n))] });
  };
  const budget = (contextWindow, limit = 30000) =>
    toolBudget(messages, limit, estimate, refs, { contextWindow });
  add('a', 15001);
  assert.equal(toolBudget(messages, Infinity, () => 1, refs).counts, 'U1k A1k');
  assert.equal(budget().counts, 'U2k A12k');
  assert.equal(budget().eta, '@1k<');
  assert.equal(budget(31000).tokens, 0);
  assert.equal(budget(31000, Infinity).eta, '');
  assert.equal(budget(31000, Infinity).tokens, 15001);
  add('b', 999);
  assert.equal(budget().eta, '@15t');
  add('c', 9000);
  assert.match(budget().notice, /14 turns through \[b\]/);
  const late = messages.length;
  for (let i = 0; i < 10; i++) add(`small${i}`, 1);
  add("late", 990);
  assert.match(budget().notice, /3 turns through \[late\]/);
  messages.length = late;
  add('d', 1000);
  assert.match(budget().notice, /10 turns through \[d\]/);
  for (const [id, turns] of [['e', 8], ['f', 5], ['g', 4], ['h', 3]]) {
    add(id, 10000);
    assert.equal(budget().remaining, turns);
    assert.ok(budget().notice.includes(`through [${id}]`));
  }
  add('i', 10000);
  assert.match(budget().notice, /next turn through \[i\]/);
  add('j', 23000);
  const result = budget();
  assert.equal(result.tokens, 23000);
  assert.deepEqual(result.messages.filter(m => m.role === 'toolResult').map(m => m.toolCallId), ['j']);
  assert.deepEqual(result.messages.slice(0, 2), messages.slice(0, 2));
  assert.match(result.notice, /15 turns through \[j\]/);
});
test('purge countdown leaves model history unchanged until cutoff', () => {
  const messages = [
    { role: 'assistant', content: [call('a')] },
    { role: 'toolResult', toolCallId: 'a', content: [text('output')] },
  ];
  const budget = () => toolBudget(messages, 2, () => 1, new Map());
  for (let remaining = 15; remaining > 0; remaining--) {
    const result = budget();
    assert.equal(result.remaining, remaining);
    assert.deepEqual(result.messages, messages);
    messages.push({ role: 'assistant', content: [text('progress')] });
  }
  assert.deepEqual(budget().messages, messages.slice(2));
});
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
  const { user, assistant } = toolBudget(messages, 30000, () => 1, new Map());
  assert.deepEqual([user, assistant], [2, 2]);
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
  assert.deepEqual(kept[2].content, [call('x'), call('y')]);
  assert.deepEqual(kept.slice(3).map(m => m.toolCallId), ['x', 'y']);
  add('g', 'assistant', [call('z')]);
  add('h', 'toolResult', [text('new')], 'z');
  assert.deepEqual(compact().slice(3).map(m => m.toolCallId), ['z']);
  branch.push({ type: 'custom_message', customType: 'tool-purge' });
  assert.equal(compact().length, 2);
});
