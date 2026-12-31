import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const workerSource = resolve(import.meta.dirname, '..', '..', 'src', 'search', 'embedder-worker.ts');
const temporaryRoots: string[] = [];

function runWorker(offline: boolean, { downloaded = false, vaultPath }: { downloaded?: boolean; vaultPath?: (root: string) => string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'embedder-worker-offline-'));
  temporaryRoots.push(root);

  const cacheDir = join(root, 'cache');
  const fetchMarker = join(root, 'fetch-attempted');
  const fetchHook = join(root, 'intercept-fetch.mjs');
  mkdirSync(cacheDir);
  if (downloaded) {
    const model = join(cacheDir, 'nomic-ai', 'nomic-embed-text-v1.5');
    mkdirSync(join(model, 'onnx'), { recursive: true });
    for (const file of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']) writeFileSync(join(model, file), 'not a model');
  }
  // A model that is there goes away as soon as it was looked for, before anything of it is read.
  writeFileSync(fetchHook, `
    import fs, { writeFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const { existsSync } = fs;
    fs.existsSync = (path) => {
      const there = existsSync(path);
      if (there && String(path).endsWith('model_quantized.onnx')) fs.rmSync(process.env.CACHE_DIR, { recursive: true });
      return there;
    };
    syncBuiltinESMExports();
    globalThis.fetch = async () => {
      writeFileSync(process.env.FETCH_MARKER, 'attempted');
      throw new Error('network attempted');
    };
  `);

  const childEnv: NodeJS.ProcessEnv = { ...process.env, FETCH_MARKER: fetchMarker, CACHE_DIR: cacheDir };
  if (offline) childEnv.VAULT_ENGINE_MODELS_OFFLINE = '1';
  else delete childEnv.VAULT_ENGINE_MODELS_OFFLINE;

  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--import', fetchHook, workerSource, cacheDir, ...(vaultPath ? [vaultPath(root)] : [])],
    { encoding: 'utf8', env: childEnv, timeout: 20_000 },
  );

  return { result, fetchAttempted: existsSync(fetchMarker), cacheThere: existsSync(cacheDir) };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('embedder worker model-loading policy', () => {
  it('does not request the network when validation requires offline models', () => {
    const { result, fetchAttempted } = runWorker(true);

    expect(result.status).toBe(1);
    expect(fetchAttempted).toBe(false);
  });

  it('preserves remote model loading for ordinary production startup', () => {
    const { result, fetchAttempted } = runWorker(false);

    expect(result.status).toBe(1);
    expect(fetchAttempted).toBe(true);
  });

  it('downloads into a vault that is there, and not into one that is gone (#1112)', () => {
    expect(runWorker(false, { vaultPath: root => root }).fetchAttempted).toBe(true);
    const gone = runWorker(false, { vaultPath: root => join(root, 'gone') });
    expect(gone.result.status).toBe(1);
    expect(gone.fetchAttempted).toBe(false);
  });

  it('downloads nothing of a model that is in its folder, so nothing comes back when that goes away as it loads (#1112)', () => {
    const { result, fetchAttempted, cacheThere } = runWorker(false, { downloaded: true });
    expect(result.status).toBe(1);
    expect({ fetchAttempted, cacheThere }).toEqual({ fetchAttempted: false, cacheThere: false });
  });
});
