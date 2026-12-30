import { z } from 'zod';

const providerSchema = z.enum(['lmstudio', 'bionic', 'ollama']);
const modelId = z.string().min(1).max(256);
const configSchema = z.strictObject({
  provider: providerSchema,
  // Literal addresses prevent DNS rebinding. No remote URLs or URL credentials.
  endpoint: z.string().regex(/^http:\/\/(127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/?$/),
  localOnlyConfirmed: z.boolean().default(false),
  timeoutMs: z.number().int().min(1).max(120_000).default(30_000),
  apiToken: z.string().min(1).optional(),
  embedding: z
    .object({
      id: modelId,
      revision: z.string().min(1),
      dimensions: z.number().int().positive().max(8192),
    })
    .optional(),
  generation: modelId.optional(),
});
type Config = z.output<typeof configSchema>;
export type LocalModelConfig = z.input<typeof configSchema>;
export type ModelProvider = z.infer<typeof providerSchema>;

const openAIModels = z.object({ data: z.array(z.object({ id: modelId })) });
const ollamaModels = z.object({
  models: z.array(
    z.object({
      name: modelId,
      digest: z.string().min(1),
      remote_host: z.string().optional(),
      remote_model: z.string().optional(),
    }),
  ),
});
const embeddingResponse = z.object({
  data: z.tuple([z.object({ index: z.literal(0), embedding: z.array(z.number()).min(1) })]),
});
const chatResponse = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal('stop'),
      message: z.object({ content: z.string(), tool_calls: z.array(z.never()).optional() }),
    }),
  ]),
});
const inputText = z.string().min(1).max(65_536);

export interface EmbeddingResult {
  provider: ModelProvider;
  model: string;
  revision: string;
  dimensions: number;
  vector: number[];
}
export type ModelHealth = { status: 'reachable'; models: string[] } | { status: 'unavailable' };
export interface LocalProvider {
  listModels(signal?: AbortSignal): Promise<string[]>;
  health(signal?: AbortSignal): Promise<ModelHealth>;
  embed(text: string, signal?: AbortSignal): Promise<EmbeddingResult>;
  generateStructured<T>(prompt: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T>;
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error('Invalid local model response');
  return result.data;
}

function localName(name: string): boolean {
  return !/(?:^|[/:_-])(?:cloud|remote)(?:$|[/:_-])/i.test(name);
}

function installedOllama(data: unknown): string[] {
  return parse(ollamaModels, data)
    .models.filter((model) => localName(model.name) && !model.remote_host && !model.remote_model)
    .map((model) => model.name);
}

function decodeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid local model JSON');
  }
}

export class OpenAICompatibleLocalProvider implements LocalProvider {
  private readonly config: Config;
  private readonly origin: string;

  constructor(config: LocalModelConfig) {
    this.config = configSchema.parse(config);
    this.origin = new URL(this.config.endpoint).origin;
  }

  private async request(
    path: string,
    body: object | undefined,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (this.config.apiToken) headers.set('Authorization', `Bearer ${this.config.apiToken}`);
    try {
      const response = await fetch(`${this.origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers,
        signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('HTTP error');
      return await response.json();
    } catch {
      // Provider failures may contain private prompts or credentials.
      throw new Error('Local model request failed');
    }
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    if (this.config.provider === 'ollama') {
      return installedOllama(await this.request('/api/tags', undefined, signal));
    }
    const response = parse(openAIModels, await this.request('/v1/models', undefined, signal));
    return response.data.map((model) => model.id).filter(localName);
  }

  async health(signal?: AbortSignal): Promise<ModelHealth> {
    try {
      return { status: 'reachable', models: await this.listModels(signal) };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async requireModel(model: string | undefined, signal?: AbortSignal): Promise<string> {
    if (!this.config.localOnlyConfirmed) throw new Error('Confirm local-only runtime first');
    if (model === undefined) throw new Error('No model selected');
    if (!(await this.listModels(signal)).includes(model))
      throw new Error('Selected local model unavailable');
    return model;
  }

  async embed(text: string, signal?: AbortSignal): Promise<EmbeddingResult> {
    if (this.config.provider === 'bionic') throw new Error('Bionic embeddings not verified');
    const embedding = this.config.embedding;
    if (embedding === undefined) throw new Error('No embedding model selected');
    const model = await this.requireModel(embedding.id, signal);
    const response = parse(
      embeddingResponse,
      await this.request(
        '/v1/embeddings',
        {
          model,
          input: inputText.parse(text),
          encoding_format: 'float',
        },
        signal,
      ),
    );
    const vector = response.data[0].embedding;
    if (vector.length !== embedding.dimensions) throw new Error('Embedding dimensions changed');
    return {
      provider: this.config.provider,
      model,
      revision: embedding.revision,
      dimensions: vector.length,
      vector,
    };
  }

  async generateStructured<T>(
    prompt: string,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const model = await this.requireModel(this.config.generation, signal);
    const response = parse(
      chatResponse,
      await this.request(
        '/v1/chat/completions',
        {
          model,
          stream: false,
          messages: [{ role: 'user', content: inputText.parse(prompt) }],
          max_tokens: 1024,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'result', strict: true, schema: z.toJSONSchema(schema) },
          },
        },
        signal,
      ),
    );
    return parse(schema, decodeJson(response.choices[0].message.content));
  }
}
