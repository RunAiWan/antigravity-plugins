import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SidecarApp, Response } from 'sidecar_sdk';
import { __dirname } from './platform/runtime.js';
import { registerRepoRoutes } from './routes/repo.js';
import { registerCompareRoutes } from './routes/compare.js';
import { registerBranchRoutes } from './routes/branch.js';
import { registerChangesRoutes } from './routes/changes.js';
import { registerWorktreeRoutes } from './routes/worktree.js';
import { registerMrRoutes } from './routes/mr.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerZentaoRoutes } from './routes/zentao.js';
import { registerUpdaterRoutes } from './routes/updater.js';
import { registerServiceRoutes } from './routes/services.js';
import { ensureIdeWorktreeDetectionDisabled } from './platform/ide.js';

ensureIdeWorktreeDetectionDisabled();

const app = new SidecarApp();

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}));

registerRepoRoutes(app);
registerCompareRoutes(app);
registerBranchRoutes(app);
registerChangesRoutes(app);
registerWorktreeRoutes(app);
registerMrRoutes(app);
registerAiRoutes(app);
registerZentaoRoutes(app);
registerUpdaterRoutes(app);
registerServiceRoutes(app);

app.run();
