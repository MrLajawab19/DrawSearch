# Software Requirements Specification: DrawSearch

Version 1.0 (Draft) · Prepared November 28, 2026 · Working title: DrawSearch

## 1. Introduction

### 1.1 Purpose

This document specifies the requirements for DrawSearch, a desktop application that brings a Circle to Search style experience to laptops and PCs. It is written for the product owner, developers, designers and testers. Every requirement has a unique ID so it can be traced to design and tests.

### 1.2 Problem Statement

On many Android phones, a user can long-press the navigation bar, draw a circle around anything on screen, and instantly copy the text, search it or translate it. Laptops have no equivalent that works on any window. A learner watching a coding tutorial cannot copy the code from a paused video. A developer who hits an error has to take a screenshot, which fills storage, and then attach it to an AI assistant by hand. Existing tools (Windows PowerToys Text Extractor, Snipping Tool text actions, Chrome Lens) cover only part of this, and none lets the user choose where the selection goes, such as Claude or ChatGPT.

### 1.3 Scope

DrawSearch is a system-wide desktop application. The user presses a global hotkey, draws a shape around any region of the screen, and then picks an action on the selected content.

**In scope**

- Global hotkey activation and a frozen, in-memory screen capture
- Freehand circle/lasso, tap, scribble/highlight and rectangle selection
- Touchscreen and pen input where hardware supports it
- Text extraction (OCR) restricted to the drawn shape
- Code-aware text cleanup
- Actions: copy, search (text, and image search for any circled object, product, logo or landmark), translate, scroll-and-translate, QR/barcode scan, voice search, send to Claude, send to ChatGPT, Explain error, in-app AI follow-up panel
- Settings, onboarding and updates

**Out of scope (this version)**

- Song identification and gaming help
- Mobile apps
- Cloud storage or syncing of captures
- Screen recording or video capture
- Capturing DRM-protected content, and identifying people from their faces

### 1.4 Definitions and Abbreviations

- **Capture:** an in-memory bitmap of the screen taken when the hotkey is pressed.
- **Selection:** the region the user draws, as a polygon or rectangle.
- **Overlay:** the transparent fullscreen window shown above the frozen capture.
- **Action bar:** the floating toolbar of actions shown beside the selection.
- **OCR:** optical character recognition, converting image pixels into text.
- **BYOK:** bring your own key, where the user supplies their own AI provider API key.
- **MoSCoW:** priority labels. **M** = Must, **S** = Should, **C** = Could.

### 1.5 References

- IEEE Std 830-1998 and ISO/IEC/IEEE 29148 (requirements practice)
- Google Circle to Search and Samsung support documentation (feature reference)
- Microsoft PowerToys Text Extractor (competitor reference)

### 1.6 Document Overview

Section 2 describes the product in context. Section 3 lists functional requirements. Section 4 covers external interfaces. Section 5 covers quality attributes. Sections 6 to 11 cover architecture, data, release plan, risks, acceptance criteria and open questions.

## 2. Overall Description

### 2.1 Product Perspective

DrawSearch is a standalone, installable application that runs in the background and sits in the system tray. It does not replace any existing app. It interacts with the operating system for screen capture and input, with a local OCR engine, and optionally with third-party web services (search engines, translation, AI assistants) that the user chooses to send a selection to.

### 2.2 Product Functions (Summary)

1. Capture the screen into memory on a hotkey.
2. Let the user draw a shape around the content of interest.
3. Extract text from inside the shape, with extra accuracy for source code.
4. Offer one-click actions on the selection: copy, search, translate, scan, ask AI, explain error.
5. Discard the capture as soon as the user finishes.

### 2.3 User Classes

| User class | Description | Primary needs |
|---|---|---|
| Learner / developer (primary) | Watches tutorials, debugs errors, uses AI assistants | Copy code from video, send errors to AI quickly |
| Student / general user | Reads PDFs, slides, web pages | Copy text from images, search and translate |
| Traveler / multilingual user | Meets content in other languages | Fast translation of selections and pages |
| Power user | Wants speed and control | Custom hotkeys, default actions, BYOK |

### 2.4 Operating Environment

- **Release 1:** Windows 10 (22H2) and Windows 11, x64 and ARM64.
- **Later releases:** macOS 13 or later, and Linux (X11 and Wayland, best effort).
- Minimum hardware: 4 GB RAM (8 GB recommended), dual-core CPU, 300 MB free disk space for the app and OCR models.
- Optional hardware: touchscreen, pen, microphone.
- Internet is required only for cloud-based actions (search, translate if cloud, AI). Core capture, selection and OCR work offline.

