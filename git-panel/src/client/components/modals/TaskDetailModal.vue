<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost, copyToClipboard, openExternalUrl } from '@/api/client';
import { repoStore } from '@/stores/repo';
import { showToast } from '@/stores/toast';

const CACHE_TTL_MS = 30 * 1000;
const cache = new Map<string, { detail: any; at: number }>();
const attachmentDataUrlCache = new Map<string, string>();

type RichSegment =
  | { type: 'text'; text: string }
  | { type: 'image'; alt: string; src: string; attachmentId?: string };

const bodyRef = ref<HTMLElement | null>(null);
const loading = ref(false);
const detail = ref<any>(null);
const errorMsg = ref('');
const attachmentState = ref<Record<string, { status: 'loading' | 'ok' | 'error'; dataUrl?: string; error?: string }>>({});
const lightboxImg = ref<{ src: string; alt: string } | null>(null);
const lightboxStageRef = ref<HTMLElement | null>(null);
const lbScale = ref(1);
const lbFitScale = ref(1);
const lbTx = ref(0);
const lbTy = ref(0);
const lbNatural = ref({ w: 0, h: 0 });
const lbDragging = ref(false);
let lbDragStart = { x: 0, y: 0, tx: 0, ty: 0 };

const LB_MIN_SCALE = 0.1;
const LB_MAX_SCALE = 6;

let loadSeq = 0;

function sanitizePlainText(text: string): string {
  return String(text || '')
    .replace(/\{color(?::[^}]*)?\}/gi, '')
    .replace(/\{\/color\}/gi, '');
}

function parseRichSegments(raw: any): RichSegment[] {
  const str = String(raw ?? '');
  if (!str) return [];
  const segs: RichSegment[] = [];
  const imgRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = imgRe.exec(str)) !== null) {
    if (m.index > lastIdx) {
      const t = sanitizePlainText(str.slice(lastIdx, m.index));
      if (t) segs.push({ type: 'text', text: t });
    }
    const alt = String(m[1] || '').trim();
    const rawSrc = String(m[2] || '').trim();
    if (/^attachment:[a-zA-Z0-9_-]{4,128}$/i.test(rawSrc)) {
      const attachmentId = rawSrc.slice('attachment:'.length);
      segs.push({ type: 'image', alt: alt || '附件图片', src: rawSrc, attachmentId });
    } else if (/^https?:\/\//i.test(rawSrc)) {
      segs.push({ type: 'image', alt: alt || '图片', src: rawSrc });
    } else {
      segs.push({ type: 'text', text: m[0] });
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    const tail = sanitizePlainText(str.slice(lastIdx));
    if (tail) segs.push({ type: 'text', text: tail });
  }
  return segs;
}

function collectAttachmentIds(d: any): string[] {
  if (!d) return [];
  const texts: string[] = [];
  const add = (v: any) => {
    if (typeof v === 'string' && v.includes('attachment:')) texts.push(v);
  };
  add(d.description);
  add(d.actualResult);
  add(d.expectedResult);
  add(d.acceptance);
  add(d.parent?.description);
  if (Array.isArray(d.requirement?.sections)) {
    for (const sec of d.requirement.sections) add(sec?.body);
  }
  add(d.pool?.description);
  add(d.pool?.acceptance);
  if (Array.isArray(d.pool?.analyses)) {
    for (const an of d.pool.analyses) {
      add(an?.summary);
      add(an?.prdMarkdown);
    }
  }
  const ids = new Set<string>();
  const re = /!\[[^\]]*\]\(attachment:([a-zA-Z0-9_-]{4,128})\)/gi;
  for (const t of texts) {
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(t)) !== null) {
      ids.add(m[1]);
    }
  }
  return Array.from(ids);
}

async function fetchAttachmentImage(attachmentId: string, force = false): Promise<void> {
  if (!attachmentId) return;
  if (!force) {
    const cached = attachmentDataUrlCache.get(attachmentId);
    if (cached) {
      attachmentState.value = { ...attachmentState.value, [attachmentId]: { status: 'ok', dataUrl: cached } };
      return;
    }
    if (attachmentState.value[attachmentId]?.status === 'loading') return;
  }
  attachmentState.value = { ...attachmentState.value, [attachmentId]: { status: 'loading' } };
  try {
    const res = await apiPost('/api/zentao/attachment', { attachmentId });
    if (res.ok && res.dataUrl) {
      attachmentDataUrlCache.set(attachmentId, res.dataUrl);
      attachmentState.value = { ...attachmentState.value, [attachmentId]: { status: 'ok', dataUrl: res.dataUrl } };
    } else {
      attachmentState.value = {
        ...attachmentState.value,
        [attachmentId]: { status: 'error', error: res.error || '图片加载失败' },
      };
    }
  } catch (err: any) {
    attachmentState.value = {
      ...attachmentState.value,
      [attachmentId]: { status: 'error', error: err?.message || '图片加载失败' },
    };
  }
}

