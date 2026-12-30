import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OpenAICompatibleLocalProvider } from '../src/index.ts';

const defaultConfig = {
  provider: 'lmstudio',
  endpoint: 'http://127.0.0.1:1234',
  localOnlyConfirmed: true,
  embedding: { id: 'embed', revision: 'test-q8', dimensions: 2 },
  generation: 'chat',
} as const;
const inventory = { data: [{ id: 'embed' }, { id: 'chat' }, { id: 'chat:cloud' }] };
const schema = z.strictObject({ summary: z.string() });
function queue(...bodies: unknown[]): ReturnType<typeof vi.fn<typeof fetch>> {
  const mock = vi.fn<typeof fetch>();
  for (const body of bodies) mock.mockResolvedValueOnce(Response.json(body));
  vi.stubGlobal('fetch', mock);
  return mock;
}
function chat(content: string, extra: Record<string, unknown> = {}): unknown {
  return { choices: [{ finish_reason: 'stop', message: { content, ...extra } }] };
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  'https://example.com:1234',
  'http://localhost:1234',
  'http://127.0.0.1:1234/foo',
  'http://127.0.0.1:1234@evil.test',
  'http://127.0.0.1:99999',
])('rejects unsafe endpoint %s', (endpoint) => {
  expect(() => new OpenAICompatibleLocalProvider({ ...defaultConfig, endpoint })).toThrow();
});

it('discovers configured servers without inference or redirect following', async () => {
  const mock = queue(inventory);
  const provider = new OpenAICompatibleLocalProvider({
    provider: 'bionic',
    endpoint: 'http://[::1]:1235/',
    apiToken: 'fake-token',
  });
  expect(await provider.health()).toEqual({ status: 'reachable', models: ['embed', 'chat'] });
  expect(mock).toHaveBeenCalledTimes(1);
  expect(mock.mock.calls[0]?.[0]).toBe('http://[::1]:1235/v1/models');
  const request = mock.mock.calls[0]?.[1];
  expect(request?.redirect).toBe('error');
  expect(new Headers(request?.headers).get('Authorization')).toBe('Bearer fake-token');
});

