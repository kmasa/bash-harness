import { ModelRuntime } from '@earendil-works/pi-coding-agent';

const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
const result = await runtime.getAuth('openai', { env: {}, minOAuthValidityMs: 300_000 });
await runtime.settleCredentialWrites();
if (result?.source !== 'OAuth' || !result.auth.apiKey) throw new Error('Pi OpenAI OAuth required');
process.stdout.write(result.auth.apiKey);
