// Inside the task container. Run Pi's agent and tools here, not on the host.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/compat';
import { createAgentSession, ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';

const { model, thinking, url, token } = JSON.parse(process.env.BH_PERSONAL);
delete process.env.BH_PERSONAL;
const sessionId = randomUUID();
const runtime = await ModelRuntime.create({ refreshOnCreate: false });
runtime.hasConfiguredAuth = provider => provider === model.provider;
runtime.streamSimple = (_, context, options) => {
  const stream = createAssistantMessageEventStream();
  (async () => {
    // BH's before_provider_request appends transient Responses instructions.
    const extra = await options.onPayload?.({});
    const response = await fetch(url, {
      method: 'POST', signal: options.signal, headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ context, sessionId, instructions: extra?.instructions }),
    });
    if (!response.ok) throw Error(`Host Pi HTTP ${response.status}`);
    const message = await response.json();
    stream.push({ type: 'done', reason: message.stopReason, message });
  })().catch(err => {
    console.error(err.message);
    process.exit(1);
  });
  return stream;
};
const { session, extensionsResult } = await createAgentSession({
  modelRuntime: runtime, model, thinkingLevel: thinking, sessionManager: SessionManager.inMemory(),
});
if (extensionsResult.errors.length) throw Error(JSON.stringify(extensionsResult.errors));
await session.bindExtensions({});
session.subscribe(event => {
  if (event.type === 'message_end') console.log(JSON.stringify(event));
});
await session.prompt(readFileSync('/tmp/prompt', 'utf8'));
session.dispose();
