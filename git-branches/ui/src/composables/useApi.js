export async function apiGet(path) {
  const res = await window.sidecar.fetch(path, { method: 'GET' });
  return res.json();
}

export async function apiPost(path, payload) {
  const res = await window.sidecar.fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export function normalizeWsPath(u, forCompare = true) {
  let p = decodeURIComponent(String(u || '').replace(/^file:\/\//i, ''));
  if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
  p = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (forCompare && /^[a-zA-Z]:/.test(p)) {
    p = p[0].toLowerCase() + p.slice(1);
  }
  return p;
}

export function openFileInApp(relPath, baseRoot, notify) {
  if (!baseRoot || !relPath) {
    notify?.error('无法定位文件路径');
    return;
  }
  const cleanRoot = normalizeWsPath(baseRoot, false);
  const cleanRel = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  const absPath = `${cleanRoot}/${cleanRel}`;
  const isWinAbs = /^[a-zA-Z]:\//.test(absPath);
  const encoded = absPath
    .split('/')
    .map((seg, i) => (i === 0 && isWinAbs ? seg : encodeURIComponent(seg)))
    .join('/');
  const uri = isWinAbs ? `file:///${encoded}` : `file://${encoded}`;
  if (window.sidecar?.ui?.toggleAuxPane) {
    window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
  } else {
    notify?.error('请在 Antigravity 客户端中打开文件');
  }
}

export function parseDiffLines(raw) {
  return String(raw || '')
    .split('\n')
    .map((line) => {
      let cls = '';
      if (line.startsWith('@@')) cls = 'gb-diff-hunk';
      else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) cls = 'gb-diff-meta';
      else if (line.startsWith('+')) cls = 'gb-diff-add';
      else if (line.startsWith('-')) cls = 'gb-diff-del';
      return { text: line || ' ', cls };
    });
}

export function extLabel(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  const ext = (m ? m[1] : '').toLowerCase();
  if (ext === 'vue') return 'V';
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') return 'JS';
  if (ext === 'ts' || ext === 'tsx') return 'TS';
  if (ext === 'scss' || ext === 'css' || ext === 'less') return 'CSS';
  if (ext === 'json') return '{}';
  return (ext || 'FILE').slice(0, 3).toUpperCase();
}
