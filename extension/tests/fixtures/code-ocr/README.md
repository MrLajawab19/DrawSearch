# Code OCR Benchmark Fixtures

Labeled light/dark screenshots across Python, TypeScript, JavaScript, Java, C++, C, Go, Rust, SQL, HTML, CSS, Bash, JSON, YAML, mixed prose+code, and prose controls, expanded in Phase 6 (`22`–`33`) with live web captures (`docs.python.org`, `github.com` file & PR diff, `go.dev`) and Chromium-rendered real-world environments (VS Code dark/light, Browser IDE, terminal, Stack Overflow styling, compressed YouTube 720p/480p JPEG frames, and mixed docs).

Run end-to-end evaluation (preprocessing -> Tesseract -> word filter -> visual layout -> `codeClean`):

```bash
npm run eval:code-ocr
```

## Benchmark History (Original 21 Code/Mixed/Prose Samples + 6 Banner Regression Controls)

| Phase | Avg Char Acc | Exact-Line Acc | Indent Acc | Exact Blocks | Lang ID Acc | Prose FP | Avg ms | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Baseline (`fb3d373`)** | `88.42%` | `41.94%` | `86.93%` | `0 / 21` | `57.89%` | `0` | `290 ms` | `198 MB` |
| **Phase 2 (bicubic + pitch/spacing)** | `89.86%` | `51.32%` | `91.69%` | `2 / 21` | `63.16%` | `0` | `408 ms` | `216 MB` |
| **Phase 3 (adaptive code + 4 langs)** | `97.16%` | `71.01%` | `98.53%` | `5 / 21` | `100.00%` | `0` | `1182 ms` | `213 MB` |
| **Phase 4 (syntax fixes + diff/raw UI)** | `98.14%` | `82.36%` | `98.53%` | `10 / 21` | `100.00%` | `0` | `1029 ms` | `226 MB` |
| **Phase 5 (multi-block segmentation)** | `98.14%` | `82.36%` | `98.53%` | `10 / 21` | `100.00%` | `0` | `999 ms` | `219 MB` |
| **Phase 6 (speed + real-world fixes, 21 subset)** | `98.33%` | `83.84%` | `100.00%` | `10 / 21` | `100.00%` | `0` | `466–702 ms` | `231 MB` |

## Expanded Real-World Suite (33 Samples + 6 Banner Regression Controls)

| Snapshot | Avg Char Acc | Exact-Line Acc | Indent Acc | Exact Blocks | Lang ID Acc | Prose FP | Avg ms | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Pre-Phase 6 (`2de8c44` + fixtures `22`–`33`)** | `96.03%` | `69.50%` | `95.18%` | `10 / 33` | `93.33%` | `0` | `934 ms` | `281 MB` |
| **Phase 6 Post-Optimization (`12` real subset improved `92.34% -> 96.68%` char)** | `97.73%` | `75.82%` | `97.40%` | `12 / 33` | `100.00%` | `0` | `533–832 ms` | `231 MB` |
