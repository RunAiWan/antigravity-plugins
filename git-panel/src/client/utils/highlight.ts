// 从 git-branches 移植的轻量语法高亮器（零依赖、逐行状态机）。
// 支持 vue/html 的 SFC section 切换、jsx/tsx/xml/svg、css/scss/less、md、py/sh/yml 等。
// 输出的所有文本内容均先经 escapeHtml 转义，class 名均为白名单字面量，无 XSS 风险。

export interface HighlighterState {
  section: string;
  blockCmt: string | null;
}

export type Highlighter = ((line: string) => string) & {
  getState: () => HighlighterState;
  setState: (st: HighlighterState | null) => void;
};

const CTRL_KW = new Set([
  'import', 'export', 'from', 'default', 'as', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'await', 'yield',
  'elif', 'pass', 'with', 'raise', 'in', 'of',
]);
const DECL_KW = new Set([
  'const', 'let', 'var', 'function', 'async', 'class', 'extends', 'super', 'this', 'new',
  'typeof', 'instanceof', 'void', 'delete', 'true', 'false', 'null', 'undefined',
  'interface', 'type', 'enum', 'implements', 'public', 'private', 'protected', 'readonly',
  'def', 'lambda', 'None', 'True', 'False',
]);
const BUILTIN_TYPES = new Set([
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Array', 'Object', 'String', 'Number', 'Boolean',
  'Date', 'RegExp', 'Promise', 'Error', 'Symbol', 'BigInt', 'Math', 'JSON', 'URL',
  'console', 'window', 'document', 'Buffer', 'Uint8Array', 'Uint32Array',
]);

