import type { Tensor } from 'onnxruntime-web/wasm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  blockWebGpuForTesting,
  getEnhanceSession,
  resetEnhanceRuntime,
  webGpuBlocked,
  webGpuAvailable,
  withProviderFallback,
} from '../src/enhance/runtime';

// Fake ORT modules per provider. Dynamic imports in src/enhance/runtime.ts resolve to these,
// so no GPU and no model bytes are needed: in the test environment `document` is undefined and
// the runtime passes the model URL string straight to the (fake) InferenceSession.create.
const state = vi.hoisted(() => ({
  wasm: { create: 0, run: 0, release: 0, failCreate: false, failRun: false },
  webgpu: { create: 0, run: 0, release: 0, failCreate: false, failRun: false },
}));
const makeOrt = vi.hoisted(() => (tag: 'wasm' | 'webgpu') => ({
  env: { wasm: {} as Record<string, unknown> },
  Tensor: class {
    constructor(public type: string, public data: Float32Array, public dims: number[]) {}
  },
  InferenceSession: {
    create: async () => {
      const s = state[tag];
      s.create += 1;
      if (s.failCreate) throw new Error(`[${tag}] session creation failed`);
      return {
        inputNames: ['x'],
        outputNames: ['y'],
        run: async () => {
          s.run += 1;
          if (s.failRun) throw new Error(`[${tag}] inference failed`);
          return { y: { data: new Float32Array(3 * 4 * 4).fill(0.5), dims: [1, 3, 4, 4], location: 'cpu' } };
        },
        release: async () => {
          s.release += 1;
        },
      };
    },
  },
}));

vi.mock('onnxruntime-web/wasm', () => makeOrt('wasm'));
vi.mock('onnxruntime-web/webgpu', () => makeOrt('webgpu'));

function stubNavigator(gpu: unknown) {
  vi.stubGlobal('navigator', { gpu, hardwareConcurrency: 4 });
}

// A fake job mirroring what enhanceImage does: acquire the session for the given provider, run once.
const job = async (requestedProvider: 'wasm' | 'webgpu') => {
  const { session, provider } = await getEnhanceSession('./models/realesr-general-x4v3.onnx', requestedProvider);
  const feed = { type: 'float32', data: new Float32Array(3 * 2 * 2), dims: [1, 3, 2, 2], location: 'cpu' } as unknown as Tensor;
  const output = (await session.run({ x: feed })) as unknown as Record<string, { dims: number[] }>;
  return { provider, ran: output.y.dims.length > 0 };
};

beforeEach(() => {
  resetEnhanceRuntime();
  state.wasm = { create: 0, run: 0, release: 0, failCreate: false, failRun: false };
  state.webgpu = { create: 0, run: 0, release: 0, failCreate: false, failRun: false };
  vi.unstubAllGlobals();
});

describe('enhance provider selection', () => {
  it('goes straight to WASM when WebGPU is unavailable', async () => {
    stubNavigator(undefined);
    expect(await webGpuAvailable()).toBe(false);
    const { provider } = await getEnhanceSession('./models/realesr-general-x4v3.onnx');
    expect(provider).toBe('wasm');
    expect(state.wasm.create).toBe(1);
    expect(state.webgpu.create).toBe(0);
  });

  it('goes straight to WASM when no adapter is returned', async () => {
    stubNavigator({ requestAdapter: async () => null });
    expect(await webGpuAvailable()).toBe(false);
    const { provider } = await getEnhanceSession('./models/realesr-general-x4v3.onnx');
    expect(provider).toBe('wasm');
    expect(state.webgpu.create).toBe(0);
  });

  it('prefers WebGPU when a usable adapter exists', async () => {
    stubNavigator({ requestAdapter: async () => ({ info: { vendor: 'nvidia' } }) });
    expect(await webGpuAvailable()).toBe(true);
    const { provider } = await getEnhanceSession('./models/realesr-general-x4v3.onnx');
    expect(provider).toBe('webgpu');
    expect(state.webgpu.create).toBe(1);
    expect(state.wasm.create).toBe(0);
  });
});

describe('enhance provider fallback', () => {
  it('reruns the job once on WASM when WebGPU session creation fails, then sticks to WASM', async () => {
    stubNavigator({ requestAdapter: async () => ({}) });
    state.webgpu.failCreate = true;
    const first = await withProviderFallback('webgpu', job);
    expect(first.provider).toBe('wasm');
    expect(first.ran).toBe(true);
    expect(state.webgpu.create).toBe(1);
    expect(state.wasm.create).toBe(1);
    expect(webGpuBlocked()).toBe(true);
    // The next job must not attempt WebGPU again.
    const second = await withProviderFallback('webgpu', job);
    expect(second.provider).toBe('wasm');
    expect(state.webgpu.create).toBe(1);
    expect(state.wasm.create).toBe(1);
    expect(state.wasm.run).toBe(2);
  });

  it('releases the failed WebGPU session and reruns once on WASM when inference fails', async () => {
    stubNavigator({ requestAdapter: async () => ({}) });
    state.webgpu.failRun = true;
    const result = await withProviderFallback('webgpu', job);
    expect(result.provider).toBe('wasm');
    expect(result.ran).toBe(true);
    // Exactly one successful inference: the WASM retry, after the WebGPU session was released.
    expect(state.webgpu.run).toBe(1);
    expect(state.webgpu.release).toBe(1);
    expect(state.wasm.run).toBe(1);
    expect(webGpuBlocked()).toBe(true);
  });

  it('does not retry on WASM when the WebGPU attempt was cancelled', async () => {
    stubNavigator({ requestAdapter: async () => ({}) });
    const cancelled = async (provider: 'wasm' | 'webgpu') => {
      await getEnhanceSession('./models/realesr-general-x4v3.onnx', provider);
      throw new DOMException('Enhancement cancelled.', 'AbortError');
    };
    await expect(withProviderFallback('webgpu', cancelled)).rejects.toThrow('Enhancement cancelled.');
    expect(state.webgpu.run).toBe(0);
    expect(state.wasm.create).toBe(0);
    expect(webGpuBlocked()).toBe(false);
  });

  it('stays on WASM once WebGPU was blocked for testing', async () => {
    stubNavigator({ requestAdapter: async () => ({}) });
    blockWebGpuForTesting();
    const { provider } = await getEnhanceSession('./models/realesr-general-x4v3.onnx');
    expect(provider).toBe('wasm');
    expect(state.webgpu.create).toBe(0);
  });
});
