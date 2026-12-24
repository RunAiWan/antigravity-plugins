export function normalizeWsPath(u: string, forCompare = true): string {
  let p = decodeURIComponent(String(u || '').replace(/^file:\/\//i, ''));
  if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
  p = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (forCompare && /^[a-zA-Z]:/.test(p)) {
    p = p.toLowerCase();
  }
  return p;
}

export function samePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  return normalizeWsPath(a, true) === normalizeWsPath(b, true);
}

export function isWinPlatform(repoPlatform?: string): boolean {
  if (repoPlatform) return repoPlatform === 'win32';
  return /Win/i.test(navigator.platform || navigator.userAgent || '');
}

export function isMacPlatform(repoPlatform?: string): boolean {
  if (repoPlatform) return repoPlatform === 'darwin';
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

export function extBadgeInfo(name: string): { text: string; cls: string } {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  const ext = (m ? m[1] : '').toLowerCase();
  if (ext === 'vue') return { text: 'V', cls: 'ext-vue' };
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') return { text: 'JS', cls: 'ext-js' };
  if (ext === 'ts' || ext === 'tsx') return { text: 'TS', cls: 'ext-ts' };
  if (ext === 'scss' || ext === 'css' || ext === 'less') return { text: 'CSS', cls: 'ext-css' };
  if (ext === 'json') return { text: '{}', cls: 'ext-json' };
  return { text: (ext || 'FILE').slice(0, 3).toUpperCase(), cls: '' };
}

export function formatShortModelLabel(model: string): string {
  return String(model || '')
    .replace(/^[^/\s]+--/, '')
    .replace(/\[1m\]$/, '')
    .trim();
}

export function formatTimeAgo(tsSec: number): string {
  if (!tsSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))} 个月前`;
  return `${Math.floor(diff / (86400 * 365))} 年前`;
}

export function formatDateTime(tsSec: number): string {
  if (!tsSec) return '';
  const d = new Date(tsSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