function hydrateAttachments(d: any, force = false): void {
  const ids = collectAttachmentIds(d);
  for (const id of ids) {
    void fetchAttachmentImage(id, force);
  }
}

function resolveSegmentImgSrc(seg: RichSegment): string {
  if (seg.type !== 'image') return '';
  if (!seg.attachmentId) return seg.src;
  const st = attachmentState.value[seg.attachmentId];
  return st?.status === 'ok' && st.dataUrl ? st.dataUrl : '';
}

function clampLbScale(s: number): number {
  return Math.min(LB_MAX_SCALE, Math.max(LB_MIN_SCALE, s));
}

function resetLightboxTransform(mode: 'fit' | 'actual' | 'auto' = 'fit'): void {
  const stage = lightboxStageRef.value;
  const { w: natW, h: natH } = lbNatural.value;
  if (!stage || !natW || !natH) {
    lbScale.value = 1;
    lbFitScale.value = 1;
    lbTx.value = 0;
    lbTy.value = 0;
    return;
  }
  const pad = 24;
  const sw = Math.max(120, stage.clientWidth - pad);
  const sh = Math.max(120, stage.clientHeight - pad);
  const fit = clampLbScale(Math.min(1, sw / natW, sh / natH));
  lbFitScale.value = fit;

  if (mode === 'actual') {
    lbScale.value = 1;
    lbTx.value = 0;
    lbTy.value = natH > sh ? Math.round((natH - sh) / 2) : 0;
    return;
  }
  if (mode === 'auto' && natH > natW * 1.8 && fit < 0.55) {
    // 超长截图（如 PRD 长图）打开时按适应宽度清晰展示，顶部对齐便于直接阅读
    const widthScale = clampLbScale(Math.min(1, sw / natW));
    lbScale.value = widthScale;
    lbTx.value = 0;
    const scaledH = natH * widthScale;
    lbTy.value = scaledH > sh ? Math.round((scaledH - sh) / 2) : 0;
    return;
  }
  lbScale.value = fit;
  lbTx.value = 0;
  lbTy.value = 0;
}

function onLightboxImgLoad(e: Event): void {
  const img = e.target as HTMLImageElement | null;
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  lbNatural.value = { w: img.naturalWidth, h: img.naturalHeight };
  resetLightboxTransform('auto');
}

function zoomLightboxAt(nextScaleRaw: number, clientX?: number, clientY?: number): void {
  const oldScale = lbScale.value || 1;
  const nextScale = clampLbScale(nextScaleRaw);
  if (Math.abs(nextScale - oldScale) < 0.001) return;
  const stage = lightboxStageRef.value;
  if (stage && clientX !== undefined && clientY !== undefined) {
    const rect = stage.getBoundingClientRect();
    const mx = clientX - (rect.left + rect.width / 2);
    const my = clientY - (rect.top + rect.height / 2);
    const ratio = nextScale / oldScale;
    lbTx.value = mx - (mx - lbTx.value) * ratio;
    lbTy.value = my - (my - lbTy.value) * ratio;
  } else {
    const ratio = nextScale / oldScale;
    lbTx.value *= ratio;
    lbTy.value *= ratio;
  }
  lbScale.value = nextScale;
}

function stepLightboxZoom(factor: number): void {
  zoomLightboxAt(lbScale.value * factor);
}

function onLightboxWheel(e: WheelEvent): void {
  if (!lightboxImg.value) return;
  // 兼容 macOS 触控板细粒度 deltaY 与 Windows 鼠标离散滚轮
  const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
  const clamped = Math.max(-160, Math.min(160, delta));
  const factor = Math.exp(-clamped * 0.0028);
  zoomLightboxAt(lbScale.value * factor, e.clientX, e.clientY);
}

function onLightboxPointerDown(e: PointerEvent): void {
  if (e.button !== 0 || !lightboxImg.value) return;
  e.preventDefault();
  lbDragging.value = true;
  lbDragStart = { x: e.clientX, y: e.clientY, tx: lbTx.value, ty: lbTy.value };
  window.addEventListener('pointermove', onLightboxPointerMove);
  window.addEventListener('pointerup', onLightboxPointerUp);
  window.addEventListener('pointercancel', onLightboxPointerUp);
}

