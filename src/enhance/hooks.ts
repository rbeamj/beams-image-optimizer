import type { EnhanceExecutionProvider } from './types';

/** Dev-only test seam: lets the smoke suite force a WebGPU session/inference failure without a GPU. */
export type EnhanceFailureKind = 'create' | 'run';
let forced: EnhanceFailureKind | null = null;

export function forceEnhanceFailure(kind: EnhanceFailureKind | null) {
  forced = kind;
}

export function forcedEnhanceFailure(): EnhanceFailureKind | null {
  return forced;
}

export async function maybeFailEnhance(kind: EnhanceFailureKind, provider: EnhanceExecutionProvider) {
  if (forced && provider === 'webgpu') throw new Error(`Forced test failure: WebGPU ${kind} did not work.`);
}
