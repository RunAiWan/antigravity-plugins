<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore, applyRepoState, loadState, openWorktreeSession, openZentaoPicker, markPendingTab, beginMutation, endMutation } from '@/stores/repo';
import { showToast } from '@/stores/toast';

function isPlanEligible(task: any): boolean {
  if (!task) return false;
  const type = String(task.itemType || task.type || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  const status = String(task.status || '').trim().toLowerCase();
  const rawState = String(task.rawState || '').trim().toLowerCase();
  if (type === 'bug') {
    if (['retest', 'closed', 'resolved'].includes(rawState)) return false;
    return status === 'active';
  }
  if (['closed', 'done', 'resolved', 'cancelled', 'completed', 'released', 'testing', 'in_test', 'retest'].includes(rawState)) return false;
  return status === 'wait' || status === 'doing' || status === 'pause';
}

function classifyUrlBadge(url: string): { label: string; shortHost: string; kind: string } {
  const s = url.toLowerCase();
  let shortHost = url.replace(/^https?:\/\//i, '').slice(0, 28);
  try {
    const u = new URL(url);
    shortHost = `${u.host}${u.pathname === '/' ? '' : u.pathname}`.slice(0, 32);
  } catch {}
  if (/feishu\.cn|larkoffice\.com/.test(s)) return { label: '飞书文档', shortHost, kind: 'feishu' };
  if (/apifox\.(cn|com)/.test(s)) return { label: 'Apifox', shortHost, kind: 'apifox' };
  if (/lanhuapp\.com/.test(s)) return { label: '蓝湖设计图', shortHost, kind: 'design' };
  if (/codesign\.qq\.com/.test(s)) return { label: 'CodeDesign', shortHost, kind: 'design' };
  if (/docs\.qq\.com|doc\.weixin\.qq\.com/.test(s)) return { label: '腾讯文档', shortHost, kind: 'doc' };
  if (/figma\.com/.test(s)) return { label: 'Figma', shortHost, kind: 'design' };
  if (/modao\.cc|mastergo\.com|js\.design/.test(s)) return { label: '原型/设计图', shortHost, kind: 'design' };
  if (/notion\.(so|site)/.test(s)) return { label: 'Notion', shortHost, kind: 'doc' };
  if (/yuque\.com/.test(s)) return { label: '语雀文档', shortHost, kind: 'doc' };
  if (/zentao/.test(s)) return { label: '禅道需求', shortHost, kind: 'doc' };
  return { label: '文档链接', shortHost, kind: 'link' };
}

function formatTaskId(task: any): string {
  if (!task) return '';
  return String(task.displayId || task.code || task.id || '').trim();
}

interface ExtraDocItem {
  name: string;
  size: number;
  content: string;
  path?: string;
  truncated?: boolean;
  isBinary?: boolean;
}

const TEXT_DOC_EXT_RE = /\.(md|markdown|txt|json|yaml|yml|sql|csv|tsv|xml|html|htm|ts|tsx|js|jsx|mjs|cjs|vue|css|scss|less|py|java|go|rs|sh|log|ini|conf|env|toml|properties)$/i;

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const mode = ref<'new-branch' | 'existing' | 'detach'>('new-branch');
const branchName = ref('');
const baseBranch = ref('');
const dirName = ref('');
const linkDeps = ref(true);
const openSession = ref(true);
const carryChanges = ref(false);
const triggerTaskPlan = ref(false);
const planExtraContext = ref('');
const attachedDocs = ref<ExtraDocItem[]>([]);
const isDragOverExtra = ref(false);
const extraInputRef = ref<HTMLTextAreaElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const selectedTasks = ref<any[]>([]);
const creating = ref(false);

const availableExisting = computed(() => {
  const r = repoStore.repo;
  if (!r) return [];
  return r.localBranches.filter((b) => !b.isCurrent && !b.worktreePath);
});

const baseOptions = computed(() => {
  const r = repoStore.repo;
  if (!r) return [];
  if (mode.value === 'existing') {
    const list = availableExisting.value.map((b) => ({ value: b.name, label: b.name }));
    const seen = new Set(list.map((o) => o.value));
    for (const rb of r.remoteBranches.slice(0, 60)) {
      if (seen.has(rb.name)) continue;
      seen.add(rb.name);
      list.push({ value: rb.name, label: `远程: ${rb.name}` });
    }
    if (baseBranch.value && !seen.has(baseBranch.value)) {
      list.unshift({ value: baseBranch.value, label: baseBranch.value });
    }
    return list;
  }
  const seen = new Set<string>();
  const list: Array<{ value: string; label: string }> = [];
  for (const b of r.localBranches) {
    seen.add(b.name);
    list.push({ value: b.name, label: `${b.name}${b.isCurrent ? ' (当前)' : ''}` });
  }
  for (const b of r.remoteBranches.slice(0, 60)) {
    if (seen.has(b.name)) continue;
    seen.add(b.name);
    list.push({ value: b.name, label: `远程: ${b.name}` });
  }
  if (baseBranch.value && !seen.has(baseBranch.value)) {
    list.unshift({ value: baseBranch.value, label: baseBranch.value });
  }
  return list;
});

const baseWarn = computed(() => {
  if (mode.value === 'existing') {
    const b = String(baseBranch.value || '');
    if (/^(?:origin\/)?(?:master|main|uat|test|demo|stage|pre_prod)$/.test(b) && b.startsWith('origin/')) {
      return `⚠️ 远程受保护/环境分支「${b}」将以游离模式 (--detach) 创建工作树`;
    }
    return '';
  }
  if (mode.value !== 'new-branch') return '';
  const b = String(baseBranch.value || '').replace(/^origin\//, '');
  if (!b || b === 'master' || b === 'main') return '';
  return `⚠️ 基线「${baseBranch.value}」非 master/main，新工作树分支将携带其未合入提交`;
});

const pathPreview = computed(() => {
  const mainRoot = repoStore.repo?.mainRepoRoot || repoStore.repo?.repoRoot || '';
  if (!mainRoot) return '-';
  const slug = ((dirName.value.trim() || branchName.value.trim() || baseBranch.value || 'wt')
    .replace(/^origin\//, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)) || 'wt';
  const norm = mainRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  const parent = idx > 0 ? norm.slice(0, idx) : '';
  const repoBase = idx > 0 ? norm.slice(idx + 1) : norm;
  return `${parent}/${repoBase}-worktrees/${slug}`;
});

const hasCurrentChanges = computed(() => (repoStore.repo?.changes?.total || 0) > 0);
const eligibleSelectedTasks = computed(() => selectedTasks.value.filter(isPlanEligible));
const canTriggerPlan = computed(() =>
  Boolean(mode.value !== 'detach' && openSession.value && eligibleSelectedTasks.value.length > 0),
);
const showPlanExtraBox = computed(() => Boolean(canTriggerPlan.value && triggerTaskPlan.value));

const detectedExtraLinks = computed(() => {
  const raw = planExtraContext.value || '';
  const matches = raw.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
  const seen = new Set<string>();
  const out: Array<{ url: string; label: string; shortHost: string; kind: string }> = [];
  for (const m of matches) {
    const clean = m.replace(/[.,;，。；]+$/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ url: clean, ...classifyUrlBadge(clean) });
  }
  return out;
});

const taskPickSummary = computed(() => {
  const list = selectedTasks.value;
  if (!list.length) return '选择要绑定的研发任务（可多选，留空不绑定）';
  if (list.length === 1) {
    return `${formatTaskId(list[0])} ${list[0].title || ''}`.trim();
  }
  return `已选 ${list.length} 个任务：${formatTaskId(list[0])} 等（点击继续多选）`;
});

function pickDefaultBase(): string {
  const r = repoStore.repo;
  if (!r) return '';
  return (
    r.remoteBranches.find((b) => b.name === 'origin/master' || b.name === 'origin/main')?.name
    || r.localBranches.find((b) => b.name === 'master' || b.name === 'main')?.name
    || r.currentBranch
    || baseOptions.value[0]?.value
    || ''
  );
}

watch(
  () => [repoStore.showCreateWorktree, repoStore.createWorktreePreset] as const,
  ([open, preset]) => {
    if (!open) return;
    if (preset) {
      mode.value = preset.mode;
      baseBranch.value = preset.base;
      repoStore.createWorktreePreset = null;
      return;
    }
    if (mode.value === 'existing') {
      baseBranch.value = availableExisting.value[0]?.name || baseOptions.value[0]?.value || '';
    } else {
      baseBranch.value = pickDefaultBase();
    }
  },
  { immediate: true },
);

watch(mode, (nextMode, prevMode) => {
  if (!repoStore.showCreateWorktree || nextMode === prevMode) return;
  if (repoStore.createWorktreePreset) return;
  if (nextMode === 'existing') {
    if (!availableExisting.value.some((b) => b.name === baseBranch.value)) {
      baseBranch.value = availableExisting.value[0]?.name || baseOptions.value[0]?.value || '';
    }
  } else if (!baseBranch.value) {
    baseBranch.value = pickDefaultBase();
  }
});

watch(baseBranch, (b) => {
  if (mode.value !== 'existing' || !b) return;
  const bound = repoStore.repo?.zentaoBindings?.[b];
  if (bound && !selectedTasks.value.length) {
    selectedTasks.value = Array.isArray(bound.items) && bound.items.length ? [...bound.items] : [bound];
  }
});

watch(showPlanExtraBox, async (visible) => {
  if (!visible) return;
  await nextTick();
  extraInputRef.value?.focus();
});

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && repoStore.showCreateWorktree) {
    e.stopPropagation();
    repoStore.showCreateWorktree = false;
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown));
onUnmounted(() => window.removeEventListener('keydown', handleKeydown));

function removeSelectedTask(key: string): void {
  selectedTasks.value = selectedTasks.value.filter((t) => String(t.key || t.id) !== key);
}

function pickTask(ev: MouseEvent): void {
  openZentaoPicker({
    anchorEl: ev.currentTarget as HTMLElement,
    branch: '',
    multiSelect: true,
    selectedKeys: selectedTasks.value.map((t) => String(t.key || '')),
    onSelect: (item: any) => {
      if (!item) {
        selectedTasks.value = [];
        return;
      }
      const k = String(item.key || item.id || '');
      if (!k) return;
      const exists = selectedTasks.value.some((t) => String(t.key || t.id) === k);
      if (exists) {
        selectedTasks.value = selectedTasks.value.filter((t) => String(t.key || t.id) !== k);
      } else {
        selectedTasks.value = [...selectedTasks.value, item];
      }
    },
  });
}

function removeAttachedDoc(idx: number): void {
  attachedDocs.value = attachedDocs.value.filter((_, i) => i !== idx);
}

function appendDocsUnique(nextDocs: ExtraDocItem[]): number {
  let added = 0;
  for (const doc of nextDocs) {
    if (!doc || !doc.name) continue;
    if (attachedDocs.value.length >= 8) {
      showToast('最多支持附加 8 个补充文档', 'warn');
      break;
    }
    const normPath = (p?: string) => String(p || '').replace(/\\/g, '/').toLowerCase();
    const dupIdx = attachedDocs.value.findIndex(
      (d) => (doc.path && d.path && normPath(d.path) === normPath(doc.path)) || (d.name === doc.name && d.size === doc.size),
    );
    if (dupIdx >= 0) {
      attachedDocs.value.splice(dupIdx, 1, doc);
    } else {
      attachedDocs.value.push(doc);
      added += 1;
    }
  }
  return added;
}

async function ingestBrowserFiles(fileList: FileList | File[]): Promise<void> {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const parsed: ExtraDocItem[] = [];
  let unsupportedCount = 0;
  for (const file of files.slice(0, 8)) {
    const filePath = typeof (file as any).path === 'string' ? String((file as any).path).trim() : '';
    const isLikelyText = TEXT_DOC_EXT_RE.test(file.name)
      || String(file.type || '').startsWith('text/')
      || /json|xml|javascript|typescript|yaml|markdown/i.test(String(file.type || ''));
    if (isLikelyText || file.size <= 256 * 1024) {
      try {
        const rawText = await file.text();
        const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
        const hasNul = text.slice(0, 4096).includes('\u0000');
        if (!hasNul && text.trim()) {
          parsed.push({
            name: file.name,
            size: file.size,
            path: filePath || undefined,
            content: text.slice(0, 24000),
            truncated: text.length > 24000,
            isBinary: false,
          });
          continue;
        }
      } catch {}
    }
    if (filePath) {
      parsed.push({
        name: file.name,
        size: file.size,
        path: filePath,
        content: '',
        isBinary: true,
      });
    } else {
      unsupportedCount += 1;
    }
  }
  if (parsed.length) {
    appendDocsUnique(parsed);
    showToast(`已附加 ${parsed.length} 个文档（${parsed.map((d) => d.name).join('、')}）`, 'ok', 2800);
  }
  if (unsupportedCount > 0) {
    showToast('仅支持直接读取文本/Markdown/JSON 等文档，二进制文件请粘贴链接或本地路径', 'warn', 3500);
  }
}

function triggerPickFiles(): void {
  if (!fileInputRef.value) return;
  fileInputRef.value.value = '';
  fileInputRef.value.click();
}

async function handleFileInputChange(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement | null;
  if (input?.files?.length) {
    await ingestBrowserFiles(input.files);
  }
  if (input) input.value = '';
}

function handleExtraDragOver(ev: DragEvent): void {
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  isDragOverExtra.value = true;
}

function handleExtraDragLeave(ev: DragEvent): void {
  const cur = ev.currentTarget as HTMLElement | null;
  const rel = ev.relatedTarget as Node | null;
  if (cur && rel && cur.contains(rel)) return;
  isDragOverExtra.value = false;
}

async function handleExtraDrop(ev: DragEvent): Promise<void> {
  ev.preventDefault();
  isDragOverExtra.value = false;
  const dt = ev.dataTransfer;
  if (!dt) return;

  if (dt.files && dt.files.length > 0) {
    await ingestBrowserFiles(dt.files);
    return;
  }

  const uriRaw = dt.getData('text/uri-list') || '';
  const plainRaw = dt.getData('text/plain') || '';
  const lines = `${uriRaw}\n${plainRaw}`
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^["']|["']$/g, ''))
    .filter((l) => l && !l.startsWith('#'));

  const filePaths = lines.filter((l) =>
    /^file:\/\//i.test(l)
    || /^\/(?:Users|home|tmp|var|Volumes)\//.test(l)
    || /^[A-Za-z]:[\\/]/.test(l)
    || /^\\\\[^\\]+\\/.test(l),
  );
  if (filePaths.length) {
    const res = await apiPost<any>('/api/worktree/read-doc-file', { paths: filePaths });
    if (res.ok && Array.isArray(res.docs) && res.docs.length) {
      appendDocsUnique(res.docs);
      showToast(`已附加 ${res.docs.length} 个本地文档`, 'ok', 2800);
      return;
    }
  }

  const dropText = plainRaw.trim() || uriRaw.trim();
  if (dropText) {
    planExtraContext.value = planExtraContext.value.trim()
      ? `${planExtraContext.value.trim()}\n${dropText}`
      : dropText;
    return;
  }

  showToast('未读取到文件内容（若从企微/飞书拖入，请先点击下载到本地后再拖入，或点右上角「添加文件」）', 'warn', 4200);
}

async function handleExtraPaste(ev: ClipboardEvent): Promise<void> {
  const files = ev.clipboardData?.files;
  if (files && files.length > 0) {
    ev.preventDefault();
    await ingestBrowserFiles(files);
  }
}

function clearForm(): void {
  branchName.value = '';
  dirName.value = '';
  selectedTasks.value = [];
  carryChanges.value = false;
  triggerTaskPlan.value = false;
  planExtraContext.value = '';
  attachedDocs.value = [];
}

async function submit(): Promise<void> {
  const r = repoStore.repo;
  if (!r || creating.value) return;
  if (mode.value === 'new-branch' && !branchName.value.trim()) {
    showToast('请输入新分支名称', 'warn');
    return;
  }
  if (!baseBranch.value) {
    showToast('请选择基线分支', 'warn');
    return;
  }
  creating.value = true;
  beginMutation();
  // 在 clearForm() 前快照会话与计划参数，确保 Orca 下创建后联动新建会话时保留触发计划与补充上下文/文档
  const shouldOpenSession = openSession.value;
  const shouldTriggerPlan = Boolean(canTriggerPlan.value && triggerTaskPlan.value);
  const extraContextSnap = shouldTriggerPlan ? planExtraContext.value.trim() : '';
  const extraDocsSnap = shouldTriggerPlan && attachedDocs.value.length ? [...attachedDocs.value] : [];
  const branchHintSnap = mode.value === 'new-branch' ? branchName.value.trim() : '';
  try {
    const res = await apiPost('/api/worktree/create', {
      workspace: r.repoRoot,
      mode: mode.value,
      newBranch: mode.value === 'new-branch' ? branchName.value.trim() : '',
      base: baseBranch.value,
      dirName: dirName.value.trim(),
      fetchFirst: true,
      linkDeps: linkDeps.value,
      openSession: shouldOpenSession,
      carryChanges: hasCurrentChanges.value && carryChanges.value,
      triggerTaskPlan: shouldTriggerPlan,
      planExtraContext: extraContextSnap,
      planExtraDocs: extraDocsSnap.length ? extraDocsSnap : undefined,
      zentaoItems: selectedTasks.value.length ? selectedTasks.value : undefined,
      zentaoItem: selectedTasks.value[0] || undefined,
    });
    if (res.ok) {
      clearForm();
      repoStore.showCreateWorktree = false;
      if (res.state) {
        applyRepoState(res.state);
      } else {
        loadState(false).catch(() => {});
      }
      showToast(res.message || '工作树创建成功', 'ok', 4000);
      if (shouldOpenSession && res.conversationId && window.sidecar?.ui?.toggleConversation) {
        // 对齐旧版：切会话前先标记待回「工作树」Tab（localStorage 跨 iframe 重建存活），
        // 避免宿主重建面板后落在默认 Tab 引发整壳重新加载观感
        markPendingTab('worktrees');
        window.sidecar.ui.toggleConversation(res.conversationId);
      } else if (shouldOpenSession && res.worktreePath) {
        await openWorktreeSession(
          res.worktreePath,
          res.branch || branchHintSnap,
          false,
          shouldTriggerPlan && !res.conversationId,
          '',
          shouldTriggerPlan
            ? { planExtraContext: extraContextSnap, planExtraDocs: extraDocsSnap }
            : undefined,
        );
      }
    } else {
      showToast(res.error || '创建工作树失败', 'err', 4500);
    }
  } finally {
    endMutation();
    creating.value = false;
  }
}
</script>

<template>
  <Transition name="gb-panel">
    <div v-if="repoStore.showCreateWorktree" class="panel-box">
    <div class="wt-modes">
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'new-branch' }" @click="mode = 'new-branch'">
        ✨ 新建分支
      </button>
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'existing' }" @click="mode = 'existing'">
        📂 已有分支
      </button>
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'detach' }" @click="mode = 'detach'">
        🔍 临时游离
      </button>
    </div>

    <div v-if="mode === 'new-branch'" class="field-row">
      <label class="field-label">新分支名称</label>
      <input
        v-model="branchName"
        class="input"
        placeholder="例如：feat/xxx 或 fix/bug-123"
        @keydown.enter.prevent="submit"
      />
    </div>

    <div class="field-row">
      <label class="field-label">
        {{ mode === 'existing' ? '选择已有本地分支' : mode === 'detach' ? '基于引用（游离检出）' : '基于分支（基线）' }}
      </label>
      <select v-model="baseBranch" class="select">
        <option v-for="o in baseOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
      </select>
      <div v-if="baseWarn" class="base-warn">{{ baseWarn }}</div>
    </div>

    <!-- 关联研发任务（可选，支持多选） -->
    <div v-if="repoStore.repo?.zentaoAvailable && mode !== 'detach'" class="field-row">
      <label class="field-label">关联研发任务（可选，支持多选）</label>
      <div class="task-pick-row">
        <button type="button" class="btn btn-sm task-pick-btn" @click="pickTask($event)">
          <span class="tp-text">{{ taskPickSummary }}</span>
          <span>▾</span>
        </button>
        <button v-if="selectedTasks.length" type="button" class="btn btn-xs" title="清空已选任务" @click="selectedTasks = []">×</button>
      </div>
      <div v-if="selectedTasks.length > 1" class="selected-task-chips">
        <span
          v-for="t in selectedTasks"
          :key="t.key || t.id"
          class="selected-task-chip"
          :class="{ 'is-bug': t.type === 'bug' }"
          :title="`${formatTaskId(t)} ${t.title || ''}`"
        >
          <span class="stc-id">{{ formatTaskId(t) }}</span>
          <span class="stc-title">{{ t.title || formatTaskId(t) }}</span>
          <button type="button" class="stc-rm" title="移除" @click="removeSelectedTask(String(t.key || t.id))">×</button>
        </span>
      </div>
    </div>

    <div class="field-row">
      <label class="field-label">目录名称（留空自动按分支名生成）</label>
      <input v-model="dirName" class="input" placeholder="留空自动生成" />
      <div class="path-preview" :title="pathPreview">路径预览：{{ pathPreview }}</div>
    </div>

    <div class="opts-row">
      <label class="checkbox-label">
        <input v-model="linkDeps" type="checkbox" /> 克隆主仓库 node_modules
      </label>
      <label class="checkbox-label">
        <input v-model="openSession" type="checkbox" /> 创建后自动切入会话
      </label>
      <label v-if="canTriggerPlan" class="checkbox-label">
        <input v-model="triggerTaskPlan" type="checkbox" /> 立即触发任务计划
      </label>
      <label v-if="hasCurrentChanges" class="checkbox-label">
        <input v-model="carryChanges" type="checkbox" /> 带走当前未提交改动 ({{ repoStore.repo?.changes.total }})
      </label>
    </div>

    <!-- 勾选立即触发任务计划后平滑展开：补充需求文档 / 链接（选填） -->
    <div class="gb-collapse" :class="{ open: showPlanExtraBox }">
      <div class="gb-collapse-inner">
        <div
          class="plan-extra-box"
          :class="{ 'is-dragover': isDragOverExtra }"
          @dragenter="handleExtraDragOver"
          @dragover="handleExtraDragOver"
          @dragleave="handleExtraDragLeave"
          @drop="handleExtraDrop"
        >
          <div class="plan-extra-head">
            <label class="field-label">补充需求文档 / 链接（可选）</label>
            <div class="plan-extra-meta">
              <button type="button" class="plan-extra-pick-btn" title="选择本地 .md / .txt / .json 等文档附加到任务计划" @click="triggerPickFiles">
                📎 添加文件
              </button>
              <button v-if="planExtraContext.trim() || attachedDocs.length" type="button" class="plan-extra-clear" @click="planExtraContext = ''; attachedDocs = []">清空</button>
            </div>
          </div>
          <input
            ref="fileInputRef"
            type="file"
            multiple
            accept=".md,.markdown,.txt,.json,.yaml,.yml,.sql,.csv,.xml,.html,.ts,.js,.vue,.log,text/*"
            style="display:none"
            @change="handleFileInputChange"
          />
          <textarea
            ref="extraInputRef"
            v-model="planExtraContext"
            class="textarea plan-extra-textarea"
            rows="3"
            maxlength="12000"
            placeholder="可选：拖入/粘贴 .md 文档，或粘贴飞书 / Apifox / 蓝湖 / 腾讯文档链接与补充说明（留空直接创建）…"
            @paste="handleExtraPaste"
          ></textarea>
          <div v-if="attachedDocs.length" class="plan-doc-chips">
            <span
              v-for="(doc, idx) in attachedDocs"
              :key="`${doc.name}-${idx}`"
              class="plan-doc-chip"
              :title="doc.path || `${doc.name}（${formatFileSize(doc.size)}）`"
            >
              <span class="pdc-icon">📄</span>
              <span class="pdc-name">{{ doc.name }}</span>
              <span v-if="doc.size" class="pdc-size">{{ formatFileSize(doc.size) }}</span>
              <span v-if="doc.truncated" class="pdc-cut">已截断</span>
              <button type="button" class="pdc-rm" title="移除附件" @click="removeAttachedDoc(idx)">×</button>
            </span>
          </div>
          <div v-if="detectedExtraLinks.length" class="plan-link-pills">
            <span
              v-for="lk in detectedExtraLinks.slice(0, 6)"
              :key="lk.url"
              class="plan-link-pill"
              :class="`is-${lk.kind}`"
              :title="lk.url"
            >
              <strong>{{ lk.label }}</strong>
              <span class="plp-host">{{ lk.shortHost }}</span>
            </span>
            <span v-if="detectedExtraLinks.length > 6" class="plan-link-pill is-more">
              +{{ detectedExtraLinks.length - 6 }} 条链接
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="actions-row">
      <span class="field-label">
        {{ mode === 'new-branch' ? '适合并行开发新需求' : mode === 'existing' ? '把已有分支独立拉出工作树' : '临时查看/测试某分支代码' }}
      </span>
      <div class="right-btns">
        <button v-if="branchName || dirName || selectedTasks.length || planExtraContext || attachedDocs.length" class="btn btn-sm" @click="clearForm">清空</button>
        <button class="btn btn-sm" @click="repoStore.showCreateWorktree = false">取消</button>
        <button class="btn btn-sm btn-primary" :class="{ 'is-loading': creating }" :disabled="creating" @click="submit">
          {{ creating ? '创建中...' : '一键创建' }}
        </button>
      </div>
    </div>
    </div>
  </Transition>