export function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function getFileExt(filePath: string): string {
  const m = String(filePath || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

export function createSyntaxHighlighter(ext: string, initState: HighlighterState | null = null): Highlighter {
  const isSfc = /^(vue|html|htm)$/.test(ext);
  const isPureMarkup = /^(xml|svg|jsx|tsx)$/.test(ext);
  const isMd = /^(md|markdown)$/.test(ext);
  const isHashCmt = /^(py|sh|bash|zsh|yml|yaml|toml|conf|ini|env)$/.test(ext);
  let section = initState?.section
    ?? (isSfc ? 'template' : (/^(css|scss|less)$/.test(ext) ? 'style' : (isPureMarkup ? 'template' : 'script')));
  let blockCmt: string | null = initState?.blockCmt ?? null;

  function highlightLine(line: string): string {
    const src = String(line ?? '');
    if (!src) return '';
    const span = (cls: string, text: string) => `<span class="${cls}">${escapeHtml(text)}</span>`;

    if (isMd) {
      if (/^\s*#{1,6}\s/.test(src)) return span('tok-tag', src);
      if (/^\s*```/.test(src)) return span('tok-cmt', src);
      if (/^\s*>\s/.test(src)) return span('tok-cmt', src);
      const bm = src.match(/^(\s*[-*+]\s)(.*)$/);
      if (bm) return span('tok-kw', bm[1]) + escapeHtml(bm[2]);
    }

    let nextSection = section;
    if (isSfc) {
      if (/^\s*<script\b/i.test(src) && !/<\/script>/i.test(src)) nextSection = 'script';
      else if (/^\s*<\/script>/i.test(src)) { section = 'template'; nextSection = 'template'; }
      else if (/^\s*<style\b/i.test(src) && !/<\/style>/i.test(src)) nextSection = 'style';
      else if (/^\s*<\/style>/i.test(src)) { section = 'template'; nextSection = 'template'; }
    }

    const isMarkup = (isSfc && section === 'template') || isPureMarkup;
    const isStyle = section === 'style';
    let out = '';
    let i = 0;
    const len = src.length;
    let justSawConst = false;

    while (i < len) {
      if (blockCmt === '<!--') {
        const end = src.indexOf('-->', i);
        if (end >= 0) {
          out += span('tok-cmt', src.slice(i, end + 3));
          i = end + 3;
          blockCmt = null;
          continue;
        }
        out += span('tok-cmt', src.slice(i));
        break;
      }
      if (blockCmt === '/*') {
        const end = src.indexOf('*/', i);
        if (end >= 0) {
          out += span('tok-cmt', src.slice(i, end + 2));
          i = end + 2;
          blockCmt = null;
          continue;
        }
        out += span('tok-cmt', src.slice(i));
        break;
      }

      const ch = src[i];

      if ((isMarkup || isSfc) && src.startsWith('<!--', i)) {
        const end = src.indexOf('-->', i + 4);
        if (end >= 0) {
          out += span('tok-cmt', src.slice(i, end + 3));
          i = end + 3;
        } else {
          out += span('tok-cmt', src.slice(i));
          blockCmt = '<!--';
          break;
        }
        continue;
      }

      if ((!isMarkup && ch === '/' && src[i + 1] === '/') || (isHashCmt && ch === '#')) {
        out += span('tok-cmt', src.slice(i));
        break;
      }

      if (!isMarkup && ch === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end >= 0) {
          out += span('tok-cmt', src.slice(i, end + 2));
          i = end + 2;
        } else {
          out += span('tok-cmt', src.slice(i));
          blockCmt = '/*';
          break;
        }
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        let j = i + 1;
        while (j < len) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === quote) { j += 1; break; }
          j += 1;
        }
        out += span('tok-str', src.slice(i, j));
        i = j;
        continue;
      }

      if (isMarkup && ch === '<' && (src[i + 1] === '/' || /[A-Za-z]/.test(src[i + 1] || ''))) {
        let j = i + 1;
        if (src[j] === '/') j += 1;
        const nameStart = j;
        while (j < len && /[\w.-]/.test(src[j])) j += 1;
        const tagName = src.slice(nameStart, j);
        out += span('tok-punct', src.slice(i, nameStart));
        out += span(/^[A-Z]/.test(tagName) ? 'tok-type' : 'tok-tag', tagName);
        i = j;
        continue;
      }

      if (isMarkup && (ch === ':' || ch === '@' || ch === '#') && /[A-Za-z_]/.test(src[i + 1] || '')) {
        let j = i + 1;
        while (j < len && /[\w.:-]/.test(src[j])) j += 1;
        out += span('tok-attr', src.slice(i, j));
        i = j;
        continue;
      }

      if (isMarkup && src.startsWith('{{', i)) {
        out += span('tok-kw', '{{');
        i += 2;
        continue;
      }
      if (isMarkup && src.startsWith('}}', i)) {
        out += span('tok-kw', '}}');
        i += 2;
        continue;
      }

      if (isStyle && ch === '#' && /[0-9a-fA-F]{3,8}/.test(src.slice(i + 1))) {
        let j = i + 1;
        while (j < len && /[0-9a-fA-F]/.test(src[j])) j += 1;
        out += span('tok-num', src.slice(i, j));
        i = j;
        continue;
      }

      if (/\d/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(src[i - 1]))) {
        let j = i;
        while (j < len && /[\d.xXa-fA-F_]/.test(src[j])) j += 1;
        if (j < len && /[a-zA-Z%]/.test(src[j])) {
          while (j < len && /[a-zA-Z%]/.test(src[j])) j += 1;
        }
        out += span('tok-num', src.slice(i, j));
        i = j;
        continue;
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[\w$-]/.test(src[j])) j += 1;
        const word = src.slice(i, j);
        const prevCh = i > 0 ? src[i - 1] : '';
        const nextCh = src[j] || '';
        const restTrim = src.slice(j).trimStart();
        if (!isMarkup && CTRL_KW.has(word) && prevCh !== '.') {
          justSawConst = false;
          out += span('tok-kw', word);
        } else if (!isMarkup && DECL_KW.has(word) && prevCh !== '.') {
          justSawConst = word === 'const';
          out += span('tok-decl', word);
        } else if (nextCh === '(' || restTrim.startsWith('(')) {
          justSawConst = false;
          out += span('tok-fn', word);
        } else if (BUILTIN_TYPES.has(word) || (/^[A-Z][A-Za-z0-9]+$/.test(word) && prevCh !== '.')) {
          justSawConst = false;
          out += span('tok-type', word);
        } else if (!isMarkup && (justSawConst || (/^[A-Z][A-Z0-9_]{1,}$/.test(word) && prevCh !== '.'))) {
          justSawConst = false;
          out += span('tok-const', word);
        } else if (prevCh === '.' || nextCh === '=' || nextCh === ':' || (isMarkup && word.startsWith('v-'))) {
          justSawConst = false;
          out += span('tok-attr', word);
        } else if (!isMarkup) {
          justSawConst = false;
          out += span('tok-attr', word);
        } else {
          justSawConst = false;
          out += escapeHtml(word);
        }
        i = j;
        continue;
      }

      if (/[<>{}()[\]=!+\-*/&|?:.,;]/.test(ch)) {
        out += span('tok-punct', ch);
        i += 1;
        continue;
      }

      out += escapeHtml(ch);
      i += 1;
    }

    section = nextSection;
    return out;
  }

  const fn = highlightLine as Highlighter;
  fn.getState = () => ({ section, blockCmt });
  fn.setState = (st) => {
    if (!st) return;
    section = st.section;
    blockCmt = st.blockCmt;
  };
  return fn;
}
