// src/search/model-files.ts
//
// Whether the worker may download a model it is about to load. A download makes the model's folder,
// and any above it that is missing. With the vault moved away just as a model was loading, each file
// not found was downloaded, and that made the vault's folder again (#1112).

import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** What the worker reads of a model (dtype q8), and so all that a download gets. */
const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];

/**
 * Not when it is all there: should it go away while it loads, the load fails and is tried again later.
 * And not into a vault that is away; `vaultPath` is the vault when the models are kept inside it.
 */
export function mayDownload(modelsDir: string, model: string, vaultPath: string | undefined): boolean {
  if (process.env.VAULT_ENGINE_MODELS_OFFLINE === '1') return false;
  if (MODEL_FILES.every(file => existsSync(join(modelsDir, model, file)))) return false;
  return vaultPath === undefined || existsSync(vaultPath);
}
