# DrawSearch Chrome Extension

Manifest V3 Chrome extension for freezing a visible tab, selecting any region, and copying or sending it with optional offline OCR.

## Developer workflow

- Build with `npm run build` (writes output to `extension/dist/`, never creates a zip).
- Load Chrome from `extension/dist` only (**Load unpacked** on `chrome://extensions`), never from an unzipped `DrawSearch-<version>` folder.
- After each build, click the reload icon on the DrawSearch extension card in `chrome://extensions` and reload the tab being tested.
- Zips are only for Chrome Web Store uploads and live in `extension/releases/` (created only when running `npm run package`).
