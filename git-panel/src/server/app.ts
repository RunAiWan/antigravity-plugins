import { SidecarApp } from 'sidecar_sdk';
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
import { registerAiGatewayRoutes } from './ai-gateway/routes.js';

/** Builds the full route table without binding a transport (Antigravity sidecar or SevMind plugin worker). */
export function createSidecarApp(): SidecarApp {
  const app = new SidecarApp();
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
  registerAiGatewayRoutes(app);
  return app;
}
