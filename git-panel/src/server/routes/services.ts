import type { SidecarApp } from 'sidecar_sdk';
import {
  getManagedServiceLogs,
  getProjectDevScripts,
  listRunningServices,
  startProjectService,
  stopAllRunningServices,
  stopRunningService,
} from '../services/index.js';

export function registerServiceRoutes(app: SidecarApp): void {
  app.api('/api/services', async (data) => {
    const workspace = String(data?.workspace || '').trim();
    return await listRunningServices(workspace);
  }, 'GET');

  app.api('/api/services/scripts', async (data) => {
    const cwd = String(data?.cwd || '').trim();
    const subDir = String(data?.subDir || '').trim();
    return getProjectDevScripts(cwd, subDir);
  }, 'GET');

  app.api('/api/services/start', async (data) => {
    const cwd = String(data?.cwd || '').trim();
    const script = String(data?.script || '').trim();
    const subDir = String(data?.subDir || '').trim();
    const customCommand = String(data?.customCommand || '').trim();
    const workspace = String(data?.workspace || '').trim();
    return await startProjectService(cwd, script, workspace, { subDir, customCommand });
  }, 'POST');

  app.api('/api/services/logs', async (data) => {
    const rootPid = Number(data?.rootPid || 0);
    return getManagedServiceLogs(rootPid);
  }, 'GET');

  app.api('/api/services/stop', async (data) => {
    const rootPid = Number(data?.rootPid || 0);
    const workspace = String(data?.workspace || '').trim();
    return await stopRunningService(rootPid, workspace);
  }, 'POST');

  app.api('/api/services/stop-all', async (data) => {
    const workspace = String(data?.workspace || '').trim();
    const rootPids = Array.isArray(data?.rootPids) ? data.rootPids.map(Number).filter((n: number) => n > 1) : undefined;
    return await stopAllRunningServices(workspace, rootPids);
  }, 'POST');
}
