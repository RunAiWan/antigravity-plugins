<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { apiGet, apiPost } from '@/api/client';
import { repoStore, loadState } from '@/stores/repo';
import { showToast } from '@/stores/toast';

const provider = ref<'none' | 'devcollab' | 'zentao'>('none');
const baseUrl = ref('');
const token = ref('');
const showToken = ref(false);
const hasSavedToken = ref(false);
const savedTokenMask = ref('');
const assigneeId = ref('');
const assigneeName = ref('');
const people = ref<Array<{ id: string; name: string; username?: string }>>([]);
const projects = ref<Array<{ id: string; name: string; code?: string; archived?: boolean }>>([]);
const selectedProjectIds = ref<string[]>([]);
const syncMcp = ref(false);
const mcpConfigured = ref(false);
const mcpUrl = ref('');
const testStatus = ref('');
const testing = ref(false);

const ztBaseUrl = ref('');
const ztAccount = ref('');
const ztPassword = ref('');
const showZtPassword = ref(false);
const hasSavedZtPassword = ref(false);
const ztRealname = ref('');
const ztTestStatus = ref('');
const ztTesting = ref(false);

const saving = ref(false);

watch(
  () => repoStore.showTaskSourceModal,
  async (open) => {
    if (!open) return;
    testStatus.value = '';
    ztTestStatus.value = '';
    token.value = '';
    showToken.value = false;
    ztPassword.value = '';
    showZtPassword.value = false;
    people.value = [];
    projects.value = [];
    try {
      const res = await apiGet<any>('/api/task-source/config');
      if (res.ok) {
        provider.value = ['devcollab', 'zentao'].includes(res.provider) ? res.provider : 'none';
        const dc = res.devcollab || {};
        baseUrl.value = dc.baseUrl || '';
        hasSavedToken.value = Boolean(dc.hasToken);
        savedTokenMask.value = dc.tokenMasked || '';
        assigneeId.value = dc.assigneeId || '';
        assigneeName.value = dc.assigneeName || '';
        selectedProjectIds.value = Array.isArray(dc.projectIds) ? [...dc.projectIds] : [];
        mcpConfigured.value = Boolean(dc.mcp?.configured);
        mcpUrl.value = dc.mcp?.url || '';
        syncMcp.value = mcpConfigured.value;
        if (assigneeId.value && !people.value.some((p) => p.id === assigneeId.value)) {
          people.value = [{ id: assigneeId.value, name: assigneeName.value || assigneeId.value }];
        }
        if (provider.value === 'devcollab' && baseUrl.value && hasSavedToken.value) {
          testAndLoad(true);
        }
        const zt = res.zentao || {};
        ztBaseUrl.value = zt.baseUrl || '';
        ztAccount.value = zt.account || '';
        hasSavedZtPassword.value = Boolean(zt.hasPassword);
        ztRealname.value = zt.realname || '';
        if (provider.value === 'zentao' && ztBaseUrl.value && ztAccount.value && hasSavedZtPassword.value) {
          ztTestStatus.value = ztRealname.value ? `✅ 已配置账号：${ztRealname.value} (${ztAccount.value})` : `✅ 已配置账号：${ztAccount.value}`;
        }
      }
    } catch {}
  },
);

async function testZentao(): Promise<void> {
  if (ztTesting.value) return;
  ztTesting.value = true;
  ztTestStatus.value = '正在测试禅道登录连接...';
  try {
    const res = await apiPost('/api/task-source/test', {
      provider: 'zentao',
      baseUrl: ztBaseUrl.value.trim(),
      account: ztAccount.value.trim(),
      password: ztPassword.value || undefined,
    });
    if (res.ok) {
      if (res.user?.realname) ztRealname.value = res.user.realname;
      ztTestStatus.value = `✅ ${res.message || '连接成功'}`;
    } else {
      ztTestStatus.value = `❌ ${res.error || '连接失败'}`;
    }
  } catch (err: any) {
    ztTestStatus.value = `❌ ${err?.message || '连接失败'}`;
  } finally {
    ztTesting.value = false;
  }
}

