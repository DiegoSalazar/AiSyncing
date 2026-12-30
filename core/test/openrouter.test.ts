import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OpenRouterProvider, previewOpenRouter } from '../src/index.ts';
import type { CloudAuthorization, CloudModel, CloudRequest } from '../src/index.ts';

const auth: CloudAuthorization = {
  approved: true,
  scope: 'synthetic',
  dataClass: 'public',
  model: 'example/model',
  provider: 'example/provider',
  maxPromptUsdPerMillion: 1,
  maxCompletionUsdPerMillion: 2,
  maxOutputTokens: 1024,
  approvedBudgetUsd: 0.1,
  accountGuardrailsConfirmed: true,
};
const model: CloudModel = {
  id: auth.model,
  context_length: 16_000,
  supported_parameters: ['structured_outputs', 'max_tokens'],
  pricing: { prompt: '0.0000005', completion: '0.000001' },
};
const request: CloudRequest = { prompt: 'synthetic sample', authorization: auth, model };
const schema = z.strictObject({ summary: z.string() });
const usage = { prompt_tokens: 10, completion_tokens: 5, cost: 0.00001 };
const result = {
  model: auth.model,
  provider: 'Example',
  choices: [{ finish_reason: 'stop', message: { content: '{"summary":"sample"}' } }],
  usage,
};
function mockResponse(...values: unknown[]): ReturnType<typeof vi.fn<typeof fetch>> {
  const mock = vi.fn<typeof fetch>();
  for (const value of values) mock.mockResolvedValueOnce(Response.json(value));
  vi.stubGlobal('fetch', mock);
  return mock;
}
afterEach(() => vi.unstubAllGlobals());

it('constructs without network and previews a scoped explicit routing decision', () => {
  const mock = mockResponse();
  expect(new OpenRouterProvider({ apiKey: 'synthetic' })).toBeDefined();
  expect(previewOpenRouter(request)).toEqual({
    model: auth.model,
    provider: auth.provider,
    scope: 'synthetic',
    budgetUsd: 0.1,
  });
  expect(mock).not.toHaveBeenCalled();
});
it('rejects malformed credentials', () => {
  expect(() => new OpenRouterProvider({ apiKey: 'bad\nkey' })).toThrow('Invalid OpenRouter data');
});
it.each([
  { ...auth, approved: false },
  { ...auth, accountGuardrailsConfirmed: false },
  { ...auth, model: 'openrouter/auto' },
  { ...auth, model: 'OpenRouter/free' },
  { ...auth, model: 'example/other' },
  { ...auth, maxPromptUsdPerMillion: 0 },
  { ...auth, maxCompletionUsdPerMillion: 0 },
  { ...auth, approvedBudgetUsd: 0.00001 },
])('denies invalid model authorization or budget %#', async (authorization) => {
  const mock = mockResponse();
  const invalid = { ...request, authorization };
  // Runtime validation must reject unknown caller input before a network request.
  const provider = new OpenRouterProvider({ apiKey: 'synthetic' });
  const typed = z.custom<CloudRequest>().parse(invalid);
  await expect(provider.generateStructured(typed, schema)).rejects.toThrow('OpenRouter');
  expect(mock).not.toHaveBeenCalled();
});

it.each([
  { ...model, supported_parameters: ['max_tokens'] },
  { ...model, supported_parameters: ['structured_outputs'] },
  { ...model, pricing: { ...model.pricing, prompt: '-1' } },
  { ...model, pricing: { ...model.pricing, request: '0.01' } },
  { ...model, pricing: { ...model.pricing, overrides: [{ conditional: true }] } },
  { ...model, context_length: 512 },
])('rejects ineligible catalog metadata %#', (unavailable) => {
  expect(() => previewOpenRouter({ ...request, model: unavailable })).toThrow('OpenRouter');
});

it('reads model capabilities and pricing only on explicit discovery', async () => {
  const mock = mockResponse({ data: [model] });
  const provider = new OpenRouterProvider({ apiKey: 'synthetic' });
  expect(await provider.listModels()).toEqual([model]);
  expect(mock.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/models');
  expect(mock.mock.calls[0]?.[1]?.method).toBe('GET');
});
function verifyRequest(init: RequestInit | undefined): void {
  expect(init?.method).toBe('POST');
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer synthetic');
  const raw = z.string().parse(init?.body);
  const body: unknown = JSON.parse(raw);
  expect(body).toMatchObject({
    model: auth.model,
    stream: false,
    max_tokens: 1024,
    provider: {
      only: [auth.provider],
      order: [auth.provider],
      allow_fallbacks: false,
      require_parameters: true,
      zdr: true,
      data_collection: 'deny',
      max_price: { prompt: 1, completion: 2, request: 0 },
    },
  });
  expect(raw).not.toContain('"tools"');
  expect(raw).not.toContain('"models"');
  expect(raw).not.toContain('"scope"');
}

it('pins model/provider, requires ZDR and price ceilings, validates structured output and returns usage', async () => {
  const mock = mockResponse(result);
  const provider = new OpenRouterProvider({ apiKey: 'synthetic' });
  expect(await provider.generateStructured(request, schema, new AbortController().signal)).toEqual({
    model: auth.model,
    provider: 'Example',
    result: { summary: 'sample' },
    usage,
  });
  expect(mock).toHaveBeenCalledTimes(1);
  expect(mock.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/chat/completions');
  verifyRequest(mock.mock.calls[0]?.[1]);
});
it.each([
  { ...result, model: 'example/other' },
  { ...result, usage: { ...usage, cost: 0.2 } },
  { ...result, choices: [{ finish_reason: 'length', message: { content: '{}' } }] },
  { ...result, choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] },
  { ...result, choices: [{ finish_reason: 'stop', message: { content: '{"summary":3}' } }] },
  {
    ...result,
    choices: [
      {
        finish_reason: 'stop',
        message: { content: '{"summary":"ok"}', tool_calls: [{ name: 'bad' }] },
      },
    ],
  },
])('rejects invalid output without retry %#', async (response) => {
  const mock = mockResponse(response);
  await expect(
    new OpenRouterProvider({ apiKey: 'synthetic' }).generateStructured(request, schema),
  ).rejects.toThrow('OpenRouter');
  expect(mock).toHaveBeenCalledTimes(1);
});
it('reports HTTP failure and preserves private response details', async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('private', { status: 429 }));
  vi.stubGlobal('fetch', mock);
  await expect(
    new OpenRouterProvider({ apiKey: 'synthetic' }).generateStructured(request, schema),
  ).rejects.toThrow('OpenRouter request failed');
  expect(mock).toHaveBeenCalledTimes(1);
});
it('honors cancellation without retry', async () => {
  const mock = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.signal?.aborted).toBe(true);
    return Promise.reject(new Error('cancelled'));
  });
  vi.stubGlobal('fetch', mock);
  const controller = new AbortController();
  controller.abort();
  await expect(
    new OpenRouterProvider({ apiKey: 'synthetic' }).listModels(controller.signal),
  ).rejects.toThrow('OpenRouter request failed');
  expect(mock).toHaveBeenCalledTimes(1);
});
