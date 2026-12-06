# DrawSearch — Chrome Web Store Listing

## Extension Name
DrawSearch

## Short Summary (125 / 132 characters max)
Draw around any text, code, or error on a tab to extract locally, clean up code, copy, or send to Google, Claude, or ChatGPT.

## Single Purpose Statement
DrawSearch lets the user draw around a region of the active browser tab, extract its text offline on-device with bundled OCR, and copy the result or open Google, Claude, or ChatGPT with it upon explicit user action.

## Detailed Description
DrawSearch turns any text, code block, terminal log, or error message visible on a web page into clean, usable text in seconds — without sending your screen to external servers.

### How it works: Draw, Pick, Act
1. **Draw:** Click the DrawSearch toolbar icon or press `Alt+Shift+S` (customizable at `chrome://extensions/shortcuts` or via the DrawSearch **Settings** page at right-click toolbar icon -> **Options**) to freeze the current tab and draw a freehand loop or `Shift`-drag — on release it snaps cleanly to an axis-aligned rectangle.
2. **Pick (Image Mode First, Lazy OCR):** Every selection opens immediately in **Image mode** with a thumbnail preview, a local on-device hint (text vs. image), local offline QR code detection (showing the full URL with **Copy** or **Open** on explicit click), and one-click actions (**Select text**, **Copy image**, **Ask ChatGPT**, **Ask Claude**, **Search Google**, and **Read with AI**) — zero OCR delay unless you need text. Clicking **Select text** prepares the crop locally and runs bundled offline Tesseract OCR on the rectangle, cleans up code formatting when confident, and highlights stack traces with **Explain error**.
3. **Act:** In Image mode, click **Copy image** (or press `Ctrl+C`) to write the cropped PNG only to your local clipboard (nothing is sent); click **Search Google** to upload the selected image directly to Google Lens when clicked (kept in memory only until the upload starts, with a clipboard PNG fallback if needed); or click Claude or ChatGPT to copy the PNG and open the site for `Ctrl+V` (or optional auto-attach on ChatGPT/Claude, with any optional question carried cleanly). In Text mode, copy text, copy fenced Markdown, search Google for the text, or send text + your question to Claude or ChatGPT.

### Private by design
- **100% offline lazy OCR & local analysis:** Selection-type hints, QR code decoding, image contrast/scaling preparation, Tesseract WebAssembly, and English traineddata are all bundled inside the extension and run locally on-device — OCR only runs when you click **Select text**.
- **No background capture or content storage:** Captures stay strictly in memory while the overlay is open and are cleared as soon as you press `Esc` or close the overlay. Only your customizable destinations list (names, kinds, and `https://` destination addresses) and default AI choice are saved in `chrome.storage.sync`.
- **Zero tracking or analytics:** Nothing leaves your device unless you explicitly click an outbound button in Image mode or Text mode (**Copy image**, **Copy text**, **Copy Markdown**, and **Copy debug info** write only to your local clipboard; **Search Google** in Image mode keeps the image in memory only until your click starts the upload).

### Support & Disclaimer
- **Contact:** [ayushbardhani0319@gmail.com](mailto:ayushbardhani0319@gmail.com)
- Not affiliated with or endorsed by Google, OpenAI or Anthropic. Search Google, ChatGPT and Claude are separate third-party services.

---

## Permission Justifications (Chrome Web Store Review)

### `activeTab`
`activeTab` is required solely so DrawSearch can capture the currently visible tab (`chrome.tabs.captureVisibleTab`) and interact with that active tab only when the user explicitly clicks the extension toolbar icon or invokes the `trigger-capture` keyboard shortcut. It avoids requesting broad `<all_urls>` or persistent host permissions while still supporting any normal HTTP/HTTPS page on demand.

### `scripting`
`scripting` is required to inject the self-contained Shadow DOM capture overlay (`content.js`) into the active tab after a user-initiated capture trigger. Isolating the overlay inside the active tab lets the user draw their selection directly over the frozen tab image, run code-aware cleanup UI controls, and dismiss everything cleanly from memory on `Esc`.

### `offscreen`
`offscreen` is required so DrawSearch can initialize and reuse a local Tesseract.js WebAssembly OCR worker inside a Manifest V3 offscreen document (`chrome.offscreen.Reason.WORKERS`). MV3 service workers cannot directly host long-lived DOM/Web Worker environments for WASM OCR execution, and keeping OCR in a single bundled offscreen document ensures zero remote code and fast repeat captures.

### `clipboardWrite`
`clipboardWrite` is required to write cropped selection PNGs only to your local clipboard when clicking `Copy image` (or pressing `Ctrl+C`) in Image mode or when clicking `Ask ChatGPT`, `Ask Claude`, `Search Google`, or `Read with AI`, as well as user-requested text (`Copy text`, `Copy Markdown`), pre-built prompts (`Ask Claude`, `Ask ChatGPT`, `Explain error` in Text mode), and non-sensitive auto-attach timing diagnostics (`Copy debug info`, only when clicked) immediately inside explicit user-initiated handlers. DrawSearch never reads or modifies the clipboard without a user action.

### `storage`
`storage` (`chrome.storage.sync`) is used solely by the extension Settings page (`options.html`, accessible from right-click toolbar icon -> **Options**) to save and sync the user's configured destinations list (names, kinds, and `https://` destination addresses/templates only; up to 8 destinations, defaulting to ChatGPT, Claude, and Google) and their default AI destination ID for the `Enter` key in the optional question box, **Read with AI**, and **Explain error**. DrawSearch never stores screenshots, cropped images, OCR text, or browsing history in `chrome.storage`.

### `optional_host_permissions` (`https://claude.ai/*`, `https://chatgpt.com/*`)
Neither origin is requested at install or listed in required `host_permissions`; DrawSearch works out of the box using clipboard copy plus `Ctrl+V` (**Search Google** uploads the selection directly via an extension form POST when clicked, keeping the image in memory only until upload starts, with zero Google host permissions). When a user explicitly clicks **Enable** for ChatGPT or Claude in Onboarding (`onboarding.html`) or Settings (`options.html`), `chrome.permissions.request` grants access solely for that origin so DrawSearch can run `chrome.scripting.executeScript` on the newly opened destination tab **only after the user clicks Ask or Read with AI in Image mode**, and **only to place the selected image file into the composer/upload input**. The injected script reads nothing (no text, cookies, storage, or input values) from those pages, and the user can click **Disable** anytime to revoke it via `chrome.permissions.remove`.

### `optional_permissions`: `clipboardRead`
Used only to paste the image the extension itself just placed on the clipboard into the chat box (`document.execCommand('paste')`), and only after the user enables auto-attach for ChatGPT or Claude and clicks Ask or Read with AI. Requested alongside the site origin only when clicking **Enable**; never requested at install, and DrawSearch never calls `navigator.clipboard.read` / `readText` or reads or stores clipboard content.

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
