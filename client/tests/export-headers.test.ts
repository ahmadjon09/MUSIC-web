// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('exports page-specific CSP policies within Cloudflare Pages limits', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'auralis-export-'));
  const out = join(cwd, 'dist/client');
  const hash = (script: string) => createHash('sha256').update(script).digest('base64');
  try {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'index.html'), '<script>root()</script>');
    for (let i = 0; i < 30; i++) {
      mkdirSync(join(out, `page-${i}`));
      writeFileSync(join(out, `page-${i}/index.html`), `<script>page(${i})</script>`);
    }
    writeFileSync(join(out, '404.html'), 'not found');
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/postbuild-export.mjs', import.meta.url))], {
      cwd,
      env: { ...process.env, LOCAL_API_PROXY: '1', PUBLIC_API_BASE: '', PUBLIC_SITE_URL: 'https://auralis.vebox.uz' },
    });
    const headers = readFileSync(join(out, '_headers'), 'utf8');
    expect(Math.max(...headers.split('\n').map((line) => line.length))).toBeLessThanOrEqual(2000);
    expect(headers.split('\n').filter((line) => line.startsWith('/')).length).toBeLessThanOrEqual(100);
    const rootPolicy = headers.split('\n').find((line) => line.startsWith('  Content-Security-Policy:'))!;
    expect(rootPolicy).toContain(hash('root()'));
    expect(rootPolicy).not.toContain(hash('page(0)'));
    expect(headers).toContain('/page-0\n  ! Content-Security-Policy\n  Content-Security-Policy:');
    expect(headers).toContain('/page-0/\n  ! Content-Security-Policy\n  Content-Security-Policy:');
    expect(headers).toContain('/page-0/index.html\n  ! Content-Security-Policy\n  Content-Security-Policy:');
    expect(headers).toContain(hash('page(0)'));
    expect(headers).not.toContain('unsafe-eval');
    expect(headers).not.toContain('localhost');
    expect(readFileSync(join(out, 'sitemap.xml'), 'utf8')).toContain('https://auralis.vebox.uz/');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
