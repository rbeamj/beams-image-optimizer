import type { InferenceSession } from 'onnxruntime-web/wasm';
import { DEFAULT_MODEL_URL, type EnhanceExecutionProvider } from './types';
import { loadModelBytes } from '../ai/model-cache';
import { resolveModel } from '../ai/models';
import { maybeFailEnhance } from './hooks';

type OrtModule = typeof import('onnxruntime-web/wasm');

interface EnhanceSession {
  session: InferenceSession;
  provider: EnhanceExecutionProvider;
  /** The ORT instance owning the session; tensors must be created from the same instance. */
  ort: OrtModule;
}

const ortModules = new Map<EnhanceExecutionProvider, Promise<OrtModule>>();
const sessionCache = new Map<EnhanceExecutionProvider, Promise<EnhanceSession>>();
let activeModelUrl: string | undefined;
// Set once WebGPU fails to create a session or run inference; the rest of the app life sticks to WASM.
let webgpuBlocked = false;

function wasmAssetBase() {
  if (typeof document !== 'undefined') return new URL('ort/', document.baseURI).href;
  const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL ? import.meta.env.BASE_URL : './';
  return base.endsWith('/') ? `${base}ort/` : `${base}/ort/`;
}

/** The WebGPU build ships its own larger WASM, so it is only fetched when that provider is actually used. */
async function loadOrt(provider: EnhanceExecutionProvider): Promise<OrtModule> {
  let pending = ortModules.get(provider);
  if (!pending) {
    pending = (provider === 'webgpu' ? import('onnxruntime-web/webgpu') : import('onnxruntime-web/wasm')).then(ort => {
      ort.env.wasm.wasmPaths = wasmAssetBase();
      // Multi-thread WASM needs cross-origin isolation. Default to one thread so
      // GitHub Pages / plain static hosts keep working without COOP/COEP headers.
      const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
      const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
      ort.env.wasm.numThreads = isolated ? Math.min(4, cores) : 1;
      return ort as OrtModule;
    });
    ortModules.set(provider, pending);
    pending.catch(() => {
      if (ortModules.get(provider) === pending) ortModules.delete(provider);
    });
  }
  return pending;
}

/** True when this browser exposes a usable GPU adapter; no session is created yet. */
export async function webGpuAvailable(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

async function resolveModelBytes(modelUrl: string): Promise<Uint8Array | string> {
  if (!(modelUrl === DEFAULT_MODEL_URL && typeof document !== 'undefined')) return modelUrl;
  // Deployment-hosted copy when listed in the manifest, otherwise the pinned upstream file; cached after first use.
  const manifest = await fetch('./models/manifest.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
  const source = resolveModel('realesr-general-x4v3.onnx', manifest, document.baseURI);
  return new Uint8Array((await loadModelBytes(source.url, source.bytes, undefined, {}, source.sha256)).bytes);
}

async function acquireSession(modelUrl: string, provider: EnhanceExecutionProvider): Promise<EnhanceSession> {
  if (activeModelUrl !== modelUrl) {
    for (const pending of sessionCache.values()) pending.then(s => s.session.release()).catch(() => undefined);
    sessionCache.clear();
    activeModelUrl = modelUrl;
  }
  let pending = sessionCache.get(provider);
  if (!pending) {
    pending = (async () => {
      const [ort, model] = await Promise.all([loadOrt(provider), resolveModelBytes(modelUrl)]);
      await maybeFailEnhance('create', provider);
      const session = await ort.InferenceSession.create(model as Uint8Array, { executionProviders: [provider], graphOptimizationLevel: 'all' });
      return { session, provider, ort };
    })();
    sessionCache.set(provider, pending);
    pending.catch(() => {
      if (sessionCache.get(provider) === pending) sessionCache.delete(provider);
    });
  }
  return pending;
}

/** Drop and release one provider's cached session (used after a failed WebGPU attempt). */
export async function releaseEnhanceSession(provider: EnhanceExecutionProvider): Promise<void> {
  const pending = sessionCache.get(provider);
  if (sessionCache.get(provider) === pending) sessionCache.delete(provider);
  if (!pending) return;
  try {
    const { session } = await pending;
    await session.release();
  } catch {
    // Session creation itself failed; there is nothing to release.
  }
}

/**
 * Provider selection with one-shot fallback. The job runs on WebGPU when an adapter exists;
 * if session creation or inference fails there (and the job was not aborted), the failed session
 * is released, WebGPU is blocked for the rest of the app life, and the same job reruns on WASM
 * so the user still gets exactly one valid result.
 */
export async function withProviderFallback<T>(
  preferred: EnhanceExecutionProvider,
  run: (provider: EnhanceExecutionProvider) => Promise<T>,
  isFailure = (error: unknown) => !isAbort(error),
): Promise<T> {
  // Once WebGPU has failed, nothing may attempt it again — including explicit requests.
  if (preferred !== 'webgpu' || webgpuBlocked) return run('wasm');
  try {
    return await run('webgpu');
  } catch (error) {
    if (!isFailure(error)) throw error;
    await releaseEnhanceSession('webgpu');
    webgpuBlocked = true;
    return run('wasm');
  }
}

export async function getEnhanceSession(modelUrl = DEFAULT_MODEL_URL, provider?: EnhanceExecutionProvider): Promise<EnhanceSession> {
  const chosen = provider ?? (webgpuBlocked ? 'wasm' : (await webGpuAvailable()) ? 'webgpu' : 'wasm');
  return acquireSession(modelUrl, chosen);
}

/** Test hook: drop cached sessions and ORT modules so a fresh state can load. */
export function resetEnhanceRuntime() {
  for (const pending of sessionCache.values()) pending.then(s => s.session.release()).catch(() => undefined);
  sessionCache.clear();
  ortModules.clear();
  activeModelUrl = undefined;
  webgpuBlocked = false;
}

/** Whether WebGPU previously failed and WASM is now the fixed provider. */
export function webGpuBlocked(): boolean {
  return webgpuBlocked;
}

/** Test hook: force the provider decision (simulates a WebGPU failure without a GPU). */
export function blockWebGpuForTesting() {
  webgpuBlocked = true;
}
