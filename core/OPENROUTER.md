# OpenRouter cloud provider preview (#20)

AiSyncing defaults to on-device inference when enabled. OpenRouter is an optional text generation adapter for explicitly approved cloud work. Nothing in sync, backup, restore, handoff, local inference or the routing plan automatically calls this adapter.

## Setup and policy

- Read the [OpenRouter model catalog](https://openrouter.ai/docs/api_reference/models) for model ID, advertised context, supported parameters and rates. `listModels()` explicitly retrieves public catalog metadata using the configured key; it sends no memory or prompt.
- Use a dedicated, spend-limited API key provided through an in-memory credential reference (for example the OS keychain). Do not save it in the sync config, shell history, repo or a prompt. Disable prompt logging, safety-retention exceptions, and account-level plugins/server tools. Review settings before confirming the guardrails. No sign-in, key creation, purchase or charge is performed by this preview.
- The caller must obtain explicit cloud-inference approval for the exact data scope, model, destination, provider, output-token cap, price ceilings and budget. `CloudAuthorization` is a trusted caller contract; the adapter does not determine whether the prompt is safe to export, verify account settings, or grant consent. The future routing policy owns this responsibility.
- Use a current catalog entry and approved provider slug. The adapter accepts a concrete model ID only, never a dynamic OpenRouter router or fallback model list. It requires structured output and max-token capability, refuses unknown or conditional pricing, and applies conservative context-based budget preflight.
- The [provider preferences](https://openrouter.ai/docs/guides/routing/provider-selection) pin one provider, disable fallback, require parameter support, deny data collection, request zero data retention, and cap prompt/completion per-million-token rates and per-request fees. Verify the account is ZDR-only with safety retention excluded. These settings do not make a cloud call on-device or prove the upstream provider's behavior.
- The per-token price limits and context-based projection are not an absolute total-charge guarantee. Account/key spend limits and a reserved budget in the caller are necessary; conditional charges, stale catalog metadata, failed responses and concurrent calls require reconciliation. Record actual `usage.cost` and provider on successful responses. Reconcile failed or cancelled requests with the OpenRouter Activity ledger before retrying.

## Synthetic example

Use Node 24 from the core directory with dependencies installed. Use a test key from a dedicated budget-limited account **only after explicitly authorizing a synthetic prompt**. For example:

```ts
import { OpenRouterProvider, previewOpenRouter } from './src/index.ts';
import { z } from 'zod';
import type { CloudRequest } from './src/index.ts';

// The caller supplies the key through secure local credential storage.
const provider = new OpenRouterProvider({ apiKey: readKeyFromSecureStorage() });
const catalog = await provider.listModels();
// Choose an exact ID from catalog and explicitly approve scope, provider and spend.
// The following is a caller-owned function; not part of the adapter.
const request: CloudRequest = await buildUserApprovedSyntheticRequest(catalog);
console.log(previewOpenRouter(request)); // No inference
const result = await provider.generateStructured(request, z.strictObject({ summary: z.string() }));
console.log(result.usage.cost);
```

The helper names above represent application code that has not been implemented. The adapter sends a single text completion with a JSON schema and no tools, server-side search, arbitrary endpoint, automatic retries, or fallback models. It rejects provider errors, a different returned model, budget overrun, malformed/incomplete responses and tool calls. Output remains untrusted and proposals require human review.

## Follow-up

- Integrate eligible model metadata into #20's local complexity-aware router. Keep on-device preferred and remote permissions hard constraints.
- Verify actual provider selection/ZDR/account guardrails, exact model metadata, price caps and usage reconciliation on a dedicated test key using synthetic data; no live inference tested by this PR.
- Cloud embeddings are intentionally deferred. Embeddings should remain on-device and pinned to the local index profile; cloud embedding would require a separate explicit privacy and index policy.
- Measure cost, task quality, latency and escalation before enabling any automated cloud routes.

References: [Structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs), [usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting).
