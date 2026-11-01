/**
 * Batch Studio presets: the built-in starting points Quick Optimize can apply across a whole queue, plus
 * the adapter that turns the open Photo Studio photo's settings into a preset. Pure data mapping only —
 * the cutout/layout/encode pipeline lives in ./run.ts.
 */
import type { RemovalMode } from '../ai/planner';
import type { EdgeCleanup } from '../bgremove';
import { clampScene, defaultScene, gradientStops, SCENE_PRESETS, type ScenePreset, type SceneSettings } from '../editor/scene';
import { defaultAdjustments, type Adjustments, type Backdrop, type StudioLook } from '../editor/looks';
import type { StoredTemplate } from '../editor/templates';
import type { OutputFormat } from '../engine/types';

/** Export recipe a preset can carry; when set it overrides the shared export settings. */
export type PresetRecipe = { format: OutputFormat; quality: number; maxEdge: number; background?: string };

export type BatchPreset = {
  id: string;
  label: string;
  /** Run AI background removal on every photo before layout. */
  cutout: boolean;
  mode: RemovalMode;
  cleanup: EdgeCleanup;
  refine: boolean;
  scene: SceneSettings;
  backdrop: Backdrop;
  adjustments: Adjustments;
  /** Bundled export settings; absent presets use whatever the operator picked above. */
  recipe?: PresetRecipe;
  /** Live element for an uploaded backdrop captured from the Studio session; never serialized. */
  backdropImage?: HTMLImageElement;
};

// Consolidated marketplace presets: one preset per distinct (aspect, maxEdge) spec. Each covers multiple
// marketplaces that share the same published image requirements (see comments). Background is solid white
// (RGB 255,255,255) for all, matching the most common marketplace requirement.
export type BuiltInPresetId = 'marketplace' | 'social' | 'banner' | 'catalog' | 'transparent' | 'white-square-2200' | 'white-square-2k' | 'white-square-2000' | 'white-square-1.6k' | 'white-square-1.5k' | 'white-square-1.2k' | 'white-square-1k' | 'white-square-1k-fb' | 'white-square-1k-sm' | 'white-square-800' | 'white-square-600' | 'portrait-4-5' | 'landscape-4-3-1.2k' | 'landscape-4-3-1.6k' | 'landscape-4-3-1k' | 'pinterest-2-3' | 'transparent-max';

const fromScenePreset = (id: ScenePreset): BatchPreset => {
  const source = SCENE_PRESETS[id];
  return {
    id,
    label: source.label,
    cutout: true,
    mode: 'auto',
    cleanup: 'crisp',
    refine: true,
    scene: clampScene(source.scene),
    backdrop: source.backdrop.kind === 'color'
      ? { kind: 'color', color: source.backdrop.color }
      : { kind: 'gradient', stops: gradientStops(source.backdrop.preset), angle: 90 },
    adjustments: defaultAdjustments(),
  };
};

