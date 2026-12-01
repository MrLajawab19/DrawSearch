/**
 * Automated OCR check inside the real Electron runtime.
 * Starts the app's OCR service (src/ocr/ocrService.ts) with exact app paths/options,
 * runs recognition on tests/fixtures/hello-world.png, and asserts "Hello World 123".
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

if (!process.versions.electron) {
  const electronPath = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronPath, [__filename], {
    stdio: 'inherit',
    env,
  });
  child.on('close', (code) => process.exit(code ?? 1));
  child.on('error', (err) => {
    console.error('Failed to launch Electron for OCR check:', err);
    process.exit(1);
  });
} else {
  const { app } = require('electron');
  const ts = require('typescript');

  // Minimal CJS TypeScript loader so we exercise the exact src/ocr/ocrService.ts code
  require.extensions['.ts'] = (mod, filename) => {
    const source = fs.readFileSync(filename, 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        moduleResolution: ts.ModuleResolutionKind.Node10,
      },
    });
    mod._compile(outputText, filename);
  };

  app
    .whenReady()
    .then(async () => {
      const {
        initOcrWorker,
        recognizeSelection,
        terminateOcrWorker,
      } = require('../src/ocr/ocrService.ts');

      const started = await initOcrWorker();
      assert.equal(started, true, 'OCR worker should initialize cleanly');

      const fixturePath = path.join(__dirname, 'fixtures', 'hello-world.png');
      assert.equal(
        fs.existsSync(fixturePath),
        true,
        `Fixture PNG must exist at ${fixturePath}`,
      );

      const pngBuffer = fs.readFileSync(fixturePath);
      const cropDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;

      // Fixture dimensions are 360x80
      const physicalPolygon = [
        { x: 0, y: 0 },
        { x: 360, y: 0 },
        { x: 360, y: 80 },
        { x: 0, y: 80 },
      ];

      const result = await recognizeSelection({
        cropDataUrl,
        physicalPolygon,
        cropOffset: { x: 0, y: 0 },
        scale: 1,
      });

      console.log('[OCR Test] Recognized text:', JSON.stringify(result.text));
      console.log('[OCR Test] Word count:', result.wordCount);
      console.log('[OCR Test] Duration ms:', result.durationMs);

      assert.ok(
        result.text.includes('Hello World 123'),
        `Expected OCR output to include "Hello World 123", got ${JSON.stringify(result.text)}`,
      );

      await terminateOcrWorker();
      console.log('[OCR Test] PASS');
      app.quit();
    })
    .catch((err) => {
      console.error('[OCR Test] FAIL:', err);
      app.exit(1);
    });
}
