/**
 * Visual & interaction tuning constants for selection stroke drawing,
 * the adjustable selection rectangle, and live/OCR update timing.
 * Edit these values directly to adjust visuals without touching rendering logic.
 */

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/** Stroke thickness at the trailing tail of a drawn stroke (px). */
export const STROKE_TAIL_WIDTH_PX = 4.5;

/** Stroke thickness at the bright leading head tip (px). */
export const STROKE_HEAD_WIDTH_PX = 11;

/** Trailing blue stroke color (RGB). */
export const STROKE_TAIL_COLOR_RGB: RgbColor = { r: 59, g: 130, b: 246 }; // #3b82f6

/** Leading lavender-white stroke color at the moving tip (RGB). */
export const STROKE_HEAD_COLOR_RGB: RgbColor = { r: 243, g: 232, b: 255 }; // #f3e8ff

/** Opacity at the trailing tail of the stroke (0..1). */
export const STROKE_TAIL_ALPHA = 0.62;

/** Opacity at the leading tip of the stroke (0..1). */
export const STROKE_HEAD_ALPHA = 1;

/** Number of recent stroke points that form the thick glowing head taper. */
export const STROKE_HEAD_FADE_POINTS = 18;

/** Radius of the cached radial glow sprite rendered under the moving pointer tip (px). */
export const STROKE_HEAD_GLOW_RADIUS_PX = 30;

/** Peak alpha of the head glow sprite (0..1). */
export const STROKE_HEAD_GLOW_ALPHA = 0.58;

/** Outer lavender-violet color of the moving tip glow halo (RGB). */
export const STROKE_HEAD_GLOW_COLOR_RGB: RgbColor = { r: 192, g: 132, b: 252 };

/** Subtle live dashed bounding rectangle styling while actively drawing. */
export const LIVE_BBOX_DASH_PATTERN = [5, 5] as const;
export const LIVE_BBOX_LINE_WIDTH_PX = 1;
export const LIVE_BBOX_STROKE_COLOR = 'rgba(147, 197, 253, 0.55)';

/** Final adjustable rectangle corner radius (px). */
export const RECT_CORNER_RADIUS_PX = 14;

/** Final rectangle border thickness (px) and color. */
export const RECT_BORDER_WIDTH_PX = 2.5;
export const RECT_BORDER_COLOR = 'rgba(248, 250, 252, 0.94)';

/** Final rectangle multi-layer glow (outer blue, outer lavender, faint inner). */
export const RECT_OUTER_GLOW_BLUE = 'rgba(59, 130, 246, 0.58)';
export const RECT_OUTER_GLOW_BLUE_BLUR_PX = 22;
export const RECT_OUTER_GLOW_LAVENDER = 'rgba(221, 214, 254, 0.65)';
export const RECT_OUTER_GLOW_LAVENDER_BLUR_PX = 10;
export const RECT_INNER_GLOW = 'rgba(224, 231, 255, 0.28)';
export const RECT_INNER_GLOW_BLUR_PX = 10;

/** Backdrop dim opacity outside the final selection rectangle (0..1). */
export const OUTSIDE_DIM_OPACITY = 0.44;

/** Reveal scale/fade duration when final rectangle first appears (ms). */
export const RECT_REVEAL_DURATION_MS = 150;

/** Visual diameter of each corner/edge circular handle (px). */
export const HANDLE_VISUAL_SIZE_PX = 10;

/** Pointer hit-target square size centered on each handle (px). */
export const HANDLE_HIT_SIZE_PX = 28;

/** Minimum width/height when resizing the adjustable rectangle (px). */
export const MIN_ADJUST_RECT_SIZE_PX = 24;

/** Throttle interval for live thumbnail canvas redraws while dragging (ms). */
export const LIVE_THUMBNAIL_THROTTLE_MS = 60;

/** Feature gate for optional multi-pass OCR fallback (set to false by eval:ocr judge). */
export const ENABLE_EXTRA_OCR_PASSES = false;

/** Delay before re-running OCR after releasing a handle/move in Text mode (ms). */
export const OCR_READJUST_DEBOUNCE_MS = 400;

/** Selection classifier hint gate and labels shown in Image mode. */
// Disabled for 1.0.0 because it misclassifies photos; revisit with labeled samples.
export const CLASSIFIER_HINT_ENABLED = false;
export const CLASSIFIER_HINT_TEXT = 'Looks like text';
export const CLASSIFIER_HINT_IMAGE = 'Looks like an image';
export const CLASSIFIER_HINT_MIXED = 'Looks like image + text';

/** Thresholds (CSS px) and hint shown in Image mode for very small selections. */
export const SMALL_SELECTION_MIN_WIDTH_PX = 120;
export const SMALL_SELECTION_MIN_HEIGHT_PX = 60;
export const SMALL_SELECTION_HINT_TEXT =
  'Small area. Zoom the page (Ctrl +) and select again for better text.';

/** Recommended button highlight styling driven by the selection classifier. */
export const CLASSIFIER_RECOMMENDED_BG = 'linear-gradient(135deg, #0284c7, #0ea5e9)';
export const CLASSIFIER_RECOMMENDED_BORDER = 'rgba(125, 211, 252, 0.85)';
export const CLASSIFIER_RECOMMENDED_GLOW = '0 0 14px rgba(56, 189, 248, 0.45)';

/** Text-mode word-level highlight & selection handle styling. */
export const WORD_HIGHLIGHT_CORNER_RADIUS_PX = 3;
export const WORD_SELECTED_FILL_COLOR = 'rgba(110, 170, 255, 0.35)';
export const WORD_SELECTED_STROKE_COLOR = 'rgba(147, 197, 253, 0.65)';
export const WORD_UNSELECTED_FILL_COLOR = 'rgba(148, 163, 184, 0.08)';
export const WORD_UNSELECTED_STROKE_COLOR = 'rgba(203, 213, 225, 0.32)';

/** Word confidence below this threshold gets a subtle dotted underline. */
export const WORD_LOW_CONFIDENCE_THRESHOLD = 50;
export const WORD_LOW_CONFIDENCE_UNDERLINE_COLOR = 'rgba(251, 191, 36, 0.78)';
export const WORD_LOW_CONFIDENCE_DASH_PATTERN = [2, 3] as const;

/** Start and end circular word selection handles (anchored below first/last selected word). */
export const WORD_HANDLE_RADIUS_PX = 6;
export const WORD_HANDLE_OFFSET_Y_PX = 6;
export const WORD_HANDLE_HIT_SIZE_PX = 28;
export const WORD_HANDLE_FILL_COLOR = '#ffffff';
export const WORD_HANDLE_STROKE_COLOR = 'rgba(37, 99, 235, 0.9)';
export const WORD_HANDLE_GLOW_COLOR = 'rgba(96, 165, 250, 0.75)';
export const WORD_HANDLE_GLOW_BLUR_PX = 10;

/** Movable & collapsible result panel geometry constants. */
export const PANEL_MIN_VISIBLE_HEADER_PX = 48;
export const PANEL_COLLAPSED_WIDTH_PX = 250;
export const PANEL_AUTO_MARGIN_PX = 12;
