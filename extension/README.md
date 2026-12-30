# DrawSearch Chrome Extension

Manifest V3 Chrome extension for freezing a visible tab, selecting any region, and copying or sending it with optional offline OCR.

## Release v1.0.1

### What's New

- **Improved code OCR accuracy:** Catmull-Rom bicubic upscaling, border-estimated RGB background contrast preprocessing, and an adaptive code pass (`PSM 6` + `preserve_interword_spaces`) improve recognition of small monospace code across light and dark themes (measured on our 33-fixture benchmark: `97.73%` average character accuracy and `595 ms` average latency; real-world accuracy and speed depend on font size, compression, and hardware).
- **Better indentation & programming language recognition:** Monospace pitch-based indentation reconstruction (`97.40%` average indentation accuracy on the 33-fixture benchmark) and local language identification (`100%` across supported fixture languages including Python, JavaScript, TypeScript, Java, C, C++, Go, Rust, SQL, HTML, CSS, Bash, JSON, and YAML).
- **Improved mixed code and text recognition:** Multi-block prose/code segmentation preserves prose around code blocks while applying conservative, toggleable syntax/lookalike repair with Raw, Cleaned, and diff views plus Markdown copy.
- **Single-`Esc` dismissal:** Pressing `Esc` once immediately closes the active DrawSearch interface across idle capture, image selection, text selection, code extraction, and multi-block results, while leaving normal page `Esc` behavior untouched when inactive.
- **Strengthened temporary screenshot cleanup:** Clears active overlay `<img>` references and canvas/preview buffers (`clearRect`) on selection clear or dismissal, clears in-page auto-attach image references and cancels bounded TTL timers (`20 s`) on completion or expiry, clears background `pendingAttachDataUrl` state on cleanup, and uses a bounded take-once handoff store (`PendingImageStore`, `10 s` TTL, consumed on read). Persistent storage is limited strictly to `chrome.storage.sync` preferences.
- **Privacy-first local OCR vs. explicit external transfers:** All OCR execution (bundled Tesseract WebAssembly worker and language data), language detection, and code cleanup run strictly locally on-device after clicking **Select text** (`0` external CDN URLs, `0` persistent screenshot storage). Images or text are transferred externally only when you explicitly click **Search Google** or **Ask ChatGPT** / **Ask Claude** / **Read with AI**.

### Release Validation (v1.0.1)

- **User-confirmed manual desktop Google Chrome validation (`2026-12-30`):** **13/13 checks passed** (owner-verified in desktop Chrome on unpacked `extension/dist/`, covering OCR on code/mixed/prose screenshots, clipboard copy, single-`Esc` dismissal across all states, external integrations, and privacy lifecycle cleanup checks).
- **Automated verification (on release code prior to docs-only commit):**
  - Vitest (`npm test`): **19 test files, 195 passed** (including `tests/privacy-audit.test.ts` and single-`Esc` dismissal tests).
  - TypeScript (`npm run typecheck`): **passed** (`0` errors).
  - Linter (`npm run lint` / root `npm run lint`): **passed** (`0` warnings, `0` errors).
  - OCR asset & MV3 remote-code check (`npm run check:ocr-assets`): **passed** (all `18` required files present in `dist/`, `0` forbidden CDN strings).
  - 33-fixture internal code OCR benchmark (`npm run eval:code-ocr`; synthetic + captured fixtures, not a universal guarantee): `97.73%` avg character accuracy, `75.82%` avg line accuracy, `97.40%` avg indentation accuracy, `12/33` exact blocks, `100%` language ID, `0` prose false positives, `595 ms` avg latency.

## Developer workflow

- Build with `npm run build` (writes output to `extension/dist/`, never creates a zip).
- Load Chrome from `extension/dist` only (**Load unpacked** on `chrome://extensions`), never from an unzipped `DrawSearch-<version>` folder.
- After each build, click the reload icon on the DrawSearch extension card in `chrome://extensions` and reload the tab being tested.
- Zips are only for Chrome Web Store uploads and live in `extension/releases/` (created only when running `npm run package`).

## Local Code OCR Benchmark & Architecture

- Offline Tesseract (`dist/ocr/`) remains 100% local with no external network requests (`npm run check:ocr-assets` verifies all bundled assets).
- Code OCR pipeline: Catmull-Rom bicubic upscaling + border-estimated RGB background contrast preprocessing (`src/shared/imagePrep.ts`), adaptive second pass (`PSM 6` + `preserve_interword_spaces`) when code cues appear, monospace pitch spacing (`src/shared/layout.ts`), multi-block prose/code segmentation + conservative syntax/lookalike repair (`src/shared/codeClean.ts`), and confidence/diff/raw+cleaned copy controls (`src/content/content.ts`).
- Run unit tests with `npm test` and the 33-fixture code/mixed/prose OCR benchmark with `npm run eval:code-ocr`.
