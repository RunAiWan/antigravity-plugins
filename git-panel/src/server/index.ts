import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Response } from 'sidecar_sdk';
import { __dirname } from './platform/runtime.js';
import { createSidecarApp } from './app.js';
import { ensureIdeWorktreeDetectionDisabled } from './platform/ide.js';

ensureIdeWorktreeDetectionDisabled();

const app = createSidecarApp();

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}));

app.run();
