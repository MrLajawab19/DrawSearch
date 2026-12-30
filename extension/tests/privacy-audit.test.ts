import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PendingImageStore } from '../src/shared/destinations';
import { SETTINGS_STORAGE_KEY } from '../src/shared/settings';

const SRC_ROOT = path.resolve(import.meta.dirname, '..', 'src');

function collectProdTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectProdTsFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Privacy audit: no persistent image storage or hidden network uploads', () => {
  const prodFiles = collectProdTsFiles(SRC_ROOT);

  it('never references persistent browser storage, downloads, or external fetch/XHR/beacon APIs for images', () => {
    const forbiddenPatterns = [
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bindexedDB\b/,
      /\bcaches\./,
      /\bchrome\.downloads\b/,
      /\bURL\.createObjectURL\b/,
      /\bcreateImageBitmap\b/,
      /\bfetch\s*\(/,
      /\bXMLHttpRequest\b/,
      /\bsendBeacon\b/,
    ];

    const violations: Array<{ file: string; pattern: string }> = [];
    for (const file of prodFiles) {
      const text = fs.readFileSync(file, 'utf8');
      for (const re of forbiddenPatterns) {
        if (re.test(text)) {
          violations.push({
            file: path.relative(SRC_ROOT, file).replace(/\\/g, '/'),
            pattern: re.source,
          });
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('restricts chrome.storage access strictly to default AI destination settings', () => {
    const filesUsingChromeStorage: string[] = [];
    for (const file of prodFiles) {
      const text = fs.readFileSync(file, 'utf8');
      if (/chrome\.storage/.test(text)) {
        filesUsingChromeStorage.push(
          path.relative(SRC_ROOT, file).replace(/\\/g, '/'),
        );
      }
    }

    expect(filesUsingChromeStorage).toEqual(['shared/settings.ts']);
    expect(SETTINGS_STORAGE_KEY).toBe('defaultAiDestination');
  });

  it('releases temporary attach image state via bounded TTL in attachScript and background cleanup', () => {
    const attachSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'shared', 'attachScript.ts'),
      'utf8',
    );
    const bgSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'background', 'background.ts'),
      'utf8',
    );
    const contentSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'content', 'content.ts'),
      'utf8',
    );

    expect(attachSrc).toContain('delete globalWindow.__drawsearchPendingDataUrl');
    expect(attachSrc).toContain('__drawsearchPendingDataUrlTimer');
    expect(bgSrc).toContain("pendingAttachDataUrl = ''");
    expect(contentSrc).toContain("this.captureImage.src = ''");
    expect(contentSrc).toContain("this.captureImage.removeAttribute('src')");

    const store = new PendingImageStore(10000);
    store.put(1, 'data:image/png;base64,ABC', 0);
    expect(store.take(1, 500)).toBe('data:image/png;base64,ABC');
    expect(store.take(1, 501)).toBeNull();
    expect(store.size).toBe(0);
  });
});
