<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore, loadState } from '@/stores/repo';
import { showToast } from '@/stores/toast';

interface ResolutionOpt {
  value: string;
  label: string;
}

interface TesterOpt {
  id: string;
  name: string;
  roles?: string[];
}

interface HistoryItem {
  id: string;
  createdAt: string;
  actorName: string;
  actionLabel: string;
  beforeState?: string;
  afterState?: string;
  beforeStateLabel?: string;
  afterStateLabel?: string;
  assigneeChange?: string;
  reason?: string;
}

const DEFAULT_RESOLUTIONS: ResolutionOpt[] = [
  { value: 'fixed', label: '已修复' },
  { value: 'by_design', label: '设计如此' },
  { value: 'duplicate', label: '重复' },
  { value: 'not_reproducible', label: '无法复现' },
  { value: 'wont_fix', label: '不修复' },
  { value: 'to_requirement', label: '转为需求' },
  { value: 'external_cause', label: '外部原因' },
];

const reason = ref('');
const resolution = ref('fixed');
const assigneeId = ref('');
const duplicateOf = ref('');
const projectId = ref('');
const resolutions = ref<ResolutionOpt[]>([...DEFAULT_RESOLUTIONS]);
const testers = ref<TesterOpt[]>([]);
const members = ref<TesterOpt[]>([]);
const currentAssigneeId = ref('');
const history = ref<HistoryItem[]>([]);
const metaLoading = ref(false);
const metaError = ref('');
const submitting = ref(false);
const uploadingImage = ref(false);
const dragOver = ref(false);
const editorTab = ref<'edit' | 'preview'>('edit');
const uploadedPreviews = ref<Record<string, { dataUrl: string; filename: string }>>({});

const reasonInputRef = ref<HTMLTextAreaElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
let metaLoadSeq = 0;

const mode = computed<'start' | 'complete' | 'reassign'>(() => repoStore.taskCompleteTarget?.mode || 'complete');
const item = computed<any>(() => repoStore.taskCompleteTarget?.item || null);
const isZentao = computed(() => item.value?.provider === 'zentao');
const isBug = computed(() => item.value?.type === 'bug');
const isTriageBug = computed(
  () => isBug.value && (String(item.value?.rawState || '').trim().toLowerCase() === 'triage' || ['待处理', '待分派'].includes(String(item.value?.statusLabel || '').trim())),
);
const isDevCollabRetest = computed(() => mode.value === 'complete' && isBug.value && !isZentao.value);
const isDevCollabReassign = computed(() => mode.value === 'reassign' && isBug.value && !isZentao.value);
const isRichDefectModal = computed(() => isDevCollabRetest.value || isDevCollabReassign.value);
const isResume = computed(() => !isBug.value && item.value?.status === 'pause');

const reassignCandidates = computed<TesterOpt[]>(() => {
  const curId = currentAssigneeId.value;
  if (!curId) return members.value;
  const filtered = members.value.filter((m) => m.id !== curId);
  return filtered.length ? filtered : members.value;
});