### 2.5 Design and Implementation Constraints

- **C-1:** Captures must never be written to disk by default.
- **C-2:** OCR must run locally by default. Any cloud OCR or vision call must be opt-in.
- **C-3:** The app must not use Google's trademarked feature name "Circle to Search" in its branding.
- **C-4:** The app must comply with the terms of service of each third-party service it links to.
- **C-5:** Release 1 should use a cross-platform shell (such as Tauri or Electron) with native modules for capture and input, so later ports reuse most code. A Windows-only native build (C#/.NET) is an acceptable alternative. *Decision: Release 1 uses Electron + TypeScript.*

### 2.6 Assumptions and Dependencies

- Users have permission to install software and register a global hotkey.
- Third-party web services may change their URLs or prefill behavior. The app must degrade gracefully (see FR-AI-3).
- A local OCR engine (for example the Windows built-in OCR or Tesseract) is available and licensed for redistribution.
- On macOS, the user must grant Screen Recording permission.

## 3. Functional Requirements

Priority uses MoSCoW. All "shall" statements are testable.

### 3.1 Activation (ACT)

- **FR-ACT-1 (M):** The system shall register a global hotkey (default `Ctrl+Shift+Space`) that works while any application has focus.
- **FR-ACT-2 (M):** The system shall run in the background from login and show a tray icon with menu items: Capture, Settings, Pause, Quit.
- **FR-ACT-3 (S):** The system shall offer an optional small floating button that triggers a capture on click.
- **FR-ACT-4 (M):** If the chosen hotkey conflicts with another app, the system shall warn the user and let them choose another.
- **FR-ACT-5 (S):** The system shall allow launching by a configurable mouse gesture or by a stylus button.
- **FR-ACT-6 (M):** Pressing `Esc` or the hotkey again shall cancel the capture and discard it.

### 3.2 Screen Capture (CAP)

- **FR-CAP-1 (M):** On activation, the system shall capture all visible screens into memory within 300 ms.
- **FR-CAP-2 (M):** The system shall display the capture frozen and slightly dimmed in a fullscreen overlay on the active monitor.
- **FR-CAP-3 (M):** The system shall support multiple monitors and mixed DPI scaling, mapping selection coordinates to the correct pixels.
- **FR-CAP-4 (M):** The capture shall be held only in RAM and shall be released within 2 seconds after the overlay closes.
- **FR-CAP-5 (S):** Windows that the OS marks as capture-protected shall appear blank, and the system shall tell the user why.
- **FR-CAP-6 (C):** The system shall offer an optional "freeze video" mode so that moving content is captured at the exact frame the hotkey was pressed.

### 3.3 Selection (SEL)

- **FR-SEL-1 (M):** The user shall be able to draw a freehand closed shape by holding the mouse button, pen or finger and dragging.
- **FR-SEL-2 (M):** While drawing, the system shall render a smooth outline and glow with latency under 16 ms per frame.
- **FR-SEL-3 (M):** On release, the system shall auto-close the shape by joining the end point to the start point and smoothing jitter.
- **FR-SEL-4 (M):** Tap/click on a word, line, or detected object shall select that item.
- **FR-SEL-5 (S):** Scribbling or highlighting over text shall select all text touched by the stroke.
- **FR-SEL-6 (M):** A rectangle mode shall be available via a toggle or by holding `Shift` while dragging.
- **FR-SEL-7 (S):** After a shape is drawn, the system shall offer "snap to text block" to extend the selection to the whole line, paragraph or code block.
- **FR-SEL-8 (S):** The user shall be able to add to the selection with `Ctrl` + draw, remove with `Alt` + draw, and undo with `Ctrl+Z`.
- **FR-SEL-9 (S):** On touchscreens and pens, the system shall support the same gestures with palm rejection.
- **FR-SEL-10 (M):** The selection shall be stored as a polygon and its bounding box, and the system shall crop the bounding box plus a margin of at least 16 px for processing.

### 3.4 Text Extraction (OCR)

- **FR-OCR-1 (M):** The system shall run OCR on the cropped region locally and return text with per-word bounding boxes and confidence values.
- **FR-OCR-2 (M):** The system shall keep only words whose center point falls inside the selection polygon. The image shall not be cut along the curve before OCR.
- **FR-OCR-3 (M):** Line breaks and ordering shall follow the visual layout of the selected text.
- **FR-OCR-4 (M):** The system shall support at least English at release 1 and shall support adding language packs.
- **FR-OCR-5 (S):** The system shall automatically detect the script and language of the text.
- **FR-OCR-6 (S):** The user shall be able to edit the extracted text in the result panel before using it.
- **FR-OCR-7 (C):** The system shall offer an opt-in "high accuracy" mode that sends the cropped image to a vision model (user's own key or a hosted service) with clear disclosure.

### 3.5 Code-Aware Extraction (COD)

- **FR-COD-1 (M):** The system shall detect when the selected text is source code (using layout, monospaced fonts and token patterns).
- **FR-COD-2 (M):** In code mode, the system shall preserve indentation using the detected tab or space width.
- **FR-COD-3 (M):** The system shall correct common OCR confusions in code context (`l`/`1`/`I`, `0`/`O`, `rn`/`m`, smart quotes to straight quotes, `;` vs `:`), without changing string literals unless confidence is low and the user is told.
- **FR-COD-4 (S):** The system shall detect the programming language and show it as a label.
- **FR-COD-5 (S):** The system shall check bracket and quote balance and flag lines that look wrong.
- **FR-COD-6 (S):** The system shall remove line numbers and terminal prompts (`$`, `>>>`) on request.
- **FR-COD-7 (C):** The system shall optionally ask an AI model to repair uncertain lines, with the user's consent for each use.

### 3.6 Action Bar (ACB)

- **FR-ACB-1 (M):** After a selection, the system shall show an action bar within 200 ms, positioned beside the selection without covering it.
- **FR-ACB-2 (M):** The action bar shall include: Copy, Search, Translate, Ask AI, and a "More" menu.
- **FR-ACB-3 (M):** The action bar shall show a preview of the extracted text or the selected image area.
- **FR-ACB-4 (S):** The bar shall highlight a recommended action (for example Explain error when a stack trace is detected).
- **FR-ACB-5 (M):** When an action completes, the system shall close the overlay and discard the capture, unless the user pins the panel.
- **FR-ACB-6 (S):** The user shall be able to reorder and hide actions.

### 3.7 Copy (CPY)

- **FR-CPY-1 (M):** Copy text shall place the plain text on the system clipboard and show a confirmation.
- **FR-CPY-2 (S):** Copy as Markdown code block shall wrap code with its language fence.
- **FR-CPY-3 (S):** Copy image shall place the selected area (outside the shape masked out or transparent) on the clipboard.
- **FR-CPY-4 (C):** The system shall offer a clipboard history clear option for items it created.

### 3.8 Search (SRC)

- **FR-SRC-1 (M):** Search shall open the user's default browser with a search for the extracted text using the user's chosen search engine (default Google).
- **FR-SRC-2 (S):** Image and product search shall send the masked image to a visual search service and open the results, only after the user clicks the action.
- **FR-SRC-3 (S):** The user shall be able to add typed words to refine a search before it runs.
- **FR-SRC-4 (S):** For a single tapped word, the system shall offer "define" and "search" shortcuts.
- **FR-SRC-5 (M):** The user shall be able to circle any non-text region (a photo, object, logo, landmark, plant, product or diagram), and the action bar shall offer: Search Google (visual search), Ask Claude, Ask ChatGPT and Copy image.
- **FR-SRC-6 (M):** The selected image shall be sent with the area outside the drawn shape masked or cropped away, only after the user clicks an action and sees a preview of what will be sent. In link mode, the image shall be copied to the clipboard and the destination site opened for pasting. In BYOK mode, the image shall be attached directly to the API request.
- **FR-SRC-7 (S):** When a selection contains both text and an image, the user shall choose to send the text, the image, or both.
- **FR-SRC-8 (M):** The system shall not identify any person from facial features and shall contain no face-recognition feature. For a selection that contains a face, the system shall offer only a standard reverse-image search (find where this image appears online) and an AI description of the image, and shall show a one-time notice about privacy and responsible use.
- **FR-SRC-9 (S):** The system shall offer an option to blur detected faces before an image is sent to any destination.
- **FR-SRC-10 (S):** The system shall tell the user when an AI assistant declines to name a person in an image, rather than showing an empty or confusing result.

### 3.9 AI Assistants (AIA)

- **FR-AI-1 (M):** The system shall provide "Ask Claude" and "Ask ChatGPT" actions that send the selected text (or image, where supported) plus an optional user question.
- **FR-AI-2 (M):** The user shall be able to set a default AI destination and change it per use.
- **FR-AI-3 (M):** In link mode, the system shall open the assistant's website with the prompt prefilled where the site supports it. Where it does not, the system shall copy the prompt to the clipboard, open the site, and tell the user to paste.
- **FR-AI-4 (S):** In BYOK mode, the user shall be able to enter an API key for each provider. The system shall call the provider directly and show the reply in an in-app panel.
- **FR-AI-5 (S):** The in-app panel shall support follow-up questions, with the selection retained as context for that session only.
- **FR-AI-6 (M):** Explain error: when the extracted text matches an error or stack-trace pattern, the system shall build a prompt that includes the error text, the detected language or framework (if any), and the request "explain the cause and suggest a fix."
- **FR-AI-7 (S):** The user shall be able to edit prompt templates for each action.
- **FR-AI-8 (M):** The system shall show exactly what will be sent before any data leaves the device, with a "don't ask again" option per destination.
- **FR-AI-9 (S):** The system shall warn when the selection appears to contain secrets (API keys, tokens, passwords) and offer to mask them.

### 3.10 Translation (TRN)

- **FR-TRN-1 (M):** Translate shall translate the selected text into the user's target language and show the result beside the selection.
- **FR-TRN-2 (S):** The system shall support translating the whole screen as an overlay that replaces text in place.
- **FR-TRN-3 (S):** Scroll-and-translate shall keep translating as the user scrolls a page, updating the overlay as new text appears.
- **FR-TRN-4 (S):** The user shall choose a translation provider; offline translation packs shall be supported if licensing allows.
- **FR-TRN-5 (M):** The source language shall be auto-detected and shown, and the user shall be able to change it.

### 3.11 QR and Barcode Scan (QRB)

- **FR-QRB-1 (S):** If a QR code or barcode lies inside the selection, the system shall decode it locally.
- **FR-QRB-2 (S):** The decoded content shall be shown as text and offered as Copy and Open. URLs shall be shown in full and shall never open without a click.
- **FR-QRB-3 (C):** For product barcodes, the system shall offer a product search.

### 3.12 Voice Input (VOI)

- **FR-VOI-1 (S):** A microphone button shall let the user speak a question to attach to the selection.
- **FR-VOI-2 (S):** Speech-to-text shall use the OS speech service or a local model by default. Cloud speech shall be opt-in.
- **FR-VOI-3 (S):** The microphone shall be on only while the button is active, with a visible indicator.

### 3.13 Settings (SET)

- **FR-SET-1 (M):** The settings window shall allow changing the hotkey, default action, default AI, search engine and target language.
- **FR-SET-2 (M):** The settings window shall allow managing OCR language packs.
- **FR-SET-3 (S):** The settings window shall allow managing API keys (add, test, remove).
- **FR-SET-4 (M):** The settings window shall let the user enable or disable launch at login.
- **FR-SET-5 (S):** Settings shall be exportable and importable as a file that never contains API keys.
- **FR-SET-6 (S):** The user shall be able to define apps in which DrawSearch is disabled.

### 3.14 Onboarding, Help and Updates (ONB)

- **FR-ONB-1 (M):** On first run, the system shall show a short tutorial (hotkey, draw, pick action) and request any needed OS permissions.
- **FR-ONB-2 (M):** The system shall explain in plain language what data stays on the device and what is sent out.
- **FR-ONB-3 (S):** The system shall check for updates and install them with user approval.
- **FR-ONB-4 (S):** The system shall provide an in-app link to documentation and a feedback form.

## 4. External Interface Requirements

### 4.1 User Interface

- **UI-1:** The overlay shall be fullscreen, click-through only when idle, and shall not steal focus from the previously active window after it closes.
- **UI-2:** The action bar and panels shall follow the system light and dark theme and scale with OS text size.
- **UI-3:** All actions shall be reachable by keyboard (arrow keys to move a selection cursor, `Enter` to confirm, `Tab` through the action bar).
- **UI-4:** Visual feedback (outline, glow, toast) shall appear within 100 ms of user input.

### 4.2 Hardware Interfaces

- Display(s) via OS screen-capture APIs (for example Windows Graphics Capture).
- Mouse, trackpad, keyboard, touchscreen and pen through OS input APIs.
- Microphone through the OS audio API, only for voice input.

### 4.3 Software Interfaces

- **OS APIs:** screen capture, global hotkey registration, clipboard, tray, autostart, credential store.
- **OCR engine:** local library with a stable interface so engines can be swapped.
- **Web destinations:** search engine, visual search, translation, Claude and ChatGPT websites, and optional provider APIs (HTTPS with TLS 1.2 or later).
- **Credential store:** API keys shall be stored in the OS credential vault (Windows Credential Manager, macOS Keychain).

### 4.4 Communications Interfaces

- All network traffic shall use HTTPS.
- The app shall make no network requests at idle apart from optional update checks.
- Proxy settings of the OS shall be respected.

## 5. Non-Functional Requirements

### 5.1 Performance

- **NFR-P-1:** Hotkey to visible overlay: 300 ms or less at the 95th percentile on the reference machine (4-core CPU, 8 GB RAM, 1080p display).
- **NFR-P-2:** OCR of a 1080p-sized region: 1.5 s or less locally.
- **NFR-P-3:** Idle CPU use under 1%, and idle memory under 150 MB.
- **NFR-P-4:** Peak memory during capture on a 4K screen under 600 MB.
- **NFR-P-5:** Freehand drawing shall stay at 60 frames per second.

### 5.2 Reliability and Availability

- **NFR-R-1:** The app shall recover from a crash by restarting itself, and a crash shall never leave the screen dimmed or an overlay stuck.
- **NFR-R-2:** Failure of any cloud service shall never block copy, local OCR or the other local actions.
- **NFR-R-3:** Target crash-free sessions of 99.5% or better.

### 5.3 Usability

- **NFR-U-1:** A new user shall complete a first successful capture and copy within 60 seconds of install, without reading documentation.
- **NFR-U-2:** Rough or wobbly shapes drawn with a trackpad shall be selected correctly in at least 95% of usability test attempts.

### 5.4 Accuracy

- **NFR-A-1:** Plain-text OCR accuracy of at least 97% character accuracy on clean 1080p screen text.
- **NFR-A-2:** Code OCR accuracy of at least 95% exact-line match on tutorial videos at 1080p after code-aware cleanup, measured on a defined test set of at least 200 samples across 5 languages.

### 5.5 Security

- **NFR-S-1:** API keys shall never be written to logs, settings files or crash reports.
- **NFR-S-2:** The app shall be code-signed, and updates shall be verified by signature.
- **NFR-S-3:** The app shall not execute any content from a QR code, selection or web response.
- **NFR-S-4:** Third-party dependencies shall be scanned for known vulnerabilities in every release build.

### 5.6 Privacy

- **NFR-PR-1:** No capture, selection or extracted text shall be stored on disk or sent anywhere without an explicit user action.
- **NFR-PR-2:** Telemetry shall be off by default. If enabled, it shall contain only anonymous feature counts and error codes, never content.
- **NFR-PR-3:** The app shall provide a plain-language privacy statement and a single page that lists every outbound connection type.
- **NFR-PR-4:** The app shall comply with applicable data-protection laws (for example GDPR, and India's DPDP Act), including a way to delete all local data.

### 5.7 Accessibility

- **NFR-AC-1:** The UI shall be usable with a screen reader and keyboard only, and shall meet WCAG 2.1 AA contrast.
- **NFR-AC-2:** The app shall respect OS reduced-motion and high-contrast settings.

### 5.8 Portability, Localization and Maintainability

- **NFR-M-1:** Platform-specific code shall be isolated behind interfaces so a macOS or Linux port reuses at least 70% of code.
- **NFR-M-2:** All user-facing strings shall be externalized for translation. The UI shall ship in English at release 1, with Hindi and Spanish planned.
- **NFR-M-3:** Unit test coverage of at least 80% on selection geometry, OCR filtering and code cleanup modules.

## 6. System Architecture Overview

The system has six logical components:

1. **Hotkey and Tray Service:** registers the hotkey, starts and stops captures.
2. **Capture Module:** grabs the screen into memory and manages monitors and DPI.
3. **Overlay and Selection UI:** draws the frozen screen, handles gestures, smooths and closes shapes, and builds the polygon.
4. **Recognition Pipeline:** crops the region, runs OCR, filters words by polygon, detects code, error text, QR codes and language.
5. **Action Engine:** builds prompts and URLs, calls translation, search and AI providers, and manages the result panel.
6. **Settings and Secrets Store:** user preferences and keys in the OS credential vault.

**Main data flow:** hotkey, then capture (RAM), then overlay, then polygon, then crop, then OCR, then filter by polygon, then code or error detection, then action bar, then user action, then discard capture.

## 7. Data Requirements

| Data | Location | Retention |
|---|---|---|
| Screen capture | RAM only | Released within 2 s of closing the overlay |
| Selection polygon | RAM only | Discarded with the capture |
| Extracted text | RAM, clipboard if copied | Session only, unless the user copies it |
| Settings | Local file | Until the user deletes it |
| API keys | OS credential vault | Until the user removes them |
| AI panel conversation | RAM | Closed with the panel |
| Logs | Local file, rotated | 7 days, contain no content or keys |

## 8. Release Plan

- **Release 0.1 (MVP):** Windows. Hotkey, in-memory capture, freehand and rectangle selection, local OCR with polygon filtering, Copy, Search Google, link-mode Ask Claude and Ask ChatGPT, tray and settings.
- **Release 0.5:** Code-aware cleanup and language detection, Explain error, tap and scribble selection, snap to text block, onboarding.
- **Release 1.0:** Translate and scroll-and-translate, image and product search, QR/barcode scan, voice input, BYOK AI panel with follow-ups, touch and pen polish, accessibility pass, code-signed installer and auto-update.
- **Release 1.5:** macOS version, secret masking, prompt templates, settings export, more OCR languages.
- **Release 2.0:** Linux version, optional offline translation, plugin interface for extra destinations.

## 9. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| OCR is inaccurate on compressed video | Poor first impression | Code-aware cleanup, optional vision-model mode, freeze-frame mode |
| Users distrust an app that reads the screen | Low adoption | Local-first OCR, in-memory capture, open privacy page, consider open-sourcing the core |
| Provider sites change prefill URLs | Broken actions | Clipboard fallback, configurable URL templates |
| Google or Microsoft ships the same feature natively | Lost differentiation | Focus on AI assistant choice, code accuracy and privacy |
| Cloud API costs | Unsustainable free tier | BYOK, local processing by default, usage limits |
| OS permission friction (macOS) | Drop-off in onboarding | Guided permission screens |
| Antivirus flags screen capture | Install failures | Code signing, reputation building, clear documentation |
| Trademark conflict with Google | Legal problem | Original name and branding, no use of "Circle to Search" |

## 10. Acceptance Criteria

Release 0.1 is accepted when all of the following pass on the reference machine:

1. Pressing the hotkey in a browser playing a paused YouTube video shows the frozen overlay in 300 ms or less.
2. Drawing a rough circle around 10 lines of code selects exactly those lines, with no text from outside the shape.
3. Copy places the text on the clipboard, and no image or text file appears on disk during the whole flow (verified with a file monitor).
4. Ask Claude and Ask ChatGPT open the correct site, with the prompt prefilled or copied to the clipboard.
5. Pressing `Esc` at any time restores the screen with no leftover overlay.
6. The app uses under 150 MB of memory and under 1% CPU while idle for one hour.
7. A network monitor shows no outbound traffic until the user clicks a cloud action.

Release 1.0 acceptance also covers image search: circling a product, a landmark and a photo of a person each opens the correct destination with the image copied or attached, and nothing in the app names or identifies the person. Later releases add acceptance tests for each of their features, including the accuracy targets in NFR-A-1 and NFR-A-2.

## 11. Open Issues

1. **Final product name** and domain (working title DrawSearch).
2. **Tech stack decision:** Electron + TypeScript chosen for release 1.
3. **OCR engine:** Windows built-in OCR versus Tesseract versus a bundled neural model, based on code accuracy tests.
4. **Monetization:** free and open source, free with BYOK, or paid Pro tier.
5. **Visual search provider** and its terms of use.
6. **Translation provider** and whether offline packs are feasible.
7. **Whether to include a hosted AI option** or keep to BYOK and link mode only.

## Appendix A. Requirement ID Convention

IDs follow the pattern `TYPE-AREA-N`. `FR` means functional requirement, `NFR` means non-functional, `C` means constraint, `UI` means interface requirement. Area codes are: ACT, CAP, SEL, OCR, COD, ACB, CPY, SRC, AIA (written AI in IDs), TRN, QRB, VOI, SET, ONB. Each ID is referenced by design documents and test cases for traceability.
