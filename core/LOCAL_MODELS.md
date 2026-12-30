# Local model preview (#17)

Optional TypeScript provider for LM Studio, Ollama and Bionic. The existing backup, restore, sync, conflict review and handoff paths do not instantiate it. It has no dependency on a chat framework or vector database.

## Configure the local runtime

| Provider  | Endpoint                                                       | Inventory                        | Inference                                      |
| --------- | -------------------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| LM Studio | `http://127.0.0.1:1234` (check your server settings)           | `/v1/models`                     | Embeddings and structured chat                 |
| Ollama    | `http://127.0.0.1:11434`                                       | `/api/tags`                      | Embeddings and structured chat                 |
| Bionic    | Exact port from Local Model API settings (may share LM Studio) | `/v1/models` compatibility check | Structured chat preview; embeddings unverified |

Use an already downloaded model and privately bound server. Choose the exact model identifier reported by the configured server. [LM Studio API](https://lmstudio.ai/docs/developer/openai-compat), [Ollama API](https://docs.ollama.com/api/openai-compatibility), [Bionic Local Model API](https://lmstudio.ai/blog/muse-glimmer).

**Before inference:** disable remote/cloud routing, disable LM Link or other remote devices, disable external tools, and isolate the runtime from network egress. Ollama supports local-only mode ([FAQ](https://docs.ollama.com/faq)); LM Studio and Bionic can route even a loopback request to another machine. The loopback URL, inventory and operator confirmation are not proof of local execution or network isolation. The preview cannot inspect or enforce the runtime's network policy. Use synthetic text only until that policy and real runtime behavior are verified.

The adapter uses literal loopback addresses, refuses redirects, never downloads models or starts services, filters obvious remote model identifiers (including Ollama remote metadata), and requires explicit confirmation and model selection before every inference operation. Its health check makes a read-only request; a reachable server with no models is different from an unavailable server. Bionic configurations select an exact endpoint rather than guessing between ports. Authentication is an optional in-memory token; do not persist it or commit it. Failed requests do not include response bodies.

## Embedding baseline

Evaluate [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B), with 1,024-dimensional vectors, as the initial candidate. The [Ollama Q8 tag](https://ollama.com/library/qwen3-embedding:0.6b-q8_0) is approximately 639 MB; the [official GGUF](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF) is available for compatible LM Studio runtimes. Choose an installed quantization; no download is automatic. Compare recall@K, latency, disk footprint and indexing cost against SQLite FTS5. Apply the model's query instruction template consistently (different from document text).

The returned vector carries provider, requested model, operator-supplied revision (use exact model file hash or Ollama digest and preprocessing version), and actual dimensions. The specified revision is not yet checked against the runtime. The adapter rejects an unexpected vector length. A future index must separate configurations and rebuild explicitly; never mix embeddings across model revisions, dimensions or preprocessing. No vector index is created in this preview.

## Local smoke test (synthetic input)

After installing the core dependencies, start the runtime manually. Use Node 24 from the core directory:

```js
import { OpenAICompatibleLocalProvider } from './src/index.ts';
import { z } from 'zod';

const provider = new OpenAICompatibleLocalProvider({
  provider: 'ollama',
  endpoint: 'http://127.0.0.1:11434',
});
console.log(await provider.health());
```

Once you have verified local isolation, construct a separate provider with `localOnlyConfirmed: true`, the selected `generation` identifier and/or an `embedding` object containing `id`, `revision`, and `dimensions`. Run `embed('A fictional note about pnpm')` or `generateStructured('Return a greeting as JSON', z.strictObject({ greeting: z.string() }))`. No tool descriptors are sent; malformed, incomplete, or tool-requesting responses fail validation. Treat valid model output as untrusted suggestions.

### Before connecting real memories

- Run the discovery, embedding and chat checks on the actual Mac with LM Studio and Ollama. Test Bionic standalone and alongside LM Studio, then verify whether its models endpoint and schema-constrained chat behave as expected.
- Verify model identity, local-only routing, egress denial, cancellation, timeout, unavailable model, insufficient memory and changed dimensions. Confirm no prompt or credential logs or outward requests.
- Add a scoped FTS5 baseline, embedding index/revision verification, retrieval evaluation and explicit proposal review before invoking the adapter with any stored memory.
- Keep the core operational during all provider failures.

The automated tests use synthetic HTTP responses. They do not certify the local products, actual model quality, runtime isolation or mobile pairing.
