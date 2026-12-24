<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { SubmoduleItem } from '@shared/types';
import { apiPost } from '@/api/client';
import {
  repoStore,
  loadState,
  switchWorkspace,
  toggleSubPanel,
} from '@/stores/repo';
import { showToast } from '@/stores/toast';
import ChevronIcon from '@/components/common/ChevronIcon.vue';
import LocalBranchList from '@/components/branches/LocalBranchList.vue';
import RemoteBranchList from '@/components/branches/RemoteBranchList.vue';
import ChangesTab from '@/components/changes/ChangesTab.vue';
import StashList from '@/components/history/StashList.vue';
import CommitList from '@/components/history/CommitList.vue';

type SubTab = 'local' | 'remote' | 'changes' | 'stash' | 'commits';

const subTabs = reactive<Record<string, SubTab>>({});
const subQueries = reactive<Record<string, string>>({});
const subCreateOpen = reactive<Record<string, boolean>>({});
const subNewBranch = reactive<Record<string, string>>({});
const subBaseBranch = reactive<Record<string, string>>({});
const busyKey = ref('');

const submodules = computed(() => repoStore.repo?.submodules || []);
const hasAnyOpen = computed(() => submodules.value.some((s) => Boolean(repoStore.subPanelOpen[s.path])));

function getTab(sub: SubmoduleItem): SubTab {
  if (!subTabs[sub.path]) {
    subTabs[sub.path] = (sub.changes?.total || 0) > 0 ? 'changes' : 'local';
  }
  return subTabs[sub.path];
}

function setSubTab(ws: string, tab: SubTab): void {
  subTabs[ws] = tab;
}

function getSubSearchPlaceholder(tab: SubTab): string {
  return tab === 'commits' ? '搜索子仓库提交说明 / Hash / 作者…' : '搜索子仓库分支名…';
}

function subBaseOptions(sub: SubmoduleItem): string[] {
  const names = (sub.localBranches || []).map((b) => b.name);
  const preset = subBaseBranch[sub.path];
  if (preset && !names.includes(preset)) {
    return [preset, ...names];
  }
  return names;
}

async function runSubAction(key: string, fn: () => Promise<void>): Promise<void> {
  if (busyKey.value) return;
  busyKey.value = key;
  try {
    await fn();
  } finally {
    busyKey.value = '';
  }
}

async function subFetch(sub: SubmoduleItem): Promise<void> {
  await runSubAction(`fetch:${sub.path}`, async () => {
    const res = await apiPost('/api/fetch', { workspace: sub.path });
    if (res.ok) {
      showToast(`[${sub.name}] Fetch 完成`, 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '子仓库 Fetch 失败', 'err');
    }
  });
}

async function subPull(sub: SubmoduleItem): Promise<void> {
  await runSubAction(`pull:${sub.path}`, async () => {
    const res = await apiPost('/api/pull', { workspace: sub.path });
    if (res.ok) {
      showToast(`[${sub.name}] Pull 完成`, 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '子仓库 Pull 失败', 'err', 4000);
    }
  });
}

async function subPush(sub: SubmoduleItem): Promise<void> {
  await runSubAction(`push:${sub.path}`, async () => {
    const res = await apiPost('/api/push', { workspace: sub.path });
    if (res.ok) {
      showToast(`[${sub.name}] ${res.message || '推送成功'}`, 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '子仓库 Push 失败', 'err', 4000);
    }
  });
}

async function subQuickStash(sub: SubmoduleItem): Promise<void> {
  if (!sub.changes?.total) return;
  await runSubAction(`stash:${sub.path}`, async () => {
    const res = await apiPost('/api/stash', {
      workspace: sub.path,
      action: 'push',
      message: `WIP on ${sub.currentBranch}`,
    });
    if (res.ok) {
      showToast(`[${sub.name}] 已 Stash 改动`, 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '子仓库 Stash 失败', 'err');
    }
  });
}

