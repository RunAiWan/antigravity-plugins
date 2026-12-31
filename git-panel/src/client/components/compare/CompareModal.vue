<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { BlameLineInfo, FileHistoryCommit } from '@shared/types';
import {
  compareStore,
  loadCompareBlame,
  loadCompareData,
  loadCompareHistory,
  revertCompareHunk,
  closeCompare,
} from '@/stores/compare';
import { openFileInIdeOrPane } from '@/stores/repo';
import { apiGet, copyToClipboard } from '@/api/client';
import { showToast } from '@/stores/toast';
import { formatDateTime, formatTimeAgo } from '@/utils/path';
import { getQuirkyAvatarDataUri } from '@/utils/avatar';
import ChevronIcon from '@/components/common/ChevronIcon.vue';
import { createSyntaxHighlighter, escapeHtml, getFileExt } from '@/utils/highlight';

interface SbsRow {
  idx: number;
  kind: 'ctx' | 'add' | 'del' | 'mod';
  leftNo: number | null;
  rightNo: number | null;
  leftText: string;
  rightText: string;
  leftHtml?: string;
  rightHtml?: string;
  blockId?: number;
}

interface ChangeBlock {
  blockId: number;
  firstDisplayIdx: number;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  leftLines: string[];
  rightLines: string[];
}

const bodyRef = ref<HTMLElement | null>(null);
const findInputRef = ref<HTMLInputElement | null>(null);
const activeChangeIdx = ref(0);
// 对齐 git-branches：行选中 + 打开并定位携带当前行号
const selectedRowIdx = ref(-1);
const selectedSide = ref<'left' | 'right'>('right');
// 非 null 时，下一次数据重载后恢复滚动位置而非跳首块（revert/切空白用）
let pendingPreserveTop: number | null = null;
const hoverKey = ref<string | null>(null);
const popoverLine = ref<BlameLineInfo | null>(null);
const popoverPos = ref<{ x: number; y: number }>({ x: 0, y: 0 });
const popoverEl = ref<HTMLElement | null>(null);
let popoverAnchorEl: HTMLElement | null = null;
let popoverAnchorRect: DOMRect | null = null;
let popoverPreferAbove = true;
const blameDetail = ref<any>(null);
let blameDetailSeq = 0;
// 对齐参考版：popover 可钉住（点击）/ 悬浮自动隐藏，带 blame-commit 详情缓存与提交文件列表展开
const popoverPinned = ref(false);
const filesExpanded = ref(false);
const popoverFile = ref('');
const activeHistoryHash = ref('');
const blameDetailCache = new Map<string, any>();

function cacheBlameDetail(key: string, val: any): void {
  if (blameDetailCache.size >= 80) {
    const first = blameDetailCache.keys().next().value;
    if (first !== undefined) blameDetailCache.delete(first);
  }
  blameDetailCache.set(key, val);
}
const historyQuery = ref('');
const findCaseSensitive = ref(false);
const activeFindIdx = ref(0);
const confirmRevertBlockId = ref<number | null>(null);
const refPickerSide = ref<'left' | 'right' | null>(null);
const refPickerQuery = ref('');
const originParams = ref<any>(null);
const isLightTheme = ref(false);
let hoverTimer: number | null = null;

