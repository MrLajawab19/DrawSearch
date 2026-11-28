# Project rules for DrawSearch

These rules apply to every task. Read this file and `docs/SRS.md` before writing code.

## Stack
- Electron + TypeScript, Windows first.
- Keep platform-specific code (screen capture, hotkeys, OS credential store) in its own module so macOS and Linux ports are possible later.

## Privacy and safety (non-negotiable)
- Screen captures live in memory only. Never write a capture, selection, or extracted text to disk.
- OCR runs locally. Make no network calls unless the user clicks a cloud action (search, translate, AI).
- Before any data leaves the device, show the user exactly what will be sent.
- No telemetry by default. No hardcoded API keys. User API keys go in the OS credential store, never in logs, settings files, or crash reports.
- Never add face recognition or any feature that identifies a person from their face.
- Never execute content from a QR code, a selection, or a web response. Show URLs in full and open them only on click.

## How to work
- Follow `docs/SRS.md`. Put requirement IDs (for example `FR-CAP-1`) in code comments where they are implemented.
- Work on one phase at a time. Keep each phase small and runnable.
- Do not add features that were not asked for in the current phase.
- After each phase, explain how to run it and what to check.
- Write unit tests for selection geometry, OCR filtering, and code cleanup.
- Make a Git commit at the end of each phase with a clear message.
- If a requirement is unclear or two requirements conflict, ask before guessing.
