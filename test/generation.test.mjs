import assert from 'node:assert/strict';
import test from 'node:test';
import { install } from '../index.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('media is a standalone tool returning PNG content, not text files', async t => {
  const tools = {};
  install({ on() {}, registerTool(def) { tools[def.name] = def; }, registerMessageRenderer() {} }, 'append');
  const cwd = mkdtempSync(join(tmpdir(), 'bh-image-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const view = path => tools.media.execute('call', { path }, undefined, undefined, { cwd });
  writeFileSync(join(cwd, 'a b.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  const { content } = await view('a b.png');
  assert.ok(content.some(c => c.type === 'image' && c.mimeType === 'image/png' && c.data));
  writeFileSync(join(cwd, 'text'), 'hello');
  await assert.rejects(view('text'), /unsupported image format/);
});

function stream(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hooks = {};
  install({ on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {} }, 'append');
  const ctx = { abort: t.mock.fn(), ui: { notify() {} } };
  const emit = (type, delta) => hooks.message_update({
    assistantMessageEvent: { type, contentIndex: 0, delta,
      partial: { content: [{ type: 'toolCall', name: 'bash' }] } },
  }, ctx);
  emit('toolcall_start');
  return { emit, count: () => ctx.abort.mock.callCount() };
}

test('only successful create and edit bodies are hidden from model history', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => undefined,
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const input = `create "$tmp/sample" <<'EOF'
original
EOF
edit "$tmp/sample" <<'RB'
delete 1
insert 1, "replacement"
RB
edit "$tmp/missing" <<'RB'
delete 9
RB
echo done`;
  const ctx = { cwd: process.cwd() };
  const result = await tool.execute('call', { input }, undefined, undefined, ctx);
  const messages = [
    { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'call', arguments: { input } }] },
    { role: 'toolResult', toolName: 'bash', toolCallId: 'call', ...result },
  ];
  const { messages: sent } = await hooks.context({ messages }, ctx);
  const sentInput = sent[0].content[0].arguments.input;
  assert.doesNotMatch(sentInput, /original|replacement/);
  assert.match(sentInput, /delete 9\nRB\necho done$/);
  assert.match(sent[1].content[0].text, /1:original[\s\S]+1:replacement/);
  assert.equal(messages[0].content[0].arguments.input, input);
});
test('progress frames collapse in foreground and background results, not saved logs', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const run = async input => (await tool.execute('test', { input }, undefined, undefined, { cwd: process.cwd() })).content[0].text;
  const cmd = String.raw`printf 'first\rsecond\r\nthird\rfinal\r'`;
  const fg = await run(cmd);
  assert.match(fg, /\nsecond\nfinal\n/);
  assert.doesNotMatch(fg, /\r/);
  assert.match(await run(`${cmd} | cmp - "$OUTPUT/002"`), /exit=0 /);
  const bg = await run(`${cmd} &`);
  const id = bg.match(/\[(\w+)\] pid=/)[1];
  const result = [bg, await run(`#!wait [${id}]`), ''].join('\n');
  assert.match(result, /\n1:second\n/);
  assert.match(result, /\n2:final\n/);
  assert.doesNotMatch(result, /\r/);
});
test('reload keeps running jobs, scratch files and saved output IDs', { timeout: 5000 }, async t => {
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'test-reload' } };
  async function start(reason) {
    const hooks = {};
    let tool;
    install({
      on(key, fn) { hooks[key] = fn; },
      registerTool(def) { tool = def; }, registerMessageRenderer() {},
      getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
    }, 'append');
    await hooks.session_start({ reason }, ctx);
    return {
      run: async input => (await tool.execute('test', { input }, undefined, undefined, ctx)).content[0].text,
      stop: reason => hooks.session_shutdown({ reason }, ctx),
    };
  }
  const first = await start('startup');
  await first.run('echo before');
  const bg = await first.run('{ while [ ! -f "$tmp/go" ]; do sleep .02; done; echo finished; } &');
  const id = bg.match(/\[(\w+)\] pid=/)[1];
  await first.stop('reload');
  const next = await start('reload');
  t.after(() => next.stop('quit'));
  assert.match(await next.run('#!jobs'), new RegExp(`\\[${id}\\] running`));
  await next.run('touch "$tmp/go"');
  await next.run(`#!wait [${id}]`);
  assert.match(await next.run(`#!read [${id}]`), /finished/);
  assert.match(await next.run('#!read [002]'), /before/);
});
test('aborting #!wait leaves the job available for another wait', { timeout: 5000 }, async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const run = (input, signal) => tool.execute('test', { input }, signal, undefined, { cwd: process.cwd() });
  const bg = await run('while [ ! -f "$tmp/go" ]; do sleep 0.05; done &');
  const id = bg.content[0].text.match(/\[(\w+)\] pid=/)[1];
  const controller = new AbortController();
  const wait = run(`#!wait [${id}]`, controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(wait, { name: 'AbortError' });
  assert.match((await run('#!jobs')).content[0].text, /running pid=/);
  await run('touch "$tmp/go"');
  assert.match((await run(`#!wait [${id}]`)).content[0].text, /exit=0/);
});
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