function toggleSubCreate(sub: SubmoduleItem): void {
  if (!repoStore.subPanelOpen[sub.path]) {
    repoStore.subPanelOpen[sub.path] = true;
  }
  subCreateOpen[sub.path] = !subCreateOpen[sub.path];
  if (subCreateOpen[sub.path]) {
    subBaseBranch[sub.path] = sub.currentBranch || sub.localBranches?.[0]?.name || '';
  }
}

function openSubCreateFromBase(sub: SubmoduleItem, base: string): void {
  if (!repoStore.subPanelOpen[sub.path]) {
    repoStore.subPanelOpen[sub.path] = true;
  }
  subCreateOpen[sub.path] = true;
  subBaseBranch[sub.path] = base;
}

async function submitSubCreateBranch(sub: SubmoduleItem): Promise<void> {
  const name = (subNewBranch[sub.path] || '').trim();
  if (!name) {
    showToast('请输入子仓库新分支名称', 'warn');
    return;
  }
  await runSubAction(`create:${sub.path}`, async () => {
    const res = await apiPost('/api/create', {
      workspace: sub.path,
      name,
      base: subBaseBranch[sub.path] || sub.currentBranch,
      checkout: true,
    });
    if (res.ok) {
      subNewBranch[sub.path] = '';
      subCreateOpen[sub.path] = false;
      showToast(`[${sub.name}] 已新建并切换到 ${name}`, 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '子仓库新建分支失败', 'err');
    }
  });
}
</script>