/** The scene presets mirror the editor's one-click buttons; Transparent PNG skips the frame entirely. */
export const BATCH_PRESETS: Record<BuiltInPresetId, BatchPreset> = {
  marketplace: fromScenePreset('marketplace'),
  social: fromScenePreset('social'),
  banner: fromScenePreset('banner'),
  catalog: fromScenePreset('catalog'),
  transparent: {
    id: 'transparent',
    label: 'Transparent PNG',
    cutout: true,
    mode: 'auto',
    cleanup: 'crisp',
    refine: true,
    scene: defaultScene(),
    backdrop: { kind: 'none' },
    adjustments: defaultAdjustments(),
  },
  // Consolidated marketplace presets: one preset per distinct (aspect, maxEdge) spec, covering all
  // marketplaces that share that spec. Background is solid white. Rules documented per marketplace:
  // Walmart — pure white RGB(255,255,255), 2200×2200 recommended (Walmart Marketplace "Item image guidelines").
  'white-square-2200': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-2200',
    label: 'White square 2.2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2200 },
  },
  // Amazon (2000+ recommended, pure white, ~85% fill), Shopify (2048×2048), Etsy (≥2000px),
  // Google Shopping (up to 6400px, square recommended), Ruby Lane (optimal 2048×2048).
  'white-square-2k': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-2k',
    label: 'White square 2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2048 },
  },
  // Faire — no published pixel spec; 2000px default.
  'white-square-2000': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-2000',
    label: 'White square 2K (Faire)',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2000 },
  },
  // eBay (500px min, ~1600 recommended), Temu (min 800, recommended 1600 longest side, white bg).
  'white-square-1.6k': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1.6k',
    label: 'White square 1.6K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1600 },
  },
  // Target (1500×1500 min), Best Buy Marketplace (no published spec), Squarespace (1500–2500).
  'white-square-1.5k': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1.5k',
    label: 'White square 1.5K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1500 },
  },
  // Poshmark, Mercari, Grailed, GOAT, AliExpress (800–1000+), StockX, Kashew, Vestiaire,
  // Back Market, Reebelo, Newegg — 1200px default (no single shared published spec).
  'white-square-1.2k': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1.2k',
    label: 'White square 1.2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  // Instagram Shopping (1080×1080), SHEIN (square 900–2200), Whatnot (1080×1080), Palmstreet (listing unspecified),
  // Meta Shops (same as IG/FB).
  'white-square-1k': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1k',
    label: 'White square 1K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  // Facebook Marketplace (min 1024), OfferUp (no fixed spec, ≤5MB).
  'white-square-1k-fb': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1k-fb',
    label: 'White square 1K (FB/OfferUp)',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1024 },
  },
  // Wayfair (1000×1000 min), AbeBooks (no spec), WooCommerce (800+), Wix (no spec).
  'white-square-1k-sm': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-1k-sm',
    label: 'White square 1K (small)',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  // TikTok Shop (800×800 min), Alibaba (800×800 min).
  'white-square-800': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-800',
    label: 'White square 800',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 800 },
  },
  // Discogs — square, min 150px, displayed at 600×600, max 4MB/10MB.
  'white-square-600': {
    ...fromScenePreset('marketplace'),
    id: 'white-square-600',
    label: 'White square 600 (Discogs)',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 600 },
  },
  // Depop, Vinted — 4:5 portrait, 1350×1687px.
  'portrait-4-5': {
    ...fromScenePreset('marketplace'),
    id: 'portrait-4-5',
    label: 'Portrait 4:5',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:5' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1350 },
  },
  // The RealReal, Chairish — 4:3, 1200px (Chairish 575–2000).
  'landscape-4-3-1.2k': {
    ...fromScenePreset('marketplace'),
    id: 'landscape-4-3-1.2k',
    label: 'Landscape 4:3 1.2K',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  // Bonanza — largest display 1600×1200 (4MB cap).
  'landscape-4-3-1.6k': {
    ...fromScenePreset('marketplace'),
    id: 'landscape-4-3-1.6k',
    label: 'Landscape 4:3 1.6K',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1600 },
  },
  // Craigslist — auto-resizes to 600×450 if larger, max 2000×2000.
  'landscape-4-3-1k': {
    ...fromScenePreset('marketplace'),
    id: 'landscape-4-3-1k',
    label: 'Landscape 4:3 1K',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1024 },
  },
  // Pinterest — 2:3 aspect ratio recommended (1000×1500 min), lifestyle images allowed.
  'pinterest-2-3': {
    ...fromScenePreset('marketplace'),
    id: 'pinterest-2-3',
    label: 'Pinterest 2:3',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '2:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1500 },
  },
  'transparent-max': {
    id: 'transparent-max',
    label: 'Transparent PNG · Max',
    cutout: true,
    mode: 'quality',
    cleanup: 'balanced',
    refine: true,
    scene: defaultScene(),
    backdrop: { kind: 'none' },
    adjustments: defaultAdjustments(),
    recipe: { format: 'png', quality: 1, maxEdge: 2048 },
  },
};

