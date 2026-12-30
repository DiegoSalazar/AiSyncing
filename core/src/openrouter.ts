import { z } from 'zod';

const api = 'https://openrouter.ai/api/v1';
const idSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?::free)?$/i)
  .refine((id) => !id.toLowerCase().startsWith('openrouter/'));
const priceSchema = z.number().min(0).max(1000);
const authSchema = z.strictObject({
  approved: z.literal(true),
  scope: z.string().min(1).max(128),
  dataClass: z.enum(['public', 'approved-export']),
  model: idSchema,
  provider: z.string().regex(/^[a-z0-9][a-z0-9._/-]*$/i),
  maxPromptUsdPerMillion: priceSchema,
  maxCompletionUsdPerMillion: priceSchema,
  maxOutputTokens: z.number().int().min(1).max(8192),
  approvedBudgetUsd: z.number().positive().max(100),
  // Caller confirms an account/API-key spend limit and ZDR-only settings.
  accountGuardrailsConfirmed: z.literal(true),
});
const configSchema = z.strictObject({
  apiKey: z.string().regex(/^[!-~]+$/),
  timeoutMs: z.number().int().min(1).max(120_000).default(30_000),
});
const pricing = z.object({
  prompt: z.string(),
  completion: z.string(),
  request: z.string().optional(),
  overrides: z.array(z.unknown()).optional(),
});
const modelSchema = z.object({
  id: z.string(),
  context_length: z.number().int().positive(),
  supported_parameters: z.array(z.string()),
  pricing,
});
const catalogSchema = z.object({ data: z.array(modelSchema) });
const resultSchema = z.object({
  model: z.string(),
  provider: z.string().min(1),
  choices: z.tuple([
    z.object({
      finish_reason: z.literal('stop'),
      message: z.object({ content: z.string(), tool_calls: z.array(z.never()).optional() }),
    }),
  ]),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    cost: z.number().nonnegative(),
  }),
});

export type OpenRouterConfig = z.input<typeof configSchema>;
export type CloudAuthorization = z.infer<typeof authSchema>;
export type CloudModel = z.infer<typeof modelSchema>;
export interface CloudResult<T> {
  model: string;
  provider: string;
  result: T;
  usage: z.infer<typeof resultSchema>['usage'];
}
export interface CloudRequest {
  prompt: string;
  authorization: CloudAuthorization;
  model: CloudModel;
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error('Invalid OpenRouter data');
  return parsed.data;
}

// Catalog prices are USD per token. Reject unknown/non-numeric values.
function usd(value: string): number {
  if (!/^\d+(\.\d+)?(?:e-\d+)?$/i.test(value)) throw new Error('Unknown OpenRouter pricing');
  return Number(value);
}

function requireCapability(model: CloudModel): void {
  const parameters = model.supported_parameters;
  if (!parameters.includes('structured_outputs') || !parameters.includes('max_tokens')) {
    throw new Error('OpenRouter model lacks required capabilities');
  }
}

function requireCatalogPrice(model: CloudModel, auth: CloudAuthorization): void {
  if (model.pricing.overrides?.length)
    throw new Error('Conditional OpenRouter prices require separate review');
  if (
    usd(model.pricing.prompt) * 1_000_000 > auth.maxPromptUsdPerMillion ||
    usd(model.pricing.completion) * 1_000_000 > auth.maxCompletionUsdPerMillion ||
    usd(model.pricing.request ?? '0') > 0
  ) {
    throw new Error('OpenRouter catalog exceeds approved price ceilings');
  }
}

function requireBudget(model: CloudModel, auth: CloudAuthorization): void {
  requireCatalogPrice(model, auth);
  if (auth.maxOutputTokens >= model.context_length)
    throw new Error('Output exceeds OpenRouter context');
  // Conservative preflight considers the entire advertised context, plus output.
  // Provider price ceilings and the account guardrail remain necessary.
  const projectedMaximum =
    (model.context_length * auth.maxPromptUsdPerMillion +
      auth.maxOutputTokens * auth.maxCompletionUsdPerMillion) /
    1_000_000;
  if (projectedMaximum > auth.approvedBudgetUsd) throw new Error('OpenRouter budget insufficient');
}

export function previewOpenRouter(request: CloudRequest): {
  model: string;
  provider: string;
  scope: string;
  budgetUsd: number;
} {
  const auth = parse(authSchema, request.authorization);
  const model = parse(modelSchema, request.model);
  if (model.id !== auth.model) throw new Error('OpenRouter model not authorized');
  requireCapability(model);
  requireBudget(model, auth);
  return {
    model: auth.model,
    provider: auth.provider,
    scope: auth.scope,
    budgetUsd: auth.approvedBudgetUsd,
  };
}

function decode(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid OpenRouter JSON');
  }
}

function completionBody<T>(
  request: CloudRequest,
  auth: CloudAuthorization,
  schema: z.ZodType<T>,
): object {
  return {
    model: auth.model,
    stream: false,
    messages: [{ role: 'user', content: z.string().min(1).max(65_536).parse(request.prompt) }],
    max_tokens: auth.maxOutputTokens,
    provider: {
      only: [auth.provider],
      order: [auth.provider],
      allow_fallbacks: false,
      require_parameters: true,
      data_collection: 'deny',
      zdr: true,
      max_price: {
        prompt: auth.maxPromptUsdPerMillion,
        completion: auth.maxCompletionUsdPerMillion,
        request: 0,
      },
    },
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'result', strict: true, schema: z.toJSONSchema(schema) },
    },
  };
}

export class OpenRouterProvider {
  private readonly config: z.output<typeof configSchema>;
  constructor(config: OpenRouterConfig) {
    this.config = parse(configSchema, config);
  }

  private async request(
    path: string,
    body: object | undefined,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    try {
      const response = await fetch(`${api}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('HTTP error');
      return await response.json();
    } catch {
      throw new Error('OpenRouter request failed');
    }
  }

  // Explicit read-only catalog request; no private prompt or inference.
  async listModels(signal?: AbortSignal): Promise<CloudModel[]> {
    return parse(catalogSchema, await this.request('/models', undefined, signal)).data;
  }

  async generateStructured<T>(
    request: CloudRequest,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<CloudResult<T>> {
    previewOpenRouter(request);
    const auth = parse(authSchema, request.authorization);
    const response = parse(
      resultSchema,
      await this.request('/chat/completions', completionBody(request, auth, schema), signal),
    );
    if (response.model !== auth.model) throw new Error('OpenRouter returned a different model');
    if (response.usage.cost > auth.approvedBudgetUsd)
      throw new Error('OpenRouter reported budget overrun: $' + String(response.usage.cost));
    return {
      model: response.model,
      provider: response.provider,
      result: parse(schema, decode(response.choices[0].message.content)),
      usage: response.usage,
    };
  }
}