test('user prompt includes pending BG output as a purgeable jobs call', { timeout: 5000 }, async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { (hooks[key] ??= []).push(fn); },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
  }, 'append');
  const user = { role: 'user', content: 'status?', timestamp: 1 };
  const ctx = { cwd: process.cwd(), ui: { setStatus() {} },
    sessionManager: { getBranch: () => [{ type: 'message', message: user }] },
    model: { api: 'openai-responses', provider: 'test', id: 'test' } };
  await hooks.session_start[0]();
  t.after(() => hooks.session_shutdown[0]());
  const send = () => hooks.before_agent_start[0]({ messageType: 'user', prompt: user.content }, ctx);
  const run = input => tool.execute('test', { input }, undefined, undefined, ctx);
  assert.equal(await send(), undefined);
  await run('{ echo live; while [ ! -f "$tmp/go" ]; do sleep .02; done; sleep .1; echo done; } &');
  const { message } = await send();
  assert.match(message.content, /running pid=/);
  const messages = [user, { ...message, role: 'custom', timestamp: 2 }];
  const context = async () => (await hooks.context[0]({ messages }, ctx)).messages;
  const result = await context();
  assert.deepEqual(result.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.equal(result[1].content[0].arguments.input, '#!jobs');
  assert.equal(result[1].content[0].id, result[2].toolCallId);
  assert.equal(result[2].content[0].text, message.content);
  await run('touch "$tmp/go"');
  await new Promise(resolve => setTimeout(resolve, 300));
  const completed = await send();
  assert.match(completed.message.content, /completed exit=0 .*\n2:done$/);
  assert.equal(await send(), undefined);
  assert.doesNotMatch((await run('true')).content[0].text, /completed exit=/);
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 3 });
  assert.ok(!(await context()).some(m => m.role === 'toolResult'));
});
test('initial harness transcript stays visible and pinned; purge takes one status snapshot', async t => {
  const hooks = {};
  let tool, render;
  install({
    on(key, fn) { (hooks[key] ??= []).push(fn); },
    registerTool(def) { tool = def; },
    registerMessageRenderer(_, fn) { render = fn; },
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
  }, 'append');
  const ctx = { cwd: process.cwd(), sessionManager: { getBranch: () => [] }, ui: { setStatus() {} },
    model: { api: 'openai-responses', provider: 'test', id: 'test' } };
  await hooks.session_start[0]();
  t.after(() => hooks.session_shutdown[0]());
  const { message } = await hooks.before_agent_start[0]({ prompt: 'benchmark/report.py' }, ctx);
  assert.equal(message.display, true);
  assert.match(message.content, /bh status/);
  assert.match(message.content, /== benchmark\/report.py/);
  assert.match(message.content, /\[004\] .* \$ bh summary\n/);
  assert.ok(render(message, { expanded: false }));
  const messages = [{ role: 'user', content: 'benchmark/report.py', timestamp: 1 },
    { ...message, role: 'custom', timestamp: 2 }];
  const context = async () => (await hooks.context[0]({ messages: [...messages] }, ctx)).messages;
  const first = await context();
  assert.deepEqual(first.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.equal(first[1].content[0].id, first[2].toolCallId);
  assert.match(first[1].content[0].arguments.input, /^#!bash\nbh\n/);
  assert.equal(first[1].content[0].name, 'bash');
  const run = cmd => tool.execute('test', { input: cmd }, undefined, undefined, ctx);
  await run('echo before-purge');
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 3 });
  const after = await context();
  assert.deepEqual(after.slice(0, 3), first);
  assert.match(after[3].content, /exit=0 .*echo before-purge/);
  await run('echo after-purge');
  assert.deepEqual(await context(), after);
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 4 });
  assert.match((await context())[3].content, /echo after-purge/);
});