export function builtInPreset(id: string): BatchPreset | undefined {
  return  Object.hasOwn(BATCH_PRESETS, id) ? BATCH_PRESETS[id as BuiltInPresetId] : undefined;
}

/** Turns the open Studio photo's frame, backdrop, shadow, light settings and cutout choice into a preset. */
export function presetFromLook(look: StudioLook, label = 'My Studio setup'): BatchPreset {
  return {
    id: 'current',
    label,
    cutout: true,
    mode: look.cutout.mode,
    cleanup: look.cutout.cleanup,
    refine: look.cutout.refine,
    scene: clampScene(look.scene),
    backdrop: structuredClone(look.backdrop),
    adjustments: { ...look.adjustments },
    backdropImage: look.backdropImage,
  };
}

/**
 * A saved template as a batch preset. The backdrop of an image template must be given a fresh object URL
 * by the caller (the saved one is dead after a reload) so the batch runner can decode it.
 */
export function templateToPreset(template: StoredTemplate): BatchPreset {
  const data = template.data;
  return {
    id: 'template',
    label: template.name,
    cutout: true,
    mode: data.cutout.mode as RemovalMode,
    cleanup: data.cutout.cleanup as EdgeCleanup,
    refine: data.cutout.refine,
    scene: clampScene(structuredClone(data.scene)),
    backdrop: structuredClone(data.backdrop),
    adjustments: { ...data.adjustments },
  };
}

/** Fingerprint of the cutout settings that produce a matte. A stored matte can be reused only when this
 *  matches (and the row guarantees it is the same photo). Size is included so a wrong-size reuse fails
 *  closed rather than corrupting pixels. */
export function cutoutKey(preset: BatchPreset, width: number, height: number): string {
  return `${preset.mode}:${preset.cleanup}:${preset.refine ? 1 : 0}:${width}x${height}`;
}

const backdropLabel = (backdrop: Backdrop) =>
  backdrop.kind === 'color' ? 'solid backdrop' : backdrop.kind === 'gradient' ? 'gradient backdrop' : backdrop.kind === 'image' ? 'image backdrop' : 'no backdrop';

const cutoutLabel = (preset: BatchPreset) =>
  preset.mode === 'quality' ? 'Quality 1024 cutout with balanced edges' : preset.mode === 'fast' ? 'Fast 512 cutout' : 'cutout';

const recipeLabel = (recipe: PresetRecipe) =>
  `${recipe.format.toUpperCase()} · ${Math.round(recipe.quality * 100)}% · ${recipe.maxEdge >= 1024 && recipe.maxEdge % 1024 === 0 ? `${recipe.maxEdge / 1024}K` : `${recipe.maxEdge}px`}`;

export function presetDescription(preset: BatchPreset | undefined): string {
  if (!preset) return 'Optional: cut each photo out, place it on a backdrop, and export with the settings above. Runs on this device.';
  if (preset.recipe) {
    const frame = preset.backdrop.kind === 'none'
      ? 'keeps each photo at its own size'
      : `${preset.scene.aspect} frame, ${backdropLabel(preset.backdrop)}, ${preset.scene.shadow.style === 'none' ? 'no shadow' : `${preset.scene.shadow.style} shadow`}`;
    return `${preset.label}: ${cutoutLabel(preset)}, ${frame}. Exports ${recipeLabel(preset.recipe)} — this preset overrides the export settings above.`;
  }
  if (preset.backdrop.kind === 'none') return `${preset.label}: removes the background and keeps each photo at its own size, with transparency preserved where the format allows.`;
  const shadow = preset.scene.shadow.style === 'none' ? 'no shadow' : `${preset.scene.shadow.style} shadow`;
  return `${preset.label}: cutout, ${preset.scene.aspect} frame, ${backdropLabel(preset.backdrop)}, ${shadow}. Exports with the settings above.`;
}
