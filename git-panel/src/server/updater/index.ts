import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { __dirname } from '../platform/runtime.js';

export const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export let updateCheckMemCache = null;

export function parseSemverTuple(raw) {
  const m = String(raw || '').trim().match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

export function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function readLocalPluginManifest() {
  // SevMind 就近读取 dist/sevmind-plugin/sevmind-plugin.json；Antigravity 读取插件根目录的 plugin.json。
  const candidates = [
    join(__dirname, 'sevmind-plugin.json'),
    join(__dirname, '..', '..', 'plugin.json'),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(filePath, 'utf8'));
      return {
        name: String(pkg?.id || pkg?.name || '').trim(),
        version: String(pkg?.version || '1.0.0').trim(),
      };
    } catch {}
  }
  return { name: '', version: '1.0.0' };
}

export function readLocalPluginVersion() {
  return readLocalPluginManifest().version;
}

export async function fetchRemoteReleaseInfo(pluginDir) {
  const rawHeaders = { 'User-Agent': 'antigravity-plugins', 'Cache-Control': 'no-cache' };
  const apiHeaders = { 'User-Agent': 'antigravity-plugins', Accept: 'application/vnd.github+json' };
  // 1. 优先走 GitHub Contents API 读取本插件独立的 plugin.json，避免 raw CDN 缓存导致版本号滞后
  try {
    const cacheBust = `t=${Date.now()}`;
    const res = await fetch(
      `https://api.github.com/repos/RunAiWan/antigravity-plugins/contents/${pluginDir}/plugin.json?ref=main&${cacheBust}`,
      { headers: apiHeaders, signal: AbortSignal.timeout(5000) },
    );
    if (res.ok) {
      const json: any = await res.json();
      const content = json?.content ? Buffer.from(String(json.content).replace(/\s+/g, ''), 'base64').toString('utf8') : '';
      const parsed: any = content ? JSON.parse(content) : null;
      const ver = String(parsed?.version || '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: '',
        };
      }
    }
  } catch {}
  // 2. 兜底直读 raw.githubusercontent.com
  try {
    const rawRes = await fetch(
      `https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/${pluginDir}/plugin.json?t=${Date.now()}`,
      { headers: rawHeaders, signal: AbortSignal.timeout(5000) },
    );
    if (rawRes.ok) {
      const json: any = await rawRes.json();
      const ver = String(json?.version || '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: '',
        };
      }
    }
  } catch {}
  return null;
}

export function get_updateCheckMemCache(): any { return updateCheckMemCache; }
export function set_updateCheckMemCache(v: any): void { updateCheckMemCache = v; }
