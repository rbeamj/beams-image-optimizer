#!/usr/bin/env node
// Browser smoke test for the Studio controller surface — the part `npm test` (pure logic) cannot reach.
//
// It drives the running app in a real headless Chrome over the DevTools protocol, with no extra
// npm dependencies, and guards the regressions this project has actually hit:
//   - the AI opt-in must persist across reloads (localStorage ack keys)
//   - the before/after comparison overlay must stay a single canvas reference (v0.2.0 fix:
//     fabric's bringObjectToFront() re-adds removed objects and used to duplicate it)
//   - Studio exports must not contain the comparison overlay (byte-identical with compare on/off)
//   - adjustments must reach the export through the shared filter chain
//   - Studio projects must survive a reload and reopen byte-identically
//   - look templates must save, apply to a different photo, and appear in the batch preset list
//   - the Quick Optimize queue must survive reloads with outcomes intact, and failed rows must retry
// plus the basics: boot without console errors, Quick Optimize end to end, all Studio panels,
// scene preset layout, and the batch preset gate.
//
// Requirements: `npm run dev` already serving http://localhost:5173 and a local Chrome
// (set CHROME_PATH if the default Windows location does not match). Run with `npm run smoke`.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.SMOKE_CDP_PORT || 9390);
const APP = process.env.SMOKE_URL || 'http://localhost:5173/';
const CHROME = process.env.CHROME_PATH
  ?? ['C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(existsSync);

if (!CHROME) {
  console.error('Chrome was not found. Set CHROME_PATH to your chrome.exe (or equivalent) and retry.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

async function devServerUp() {
  try { const res = await fetch(APP, { redirect: 'manual' }); return res.ok || res.status === 304; } catch { return false; }
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('websocket error ' + String(e.message || e))));
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
  }
  static async connect(url) { const c = new CDP(url); await c.ready; return c; }
  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 60000);
    });
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error('Page error: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

const HELPERS = `
  window.__s = {
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    waitFor: async (fn, timeout = 30000, step = 100) => {
      const t0 = performance.now();
      while (performance.now() - t0 < timeout) { const v = fn(); if (v) return v; await window.__s.sleep(step); }
      throw new Error('timeout');
    },
    gates: () => ({
      bgAckVisible: !document.querySelector('#bgr-ack').hidden,
      enhanceAckVisible: !document.querySelector('#enhance-ack').hidden,
      bgStatus: document.querySelector('#bgr-status').textContent,
      keys: {
        bg: localStorage.getItem('beams-bg-removal-ack-v1'),
        enhance: localStorage.getItem('beams-enhance-license-ack-v1'),
      },
    }),
    ackBoth: () => { document.querySelector('#ack-bgr').click(); document.querySelector('#ack-enhance').click(); },
    photo: async (size) => {
      const c = document.createElement('canvas'); c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#c0392b'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#f1c40f'; ctx.beginPath(); ctx.arc(size / 2, size / 2, size * 0.3, 0, Math.PI * 2); ctx.fill();
      const blob = await new Promise(res => c.toBlob(res, 'image/png'));
      return new File([blob], 'smoke-photo.png', { type: 'image/png' });
    },
    addPhoto: async (file) => {
      const dt = new DataTransfer();
      dt.items.add(file);
      const input = document.querySelector('#file-input');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await window.__s.waitFor(() => document.querySelectorAll('#queue .image-card').length === 1, 30000);
    },
    processQueue: () => {
      document.querySelector('#process').click();
      return window.__s.waitFor(() => {
        const t = document.querySelector('#status').textContent || '';
        return /Batch complete/.test(t) ? t : null;
      }, 60000, 100);
    },
    card: () => ({
      done: document.querySelector('#queue .image-card').classList.contains('done'),
      dims: document.querySelector('#queue .image-card .thumb span')?.textContent ?? null,
      detail: document.querySelector('#queue .image-card small').textContent,
      row: window.__batch && window.__batch.rows()[0],
    }),    editFirst: async () => {
      document.querySelector('#queue .image-card [data-edit]').click();
      await window.__s.waitFor(() => !document.querySelector('#studio-workspace').hidden, 30000);
      return document.querySelector('#editor-file').textContent;
    },
    panels: () => [...document.querySelectorAll('[data-editor-panel]')].map(el => el.dataset.editorPanel),
    scenePreset: async (id) => {
      document.querySelector('[data-scene-preset="' + id + '"]').click();
      await window.__s.sleep(250);
    },
    /** Clicks Edit and a scene preset in the same task, so the preset lands while the decode is in flight. */
    presetDuringLoad: async (id) => {
      document.querySelector('#queue .image-card [data-edit]').click();
      document.querySelector('[data-scene-preset="' + id + '"]').click();
      await window.__s.waitFor(() => typeof window.__studio.frame() === 'object', 15000);
      return { title: document.querySelector('#editor-file').textContent, frame: window.__studio.frame() };
    },
    objects: () => window.__studio.objects(),
    frame: () => window.__studio.frame(),
    comparisonOverlays: () => window.__studio.objects().filter(o => o.type === 'image' && !o.isImage && o.clip),
    mainImage: () => window.__studio.objects().find(o => o.isImage),
    setCompare: async (on) => {
      const box = document.querySelector('#compare');
      box.checked = on;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      await window.__s.sleep(300);
    },
    setExposure: async (value) => {
      const slider = document.querySelector('#edit-exposure');
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await window.__s.sleep(400);
    },
    exposureOutput: () => document.querySelector('#edit-exposure-value').textContent,
    undo: async () => { document.querySelector('#undo').click(); await window.__s.sleep(450); },
    redo: async () => { document.querySelector('#redo').click(); await window.__s.sleep(450); },
    exportBytes: async () => {
      const file = await window.__studio.exportFile();
      if (!file) return null;
      const bmp = await createImageBitmap(file);
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const centre = Array.from(ctx.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data);
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { len: bytes.length, bytes: Array.from(bytes), centre, dims: bmp.width + 'x' + bmp.height };
    },
    selectPreset: (id) => {
      const sel = document.querySelector('#batch-preset-select');
      sel.value = id;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return { gateVisible: !document.querySelector('#batch-ack').hidden, label: document.querySelector('#process').textContent, hint: document.querySelector('#batch-preset-hint').textContent };
    },
    saveProject: (name) => {
      document.querySelector('#project-name').value = name;
      document.querySelector('#save-project').click();
      return window.__s.waitFor(() => {
        const t = document.querySelector('#status').textContent || '';
        return /Saved|could not be saved/.test(t) ? t : null;
      }, 20000);
    },
    projectRows: () => [...document.querySelectorAll('#project-list li')].map(li => ({
      name: li.querySelector('strong')?.textContent ?? '',
      hasOpen: !!li.querySelector('[data-open-project]'),
      hasDelete: !!li.querySelector('[data-delete-project]'),
    })),
    openProject: async (index) => {
      document.querySelectorAll('#project-list [data-open-project]')[index]?.click();
      await window.__s.waitFor(() => document.querySelector('#editor-file').textContent === 'smoke-photo.png'
        && typeof window.__studio.frame() === 'object'
        && document.querySelector('#edit-exposure-value').textContent === '+40', 25000);
      return {
        title: document.querySelector('#editor-file').textContent,
        exposure: document.querySelector('#edit-exposure-value').textContent,
        frame: !!window.__studio.frame(),
      };
    },
    saveTemplate: (name) => {
      document.querySelector('#template-name').value = name;
      document.querySelector('#save-template').click();
      return window.__s.waitFor(() => {
        const t = document.querySelector('#status').textContent || '';
        return /Saved template|could not be saved/.test(t) ? t : null;
      }, 20000);
    },
    templateRows: () => [...document.querySelectorAll('#template-list li')].map(li => ({
      name: li.querySelector('strong')?.textContent ?? '',
      hasApply: !!li.querySelector('[data-apply-template]'),
      hasDelete: !!li.querySelector('[data-delete-template]'),
    })),
    applyTemplateToFreshPhoto: async (index, size) => {
      const c = document.createElement('canvas'); c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#2c3e50'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#e74c3c'; ctx.beginPath(); ctx.arc(size / 2, size / 2, size * 0.3, 0, Math.PI * 2); ctx.fill();
      const blob = await new Promise(res => c.toBlob(res, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'fresh-48.png', { type: 'image/png' }));
      const input = document.querySelector('#file-input');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const state = () => ({ title: document.querySelector('#editor-file').textContent, frame: !!window.__studio.frame(), exposure: document.querySelector('#edit-exposure-value').textContent, scene: window.__studio.scene(), status: document.querySelector('#status').textContent, cards: [...document.querySelectorAll('#queue .image-card strong')].map(e => e.textContent), rows: window.__batch.rows().map(r => r.name) });
      try {
        await window.__s.waitFor(() => [...document.querySelectorAll('#queue .image-card strong')].some(e => e.textContent === 'fresh-48.png'), 30000);
      } catch (error) {
        return { failed: true, stage: 'add', reason: String(error), at: state() };
      }
      [...document.querySelectorAll('#queue .image-card [data-edit]')].pop().click();
      try {
        await window.__s.waitFor(() => document.querySelector('#editor-file').textContent === 'fresh-48.png', 30000);
      } catch (error) {
        return { failed: true, stage: 'edit', reason: String(error), at: state() };
      }
      document.querySelectorAll('#template-list [data-apply-template]')[index]?.click();
      try {
        await window.__s.waitFor(() => typeof window.__studio.frame() === 'object' && document.querySelector('#edit-exposure-value').textContent === '+40', 20000);
      } catch (error) {
        return { failed: true, stage: 'apply', reason: String(error), at: state() };
      }
      return { failed: false, ...state() };
    },
    templateBatchOption: () => document.querySelector('#template-options option[value^="template:"]')?.value ?? null,
    queueCards: () => [...document.querySelectorAll('#queue .image-card')].map(card => ({
      name: card.querySelector('strong').textContent,
      done: card.classList.contains('done'),
      download: !!card.querySelector('[data-download]'),
      retry: !!card.querySelector('[data-retry]'),
      error: card.classList.contains('done') ? null : card.querySelector('small').textContent,
    })),
    addQueuePhotos: async () => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#16a085'; ctx.fillRect(0, 0, 64, 64);
      const blob = await new Promise(res => c.toBlob(res, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'good-64.png', { type: 'image/png' }));
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])], 'broken.png', { type: 'image/png' }));
      const input = document.querySelector('#file-input');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await window.__s.waitFor(() => [...document.querySelectorAll('#queue .image-card strong')].some(e => e.textContent === 'broken.png'), 30000);
      return { names: [...document.querySelectorAll('#queue .image-card strong')].map(e => e.textContent) };
    },
    retryRow: async (name) => {
      const cards = [...document.querySelectorAll('#queue .image-card')];
      const index = cards.findIndex(card => card.querySelector('strong').textContent === name);
      if (index < 0) return 'row not found';
      cards[index].querySelector('[data-retry]')?.click();
      return window.__s.waitFor(() => /Reprocessed|broken.png:/.test(document.querySelector('#status').textContent || '') ? document.querySelector('#status').textContent : null, 30000, 100);
    },
    clearQueue: () => { document.querySelector('#clear-queue').click(); return document.querySelector('#status').textContent; },
    queueNames: () => [...document.querySelectorAll('#queue .image-card strong')].map(e => e.textContent),
    copyRow: async (index) => {
      document.querySelectorAll('#queue .image-card [data-copy]')[index]?.click();
      await window.__s.waitFor(() => document.querySelectorAll('#queue .image-card').length >= 2, 10000);
      return { names: window.__s.queueNames() };
    },
    processRow: async (index) => {
      document.querySelectorAll('#queue .image-card [data-reprocess]')[index]?.click();
      return window.__s.waitFor(() => /Reprocessed/.test(document.querySelector('#status').textContent || '') ? document.querySelector('#status').textContent : null, 30000, 100);
    },
    removeRow: async (index) => {
      document.querySelectorAll('#queue .image-card [data-remove]')[index]?.click();
      await window.__s.sleep(300);
      return { names: window.__s.queueNames() };
    },
    addNamedPhoto: async (name, size, bg) => {
      const c = document.createElement('canvas'); c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(size / 2, size / 2, size * 0.25, 0, Math.PI * 2); ctx.fill();
      const blob = await new Promise(res => c.toBlob(res, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], name, { type: 'image/png' }));
      const input = document.querySelector('#file-input');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await window.__s.waitFor(() => [...document.querySelectorAll('#queue .image-card strong')].some(e => e.textContent === name), 30000);
      return window.__s.queueNames();
    },
    /** Opens a queue row through the normal Edit action and waits until it is the editor's photo. */
    editRow: async (name) => {
      const card = [...document.querySelectorAll('#queue .image-card')].find(c => c.querySelector('strong').textContent === name);
      card.querySelector('[data-edit]').click();
      await window.__s.waitFor(() => document.querySelector('#editor-file').textContent === name, 30000);
      await window.__s.sleep(400);
      return { title: document.querySelector('#editor-file').textContent, exposure: document.querySelector('#edit-exposure-value').textContent };
    },
    rowResults: () => window.__batch.rows().map(r => ({ name: r.name, bytes: r.result?.bytes ?? 0 })),
    setLosslessRecipe: () => {
      document.querySelector('input[name="format"][value="png"]').click();
      const quality = document.querySelector('#quality');
      quality.value = '100';
      quality.dispatchEvent(new Event('input', { bubbles: true }));
      quality.dispatchEvent(new Event('change', { bubbles: true }));
      const edge = document.querySelector('input[name="edge"][value="4096"]');
      edge.checked = true;
      edge.dispatchEvent(new Event('change', { bubbles: true }));
      return document.querySelector('#status').textContent;
    },
    installInpaintStub: (fill) => {
      window.__studioHooks = {
        last: null,
        history: [],
        inpaint: async (rgba, mask, width, height) => {
          window.__studioHooks.last = { rgba: Array.from(rgba), mask: Array.from(mask), width, height };
          window.__studioHooks.history.push(window.__studioHooks.last);
          const out = new Uint8ClampedArray(rgba);
          for (let i = 0; i < mask.length; i++) {
            if (!mask[i]) continue;
            out[i * 4] = fill[0]; out[i * 4 + 1] = fill[1]; out[i * 4 + 2] = fill[2]; out[i * 4 + 3] = 255;
          }
          return { rgba: out, ms: 3, provider: 'wasm', window: { x: 0, y: 0, width, height } };
        },
      };
      return 'stub installed';
    },
    lastInpaint: () => window.__studioHooks?.last ?? null,
    /** Paints one brush dab on a row's thumb through the same synthetic click path a user's click takes. */
    paintThumb: async (index, fx, fy) => {
      const card = [...document.querySelectorAll('#queue .image-card')][index];
      const img = card.querySelector('.thumb img');
      const rect = img.getBoundingClientRect();
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: Math.round(rect.x + rect.width * fx), clientY: Math.round(rect.y + rect.height * fy) });
      img.dispatchEvent(event);
      await window.__s.sleep(150);
      return 'painted';
    },
    clickAi: async (index, action) => {
      const card = [...document.querySelectorAll('#queue .image-card')][index];
      card.querySelector('[data-' + action + '="' + index + '"]').click();
      await window.__s.sleep(250);
      return 'clicked ' + action;
    },
    toolStatus: (index) => ([...document.querySelectorAll('#queue .image-card')][index]?.querySelector('.tool-status')?.textContent ?? null),
    /** Downloads a row's result through the real Download button; the harness polls the download
     *  directory from the Node side for the new file. */
    clickDownload: async (index) => {
      document.querySelectorAll('#queue .image-card [data-download]')[index]?.click();
      return 'clicked';
    },
    decodePixels: async (bytes) => {
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
      return { width: bmp.width, height: bmp.height, data: Array.from(data) };
    },
    /** Lossless comparison: every pixel outside the painted mask must be identical, every pixel inside
     *  it must be the fill colour; alpha outside the mask must match the original. */
    compareCleanup: (before, after, mask, width, height, fill) => {
      let outsideMismatch = 0, wrongFill = 0, alphaMismatch = 0, changedInside = 0;
      for (let i = 0; i < width * height; i++) {
        const painted = mask[i] === 1;
        for (let ch = 0; ch < 4; ch++) {
          const a = before.data[i * 4 + ch], b = after.data[i * 4 + ch];
          if (!painted && a !== b) { outsideMismatch++; break; }
        }
        if (painted) {
          if (before.data[i * 4] === fill[0] && before.data[i * 4 + 1] === fill[1] && before.data[i * 4 + 2] === fill[2]) continue; // already filled by an earlier cleanup
          changedInside++;
          if (after.data[i * 4] !== fill[0] || after.data[i * 4 + 1] !== fill[1] || after.data[i * 4 + 2] !== fill[2] || after.data[i * 4 + 3] !== 255) wrongFill++;
        } else if (before.data[i * 4 + 3] !== after.data[i * 4 + 3]) alphaMismatch++;
      }
      return { outsideMismatch, wrongFill, alphaMismatch, changedInside, maskPixels: mask.reduce((n, v) => n + (v === 1 ? 1 : 0), 0) };
    },
  };
  'smoke-helpers-ready'
`;

const bytesEqual = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

async function main() {
  if (!(await devServerUp())) {
    console.error(`The dev server is not serving ${APP}. Start it first with: npm run dev`);
    process.exit(1);
  }
  const started = Date.now();
  const profile = mkdtempSync(path.join(tmpdir(), 'beams-smoke-'));
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new',
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions',
    '--disable-background-networking', '--mute-audio',
    ...(process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    'about:blank',
  ], { stdio: 'ignore' });
  let cdp;
  try {
    for (let i = 0; i < 150; i++) {
      try { const res = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (res.ok) break; } catch {}
      await sleep(200);
    }
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    cdp = await CDP.connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    const prep = async () => {
      await cdp.send('Page.navigate', { url: APP });
      await sleep(1000);
      await cdp.evaluate(HELPERS);
      await cdp.evaluate(`window.__s.waitFor(() => typeof window.__studio === 'object' && typeof window.__batch === 'object', 30000)`);
    };

    // 1 — boot
    await prep();
    check('boot: app ready with dev hooks', true);
    check('boot: process label', (await cdp.evaluate(`document.querySelector('#process').textContent`)) === 'Export batch');

    // 2 — fresh-profile gates
    const fresh = await cdp.evaluate(`window.__s.gates()`);
    check('gates: fresh profile shows both AI gates', fresh.bgAckVisible && fresh.enhanceAckVisible);

    // 3 — opt-in persists across a reload
    await cdp.evaluate(`window.__s.ackBoth()`);
    await sleep(300);
    const acked = await cdp.evaluate(`window.__s.gates()`);
    check('opt-in: both keys written', acked.keys.bg === '1' && acked.keys.enhance === '1');
    await prep();
    const reloaded = await cdp.evaluate(`window.__s.gates()`);
    check('opt-in: gates stay hidden after reload', !reloaded.bgAckVisible && !reloaded.enhanceAckVisible, `status: "${reloaded.bgStatus}"`);
    check('opt-in: keys survive reload', reloaded.keys.bg === '1' && reloaded.keys.enhance === '1');
    const batchGate = await cdp.evaluate(`window.__s.selectPreset('marketplace')`);
    check('opt-in: batch preset gate stays closed', !batchGate.gateVisible, `label: "${batchGate.label}"`);
    await cdp.evaluate(`window.__s.selectPreset('none')`);

    // 4 — Quick Optimize end to end (no AI needed)
    await cdp.evaluate(`window.__s.photo(64).then(f => window.__s.addPhoto(f))`);
    const status = await cdp.evaluate(`window.__s.processQueue()`);
    check('quick: batch completes', /Batch complete/.test(status), status);
    const card = await cdp.evaluate(`window.__s.card()`);
    check('quick: result rendered', card.done && card.dims === '64×64', `${card.dims} — ${card.detail}`);
    check('quick: output bytes recorded', card.row?.result?.bytes > 0, `${card.row?.result?.bytes} bytes`);

    // 4b — combined presets carry their own recipe; per-row actions make A/B comparison possible
    const comboOptions = await cdp.evaluate(`[...document.querySelectorAll('#batch-preset-select optgroup')].map(g => ({ label: g.label, values: [...g.querySelectorAll('option')].map(o => o.value) }))`);
    const combos = comboOptions.find(g => /Marketplace combos/.test(g.label));
    check('preset: marketplace combos grouped with all 17 options', JSON.stringify(combos?.values) === JSON.stringify(['white-square-2200', 'white-square-2k', 'white-square-2000', 'white-square-1.6k', 'white-square-1.5k', 'white-square-1.2k', 'white-square-1k', 'white-square-1k-fb', 'white-square-1k-sm', 'white-square-800', 'white-square-600', 'portrait-4-5', 'landscape-4-3-1.2k', 'landscape-4-3-1.6k', 'landscape-4-3-1k', 'pinterest-2-3', 'transparent-max']), JSON.stringify(comboOptions));
    const shopifyHint = await cdp.evaluate(`window.__s.selectPreset('white-square-2k')`);
    check('preset: Shopify white 2K bundles its cutout tier and recipe', /Quality 1024 cutout with balanced edges/.test(shopifyHint.hint) && /Exports JPEG · 90% · 2K/.test(shopifyHint.hint), shopifyHint.hint);
    const amazonHint = await cdp.evaluate(`window.__s.selectPreset('white-square-2k')`);
    check('preset: Amazon white 2K bundles its cutout tier and recipe', /Quality 1024 cutout with balanced edges/.test(amazonHint.hint) && /Exports JPEG · 90% · 2K/.test(amazonHint.hint) && /overrides the export settings above/.test(amazonHint.hint), amazonHint.hint);
    await cdp.evaluate(`window.__s.selectPreset('none')`);
    const thumbIsResult = await cdp.evaluate(`(async () => { for (let i = 0; i < 100; i++) { const img = document.querySelector('#queue .image-card img'); if (img && img.src.startsWith('data:image')) return true; await new Promise(r => setTimeout(r, 100)); } return document.querySelector('#queue .image-card img')?.src.slice(0, 40) ?? 'no card'; })()`);
    check('queue: card thumbnail shows the processed result', thumbIsResult === true, String(thumbIsResult));
    const copied = await cdp.evaluate(`window.__s.copyRow(0)`);
    check('queue: Copy duplicates the row', copied.names.length === 2 && copied.names[0] === copied.names[1], JSON.stringify(copied.names));
    const processed = await cdp.evaluate(`window.__s.processRow(1)`);
    check('queue: Process re-runs a single row', /Reprocessed/.test(processed ?? ''), String(processed));
    const removed = await cdp.evaluate(`window.__s.removeRow(1)`);
    check('queue: Remove drops the row', removed.names.length === 1, JSON.stringify(removed.names));

    // 5 — Studio: panels
    const title = await cdp.evaluate(`window.__s.editFirst()`);
    check('studio: photo loaded for editing', title === 'smoke-photo.png', title);
    const panels = await cdp.evaluate(`window.__s.panels()`);
    const expected = ['background', 'refine', 'cleanup', 'enhance', 'scene', 'adjust', 'color', 'transform', 'crop', 'export'];
    check('studio: all 10 panels present', panels.length === expected.length && expected.every(p => panels.includes(p)), panels.join(','));

    // 6 — a scene preset clicked while the photo is still decoding must survive the load (race fix)
    const race = await cdp.evaluate(`window.__s.presetDuringLoad('marketplace')`);
    check('scene: preset clicked mid-decode applies to the photo', race.title === 'smoke-photo.png' && !!race.frame, race.frame ? 'framed' : 'no frame');
    const objects = await cdp.evaluate(`window.__s.objects()`);
    check('scene: frame, shadow and subject rendered', objects.some(o => o.type === 'rect') && objects.some(o => o.type === 'ellipse') && objects.some(o => o.isImage));

    // 7 — comparison overlay stays a single, aligned reference (v0.2.0 regression guard)
    let overlays = await cdp.evaluate(`window.__s.comparisonOverlays()`);
    check('overlay: exactly one comparison overlay', overlays.length === 1, `${overlays.length} found`);
    await cdp.evaluate(`window.__s.scenePreset('social')`);
    overlays = await cdp.evaluate(`window.__s.comparisonOverlays()`);
    const main = await cdp.evaluate(`window.__s.mainImage()`);
    check('overlay: still one after relayout', overlays.length === 1, `${overlays.length} found`);
    check('overlay: repositioned with the subject', overlays.length === 1 && main && overlays[0].left === main.left && overlays[0].top === main.top && overlays[0].scaleX === main.scaleX);

    // 8 — exports must contain the subject (small photos used to export as empty white frames)
    //     and must not contain the comparison overlay
    const withCompare = await cdp.evaluate(`window.__s.exportBytes()`);
    await cdp.evaluate(`window.__s.setCompare(false)`);
    const withoutCompare = await cdp.evaluate(`window.__s.exportBytes()`);
    check('export: subject present (centre pixel is not the frame)', (withCompare?.centre?.[0] ?? 255) < 247 || (withCompare?.centre?.[1] ?? 255) < 247, `centre: ${JSON.stringify(withCompare?.centre)} @ ${withCompare?.dims}`);
    check('export: byte-identical with compare on/off', bytesEqual(withCompare?.bytes, withoutCompare?.bytes), `${withCompare?.len} vs ${withoutCompare?.len} bytes`);
    check('export: png has content', (withCompare?.len ?? 0) > 100);

    // 9 — adjustments reach the export through the shared filter chain
    const displayBefore = await cdp.evaluate(`document.querySelector('#editor-canvas').toDataURL('image/png').length`);
    await cdp.evaluate(`window.__s.setExposure(40)`);
    const displayAfter = await cdp.evaluate(`document.querySelector('#editor-canvas').toDataURL('image/png').length`);
    const exposed = await cdp.evaluate(`window.__s.exportBytes()`);
    check('adjust: exposure changes the display', displayBefore !== displayAfter, `${displayBefore} vs ${displayAfter}`);
    check('adjust: exposure changes the export', !bytesEqual(withCompare?.bytes, exposed?.bytes) && (exposed?.len ?? 0) > 100, `${withCompare?.len} vs ${exposed?.len} bytes`);

    // 9b — undo/redo restores the exact prior layout (restore() must not re-measure the subject:
    //      the re-measurement used to shrink the frame by one probe sample after any undo/redo)
    await cdp.evaluate(`window.__s.undo()`);
    const undoneExposure = await cdp.evaluate(`window.__s.exposureOutput()`);
    const undoneFrame = await cdp.evaluate(`window.__s.frame()`);
    await cdp.evaluate(`window.__s.redo()`);
    const redoneExposure = await cdp.evaluate(`window.__s.exposureOutput()`);
    const redone = await cdp.evaluate(`window.__s.exportBytes()`);
    check('undo: reverts the adjustment', undoneExposure === '0' && !!undoneFrame, `exposure ${undoneExposure}`);
    check('undo: redo restores it exactly (byte-identical export)', redoneExposure === '+40' && bytesEqual(exposed?.bytes, redone?.bytes), `${exposed?.len} vs ${redone?.len} bytes`);

    // 10 — projects: save, survive a reload, reopen, and reproduce the export byte-for-byte
    const savedStatus = await cdp.evaluate(`window.__s.saveProject('smoke-project')`);
    check('project: saved', /Saved/.test(savedStatus ?? ''), savedStatus);
    const rowsAfterSave = await cdp.evaluate(`window.__s.projectRows()`);
    check('project: listed with open/delete', rowsAfterSave.length === 1 && rowsAfterSave[0].name === 'smoke-project' && rowsAfterSave[0].hasOpen && rowsAfterSave[0].hasDelete, JSON.stringify(rowsAfterSave));
    await prep();
    const rowsAfterReload = await cdp.evaluate(`window.__s.projectRows()`);
    check('project: survives a reload', rowsAfterReload.length === 1 && rowsAfterReload[0].name === 'smoke-project', JSON.stringify(rowsAfterReload));
    const reopenedState = await cdp.evaluate(`window.__s.openProject(0)`);
    check('project: reopen restores photo, look and scene', reopenedState.title === 'smoke-photo.png' && !!reopenedState.frame && reopenedState.exposure === '+40', JSON.stringify(reopenedState));
    const reopened = await cdp.evaluate(`window.__s.exportBytes()`);
    check('project: export byte-identical after reopen', bytesEqual(exposed?.bytes, reopened?.bytes), `${exposed?.len} vs ${reopened?.len} bytes`);

    // 10b — the saved undo history travels with the project: undo after a reopen reverts the look,
    //       redo restores it byte-for-byte
    await cdp.evaluate(`window.__s.undo()`);
    const reopenedUndoExposure = await cdp.evaluate(`window.__s.exposureOutput()`);
    const reopenedUndoFrame = await cdp.evaluate(`window.__s.frame()`);
    await cdp.evaluate(`window.__s.redo()`);
    const reopenedRedo = await cdp.evaluate(`window.__s.exportBytes()`);
    check('project: undo works after reopen', reopenedUndoExposure === '0' && !!reopenedUndoFrame, `exposure ${reopenedUndoExposure}`);
    check('project: redo after reopen is byte-identical', bytesEqual(reopened?.bytes, reopenedRedo?.bytes), `${reopened?.len} vs ${reopenedRedo?.len} bytes`);

    // 11 — templates: save the current look, apply it to a different photo, offer it to the queue
    const templateSaved = await cdp.evaluate(`window.__s.saveTemplate('smoke-look')`);
    check('template: saved', /Saved template/.test(templateSaved ?? ''), templateSaved);
    const templateRows = await cdp.evaluate(`window.__s.templateRows()`);
    check('template: listed with apply/delete', templateRows.length === 1 && templateRows[0].name === 'smoke-look' && templateRows[0].hasApply && templateRows[0].hasDelete, JSON.stringify(templateRows));
    const applied = await cdp.evaluate(`window.__s.applyTemplateToFreshPhoto(0, 48)`);
    check('template: applies to another photo', applied.title === 'fresh-48.png' && !!applied.frame && applied.exposure === '+40', JSON.stringify(applied));
    const batchOption = await cdp.evaluate(`window.__s.templateBatchOption()`);
    check('template: appears in the batch preset list', typeof batchOption === 'string' && batchOption.startsWith('template:'), String(batchOption));

    // 12 — the queue itself survives reloads, keeps outcomes, and failed rows can retry
    const added = await cdp.evaluate(`window.__s.addQueuePhotos()`);
    check('queue: good and broken photos added', added.names.includes('good-64.png') && added.names.includes('broken.png'), JSON.stringify(added.names));
    const runStatus = await cdp.evaluate(`window.__s.processQueue()`);
    check('queue: batch completes', /Batch complete/.test(runStatus), runStatus);
    let cards = await cdp.evaluate(`window.__s.queueCards()`);
    const good = cards.find(c => c.name === 'good-64.png');
    const broken = cards.find(c => c.name === 'broken.png');
    check('queue: good row processed', !!good?.done, good?.error ?? good?.name);
    check('queue: broken row failed with a retry button', !broken?.done && !!broken?.retry && /decode|could not/i.test(broken?.error ?? ''), JSON.stringify(broken));
    const retried = await cdp.evaluate(`window.__s.retryRow('broken.png')`);
    cards = await cdp.evaluate(`window.__s.queueCards()`);
    const brokenAfterRetry = cards.find(c => c.name === 'broken.png');
    check('queue: retry runs and reports the failure again', /broken\.png/.test(retried ?? '') && !!brokenAfterRetry?.retry, `${retried} | ${brokenAfterRetry?.error}`);
    await prep();
    const restoreState = await cdp.evaluate(`(async () => {
      for (let i = 0; i < 200; i++) {
        if (document.querySelectorAll('#queue .image-card').length >= 3) return { ok: true, status: document.querySelector('#status').textContent };
        await new Promise(r => setTimeout(r, 100));
      }
      return { ok: false, status: document.querySelector('#status').textContent, rows: window.__batch.rows().map(r => r.name), cards: [...document.querySelectorAll('#queue .image-card strong')].map(e => e.textContent) };
    })()`);
    check('queue: restored after reload', restoreState.ok, JSON.stringify(restoreState));
    const restored = await cdp.evaluate(`window.__s.queueCards()`);
    const restoredGood = restored.find(c => c.name === 'good-64.png');
    const restoredBroken = restored.find(c => c.name === 'broken.png');
    check('queue: restored after reload', restored.length >= 3 && !!restoredGood && !!restoredBroken, restored.map(c => c.name).join(','));
    check('queue: outcomes preserved on restore', !!restoredGood?.done && !!restoredGood?.download && !!restoredBroken?.retry, JSON.stringify({ good: restoredGood, broken: restoredBroken }));
    const cleared = await cdp.evaluate(`window.__s.clearQueue()`);
    check('queue: cleared', (await cdp.evaluate(`window.__s.queueCards()`)).length === 0, String(cleared));

    // 13 — Studio row round trip: switching queue rows must keep each photo's own accepted edits
    // (adjustments, scene, crop, cutout layers, undo history) and its processed row outcome, so a
    // photo's export is byte-identical after switching away and back. Runs on Quick Optimize
    // results only — no model downloads or GPU required; the real-model accept path is verified
    // separately against Edge + WebGPU.
    await cdp.evaluate(`window.__s.addNamedPhoto('roundtrip-a.png', 64, '#8e44ad')`);
    await cdp.evaluate(`window.__s.addNamedPhoto('roundtrip-b.png', 64, '#d35400')`);
    await cdp.evaluate(`window.__s.waitFor(() => document.querySelector('#editor-file').textContent === 'roundtrip-a.png', 30000)`);
    const rtStatus = await cdp.evaluate(`window.__s.processQueue()`);
    const rtRowsBefore = await cdp.evaluate(`window.__s.rowResults()`);
    check('roundtrip: quick optimize completes for both rows', /Batch complete/.test(rtStatus) && rtRowsBefore.length === 2, rtStatus);
    check('roundtrip: both rows carry processed outcomes', rtRowsBefore.length === 2 && rtRowsBefore.every(r => r.bytes > 0), JSON.stringify(rtRowsBefore));
    await cdp.evaluate(`window.__s.waitFor(() => !document.querySelector('#studio-workspace').hidden, 10000).catch(() => {})`);
    await cdp.evaluate(`window.__s.setExposure(30)`);
    const rtA1 = await cdp.evaluate(`window.__s.exportBytes()`);
    check('roundtrip: A accepted edit reaches its export', (rtA1?.len ?? 0) > 100, `${rtA1?.len} bytes`);
    const openedB = await cdp.evaluate(`window.__s.editRow('roundtrip-b.png')`);
    check('roundtrip: B opens without A\'s edits', openedB.title === 'roundtrip-b.png' && openedB.exposure === '0', JSON.stringify(openedB));
    await cdp.evaluate(`window.__s.setExposure(-40)`);
    const rtB1 = await cdp.evaluate(`window.__s.exportBytes()`);
    check('roundtrip: B accepted edit reaches its export', (rtB1?.len ?? 0) > 100 && !bytesEqual(rtA1?.bytes, rtB1?.bytes), `${rtB1?.len} bytes`);
    const backToA = await cdp.evaluate(`window.__s.editRow('roundtrip-a.png')`);
    check('roundtrip: A restores its own accepted edit', backToA.title === 'roundtrip-a.png' && backToA.exposure === '+30', JSON.stringify(backToA));
    const rtA2 = await cdp.evaluate(`window.__s.exportBytes()`);
    check('roundtrip: A export byte-identical after switching away and back', bytesEqual(rtA1?.bytes, rtA2?.bytes), `${rtA1?.len} vs ${rtA2?.len} bytes`);
    const backToB = await cdp.evaluate(`window.__s.editRow('roundtrip-b.png')`);
    check('roundtrip: B restores its own accepted edit', backToB.title === 'roundtrip-b.png' && backToB.exposure === '-40', JSON.stringify(backToB));
    const rtB2 = await cdp.evaluate(`window.__s.exportBytes()`);
    check('roundtrip: B export byte-identical after switching away and back', bytesEqual(rtB1?.bytes, rtB2?.bytes), `${rtB1?.len} vs ${rtB2?.len} bytes`);
    const rtRowsAfter = await cdp.evaluate(`window.__s.rowResults()`);
    check('roundtrip: processed row outcomes unchanged by the switches', JSON.stringify(rtRowsBefore) === JSON.stringify(rtRowsAfter), JSON.stringify(rtRowsAfter));
    await cdp.evaluate(`window.__s.clearQueue()`);

    // 14 — queue-row Cleanup: the accepted MI-GAN preview must survive Accept → download → row switch.
    // Runs the real Accept-to-download path with a deterministic inpaint stub and a seeded matte, so no
    // model download is needed and every comparison is exact (lossless PNG throughout).
    await cdp.evaluate(`window.__s.selectPreset('transparent')`);
    await cdp.evaluate(`window.__s.setLosslessRecipe()`);
    await cdp.evaluate(`window.__s.addNamedPhoto('cleanup-a.png', 96, '#c0392b')`);
    await cdp.evaluate(`window.__s.addNamedPhoto('cleanup-b.png', 96, '#2980b9')`);
    const seedA = await cdp.evaluate(`window.__batch.seedResult(0)`);
    const seedB = await cdp.evaluate(`window.__batch.seedResult(1)`);
    check('cleanup: rows seeded with cutout outcomes', String(seedA).includes('seeded cleanup-a.png at 96x96') && String(seedB).includes('seeded cleanup-b.png at 96x96'), `${seedA} | ${seedB}`);
    const dlDir = path.join(profile, 'downloads');
    mkdirSync(dlDir, { recursive: true });
    let downloadInterception = false;
    try {
      const browserWs = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
      const browser = await CDP.connect(browserWs);
      await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir, eventsEnabled: true });
      downloadInterception = true;
    } catch (error) {
      check('cleanup: download interception ready', false, String(error));
    }
    const downloadRowTo = async (index) => {
      for (const f of readdirSync(dlDir)) rmSync(path.join(dlDir, f));
      const beforeFiles = new Set(readdirSync(dlDir));
      await cdp.evaluate(`window.__s.clickDownload(${index})`);
      for (let i = 0; i < 100; i++) {
        const fresh = readdirSync(dlDir).filter((f) => !beforeFiles.has(f));
        if (fresh.length) { await sleep(400); return path.join(dlDir, fresh[0]); }
        await sleep(200);
      }
      return null;
    };
    const beforePath = await downloadRowTo(0);
    const beforeBytes = beforePath && existsSync(beforePath) ? [...readFileSync(beforePath)] : null;
    check('cleanup: before-download landed', !!beforeBytes && beforeBytes.length > 100, beforePath ?? 'no file');
    await cdp.evaluate(`window.__s.installInpaintStub([17, 180, 90])`);
    await cdp.evaluate(`window.__s.clickAi(0, 'cleanup')`);
    await sleep(600);
    await cdp.evaluate(`window.__s.paintThumb(0, 0.5, 0.5)`);
    await cdp.evaluate(`window.__s.paintThumb(0, 0.42, 0.44)`);
    await cdp.evaluate(`window.__s.clickAi(0, 'ai-run')`);
    const previewStatus = await cdp.evaluate(`(async () => { try { return await window.__s.waitFor(() => /Preview ready|Click Accept to keep/.test((window.__s.toolStatus(0) || '')) ? window.__s.toolStatus(0) : null, 15000, 100); } catch { return { timeout: true, status: window.__s.toolStatus(0), global: document.querySelector('#status').textContent, rows: window.__batch.rows().map(r => ({ name: r.name, bytes: r.result?.bytes })), hooks: typeof window.__studioHooks }; } })()`);
    check('cleanup: preview ready from the stub', typeof previewStatus === 'string' && /Click Accept to keep/.test(String(previewStatus)), String(previewStatus));
    const beforeInPage = await cdp.evaluate(`window.__batch.file(0)`);
    const beforeInPageBytes = beforeInPage ? Buffer.from(beforeInPage.base64, 'base64') : null;
    check('cleanup: downloaded file matches the row result', !!beforeInPageBytes && beforeInPageBytes.equals(Buffer.from(beforeBytes ?? [])), `${beforeInPageBytes?.length ?? 0} vs ${beforeBytes?.length} bytes`);
    await cdp.evaluate(`window.__s.clickAi(0, 'ai-accept')`);
    const cleanupApplied = await cdp.evaluate(`(async () => { try { return await window.__s.waitFor(() => window.__batch.rows()[0].result.bytes !== ${beforeInPageBytes?.length ?? 0} ? 'result changed' : null, 30000, 100); } catch { return { timeout: true, status: document.querySelector('#status').textContent }; } })()`);
    const afterBytes = await cdp.evaluate(`window.__batch.file(0)`);
    const afterResultBytes = afterBytes ? Buffer.from(afterBytes.base64, 'base64') : null;
    check('cleanup: accept changes the result', typeof cleanupApplied === 'string' && !!afterResultBytes && !afterResultBytes.equals(beforeInPageBytes ?? Buffer.alloc(0)), `${typeof cleanupApplied === 'string' ? cleanupApplied : JSON.stringify(cleanupApplied)} | ${beforeInPageBytes?.length ?? 0} -> ${afterResultBytes?.length ?? 0} bytes`);
    const afterPath = await downloadRowTo(0);
    const downloadedAfter = afterPath && existsSync(afterPath) ? readFileSync(afterPath) : null;
    check('cleanup: downloaded result keeps the cleanup', !!downloadedAfter && afterResultBytes !== null && downloadedAfter.equals(afterResultBytes), `${afterPath} — ${downloadedAfter?.length ?? 0} bytes`);
    // Lossless pixel comparison: only the painted mask may differ, and only to the stub's fill colour.
    const cmp = await cdp.evaluate(`(async () => {
      const last = window.__s.lastInpaint();
      const before = await window.__s.decodePixels(${JSON.stringify([...(beforeBytes ?? [])])});
      const after = await window.__s.decodePixels(${JSON.stringify([...(afterResultBytes ?? [])])});
      if (before.width !== last.width || after.height !== last.height) return { error: 'size mismatch', before: before.width + 'x' + before.height, after: after.width + 'x' + after.height, mask: last.width + 'x' + last.height };
      return window.__s.compareCleanup(before, after, last.mask, last.width, last.height, [17, 180, 90]);
    })()`);
    check('cleanup: only painted pixels changed, to the fill colour', cmp && cmp.outsideMismatch === 0 && cmp.wrongFill === 0 && cmp.alphaMismatch === 0 && cmp.changedInside > 0, JSON.stringify(cmp));

    // The accepted cleanup must survive a row switch and re-download, repeated cleanups must chain from
    // the accepted result, and Reject must preserve the last accepted output.
    const afterSwitch = await downloadRowTo(0);
    const afterSwitchBytes = afterSwitch && existsSync(afterSwitch) ? readFileSync(afterSwitch) : null;
    check('cleanup: re-download matches (pre-switch baseline)', !!afterSwitchBytes && afterResultBytes !== null && afterSwitchBytes.equals(afterResultBytes), `${afterSwitch} — ${afterSwitchBytes?.length ?? 0} bytes`);
    await cdp.evaluate(`window.__s.editRow('cleanup-b.png')`);
    await cdp.evaluate(`window.__s.editRow('cleanup-a.png')`);
    const afterSwitchBack = await downloadRowTo(0);
    const afterSwitchBackBytes = afterSwitchBack && existsSync(afterSwitchBack) ? readFileSync(afterSwitchBack) : null;
    check('cleanup: download byte-identical after a row switch', !!afterSwitchBackBytes && afterResultBytes !== null && afterSwitchBackBytes.equals(afterResultBytes), `${afterSwitchBack} — ${afterSwitchBackBytes?.length ?? 0} bytes`);
    const bytesBeforeSecond = afterResultBytes;
    await cdp.evaluate(`window.__s.clickAi(0, 'cleanup')`);
    await sleep(600);
    await cdp.evaluate(`window.__s.paintThumb(0, 0.28, 0.72)`);
    await cdp.evaluate(`window.__s.clickAi(0, 'ai-run')`);
    const secondReady = await cdp.evaluate(`(async () => { try { return await window.__s.waitFor(() => /Preview ready|Click Accept to keep/.test((window.__s.toolStatus(0) || '')) ? window.__s.toolStatus(0) : null, 15000, 100); } catch { return { timeout: true, status: window.__s.toolStatus(0) }; } })()`);
    const chain = await cdp.evaluate(`(async () => {
      const history = window.__studioHooks?.history ?? [];
      if (history.length < 2) return { error: 'expected two recorded inpaint runs', runs: history.length };
      const first = history[0], second = history[1];
      // Every pixel the first cleanup painted must already carry the fill colour in the second run's
      // input — i.e. the second cleanup starts from the accepted result, not the original photo.
      let stale = 0, carried = 0;
      for (let i = 0; i < first.mask.length; i++) {
        if (first.mask[i] !== 1) continue;
        carried++;
        if (second.rgba[i * 4] !== 17 || second.rgba[i * 4 + 1] !== 180 || second.rgba[i * 4 + 2] !== 90) stale++;
      }
      return { carried, stale };
    })()`);
    check('cleanup: repeat runs on the accepted result', typeof secondReady === 'string' && chain && chain.carried > 0 && chain.stale === 0, JSON.stringify({ chain, secondReady }));
    await cdp.evaluate(`window.__s.clickAi(0, 'ai-reject')`);
    await sleep(800);
    const afterReject = await cdp.evaluate(`window.__batch.file(0)`);
    const afterRejectBytes = afterReject ? Buffer.from(afterReject.base64, 'base64') : null;
    check('cleanup: reject preserves the accepted output', !!afterRejectBytes && afterRejectBytes.equals(bytesBeforeSecond ?? Buffer.alloc(0)), `${afterRejectBytes?.length ?? 0} bytes`);
    await cdp.evaluate(`window.__s.clearQueue()`);

    // 10 — console
    check('console: no errors across the whole run', cdp.consoleErrors.length === 0, cdp.consoleErrors.slice(0, 3).join(' | '));

    const failed = results.filter(r => !r.ok);
    console.log(`\nSmoke: ${results.length - failed.length}/${results.length} checks passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    cdp.close();
    chrome.kill();
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
    process.exit(failed.length ? 1 : 0);
  } catch (error) {
    console.error(error);
    try { cdp?.close(); } catch {}
    chrome.kill();
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
    process.exit(1);
  }
}

main();
