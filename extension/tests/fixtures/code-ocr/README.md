# Code OCR Benchmark Fixtures

Labeled light/dark screenshots across Python, TypeScript, JavaScript, Java, C++, C, Go, Rust, SQL, HTML, CSS, Bash, JSON, YAML, mixed prose+code, and prose controls.

Run end-to-end evaluation (preprocessing -> Tesseract -> word filter -> visual layout -> `codeClean`):

```bash
npm run eval:code-ocr
```

## Benchmark History (21 Code/Mixed/Prose Samples + 6 Banner Regression Controls)

| Phase | Avg Char Acc | Exact-Line Acc | Indent Acc | Exact Blocks | Lang ID Acc | Prose FP | Avg ms | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Baseline (`fb3d373`)** | `88.42%` | `41.94%` | `86.93%` | `0 / 21` | `57.89%` | `0` | `290 ms` | `198 MB` |
| **Phase 2 (bicubic + pitch/spacing)** | `89.86%` | `51.32%` | `91.69%` | `2 / 21` | `63.16%` | `0` | `408 ms` | `216 MB` |
| **Phase 3 (adaptive code + 4 langs)** | `97.16%` | `71.01%` | `98.53%` | `5 / 21` | `100.00%` | `0` | `1182 ms` | `213 MB` |
| **Phase 4 (syntax fixes + diff/raw UI)** | `98.14%` | `82.36%` | `98.53%` | `10 / 21` | `100.00%` | `0` | `1029 ms` | `226 MB` |
| **Phase 5 (multi-block segmentation)** | `98.14%` | `82.36%` | `98.53%` | `10 / 21` | `100.00%` | `0` | `999 ms` | `219 MB` |
