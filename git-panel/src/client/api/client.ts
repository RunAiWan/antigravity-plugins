import type { ApiResult } from '@shared/types';

function resolveFetcher(): (path: string, init?: RequestInit) => Promise<globalThis.Response> {
  if (window.sidecar?.fetch) {
    return (p, init) => window.sidecar!.fetch(p, init);
  }
  return (p, init) => fetch(p, init);
}

export async function apiGet<T = ApiResult>(path: string): Promise<T> {
  const res = await resolveFetcher()(path, { method: 'GET' });
  return res.json() as Promise<T>;
}

export async function apiPost<T = ApiResult>(path: string, payload: Record<string, any> = {}): Promise<T> {
  const res = await resolveFetcher()(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json() as Promise<T>;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const res = await apiPost('/api/clipboard', { text });
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    await apiPost('/api/open-url', { url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}
