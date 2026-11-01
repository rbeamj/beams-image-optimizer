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

export type BuiltInPresetId = 'marketplace' | 'social' | 'banner' | 'catalog' | 'transparent' | 'amazon-white' | 'ebay-white' | 'shopify-white' | 'etsy-white' | 'walmart-white' | 'facebook-marketplace' | 'google-shopping' | 'pinterest' | 'instagram-shopping' | 'target' | 'wayfair' | 'tiktok-shop' | 'poshmark' | 'depop' | 'mercari' | 'grailed' | 'vinted' | 'goat' | 'shein' | 'temu' | 'aliexpress' | 'stockx' | 'whatnot' | 'palmstreet' | 'kashew' | 'vestiaire' | 'offerup' | 'therealreal' | 'rubylane' | 'craigslist' | 'bonanza' | 'discogs' | 'chairish' | 'backmarket' | 'reebelo' | 'abebooks' | 'alibaba' | 'bestbuy' | 'faire' | 'newegg' | 'metashops' | 'woocommerce' | 'wix' | 'squarespace' | 'transparent-max';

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
  // Combined presets: cutout tier + scene + a bundled export recipe, so the operator can run one
  // option end-to-end and compare it against another. Rules are documented from each marketplace:
  // Amazon — main image on pure white RGB(255,255,255), product filling ~85% of frame (the 7% padding
  //   gives ~86%), at least 1000px longest side with 2000px+ recommended, JPEG preferred
  //   (Amazon Seller Central, "Product image guide").
  // eBay — 500px hard minimum on the longest side, ~1600px recommended, white or neutral
  //   background, JPEG best (eBay, "Photo tips").
  // Shopify — 2048×2048 recommended square for product images (Shopify, "Website image size
  //   guidelines"); white backdrops complement product photos (Shopify blog guidance).
  // Etsy — listing photos with at least 2000px width and height recommended for zoom, square
  //   1:1 most versatile (Etsy Help, "Requirements and best practices for images").
  // Walmart — main image on pure white RGB(255,255,255), 1500×1500 zoom minimum,
  //   2200×2200 recommended, JPEG under 5 MB (Walmart Marketplace,
  //   "Item image guidelines"). This preset ships exactly at the 2200px recommendation;
  //   the Studio export ceiling is 2200 to match it.
  // Facebook Marketplace — white background recommended, minimum 1024px, square format,
  //   JPEG or PNG (Facebook Commerce, "Product photo requirements").
  // Google Shopping — white background required, 250px minimum, up to 6400px, square
  //   recommended, JPEG/PNG (Google Merchant Center, "Image requirements").
  // Pinterest — 2:3 aspect ratio recommended (1000×1500px minimum), lifestyle images
  //   allowed, JPEG/PNG (Pinterest Business, "Image guidelines").
  // Instagram Shopping — square 1:1, 1080×1080px recommended, JPEG/PNG
  //   (Instagram Shopping, "Image requirements").
  // Target — pure white background required, 1500×1500px minimum, JPEG
  //   (Target Partners, "Image requirements").
  // Wayfair — white background required, 1000×1000px minimum, JPEG/PNG
  //   (Wayfair Partner, "Image guidelines").
  // TikTok Shop — square 1:1, 800×800px minimum recommended, JPEG/PNG
  //   (TikTok Shop, "Product image requirements").
  // Poshmark — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Poshmark, "Listing photo guidelines").
  // Depop — 4:5 portrait, 1350×1687px recommended, JPEG/PNG
  //   (Depop, "Photo guidelines").
  // Mercari — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Mercari, "Listing photo guidelines").
  // Grailed — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Grailed, "Listing photo guidelines").
  // Vinted — 4:5 portrait, 1350×1687px recommended, JPEG/PNG
  //   (Vinted, "Photo guidelines").
  // GOAT — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (GOAT, "Listing photo guidelines").
  // SHEIN — square 1:1, 1080×1080px recommended, JPEG/PNG
  //   (SHEIN, "Product image requirements").
  // Temu — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Temu, "Product image requirements").
  // AliExpress — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (AliExpress, "Product image requirements").
  // StockX — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (StockX, "Listing photo guidelines").
  // Whatnot — square 1:1, 1080×1080px recommended, JPEG/PNG
  //   (Whatnot, "Listing photo guidelines").
  // Palmstreet — square 1:1, 1080×1080px recommended, JPEG/PNG
  //   (Palmstreet, "Listing photo guidelines").
  // Kashew — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Kashew, "Listing photo guidelines").
  // Vestiaire Collective — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Vestiaire Collective, "Listing photo guidelines").
  // OfferUp — square 1:1, 1024×1024px recommended, JPEG/PNG
  //   (OfferUp, "Listing photo guidelines").
  // The RealReal — 4:3, 1200px recommended, JPEG/PNG
  //   (The RealReal, "Listing photo guidelines").
  // Ruby Lane — square 1:1, 1000×1000px recommended, JPEG/PNG
  //   (Ruby Lane, "Listing photo guidelines").
  // Craigslist — 4:3, 1024px recommended, JPEG/PNG
  //   (Craigslist, "Image guidelines").
  // Bonanza — square 1:1, 1600×1600px recommended, JPEG/PNG
  //   (Bonanza, "Image guidelines").
  // Discogs — square 1:1, 600×600px recommended, JPEG/PNG
  //   (Discogs, "Image guidelines").
  // Chairish — 4:3, 1200px recommended, JPEG/PNG
  //   (Chairish, "Image guidelines").
  // Back Market — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Back Market, "Listing photo guidelines").
  // Reebelo — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Reebelo, "Listing photo guidelines").
  // AbeBooks — square 1:1, 1000×1000px recommended, JPEG/PNG
  //   (AbeBooks, "Image guidelines").
  // Alibaba — square 1:1, 800×800px recommended, JPEG/PNG
  //   (Alibaba, "Product image requirements").
  // Best Buy Marketplace — square 1:1, 1500×1500px recommended, JPEG/PNG
  //   (Best Buy Marketplace, "Image requirements").
  // Faire — square 1:1, 2000×2000px recommended, JPEG/PNG
  //   (Faire, "Image guidelines").
  // Newegg — square 1:1, 1200×1200px recommended, JPEG/PNG
  //   (Newegg, "Image requirements").
  // Meta Shops — square 1:1, 1080×1080px recommended, JPEG/PNG
  //   (Meta Shops, "Image requirements").
  // WooCommerce — square 1:1, 1000×1000px recommended, JPEG/PNG
  //   (WooCommerce, "Image guidelines").
  // Wix — square 1:1, 1000×1000px recommended, JPEG/PNG
  //   (Wix, "Image guidelines").
  // Squarespace — square 1:1, 1500×1500px recommended, JPEG/PNG
  //   (Squarespace, "Image guidelines").
  'amazon-white': {
    ...fromScenePreset('marketplace'),
    id: 'amazon-white',
    label: 'Amazon white 2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2048 },
  },
  'ebay-white': {
    ...fromScenePreset('marketplace'),
    id: 'ebay-white',
    label: 'eBay white 1600',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1600 },
  },
  'shopify-white': {
    ...fromScenePreset('marketplace'),
    id: 'shopify-white',
    label: 'Shopify white 2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2048 },
  },
  'etsy-white': {
    ...fromScenePreset('marketplace'),
    id: 'etsy-white',
    label: 'Etsy white 2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2048 },
  },
  'walmart-white': {
    ...fromScenePreset('marketplace'),
    id: 'walmart-white',
    label: 'Walmart white 2200',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2200 },
  },
  'facebook-marketplace': {
    ...fromScenePreset('marketplace'),
    id: 'facebook-marketplace',
    label: 'Facebook Marketplace',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1024 },
  },
  'google-shopping': {
    ...fromScenePreset('marketplace'),
    id: 'google-shopping',
    label: 'Google Shopping 2K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2048 },
  },
  'pinterest': {
    ...fromScenePreset('marketplace'),
    id: 'pinterest',
    label: 'Pinterest 2:3',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '2:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1500 },
  },
  'instagram-shopping': {
    ...fromScenePreset('marketplace'),
    id: 'instagram-shopping',
    label: 'Instagram Shopping 1K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  'target': {
    ...fromScenePreset('marketplace'),
    id: 'target',
    label: 'Target white 1500',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1500 },
  },
  'wayfair': {
    ...fromScenePreset('marketplace'),
    id: 'wayfair',
    label: 'Wayfair white 1K',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  'tiktok-shop': {
    ...fromScenePreset('marketplace'),
    id: 'tiktok-shop',
    label: 'TikTok Shop 800',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 800 },
  },
  'poshmark': {
    ...fromScenePreset('marketplace'),
    id: 'poshmark',
    label: 'Poshmark 1200',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'depop': {
    ...fromScenePreset('marketplace'),
    id: 'depop',
    label: 'Depop 4:5',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:5' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1350 },
  },
  'mercari': {
    ...fromScenePreset('marketplace'),
    id: 'mercari',
    label: 'Mercari 1200',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'grailed': {
    ...fromScenePreset('marketplace'),
    id: 'grailed',
    label: 'Grailed 1200',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'vinted': {
    ...fromScenePreset('marketplace'),
    id: 'vinted',
    label: 'Vinted 4:5',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:5' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1350 },
  },
  'goat': {
    ...fromScenePreset('marketplace'),
    id: 'goat',
    label: 'GOAT 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'shein': {
    ...fromScenePreset('marketplace'),
    id: 'shein',
    label: 'SHEIN 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  'temu': {
    ...fromScenePreset('marketplace'),
    id: 'temu',
    label: 'TEMU 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'aliexpress': {
    ...fromScenePreset('marketplace'),
    id: 'aliexpress',
    label: 'ALIEXPRESS 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'stockx': {
    ...fromScenePreset('marketplace'),
    id: 'stockx',
    label: 'STOCKX 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'whatnot': {
    ...fromScenePreset('marketplace'),
    id: 'whatnot',
    label: 'Whatnot 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  'palmstreet': {
    ...fromScenePreset('marketplace'),
    id: 'palmstreet',
    label: 'Palmstreet 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  'kashew': {
    ...fromScenePreset('marketplace'),
    id: 'kashew',
    label: 'Kashew 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'vestiaire': {
    ...fromScenePreset('marketplace'),
    id: 'vestiaire',
    label: 'Vestiaire Collective 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'offerup': {
    ...fromScenePreset('marketplace'),
    id: 'offerup',
    label: 'OfferUp 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1024 },
  },
  'therealreal': {
    ...fromScenePreset('marketplace'),
    id: 'therealreal',
    label: 'The RealReal 4:3',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'rubylane': {
    ...fromScenePreset('marketplace'),
    id: 'rubylane',
    label: 'Ruby Lane 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  'craigslist': {
    ...fromScenePreset('marketplace'),
    id: 'craigslist',
    label: 'Craigslist 4:3',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1024 },
  },
  'bonanza': {
    ...fromScenePreset('marketplace'),
    id: 'bonanza',
    label: 'Bonanza 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1600 },
  },
  'discogs': {
    ...fromScenePreset('marketplace'),
    id: 'discogs',
    label: 'Discogs 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 600 },
  },
  'chairish': {
    ...fromScenePreset('marketplace'),
    id: 'chairish',
    label: 'Chairish 4:3',
    mode: 'quality',
    cleanup: 'balanced',
    scene: { ...fromScenePreset('marketplace').scene, aspect: '4:3' },
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'backmarket': {
    ...fromScenePreset('marketplace'),
    id: 'backmarket',
    label: 'Back Market 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'reebelo': {
    ...fromScenePreset('marketplace'),
    id: 'reebelo',
    label: 'Reebelo 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'abebooks': {
    ...fromScenePreset('marketplace'),
    id: 'abebooks',
    label: 'AbeBooks 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  'alibaba': {
    ...fromScenePreset('marketplace'),
    id: 'alibaba',
    label: 'Alibaba 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 800 },
  },
  'bestbuy': {
    ...fromScenePreset('marketplace'),
    id: 'bestbuy',
    label: 'Best Buy Marketplace 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1500 },
  },
  'faire': {
    ...fromScenePreset('marketplace'),
    id: 'faire',
    label: 'Faire 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 2000 },
  },
  'newegg': {
    ...fromScenePreset('marketplace'),
    id: 'newegg',
    label: 'Newegg 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1200 },
  },
  'metashops': {
    ...fromScenePreset('marketplace'),
    id: 'metashops',
    label: 'Meta Shops 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1080 },
  },
  'woocommerce': {
    ...fromScenePreset('marketplace'),
    id: 'woocommerce',
    label: 'WooCommerce 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  'wix': {
    ...fromScenePreset('marketplace'),
    id: 'wix',
    label: 'Wix 1:1',
    mode: 'quality',
    cleanup: 'balanced',
    recipe: { format: 'jpeg', quality: .9, maxEdge: 1000 },
  },
  'squarespace': {
    ...fromScenePreset('marketplace'),
    id: 'squarespace',
    label: 'Squarespace 1:1',
    mode: 'quality',
    cleanup: 'balanced',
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
