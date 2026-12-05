# DrawSearch — Chrome Web Store Listing

## Extension Name
DrawSearch

## Short Summary (128 / 132 characters max)
Draw around any text, code, or error on a tab to extract locally, clean up code, copy, or send to Google, Claude, or ChatGPT.

## Single Purpose Statement
DrawSearch lets the user draw around a region of the active browser tab, extract its text offline on-device with bundled OCR, and copy the result or open Google, Claude, or ChatGPT with it upon explicit user action.

## Detailed Description
DrawSearch turns any text, code block, terminal log, or error message visible on a web page into clean, usable text in seconds — without sending your screen to external servers.

### How it works: Draw, Pick, Act
1. **Draw:** Click the DrawSearch toolbar icon or press `Alt+Shift+S` (customizable at `chrome://extensions/shortcuts`) to freeze the current tab and draw a freehand loop — or hold `Shift` for a crisp rectangle — around anything on the page.
2. **Pick:** DrawSearch crops only that selection in memory and runs bundled, offline Tesseract OCR right in your browser. It automatically cleans up common code artifacts (line numbers, shell prompts like `$` or `>>>`, smart quotes, odd indentation, and `0`/`O` or `1`/`l` code lookalikes) with a one-click **Show original** toggle.
3. **Act:** Copy plain text, copy Markdown, copy the cropped image, search Google, or open Claude / ChatGPT with the text (and an optional question) ready to go. When DrawSearch spots a stack trace or error message, an **Explain error** button builds a focused debugging prompt for you.

### Private by design
- **100% offline OCR:** Tesseract WebAssembly and English traineddata are bundled inside the extension.
- **No background capture or storage:** Captures stay strictly in memory while the overlay is open and are cleared as soon as you press `Esc` or close the overlay.
- **Zero tracking or analytics:** Nothing leaves your device unless you explicitly click **Search Google**, **Ask Claude**, **Ask ChatGPT**, or **Explain error**.

---

## Permission Justifications (Chrome Web Store Review)

### `activeTab`
`activeTab` is required solely so DrawSearch can capture the currently visible tab (`chrome.tabs.captureVisibleTab`) and interact with that active tab only when the user explicitly clicks the extension toolbar icon or invokes the `trigger-capture` keyboard shortcut. It avoids requesting broad `<all_urls>` or persistent host permissions while still supporting any normal HTTP/HTTPS page on demand.

### `scripting`
`scripting` is required to inject the self-contained Shadow DOM capture overlay (`content.js`) into the active tab after a user-initiated capture trigger. Isolating the overlay inside the active tab lets the user draw their selection directly over the frozen tab image, run code-aware cleanup UI controls, and dismiss everything cleanly from memory on `Esc`.

### `offscreen`
`offscreen` is required so DrawSearch can initialize and reuse a local Tesseract.js WebAssembly OCR worker inside a Manifest V3 offscreen document (`chrome.offscreen.Reason.WORKERS`). MV3 service workers cannot directly host long-lived DOM/Web Worker environments for WASM OCR execution, and keeping OCR in a single bundled offscreen document ensures zero remote code and fast repeat captures.

### `clipboardWrite`
`clipboardWrite` is required to write user-requested text (`Copy`, `Copy Markdown`), cropped PNG screenshots (`Copy image`), and pre-built prompts (`Ask Claude`, `Ask ChatGPT`, `Explain error` clipboard fallback/copy-first flow) to the system clipboard immediately inside explicit click handlers. DrawSearch never reads or modifies the clipboard without a user click.

---

## Chrome Web Store Privacy & Compliance Dashboard Answers

- **Single Purpose:** Yes — screen-region capture, local OCR extraction, and user-triggered copy/search/AI handoff.
- **Are you using remote code?** **No.** All JavaScript, CSS, HTML, Tesseract WebAssembly binaries, and English `eng.traineddata` are bundled directly inside the extension package (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`).
- **Does your extension collect user data?** **No data collected.**
  - Personally identifiable information: **No**
  - Health information: **No**
  - Financial and payment information: **No**
  - Authentication information: **No**
  - Personal communications: **No**
  - Location: **No**
  - Web history: **No**
  - User activity: **No**
  - Website content: **No** (Processed strictly ephemerally in-memory on-device; never stored, logged, or transmitted to developer servers. Only opened in a user-selected third-party tab when the user clicks an explicit action button.)
- **Data Use Certifications (3 checkboxes):**
  - [x] I do not sell or transfer user data to third parties, outside of the approved use cases
  - [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
  - [x] I do not use or transfer user data to determine creditworthiness or for lending purposes
