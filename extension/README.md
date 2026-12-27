# DrawSearch Chrome Extension

Manifest V3 Chrome extension for freezing a visible tab, selecting any region, and copying or sending it with optional offline OCR.

## Developer workflow

- Build with `npm run build` (writes output to `extension/dist/`, never creates a zip).
- Load Chrome from `extension/dist` only (**Load unpacked** on `chrome://extensions`), never from an unzipped `DrawSearch-<version>` folder.
- After each build, click the reload icon on the DrawSearch extension card in `chrome://extensions` and reload the tab being tested.
- Zips are only for Chrome Web Store uploads and live in `extension/releases/` (created only when running `npm run package`).

## Local Code OCR Benchmark & Architecture

- Offline Tesseract (`dist/ocr/`) remains 100% local with no external network requests (`npm run check:ocr-assets` verifies all bundled assets).
- Code OCR pipeline: Catmull-Rom bicubic upscaling + border-estimated RGB background contrast preprocessing (`src/shared/imagePrep.ts`), adaptive second pass (`PSM 6` + `preserve_interword_spaces`) when code cues appear, monospace pitch spacing (`src/shared/layout.ts`), multi-block prose/code segmentation + conservative syntax/lookalike repair (`src/shared/codeClean.ts`), and confidence/diff/raw+cleaned copy controls (`src/content/content.ts`).
- Run unit tests with `npm test` and the 21-sample code/mixed/prose OCR benchmark with `npm run eval:code-ocr`.