async function testAndLoad(silent = false): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  if (!silent) testStatus.value = '正在测试连接并加载人员与项目...';
  try {
    const res = await apiPost('/api/task-source/test', {
      baseUrl: baseUrl.value.trim(),
      token: token.value.trim(),
      projectIds: selectedProjectIds.value,
    });
    if (res.ok) {
      people.value = Array.isArray(res.people) ? res.people : [];
      projects.value = Array.isArray(res.projects) ? res.projects : [];
      const suggested = res.suggestedAssigneeId || res.guessedAssigneeId;
      if (!assigneeId.value && suggested) {
        assigneeId.value = suggested;
      }
      const matched = people.value.find((p) => p.id === assigneeId.value);
      if (matched) assigneeName.value = matched.name;
      else if (!assigneeName.value && res.suggestedAssigneeName) assigneeName.value = res.suggestedAssigneeName;
      const mcpPart = res.mcp?.ok
        ? `；MCP 已连通（${res.mcp.toolCount} 个工具）`
        : (res.mcp?.error ? `；MCP 不可用：${res.mcp.error}` : '');
      testStatus.value = `✅ 连接成功：共 ${people.value.length} 位成员，${projects.value.length} 个项目${mcpPart}`;
    } else if (!silent) {
      testStatus.value = `❌ ${res.error || '连接失败'}`;
    }
  } catch (err: any) {
    if (!silent) testStatus.value = `❌ ${err?.message || '连接失败'}`;
  } finally {
    testing.value = false;
  }
}

function toggleProject(id: string): void {
  const idx = selectedProjectIds.value.indexOf(id);
  if (idx >= 0) selectedProjectIds.value.splice(idx, 1);
  else selectedProjectIds.value.push(id);
}

