// Only the host resolves credentials, provider URLs and pricing.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { clampThinkingLevel } from '@earendil-works/pi-ai/compat';
import { ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent';

const settings = SettingsManager.create(process.cwd());
const runtime = await ModelRuntime.create({ refreshOnCreate: false });
const provider = settings.getDefaultProvider();
const id = settings.getDefaultModel();
const model = provider && id && runtime.getModel(provider, id);
if (!model) throw Error('Select a default model in Pi first (built-in or models.json provider).');
const thinking = clampThinkingLevel(model, settings.getModelThinkingLevel(provider, id)
  ?? settings.getDefaultThinkingLevel() ?? 'medium');
const [count, jobs] = process.argv.slice(2);
const auth = await runtime.getAuth(model);
if (!auth) throw Error(`Configure ${provider} authentication in Pi first.`);
console.log(`Your Pi: ${provider}/${id} · ${thinking} · ${auth.source} · cattrs · 1200s × ${count} per side · ${jobs === '2' ? 'parallel' : 'serial'}`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question('Run Pi with and without BH (Git HEAD)? Uses model quota. [y/N] ');
rl.close();
if (!/^y$/i.test(answer)) process.exit(1);

const token = randomUUID();
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(403).end();
    return;
  }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) body += chunk;
    const { context, sessionId, instructions } = JSON.parse(body);
    const message = await runtime.completeSimple(model, context, {
      signal: abort.signal, sessionId, maxRetries: 0,
      reasoning: thinking === 'off' ? undefined : thinking,
      onPayload(payload) {
        if (instructions && model.api.endsWith('responses'))
          return { ...payload, instructions: [payload.instructions, instructions].filter(Boolean).join('\n') };
        return payload;
      },
    });
    if (message.stopReason === 'error') throw Error(message.errorMessage);
    res.end(JSON.stringify(message));
  } catch (err) {
    console.error('Pi provider:', err.message);
    res.writeHead(502).end();
  }
});
const gateway = process.env.BH_RAPID_GATEWAY;
server.listen(0, gateway);
await once(server, 'listening');
const { api, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap } = model;
const config = { model: { provider, id, api, name, reasoning, input, cost, contextWindow, maxTokens, thinkingLevelMap },
  thinking, url: `http://${gateway}:${server.address().port}`, token };
try {
  const child = spawn('python3', ['lab/benchmark.py', 'personal', count, jobs], {
    stdio: 'inherit', env: { ...process.env, BH_PERSONAL: JSON.stringify(config) },
  });
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  server.close();
  server.closeAllConnections();
  await runtime.settleCredentialWrites();
}
