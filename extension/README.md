# DrawSearch Chrome Extension

Manifest V3 Chrome extension for freezing a visible tab, selecting any region, and copying or sending it with optional offline OCR.

## Release v1.0.1

### What's New

- **Improved code OCR accuracy:** Catmull-Rom bicubic upscaling, border-estimated RGB background contrast preprocessing, and an adaptive code pass (`PSM 6` + `preserve_interword_spaces`) improve recognition of small monospace code across light and dark themes (`97.73%` average character accuracy across the 33-fixture benchmark, `595 ms` average latency).
- **Better indentation & programming language recognition:** Monospace pitch-based indentation reconstruction (`97.40%` average indentation accuracy) and local language identification (`100%` across supported fixture languages including Python, JavaScript, TypeScript, Java, C, C++, Go, Rust, SQL, HTML, CSS, Bash, JSON, and YAML).
- **Improved mixed code and text recognition:** Multi-block prose/code segmentation preserves prose around code blocks while applying conservative, toggleable syntax/lookalike repair with Raw, Cleaned, and diff views plus Markdown copy.
- **Single-`Esc` dismissal:** Pressing `Esc` once immediately closes the active DrawSearch interface across idle capture, image selection, text selection, code extraction, and multi-block results, while leaving normal page `Esc` behavior untouched when inactive.
- **Strengthened temporary screenshot cleanup:** Hardened in-memory image lifecycle clearing active screenshot references, temporary canvas buffers, ImageBitmaps, object URLs, and bounded take-once handoff state on dismissal or completion.
- **Privacy-first, locally bundled OCR:** All Tesseract WebAssembly binaries, workers, and language data remain bundled in the extension (`0` external CDN URLs, `0` persistent screenshot storage). External transfers occur only when you explicitly click Search Google or Ask ChatGPT/Claude.

### Release Validation (v1.0.1)

- **User-confirmed manual desktop Google Chrome validation (`2026-12-30`):** **13/13 checks passed** (owner-verified in desktop Chrome on unpacked `extension/dist/`, covering OCR on code/mixed/prose screenshots, clipboard copy, single-`Esc` dismissal across all states, external integrations, and privacy lifecycle cleanup checks).
- **Automated verification (on release code prior to docs-only commit):**
  - Vitest (`npm test`): **19 test files, 195 passed** (including `tests/privacy-audit.test.ts` and single-`Esc` dismissal tests).
  - TypeScript (`npm run typecheck`): **passed** (`0` errors).
  - Linter (`npm run lint` / root `npm run lint`): **passed** (`0` warnings, `0` errors).
  - OCR asset & MV3 remote-code check (`npm run check:ocr-assets`): **passed** (all `18` required files present in `dist/`, `0` forbidden CDN strings).
  - 33-fixture code OCR benchmark (`npm run eval:code-ocr`): `97.73%` avg character accuracy, `75.82%` avg line accuracy, `97.40%` avg indentation accuracy, `12/33` exact blocks, `100%` language ID, `0` prose false positives, `595 ms` avg latency.

## Developer workflow

- Build with `npm run build` (writes output to `extension/dist/`, never creates a zip).
- Load Chrome from `extension/dist` only (**Load unpacked** on `chrome://extensions`), never from an unzipped `DrawSearch-<version>` folder.
- After each build, click the reload icon on the DrawSearch extension card in `chrome://extensions` and reload the tab being tested.
- Zips are only for Chrome Web Store uploads and live in `extension/releases/` (created only when running `npm run package`).

## Local Code OCR Benchmark & Architecture

- Offline Tesseract (`dist/ocr/`) remains 100% local with no external network requests (`npm run check:ocr-assets` verifies all bundled assets).
- Code OCR pipeline: Catmull-Rom bicubic upscaling + border-estimated RGB background contrast preprocessing (`src/shared/imagePrep.ts`), adaptive second pass (`PSM 6` + `preserve_interword_spaces`) when code cues appear, monospace pitch spacing (`src/shared/layout.ts`), multi-block prose/code segmentation + conservative syntax/lookalike repair (`src/shared/codeClean.ts`), and confidence/diff/raw+cleaned copy controls (`src/content/content.ts`).
- Run unit tests with `npm test` and the 33-fixture code/mixed/prose OCR benchmark with `npm run eval:code-ocr`.