const labels = computed(() => {
  if (mode.value === 'reassign') {
    return {
      heading: '改派',
      confirmText: '改派',
      hint: '请选择新的指派人，可选填改派原因或说明。',
      warn: '',
      placeholder: '输入内容，支持直接拖入或 Ctrl+V 粘贴截图…',
      defaultReason: '',
      btnClass: 'btn-primary',
    };
  }
  if (mode.value === 'start') {
    return {
      heading: isBug.value ? '解决缺陷' : isResume.value ? '继续任务' : '开始任务',
      confirmText: isBug.value ? '解决缺陷' : isResume.value ? '确认继续' : '确认开始',
      hint: '可选填本次操作说明。',
      warn: '',
      placeholder: isBug.value
        ? '可选填本次操作说明（留空默认：开始修复缺陷）'
        : isResume.value
          ? '可选填本次操作说明（留空默认：解除阻塞，继续开发）'
          : '可选填本次操作说明（留空默认：开始开发任务）',
      defaultReason: isBug.value ? '开始修复缺陷' : isResume.value ? '解除阻塞，继续开发' : '开始开发任务',
      btnClass: 'btn-primary',
    };
  }
  const bugHeading = isZentao.value ? '解决 Bug' : (isTriageBug.value ? '解决缺陷' : '提交复测');
  const bugConfirm = isZentao.value ? '确认解决' : (isTriageBug.value ? '解决缺陷' : '提交复测');
  return {
    heading: isBug.value ? bugHeading : '完成任务',
    confirmText: isBug.value ? bugConfirm : '确认完成',
    hint: isBug.value
      ? (isZentao.value ? '可选填修复说明，确认后将同步 Bug 状态为「已解决」。' : '请填写解决结论、复测人与原因说明。')
      : '可选填完成依据。',
    warn: isBug.value ? '' : (isZentao.value ? '同步至禅道后将标记任务为已完成。' : '同步至研发协作平台后不可重开。'),
    placeholder: isBug.value
      ? (isZentao.value ? '可选填修复说明（留空默认：已修复，提交复测）' : '输入原因或说明，支持直接拖入或 Ctrl+V 粘贴截图…')
      : '可选填完成依据（留空默认：已完成开发）',
    defaultReason: isBug.value ? '已修复，提交复测' : '已完成开发',
    btnClass: isDevCollabRetest.value ? 'btn-primary' : 'btn-green',
  };
});

async function loadRetestMeta(targetItem: any, targetMode: 'complete' | 'reassign' = 'complete'): Promise<void> {
  const seq = ++metaLoadSeq;
  metaLoading.value = true;
  metaError.value = '';
  testers.value = [];
  members.value = [];
  currentAssigneeId.value = String(targetItem?.assigneeId || '').trim();
  history.value = [];
  projectId.value = String(targetItem?.projectId || '').trim();
  assigneeId.value = '';
  duplicateOf.value = '';
  resolutions.value = [...DEFAULT_RESOLUTIONS];

  try {
    const res = await apiPost<any>('/api/zentao/defect-retest-meta', { item: targetItem });
    if (seq !== metaLoadSeq) return;
    if (res.ok) {
      if (Array.isArray(res.resolutions) && res.resolutions.length) {
        resolutions.value = res.resolutions;
      }
      if (res.defect?.projectId) {
        projectId.value = String(res.defect.projectId);
      }
      if (res.defect?.assigneeId) {
        currentAssigneeId.value = String(res.defect.assigneeId);
      }
      if (res.defect?.resolution && resolutions.value.some((r) => r.value === res.defect.resolution)) {
        resolution.value = res.defect.resolution;
      }
      if (res.defect?.duplicateOf) {
        duplicateOf.value = String(res.defect.duplicateOf);
      }
      testers.value = Array.isArray(res.testers) ? res.testers : [];
      members.value = Array.isArray(res.members) && res.members.length ? res.members : testers.value;
      if (targetMode === 'complete') {
        assigneeId.value = String(res.defaultAssigneeId || testers.value[0]?.id || '');
      } else {
        assigneeId.value = '';
      }
      history.value = Array.isArray(res.history) ? res.history : [];
    } else {
      metaError.value = res.error || '加载缺陷信息失败';
    }
  } catch (err: any) {
    if (seq !== metaLoadSeq) return;
    metaError.value = err?.message || '加载缺陷信息失败';
  } finally {
    if (seq === metaLoadSeq) metaLoading.value = false;
  }
}

watch(
  () => repoStore.taskCompleteTarget,
  (target) => {
    reason.value = '';
    resolution.value = 'fixed';
    assigneeId.value = '';
    duplicateOf.value = '';
    editorTab.value = 'edit';
    dragOver.value = false;
    metaError.value = '';
    uploadedPreviews.value = {};
    if (target && (target.mode === 'complete' || target.mode === 'reassign') && target.item?.type === 'bug' && target.item?.provider !== 'zentao') {
      void loadRetestMeta(target.item, target.mode);
    }
  },
  { immediate: true },
);

function close(): void {
  if (submitting.value) return;
  repoStore.taskCompleteTarget = null;
}

function onKeydown(e: KeyboardEvent): void {
  if (!repoStore.taskCompleteTarget || e.key !== 'Escape') return;
  e.stopPropagation();
  close();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => {
  metaLoadSeq += 1;
  window.removeEventListener('keydown', onKeydown);
});

function formatHistoryTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stateBadgeClass(st?: string): string {
  const s = String(st || '').toLowerCase();
  if (s === 'in_progress') return 'is-doing';
  if (s === 'retest' || s === 'closed') return 'is-done';
  return 'is-triage';
}

function insertAtCursor(snippet: string): void {
  const el = reasonInputRef.value;
  if (!el) {
    reason.value = reason.value ? `${reason.value}\n${snippet}` : snippet;
    return;
  }
  const start = el.selectionStart ?? reason.value.length;
  const end = el.selectionEnd ?? start;
  const before = reason.value.slice(0, start);
  const after = reason.value.slice(end);
  reason.value = `${before}${snippet}${after}`;
  requestAnimationFrame(() => {
    el.focus();
    const pos = start + snippet.length;
    el.setSelectionRange(pos, pos);
  });
}

function wrapSelection(prefix: string, suffix: string, fallback = '文本'): void {
  const el = reasonInputRef.value;
  if (!el) {
    insertAtCursor(`${prefix}${fallback}${suffix}`);
    return;
  }
  const start = el.selectionStart ?? reason.value.length;
  const end = el.selectionEnd ?? start;
  const sel = reason.value.slice(start, end) || fallback;
  const next = `${reason.value.slice(0, start)}${prefix}${sel}${suffix}${reason.value.slice(end)}`;
  reason.value = next;
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(start + prefix.length, start + prefix.length + sel.length);
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

async function uploadImageFiles(files: File[]): Promise<void> {
  if (!files.length || uploadingImage.value || submitting.value) return;
  const pid = projectId.value || String(item.value?.projectId || '').trim();
  if (!pid) {
    showToast('未获取到项目 ID，暂无法上传截图', 'err', 3500);
    return;
  }
  const imageFiles = files.filter((f) => /^image\/(png|jpeg|jpg|gif|webp)$/i.test(f.type) || /\.(png|jpe?g|gif|webp)$/i.test(f.name));
  if (!imageFiles.length) {
    showToast('仅支持 PNG / JPG / GIF / WebP 格式图片', 'err', 3000);
    return;
  }
  uploadingImage.value = true;
  try {
    let okCount = 0;
    for (const file of imageFiles) {
      if (file.size > 2 * 1024 * 1024) {
        showToast(`${file.name || '截图'} 超过 2MB 限制，已跳过`, 'err', 3500);
        continue;
      }
      const dataUrl = await readFileAsDataUrl(file);
      const fname = file.name && file.name !== 'image.png'
        ? file.name
        : `复测截图_${Date.now()}.png`;
      const res = await apiPost<any>('/api/zentao/upload-image', {
        projectId: pid,
        filename: fname,
        contentBase64: dataUrl,
      });
      if (res.ok && res.markdown) {
        okCount += 1;
        if (res.id && res.dataUrl) {
          uploadedPreviews.value = {
            ...uploadedPreviews.value,
            [res.id]: { dataUrl: res.dataUrl, filename: res.filename || fname },
          };
        }
        const needLeadingNewline = reason.value.length > 0 && !reason.value.endsWith('\n');
        insertAtCursor(`${needLeadingNewline ? '\n' : ''}${res.markdown}\n`);
      } else {
        showToast(res.error || `上传图片失败：${fname}`, 'err', 4000);
      }
    }
    if (okCount > 0) {
      showToast(`已上传并插入 ${okCount} 张截图`, 'ok', 2200);
    }
  } catch (err: any) {
    showToast(err?.message || '上传截图失败', 'err', 4000);
  } finally {
    uploadingImage.value = false;
  }
}

function triggerFilePick(): void {
  if (uploadingImage.value || submitting.value) return;
  if (fileInputRef.value) fileInputRef.value.value = '';
  fileInputRef.value?.click();
}

function onFileInputChange(e: Event): void {
  const input = e.target as HTMLInputElement | null;
  const list = input?.files ? Array.from(input.files) : [];
  if (list.length) void uploadImageFiles(list);
}

function onPasteReason(e: ClipboardEvent): void {
  if (!isRichDefectModal.value) return;
  const dt = e.clipboardData;
  if (!dt) return;
  const files: File[] = [];
  if (dt.files?.length) {
    for (const f of Array.from(dt.files)) {
      if (f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(f.name)) files.push(f);
    }
  }
  if (!files.length && dt.items?.length) {
    for (const it of Array.from(dt.items)) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (files.length) {
    e.preventDefault();
    void uploadImageFiles(files);
  }
}

function onDropReason(e: DragEvent): void {
  if (!isRichDefectModal.value) return;
  dragOver.value = false;
  const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
  if (files.length) {
    e.preventDefault();
    void uploadImageFiles(files);
  }
}

type PreviewSegment =
  | { type: 'text'; text: string }
  | { type: 'image'; alt: string; src: string };

const previewSegments = computed<PreviewSegment[]>(() => {
  const str = reason.value || '';
  if (!str) return [];
  const segs: PreviewSegment[] = [];
  const re = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) {
      segs.push({ type: 'text', text: str.slice(last, m.index) });
    }
    const alt = String(m[1] || '').trim() || '截图';
    const rawSrc = String(m[2] || '').trim();
    if (/^attachment:([a-zA-Z0-9_-]{4,128})$/i.test(rawSrc)) {
      const id = rawSrc.slice('attachment:'.length);
      const local = uploadedPreviews.value[id];
      if (local?.dataUrl) {
        segs.push({ type: 'image', alt, src: local.dataUrl });
      } else {
        segs.push({ type: 'text', text: `[已插入图片：${alt}]` });
      }
    } else if (/^https?:\/\//i.test(rawSrc)) {
      segs.push({ type: 'image', alt, src: rawSrc });
    } else {
      segs.push({ type: 'text', text: m[0] });
    }
    last = m.index + m[0].length;
  }
  if (last < str.length) {
    segs.push({ type: 'text', text: str.slice(last) });
  }
  return segs;
});