// 对齐 git-branches：按宿主 --gb-bg 亮度判定亮/暗主题，驱动 IDE 配色变量
function syncTheme(): void {
  let light = document.documentElement.classList.contains('light');
  try {
    // 通过 computed color 归一化任意 CSS 颜色写法（#fff、rgb(255 255 255)、oklch 等）。
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;color:var(--gb-bg, #101014)';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) light = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 > 140;
  } catch {}
  isLightTheme.value = light;
}

const shellStyle = computed(() => {
  const tab = Number(compareStore.data?.editorSettings?.tabSize) || 2;
  return { '--ide-tab-size': String(tab) } as Record<string, string>;
});

function buildSbsRows(leftText: string, rightText: string, ignoreWs = false): SbsRow[] {
  const L = leftText ? leftText.split(/\r?\n/) : [];
  const R = rightText ? rightText.split(/\r?\n/) : [];
  const rows: SbsRow[] = [];
  // 对齐 git-branches computeSideBySideRows：忽略空白时用归一化文本判等（仅比较用，渲染原文）
  const norm = ignoreWs ? (s: string) => s.replace(/\s+/g, '') : (s: string) => s;
  const eq = (x: string, y: string) => norm(x) === norm(y);

  let prefix = 0;
  while (prefix < L.length && prefix < R.length && eq(L[prefix], R[prefix])) prefix++;
  let suffix = 0;
  while (
    suffix < L.length - prefix
    && suffix < R.length - prefix
    && eq(L[L.length - 1 - suffix], R[R.length - 1 - suffix])
  ) {
    suffix++;
  }

  for (let i = 0; i < prefix; i++) {
    rows.push({ idx: rows.length, kind: 'ctx', leftNo: i + 1, rightNo: i + 1, leftText: L[i], rightText: R[i] });
  }

  const midL = L.slice(prefix, L.length - suffix);
  const midR = R.slice(prefix, R.length - suffix);

  if (midL.length * midR.length <= 400000) {
    const m = midL.length;
    const n = midR.length;
    const normL = ignoreWs ? midL.map(norm) : midL;
    const normR = ignoreWs ? midR.map(norm) : midR;
    const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = normL[i] === normR[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    const delBuf: Array<{ no: number; text: string }> = [];
    const addBuf: Array<{ no: number; text: string }> = [];
    const flushBuf = () => {
      const len = Math.max(delBuf.length, addBuf.length);
      for (let k = 0; k < len; k++) {
        const d = delBuf[k];
        const a = addBuf[k];
        rows.push({
          idx: rows.length,
          kind: d && a ? 'mod' : d ? 'del' : 'add',
          leftNo: d ? d.no : null,
          rightNo: a ? a.no : null,
          leftText: d ? d.text : '',
          rightText: a ? a.text : '',
        });
      }
      delBuf.length = 0;
      addBuf.length = 0;
    };
    while (i < m && j < n) {
      if (normL[i] === normR[j]) {
        flushBuf();
        rows.push({
          idx: rows.length,
          kind: 'ctx',
          leftNo: prefix + i + 1,
          rightNo: prefix + j + 1,
          leftText: midL[i],
          rightText: midR[j],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        delBuf.push({ no: prefix + i + 1, text: midL[i] });
        i++;
      } else {
        addBuf.push({ no: prefix + j + 1, text: midR[j] });
        j++;
      }
    }
    while (i < m) {
      delBuf.push({ no: prefix + i + 1, text: midL[i] });
      i++;
    }
    while (j < n) {
      addBuf.push({ no: prefix + j + 1, text: midR[j] });
      j++;
    }
    flushBuf();
  } else {
    const len = Math.max(midL.length, midR.length);
    for (let k = 0; k < len; k++) {
      const hasL = k < midL.length;
      const hasR = k < midR.length;
      const same = hasL && hasR && norm(midL[k]) === norm(midR[k]);
      rows.push({
        idx: rows.length,
        kind: same ? 'ctx' : hasL && hasR ? 'mod' : hasL ? 'del' : 'add',
        leftNo: hasL ? prefix + k + 1 : null,
        rightNo: hasR ? prefix + k + 1 : null,
        leftText: hasL ? midL[k] : '',
        rightText: hasR ? midR[k] : '',
      });
    }
  }

  for (let s = 0; s < suffix; s++) {
    const li = L.length - suffix + s;
    const ri = R.length - suffix + s;
    rows.push({ idx: rows.length, kind: 'ctx', leftNo: li + 1, rightNo: ri + 1, leftText: L[li], rightText: R[ri] });
  }
  return rows;
}

const allRows = computed<SbsRow[]>(() => {
  const d = compareStore.data;
  if (!d) return [];
  const raw = buildSbsRows(d.leftText || '', d.rightText || '', compareStore.ignoreWs);
  // 语法高亮（移植自 git-branches）：左右各一个状态机实例顺序推进；
  // 超大文件（>5000 行）退化为纯转义文本，保持首屏渲染流畅
  const ext = getFileExt(compareStore.params?.file || d.file || '');
  const useHl = Boolean(ext) && raw.length <= 5000;
  const hlLeft = useHl ? createSyntaxHighlighter(ext) : null;
  const hlRight = useHl ? createSyntaxHighlighter(ext) : null;
  for (const r of raw) {
    if (!hlLeft || !hlRight) {
      r.leftHtml = escapeHtml(r.leftText);
      r.rightHtml = escapeHtml(r.rightText);
      continue;
    }
    if (r.kind === 'ctx' && r.leftNo !== null && r.rightNo !== null && r.leftText === r.rightText) {
      const ls = hlLeft.getState();
      const rs = hlRight.getState();
      if (ls.section === rs.section && ls.blockCmt === rs.blockCmt) {
        r.leftHtml = hlLeft(r.leftText);
        r.rightHtml = r.leftHtml;
        hlRight.setState(hlLeft.getState());
        continue;
      }
    }
    r.leftHtml = r.leftNo === null ? '' : hlLeft(r.leftText);
    r.rightHtml = r.rightNo === null ? '' : hlRight(r.rightText);
  }
  let blockId = 0;
  let inBlock = false;
  for (const r of raw) {
    if (r.kind !== 'ctx') {
      if (!inBlock) {
        blockId += 1;
        inBlock = true;
      }
      r.blockId = blockId;
    } else {
      inBlock = false;
    }
  }
  return raw;
});

const displayedRows = computed<SbsRow[]>(() => {
  const rows = allRows.value;
  if (compareStore.viewMode !== 'diff') return rows;
  const keep = new Set<number>();
  rows.forEach((r, idx) => {
    if (r.kind !== 'ctx') {
      for (let k = Math.max(0, idx - 3); k <= Math.min(rows.length - 1, idx + 3); k++) keep.add(k);
    }
  });
  return rows.filter((_, idx) => keep.has(idx));
});

const changeBlocks = computed<ChangeBlock[]>(() => {
  const map = new Map<number, ChangeBlock>();
  let lastSeenRightNo = 0;
  displayedRows.value.forEach((r, dIdx) => {
    if (!r.blockId) {
      if (r.rightNo !== null) lastSeenRightNo = r.rightNo;
      return;
    }
    let blk = map.get(r.blockId);
    if (!blk) {
      blk = {
        blockId: r.blockId,
        firstDisplayIdx: dIdx,
        oldStart: r.leftNo || 1,
        oldCount: 0,
        // 对齐 git-branches：纯删除块（无 rightNo）时插入点 = 块前最后一个右行号 + 1，
        // 不能兜底成 1，否则撤销会把被删内容插到文件开头（内容错乱）
        newStart: r.rightNo !== null ? r.rightNo : lastSeenRightNo + 1,
        newCount: 0,
        leftLines: [],
        rightLines: [],
      };
      map.set(r.blockId, blk);
    }
    if (r.leftNo !== null) {
      if (blk.oldCount === 0) blk.oldStart = r.leftNo;
      blk.oldCount += 1;
      blk.leftLines.push(r.leftText);
    }
    if (r.rightNo !== null) {
      if (blk.newCount === 0) blk.newStart = r.rightNo;
      blk.newCount += 1;
      blk.rightLines.push(r.rightText);
    }
  });
  return Array.from(map.values());
});

const changeBlockByFirstDisplayIdx = computed(() => {
  const m = new Map<number, ChangeBlock>();
  for (const b of changeBlocks.value) m.set(b.firstDisplayIdx, b);
  return m;
});

const findMatchIndices = computed<number[]>(() => {
  const q = compareStore.searchQuery;
  if (!q) return [];
  const needle = findCaseSensitive.value ? q : q.toLowerCase();
  const out: number[] = [];
  displayedRows.value.forEach((r, idx) => {
    const lt = findCaseSensitive.value ? r.leftText : r.leftText.toLowerCase();
    const rt = findCaseSensitive.value ? r.rightText : r.rightText.toLowerCase();
    if (lt.includes(needle) || rt.includes(needle)) out.push(idx);
  });
  return out;
});

const findMatchSet = computed(() => new Set(findMatchIndices.value));

// 真·unified 单栏行（对齐参考版 renderDiffHtml 的分类规则）
interface UnifiedLine { cls: string; text: string }
const unifiedLines = computed<UnifiedLine[]>(() => {
  const raw = compareStore.data?.diff || '';
  if (!raw) return [];
  return raw.split('\n').slice(0, 4000).map((line) => {
    let cls = '';
    if (line.startsWith('@@')) cls = 'diff-hunk';
    else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) cls = 'diff-meta';
    else if (line.startsWith('+')) cls = 'diff-add';
    else if (line.startsWith('-')) cls = 'diff-del';
    return { cls, text: line };
  });
});

const minimapMarkers = computed(() => {
  const rows = displayedRows.value;
  const total = rows.length;
  if (!total || compareStore.viewMode !== 'sbs') return [];
  // 对齐参考版：连续同 kind 聚合为一个刻度（带高度），避免万行 diff 时 DOM 爆量
  const out: Array<{ idx: number; kind: string; topPct: number; hPct: number }> = [];
  let i = 0;
  while (i < total) {
    const r = rows[i];
    if (r.kind === 'ctx') { i += 1; continue; }
    let j = i;
    while (j < total && rows[j].kind !== 'ctx') j += 1;
    out.push({ idx: i, kind: r.kind, topPct: (i / total) * 100, hPct: Math.max(0.45, ((j - i) / total) * 100) });
    i = j;
  }
  return out.slice(0, 800);
});

const filteredHistory = computed(() => {
  const q = historyQuery.value.trim().toLowerCase();
  if (!q) return compareStore.history;
  return compareStore.history.filter(
    (c) =>
      c.subject.toLowerCase().includes(q)
      || c.author.toLowerCase().includes(q)
      || c.hash.toLowerCase().includes(q),
  );
});

const filteredRefs = computed(() => {
  const base = [
    { ref: 'WORKTREE', label: '工作区 (当前文件)' },
    { ref: 'INDEX', label: '暂存区 (Index)' },
    { ref: 'HEAD', label: 'HEAD (当前提交)' },
    { ref: 'EMPTY', label: '空文件 (纯增/纯删对比)' },
    ...compareStore.refs,
  ];
  const q = refPickerQuery.value.trim().toLowerCase();
  if (!q) return base;
  return base.filter((r) => r.label.toLowerCase().includes(q) || r.ref.toLowerCase().includes(q));
});

const isCustomComparison = computed(() => Boolean(compareStore.params?.leftRef || compareStore.params?.rightRef));

function scrollToDisplayRow(displayIdx: number): void {
  const container = bodyRef.value;
  if (!container) return;
  const target = container.querySelector<HTMLElement>(`[data-didx="${displayIdx}"]`);
  if (target) {
    container.scrollTop = Math.max(0, target.offsetTop - 90);
  }
}

function jumpToChange(delta: number): void {
  const blocks = changeBlocks.value;
  if (!blocks.length) return;
  activeChangeIdx.value = (activeChangeIdx.value + delta + blocks.length) % blocks.length;
  if (compareStore.viewMode === 'diff') {
    // unified 模态：按服务端 diff 的 @@ 块顺序定位（与 sbs 改动块近似 1:1）
    scrollToDiffHunk(activeChangeIdx.value);
  } else {
    scrollToDisplayRow(blocks[activeChangeIdx.value].firstDisplayIdx);
  }
  focusBlock(blocks[activeChangeIdx.value].blockId);
}

function scrollToDiffHunk(n: number): void {
  const container = bodyRef.value;
  if (!container) return;
  const hunks = container.querySelectorAll<HTMLElement>('.unified-diff .diff-hunk');
  const target = hunks[Math.min(n, hunks.length - 1)];
  if (target) container.scrollTop = Math.max(0, target.offsetTop - 60);
}

// 当前定位 hunk 的高亮标记（对齐参考版 is-hunk-focus）
const focusedBlockId = ref<number | null>(null);
let focusBlockTimer: number | null = null;
function focusBlock(blockId: number | null): void {
  focusedBlockId.value = blockId;
  if (focusBlockTimer !== null) window.clearTimeout(focusBlockTimer);
  if (blockId !== null) {
    focusBlockTimer = window.setTimeout(() => { focusedBlockId.value = null; focusBlockTimer = null; }, 2000);
  }
}

function onRowClick(row: SbsRow, side: 'left' | 'right'): void {
  closeBlamePopover();
  selectedRowIdx.value = row.idx;
  selectedSide.value = side;
}

// 对齐 git-branches btnDiffOpenEditor：优先选中行 → 当前 hunk → firstLine
function openAndLocate(): void {
  const d = compareStore.data;
  if (!compareStore.params || !d) return;
  const rows = allRows.value;
  const selRow = selectedRowIdx.value >= 0 ? rows[selectedRowIdx.value] : null;
  const blk = focusedBlockId.value !== null
    ? changeBlocks.value.find((b) => b.blockId === focusedBlockId.value)
    : null;
  const line = (selRow && (selRow.rightNo || selRow.leftNo))
    || (blk && blk.newStart)
    || d.firstLine
    || 1;
  // standalone 宿主大窗里没有 window.sidecar：发消息给宿主转发到侧栏 iframe（监听见 App.vue）
  if (compareStore.standalone) {
    try {
      window.parent.postMessage({
        type: 'gb-open-file-editor',
        file: compareStore.params.file,
        workspace: compareStore.params.workspace || '',
        line: Number(line) || 1,
      }, '*');
      closeCompare();
      return;
    } catch {}
  }
  openFileInIdeOrPane(compareStore.params.file, {
    workspace: compareStore.params.workspace,
    staged: compareStore.params.staged,
    conflict: compareStore.params.conflict,
    preferIde: true,
    line: Number(line) || 1,
  });
}

function jumpToFind(delta: number): void {
  const matches = findMatchIndices.value;
  if (!matches.length) return;
  activeFindIdx.value = (activeFindIdx.value + delta + matches.length) % matches.length;
  scrollToDisplayRow(matches[activeFindIdx.value]);
}

function onMinimapClick(ev: MouseEvent): void {
  const el = ev.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
  const targetIdx = Math.floor(ratio * displayedRows.value.length);
  scrollToDisplayRow(targetIdx);
}

// minimap 视口指示条（对齐参考版 updateMinimapViewport，rAF 节流）
const viewportTop = ref(0);
const viewportH = ref(100);
let vpRaf = 0;
function updateMinimapViewport(): void {
  if (vpRaf) return;
  vpRaf = window.requestAnimationFrame(() => {
    vpRaf = 0;
    const el = bodyRef.value;
    if (!el) return;
    const sh = el.scrollHeight || 1;
    viewportTop.value = Math.min(100, Math.max(0, (el.scrollTop / sh) * 100));
    viewportH.value = Math.min(100, Math.max(3, (el.clientHeight / sh) * 100));
  });
}

watch(
  () => compareStore.open,
  (open) => {
    if (open && compareStore.params) {
      // 对齐参考版：非自定义对比打开时重置 origin（修跨文件残留跳错目标）
      if (compareStore.params.leftRef || compareStore.params.rightRef) {
        if (!originParams.value) originParams.value = { ...compareStore.params };
      } else {
        originParams.value = { ...compareStore.params };
      }
    }
    if (!open) {
      selectedRowIdx.value = -1;
      focusedBlockId.value = null;
      popoverPinned.value = false;
      filesExpanded.value = false;
      activeHistoryHash.value = '';
      popoverLine.value = null;
      blameDetail.value = null;
    }
  },
);

watch(
  () => compareStore.viewMode,
  () => {
    // 行集重排，重置索引避免指向不存在的块/命中
    activeChangeIdx.value = 0;
    activeFindIdx.value = 0;
  },
);

watch(
  () => compareStore.blameEnabled,
  (on) => {
    // 对齐参考版：重新开启 Blame 时若无数据则补拉
    if (!on || !compareStore.data) return;
    if (Object.keys(compareStore.blameByLine).length) return;
    const ws = compareStore.params?.workspace || compareStore.data.file;
    const rRef = String(compareStore.data.rightRef || '');
    const lRef = String(compareStore.data.leftRef || '');
    if (!compareStore.params?.untracked) {
      if (rRef && rRef !== 'THEIRS' && rRef !== 'EMPTY') loadCompareBlame(compareStore.params?.workspace || '', compareStore.params?.file || '', rRef, 'right');
      if (lRef && lRef !== 'THEIRS' && lRef !== 'EMPTY') loadCompareBlame(compareStore.params?.workspace || '', compareStore.params?.file || '', lRef, 'left');
    }
    void ws;
  },
);

watch(
  () => compareStore.data,
  async (val, old) => {
    if (!val) return;
    syncTheme();
    // 首次加载且用户未手动切换过折行时，跟随 IDE 编辑器 wordWrap 设置（对齐 git-branches）
    if (!compareStore.wrapTouched) {
      compareStore.wordWrap = val.editorSettings?.wordWrap !== 'off';
    }
    activeChangeIdx.value = 0;
    confirmRevertBlockId.value = null;
    selectedRowIdx.value = -1;
    blameDetail.value = null;
    await nextTick();
    if (pendingPreserveTop !== null) {
      // revert / 切选项：保留原滚动位置（对齐参考版 preserveScrollTop）
      if (bodyRef.value) bodyRef.value.scrollTop = pendingPreserveTop;
      pendingPreserveTop = null;
      return;
    }
    if (old && val.file === old.file) {
      // 同文件内切换基线/视图：保持当前位置不跳顶
      return;
    }
    if (changeBlocks.value.length > 0) {
      scrollToDisplayRow(changeBlocks.value[0].firstDisplayIdx);
    }
  },
);

watch(() => [compareStore.searchQuery, findCaseSensitive.value], () => {
  activeFindIdx.value = 0;
  if (findMatchIndices.value.length) scrollToDisplayRow(findMatchIndices.value[0]);
});

function toggleHistory(): void {
  compareStore.showHistory = !compareStore.showHistory;
  if (compareStore.showHistory && !compareStore.history.length) {
    loadCompareHistory(historyQuery.value);
  }
}

let histSearchTimer: number | null = null;
watch(historyQuery, (q) => {
  if (!compareStore.showHistory) return;
  if (histSearchTimer !== null) window.clearTimeout(histSearchTimer);
  histSearchTimer = window.setTimeout(() => {
    loadCompareHistory(q);
  }, 260);
});

function reloadWithOptions(): void {
  if (!compareStore.params) return;
  pendingPreserveTop = bodyRef.value?.scrollTop ?? null;
  loadCompareData(compareStore.params);
}

function backToOrigin(): void {
  activeHistoryHash.value = '';
  if (originParams.value) loadCompareData({ ...originParams.value });
}

function compareCommit(c: FileHistoryCommit | string): void {
  if (!compareStore.params) return;
  const item = typeof c === 'string' ? null : c;
  const hash = typeof c === 'string' ? c : (c.hash || '');
  if (!hash) return;
  activeHistoryHash.value = hash;
  const fileAt = (item && item.fileAtCommit) || compareStore.params.file;
  loadCompareData({
    ...compareStore.params,
    // 根提交无 parent：用 EMPTY 做纯新增对比（对齐参考版，避免 hash^ 不存在拿到空 left）
    leftRef: item ? (item.parentHash || 'EMPTY') : `${hash}^`,
    rightRef: hash,
    leftFile: fileAt,
    rightFile: fileAt,
    customBadge: `提交 ${hash.slice(0, 7)}`,
    staged: false,
    untracked: false,
  });
}

// 历史条目「与工作区对比」（对齐参考版 data-hist-act=vs-wt）
function historyVsWorktree(c: FileHistoryCommit): void {
  if (!compareStore.params) return;
  const file = compareStore.params.file;
  const fileAt = c.fileAtCommit || file;
  activeHistoryHash.value = c.hash;
  loadCompareData({
    ...compareStore.params,
    file,
    leftFile: fileAt,
    rightFile: file,
    leftRef: c.hash,
    rightRef: 'WORKTREE',
    customBadge: `${c.hash.slice(0, 7)} vs 工作区`,
    staged: false,
    untracked: false,
  });
}

// 历史条目「提交详情」：以条目信息钉住 Blame 气泡（对齐参考版 data-hist-act=detail）
function historyShowDetail(c: FileHistoryCommit, ev: MouseEvent): void {
  if (!compareStore.params) return;
  const info: BlameLineInfo = {
    line: 0,
    hash: c.hash,
    shortHash: c.shortHash || c.hash.slice(0, 7),
    author: c.author,
    authorMail: c.authorMail,
    authorTime: Number(c.authorTime) || 0,
    summary: c.subject,
    isUncommitted: false,
    isSelf: Boolean(c.isSelf),
  };
  const el = ev.currentTarget as HTMLElement | null;
  showBlamePopoverAt(info, el, c.fileAtCommit || compareStore.params.file, true, false);
}

function pickRef(refValue: string): void {
  if (!compareStore.params || !refPickerSide.value) return;
  const next = { ...compareStore.params };
  if (refPickerSide.value === 'left') next.leftRef = refValue;
  else next.rightRef = refValue;
  // 纯基线切换保留当前浏览位置
  pendingPreserveTop = bodyRef.value?.scrollTop ?? null;
  refPickerSide.value = null;
  loadCompareData(next);
}

function swapRefs(): void {
  if (!compareStore.params || !compareStore.data) return;
  const curLeft = compareStore.params.leftRef || compareStore.data.leftRef || 'HEAD';
  const curRight = compareStore.params.rightRef || compareStore.data.rightRef || 'WORKTREE';
  // THEIRS 基线无法反向作为 left 读取（对齐参考版守卫）
  if (curLeft === 'THEIRS' || curRight === 'THEIRS') {
    showToast('冲突 THEIRS 视图不支持互换基线', 'warn');
    return;
  }
  pendingPreserveTop = bodyRef.value?.scrollTop ?? null;
  loadCompareData({
    ...compareStore.params,
    leftRef: curRight,
    rightRef: curLeft,
  });
}

let confirmRevertTimer: number | null = null;

function toggleConflictView(): void {
  if (!compareStore.params?.conflict) return;
  const cur = compareStore.params.conflictView || 'ours-working';
  const next = cur === 'ours-theirs' ? 'ours-working' : 'ours-theirs';
  loadCompareData({ ...compareStore.params, conflictView: next });
}

const revertingBlockId = ref<number | null>(null);

async function handleRevertHunk(blk: ChangeBlock): Promise<void> {
  if (revertingBlockId.value !== null) return;
  if (confirmRevertBlockId.value !== blk.blockId) {
    confirmRevertBlockId.value = blk.blockId;
    if (confirmRevertTimer !== null) window.clearTimeout(confirmRevertTimer);
    confirmRevertTimer = window.setTimeout(() => {
      confirmRevertBlockId.value = null;
      confirmRevertTimer = null;
    }, 3000);
    return;
  }
  if (confirmRevertTimer !== null) {
    window.clearTimeout(confirmRevertTimer);
    confirmRevertTimer = null;
  }
  confirmRevertBlockId.value = null;
  revertingBlockId.value = blk.blockId;
  const prevTop = bodyRef.value?.scrollTop ?? 0;
  pendingPreserveTop = prevTop;
  try {
    await revertCompareHunk({
      rightStartLine: blk.newStart,
      rightDeleteCount: blk.newCount,
      expectedRightLines: blk.rightLines,
      leftLines: blk.leftLines,
    });
  } finally {
    revertingBlockId.value = null;
  }
}

function blameInfoFor(row: SbsRow, side: 'left' | 'right'): BlameLineInfo | null {
  // 对齐参考版 getBlameForSide：本侧无行号时回退另一侧
  if (side === 'right') {
    return (row.rightNo && compareStore.blameByLine[row.rightNo])
      || (row.leftNo && compareStore.blameLeftByLine[row.leftNo])
      || null;
  }
  return (row.leftNo && compareStore.blameLeftByLine[row.leftNo])
    || (row.rightNo && compareStore.blameByLine[row.rightNo])
    || null;
}

let popoverHideTimer: number | null = null;

function cancelPopoverHide(): void {
  if (popoverHideTimer !== null) {
    window.clearTimeout(popoverHideTimer);
    popoverHideTimer = null;
  }
}

function scheduleHideBlamePopover(): void {
  if (popoverPinned.value) return;
  cancelPopoverHide();
  popoverHideTimer = window.setTimeout(() => {
    popoverHideTimer = null;
    if (!popoverPinned.value) {
      closeBlamePopover();
    }
  }, 220);
}

// 对齐参考版：鼠标悬停代码行只显示行内 Blame 灰字，不再弹出详情浮层
function onRowMouseEnter(row: SbsRow, side: 'left' | 'right'): void {
  hoverKey.value = `${side}:${row.idx}`;
}

// 对齐参考版 bodyEl mouseover/mouseout：只有悬停到 .inline-blame 标注文字上才延迟弹出浮层
function onInlineBlameEnter(row: SbsRow, side: 'left' | 'right', ev: MouseEvent): void {
  if (!compareStore.blameEnabled) return;
  const info = blameInfoFor(row, side);
  if (!info) return;
  cancelPopoverHide();
  cancelHoverPopover();
  const anchor = ev.currentTarget as HTMLElement;
  hoverTimer = window.setTimeout(() => {
    hoverTimer = null;
    showBlamePopoverAt(info, anchor, '', false, true);
  }, 550);
}

function onInlineBlameLeave(): void {
  cancelHoverPopover();
  scheduleHideBlamePopover();
}

// 对齐参考版 showBlamePopoverFor + positionFloatingBox：锚点定位、真实宽高贴合、可钉住且随滚动/内容变化跟随
function showBlamePopoverAt(
  info: BlameLineInfo,
  anchor: HTMLElement | null,
  fileOverride = '',
  pin = false,
  preferAbove = true,
): void {
  cancelPopoverHide();
  cancelHoverPopover();
  popoverPinned.value = pin;
  popoverLine.value = info;
  popoverFile.value = fileOverride || info.filename || compareStore.params?.file || '';
  filesExpanded.value = false;
  blameDetail.value = null;
  popoverAnchorEl = anchor;
  popoverPreferAbove = preferAbove;
  popoverAnchorRect = anchor && anchor.isConnected ? anchor.getBoundingClientRect() : null;
  if (popoverAnchorRect) positionPopoverAround(popoverAnchorRect, popoverPreferAbove);
  nextTick(() => repositionPopover());
  if (!info.isUncommitted) loadBlameDetail(info);
}

function repositionPopover(): void {
  if (!popoverLine.value) return;
  if (popoverAnchorEl && popoverAnchorEl.isConnected) {
    const r = popoverAnchorEl.getBoundingClientRect();
    // 若锚点已被滚出视口或尺寸归零，回退上次有效 rect（悬浮态会先关闭）
    if (r.width > 0 || r.height > 0) popoverAnchorRect = r;
  }
  if (popoverAnchorRect) positionPopoverAround(popoverAnchorRect, popoverPreferAbove);
}

function positionPopoverAround(rect: DOMRect, preferAbove = true): void {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const el = popoverEl.value;
  const bw = (el && el.offsetWidth) || Math.min(420, vw - 24);
  const bh = (el && el.offsetHeight) || 220;

  let x = rect.left;
  if (x + bw > vw - 12) x = Math.max(12, vw - bw - 12);
  if (x < 12) x = 12;

  let y: number;
  if (preferAbove && rect.top - bh - 8 >= 12) {
    y = rect.top - bh - 8;
  } else if (rect.bottom + bh + 8 <= vh - 12) {
    y = rect.bottom + 8;
  } else {
    y = Math.max(12, vh - bh - 12);
  }
  popoverPos.value = { x: Math.round(x), y: Math.round(y) };
}

function closeBlamePopover(): void {
  cancelPopoverHide();
  cancelHoverPopover();
  popoverPinned.value = false;
  filesExpanded.value = false;
  popoverLine.value = null;
  blameDetail.value = null;
  popoverAnchorEl = null;
  popoverAnchorRect = null;
}

function hidePopoverOnLeave(): void {
  scheduleHideBlamePopover();
}

// 对齐参考版 formatCommitBodyHtml：转义后把 -/* 列表转为 <ul><li>，普通行转为 <p>
function formatCommitBodyHtml(body: string): string {
  const raw = String(body || '').trim();
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  let html = '';
  let inList = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) { html += '</ul>'; inList = false; }
      continue;
    }
    const bulletM = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletM) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${escapeHtml(bulletM[1])}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<p>${escapeHtml(trimmed)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

const popoverBodyHtml = computed(() => formatCommitBodyHtml(String(blameDetail.value?.body || '')));

const popoverIsSelf = computed(() => Boolean(popoverLine.value?.isSelf || popoverLine.value?.isUncommitted));
const popoverRawAuthor = computed(() => blameDetail.value?.author || popoverLine.value?.author || '');
const popoverAuthorLabel = computed(() => {
  if (!popoverLine.value) return '';
  return popoverIsSelf.value ? '你' : popoverRawAuthor.value;
});
const popoverAuthorTitle = computed(() => {
  if (!popoverLine.value) return '';
  if (popoverLine.value.isUncommitted) return '工作区本地未提交改动';
  return popoverRawAuthor.value;
});
const popoverAvatarSrc = computed(() => {
  const info = popoverLine.value;
  if (!info) return getQuirkyAvatarDataUri('anonymous');
  let seed = blameDetail.value?.authorMail || info.authorMail || blameDetail.value?.author || info.author || '';
  if (info.isUncommitted && !seed) {
    const selfEntry = Object.values(compareStore.blameByLine || {}).find((b) => b && b.isSelf && !b.isUncommitted);
    if (selfEntry) seed = selfEntry.authorMail || selfEntry.author || '';
  }
  return getQuirkyAvatarDataUri(seed || (info.isSelf || info.isUncommitted ? 'self' : 'anonymous'));
});

function bpCurrentHash(): string {
  return String((blameDetail.value && blameDetail.value.hash) || popoverLine.value?.hash || '');
}

// 工具条动作：查看改动 / 对比工作区 / 上一版 / 在历史记录中定位 / 打开提交内单文件（对齐参考版 data-act 分发）
function bpViewCommit(): void {
  if (!compareStore.params || !popoverLine.value) return;
  const hash = bpCurrentHash();
  const parent = String(blameDetail.value?.parentHash || '');
  const fileAt = String(blameDetail.value?.fileInCommit || popoverFile.value || compareStore.params.file);
  closeBlamePopover();
  activeHistoryHash.value = hash;
  loadCompareData({
    ...compareStore.params,
    leftFile: fileAt,
    rightFile: fileAt,
    leftRef: parent || 'EMPTY',
    rightRef: hash,
    customBadge: `提交 ${hash.slice(0, 7)}`,
    staged: false,
    untracked: false,
    conflict: false,
  });
}

function bpCompareWorktree(): void {
  if (!compareStore.params || !popoverLine.value) return;
  const hash = bpCurrentHash();
  const fileAt = String(blameDetail.value?.fileInCommit || popoverFile.value || compareStore.params.file);
  closeBlamePopover();
  activeHistoryHash.value = hash;
  loadCompareData({
    ...compareStore.params,
    leftFile: fileAt,
    rightFile: compareStore.params.file,
    leftRef: hash,
    rightRef: 'WORKTREE',
    customBadge: `${hash.slice(0, 7)} vs 工作区`,
    staged: false,
    untracked: false,
    conflict: false,
  });
}

function bpViewPrev(): void {
  if (!compareStore.params) return;
  const parent = String(blameDetail.value?.parentHash || '');
  if (!parent) return;
  const fileAt = String(blameDetail.value?.fileInCommit || popoverFile.value || compareStore.params.file);
  closeBlamePopover();
  activeHistoryHash.value = parent;
  loadCompareData({
    ...compareStore.params,
    leftFile: fileAt,
    rightFile: fileAt,
    leftRef: `${parent}^`,
    rightRef: parent,
    customBadge: `上一版 ${parent.slice(0, 7)}`,
    staged: false,
    untracked: false,
    conflict: false,
  });
}

function bpOpenFile(f: { file: string }): void {
  if (!compareStore.params || !popoverLine.value || !f.file) return;
  const hash = bpCurrentHash();
  const parent = String(blameDetail.value?.parentHash || '');
  closeBlamePopover();
  activeHistoryHash.value = hash;
  loadCompareData({
    ...compareStore.params,
    file: f.file,
    leftFile: f.file,
    rightFile: f.file,
    leftRef: parent || 'EMPTY',
    rightRef: hash,
    customBadge: `提交 ${hash.slice(0, 7)}`,
    staged: false,
    untracked: false,
    conflict: false,
  });
}

function bpOpenHistory(): void {
  closeBlamePopover();
  compareStore.showHistory = true;
  if (!compareStore.history.length) loadCompareHistory(historyQuery.value);
}

// 对齐参考版 renderBlamePopoverContent：异步补 /api/blame-commit 详情（body/行片段/改动文件）
async function loadBlameDetail(info: BlameLineInfo): Promise<void> {
  if (!compareStore.params || !info.hash || info.isUncommitted) return;
  const seq = ++blameDetailSeq;
  const line = info.line || 0;
  const file = popoverFile.value || compareStore.params.file;
  const key = `${compareStore.params.workspace || ''}|${info.hash}|${file}|${line}`;
  const cached = blameDetailCache.get(key);
  if (cached) {
    blameDetail.value = cached;
    nextTick(() => repositionPopover());
    return;
  }
  try {
    const q = new URLSearchParams({
      workspace: compareStore.params.workspace || '',
      hash: info.hash,
      file,
      line: String(line),
    });
    const res = await apiGet<any>(`/api/blame-commit?${q.toString()}`);
    if (seq !== blameDetailSeq || popoverLine.value?.hash !== info.hash) return;
    if (res.ok) {
      cacheBlameDetail(key, res);
      blameDetail.value = res;
      nextTick(() => repositionPopover());
    }
  } catch {}
}

function cancelHoverPopover(): void {
  if (hoverTimer !== null) {
    window.clearTimeout(hoverTimer);
    hoverTimer = null;
  }
}

function onBodyScroll(): void {
  cancelHoverPopover();
  if (!popoverPinned.value) {
    closeBlamePopover();
  } else if (popoverLine.value) {
    repositionPopover();
  }
  updateMinimapViewport();
}

watch(filesExpanded, () => {
  if (popoverLine.value) nextTick(() => repositionPopover());
});

function formatBlameInline(info: BlameLineInfo): string {
  if (info.isUncommitted) return '你 · 未提交的更改';
  const author = info.isSelf ? '你' : info.author;
  const ago = formatTimeAgo(info.authorTime);
  const sum = (info.summary || '').slice(0, 42);
  return `${author}, ${ago} · ${sum}`;
}

async function copyCommitHash(hash: string): Promise<void> {
  if (await copyToClipboard(hash)) showToast(`已复制 ${hash.slice(0, 8)}`, 'ok');
}

function toggleFind(open?: boolean): void {
  compareStore.searchOpen = open !== undefined ? open : !compareStore.searchOpen;
  if (compareStore.searchOpen) {
    nextTick(() => findInputRef.value?.focus());
  }
}

function handleKeydown(e: KeyboardEvent): void {
  if (!compareStore.open) return;
  if (e.key === 'Escape') {
    if (refPickerSide.value) { refPickerSide.value = null; return; }
    if (popoverLine.value) { closeBlamePopover(); return; }
    if (compareStore.searchOpen) {
      compareStore.searchOpen = false;
      compareStore.searchQuery = '';
      return;
    }
    closeCompare();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    toggleFind();
  }
}

function handleDocMouseDown(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (refPickerSide.value && !t.closest('.ref-dropdown') && !t.closest('.ref-btn')) {
    refPickerSide.value = null;
  }
  if (popoverLine.value && !t.closest('.blame-popover') && !t.closest('.inline-blame')) {
    closeBlamePopover();
  }
}

let themeObserver: MutationObserver | null = null;
let disposeOrcaTheme: (() => void) | null = null;
onMounted(() => {
  syncTheme();
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', repositionPopover);
  document.addEventListener('mousedown', handleDocMouseDown);
  // 宿主切换深浅色时实时刷新差异视图的亮/暗配色。
  try {
    themeObserver = new MutationObserver(() => syncTheme());
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  } catch {}
  try {
    const sub = (window as any).sevmind?.on?.('theme', () => syncTheme());
    if (sub?.dispose) {
      disposeOrcaTheme = () => sub.dispose();
    }
  } catch {}
});
onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('resize', repositionPopover);
  document.removeEventListener('mousedown', handleDocMouseDown);
  themeObserver?.disconnect();
  themeObserver = null;
  disposeOrcaTheme?.();
  disposeOrcaTheme = null;
  if (hoverTimer !== null) { window.clearTimeout(hoverTimer); hoverTimer = null; }
  if (popoverHideTimer !== null) { window.clearTimeout(popoverHideTimer); popoverHideTimer = null; }
  if (confirmRevertTimer !== null) { window.clearTimeout(confirmRevertTimer); confirmRevertTimer = null; }
  if (histSearchTimer !== null) { window.clearTimeout(histSearchTimer); histSearchTimer = null; }
  if (focusBlockTimer !== null) { window.clearTimeout(focusBlockTimer); focusBlockTimer = null; }
  if (vpRaf) { window.cancelAnimationFrame(vpRaf); vpRaf = 0; }
});
</script>

