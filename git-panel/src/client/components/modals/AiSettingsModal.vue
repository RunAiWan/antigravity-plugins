<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore } from '@/stores/repo';
import { aiStore, loadAiConfig, loadAiModels } from '@/stores/ai';
import { showToast } from '@/stores/toast';

interface FetchedModelItem {
  id: string;
  meta?: string;
  displayName?: string;
}

const mode = ref<'claude-code' | 'custom'>('claude-code');
const protocol = ref<'anthropic' | 'openai'>('anthropic');
const baseUrl = ref('');
const apiKey = ref('');
const showKey = ref(false);
const authField = ref('ANTHROPIC_AUTH_TOKEN');
const modelsText = ref('');
const selectedModel = ref('');
const saving = ref(false);
const testing = ref(false);
const fetchingModels = ref(false);
const testMsg = ref('');
const testOk = ref<boolean | null>(null);

// 获取模型列表弹窗（1:1 对齐原版：分组置顶 + meta 显示 + 刷新 + 搜索 + 全选/全不选 + 只看已选）
const showPicker = ref(false);
const pickerSearchRef = ref<HTMLInputElement | null>(null);
const fetchedModels = ref<FetchedModelItem[]>([]);
const extraSelectedIds = ref<string[]>([]);
const pickerSelected = ref<Set<string>>(new Set());
const pickerQuery = ref('');
const pickerOnlySelected = ref(false);