it('filters Ollama cloud names and remote model metadata', async () => {
  const mock = queue({
    models: [
      { name: 'embed', digest: 'hash' },
      { name: 'test-cloud', digest: 'hash' },
      { name: 'remote-alias', digest: 'hash' },
      { name: 'hosted-alias', digest: 'hash', remote_host: 'server' },
      { name: 'another-alias', digest: 'hash', remote_model: 'other' },
    ],
  });
  const provider = new OpenAICompatibleLocalProvider({
    ...defaultConfig,
    provider: 'ollama',
    endpoint: 'http://127.0.0.1:11434',
  });
  expect(await provider.listModels()).toEqual(['embed']);
  expect(mock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/api/tags');
});

it('distinguishes an empty reachable inventory from an invalid or unavailable service', async () => {
  const mock = queue({ data: [] }, { data: [{ id: 2 }] });
  mock.mockResolvedValueOnce(new Response('secret: model failed', { status: 503 }));
  mock.mockRejectedValueOnce(new Error('private input'));
  const provider = new OpenAICompatibleLocalProvider(defaultConfig);
  expect(await provider.health()).toEqual({ status: 'reachable', models: [] });
  expect(await provider.health()).toEqual({ status: 'unavailable' });
  await expect(provider.listModels()).rejects.toThrow('Local model request failed');
  await expect(provider.listModels()).rejects.toThrow('Local model request failed');
});

it('requires explicit local-only confirmation and explicit model selection', async () => {
  const mock = queue(inventory);
  const provider = new OpenAICompatibleLocalProvider({
    provider: 'lmstudio',
    endpoint: defaultConfig.endpoint,
  });
  await expect(provider.generateStructured('sample', schema)).rejects.toThrow('Confirm local-only');
  const confirmed = new OpenAICompatibleLocalProvider({
    provider: 'lmstudio',
    endpoint: defaultConfig.endpoint,
    localOnlyConfirmed: true,
  });
  await expect(confirmed.generateStructured('sample', schema)).rejects.toThrow('No model selected');
  await expect(confirmed.embed('sample')).rejects.toThrow('No embedding model');
  const missing = new OpenAICompatibleLocalProvider({ ...defaultConfig, generation: 'missing' });
  await expect(missing.generateStructured('sample', schema)).rejects.toThrow('unavailable');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('returns vectors with explicit index identity and verifies the requested dimension', async () => {
  const vector = { data: [{ index: 0, embedding: [0.1, 0.2] }] };
  const mock = queue(inventory, vector, inventory, { data: [{ index: 0, embedding: [0.1] }] });
  const provider = new OpenAICompatibleLocalProvider(defaultConfig);
  expect(await provider.embed('synthetic')).toEqual({
    provider: 'lmstudio',
    model: 'embed',
    revision: 'test-q8',
    dimensions: 2,
    vector: [0.1, 0.2],
  });
  expect(mock.mock.calls[1]?.[0]).toBe('http://127.0.0.1:1234/v1/embeddings');
  expect(mock.mock.calls[1]?.[1]?.body).toBe(
    JSON.stringify({ model: 'embed', input: 'synthetic', encoding_format: 'float' }),
  );
  await expect(provider.embed('synthetic')).rejects.toThrow('dimensions changed');
});

it('does not assume Bionic has embeddings', async () => {
  const mock = queue();
  const provider = new OpenAICompatibleLocalProvider({ ...defaultConfig, provider: 'bionic' });
  await expect(provider.embed('sample')).rejects.toThrow('Bionic embeddings not verified');
  expect(mock).not.toHaveBeenCalled();
});

it('validates structured output without providing tools', async () => {
  const mock = queue(inventory, chat('{"summary":"sample"}'));
  const provider = new OpenAICompatibleLocalProvider({ ...defaultConfig, provider: 'bionic' });
  const controller = new AbortController();
  expect(await provider.generateStructured('synthetic', schema, controller.signal)).toEqual({
    summary: 'sample',
  });
  expect(mock.mock.calls[1]?.[0]).toBe('http://127.0.0.1:1234/v1/chat/completions');
  expect(mock.mock.calls[1]?.[1]?.body).toContain('"type":"json_schema"');
  expect(mock.mock.calls[1]?.[1]?.body).not.toContain('"tools"');
});

it.each([
  chat('no json'),
  chat('{"summary":7}'),
  chat('{"summary":"ok","action":"execute"}'),
  chat('{"summary":"sample"}', { tool_calls: [{ name: 'delete' }] }),
  { choices: [{ finish_reason: 'length', message: { content: '{"summary":"sample"}' } }] },
])('rejects incomplete, malformed or tool-requesting output %#', async (value) => {
  queue(inventory, value);
  await expect(
    new OpenAICompatibleLocalProvider(defaultConfig).generateStructured('sample', schema),
  ).rejects.toThrow('Invalid local model');
});

it('passes cancellation to fetch and does not retry', async () => {
  const controller = new AbortController();
  const mock = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.signal?.aborted).toBe(true);
    return Promise.reject(new Error('cancelled'));
  });
  vi.stubGlobal('fetch', mock);
  controller.abort();
  await expect(
    new OpenAICompatibleLocalProvider(defaultConfig).listModels(controller.signal),
  ).rejects.toThrow('Local model request failed');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('uses an installed Ollama embedding model and no automatic pull or fallback', async () => {
  const model = 'qwen3-embedding:0.6b';
  const mock = queue(
    { models: [{ name: model, digest: 'synthetic-digest' }] },
    { data: [{ index: 0, embedding: [0.3, 0.4] }] },
  );
  const provider = new OpenAICompatibleLocalProvider({
    ...defaultConfig,
    provider: 'ollama',
    endpoint: 'http://127.0.0.1:11434',
    embedding: { id: model, revision: 'synthetic-digest', dimensions: 2 },
  });
  expect(await provider.embed('synthetic')).toMatchObject({
    provider: 'ollama',
    model,
    dimensions: 2,
  });
  expect(mock.mock.calls.map((call) => call[0])).toEqual([
    'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/v1/embeddings',
  ]);
});

it('bounds a stalled request with a timeout and no retry', async () => {
  const mock = vi.fn<typeof fetch>(async (_url, init) => {
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener(
        'abort',
        () => {
          reject(new Error('timeout'));
        },
        { once: true },
      );
    });
  });
  vi.stubGlobal('fetch', mock);
  const provider = new OpenAICompatibleLocalProvider({ ...defaultConfig, timeoutMs: 20 });
  await expect(provider.listModels()).rejects.toThrow('Local model request failed');
  expect(mock).toHaveBeenCalledTimes(1);
});