<template>
  <Transition name="gb-modal">
    <div
      v-if="compareStore.open"
      class="cmp-overlay"
      :class="{ 'is-standalone': compareStore.standalone }"
      @click.self="!compareStore.standalone && closeCompare()"
    >
    <div class="cmp-shell" :class="{ 'is-light': isLightTheme }" :style="shellStyle">
      <header class="cmp-header">
        <div class="cmp-title-wrap">
          <span class="cmp-file" :title="compareStore.params?.file">{{ compareStore.params?.file }}</span>
          <span v-if="compareStore.params?.conflict" class="badge badge-red">冲突</span>
          <span v-else-if="compareStore.params?.staged" class="badge badge-green">暂存区</span>
          <span v-else-if="compareStore.params?.untracked" class="badge badge-blue">未跟踪</span>
          <span v-else-if="isCustomComparison" class="badge badge-blue">{{ compareStore.params?.customBadge || '自定义对比' }}</span>
          <span v-else class="badge badge-amber">工作区改动</span>
          <button
            v-if="compareStore.params?.conflict && !isCustomComparison"
            class="btn btn-xs"
            @click="toggleConflictView"
          >
            {{ (compareStore.params?.conflictView || 'ours-working') === 'ours-theirs' ? '切换：Ours vs 工作区' : '切换：Ours vs Theirs' }}
          </button>
          <button v-if="isCustomComparison && originParams" class="btn btn-xs" title="返回最初打开的工作区改动对比" @click="backToOrigin">
            ↩ 返回当前改动
          </button>
        </div>
        <div class="cmp-head-actions">
          <button
            class="btn btn-xs"
            title="在 IDE 中打开并定位到当前行"
            @click="openAndLocate"
          >
            ↗ 打开并定位
          </button>
          <button class="btn btn-xs" title="关闭 (Esc)" @click="closeCompare">✕</button>
        </div>
      </header>

      <div class="cmp-toolbar">
        <div class="cmp-tools-left">
          <button class="btn btn-xs" :class="{ 'btn-primary': compareStore.viewMode === 'sbs' }" title="左右双栏并排对比" @click="compareStore.viewMode = 'sbs'">
            双栏对比
          </button>
          <button class="btn btn-xs" :class="{ 'btn-primary': compareStore.viewMode === 'diff' }" title="仅查看 Unified Diff 差异" @click="compareStore.viewMode = 'diff'">
            仅看 Diff
          </button>
          <span class="cmp-tb-sep"></span>
          <button class="btn btn-xs" :class="{ 'btn-primary': compareStore.blameEnabled }" title="开启/关闭行级 Git Blame（点击代码行显示，悬停或点击标注查看详情）" @click="compareStore.blameEnabled = !compareStore.blameEnabled">
            Blame
          </button>
          <button class="btn btn-xs" :class="{ 'btn-primary': compareStore.showHistory }" title="展开/收起该文件的 Git 提交历史时间线" @click="toggleHistory">
            历史记录
          </button>
          <button class="btn btn-xs" :class="{ 'btn-primary': compareStore.searchOpen }" title="在当前文件中查找 (Cmd/Ctrl + F)" @click="toggleFind()">
            查找
          </button>
          <span class="cmp-tb-sep"></span>
          <button
            class="btn btn-xs"
            :class="{ 'btn-primary': compareStore.ignoreWs }"
            title="忽略空格与缩进差异 (-w)"
            @click="compareStore.ignoreWs = !compareStore.ignoreWs; reloadWithOptions()"
          >
            忽略空白
          </button>
          <button
            class="btn btn-xs"
            :class="{ 'btn-primary': compareStore.wordWrap }"
            title="切换自动折行"
            @click="compareStore.wordWrap = !compareStore.wordWrap; compareStore.wrapTouched = true"
          >
            折行
          </button>
        </div>

        <div class="cmp-tools-right">
          <span class="cmp-counter">
            第 {{ changeBlocks.length ? activeChangeIdx + 1 : 0 }} / {{ changeBlocks.length }} 处改动
          </span>
          <button class="btn btn-xs" :disabled="!changeBlocks.length" title="跳转到上一处改动" @click="jumpToChange(-1)">▲ 上一处</button>
          <button class="btn btn-xs" :disabled="!changeBlocks.length" title="跳转到下一处改动" @click="jumpToChange(1)">▼ 下一处</button>
        </div>
      </div>

      <!-- 内建查找条（区分大小写 + 计数 + 上/下跳转） -->
      <div v-if="compareStore.searchOpen" class="cmp-search-bar">
        <input
          ref="findInputRef"
          v-model="compareStore.searchQuery"
          class="input cmp-search-input"
          placeholder="查找代码（Enter 下一处，Shift+Enter 上一处，Esc 关闭）"
          @keydown.enter.exact.prevent="jumpToFind(1)"
          @keydown.shift.enter.prevent="jumpToFind(-1)"
        />
        <button class="btn btn-xs" :class="{ 'btn-primary': findCaseSensitive }" title="区分大小写" @click="findCaseSensitive = !findCaseSensitive">
          Aa
        </button>
        <span class="cmp-counter">
          {{ findMatchIndices.length ? activeFindIdx + 1 : 0 }} / {{ findMatchIndices.length }}
        </span>
        <button class="btn btn-xs" :disabled="!findMatchIndices.length" title="上一处 (Shift+Enter)" @click="jumpToFind(-1)">▲</button>
        <button class="btn btn-xs" :disabled="!findMatchIndices.length" title="下一处 (Enter)" @click="jumpToFind(1)">▼</button>
        <button class="btn btn-xs" title="关闭 (Esc)" @click="toggleFind(false); compareStore.searchQuery = ''">✕</button>
      </div>

      <div class="cmp-main">
        <!-- 文件历史抽屉（带搜索与刷新） -->
        <aside v-if="compareStore.showHistory" class="cmp-history">
          <div class="hist-head">
            <span>文件提交历史</span>
            <div class="hist-head-btns">
              <button class="btn btn-xs" :disabled="compareStore.historyLoading" title="刷新历史" @click="loadCompareHistory(historyQuery)">↻</button>
              <button class="btn btn-xs" title="收起" @click="compareStore.showHistory = false">✕</button>
            </div>
          </div>
          <input v-model="historyQuery" class="input hist-search" placeholder="搜索提交信息 / 作者 / Hash..." />
          <div
            class="hist-item"
            :class="{ 'is-active': !isCustomComparison }"
            @click="backToOrigin"
          >
            <div class="hist-subj">📍 当前工作区 / 初始对比</div>
            <div class="hist-meta"><span>返回最初打开的改动视图</span></div>
          </div>
          <div v-if="compareStore.historyLoading" class="empty-tip">加载中...</div>
          <div
            v-for="c in filteredHistory"
            :key="c.hash"
            class="hist-item"
            :class="{ 'is-active': isCustomComparison && c.hash === activeHistoryHash }"
            @click="compareCommit(c)"
          >
            <div class="hist-subj" :title="c.subject">{{ c.subject }}</div>
            <div class="hist-meta">
              <span class="mono">{{ c.shortHash || c.hash.slice(0, 7) }}</span>
              <span>· {{ c.author }} · {{ c.relTime }}</span>
              <span v-if="c.additions || c.deletions" class="hist-stat">
                <span class="hs-add">+{{ c.additions }}</span>
                <span class="hs-del">-{{ c.deletions }}</span>
              </span>
            </div>
            <div class="hist-actions">
              <button class="hist-act-btn" title="查看该提交自身的改动" @click.stop="compareCommit(c)">查看改动</button>
              <button class="hist-act-btn" title="该提交版本与当前工作区对比" @click.stop="historyVsWorktree(c)">与工作区对比</button>
              <button class="hist-act-btn" title="查看提交详情" @click.stop="historyShowDetail(c, $event)">提交详情</button>
            </div>
          </div>
          <button
            v-if="compareStore.historyHasMore && !compareStore.historyLoading"
            class="btn btn-xs"
            style="width:100%;margin-top:6px"
            @click="loadCompareHistory(historyQuery, true)"
          >
            加载更多历史记录
          </button>
        </aside>

        <!-- 代码对比主舞台 + 迷你标尺 -->
        <div class="cmp-stage">
          <div ref="bodyRef" class="cmp-body" :class="{ 'is-wrap': compareStore.wordWrap }" @scroll="onBodyScroll">
            <div v-if="compareStore.loading" class="empty-tip">正在加载文件内容...</div>
            <div v-else-if="compareStore.error" class="empty-tip">{{ compareStore.error }}</div>
            <div v-else-if="compareStore.data?.isBinary" class="empty-tip">二进制文件，暂不支持文本逐行对比</div>
            <template v-else-if="compareStore.data">
              <div v-if="compareStore.data.truncated" class="cmp-trunc-warn">
                ⚠️ 文件较大，已截断部分内容以保障对比性能
              </div>
              <!-- 左右基线切换头（unified 单栏时隐藏，对齐参考版 colsHead hidden） -->
              <div v-if="compareStore.viewMode === 'sbs'" class="cmp-col-headers">
                <div class="col-h">
                  <button class="ref-btn" title="点击切换左侧对比基线" @click="refPickerSide = refPickerSide === 'left' ? null : 'left'; refPickerQuery = ''">
                    <span>{{ compareStore.data.leftTitle || '对比基线 (HEAD / 暂存区)' }}</span>
                    <ChevronIcon :collapsed="refPickerSide !== 'left'" variant="inline" :size="12" />
                  </button>
                </div>
                <button class="swap-btn" title="互换左右对比基线" @click="swapRefs">⇄</button>
                <div class="col-h">
                  <button class="ref-btn" title="点击切换右侧对比基线" @click="refPickerSide = refPickerSide === 'right' ? null : 'right'; refPickerQuery = ''">
                    <span>{{ compareStore.data.rightTitle || '修改后 (工作区)' }}</span>
                    <ChevronIcon :collapsed="refPickerSide !== 'right'" variant="inline" :size="12" />
                  </button>
                </div>
              </div>

              <!-- 基线下拉选择器 -->
              <div v-if="refPickerSide && compareStore.viewMode === 'sbs'" class="ref-dropdown" :class="`is-${refPickerSide}`">
                <input v-model="refPickerQuery" class="input" placeholder="筛选分支或提交..." />
                <div class="ref-list">
                  <button
                    v-for="item in filteredRefs.slice(0, 80)"
                    :key="item.ref"
                    class="ref-opt"
                    @click="pickRef(item.ref)"
                  >
                    {{ item.label }}
                  </button>
                </div>
              </div>

              <!-- 真·unified 单栏视图（对齐参考版 renderDiffHtml：@@ 头/元信息/+/- 分类着色） -->
              <div v-if="compareStore.viewMode === 'diff'" class="unified-diff">
                <div
                  v-for="(ul, uIdx) in unifiedLines"
                  :key="uIdx"
                  class="diff-line"
                  :class="ul.cls"
                >{{ ul.text || ' ' }}</div>
                <div v-if="!unifiedLines.length" class="empty-tip">无差异</div>
              </div>
              <div v-else class="cmp-rows">
                <div
                  v-for="(row, dIdx) in displayedRows"
                  :key="row.idx"
                  :data-didx="dIdx"
                  class="sbs-row"
                  :class="[`is-${row.kind}`, { 'is-find-hit': findMatchSet.has(dIdx), 'is-find-active': findMatchIndices[activeFindIdx] === dIdx, 'is-selected': selectedRowIdx === row.idx, 'is-hunk-focus': focusedBlockId != null && row.blockId === focusedBlockId }]"
                >
                  <div
                    class="sbs-cell is-left"
                    :class="{ 'is-empty': row.leftNo === null }"
                    @mouseenter="onRowMouseEnter(row, 'left')"
                    @click="onRowClick(row, 'left')"
                  >
                    <span class="ln">{{ row.leftNo ?? '' }}</span>
                    <span class="code" v-html="row.leftHtml"></span>
                    <span
                      v-if="compareStore.blameEnabled && row.leftNo && (hoverKey === `left:${row.idx}` || (selectedRowIdx === row.idx && selectedSide === 'left')) && blameInfoFor(row, 'left')"
                      class="inline-blame"
                      title="悬停或点击查看提交详情"
                      @mouseenter="onInlineBlameEnter(row, 'left', $event)"
                      @mouseleave="onInlineBlameLeave"
                      @click.stop="showBlamePopoverAt(blameInfoFor(row, 'left')!, $event.currentTarget as HTMLElement, '', true, true)"
                    >
                      {{ formatBlameInline(blameInfoFor(row, 'left')!) }}
                    </span>
                  </div>
                  <div
                    class="sbs-cell is-right"
                    :class="{ 'is-empty': row.rightNo === null }"
                    @mouseenter="onRowMouseEnter(row, 'right')"
                    @click="onRowClick(row, 'right')"
                  >
                    <span class="ln">{{ row.rightNo ?? '' }}</span>
                    <span class="code" v-html="row.rightHtml"></span>
                    <button
                      v-if="compareStore.data.canRevertHunk && !compareStore.ignoreWs && changeBlockByFirstDisplayIdx.has(dIdx)"
                      class="revert-hunk-btn"
                      :class="{ 'is-confirm': confirmRevertBlockId === changeBlockByFirstDisplayIdx.get(dIdx)!.blockId }"
                      :disabled="revertingBlockId !== null"
                      title="撤销这一块改动"
                      @click.stop="handleRevertHunk(changeBlockByFirstDisplayIdx.get(dIdx)!)"
                    >
                      {{ revertingBlockId === changeBlockByFirstDisplayIdx.get(dIdx)!.blockId ? '撤销中…' : confirmRevertBlockId === changeBlockByFirstDisplayIdx.get(dIdx)!.blockId ? '确认撤销?' : '↩ 撤销' }}
                    </button>
                    <span
                      v-if="compareStore.blameEnabled && row.rightNo && (hoverKey === `right:${row.idx}` || (selectedRowIdx === row.idx && selectedSide === 'right')) && blameInfoFor(row, 'right')"
                      class="inline-blame"
                      title="悬停或点击查看提交详情"
                      @mouseenter="onInlineBlameEnter(row, 'right', $event)"
                      @mouseleave="onInlineBlameLeave"
                      @click.stop="showBlamePopoverAt(blameInfoFor(row, 'right')!, $event.currentTarget as HTMLElement, '', true, true)"
                    >
                      {{ formatBlameInline(blameInfoFor(row, 'right')!) }}
                    </span>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <!-- 迷你改动标尺（Minimap，连续同类聚合 + 视口指示；unified 隐藏） -->
          <div v-if="minimapMarkers.length && compareStore.viewMode === 'sbs'" class="minimap-bar" title="点击快速定位到对应位置" @click="onMinimapClick">
            <span
              v-for="m in minimapMarkers"
              :key="m.idx"
              class="mm-tick"
              :class="`is-${m.kind}`"
              :style="{ top: `${m.topPct}%`, height: `${m.hPct}%` }"
            ></span>
            <span class="mm-viewport" :style="{ top: `${viewportTop}%`, height: `${viewportH}%` }"></span>
          </div>
        </div>
      </div>

      <!-- GitLens 风格 Blame 悬浮详情卡（完整移植参考版：头像/工具条/行片段/文件列表/历史定位） -->
      <div
        v-if="popoverLine"
        ref="popoverEl"
        class="blame-popover"
        :style="{ left: `${popoverPos.x}px`, top: `${popoverPos.y}px` }"
        @mouseenter="cancelPopoverHide(); cancelHoverPopover()"
        @mouseleave="hidePopoverOnLeave"
      >
        <div class="bp-head">
          <img class="bp-avatar" :src="popoverAvatarSrc" :alt="popoverAuthorLabel" :title="popoverAuthorTitle" />
          <div class="bp-author-row">
            <span class="bp-author" :class="{ 'is-self': popoverIsSelf }" :title="popoverAuthorTitle">{{ popoverAuthorLabel }}</span>
            <span v-if="popoverLine.isUncommitted" class="bp-time">工作区本地改动</span>
            <template v-else>
              <span class="bp-time">🕒 {{ formatTimeAgo(blameDetail?.authorTime || popoverLine.authorTime) }}</span>
              <span class="bp-time-abs">({{ formatDateTime(blameDetail?.authorTime || popoverLine.authorTime) }})</span>
            </template>
            <button v-if="popoverPinned" class="bp-close" title="关闭" @click="closeBlamePopover">✕</button>
          </div>
        </div>
        <div class="bp-msg">
          <div class="bp-subject">{{ (blameDetail?.subject || popoverLine.summary) || '（无提交说明）' }}</div>
          <div v-if="popoverLine.isUncommitted" class="bp-body"><p>该行在本地工作区中被新增或修改，尚未生成 Git 提交记录。</p></div>
          <div v-else-if="blameDetail && popoverBodyHtml" class="bp-body" v-html="popoverBodyHtml"></div>
          <div v-else-if="!blameDetail" class="bp-loading">正在加载提交详情与该行改动…</div>
        </div>
        <template v-if="!popoverLine.isUncommitted">
          <div class="bp-toolbar">
            <button class="bp-hash-pill" :title="'点击复制完整 Hash：' + bpCurrentHash()" @click="copyCommitHash(bpCurrentHash())">○ {{ popoverLine.shortHash || bpCurrentHash().slice(0, 7) }}</button>
            <button class="bp-tool-btn" title="在当前窗口查看该次提交的变更" @click="bpViewCommit">查看改动</button>
            <button class="bp-tool-btn" title="将该次提交版本与当前工作区对比" @click="bpCompareWorktree">对比工作区</button>
            <button v-if="blameDetail && blameDetail.parentHash" class="bp-tool-btn" title="查看上一版提交" @click="bpViewPrev">上一版</button>
            <button v-if="blameDetail && blameDetail.changedFilesCount > 0" class="bp-tool-btn" title="展开本次提交修改的所有文件" @click="filesExpanded = !filesExpanded">文件 ({{ blameDetail.changedFilesCount }})</button>
          </div>
          <div v-if="blameDetail && blameDetail.lineSnippet && blameDetail.lineSnippet.length" class="bp-snippet">
            <div
              v-for="(sr, sIdx) in blameDetail.lineSnippet"
              :key="sIdx"
              class="bp-snip-row"
              :class="[`is-${sr.type}`, { 'is-target': sr.isTarget }]"
            >
              <span class="bp-snip-sign">{{ sr.type === 'add' ? '+' : sr.type === 'del' ? '-' : ' ' }}</span>
              <span>{{ sr.text }}</span>
            </div>
          </div>
          <div v-if="filesExpanded && blameDetail && blameDetail.files && blameDetail.files.length" class="bp-files">
            <div v-for="(f, fIdx) in blameDetail.files" :key="fIdx" class="bp-file-row" :title="f.file" @click="bpOpenFile(f)">
              <span class="bp-file-path">{{ f.file }}</span>
              <span class="bp-file-stat">
                <span class="hs-add">+{{ f.additions }}</span>
                <span class="hs-del">-{{ f.deletions }}</span>
              </span>
            </div>
          </div>
          <div class="bp-foot">
            <span>○ {{ popoverLine.shortHash || bpCurrentHash().slice(0, 7) }} 中的变更</span>
            <button class="bp-tool-btn" title="打开历史记录侧栏并定位到此提交" @click="bpOpenHistory">在历史记录中定位</button>
          </div>
        </template>
      </div>
    </div>
  </div>
  </Transition>
