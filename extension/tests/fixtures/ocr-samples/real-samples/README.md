# Real OCR Samples

Place your real captured OCR text samples in this directory to verify `cleanText()` and `detectError()` against actual screenshots.

## Naming Convention

For each sample `<name>`:
- `<name>.txt`: raw OCR output copied from DrawSearch (before cleanup)
- `<name>.expected.txt`: the expected output after `cleanText()` runs

Then run `npm test` inside `extension/` to verify every sample pair automatically.