<template>
  <section
    v-if="submodules.length"
    class="subrepos-dock"
    :class="{ 'has-open-sub': hasAnyOpen, 'expanded-full': hasAnyOpen && repoStore.mainRepoCollapsed }"
  >
    <div
      v-for="sub in submodules"
      :key="sub.path"
      class="subdock-card"
      :class="{ 'is-open': Boolean(repoStore.subPanelOpen[sub.path]) }"
    >
      <!-- 子仓库卡片头部（点击下拉展开/收起） -->
      <div class="subdock-head" @click="toggleSubPanel(sub.path)">
        <div class="subdock-row1">
          <div class="subrepo-title">
            <ChevronIcon :collapsed="!repoStore.subPanelOpen[sub.path]" variant="box" />
            <span class="subrepo-name" :title="sub.path">📦 {{ sub.name }}</span>
            <span class="subrepo-branch" :data-tip="sub.currentBranch" data-tip-overflow>{{ sub.currentBranch }}</span>
          </div>
          <div class="sub-actions" @click.stop>
            <button class="btn btn-xs" :class="{ 'is-loading': busyKey === `fetch:${sub.path}` }" :disabled="Boolean(busyKey)" data-tip="同步子仓库远端分支 (git fetch)" @click="subFetch(sub)">Fetch</button>
            <button class="btn btn-xs" :class="{ 'is-loading': busyKey === `pull:${sub.path}` }" :disabled="Boolean(busyKey)" data-tip="拉取子仓库最新更新 (git pull)" @click="subPull(sub)">Pull</button>
            <button
              class="btn btn-xs btn-green"
              :class="{ 'is-loading': busyKey === `push:${sub.path}` }"
              :disabled="Boolean(busyKey) || sub.detached"
              data-tip="推送子仓库当前分支到远端"
              @click="subPush(sub)"
            >
              {{ sub.ahead > 0 ? `Push ↑${sub.ahead}` : 'Push' }}
            </button>
            <span
              class="tip-inline"
              :data-tip="!sub.changes?.total ? '该子仓库工作区干净，暂无可贮藏的改动' : '一键贮藏该子仓库所有未提交改动（含未跟踪文件，可在子仓库「贮藏」页恢复）'"
            >
              <button
                class="btn btn-xs btn-amber"
                :class="{ 'is-loading': busyKey === `stash:${sub.path}` }"
                :disabled="Boolean(busyKey) || !sub.changes?.total"
                @click="subQuickStash(sub)"
              >
                Stash
              </button>
            </span>
            <button class="btn btn-xs btn-primary" data-tip="在子仓库新建并切换分支" @click="toggleSubCreate(sub)">
              + 新分支
            </button>
            <button class="btn btn-xs" data-tip="将此子仓库切为主视图管理" @click="switchWorkspace(sub.path, false)">切入</button>
          </div>
        </div>
        <div class="meta-badges">
          <span class="badge badge-purple">子仓库</span>
          <span v-if="sub.headHash" class="badge">{{ sub.headHash }}</span>
          <span v-if="sub.changes?.total > 0" class="badge badge-amber">更改 {{ sub.changes.total }}</span>
          <span v-else class="badge badge-green">工作区干净</span>
          <span v-if="sub.ahead > 0" class="badge badge-blue">↑{{ sub.ahead }}</span>
          <span v-if="sub.behind > 0" class="badge badge-amber">↓{{ sub.behind }}</span>
        </div>
      </div>

      <!-- 下拉展开的子仓库完整工作体 -->
      <div v-if="repoStore.subPanelOpen[sub.path]" class="subdock-body">
        <!-- 子仓库新建分支表单 -->
        <div v-if="subCreateOpen[sub.path]" class="sub-create-box">
          <input
            v-model="subNewBranch[sub.path]"
            class="input"
            placeholder="子仓库新分支名（回车创建并切换）"
            @keydown.enter.prevent="submitSubCreateBranch(sub)"
          />
          <div class="sub-create-row">
            <select v-model="subBaseBranch[sub.path]" class="select sub-base-select">
              <option v-for="bn in subBaseOptions(sub)" :key="bn" :value="bn">{{ bn }}</option>
            </select>
            <button class="btn btn-xs" @click="subCreateOpen[sub.path] = false">取消</button>
            <button class="btn btn-xs btn-primary" :class="{ 'is-loading': busyKey === `create:${sub.path}` }" :disabled="Boolean(busyKey)" @click="submitSubCreateBranch(sub)">创建</button>
          </div>
        </div>

        <!-- 子仓库标签栏（复用主面板 tabs-bar / tab-btn 视觉样式，对齐旧版） -->
        <div class="tabs-bar">
          <button class="tab-btn" :class="{ 'is-active': getTab(sub) === 'local' }" @click="setSubTab(sub.path, 'local')">
            <span>本地</span>
            <span class="tab-cnt">({{ sub.localBranches?.length || 0 }})</span>
          </button>
          <button class="tab-btn" :class="{ 'is-active': getTab(sub) === 'remote' }" @click="setSubTab(sub.path, 'remote')">
            <span>远程</span>
            <span class="tab-cnt">({{ sub.remoteBranches?.length || 0 }})</span>
          </button>
          <button class="tab-btn" :class="{ 'is-active': getTab(sub) === 'changes' }" @click="setSubTab(sub.path, 'changes')">
            <span>提交</span>
            <span v-if="sub.changes?.total" class="tab-cnt">({{ sub.changes.total }})</span>
          </button>
          <button class="tab-btn" :class="{ 'is-active': getTab(sub) === 'stash' }" @click="setSubTab(sub.path, 'stash')">
            <span>贮藏</span>
            <span v-if="sub.stashes?.length" class="tab-cnt">({{ sub.stashes.length }})</span>
          </button>
          <button class="tab-btn" :class="{ 'is-active': getTab(sub) === 'commits' }" @click="setSubTab(sub.path, 'commits')">
            <span>日志</span>
          </button>
        </div>

        <!-- 搜索栏（复用主面板 search-input，对齐旧版） -->
        <div v-if="getTab(sub) !== 'changes' && getTab(sub) !== 'stash'" class="input-clear-wrap">
          <input
            v-model="subQueries[sub.path]"
            class="search-input"
            :placeholder="getSubSearchPlaceholder(getTab(sub))"
          />
          <button
            type="button"
            class="input-clear-btn"
            :class="{ hidden: !subQueries[sub.path] }"
            aria-label="清空"
            @click="subQueries[sub.path] = ''"
          >
            ×
          </button>
        </div>

        <!-- 子仓库内容列表：直接复用主面板 5 大全功能组件 -->
        <div class="subdock-list">
          <LocalBranchList
            v-if="getTab(sub) === 'local'"
            :repo-data="sub"
            :workspace="sub.path"
            :search-query="subQueries[sub.path] || ''"
            is-submodule
            @create-from-base="(b) => openSubCreateFromBase(sub, b)"
          />
          <RemoteBranchList
            v-else-if="getTab(sub) === 'remote'"
            :repo-data="sub"
            :workspace="sub.path"
            :search-query="subQueries[sub.path] || ''"
            is-submodule
            @create-from-base="(b) => openSubCreateFromBase(sub, b)"
          />
          <ChangesTab
            v-else-if="getTab(sub) === 'changes'"
            :repo-data="sub"
            :workspace="sub.path"
            is-submodule
          />
          <StashList
            v-else-if="getTab(sub) === 'stash'"
            :repo-data="sub"
            :workspace="sub.path"
            is-submodule
          />
          <CommitList
            v-else
            :repo-data="sub"
            :workspace="sub.path"
            :search-query="subQueries[sub.path] || ''"
            is-submodule
            @switch-to-changes="setSubTab(sub.path, 'changes')"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.subrepos-dock {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 0 0 auto;
  min-height: 0;
  overflow-y: auto;
}
.subrepos-dock.has-open-sub {
  flex: 1 1 auto;
  min-height: 200px;
}
.subrepos-dock.expanded-full {
  flex: 0 0 auto;
  min-height: 0;
  max-height: none;
}
.subrepos-dock.expanded-full.has-open-sub {
  flex: 1 1 auto;
  min-height: 0;
}
.subdock-card {
  background: transparent;
  border: none;
  border-radius: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  flex: 0 0 auto;
  min-height: 0;
}
.subdock-card.is-open {
  flex: 1 1 auto;
  min-height: 0;
}
.subrepos-dock.expanded-full .subdock-card.is-open {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 100%;
}
.subdock-head {
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
  transition: background-color 0.16s var(--gb-ease);
}
.subdock-head:hover {
  background: var(--gb-card-hover);
}
.subdock-row1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.subrepo-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 200px;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
}
.sub-arrow {
  display: inline-block;
  font-size: 12px;
  color: var(--gb-muted);
  transition: transform 0.16s ease;
}
.sub-arrow.collapsed {
  transform: rotate(-90deg);
}
.subrepo-name {
  flex-shrink: 0;
  white-space: nowrap;
}
.subrepo-branch {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 500;
  color: var(--gb-muted);
  background: rgba(148, 163, 184, 0.12);
  padding: 1px 7px;
  border-radius: 999px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 0 1 auto;
}
.sub-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  flex-shrink: 0;
  margin-left: auto;
}
.meta-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.subdock-body {
  padding: 8px 0 0 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
.subrepos-dock.expanded-full .subdock-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
.sub-create-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: var(--gb-radius);
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
}
.sub-create-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.sub-base-select {
  flex: 1;
  padding: 3px 6px;
  font-size: 11.5px;
}
.tabs-bar {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--gb-border);
  overflow-x: auto;
  scrollbar-width: none;
}
.tabs-bar::-webkit-scrollbar {
  display: none;
}
.tab-btn {
  flex: 1 0 auto;
  text-align: center;
  padding: 6px 8px;
  border-radius: 4px 4px 0 0;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--gb-muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.2s var(--gb-ease), border-color 0.2s var(--gb-ease);
}
.tab-btn:hover {
  color: var(--gb-primary-text);
}
.tab-btn.is-active {
  color: var(--gb-primary-text);
  border-bottom-color: var(--gb-primary);
  font-weight: 600;
}
.tab-cnt {
  font-size: 11px;
  opacity: 0.78;
}
.subdock-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 2px;
}
.subrepos-dock.expanded-full .subdock-list {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
</style>