function onLightboxPointerMove(e: PointerEvent): void {
  if (!lbDragging.value) return;
  lbTx.value = lbDragStart.tx + (e.clientX - lbDragStart.x);
  lbTy.value = lbDragStart.ty + (e.clientY - lbDragStart.y);
}

function onLightboxPointerUp(): void {
  if (!lbDragging.value) return;
  lbDragging.value = false;
  window.removeEventListener('pointermove', onLightboxPointerMove);
  window.removeEventListener('pointerup', onLightboxPointerUp);
  window.removeEventListener('pointercancel', onLightboxPointerUp);
}

function onLightboxDblClick(e: MouseEvent): void {
  const fit = lbFitScale.value || 1;
  if (Math.abs(lbScale.value - fit) < 0.06) {
    const target = Math.max(1, Math.min(2.5, fit * 2.2));
    zoomLightboxAt(target, e.clientX, e.clientY);
  } else {
    resetLightboxTransform('fit');
  }
}

function openLightbox(src: string, alt: string): void {
  if (!src) return;
  lbNatural.value = { w: 0, h: 0 };
  lbScale.value = 1;
  lbFitScale.value = 1;
  lbTx.value = 0;
  lbTy.value = 0;
  lightboxImg.value = { src, alt };
}

function closeLightbox(): void {
  onLightboxPointerUp();
  lightboxImg.value = null;
}

async function loadDetail(force = false): Promise<void> {
  const item = repoStore.taskDetailItem;
  if (!item?.id) {
    errorMsg.value = '无效的任务 ID';
    return;
  }
  const seq = ++loadSeq;
  const key = `${item.type || 'task'}:${item.id}`;
  const cached = cache.get(key);
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    detail.value = cached.detail;
    hydrateAttachments(cached.detail, false);
    loading.value = false;
    errorMsg.value = '';
    return;
  }

  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await apiPost('/api/zentao/detail', {
      workspace: repoStore.repo?.repoRoot || repoStore.activeWorkspace,
      item,
      force,
    });
    if (seq !== loadSeq) return;
    if (res.ok && res.detail) {
      detail.value = res.detail;
      cache.set(key, { detail: res.detail, at: Date.now() });
      hydrateAttachments(res.detail, force);
    } else {
      errorMsg.value = res.error || '拉取任务明细失败';
    }
  } catch (err: any) {
    if (seq !== loadSeq) return;
    errorMsg.value = err?.message || '拉取任务明细失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(
  () => repoStore.taskDetailItem,
  async (val) => {
    detail.value = null;
    errorMsg.value = '';
    if (!val) return;
    await nextTick();
    if (bodyRef.value) bodyRef.value.scrollTop = 0;
    loadDetail(false);
  },
);

function close(): void {
  closeLightbox();
  repoStore.taskDetailItem = null;
}

function onKeydown(e: KeyboardEvent): void {
  if (lightboxImg.value) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeLightbox();
      return;
    }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      e.stopPropagation();
      stepLightboxZoom(1.25);
      return;
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      e.stopPropagation();
      stepLightboxZoom(0.8);
      return;
    }
    if (e.key === '0') {
      e.preventDefault();
      e.stopPropagation();
      resetLightboxTransform('fit');
      return;
    }
    if (e.key === '1') {
      e.preventDefault();
      e.stopPropagation();
      resetLightboxTransform('actual');
      return;
    }
  }
  if (repoStore.taskDetailItem && e.key === 'Escape') {
    e.stopPropagation();
    close();
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
});
onUnmounted(() => {
  loadSeq += 1;
  onLightboxPointerUp();
  window.removeEventListener('keydown', onKeydown);
});

async function copyAll(): Promise<void> {
  const txt = detail.value?.markdown || '';
  if (!txt) return;
  if (await copyToClipboard(txt)) showToast('已复制任务明细（Markdown）', 'ok');
}

function metaChips(): Array<{ label: string; value: string; isCode?: boolean }> {
  const d = detail.value;
  if (!d) return [];
  const chips: Array<{ label: string; value: string; isCode?: boolean }> = [];
  const push = (label: string, value: any, isCode = false): void => {
    const v = value == null ? '' : String(value);
    if (v.trim()) chips.push({ label, value: v.trim(), isCode });
  };
  push('关联需求', d.requirement ? [d.requirement.code, d.requirement.title].filter(Boolean).join(' ') : '');
  push('排期', d.startDate || d.endDate ? `${d.startDate || '?'} ~ ${d.endDate || '?'}` : '');
  push('预估工时', d.estimateHours ? `${d.estimateHours}h` : '');
  push('基线分支', d.baseBranch, true);
  push('环境', d.environment);
  push('负责人', d.assigneeName);
  push('创建人', d.createdByName);
  push('解决状态', d.resolution);
  return chips;
}