</template>

<style scoped>
.cmp-overlay {
  position: fixed;
  inset: 0;
  z-index: 2500;
  background: rgba(0, 0, 0, 0.65);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.cmp-overlay.is-standalone {
  padding: 0;
  background: var(--gb-bg);
}
html.light .cmp-overlay:not(.is-standalone) {
  background: var(--gb-mask);
}
.cmp-shell {
  width: 100%;
  height: 100%;
  background: var(--gb-bg);
  border: 1px solid var(--gb-border);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
  /* IDE 语法高亮配色（移植自 git-branches 暗色主题） */
  --ide-cmt: #6a9955;
  --ide-str: #ce9178;
  --ide-kw: #c586c0;
  --ide-decl: #569cd6;
  --ide-fn: #dcdcaa;
  --ide-type: #4ec9b0;
  --ide-const: #4fc1ff;
  --ide-attr: #9cdcfe;
  --ide-num: #b5cea8;
  --ide-punct: #808080;
  --ide-fg: var(--gb-fg);
}
.cmp-shell.is-light {
  --ide-cmt: #008000;
  --ide-str: #a31515;
  --ide-kw: #af00db;
  --ide-decl: #0000ff;
  --ide-fn: #795e26;
  --ide-type: #267f99;
  --ide-const: #0070c1;
  --ide-attr: #001080;
  --ide-num: #098658;
  --ide-punct: #666666;
}
/* v-html 注入的高亮节点不受 scoped 作用域影响，必须走 :deep() */
.cmp-shell :deep(.tok-cmt) { color: var(--ide-cmt); font-style: italic; }
.cmp-shell :deep(.tok-str) { color: var(--ide-str); }
.cmp-shell :deep(.tok-kw) { color: var(--ide-kw); }
.cmp-shell :deep(.tok-decl) { color: var(--ide-decl); }
.cmp-shell :deep(.tok-fn) { color: var(--ide-fn); }
.cmp-shell :deep(.tok-type) { color: var(--ide-type); }
.cmp-shell :deep(.tok-const) { color: var(--ide-const); }
.cmp-shell :deep(.tok-tag) { color: var(--ide-decl); }
.cmp-shell :deep(.tok-attr) { color: var(--ide-attr); }
.cmp-shell :deep(.tok-num) { color: var(--ide-num); }
.cmp-shell :deep(.tok-punct) { color: var(--ide-punct); }
.cmp-overlay.is-standalone .cmp-shell {
  border-radius: 0;
  border: none;
}
.cmp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--gb-border);
  flex-shrink: 0;
}
.cmp-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.cmp-file {
  font-family: var(--gb-font-mono);
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmp-head-actions {
  display: flex;
  gap: 5px;
  flex-shrink: 0;
}
.cmp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--gb-border);
  background: var(--gb-card);
  flex-shrink: 0;
}
.cmp-tools-left,
.cmp-tools-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.tb-chk { font-size: 11.5px; }
.cmp-counter { font-size: 11.5px; color: var(--gb-muted); }
.cmp-search-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--gb-border);
}
.cmp-search-input { max-width: 300px; }
.cmp-main {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.cmp-history {
  width: 245px;
  flex-shrink: 0;
  border-right: 1px solid var(--gb-border);
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.hist-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gb-muted);
}
.hist-head-btns { display: flex; gap: 4px; }
.hist-search { font-size: 11.5px; padding: 4px 6px; }
.hist-item {
  padding: 5px 7px;
  border-radius: 5px;
  border: 1px solid var(--gb-border);
  cursor: pointer;
}
.hist-item:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-primary);
}
.hist-subj {
  font-size: 11.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-meta { font-size: 10.5px; color: var(--gb-muted); margin-top: 2px; }
.hist-item.is-active { border-color: var(--gb-primary); background: var(--gb-tab-active); }
.hist-stat { margin-left: 4px; }
.hs-add { color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg)); }
.hs-del { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); }
.mono { font-family: var(--gb-font-mono); }