function parseCurrentModels(): string[] {
  return modelsText.value
    .split(/[\r\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const fetchedIdSet = computed(() => new Set(fetchedModels.value.map((m) => m.id)));

const totalCount = computed(() => extraSelectedIds.value.length + fetchedModels.value.length);
const selectedCount = computed(
  () =>
    extraSelectedIds.value.filter((id) => pickerSelected.value.has(id)).length
    + fetchedModels.value.filter((m) => pickerSelected.value.has(m.id)).length,
);

function matchModelItem(id: string, meta = ''): boolean {
  if (pickerOnlySelected.value && !pickerSelected.value.has(id)) return false;
  const q = pickerQuery.value.trim().toLowerCase();
  if (!q) return true;
  return id.toLowerCase().includes(q) || String(meta || '').toLowerCase().includes(q);
}

const extraVisible = computed(() =>
  extraSelectedIds.value.filter((id) => !fetchedIdSet.value.has(id) && matchModelItem(id)),
);

const fetchedVisible = computed(() =>
  fetchedModels.value.filter((m) => matchModelItem(m.id, m.meta || m.displayName || '')),
);

watch(
  () => repoStore.showAiSettings,
  async (open) => {
    if (!open) {
      showPicker.value = false;
      return;
    }
    testMsg.value = '';
    testOk.value = null;
    showKey.value = false;
    await loadAiConfig();
    mode.value = aiStore.mode;
    protocol.value = aiStore.custom.protocol;
    baseUrl.value = aiStore.custom.baseUrl;
    apiKey.value = '';
    authField.value = aiStore.custom.authField || 'ANTHROPIC_AUTH_TOKEN';
    modelsText.value = (aiStore.custom.models || []).join(', ');
    selectedModel.value = aiStore.custom.selectedModel || '';
  },
);

function buildCustomPayload() {
  const models = parseCurrentModels();
  const sel = selectedModel.value.trim();
  return {
    protocol: protocol.value,
    baseUrl: baseUrl.value.trim(),
    apiKey: apiKey.value.trim(),
    authField: authField.value,
    models,
    selectedModel: models.includes(sel) ? sel : models[0] || '',
  };
}

async function fetchModelsAndOpenPicker(): Promise<void> {
  const custom = buildCustomPayload();
  if (!custom.baseUrl) {
    showToast('请先填写 Base URL', 'err');
    return;
  }
  fetchingModels.value = true;
  try {
    // 严格按后端契约传入 { custom }
    const res = await apiPost('/api/ai/fetch-models', { custom });
    if (!res.ok) {
      showToast(res.error || '获取模型列表失败', 'err', 4000);
      return;
    }
    const rawList: any[] = Array.isArray(res.models) ? res.models : [];
    const normalized: FetchedModelItem[] = rawList
      .map((item) =>
        typeof item === 'string'
          ? { id: item, meta: '' }
          : {
              id: String(item?.id || '').trim(),
              meta: String(item?.meta || item?.displayName || '').trim(),
              displayName: String(item?.displayName || '').trim(),
            },
      )
      .filter((m) => Boolean(m.id));
    if (!normalized.length) {
      showToast('供应商返回的模型列表为空', 'err');
      return;
    }
    fetchedModels.value = normalized;
    const current = parseCurrentModels();
    const fIds = new Set(normalized.map((m) => m.id));
    extraSelectedIds.value = current.filter((id) => !fIds.has(id));
    pickerSelected.value = new Set(current);
    pickerQuery.value = '';
    pickerOnlySelected.value = false;
    showPicker.value = true;
    await nextTick();
    pickerSearchRef.value?.focus();
  } catch (err: any) {
    showToast(err?.message || '获取模型列表失败', 'err');
  } finally {
    fetchingModels.value = false;
  }
}

function togglePickerModel(id: string): void {
  const next = new Set(pickerSelected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  pickerSelected.value = next;
}

function selectAllVisible(): void {
  const next = new Set(pickerSelected.value);
  for (const id of extraVisible.value) next.add(id);
  for (const m of fetchedVisible.value) next.add(m.id);
  pickerSelected.value = next;
}

function selectNoneVisible(): void {
  const next = new Set(pickerSelected.value);
  for (const id of extraVisible.value) next.delete(id);
  for (const m of fetchedVisible.value) next.delete(m.id);
  pickerSelected.value = next;
}

function applyPicker(): void {
  const ordered = [
    ...extraSelectedIds.value.filter((id) => pickerSelected.value.has(id)),
    ...fetchedModels.value.map((m) => m.id).filter((id) => pickerSelected.value.has(id)),
  ];
  modelsText.value = ordered.join(', ');
  if (!selectedModel.value || !ordered.includes(selectedModel.value)) {
    selectedModel.value = ordered[0] || '';
  }
  showPicker.value = false;
}

async function testConn(): Promise<void> {
  testing.value = true;
  testMsg.value = '检测中…';
  testOk.value = null;
  try {
    const custom = buildCustomPayload();
    const res = await apiPost('/api/ai/test', {
      workspace: repoStore.repo?.repoRoot || repoStore.activeWorkspace || undefined,
      mode: mode.value,
      custom,
    });
    if (res.ok) {
      testOk.value = true;
      testMsg.value = `可用 (${res.latencyMs || 0}ms)`;
      showToast(res.message || `连接成功（耗时 ${res.latencyMs || 0}ms）`, 'ok');
    } else {
      testOk.value = false;
      testMsg.value = res.error || '连接失败';
      showToast(res.error || '连通测试失败', 'err', 4500);
    }
  } catch (err: any) {
    testOk.value = false;
    testMsg.value = err?.message || '测试失败';
    showToast(err?.message || '连通测试失败', 'err', 4500);
  } finally {
    testing.value = false;
  }
}

async function save(): Promise<void> {
  saving.value = true;
  try {
    const custom = buildCustomPayload();
    const res = await apiPost('/api/ai/config', {
      mode: mode.value,
      custom: {
        ...custom,
        apiKey: custom.apiKey || undefined,
      },
    });
    if (res.ok) {
      aiStore.healthByModel = {};
      await loadAiModels(true);
      repoStore.showAiSettings = false;
      showToast('AI 配置已保存并应用', 'ok');
    } else {
      showToast(res.error || '保存失败', 'err');
    }
  } catch (err: any) {
    showToast(err?.message || '保存失败', 'err');
  } finally {
    saving.value = false;
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (!repoStore.showAiSettings || e.key !== 'Escape') return;
  e.stopPropagation();
  if (showPicker.value) showPicker.value = false;
  else if (!saving.value) repoStore.showAiSettings = false;
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="repoStore.showAiSettings" class="gb-modal-mask" @click.self="repoStore.showAiSettings = false">
      <div class="gb-modal" role="dialog" aria-modal="true">
        <div class="gb-modal-head">
          <span class="gb-modal-title">AI 模型配置</span>
          <button type="button" class="btn btn-xs" @click="repoStore.showAiSettings = false">✕</button>
        </div>

        <div class="gb-modal-body">
          <div class="field-row">
            <span class="field-label">配置来源</span>
            <div class="gb-seg-tabs" :class="{ 'is-custom': mode === 'custom' }">
              <button
                type="button"
                class="gb-seg-btn"
                :class="{ active: mode === 'claude-code' }"
                @click="mode = 'claude-code'"
              >
                本机 Claude Code（默认）
              </button>
              <button
                type="button"
                class="gb-seg-btn"
                :class="{ active: mode === 'custom' }"
                @click="mode = 'custom'"
              >
                自定义 API
              </button>
            </div>
          </div>

          <!-- 原版平滑高度折叠切换 -->
          <div class="gb-collapse" :class="{ open: mode === 'claude-code' }">
            <div class="gb-collapse-inner">
              <div class="gb-hint">
                自动读取本机 <code>~/.claude/settings.json</code> 中的模型列表与认证信息，并通过本机 <code>claude</code> CLI 执行。
              </div>
            </div>
          </div>

          <div class="gb-collapse" :class="{ open: mode === 'custom' }">
            <div class="gb-collapse-inner">
              <div class="gb-collapse-stack">
                <div class="field-row">
                  <label class="field-label">上游格式</label>
                  <select v-model="protocol" class="select">
                    <option value="anthropic">Anthropic Messages (原生)</option>
                    <option value="openai">OpenAI Chat Completions (兼容)</option>
                  </select>
                </div>

                <div class="field-row">
                  <label class="field-label">Base URL</label>
                  <div class="input-clear-wrap">
                    <input v-model="baseUrl" class="input" placeholder="https://api.anthropic.com" autocomplete="off" />
                    <button v-if="baseUrl" type="button" class="input-clear-btn" aria-label="清空" @click="baseUrl = ''">×</button>
                  </div>
                </div>

                <div class="field-row">
                  <label class="field-label">API Key</label>
                  <div class="key-row">
                    <div class="input-clear-wrap" style="flex:1">
                      <input
                        v-model="apiKey"
                        :type="showKey ? 'text' : 'password'"
                        class="input"
                        placeholder="输入 API Key"
                        autocomplete="off"
                      />
                      <button v-if="apiKey" type="button" class="input-clear-btn" aria-label="清空" @click="apiKey = ''">×</button>
                    </div>
                    <button type="button" class="btn btn-xs" title="显示/隐藏 API Key" @click="showKey = !showKey">
                      👁
                    </button>
                  </div>
                  <div v-if="aiStore.custom.hasApiKey" class="gb-hint">
                    已保存：{{ aiStore.custom.apiKeyMasked }}（留空保持不变）
                  </div>
                </div>

                <div class="gb-collapse" :class="{ open: protocol === 'anthropic' }">
                  <div class="gb-collapse-inner">
                    <div class="field-row">
                      <label class="field-label">认证字段</label>
                      <select v-model="authField" class="select">
                        <option value="ANTHROPIC_AUTH_TOKEN">ANTHROPIC_AUTH_TOKEN（默认）</option>
                        <option value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div class="field-row">
                  <div class="row-between">
                    <label class="field-label">模型名称（多个用英文逗号分隔）</label>
                    <button
                      type="button"
                      class="btn btn-xs"
                      :class="{ 'is-loading': fetchingModels }"
                      :disabled="fetchingModels"
                      title="从上游 /v1/models 获取模型列表并勾选"
                      @click="fetchModelsAndOpenPicker"
                    >
                      {{ fetchingModels ? '获取中…' : '↓ 获取模型列表' }}
                    </button>
                  </div>
                  <div class="input-clear-wrap">
                    <input
                      v-model="modelsText"
                      class="input"
                      placeholder="例如：claude-sonnet-4-20250514, qwen3.8-flash"
                      autocomplete="off"
                    />
                    <button v-if="modelsText" type="button" class="input-clear-btn" aria-label="清空" @click="modelsText = ''">×</button>
                  </div>
                </div>

                <div class="gb-hint">
                  仅保存在本机 <code>~/.gemini/git-branches-ai.json</code>（权限 0600），不会修改 Claude Code 配置。
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="gb-modal-foot">
          <div class="test-left">
            <button type="button" class="btn btn-xs" :class="{ 'is-loading': testing }" :disabled="testing" @click="testConn">
              {{ testing ? '测试中…' : '测试连接' }}
            </button>
            <span class="test-status" :class="{ ok: testOk === true, err: testOk === false }" :title="testMsg">
              {{ testMsg }}
            </span>
          </div>
          <div class="foot-right">
            <button type="button" class="btn btn-sm" @click="repoStore.showAiSettings = false">取消</button>
            <button type="button" class="btn btn-sm btn-primary" :class="{ 'is-loading': saving }" :disabled="saving" @click="save">
              {{ saving ? '保存中…' : '保存并应用' }}
            </button>
          </div>
        </div>
      </div>

      <!-- 原版同款：获取模型列表二级多选弹窗（带独立过渡 + 分组置顶 + meta 显示） -->
      <Transition name="gb-modal">
        <div v-if="showPicker" class="gb-modal-mask picker-mask" @click.self="showPicker = false">
          <div class="gb-modal" role="dialog" aria-modal="true">
            <div class="gb-modal-head">
              <div>
                <div class="gb-modal-title">选择模型</div>
                <div class="gb-hint">勾选的模型会加入列表，取消勾选会从列表中移除。</div>
              </div>
              <div class="foot-right">
                <button
                  type="button"
                  class="btn btn-xs"
                  :class="{ 'is-loading': fetchingModels }"
                  :disabled="fetchingModels"
                  title="重新从供应商获取模型列表"
                  @click="fetchModelsAndOpenPicker"
                >
                  ↻
                </button>
                <button type="button" class="btn btn-xs" @click="showPicker = false">✕</button>
              </div>
            </div>

            <div class="gb-modal-body">
              <div class="gb-mp-toolbar">
                <input
                  ref="pickerSearchRef"
                  v-model="pickerQuery"
                  class="input"
                  placeholder="搜索模型..."
                  autocomplete="off"
                />
                <button type="button" class="btn btn-xs" @click="selectAllVisible">全选</button>
                <button type="button" class="btn btn-xs" @click="selectNoneVisible">全不选</button>
              </div>

              <div class="gb-mp-meta">
                <span>已选 {{ selectedCount }} / 共 {{ totalCount }}</span>
                <label class="checkbox-label" style="font-size: 11px">
                  <input v-model="pickerOnlySelected" type="checkbox" />
                  只看已选
                </label>
              </div>

              <div class="gb-mp-list">
                <template v-if="extraVisible.length">
                  <div class="gb-mp-group">不在供应商列表中</div>
                  <label v-for="id in extraVisible" :key="`ex:${id}`" class="gb-mp-item">
                    <span class="gb-mp-item-left">
                      <input type="checkbox" :checked="pickerSelected.has(id)" @change="togglePickerModel(id)" />
                      <span class="gb-mp-item-name" :title="id">{{ id }}</span>
                    </span>
                  </label>
                </template>

                <template v-if="fetchedVisible.length">
                  <div class="gb-mp-group">供应商返回的模型</div>
                  <label v-for="m in fetchedVisible" :key="`ft:${m.id}`" class="gb-mp-item">
                    <span class="gb-mp-item-left">
                      <input type="checkbox" :checked="pickerSelected.has(m.id)" @change="togglePickerModel(m.id)" />
                      <span class="gb-mp-item-name" :title="m.id">{{ m.id }}</span>
                    </span>
                    <span v-if="m.meta" class="gb-mp-item-meta" :title="m.meta">{{ m.meta }}</span>
                  </label>
                </template>

                <div v-if="!extraVisible.length && !fetchedVisible.length" class="empty-tip">
                  没有匹配的模型
                </div>
              </div>
            </div>

            <div class="gb-modal-foot" style="justify-content: flex-end">
              <span></span>
              <div class="foot-right">
                <button type="button" class="btn btn-sm" @click="showPicker = false">取消</button>
                <button type="button" class="btn btn-sm btn-primary" @click="applyPicker">应用</button>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </Transition>
</template>

<style scoped>
.ai-modal-card {
  width: min(440px, 100%);
}
.gb-seg-tabs {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  background: var(--gb-bg);
  padding: 3px;
  border-radius: var(--gb-radius-sm);
  border: 1px solid var(--gb-border);
}
.gb-seg-tabs::before {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  bottom: 3px;
  width: calc(50% - 3px);
  background: var(--gb-primary);
  border-radius: 4px;
  box-shadow: 0 2px 6px rgba(32, 128, 240, 0.28);
  transform: translateX(0);
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}
.gb-seg-tabs.is-custom::before {
  transform: translateX(100%);
}
.gb-seg-btn {
  position: relative;
  z-index: 1;
  border: none;
  background: transparent;
  color: var(--gb-muted);
  font-size: 12px;
  padding: 5px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.gb-seg-btn:hover { color: var(--gb-fg); }
.gb-seg-btn.active { color: #fff; font-weight: 500; }

.gb-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transform: translateY(-4px);
  pointer-events: none;
  margin-top: -10px;
  transition:
    grid-template-rows 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    margin-top 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}
.gb-collapse.open {
  grid-template-rows: 1fr;
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
  margin-top: 0;
}
.gb-collapse-inner {
  overflow: hidden;
  min-height: 0;
}
.gb-collapse-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.key-row,
.row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.gb-hint {
  font-size: 11px;
  color: var(--gb-muted);
  line-height: 1.45;
}
.footer-between {
  justify-content: space-between;
}
.test-left,
.foot-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.test-status {
  font-size: 11px;
  color: var(--gb-muted);
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.test-status.ok { color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg)); }
.test-status.err { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); }

/* 模型多选弹窗样式（1:1 对齐原版） */
.picker-mask {
  z-index: 2200;
}
.picker-card {
  width: min(440px, 100%);
}
.mp-title {
  font-size: 13px;
  font-weight: 600;
}
.gb-mp-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
}
.gb-mp-toolbar .input {
  flex: 1;
}
.gb-mp-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--gb-muted);
}
.gb-mp-list {
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius-sm);
  background: var(--gb-bg);
}
.gb-mp-group {
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--gb-muted);
  background: color-mix(in srgb, var(--gb-fg) 5%, var(--gb-bg));
  border-bottom: 1px solid var(--gb-border);
  position: sticky;
  top: 0;
  z-index: 2;
}
.gb-mp-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  cursor: pointer;
  border-bottom: 1px solid color-mix(in srgb, var(--gb-border) 45%, transparent);
  font-size: 12px;
  user-select: none;
}
.gb-mp-item:last-child { border-bottom: none; }
.gb-mp-item:hover { background: var(--gb-card-hover); }
.gb-mp-item-left {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}
.gb-mp-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--gb-fg);
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
}
.gb-mp-item-meta {
  font-size: 11px;
  color: var(--gb-muted);
  flex-shrink: 0;
  max-width: 115px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