function displayItem(): any {
  return detail.value || repoStore.taskDetailItem || {};
}

function displayCode(): string {
  const d = displayItem();
  return d.displayId || d.code || (d.id ? String(d.id).slice(0, 8) : '');
}

function canReassignCurrent(): boolean {
  const d = displayItem();
  if (d.type !== 'bug' || d.provider === 'zentao') return false;
  if (String(d.status || '').trim().toLowerCase() !== 'active') return false;
  const selfId = String(repoStore.repo?.taskSource?.assigneeId || '').trim();
  const aid = String(d.assigneeId || repoStore.taskDetailItem?.assigneeId || '').trim();
  if (selfId && aid && aid !== selfId) return false;
  return true;
}

function openReassignFromDetail(): void {
  const targetItem = repoStore.taskDetailItem;
  if (!targetItem) return;
  const merged = {
    ...targetItem,
    ...(detail.value ? {
      title: detail.value.title || targetItem.title,
      code: detail.value.code || targetItem.code,
      displayId: detail.value.displayId || targetItem.displayId,
      projectId: detail.value.projectId || targetItem.projectId,
      assigneeName: detail.value.assigneeName || targetItem.assigneeName,
    } : {}),
  };
  close();
  repoStore.taskCompleteTarget = {
    branch: repoStore.repo?.currentBranch || '',
    workspace: repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item: merged,
    mode: 'reassign',
  };
}