async function save(): Promise<void> {
  if (saving.value) return;
  if (provider.value === 'devcollab') {
    if (!baseUrl.value.trim()) {
      showToast('请填写研发协作平台地址', 'warn');
      return;
    }
    if (!token.value.trim() && !hasSavedToken.value) {
      showToast('请填写个人访问令牌（PAT）', 'warn');
      return;
    }
    if (!assigneeId.value) {
      showToast('请先点击「测试连接并加载」并选择你的身份', 'warn');
      return;
    }
  }
  if (provider.value === 'zentao') {
    if (!ztBaseUrl.value.trim()) {
      showToast('请填写禅道地址', 'warn');
      return;
    }
    if (!ztAccount.value.trim()) {
      showToast('请填写禅道登录账号', 'warn');
      return;
    }
    if (!ztPassword.value && !hasSavedZtPassword.value) {
      showToast('请填写禅道登录密码', 'warn');
      return;
    }
  }
  const matched = people.value.find((p) => p.id === assigneeId.value);
  saving.value = true;
  try {
    const res = await apiPost('/api/task-source/config', {
      workspace: repoStore.repo?.repoRoot || repoStore.activeWorkspace || undefined,
      provider: provider.value,
      devcollab: {
        baseUrl: baseUrl.value.trim(),
        token: token.value.trim() || undefined,
        assigneeId: assigneeId.value,
        assigneeName: matched?.name || assigneeName.value,
        projectIds: selectedProjectIds.value,
        syncMcp: syncMcp.value,
        removeMcp: !syncMcp.value && mcpConfigured.value,
      },
      zentao: {
        baseUrl: ztBaseUrl.value.trim(),
        account: ztAccount.value.trim(),
        password: ztPassword.value || undefined,
        realname: ztRealname.value,
      },
    });
    if (res.ok) {
      repoStore.showTaskSourceModal = false;
      if (res.mcpSyncWarning) {
        showToast(res.message || '配置已保存，但 MCP 同步失败', 'warn');
      } else {
        showToast('任务源配置已保存', 'ok');
      }
      await loadState(false);
    } else {
      showToast(res.error || '保存任务源配置失败', 'err');
    }
  } catch (err: any) {
    showToast(err?.message || '保存任务源配置失败', 'err');
  } finally {
    saving.value = false;
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (repoStore.showTaskSourceModal && e.key === 'Escape' && !saving.value) {
    e.stopPropagation();
    repoStore.showTaskSourceModal = false;
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="repoStore.showTaskSourceModal" class="gb-modal-mask" @click.self="repoStore.showTaskSourceModal = false">
    <div class="gb-modal" role="dialog" aria-modal="true">
      <div class="gb-modal-head">
        <span class="gb-modal-title">任务数据源配置</span>
        <button type="button" class="btn btn-xs" @click="repoStore.showTaskSourceModal = false">✕</button>
      </div>
      <div class="gb-modal-body">
        <div class="field-row">
          <span class="field-label">任务来源</span>
          <div class="ts-seg-tabs">
            <button type="button" class="ts-seg-btn" :class="{ active: provider === 'none' }" @click="provider = 'none'">
              不启用
            </button>
            <button type="button" class="ts-seg-btn" :class="{ active: provider === 'devcollab' }" @click="provider = 'devcollab'">
              研发协作平台
            </button>
            <button type="button" class="ts-seg-btn" :class="{ active: provider === 'zentao' }" @click="provider = 'zentao'">
              禅道
            </button>
          </div>
        </div>

        <div class="gb-collapse" :class="{ open: provider === 'none' }">
          <div class="gb-collapse-inner">
            <div class="gb-hint">
              未启用任务源时，分支与工作树卡片不会显示「关联研发任务」下拉入口；需要时可随时切换启用研发协作平台或禅道。
            </div>
          </div>
        </div>

        <div class="gb-collapse" :class="{ open: provider === 'devcollab' }">
          <div class="gb-collapse-inner">
            <div class="gb-collapse-stack">
          <div class="field-row">
            <label class="field-label">平台地址</label>
            <div class="input-clear-wrap">
              <input v-model="baseUrl" class="input" placeholder="例如：https://devcollab.example.com" autocomplete="off" />
              <button type="button" class="input-clear-btn" :class="{ hidden: !baseUrl }" data-auto-clear aria-label="清空">×</button>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label">
              个人访问令牌（PAT）{{ hasSavedToken ? `（已保存：${savedTokenMask}，留空保持不变）` : '' }}
            </label>
            <div class="key-row">
              <div class="input-clear-wrap" style="flex:1">
                <input
                  v-model="token"
                  :type="showToken ? 'text' : 'password'"
                  class="input"
                  placeholder="在平台「访问令牌」生成的 dcp_... 令牌"
                />
                <button v-if="token" type="button" class="input-clear-btn" aria-label="清空" @click="token = ''">×</button>
              </div>
              <button type="button" class="btn btn-xs" @click="showToken = !showToken">👁</button>
            </div>
          </div>

          <div class="field-row">
            <div class="row-between">
              <label class="field-label">我的身份（仅获取指派给我的任务）</label>
              <button type="button" class="btn btn-xs" :class="{ 'is-loading': testing }" :disabled="testing" @click="testAndLoad(false)">
                {{ testing ? '测试中...' : '测试连接并加载' }}
              </button>
            </div>
            <select v-model="assigneeId" class="select">
              <option value="">请先点击「测试连接并加载」选择你的身份…</option>
              <option v-for="p in people" :key="p.id" :value="p.id">
                {{ p.name }}{{ p.username ? ` (${p.username})` : '' }}
              </option>
            </select>
            <div v-if="testStatus" class="hint-text">{{ testStatus }}</div>
          </div>

          <div v-if="projects.length" class="field-row">
            <div class="row-between">
              <label class="field-label">关注项目（不选则拉取全部活跃项目）</label>
              <button type="button" class="btn btn-xs" @click="selectedProjectIds = []">全部项目</button>
            </div>
            <div class="proj-chips">
              <button
                v-for="proj in projects"
                :key="proj.id"
                type="button"
                class="proj-chip"
                :class="{ active: selectedProjectIds.includes(proj.id) }"
                @click="toggleProject(proj.id)"
              >
                {{ proj.name }}{{ proj.archived ? ' (已归档)' : '' }}
              </button>
            </div>
          </div>

          <div class="field-row">
            <label class="mcp-check-row">
              <input v-model="syncMcp" type="checkbox" />
              <span>同时接入 Antigravity MCP（<code>/mcp</code>）</span>
              <span class="mcp-pill" :class="{ on: mcpConfigured }">
                {{ mcpConfigured ? '已接入' : '未接入' }}
              </span>
            </label>
            <div class="hint-text">
              {{ mcpConfigured ? `当前配置：${mcpUrl}（取消勾选并保存可移除）` : '勾选并保存后写入 ~/.gemini/config/mcp_config.json，重启对话即可调用 devcollab MCP 工具' }}
            </div>
          </div>
            </div>
          </div>
        </div>

        <div class="gb-collapse" :class="{ open: provider === 'zentao' }">
          <div class="gb-collapse-inner">
            <div class="gb-collapse-stack">
              <div class="field-row">
                <label class="field-label">禅道地址</label>
                <div class="input-clear-wrap">
                  <input v-model="ztBaseUrl" class="input" placeholder="例如：https://zentao.example.com" autocomplete="off" />
                  <button type="button" class="input-clear-btn" :class="{ hidden: !ztBaseUrl }" data-auto-clear aria-label="清空">×</button>
                </div>
              </div>

              <div class="field-row">
                <label class="field-label">登录账号</label>
                <div class="input-clear-wrap">
                  <input v-model="ztAccount" class="input" placeholder="禅道用户名" autocomplete="off" />
                  <button type="button" class="input-clear-btn" :class="{ hidden: !ztAccount }" data-auto-clear aria-label="清空">×</button>
                </div>
              </div>

              <div class="field-row">
                <div class="row-between">
                  <label class="field-label">
                    登录密码{{ hasSavedZtPassword ? '（已保存，留空保持不变）' : '' }}
                  </label>
                  <button type="button" class="btn btn-xs" :class="{ 'is-loading': ztTesting }" :disabled="ztTesting" @click="testZentao">
                    {{ ztTesting ? '测试中...' : '测试连接' }}
                  </button>
                </div>
                <div class="key-row">
                  <div class="input-clear-wrap" style="flex:1">
                    <input
                      v-model="ztPassword"
                      :type="showZtPassword ? 'text' : 'password'"
                      class="input"
                      placeholder="输入禅道登录密码"
                    />
                    <button v-if="ztPassword" type="button" class="input-clear-btn" aria-label="清空" @click="ztPassword = ''">×</button>
                  </div>
                  <button type="button" class="btn btn-xs" @click="showZtPassword = !showZtPassword">👁</button>
                </div>
                <div v-if="ztTestStatus" class="hint-text">{{ ztTestStatus }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="gb-modal-foot">
        <span></span>
        <div class="ts-foot-btns">
          <button type="button" class="btn btn-sm" @click="repoStore.showTaskSourceModal = false">取消</button>
          <button type="button" class="btn btn-sm btn-primary" :class="{ 'is-loading': saving }" :disabled="saving" @click="save">
            {{ saving ? '保存中...' : '保存并应用' }}
          </button>
        </div>
      </div>
    </div>
    </div>
  </Transition>
</template>

<style scoped>
.key-row,
.row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.hint-text {
  font-size: 11.5px;
  color: var(--gb-muted);
  line-height: 1.5;
}
.ts-foot-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
.proj-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.proj-chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  cursor: pointer;
}
.proj-chip.active {
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  border-color: var(--gb-primary);
  color: var(--gb-primary-text);
  font-weight: 600;
}
.mcp-check-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
}
.mcp-pill {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  border: 1px solid var(--gb-border);
  color: var(--gb-muted);
}
.mcp-pill.on {
  border-color: var(--gb-primary);
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
  font-weight: 600;
}
</style>