const uploadedList = computed(() =>
  Object.entries(uploadedPreviews.value).map(([id, v]) => ({ id, ...v })),
);

async function confirmAction(): Promise<void> {
  const target = repoStore.taskCompleteTarget;
  if (!target || submitting.value || uploadingImage.value) return;

  if (isDevCollabReassign.value) {
    if (!assigneeId.value) {
      showToast('请选择新的指派人', 'err', 3000);
      return;
    }
  } else if (isDevCollabRetest.value) {
    if (!resolution.value) {
      showToast('请选择解决结论', 'err', 3000);
      return;
    }
    if (testers.value.length > 0 && !assigneeId.value) {
      showToast('请选择指派给（复测人）', 'err', 3000);
      return;
    }
    if (resolution.value === 'duplicate' && !duplicateOf.value.trim()) {
      showToast('解决结论为「重复」时请填写重复于目标缺陷编号', 'err', 3500);
      return;
    }
    if (!reason.value.trim()) {
      showToast('请填写原因或说明', 'err', 3000);
      reasonInputRef.value?.focus();
      return;
    }
  }

  submitting.value = true;
  try {
    const endpoint = mode.value === 'reassign'
      ? '/api/zentao/reassign'
      : mode.value === 'start'
        ? '/api/zentao/start'
        : '/api/zentao/complete';
    const payload: Record<string, any> = {
      workspace: target.workspace,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      branch: target.branch,
      item: target.item,
      reason: mode.value === 'reassign'
        ? reason.value.trim()
        : (reason.value.trim() || labels.value.defaultReason),
    };
    if (isDevCollabReassign.value) {
      const picked = members.value.find((m) => m.id === assigneeId.value);
      payload.assigneeId = assigneeId.value;
      if (picked?.name) payload.assigneeName = picked.name;
    } else if (isDevCollabRetest.value) {
      payload.resolution = resolution.value;
      if (assigneeId.value) payload.assigneeId = assigneeId.value;
      if (resolution.value === 'duplicate' && duplicateOf.value.trim()) {
        payload.duplicateOf = duplicateOf.value.trim();
      }
    }
    const res = await apiPost(endpoint, payload);
    if (res.ok) {
      if (res.bindings && repoStore.repo) {
        repoStore.repo.zentaoBindings = res.bindings;
      }
      repoStore.taskCompleteTarget = null;
      showToast(
        res.message || (mode.value === 'reassign' ? '已改派缺陷' : mode.value === 'start' ? '任务已开始' : '任务已同步完成'),
        'ok',
      );
      await loadState(false);
    } else {
      showToast(res.error || '同步任务状态失败', 'err', 4500);
    }
  } catch (err: any) {
    showToast(err?.message || '同步任务状态失败', 'err', 4500);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="repoStore.taskCompleteTarget" class="gb-modal-mask" style="z-index:10025" @click.self="close">
      <div class="gb-modal tc-modal" :class="{ 'is-retest': isRichDefectModal }" role="dialog" aria-modal="true">
        <div class="gb-modal-head">
          <div class="tc-head-left">
            <span class="gb-modal-title">{{ labels.heading }}</span>
            <span v-if="isRichDefectModal && (item?.displayId || item?.code)" class="tc-head-code">
              {{ item.displayId || item.code }}
            </span>
            <span v-if="isRichDefectModal && item?.title" class="tc-head-sub" :title="item.title">
              {{ item.title }}
            </span>
          </div>
          <button type="button" class="btn btn-xs" :disabled="submitting" @click="close">✕</button>
        </div>

        <template v-if="isRichDefectModal">
          <div class="tc-retest-body">
            <div v-if="metaError" class="tc-meta-warn">
              <span>{{ metaError }}</span>
              <button type="button" class="btn btn-xs" :disabled="metaLoading" @click="loadRetestMeta(item, isDevCollabReassign ? 'reassign' : 'complete')">重试</button>
            </div>

            <div v-if="isDevCollabReassign" class="tc-grid-2">
              <div class="tc-field">
                <span class="tc-label"><span class="tc-req">*</span> 新的指派人</span>
                <select v-model="assigneeId" class="select tc-select" :disabled="submitting || metaLoading">
                  <option value="" disabled>{{ metaLoading ? '正在加载项目成员…' : '请选择新的指派人' }}</option>
                  <option v-for="m in reassignCandidates" :key="m.id" :value="m.id">{{ m.name }}</option>
                </select>
              </div>
            </div>

            <template v-else>
              <div class="tc-grid-2">
                <div class="tc-field">
                  <span class="tc-label"><span class="tc-req">*</span> 解决结论</span>
                  <select v-model="resolution" class="select tc-select" :disabled="submitting">
                    <option value="" disabled>请选择解决结论</option>
                    <option v-for="opt in resolutions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                  </select>
                </div>

                <div class="tc-field">
                  <span class="tc-label"><span class="tc-req">*</span> 指派给（复测人）</span>
                  <select v-model="assigneeId" class="select tc-select" :disabled="submitting || metaLoading">
                    <option v-if="metaLoading" value="">正在加载项目测试人员…</option>
                    <option v-else-if="!testers.length" value="">按平台默认指派复测人</option>
                    <option v-for="t in testers" :key="t.id" :value="t.id">{{ t.name }}</option>
                  </select>
                  <span class="tc-field-tip">仅可选择本项目有效测试人员；解决后缺陷将指派给所选测试人员复测</span>
                </div>
              </div>

              <label v-if="resolution === 'duplicate'" class="tc-field">
                <span class="tc-label"><span class="tc-req">*</span> 重复于目标缺陷编号</span>
                <input
                  v-model="duplicateOf"
                  type="text"
                  class="input tc-input"
                  :disabled="submitting"
                  placeholder="例如：P1021-B10"
                />
              </label>
            </template>

            <div class="tc-field">
              <div class="tc-label-row">
                <span class="tc-label"><span v-if="!isDevCollabReassign" class="tc-req">*</span> 原因或说明</span>
                <span v-if="uploadingImage" class="tc-uploading">
                  <span class="spin">⟳</span> 正在上传截图…
                </span>
              </div>
              <div
                class="tc-editor-box"
                :class="{ 'is-dragover': dragOver }"
                @dragover.prevent="dragOver = true"
                @dragleave.self="dragOver = false"
                @drop="onDropReason"
              >
                <div class="tc-editor-bar">
                  <div class="tc-editor-tools">
                    <button type="button" class="tc-tool-btn" data-tip="加粗" :disabled="editorTab !== 'edit' || submitting" @click="wrapSelection('**', '**', '加粗文本')"><b>B</b></button>
                    <button type="button" class="tc-tool-btn" data-tip="斜体" :disabled="editorTab !== 'edit' || submitting" @click="wrapSelection('*', '*', '斜体文本')"><i>I</i></button>
                    <button type="button" class="tc-tool-btn" data-tip="行内代码" :disabled="editorTab !== 'edit' || submitting" @click="wrapSelection('`', '`', 'code')">&lt;/&gt;</button>
                    <button type="button" class="tc-tool-btn" data-tip="无序列表" :disabled="editorTab !== 'edit' || submitting" @click="insertAtCursor('\n- ')">• 列表</button>
                    <button
                      type="button"
                      class="tc-tool-btn is-img"
                      data-tip="上传截图（支持 PNG/JPG/GIF/WebP，≤2MB）"
                      :disabled="uploadingImage || submitting"
                      @click="triggerFilePick"
                    >
                      🖼 插入图片
                    </button>
                    <input
                      ref="fileInputRef"
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      multiple
                      style="display:none"
                      @change="onFileInputChange"
                    />
                  </div>
                  <div class="tc-editor-tabs">
                    <button type="button" class="tc-tab-btn" :class="{ active: editorTab === 'edit' }" @click="editorTab = 'edit'">源码</button>
                    <button type="button" class="tc-tab-btn" :class="{ active: editorTab === 'preview' }" @click="editorTab = 'preview'">图文</button>
                  </div>
                </div>

                <textarea
                  v-if="editorTab === 'edit'"
                  ref="reasonInputRef"
                  v-model="reason"
                  class="tc-editor-textarea"
                  maxlength="4000"
                  :disabled="submitting"
                  :placeholder="labels.placeholder"
                  @paste="onPasteReason"
                  @keydown.meta.enter.prevent="confirmAction"
                  @keydown.ctrl.enter.prevent="confirmAction"
                ></textarea>
                <div v-else class="tc-editor-preview">
                  <div v-if="!previewSegments.length" class="tc-preview-empty">暂无内容，切回「源码」输入说明或直接粘贴截图</div>
                  <template v-for="(seg, idx) in previewSegments" :key="idx">
                    <div v-if="seg.type === 'text'" class="tc-preview-text">{{ seg.text }}</div>
                    <img v-else class="tc-preview-img" :src="seg.src" :alt="seg.alt" />
                  </template>
                </div>

                <div v-if="uploadedList.length && editorTab === 'edit'" class="tc-thumb-strip">
                  <div v-for="up in uploadedList" :key="up.id" class="tc-thumb-item" :title="up.filename">
                    <img :src="up.dataUrl" :alt="up.filename" />
                    <span>{{ up.filename }}</span>
                  </div>
                </div>
              </div>

              <div class="tc-editor-foot">
                <span v-if="!isDevCollabReassign" class="tc-field-tip">选“转为需求”会在需求作业生成一条来源为缺陷转入的条目，缺陷随复测关闭。</span>
                <span v-else class="tc-field-tip">可选填改派原因或说明，支持拖入 / Ctrl+V 粘贴截图。</span>
                <span class="tc-counter">{{ reason.length }} / 4000</span>
              </div>
            </div>

            <div class="tc-history-card">
              <div class="tc-history-head">
                <span>历史记录</span>
                <span v-if="metaLoading" class="tc-history-sub">加载中…</span>
                <span v-else-if="history.length" class="tc-history-sub">{{ history.length }} 条</span>
              </div>
              <div v-if="!metaLoading && !history.length" class="tc-history-empty">暂无流转记录</div>
              <div v-else class="tc-history-list">
                <div v-for="(ev, idx) in history" :key="ev.id" class="tc-history-row">
                  <span class="tc-history-idx">{{ idx + 1 }}</span>
                  <div class="tc-history-main">
                    <div class="tc-history-line">
                      <span class="tc-history-time">{{ formatHistoryTime(ev.createdAt) }}</span>，由
                      <strong>{{ ev.actorName }}</strong> {{ ev.actionLabel }}。
                    </div>
                    <div v-if="ev.beforeStateLabel && ev.afterStateLabel" class="tc-history-states">
                      <span class="tc-st-tag" :class="stateBadgeClass(ev.beforeState)">{{ ev.beforeStateLabel }}</span>
                      <span class="tc-st-arrow">→</span>
                      <span class="tc-st-tag" :class="stateBadgeClass(ev.afterState)">{{ ev.afterStateLabel }}</span>
                    </div>
                    <div v-if="ev.assigneeChange" class="tc-history-reason">指派：{{ ev.assigneeChange }}</div>
                    <div v-if="ev.reason" class="tc-history-reason">{{ ev.reason }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="tc-title">
            {{ item?.displayId ? `${item.displayId}  ` : '' }}{{ item?.title || item?.key || item?.displayId || '' }}
          </div>
          <div class="gb-hint">
            {{ labels.hint }}<span v-if="labels.warn" class="tc-warn">{{ labels.warn }}</span>
          </div>
          <textarea
            ref="reasonInputRef"
            v-model="reason"
            class="textarea"
            maxlength="4000"
            :disabled="submitting"
            :placeholder="labels.placeholder"
            @keydown.meta.enter.prevent="confirmAction"
            @keydown.ctrl.enter.prevent="confirmAction"
          ></textarea>
          <div class="tc-counter">{{ reason.length }} / 4000</div>
        </template>

        <div class="gb-modal-foot">
          <span v-if="isRichDefectModal" class="tc-shortcut-tip">⌘/Ctrl + Enter 提交</span>
          <span v-else></span>
          <div class="tc-foot-btns">
            <button type="button" class="btn btn-sm" :disabled="submitting" @click="close">取消</button>
            <button
              type="button"
              class="btn btn-sm"
              :class="labels.btnClass"
              :disabled="submitting || uploadingImage"
              @click="confirmAction"
            >
              <span v-if="submitting" class="spin">⟳</span>
              {{ submitting ? '提交中…' : labels.confirmText }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.tc-modal {
  max-width: 460px;
}
.tc-modal.is-retest {
  width: min(680px, calc(100vw - 24px));
  max-width: min(680px, calc(100vw - 24px));
  max-height: calc(100vh - 36px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.tc-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.tc-head-code {
  font-family: var(--gb-font-mono);
  font-size: 12px;
  font-weight: 600;
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
  flex-shrink: 0;
}
.tc-head-sub {
  font-size: 12px;
  color: var(--gb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.tc-retest-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 2px;
}
.tc-meta-warn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 11.5px;
  background: color-mix(in srgb, var(--gb-amber) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--gb-amber) 38%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 82%, var(--gb-fg));
}
.tc-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 540px) {
  .tc-grid-2 {
    grid-template-columns: 1fr;
  }
}
.tc-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.tc-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tc-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--gb-fg);
}
.tc-req {
  color: color-mix(in srgb, var(--gb-danger) 88%, var(--gb-fg));
  margin-right: 2px;
}
.tc-select,
.tc-input {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--gb-border);
  background-color: var(--gb-input-bg, color-mix(in srgb, var(--gb-fg) 4%, var(--gb-bg)));
  color: var(--gb-fg);
  font-size: 12px;
  outline: none;
  transition: border-color 0.14s var(--gb-ease);
}
.tc-select {
  padding-right: 28px;
}
.tc-select:focus,
.tc-input:focus {
  border-color: var(--gb-primary);
}
.tc-field-tip {
  font-size: 11px;
  color: var(--gb-subtle);
  line-height: 1.4;
}
.tc-uploading {
  font-size: 11px;
  color: var(--gb-primary-text);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.tc-editor-box {
  border: 1px solid var(--gb-border);
  border-radius: 8px;
  background: var(--gb-input-bg, color-mix(in srgb, var(--gb-fg) 3%, var(--gb-bg)));
  overflow: hidden;
  transition: border-color 0.14s var(--gb-ease), box-shadow 0.14s var(--gb-ease);
}
.tc-editor-box:focus-within {
  border-color: var(--gb-primary);
}
.tc-editor-box.is-dragover {
  border-color: var(--gb-primary);
  border-style: dashed;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--gb-primary) 22%, transparent);
}
.tc-editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
  flex-wrap: wrap;
}
.tc-editor-tools {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
}
.tc-tool-btn {
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.tc-tool-btn:hover:not(:disabled) {
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-fg) 8%, transparent);
  border-color: var(--gb-border);
}
.tc-tool-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.tc-tool-btn.is-img {
  color: var(--gb-primary-text);
}
.tc-editor-tabs {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--gb-fg) 6%, transparent);
  gap: 2px;
}
.tc-tab-btn {
  height: 20px;
  padding: 0 8px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  cursor: pointer;
}
.tc-tab-btn.active {
  background: var(--gb-bg);
  color: var(--gb-fg);
  font-weight: 600;
}
.tc-editor-textarea {
  width: 100%;
  min-height: 112px;
  max-height: 240px;
  resize: vertical;
  border: none;
  outline: none;
  padding: 9px 10px;
  background: transparent;
  color: var(--gb-fg);
  font-size: 12px;
  line-height: 1.55;
  font-family: inherit;
  box-sizing: border-box;
  display: block;
}
.tc-editor-preview {
  min-height: 112px;
  max-height: 240px;
  overflow-y: auto;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tc-preview-empty {
  font-size: 11.5px;
  color: var(--gb-subtle);
}
.tc-preview-text {
  font-size: 12px;
  line-height: 1.55;
  color: var(--gb-fg);
  white-space: pre-wrap;
  word-break: break-word;
}
.tc-preview-img {
  display: block;
  max-width: 100%;
  max-height: 180px;
  object-fit: contain;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
}
.tc-thumb-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px;
  border-top: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 2%, transparent);
}
.tc-thumb-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px 2px 2px;
  border-radius: 5px;
  border: 1px solid var(--gb-border);
  background: var(--gb-bg);
  max-width: 180px;
}
.tc-thumb-item img {
  width: 24px;
  height: 24px;
  object-fit: cover;
  border-radius: 3px;
  flex-shrink: 0;
}
.tc-thumb-item span {
  font-size: 10.5px;
  color: var(--gb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tc-history-card {
  border: 1px solid var(--gb-border);
  border-radius: 8px;
  padding: 9px 11px;
  background: var(--gb-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tc-history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--gb-fg);
}
.tc-history-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--gb-muted);
}
.tc-history-empty {
  font-size: 11.5px;
  color: var(--gb-subtle);
}
.tc-history-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 155px;
  overflow-y: auto;
}
.tc-history-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.48;
  color: var(--gb-fg);
}
.tc-history-idx {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
  font-size: 10.5px;
  font-family: var(--gb-font-mono);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}