.cmp-stage {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  position: relative;
  overflow: hidden;
}
.cmp-body {
  flex: 1 1 0;
  min-width: 0;
  overflow: auto;
  font-family: var(--gb-font-mono);
  font-size: 12px;
  line-height: 1.55;
  position: relative;
}
.cmp-col-headers {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  position: sticky;
  top: 0;
  z-index: 4;
  background: var(--gb-card);
  border-bottom: 1px solid var(--gb-border);
  font-family: var(--gb-font-sans);
  font-size: 11.5px;
}
.col-h { padding: 3px 8px; min-width: 0; }
.ref-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 2px 6px;
  color: var(--gb-muted);
  font-size: 11.5px;
  cursor: pointer;
}
.ref-btn:hover {
  border-color: var(--gb-border);
  color: var(--gb-fg);
}
.swap-btn {
  background: transparent;
  border: 1px solid var(--gb-border);
  border-radius: 4px;
  color: var(--gb-muted);
  font-size: 11px;
  padding: 1px 6px;
  cursor: pointer;
}
.swap-btn:hover {
  border-color: var(--gb-primary);
  color: var(--gb-fg);
}
.ref-dropdown {
  position: sticky;
  top: 30px;
  z-index: 10;
  width: 280px;
  margin: 4px 10px;
  padding: 6px;
  border-radius: 7px;
  background: var(--gb-bg);
  border: 1px solid var(--gb-border);
  box-shadow: var(--gb-shadow-pop);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ref-dropdown.is-right { margin-left: auto; }
.ref-list {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ref-opt {
  text-align: left;
  padding: 4px 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--gb-fg);
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  cursor: pointer;
}
.ref-opt:hover { background: var(--gb-card-hover); }

.sbs-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.sbs-row:hover {
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
}
.sbs-row.is-find-hit {
  outline: 1px solid rgba(250, 204, 21, 0.35);
}
.sbs-row.is-find-active {
  background: rgba(250, 204, 21, 0.16) !important;
}
.sbs-row.is-selected .sbs-cell {
  background-image: linear-gradient(color-mix(in srgb, var(--gb-primary) 18%, transparent), color-mix(in srgb, var(--gb-primary) 18%, transparent));
}
.sbs-row.is-hunk-focus .sbs-cell.is-left {
  box-shadow: inset 2px 0 0 var(--gb-primary);
}
.unified-diff {
  font-family: var(--gb-font-mono);
  font-size: 12px;
  line-height: 1.55;
  padding-bottom: 24px;
}
.diff-line {
  white-space: pre-wrap;
  overflow-wrap: break-word;
  padding: 1px 10px;
  tab-size: var(--ide-tab-size, 2);
}
.diff-hunk { color: color-mix(in srgb, #0284c7 80%, var(--gb-fg)); background: rgba(56, 189, 248, 0.1); }
.diff-meta { color: var(--gb-muted); }
.diff-add { color: color-mix(in srgb, var(--gb-green) 78%, var(--gb-fg)); background: rgba(24, 160, 88, 0.16); }
.diff-del { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); background: rgba(208, 48, 80, 0.16); }
.sbs-cell {
  display: flex;
  align-items: stretch;
  min-width: 0;
  position: relative;
  overflow: hidden;
}
.sbs-cell.is-left { border-right: 1px solid var(--gb-border); }
.sbs-row.is-del .sbs-cell.is-left,
.sbs-row.is-mod .sbs-cell.is-left { background: rgba(208, 48, 80, 0.16); }
.sbs-row.is-add .sbs-cell.is-right,
.sbs-row.is-mod .sbs-cell.is-right { background: rgba(24, 160, 88, 0.16); }
.ln {
  width: 46px;
  flex-shrink: 0;
  text-align: right;
  padding: 1px 8px 1px 4px;
  color: var(--gb-subtle);
  user-select: none;
  border-right: 1px solid color-mix(in srgb, var(--gb-border) 55%, transparent);
  cursor: pointer;
  font-size: 11px;
}
.code {
  flex: 1;
  min-width: 0;
  padding: 1px 10px;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: normal;
  tab-size: var(--ide-tab-size, 2);
  color: var(--ide-fg);
}
.sbs-cell.is-empty {
  background: repeating-linear-gradient(
    -45deg,
    transparent,
    transparent 5px,
    color-mix(in srgb, var(--gb-fg) 3.5%, transparent) 5px,
    color-mix(in srgb, var(--gb-fg) 3.5%, transparent) 10px
  );
}
.cmp-body:not(.is-wrap) .code {
  white-space: pre;
  overflow-x: auto;
}
.revert-hunk-btn {
  position: absolute;
  top: 1px;
  right: 6px;
  z-index: 5;
  padding: 0 6px;
  height: 18px;
  line-height: 16px;
  border-radius: 3px;
  border: 1px solid var(--gb-border);
  background: var(--gb-bg);
  color: var(--gb-muted);
  font-family: var(--gb-font-sans);
  font-size: 10px;
  cursor: pointer;
  opacity: 0.25;
  transition: opacity 0.12s ease, color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.sbs-row:hover .revert-hunk-btn,
.revert-hunk-btn:hover,
.revert-hunk-btn.is-confirm {
  opacity: 1;
}
.revert-hunk-btn:hover {
  color: var(--gb-fg);
  border-color: var(--gb-primary);
}
.revert-hunk-btn.is-confirm {
  background: var(--gb-red);
  border-color: var(--gb-red);
  color: #fff;
}
.inline-blame {
  position: absolute;
  top: 1px;
  height: 19px;
  line-height: 19px;
  right: 10px;
  z-index: 3;
  display: block;
  font-family: var(--gb-font-sans);
  font-size: 11.5px;
  font-style: normal;
  color: color-mix(in srgb, var(--gb-muted) 62%, transparent);
  cursor: pointer;
  user-select: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
  border-radius: 3px;
  background: linear-gradient(90deg, transparent 0%, var(--gb-bg) 22px);
  padding-left: 24px;
  padding-right: 6px;
  max-width: min(280px, 48%);
  transition: color 0.12s ease;
}
.inline-blame:hover {
  color: color-mix(in srgb, var(--gb-fg) 88%, transparent);
}
.sbs-row:has(.revert-hunk-btn) .inline-blame {
  right: 68px;
}
.minimap-bar {
  width: 10px;
  flex-shrink: 0;
  border-left: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 3%, var(--gb-bg));
  position: relative;
  cursor: pointer;
}
.mm-tick {
  position: absolute;
  left: 1px;
  right: 1px;
  height: 3px;
  border-radius: 1px;
}
.mm-tick.is-add { background: #34d399; }
.mm-tick.is-del { background: #fb7185; }
.mm-tick.is-mod { background: #60a5fa; }
.mm-viewport {
  position: absolute;
  left: 0;
  right: 0;
  min-height: 3px;
  background: color-mix(in srgb, var(--gb-fg) 14%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gb-fg) 24%, transparent);
  pointer-events: none;
}

.blame-popover {
  position: fixed;
  z-index: 2600;
  width: 420px;
  max-width: min(440px, calc(100vw - 20px));
  max-height: min(480px, calc(100vh - 24px));
  overflow-y: auto;
  border-radius: 8px;
  background: var(--gb-bg);
  border: 1px solid var(--gb-border);
  box-shadow: var(--gb-shadow-pop);
  font-size: 12px;
}
.bp-head { display: flex; align-items: center; gap: 9px; padding: 11px 13px 8px; }
.bp-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: block;
  object-fit: cover;
  flex-shrink: 0;
  user-select: none;
  border: 1px solid color-mix(in srgb, var(--gb-fg) 14%, transparent);
}
.bp-author-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; min-width: 0; flex: 1; }
.bp-author { font-weight: 600; color: var(--gb-primary-text); }
.bp-author.is-self { color: var(--gb-primary); }
.bp-time { color: var(--gb-fg); font-size: 11.5px; }
.bp-time-abs { color: var(--gb-muted); font-style: italic; font-size: 11px; }
.bp-close { margin-left: auto; border: none; background: transparent; color: var(--gb-muted); cursor: pointer; font-size: 11px; padding: 0 2px; }
.bp-close:hover { color: var(--gb-fg); }
.bp-msg { padding: 0 13px 10px; word-break: break-word; }
.bp-subject { font-weight: 600; color: var(--gb-fg); margin-bottom: 4px; }
.bp-body { color: color-mix(in srgb, var(--gb-fg) 88%, transparent); font-size: 11.5px; }
.bp-body :deep(p) { margin: 3px 0; white-space: pre-wrap; word-break: break-word; }
.bp-body :deep(ul) { margin: 4px 0 0; padding-left: 16px; }
.bp-body :deep(li) { margin: 2px 0; }
.bp-body { max-height: 140px; overflow: auto; }
.cmp-tb-sep { width: 1px; height: 14px; background: var(--gb-border); margin: 0 2px; flex-shrink: 0; }
.bp-loading { color: var(--gb-muted); font-size: 11px; }
.bp-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding: 6px 10px;
  margin: 0 11px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--gb-fg) 5%, var(--gb-bg));
  border: 1px solid var(--gb-border);
}
.bp-hash-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  color: var(--gb-primary-text);
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  border: none;
}
.bp-hash-pill:hover { background: color-mix(in srgb, var(--gb-primary) 26%, transparent); }
.bp-tool-btn {
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--gb-fg);
  font-size: 11px;
  cursor: pointer;
}
.bp-tool-btn:hover { background: color-mix(in srgb, var(--gb-fg) 8%, transparent); border-color: var(--gb-border); color: var(--gb-primary-text); }
.bp-snippet {
  border-top: 1px solid var(--gb-border);
  padding: 6px 0;
  font-family: var(--gb-font-mono);
  font-size: 11px;
  background: color-mix(in srgb, var(--gb-fg) 3%, transparent);
  overflow-x: auto;
}
.bp-snip-row { display: flex; padding: 1px 12px; white-space: pre; }
.bp-snip-row.is-add { background: color-mix(in srgb, var(--gb-green) 14%, transparent); color: color-mix(in srgb, var(--gb-green) 85%, var(--gb-fg)); }
.bp-snip-row.is-del { background: color-mix(in srgb, var(--gb-red) 14%, transparent); color: color-mix(in srgb, var(--gb-red) 85%, var(--gb-fg)); }
.bp-snip-row.is-target { font-weight: 600; }
.bp-snip-sign { width: 14px; flex-shrink: 0; user-select: none; }
.bp-files {
  border-top: 1px solid var(--gb-border);
  max-height: 165px;
  overflow-y: auto;
  padding: 4px 6px;
}
.bp-file-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 7px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 11px;
  font-family: var(--gb-font-mono);
}
.bp-file-row:hover { background: color-mix(in srgb, var(--gb-fg) 8%, transparent); color: var(--gb-primary-text); }
.bp-file-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bp-file-stat { flex-shrink: 0; }
.bp-foot {
  border-top: 1px solid var(--gb-border);
  padding: 7px 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--gb-muted);
}
.hist-actions { display: flex; gap: 4px; margin-top: 4px; }
.hist-act-btn {
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  font-size: 10.5px;
  cursor: pointer;
}
.hist-act-btn:hover { color: var(--gb-primary-text); border-color: var(--gb-primary); }
</style>