</template>

<style scoped>
.wt-modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.wt-mode-btn {
  padding: 5px 6px;
  border-radius: 5px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  font-size: 11.5px;
  cursor: pointer;
}
.wt-mode-btn.active {
  background: color-mix(in srgb, var(--gb-primary) 16%, var(--gb-bg));
  border-color: var(--gb-primary);
  color: var(--gb-primary-text);
  font-weight: 600;
}
.base-warn {
  font-size: 11px;
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
  margin-top: 2px;
}
.task-pick-row {
  display: flex;
  gap: 5px;
  align-items: center;
}
.task-pick-btn {
  flex: 1;
  min-width: 0;
  justify-content: space-between;
}
.tp-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.path-preview {
  font-family: var(--gb-font-mono);
  font-size: 10.5px;
  color: var(--gb-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.opts-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.actions-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.right-btns {
  display: flex;
  gap: 5px;
}
.selected-task-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
.selected-task-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: 5px;
  font-size: 11px;
  background: color-mix(in srgb, #6366f1 14%, transparent);
  border: 1px solid color-mix(in srgb, #6366f1 34%, transparent);
  color: var(--gb-fg);
}
.selected-task-chip.is-bug {
  background: color-mix(in srgb, #f43f5e 12%, transparent);
  border-color: color-mix(in srgb, #f43f5e 34%, transparent);
}
.stc-id {
  font-family: var(--gb-font-mono);
  font-weight: 600;
  color: color-mix(in srgb, #6366f1 84%, var(--gb-fg));
  flex-shrink: 0;
}
.selected-task-chip.is-bug .stc-id {
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
}
.stc-title {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--gb-muted);
}
.stc-rm {
  border: none;
  background: transparent;
  color: var(--gb-subtle);
  cursor: pointer;
  padding: 0 2px;
  line-height: 1;
  font-size: 12px;
}
.stc-rm:hover {
  color: var(--gb-fg);
}
.plan-extra-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--gb-primary) 30%, var(--gb-border));
  background: color-mix(in srgb, var(--gb-primary) 6%, var(--gb-bg));
  transition: border-color 0.14s var(--gb-ease), background-color 0.14s var(--gb-ease);
}
.plan-extra-box.is-dragover {
  border-color: var(--gb-primary);
  border-style: dashed;
  background: color-mix(in srgb, var(--gb-primary) 14%, var(--gb-bg));
}
.plan-extra-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.plan-extra-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.plan-extra-pick-btn {
  border: 1px solid color-mix(in srgb, var(--gb-primary) 38%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
  color: var(--gb-primary-text);
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.12s var(--gb-ease);
}
.plan-extra-pick-btn:hover {
  background: color-mix(in srgb, var(--gb-primary) 22%, transparent);
}
.plan-doc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.plan-doc-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: 5px;
  font-size: 11px;
  background: color-mix(in srgb, var(--gb-green) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--gb-green) 34%, transparent);
  color: var(--gb-fg);
}
.pdc-icon {
  font-size: 11px;
  flex-shrink: 0;
}
.pdc-name {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.pdc-size,
.pdc-cut {
  font-size: 10px;
  color: var(--gb-muted);
  flex-shrink: 0;
}
.pdc-rm {
  border: none;
  background: transparent;
  color: var(--gb-subtle);
  cursor: pointer;
  padding: 0 2px;
  line-height: 1;
  font-size: 12px;
}
.pdc-rm:hover {
  color: var(--gb-fg);
}
.plan-extra-clear {
  border: none;
  background: transparent;
  color: var(--gb-primary-text);
  font-size: 10.5px;
  cursor: pointer;
  padding: 0;
}
.plan-extra-clear:hover {
  text-decoration: underline;
}
.plan-extra-textarea {
  min-height: 62px;
  resize: vertical;
  font-size: 11.5px;
  line-height: 1.45;
}
.plan-link-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.plan-link-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1.5px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  background: color-mix(in srgb, var(--gb-fg) 8%, transparent);
  color: var(--gb-muted);
}
.plan-link-pill strong {
  font-weight: 600;
  flex-shrink: 0;
}
.plan-link-pill.is-feishu {
  background: rgba(51, 112, 255, 0.14);
  color: color-mix(in srgb, #3370ff 82%, var(--gb-fg));
}
.plan-link-pill.is-apifox {
  background: rgba(249, 115, 22, 0.15);
  color: color-mix(in srgb, #f97316 82%, var(--gb-fg));
}
.plan-link-pill.is-design {
  background: rgba(168, 85, 247, 0.15);
  color: color-mix(in srgb, #a855f7 82%, var(--gb-fg));
}
.plan-link-pill.is-doc {
  background: rgba(16, 185, 129, 0.14);
  color: color-mix(in srgb, #10b981 82%, var(--gb-fg));
}
.plp-host {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}
</style>