.tc-history-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tc-history-time {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  color: var(--gb-muted);
}
.tc-history-states {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.tc-st-tag {
  font-size: 10px;
  padding: 0 6px;
  border-radius: 4px;
  line-height: 1.6;
}
.tc-st-tag.is-triage {
  background: rgba(240, 160, 32, 0.16);
  color: color-mix(in srgb, var(--gb-amber) 78%, var(--gb-fg));
}
.tc-st-tag.is-doing {
  background: rgba(32, 128, 240, 0.16);
  color: color-mix(in srgb, var(--gb-primary) 84%, var(--gb-fg));
}
.tc-st-tag.is-done {
  background: rgba(24, 160, 88, 0.16);
  color: color-mix(in srgb, var(--gb-green) 84%, var(--gb-fg));
}
.tc-st-arrow {
  font-size: 11px;
  color: var(--gb-subtle);
}
.tc-history-reason {
  color: var(--gb-muted);
  white-space: pre-wrap;
  word-break: break-word;
}
.tc-title {
  font-size: 12.5px;
  font-weight: 600;
}
.tc-warn {
  color: color-mix(in srgb, var(--gb-danger) 80%, var(--gb-fg));
  margin-left: 4px;
}
.tc-counter {
  text-align: right;
  font-size: 11px;
  color: var(--gb-subtle);
  flex-shrink: 0;
}
.tc-shortcut-tip {
  font-size: 11px;
  color: var(--gb-subtle);
}
.tc-foot-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