function externalUrl(): string {
  const d = displayItem();
  return d.url || d.baseUrl || '';
}
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="repoStore.taskDetailItem" class="gb-modal-mask" style="z-index:10020" @click.self="close">
      <div class="gb-modal gb-td-modal" role="dialog" aria-modal="true" aria-labelledby="tdModalTitle">
        <div class="gb-modal-head">
          <div class="td-head-left">
            <span class="zt-kind-tag" :class="displayItem().type === 'bug' ? 'is-bug' : 'is-task'">
              {{ displayItem().type === 'bug' ? 'Bug' : '需求任务' }}
            </span>
            <span v-if="displayCode()" class="td-head-code" :class="{ 'is-bug': displayItem().type === 'bug' }">
              {{ displayCode() }}
            </span>
            <span v-if="displayItem().statusLabel" class="zt-status" :class="displayItem().status ? `st-${displayItem().status}` : ''">
              {{ displayItem().statusLabel }}
            </span>
            <span v-if="displayItem().priority" class="td-meta-chip">{{ displayItem().priority }}</span>
            <span v-if="displayItem().severity" class="td-meta-chip">{{ displayItem().severity }}</span>
          </div>
          <div class="td-head-actions">
            <button
              v-if="canReassignCurrent()"
              type="button"
              class="btn btn-xs"
              data-tip="将此缺陷改派给其他项目成员"
              @click="openReassignFromDetail"
            >
              改派
            </button>
            <button
              type="button"
              class="btn btn-xs"
              :class="{ 'is-loading': loading }"
              :disabled="loading"
              data-tip="重新拉取最新任务明细"
              @click="loadDetail(true)"
            >
              {{ loading ? '刷新中' : '↻ 刷新' }}
            </button>
            <button
              v-if="externalUrl()"
              type="button"
              class="btn btn-xs"
              data-tip="在浏览器打开研发协作平台"
              @click="openExternalUrl(externalUrl())"
            >
              ↗ 平台
            </button>
            <button type="button" class="btn btn-xs" aria-label="关闭" @click="close">✕</button>
          </div>
        </div>

        <div class="td-title-bar">
          <div id="tdModalTitle" class="td-title">{{ displayItem().title || displayCode() || '任务明细' }}</div>
        </div>

        <div ref="bodyRef" class="td-body">
          <div v-if="loading && !detail" class="td-loading">
            <span class="zt-spin"></span>
            <span>正在拉取任务与关联需求明细…</span>
          </div>
          <div v-else-if="errorMsg" class="td-error">
            <div>{{ errorMsg }}</div>
            <button type="button" class="btn btn-xs" @click="loadDetail(true)">重试</button>
          </div>
          <template v-else-if="detail">
            <div v-if="metaChips().length" class="td-meta-grid">
              <span v-for="(m, idx) in metaChips()" :key="idx" class="td-meta-chip">
                <span class="td-mk">{{ m.label }}</span>
                <code v-if="m.isCode">{{ m.value }}</code>
                <span v-else>{{ m.value }}</span>
              </span>
            </div>

            <div v-if="detail.blockingReason" class="td-banner-warn">
              <strong>阻塞原因：</strong>{{ detail.blockingReason }}
            </div>

            <div v-if="detail.parent" class="td-section">
              <div class="td-section-head">
                <span>父任务上下文</span>
                <span v-if="detail.parent.stateLabel" class="td-section-sub">{{ detail.parent.stateLabel }}</span>
              </div>
              <div class="td-pre">
                <strong>{{ [detail.parent.code, detail.parent.title].filter(Boolean).join(' ') }}</strong><template v-if="detail.parent.description && detail.parent.description !== detail.description">{{ `\n${detail.parent.description}` }}</template>
              </div>
            </div>

            <template v-if="detail.type === 'bug'">
              <div v-if="detail.description || detail.actualResult || detail.expectedResult" class="td-section">
                <div class="td-section-head"><span>缺陷详情与复现</span></div>
                <div v-if="detail.description" class="td-rich">
                  <template v-for="(seg, si) in parseRichSegments(detail.description)" :key="`desc-${si}`">
                    <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                    <div v-else class="td-img-card">
                      <template v-if="resolveSegmentImgSrc(seg)">
                        <img
                          class="td-img"
                          :src="resolveSegmentImgSrc(seg)"
                          :alt="seg.alt"
                          @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                        />
                        <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                      </template>
                      <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                        <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                        <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                      </div>
                      <div v-else class="td-img-loading">
                        <span class="zt-spin"></span>
                        <span>正在加载图片：{{ seg.alt }}…</span>
                      </div>
                    </div>
                  </template>
                </div>
                <template v-if="detail.actualResult">
                  <div class="td-subhead">实际结果</div>
                  <div class="td-rich">
                    <template v-for="(seg, si) in parseRichSegments(detail.actualResult)" :key="`act-${si}`">
                      <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                      <div v-else class="td-img-card">
                        <template v-if="resolveSegmentImgSrc(seg)">
                          <img
                            class="td-img"
                            :src="resolveSegmentImgSrc(seg)"
                            :alt="seg.alt"
                            @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                          />
                          <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                        </template>
                        <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                          <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                          <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                        </div>
                        <div v-else class="td-img-loading">
                          <span class="zt-spin"></span>
                          <span>正在加载图片：{{ seg.alt }}…</span>
                        </div>
                      </div>
                    </template>
                  </div>
                </template>
                <template v-if="detail.expectedResult">
                  <div class="td-subhead">预期结果</div>
                  <div class="td-rich">
                    <template v-for="(seg, si) in parseRichSegments(detail.expectedResult)" :key="`exp-${si}`">
                      <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                      <div v-else class="td-img-card">
                        <template v-if="resolveSegmentImgSrc(seg)">
                          <img
                            class="td-img"
                            :src="resolveSegmentImgSrc(seg)"
                            :alt="seg.alt"
                            @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                          />
                          <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                        </template>
                        <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                          <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                          <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                        </div>
                        <div v-else class="td-img-loading">
                          <span class="zt-spin"></span>
                          <span>正在加载图片：{{ seg.alt }}…</span>
                        </div>
                      </div>
                    </template>
                  </div>
                </template>
              </div>
            </template>
            <template v-else>
              <div v-if="detail.description" class="td-section">
                <div class="td-section-head"><span>任务描述</span></div>
                <div class="td-rich">
                  <template v-for="(seg, si) in parseRichSegments(detail.description)" :key="`tdesc-${si}`">
                    <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                    <div v-else class="td-img-card">
                      <template v-if="resolveSegmentImgSrc(seg)">
                        <img
                          class="td-img"
                          :src="resolveSegmentImgSrc(seg)"
                          :alt="seg.alt"
                          @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                        />
                        <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                      </template>
                      <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                        <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                        <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                      </div>
                      <div v-else class="td-img-loading">
                        <span class="zt-spin"></span>
                        <span>正在加载图片：{{ seg.alt }}…</span>
                      </div>
                    </div>
                  </template>
                </div>
              </div>
              <div v-if="detail.acceptance" class="td-section">
                <div class="td-section-head"><span>验收标准</span></div>
                <div class="td-rich">
                  <template v-for="(seg, si) in parseRichSegments(detail.acceptance)" :key="`tacc-${si}`">
                    <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                    <div v-else class="td-img-card">
                      <template v-if="resolveSegmentImgSrc(seg)">
                        <img
                          class="td-img"
                          :src="resolveSegmentImgSrc(seg)"
                          :alt="seg.alt"
                          @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                        />
                        <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                      </template>
                      <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                        <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                        <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                      </div>
                      <div v-else class="td-img-loading">
                        <span class="zt-spin"></span>
                        <span>正在加载图片：{{ seg.alt }}…</span>
                      </div>
                    </div>
                  </template>
                </div>
              </div>
              <div v-if="detail.children?.length" class="td-section">
                <div class="td-section-head">
                  <span>同需求子任务</span>
                  <span class="td-section-sub">{{ detail.children.length }} 项</span>
                </div>
                <div class="td-children">
                  <div v-for="ch in detail.children" :key="ch.id || ch.code" class="td-child-row">
                    <span v-if="ch.code" class="td-child-code">{{ ch.code }}</span>
                    <span class="td-child-title">{{ ch.title }}</span>
                    <span v-if="ch.stateLabel" class="zt-status">{{ ch.stateLabel }}</span>
                  </div>
                </div>
              </div>
            </template>

            <div v-if="detail.requirement" class="td-section">
              <div class="td-section-head">
                <span>关联需求详情</span>
                <span v-if="detail.requirement.code" class="td-section-sub">{{ detail.requirement.code }}</span>
              </div>
              <template v-if="detail.requirement.sections?.length">
                <template v-for="sec in detail.requirement.sections" :key="sec.heading">
                  <div class="td-subhead">{{ sec.heading }}</div>
                  <div class="td-rich">
                    <template v-for="(seg, si) in parseRichSegments(sec.body)" :key="`req-${sec.heading}-${si}`">
                      <div v-if="seg.type === 'text'" class="td-pre">{{ seg.text }}</div>
                      <div v-else class="td-img-card">
                        <template v-if="resolveSegmentImgSrc(seg)">
                          <img
                            class="td-img"
                            :src="resolveSegmentImgSrc(seg)"
                            :alt="seg.alt"
                            @click="openLightbox(resolveSegmentImgSrc(seg), seg.alt)"
                          />
                          <div class="td-img-caption">{{ seg.alt }} · 点击放大</div>
                        </template>
                        <div v-else-if="seg.attachmentId && attachmentState[seg.attachmentId]?.status === 'error'" class="td-img-err">
                          <span>图片加载失败（{{ seg.alt }}）：{{ attachmentState[seg.attachmentId]?.error }}</span>
                          <button type="button" class="btn btn-xs" @click="fetchAttachmentImage(seg.attachmentId, true)">重试</button>
                        </div>
                        <div v-else class="td-img-loading">
                          <span class="zt-spin"></span>
                          <span>正在加载图片：{{ seg.alt }}…</span>
                        </div>
                      </div>
                    </template>
                  </div>
                </template>
              </template>
              <div v-else class="td-note">该需求暂无正文内容</div>
            </div>

            <div v-if="detail.pool && (detail.pool.description || detail.pool.acceptance || detail.pool.analyses?.length)" class="td-section">
              <div class="td-section-head">
                <span>原始需求池</span>
                <span v-if="detail.pool.title" class="td-section-sub">{{ detail.pool.title }}</span>
              </div>
              <div v-if="detail.pool.description" class="td-pre">{{ detail.pool.description }}</div>
              <template v-if="detail.pool.acceptance">
                <div class="td-subhead">需求池验收标准</div>
                <div class="td-pre">{{ detail.pool.acceptance }}</div>
              </template>
              <template v-for="(an, idx) in detail.pool.analyses || []" :key="idx">
                <div v-if="an.summary" class="td-pre">{{ an.summary }}</div>
                <div v-if="an.prdMarkdown" class="td-pre">{{ an.prdMarkdown }}</div>
              </template>
            </div>

            <div
              v-if="!detail.description && !detail.acceptance && !detail.actualResult && !detail.requirement && !detail.children?.length"
              class="td-note"
            >
              该任务暂无更多文本描述
            </div>
          </template>
        </div>

        <div v-if="detail?.links?.length" class="td-links-pinned">
          <div class="td-section-head">
            <span>相关文档 / 原型链接</span>
            <span class="td-section-sub">{{ detail.links.length }} 个</span>
          </div>
          <div class="td-link-list">
            <button
              v-for="(lk, idx) in detail.links"
              :key="idx"
              type="button"
              class="td-link-btn"
              @click="openExternalUrl(lk.url)"
            >
              <span class="td-link-tag">{{ lk.label }}</span>
              <span class="td-link-url">{{ lk.url }}</span>
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </div>

        <div class="gb-modal-foot">
          <div class="td-note">数据来自研发协作平台开放接口，点击刷新获取最新</div>
          <div class="td-foot-btns">
            <button type="button" class="btn btn-sm" :disabled="!detail?.markdown" @click="copyAll">复制 Markdown</button>
            <button type="button" class="btn btn-primary btn-sm" @click="close">关闭</button>
          </div>
        </div>
      </div>

      <div v-if="lightboxImg" class="td-lightbox" @click.self="closeLightbox">
        <div class="td-lightbox-inner">
          <div class="td-lightbox-bar">
            <span class="td-lightbox-title">{{ lightboxImg.alt }}</span>
            <div class="td-lightbox-tools">
              <button type="button" class="btn btn-xs" :disabled="lbScale <= LB_MIN_SCALE + 0.001" data-tip="缩小 (-)" @click="stepLightboxZoom(0.8)">−</button>
              <button type="button" class="btn btn-xs td-lb-pct" data-tip="点击恢复适应窗口 (0)" @click="resetLightboxTransform('fit')">
                {{ Math.round(lbScale * 100) }}%
              </button>
              <button type="button" class="btn btn-xs" :disabled="lbScale >= LB_MAX_SCALE - 0.001" data-tip="放大 (+)" @click="stepLightboxZoom(1.25)">+</button>
              <button type="button" class="btn btn-xs" data-tip="原始尺寸 1:1 (1)" @click="resetLightboxTransform('actual')">1:1</button>
              <button type="button" class="btn btn-xs" data-tip="适应窗口 (0)" @click="resetLightboxTransform('fit')">适应</button>
              <button type="button" class="btn btn-xs" @click="closeLightbox">关闭 (Esc)</button>
            </div>
          </div>
          <div
            ref="lightboxStageRef"
            class="td-lightbox-stage"
            :class="{ 'is-dragging': lbDragging }"
            @wheel.prevent="onLightboxWheel"
            @pointerdown="onLightboxPointerDown"
            @dblclick="onLightboxDblClick"
          >
            <img
              class="td-lightbox-img"
              :src="lightboxImg.src"
              :alt="lightboxImg.alt"
              draggable="false"
              :style="lbNatural.w ? {
                width: `${lbNatural.w}px`,
                height: `${lbNatural.h}px`,
                transform: `translate3d(${lbTx}px, ${lbTy}px, 0) scale(${lbScale})`,
              } : undefined"
              @load="onLightboxImgLoad"
            />
          </div>
          <div class="td-lightbox-hint">滚轮缩放 · 按住拖拽平移 · 双击放大/还原 · +/- 缩放 · 1 原始大小 · 0 适应窗口</div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.gb-modal.gb-td-modal {
  width: min(620px, calc(100vw - 24px));
  max-width: min(620px, calc(100vw - 24px));
  max-height: calc(100vh - 36px);
  background: var(--gb-bg);
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}
.gb-td-modal .gb-modal-head {
  padding: 11px 14px;
  margin: 0;
  border-bottom: 1px solid var(--gb-border);
  gap: 8px;
  flex-shrink: 0;
}
.td-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
}
.td-head-code {
  font-family: var(--gb-font-mono);
  font-size: 12.5px;
  font-weight: 700;
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
}
.td-head-code.is-bug {
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
}
.td-head-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.zt-kind-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  border-radius: 4px;
  flex-shrink: 0;
}
.zt-kind-tag.is-task {
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
  background: color-mix(in srgb, #6366f1 14%, transparent);
}
.zt-kind-tag.is-bug {
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
  background: color-mix(in srgb, var(--gb-red) 15%, transparent);
}
.zt-status {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  flex-shrink: 0;
  line-height: 1.55;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
}
.zt-status.st-doing,
.zt-status.st-active {
  background: rgba(32, 128, 240, 0.14);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.zt-status.st-done,
.zt-status.st-resolved {
  background: rgba(24, 160, 88, 0.14);
  color: color-mix(in srgb, var(--gb-green) 84%, var(--gb-fg));
}
.zt-status.st-wait,
.zt-status.st-pause {
  background: rgba(240, 160, 32, 0.14);
  color: color-mix(in srgb, var(--gb-amber) 72%, var(--gb-fg));
}
.td-title-bar {
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--gb-border);
  flex-shrink: 0;
  background: color-mix(in srgb, var(--gb-card) 60%, transparent);
}
.td-title {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.42;
  color: var(--gb-fg);
  word-break: break-word;
  user-select: text;
}
.td-body {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.td-loading,
.td-error {
  padding: 28px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--gb-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.td-error {
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
  flex-direction: column;
}
.zt-spin {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 1.6px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: gb-spin 0.65s linear infinite;
  flex-shrink: 0;
}
.td-meta-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.td-meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 5px;
  font-size: 11px;
  background: color-mix(in srgb, var(--gb-fg) 7%, transparent);
  color: var(--gb-fg);
  max-width: 100%;
  user-select: text;
}
.td-meta-chip .td-mk {
  color: var(--gb-muted);
  flex-shrink: 0;
}
.td-meta-chip code {
  font-family: var(--gb-font-mono);
  font-size: 10.5px;
}
.td-banner-warn {
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--gb-amber) 45%, transparent);
  background: rgba(240, 160, 32, 0.12);
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
  font-size: 11.5px;
  line-height: 1.48;
  user-select: text;
}
.td-section {
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
  border-radius: 8px;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.td-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gb-fg);
}
.td-section-sub {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--gb-muted);
  font-family: var(--gb-font-mono);
}
.td-subhead {
  font-size: 11px;
  font-weight: 600;
  color: var(--gb-primary-text);
  margin-top: 2px;
}
.td-pre {
  font-size: 12px;
  line-height: 1.56;
  color: var(--gb-fg);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
  margin: 0;
}
.td-rich {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.td-img-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: 6px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-bg) 65%, transparent);
}
.td-img {
  display: block;
  max-width: 100%;
  max-height: 260px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 4px;
  cursor: zoom-in;
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
}
.td-img-caption {
  font-size: 10.5px;
  color: var(--gb-muted);
  word-break: break-all;
}
.td-img-loading,
.td-img-err {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--gb-muted);
  padding: 4px 2px;
}
.td-img-err {
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
  justify-content: space-between;
}
.td-lightbox {
  position: fixed;
  inset: 0;
  z-index: 10030;
  background: rgba(0, 0, 0, 0.8);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.td-lightbox-inner {
  width: min(94vw, 1240px);
  height: 90vh;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--gb-bg);
  border: 1px solid var(--gb-border);
  border-radius: 10px;
  padding: 10px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.52);
}
.td-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}
.td-lightbox-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--gb-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.td-lightbox-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.td-lb-pct {
  min-width: 48px;
  font-family: var(--gb-font-mono);
  font-variant-numeric: tabular-nums;
  justify-content: center;
}
.td-lightbox-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 8%, var(--gb-bg));
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.td-lightbox-stage.is-dragging {
  cursor: grabbing;
}
.td-lightbox-img {
  display: block;
  flex-shrink: 0;
  max-width: none;
  max-height: none;
  transform-origin: center center;
  will-change: transform;
  pointer-events: none;
  user-select: none;
  border-radius: 4px;
}
.td-lightbox-hint {
  flex-shrink: 0;
  text-align: center;
  font-size: 10.5px;
  color: var(--gb-muted);
}
.td-children {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.td-child-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--gb-fg);
}
.td-child-code {
  font-family: var(--gb-font-mono);
  font-size: 10.5px;
  color: color-mix(in srgb, #6366f1 80%, var(--gb-fg));
  flex-shrink: 0;
}
.td-child-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.td-links-pinned {
  flex-shrink: 0;
  padding: 9px 14px;
  border-top: 1px solid var(--gb-border);
  background: var(--gb-bg);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.td-link-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 140px;
  overflow-y: auto;
}
.td-link-btn {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  text-align: left;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-fg);
  cursor: pointer;
  transition: all 0.12s var(--gb-ease);
}
.td-link-btn:hover {
  border-color: color-mix(in srgb, var(--gb-primary) 50%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 10%, transparent);
}
.td-link-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  color: var(--gb-primary-text);
  flex-shrink: 0;
}
.td-link-url {
  font-size: 11.5px;
  font-family: var(--gb-font-mono);
  color: var(--gb-primary-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}
.td-note {
  font-size: 11px;
  color: var(--gb-subtle);
  line-height: 1.45;
}
.gb-td-modal .gb-modal-foot {
  padding: 9px 14px;
  margin: 0;
  border-top: 1px solid var(--gb-border);
  flex-shrink: 0;
  justify-content: space-between;
  align-items: center;
}
.td-foot-btns {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
@keyframes gb-spin {
  to { transform: rotate(360deg); }
}
</style>
