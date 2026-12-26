import assert from 'node:assert/strict';
import test from 'node:test';
import { install } from '../index.ts';

function stream(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hooks = {};
  install({ on(key, fn) { hooks[key] = fn; }, registerTool() {} }, 'append');
  const ctx = { abort: t.mock.fn(), ui: { notify() {} } };
  const emit = (type, delta) => hooks.message_update({
    assistantMessageEvent: { type, contentIndex: 0, delta,
      partial: { content: [{ type: 'toolCall', name: 'harness' }] } },
  }, ctx);
  emit('toolcall_start');
  return { emit, count: () => ctx.abort.mock.callCount() };
}

test('repeated arguments abort at the next 10s check, once', t => {
  const { emit, count } = stream(t);
  for (let i = 0; i < 2048; i++) emit('toolcall_delta', '§');
  t.mock.timers.tick(9999);
  assert.equal(count(), 0);
  emit('toolcall_delta', '§');
  t.mock.timers.tick(1);
  assert.equal(count(), 1);
  t.mock.timers.tick(60000);
  assert.equal(count(), 1);
});

test('active generation can exceed 60s; silence for 10s aborts', t => {
  const { emit, count } = stream(t);
  for (let i = 0; i < 10; i++) {
    emit('toolcall_delta', Array.from({ length: 100 }, (_, j) => `let x${i}_${j} = ${j ** 3};\n`).join(''));
    t.mock.timers.tick(8000);
  }
  t.mock.timers.tick(1999);
  assert.equal(count(), 0);
  t.mock.timers.tick(1);
  assert.equal(count(), 1);
});

test('completed call cancels both checks', t => {
  const { emit, count } = stream(t);
  emit('toolcall_delta', 'abc'.repeat(1000));
  emit('toolcall_end');
  t.mock.timers.tick(60000);
  assert.equal(count(), 0);
});
