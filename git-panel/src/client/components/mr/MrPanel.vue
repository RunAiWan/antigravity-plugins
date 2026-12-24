<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { copyToClipboard, openExternalUrl } from '@/api/client';
import { repoStore } from '@/stores/repo';
import {
  MR_ENV_OPTIONS,
  mrStore,
  startMrJob,
  cancelMrJob,
  resetMrResult,
  sendMrPromptInput,
  resolveConflictInWorktree,
  checkMrConflictStatus,
  closeSubConflictMrs,
  stopJenkinsEnv,
  syncBgJenkinsBuilds,
  dismissBgJenkinsBuild,
  dismissFinishedBgJenkinsBuilds,
  renderMrPillText,
  renderMrInlineTokens,
  formatMrLogHtml,
} from '@/stores/mr';
import { showToast } from '@/stores/toast';
import ChevronIcon from '@/components/common/ChevronIcon.vue';

const logEl = ref<HTMLElement | null>(null);
const promptInputEl = ref<HTMLInputElement | null>(null);
const busyConflictEnv = ref('');
const checkingStatus = ref(false);
const closingSubEnv = ref('');

async function handleCloseSubConflicts(targetEnv?: string): Promise<void> {
  const key = targetEnv || '__all__';
  if (closingSubEnv.value) return;
  closingSubEnv.value = key;
  try {
    await closeSubConflictMrs(targetEnv);
  } finally {
    closingSubEnv.value = '';
  }
}

const hasScopeLinks = computed(() => mrStore.links.some((lk) => lk.showScope));
const mainLinks = computed(() => mrStore.links.filter((lk) => !lk.isSub));
const subLinks = computed(() => mrStore.links.filter((lk) => lk.isSub));

const modsSubmodule = computed(() => {
  const r = repoStore.repo;
  if (!r?.submodules?.length) return null;
  const target = (r.modsName || '').trim();
  return (target && r.submodules.find((s) => s.name === target || s.relPath === target)) || r.submodules[0];
});

const sourceBranchText = computed(() => {
  const mainBranch = mrStore.sourceBranch || repoStore.repo?.currentBranch || '-';
  const modsBranch = modsSubmodule.value?.currentBranch || '-';
  if (mrStore.pkg === 'mods') return modsBranch;
  if (mrStore.pkg === 'all') return `主: ${mainBranch} / 子包: ${modsBranch}`;
  return mainBranch;
});

async function handleResolveConflict(env: string): Promise<void> {
  if (busyConflictEnv.value) return;
  busyConflictEnv.value = env;
  try {
    await resolveConflictInWorktree(env);
  } finally {
    busyConflictEnv.value = '';
  }
}

async function handleCheckStatus(): Promise<void> {
  if (checkingStatus.value) return;
  checkingStatus.value = true;
  try {
    await checkMrConflictStatus(true);
  } finally {
    checkingStatus.value = false;
  }
}

const activeFinishingEnvs = computed(() =>
  Object.values(mrStore.conflictFinishing).filter(
    (ev) => ev && (ev.phase === 'committing' || ev.phase === 'pushing' || ev.phase === 'cleaning'),
  ),
);

function getEnvFinishing(env?: string, isSub?: boolean) {
  if (isSub || !env) return null;
  const ev = mrStore.conflictFinishing[env];
  if (!ev) return null;
  return (ev.phase === 'committing' || ev.phase === 'pushing' || ev.phase === 'cleaning') ? ev : null;
}

function isStoppingRow(b: { id?: string; env?: string }): boolean {
  return mrStore.stoppingJenkinsEnvs.includes(b.id || '') || mrStore.stoppingJenkinsEnvs.includes(b.env || '');
}

const hasResult = computed(() =>
  Boolean(
    mrStore.running
    || mrStore.links.length
    || mrStore.groups.length
    || mrStore.summaries.length
    || mrStore.rawOutput
    || mrStore.mergedBanner
    || activeFinishingEnvs.value.length,
  ),
);

const isPasswordPrompt = computed(() => /Token|密码/i.test(mrStore.waitingPrompt || ''));

const skipBtnText = computed(() => {
  if (mrStore.waitingJenkinsChoice) return '跳过构建';
  if (mrStore.waitingConflictChoice) return '跳过关闭';
  return '直接回车';
});

const formattedLogHtml = computed(() => formatMrLogHtml(mrStore.rawOutput || '（暂无日志）'));

watch(
  () => repoStore.showMrPanel,
  (visible) => {
    if (visible) {
      syncBgJenkinsBuilds().catch(() => {});
    }
  },
  { immediate: true },
);

watch(
  () => mrStore.waitingPrompt,
  async (val) => {
    if (val && !mrStore.waitingJenkinsChoice) {
      await nextTick();
      window.setTimeout(() => promptInputEl.value?.focus(), 30);
    }
  },
);

watch(
  () => [mrStore.showRawLog, mrStore.rawOutput],
  async ([visible]) => {
    if (visible) {
      await nextTick();
      if (logEl.value) {
        logEl.value.scrollTop = logEl.value.scrollHeight;
      }
    }
  },
);

function toggleTarget(env: string): void {
  if (mrStore.running) return;
  const idx = mrStore.selectedTargets.indexOf(env);
  if (idx >= 0) {
    mrStore.selectedTargets.splice(idx, 1);
  } else {
    mrStore.selectedTargets.push(env);
  }
}

function closePanel(): void {
  repoStore.showMrPanel = false;
  // 关闭面板即视为已读：终态（成功/失败/终止/超时）的后台构建记录不再在下次打开时重复展示
  dismissFinishedBgJenkinsBuilds().catch(() => {});
  if (!mrStore.running && !mrStore.activeJobId) {
    resetMrResult(true);
  }
}

async function copyUrlWithFeedback(url: string, btn?: HTMLElement | null): Promise<void> {
  if (!url) return;
  const ok = await copyToClipboard(url);
  if (!ok) {
    showToast('复制失败，请手动复制链接', 'err');
    return;
  }
  showToast('已复制 合并链接', 'ok');
  if (btn) {
    btn.classList.add('is-copied');
    const span = btn.querySelector('span');
    const prev = span ? span.textContent : '';
    if (span) span.textContent = '已复制';
    window.setTimeout(() => {
      btn.classList.remove('is-copied');
      if (span && prev) span.textContent = prev;
    }, 1600);
  }
}

function handleResultClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  const copyBtn = target.closest('button[data-copy-url]') as HTMLElement | null;
  if (copyBtn) {
    e.preventDefault();
    e.stopPropagation();
    const url = copyBtn.getAttribute('data-copy-url') || '';
    copyUrlWithFeedback(url, copyBtn);
    return;
  }

  const extLink = target.closest('a[data-external-url]') as HTMLAnchorElement | null;
  if (extLink) {
    e.preventDefault();
    const url = extLink.getAttribute('data-external-url') || extLink.href;
    if (url) openExternalUrl(url);
  }
}

function sendJenkinsChoice(): void {
  if (!mrStore.selectedJenkinsIndexes.length) {
    showToast('请至少选择一个需要构建的分支，或点击跳过构建', 'err');
    return;
  }
  sendMrPromptInput(mrStore.selectedJenkinsIndexes.join(','));
}
</script>

<template>
  <Transition name="gb-panel">
    <section v-if="repoStore.showMrPanel" class="panel-box mr-panel">
    <div class="field-row">
      <span class="field-label">目标环境分支（可多选，勾选 pre_prod 时脚本自动补全前置环境）</span>
      <div class="mr-targets">
        <label
          v-for="env in MR_ENV_OPTIONS"
          :key="env"
          class="mr-chip"
          :class="{ 'is-checked': mrStore.selectedTargets.includes(env), 'is-disabled': mrStore.running }"
        >
          <input
            type="checkbox"
            :checked="mrStore.selectedTargets.includes(env)"
            :disabled="mrStore.running"
            @change="toggleTarget(env)"
          />
          <span>{{ env }}</span>
        </label>
      </div>
    </div>

    <div class="mr-opts">
      <label class="checkbox-label">
        <input v-model="mrStore.autoMerge" type="checkbox" :disabled="mrStore.running" /> 自动合并
      </label>
      <label class="checkbox-label">
        <input v-model="mrStore.toMaster" type="checkbox" :disabled="mrStore.running" /> 联动 master
      </label>
      <label class="checkbox-label">
        <input v-model="mrStore.jenkins" type="checkbox" :disabled="mrStore.running" /> 触发 Jenkins
      </label>
      <select
        v-if="repoStore.repo?.hasMods"
        v-model="mrStore.pkg"
        class="select pkg-select"
        :disabled="mrStore.running"
      >
        <option value="root">主仓库</option>
        <option value="mods">子包</option>
        <option value="all">全部仓库</option>
      </select>
    </div>

    <div class="field-row">
      <div class="input-clear-wrap">
        <input
          v-model="mrStore.title"
          class="input"
          :disabled="mrStore.running"
          placeholder="MR 标题（留空则自动从 Commit 提取）"
          autocomplete="off"
        />
        <button
          v-if="mrStore.title && !mrStore.running"
          type="button"
          class="input-clear-btn"
          aria-label="清空"
          @click="mrStore.title = ''"
        >
          ×
        </button>
      </div>
    </div>

    <div class="panel-actions">
      <span class="field-label">源分支：{{ sourceBranchText }}</span>
      <div class="panel-actions-right">
        <button v-if="mrStore.running" class="btn btn-sm btn-danger" @click="cancelMrJob(false)">中止</button>
        <button class="btn btn-sm" @click="closePanel">关闭</button>
        <button
          class="btn btn-sm btn-primary"
          :class="{ 'is-loading': mrStore.running }"
          :disabled="mrStore.running"
          @click="startMrJob"
        >
          {{ mrStore.running ? '执行中…' : '开始建 MR' }}
        </button>
      </div>
    </div>

    <!-- Jenkins 独立后台构建栏：与 MR 表单解耦，构建中也可随时继续合并代码 -->
    <div v-if="mrStore.bgJenkinsBuilds.length" class="mr-bg-jenkins-bar">
      <div class="mr-bg-jenkins-head">
        <span class="mr-bg-jenkins-title">
          🚀 Jenkins 后台构建
          <span v-if="mrStore.bgJenkinsBuilds.some((b) => b.active)" class="mr-bg-jenkins-hint">· 构建中可继续合并代码</span>
        </span>
      </div>
      <div class="mr-bg-jenkins-list">
        <div
          v-for="b in mrStore.bgJenkinsBuilds"
          :key="b.id"
          class="mr-bg-jenkins-row"
          :class="`is-${b.state}`"
        >
          <span v-if="b.active" class="mr-link-spin" aria-hidden="true" />
          <span v-else class="mr-bg-jenkins-dot" :class="`is-${b.state}`" aria-hidden="true" />
          <span class="mr-env-pill">{{ b.env }}</span>
          <span class="mr-bg-jenkins-detail" :title="b.detail">{{ b.active && isStoppingRow(b) ? '正在终止构建…' : b.detail }}</span>
          <span class="mr-bg-jenkins-actions">
            <a
              v-if="b.url"
              class="mr-bg-jenkins-link"
              :href="b.url"
              :title="`打开 Jenkins 查看 ${b.env} 构建进度`"
              @click.prevent="openExternalUrl(b.url!)"
            >
              {{ b.state === 'timeout' ? '去 Jenkins 查看 ↗' : (b.buildNumber ? `#${b.buildNumber} ↗` : 'Jenkins ↗') }}
            </a>
            <button
              v-if="b.active"
              type="button"
              class="mr-link-stop"
              :class="{ 'is-stopping': mrStore.stoppingJenkinsEnvs.includes(b.id) }"
              :disabled="mrStore.stoppingJenkinsEnvs.includes(b.id)"
              :title="`终止 ${b.env} Jenkins 构建${b.buildNumber ? ` (#${b.buildNumber})` : ''}`"
              :aria-label="`终止 ${b.env} 构建`"
              @click="stopJenkinsEnv(b)"
            >
              <span v-if="mrStore.stoppingJenkinsEnvs.includes(b.id)" class="mr-link-stop-spin" aria-hidden="true" />
              <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" />
              </svg>
            </button>
            <button
              v-else
              type="button"
              class="mr-bg-jenkins-dismiss"
              title="收起此构建记录"
              aria-label="收起"
              @click="dismissBgJenkinsBuild(b.jobId, b.env)"
            >
              ×
            </button>
          </span>
        </div>
      </div>
    </div>

    <!-- 结果区：100% 对齐原版结构与样式 -->
    <div v-if="hasResult" class="mr-result" @click="handleResultClick">
      <!-- 顶部环境胶囊链接：单行紧凑排列，多仓时只在主/子每组开头带一次微标签 -->
      <div v-if="mrStore.links.length" class="mr-links">
        <template v-if="hasScopeLinks">
          <template v-if="mainLinks.length">
            <span class="mr-link-scope is-main">主</span>
            <span v-for="cap in mainLinks" :key="cap.url" class="mr-link-group">
              <a
                class="mr-link"
                :class="{
                  'is-ok': cap.status === 'ok',
                  'is-err': cap.status === 'err' && !getEnvFinishing(cap.rawEnv || cap.env, cap.isSub),
                  'is-warn': cap.status === 'warn',
                  'is-queued': cap.jenkinsState === 'queued',
                  'is-building': cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)),
                  'is-build-aborted': cap.jenkinsState === 'aborted',
                  'is-build-err': cap.jenkinsState === 'error',
                }"
                :title="getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)?.detail || (cap.jenkinsDetail ? `${cap.env} · ${cap.jenkinsDetail}` : undefined)"
                :href="cap.url"
                @click.prevent="openExternalUrl(cap.url)"
              >
                <span
                  v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub))"
                  class="mr-link-spin"
                  aria-hidden="true"
                />
                <span>{{ cap.env }} ↗</span>
              </a>
              <button
                v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building'"
                type="button"
                class="mr-link-stop"
                :class="{ 'is-stopping': mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env) }"
                :disabled="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)"
                :title="`终止 ${cap.env} Jenkins 构建${cap.jenkinsBuildNumber ? ` (#${cap.jenkinsBuildNumber})` : ''}`"
                :aria-label="`终止 ${cap.env} 构建`"
                @click="stopJenkinsEnv(cap)"
              >
                <span v-if="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)" class="mr-link-stop-spin" aria-hidden="true" />
                <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                  <path d="M3 3l6 6M9 3l-6 6" />
                </svg>
              </button>
            </span>
          </template>
          <template v-if="subLinks.length">
            <span class="mr-link-scope is-sub">子</span>
            <span v-for="cap in subLinks" :key="cap.url" class="mr-link-group">
              <a
                class="mr-link"
                :class="{
                  'is-ok': cap.status === 'ok',
                  'is-err': cap.status === 'err' && !getEnvFinishing(cap.rawEnv || cap.env, cap.isSub),
                  'is-warn': cap.status === 'warn',
                  'is-queued': cap.jenkinsState === 'queued',
                  'is-building': cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)),
                  'is-build-aborted': cap.jenkinsState === 'aborted',
                  'is-build-err': cap.jenkinsState === 'error',
                }"
                :title="getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)?.detail || (cap.jenkinsDetail ? `${cap.env} · ${cap.jenkinsDetail}` : undefined)"
                :href="cap.url"
                @click.prevent="openExternalUrl(cap.url)"
              >
                <span
                  v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub))"
                  class="mr-link-spin"
                  aria-hidden="true"
                />
                <span>{{ cap.env }} ↗</span>
              </a>
              <button
                v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building'"
                type="button"
                class="mr-link-stop"
                :class="{ 'is-stopping': mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env) }"
                :disabled="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)"
                :title="`终止 ${cap.env} Jenkins 构建${cap.jenkinsBuildNumber ? ` (#${cap.jenkinsBuildNumber})` : ''}`"
                :aria-label="`终止 ${cap.env} 构建`"
                @click="stopJenkinsEnv(cap)"
              >
                <span v-if="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)" class="mr-link-stop-spin" aria-hidden="true" />
                <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                  <path d="M3 3l6 6M9 3l-6 6" />
                </svg>
              </button>
            </span>
          </template>
        </template>
        <template v-else>
          <span v-for="cap in mrStore.links" :key="cap.url" class="mr-link-group">
            <a
              class="mr-link"
              :class="{
                'is-ok': cap.status === 'ok',
                'is-err': cap.status === 'err' && !getEnvFinishing(cap.rawEnv || cap.env, cap.isSub),
                'is-warn': cap.status === 'warn',
                'is-queued': cap.jenkinsState === 'queued',
                'is-building': cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)),
                'is-build-aborted': cap.jenkinsState === 'aborted',
                'is-build-err': cap.jenkinsState === 'error',
              }"
              :title="getEnvFinishing(cap.rawEnv || cap.env, cap.isSub)?.detail || (cap.jenkinsDetail ? `${cap.env} · ${cap.jenkinsDetail}` : undefined)"
              :href="cap.url"
              @click.prevent="openExternalUrl(cap.url)"
            >
              <span
                v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building' || Boolean(getEnvFinishing(cap.rawEnv || cap.env, cap.isSub))"
                class="mr-link-spin"
                aria-hidden="true"
              />
              <span>{{ cap.env }} ↗</span>
            </a>
            <button
              v-if="cap.jenkinsState === 'queued' || cap.jenkinsState === 'building'"
              type="button"
              class="mr-link-stop"
              :class="{ 'is-stopping': mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env) }"
              :disabled="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)"
              :title="`终止 ${cap.env} Jenkins 构建${cap.jenkinsBuildNumber ? ` (#${cap.jenkinsBuildNumber})` : ''}`"
              :aria-label="`终止 ${cap.env} 构建`"
              @click="stopJenkinsEnv(cap)"
            >
              <span v-if="mrStore.stoppingJenkinsEnvs.includes(cap.rawEnv || cap.env)" class="mr-link-stop-spin" aria-hidden="true" />
              <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" />
              </svg>
            </button>
          </span>
        </template>
      </div>

      <!-- 已解决横幅 -->
      <div v-if="mrStore.mergedBanner" class="mr-prompt-bar mr-merged-banner">
        {{ mrStore.mergedBanner }}
      </div>

      <!-- 解冲突工作树正在后台合并/推送/销毁时的实时进度条（跨会话无缝接管显示） -->
      <div v-if="activeFinishingEnvs.length" class="mr-prompt-bar mr-finishing-bar">
        <div v-for="ev in activeFinishingEnvs" :key="ev.targetEnv" class="mr-finishing-row">
          <span class="mr-link-spin" aria-hidden="true" />
          <span class="mr-finishing-text">
            <span class="mr-env-pill">{{ ev.targetEnv }}</span>
            {{ ev.detail || '正在合并推送并销毁临时工作树…' }}
          </span>
        </div>
      </div>

      <!-- 主仓库冲突工作树快捷条（主仓流程不变；同时合并时明确标示为主仓库） -->
      <div v-if="mrStore.conflictEnvs.length" class="mr-prompt-bar mr-resolve-bar">
        <span>
          ⚡ {{ mrStore.pkg === 'all' ? '主仓库检测到合并冲突' : '检测到合并冲突' }}，可拉起隔离工作树解决：
        </span>
        <div class="merge-banner-actions">
          <button
            v-for="env in mrStore.conflictEnvs"
            :key="env"
            class="btn btn-sm btn-purple"
            :class="{ 'is-loading': busyConflictEnv === env || Boolean(getEnvFinishing(env)) }"
            :disabled="Boolean(busyConflictEnv) || Boolean(getEnvFinishing(env))"
            @click="handleResolveConflict(env)"
          >
            {{ getEnvFinishing(env) ? `正在合入 ${env}…` : `⚡ 工作树解冲突 (${env})` }}
          </button>
          <button
            class="btn btn-xs"
            :class="{ 'is-loading': checkingStatus }"
            :disabled="checkingStatus"
            data-tip="检测目标分支是否已合入或消除冲突"
            @click="handleCheckStatus()"
          >
            刷新状态
          </button>
        </div>
      </div>

      <!-- 子包冲突提示条：子包不拉起工作树，提示在 GitLab MR 或子仓库面板解决，支持按分支关闭或全部关闭 -->
      <div v-if="mrStore.subConflictEnvs.length" class="mr-prompt-bar mr-sub-conflict-bar">
        <span>
          ⚠️ 子包{{ modsSubmodule?.name ? ` (${modsSubmodule.name})` : '' }} 合并冲突（{{ mrStore.subConflictEnvs.join('、') }}）：请点上方 MR 链接或到底部子仓库面板解决
        </span>
        <div class="merge-banner-actions">
          <button
            v-for="env in mrStore.subConflictEnvs"
            :key="env"
            type="button"
            class="btn btn-sm btn-danger"
            :class="{ 'is-loading': closingSubEnv === env }"
            :disabled="Boolean(closingSubEnv)"
            @click="handleCloseSubConflicts(env)"
          >
            关闭 {{ env }}
          </button>
          <button
            v-if="mrStore.subConflictEnvs.length > 1"
            type="button"
            class="btn btn-sm btn-danger"
            :class="{ 'is-loading': closingSubEnv === '__all__' }"
            :disabled="Boolean(closingSubEnv)"
            @click="handleCloseSubConflicts()"
          >
            关闭全部
          </button>
        </div>
      </div>

      <!-- 交互确认条 -->
      <div v-if="mrStore.waitingPrompt" class="mr-prompt-bar">
        <span>{{ mrStore.waitingPrompt }}</span>
        <div v-if="mrStore.waitingJenkinsChoice && mrStore.jenkinsChoices.length" class="mr-targets" style="margin: 4px 0">
          <label
            v-for="c in mrStore.jenkinsChoices"
            :key="c.index"
            class="mr-chip"
            :class="{ 'is-checked': mrStore.selectedJenkinsIndexes.includes(c.index) }"
          >
            <input v-model="mrStore.selectedJenkinsIndexes" type="checkbox" :value="c.index" />
            <span>{{ c.env }}</span>
          </label>
        </div>
        <div class="merge-banner-actions">
          <div v-if="!mrStore.waitingJenkinsChoice" class="input-clear-wrap" style="width: 190px; flex-shrink: 0">
            <input
              ref="promptInputEl"
              v-model="mrStore.promptInput"
              class="input"
              :type="isPasswordPrompt ? 'password' : 'text'"
              style="height: 26px; padding: 2px 8px; font-size: 12px"
              placeholder="输入内容后回车，留空回车跳过"
              autocomplete="off"
              @keydown.enter.prevent="sendMrPromptInput(mrStore.promptInput.trim())"
            />
            <button
              v-if="mrStore.promptInput"
              type="button"
              class="input-clear-btn"
              aria-label="清空"
              @click="mrStore.promptInput = ''"
            >
              ×
            </button>
          </div>
          <button
            v-if="!mrStore.waitingJenkinsChoice"
            class="btn btn-sm btn-primary"
            @click="sendMrPromptInput(mrStore.promptInput.trim())"
          >
            发送
          </button>
          <button
            v-if="mrStore.waitingJenkinsChoice"
            class="btn btn-sm btn-primary"
            @click="sendJenkinsChoice"
          >
            确认构建
          </button>
          <button
            v-if="mrStore.waitingConflictChoice"
            class="btn btn-sm btn-danger"
            @click="sendMrPromptInput('a')"
          >
            关闭全部 (a)
          </button>
          <button class="btn btn-sm" @click="sendMrPromptInput('')">
            {{ skipBtnText }}
          </button>
        </div>
      </div>

      <!-- 进度提示 -->
      <div v-if="mrStore.progressHint" class="mr-progress-hint">
        {{ mrStore.progressHint }}
      </div>

      <!-- 步骤列表 -->
      <div v-if="mrStore.groups.length" class="mr-checklist">
        <template v-for="(g, gi) in mrStore.groups" :key="gi">
          <div
            v-if="(mrStore.groups.length > 1 || g.repoName) && g.repoName"
            class="mr-step-group"
          >
            {{ g.repoName }}
          </div>
          <div
            v-for="step in g.steps"
            :key="step.key"
            class="mr-step"
            :class="`is-${step.status}`"
          >
            <span class="mr-step-icon">
              <svg v-if="step.status === 'done'" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="9" cy="9" r="7.2" />
                <path d="M5.8 9.2l2.2 2.2 4.3-4.6" />
              </svg>
              <span v-else-if="step.status === 'active'" class="mr-spinner">
                <span class="mr-spinner-ring" />
                <span class="mr-spinner-dot" />
              </span>
              <svg v-else-if="step.status === 'error'" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round">
                <circle cx="9" cy="9" r="7.2" />
                <path d="M6.4 6.4l5.2 5.2M11.6 6.4l-5.2 5.2" />
              </svg>
              <svg v-else-if="step.status === 'warn'" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round">
                <circle cx="9" cy="9" r="7.2" />
                <path d="M9 5.5v4.2M9 12.4h.01" />
              </svg>
              <svg v-else viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.55">
                <circle cx="9" cy="9" r="7.2" />
              </svg>
            </span>
            <span class="mr-step-text" v-html="renderMrPillText(step.text)" />
            <span v-if="step.jenkinsItems?.length || step.subText || step.url" class="mr-step-extra">
              <span v-if="step.jenkinsItems?.length" class="mr-jenkins-items">
                <span v-for="ji in step.jenkinsItems" :key="ji.env" class="mr-jenkins-chip" :class="`is-${ji.state}`">
                  <span class="mr-jenkins-chip-text">{{ ji.env }}: {{ ji.detail }}</span>
                  <a
                    v-if="ji.url"
                    class="mr-jenkins-chip-link"
                    :href="ji.url"
                    :title="`打开 Jenkins 查看 ${ji.env} 构建进度`"
                    @click.prevent="openExternalUrl(ji.url!)"
                  >
                    {{ ji.state === 'timeout' ? '去页面查看 ↗' : '查看 ↗' }}
                  </a>
                  <button
                    v-if="ji.active"
                    type="button"
                    class="mr-link-stop"
                    :class="{ 'is-stopping': mrStore.stoppingJenkinsEnvs.includes(ji.env) }"
                    :disabled="mrStore.stoppingJenkinsEnvs.includes(ji.env)"
                    :title="`终止 ${ji.env} Jenkins 构建${ji.buildNumber ? ` (#${ji.buildNumber})` : ''}`"
                    :aria-label="`终止 ${ji.env} 构建`"
                    @click="stopJenkinsEnv(ji)"
                  >
                    <span v-if="mrStore.stoppingJenkinsEnvs.includes(ji.env)" class="mr-link-stop-spin" aria-hidden="true" />
                    <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                      <path d="M3 3l6 6M9 3l-6 6" />
                    </svg>
                  </button>
                </span>
              </span>
              <span v-else-if="step.subText" class="mr-step-sub">{{ step.subText }}</span>
              <a
                v-if="step.url"
                class="mr-step-link"
                :class="{
                  'is-ok': step.status === 'done',
                  'is-err': step.status === 'error',
                  'is-warn': step.status === 'warn',
                }"
                :href="step.url"
                @click.prevent="openExternalUrl(step.url!)"
              >
                {{ step.iid || 'MR' }} ↗
              </a>
            </span>
          </div>
        </template>
      </div>

      <!-- 结果汇总卡片 -->
      <div v-if="mrStore.summaries.length" class="mr-summary">
        <template v-for="(item, idx) in mrStore.summaries" :key="idx">
          <div
            v-if="item.url"
            class="mr-summary-item mr-summary-link-row"
            :class="`is-${item.type}`"
          >
            <span class="mr-summary-link-main">
              🔗 <a class="mr-log-url" :href="item.url" @click.prevent="openExternalUrl(item.url!)">{{ item.url }}</a>
            </span>
            <button
              type="button"
              class="mr-copy-btn"
              :data-copy-url="item.url"
              data-copy-label="合并链接"
              title="一键复制合并链接"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
              </svg>
              <span>复制</span>
            </button>
          </div>
          <div
            v-else
            class="mr-summary-item"
            :class="`is-${item.type}`"
          >
            <span v-if="item.showScope" class="mr-link-scope" :class="item.isSub ? 'is-sub' : 'is-main'" style="margin-right: 5px">
              {{ item.isSub ? '子' : '主' }}
            </span>
            <span v-html="renderMrInlineTokens(item.text)" />
          </div>
        </template>
      </div>

      <!-- 折叠详细日志 -->
      <div class="mr-log-footer">
        <button class="mr-log-toggle" type="button" @click="mrStore.showRawLog = !mrStore.showRawLog">
          <span class="mr-log-toggle-label">{{ mrStore.showRawLog ? '收起详细日志' : '查看详细日志' }}</span>
          <ChevronIcon :collapsed="!mrStore.showRawLog" variant="inline" :size="12" />
        </button>
      </div>
      <div v-if="mrStore.showRawLog" ref="logEl" class="mr-log" v-html="formattedLogHtml" />
    </div>
    </section>
  </Transition>
</template>

<style scoped>
.mr-panel {
  max-height: 56vh;
  overflow-y: auto;
}
.mr-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mr-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--gb-fg) 14%, transparent);
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  transition: all 0.15s var(--gb-ease);
}
.mr-chip:hover {
  border-color: rgba(168, 85, 247, 0.45);
}
.mr-chip.is-checked {
  border-color: rgba(168, 85, 247, 0.38);
  background: rgba(168, 85, 247, 0.12);
  color: color-mix(in srgb, #a855f7 82%, var(--gb-fg));
}
.mr-chip.is-disabled,
.mr-opts .checkbox-label:has(input:disabled) {
  opacity: 0.55;
  cursor: not-allowed;
  pointer-events: none;
}
.mr-opts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.pkg-select {
  width: auto;
  padding: 3px 6px;
  font-size: 11.5px;
}
.panel-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.panel-actions-right {
  display: flex;
  gap: 5px;
  margin-left: auto;
}

.mr-result {
  margin-top: 0;
  padding: 0;
  border: none;
  background: transparent;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.mr-bg-jenkins-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--gb-primary) 30%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 8%, transparent);
  font-size: 11.5px;
}
.mr-bg-jenkins-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.mr-bg-jenkins-title {
  font-weight: 600;
  color: var(--gb-fg);
  font-size: 11.5px;
}
.mr-bg-jenkins-hint {
  font-weight: 400;
  font-size: 11px;
  color: color-mix(in srgb, var(--gb-green) 72%, var(--gb-fg));
}
.mr-bg-jenkins-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mr-bg-jenkins-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 3px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
}
.mr-bg-jenkins-row.is-timeout,
.mr-bg-jenkins-row.is-aborted {
  background: rgba(240, 160, 32, 0.1);
}
.mr-bg-jenkins-row.is-success {
  background: rgba(24, 160, 88, 0.1);
}
.mr-bg-jenkins-row.is-error {
  background: rgba(208, 48, 80, 0.1);
}
.mr-bg-jenkins-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--gb-primary);
}
.mr-bg-jenkins-dot.is-success { background: #18a058; }
.mr-bg-jenkins-dot.is-error { background: #d03050; }
.mr-bg-jenkins-dot.is-timeout,
.mr-bg-jenkins-dot.is-aborted { background: #f0a020; }
.mr-bg-jenkins-detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: color-mix(in srgb, var(--gb-fg) 88%, transparent);
}
.mr-bg-jenkins-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.mr-bg-jenkins-link,
.mr-jenkins-chip-link {
  color: color-mix(in srgb, var(--gb-primary) 86%, var(--gb-fg));
  text-decoration: none;
  font-size: 11px;
  font-weight: 500;
  padding: 0 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
}
.mr-bg-jenkins-link:hover,
.mr-jenkins-chip-link:hover {
  text-decoration: underline;
  background: color-mix(in srgb, var(--gb-primary) 24%, transparent);
}
.mr-bg-jenkins-dismiss {
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: color-mix(in srgb, var(--gb-fg) 58%, transparent);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.mr-bg-jenkins-dismiss:hover {
  background: color-mix(in srgb, var(--gb-fg) 12%, transparent);
  color: var(--gb-fg);
}
.mr-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 5px;
}
.mr-link-scope {
  display: inline-block;
  font-size: 9.5px;
  line-height: 1.2;
  padding: 1px 4px;
  border-radius: 3px;
  font-weight: 600;
  margin-right: 1px;
}
.mr-link-scope.is-main {
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.mr-link-scope.is-sub {
  background: color-mix(in srgb, var(--gb-purple) 16%, transparent);
  color: color-mix(in srgb, var(--gb-purple) 82%, var(--gb-fg));
}
.mr-link,
.mr-step-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: color-mix(in srgb, var(--gb-primary) 78%, var(--gb-fg));
  text-decoration: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-primary) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--gb-primary) 34%, transparent);
  font-family: var(--gb-font-mono);
  font-size: 11px;
  line-height: 1.35;
  font-weight: 500;
  transition: background-color 0.15s var(--gb-ease), border-color 0.15s var(--gb-ease), transform 0.15s var(--gb-ease);
}
.mr-link:hover,
.mr-step-link:hover {
  background: color-mix(in srgb, var(--gb-primary) 22%, transparent);
  border-color: var(--gb-primary);
  text-decoration: none;
  transform: translateY(-0.5px);
}
.mr-link.is-ok,
.mr-step-link.is-ok {
  color: color-mix(in srgb, #18a058 84%, var(--gb-fg));
  background: rgba(24, 160, 88, 0.1);
  border-color: rgba(24, 160, 88, 0.3);
}
.mr-link.is-ok:hover,
.mr-step-link.is-ok:hover {
  background: rgba(24, 160, 88, 0.16);
  border-color: rgba(24, 160, 88, 0.5);
}
.mr-link.is-err,
.mr-step-link.is-err {
  color: color-mix(in srgb, #d03050 82%, var(--gb-fg));
  background: rgba(208, 48, 80, 0.08);
  border-color: rgba(208, 48, 80, 0.23);
}
.mr-link.is-err:hover,
.mr-step-link.is-err:hover {
  background: rgba(208, 48, 80, 0.14);
  border-color: rgba(208, 48, 80, 0.42);
}
.mr-link.is-warn,
.mr-step-link.is-warn {
  color: color-mix(in srgb, #f0a020 76%, var(--gb-fg));
  background: rgba(240, 160, 32, 0.1);
  border-color: rgba(240, 160, 32, 0.3);
}
.mr-link.is-warn:hover,
.mr-step-link.is-warn:hover {
  background: color-mix(in srgb, var(--gb-amber) 22%, transparent);
  border-color: var(--gb-amber);
}
.mr-link.is-queued {
  color: color-mix(in srgb, var(--gb-amber) 68%, var(--gb-fg));
  background: color-mix(in srgb, var(--gb-amber) 12%, transparent);
  border-color: color-mix(in srgb, var(--gb-amber) 42%, transparent);
}
.mr-link.is-queued:hover {
  background: color-mix(in srgb, var(--gb-amber) 20%, transparent);
  border-color: var(--gb-amber);
}
.mr-link.is-building {
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
}
.mr-link.is-building:hover {
  background: color-mix(in srgb, var(--gb-primary) 20%, transparent);
  border-color: var(--gb-primary);
}
.mr-finishing-bar {
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 10%, transparent);
  color: color-mix(in srgb, var(--gb-primary) 86%, var(--gb-fg));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mr-finishing-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
}
.mr-finishing-text {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.mr-link.is-build-aborted {
  border-color: color-mix(in srgb, var(--gb-amber) 52%, transparent);
}
.mr-link.is-build-err {
  border-color: color-mix(in srgb, var(--gb-red) 58%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gb-red) 20%, transparent);
}
.mr-link-spin {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  animation: mr-spin 0.75s linear infinite;
}
.mr-link-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.mr-link-stop {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--gb-red) 24%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-red) 14%, transparent);
  color: color-mix(in srgb, var(--gb-red) 86%, var(--gb-fg));
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.15s var(--gb-ease), border-color 0.15s var(--gb-ease), color 0.15s var(--gb-ease), transform 0.15s var(--gb-ease);
}
.mr-link-stop:hover:not(:disabled) {
  background: color-mix(in srgb, var(--gb-red) 24%, transparent);
  border-color: color-mix(in srgb, var(--gb-red) 46%, transparent);
  color: color-mix(in srgb, var(--gb-red) 92%, var(--gb-fg));
  transform: scale(1.06);
}
.mr-link-stop:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--gb-red) 55%, transparent);
  outline-offset: 1px;
}
.mr-link-stop:disabled {
  opacity: 0.65;
  cursor: wait;
}
.mr-link-stop svg {
  width: 8px;
  height: 8px;
  display: block;
}
.mr-link-stop-spin {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  animation: mr-spin 0.75s linear infinite;
}

.mr-prompt-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  border: 1px solid rgba(240, 160, 32, 0.4);
  background: rgba(240, 160, 32, 0.12);
}
.mr-merged-banner {
  background: rgba(34, 197, 94, 0.12);
  border-color: rgba(34, 197, 94, 0.45);
  color: color-mix(in srgb, var(--gb-green) 42%, var(--gb-fg));
}
.mr-resolve-bar {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  background: rgba(139, 92, 246, 0.14);
  border-color: rgba(139, 92, 246, 0.45);
  color: color-mix(in srgb, #9333ea 55%, var(--gb-fg));
}
.mr-sub-conflict-bar {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.42);
  color: color-mix(in srgb, #d97706 60%, var(--gb-fg));
}
.merge-banner-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.mr-progress-hint {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: color-mix(in srgb, var(--gb-primary) 76%, var(--gb-fg));
  padding: 0 2px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.mr-checklist {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 1px 2px;
  font-family: var(--gb-font-sans);
}
.mr-step-group {
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--gb-muted);
  margin-top: 3px;
  padding-left: 2px;
  letter-spacing: 0.2px;
}
.mr-step-group:first-child {
  margin-top: 0;
}
.mr-step {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 20px;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--gb-fg);
}
.mr-step.is-pending {
  color: var(--gb-muted);
}
.mr-step-icon {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mr-step-icon svg {
  width: 16px;
  height: 16px;
  display: block;
}
.mr-step.is-done .mr-step-icon {
  color: color-mix(in srgb, #34d399 82%, var(--gb-fg));
}
.mr-step.is-done .mr-step-icon :deep(circle) {
  fill: rgba(52, 211, 153, 0.12);
}
.mr-step.is-active .mr-step-icon {
  color: var(--gb-primary);
}
.mr-step.is-error .mr-step-icon {
  color: var(--gb-red);
}
.mr-step.is-warn .mr-step-icon {
  color: var(--gb-amber);
}
.mr-step.is-pending .mr-step-icon {
  color: var(--gb-subtle);
}

@keyframes mr-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.mr-spinner {
  position: relative;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mr-spinner-ring {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: conic-gradient(from 0deg, #f97316 0%, #ec4899 35%, #8b5cf6 68%, #38bdf8 90%, #f97316 100%);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px));
  animation: mr-spin 1s linear infinite;
}
.mr-spinner-dot {
  position: absolute;
  width: 5.5px;
  height: 5.5px;
  border-radius: 50%;
  background: #f97316;
  box-shadow: 0 0 6px rgba(249, 115, 22, 0.72);
}

.mr-step-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
.mr-step-extra {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--gb-muted);
}
.mr-step-sub {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  color: var(--gb-muted);
}
.mr-jenkins-items {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 5px 8px;
}
.mr-jenkins-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--gb-font-mono);
  font-size: 11px;
  color: var(--gb-muted);
}
.mr-jenkins-chip.is-building {
  color: color-mix(in srgb, var(--gb-primary) 78%, var(--gb-fg));
}
.mr-jenkins-chip.is-queued {
  color: color-mix(in srgb, var(--gb-amber) 68%, var(--gb-fg));
}
.mr-jenkins-chip.is-success {
  color: color-mix(in srgb, var(--gb-green) 76%, var(--gb-fg));
}
.mr-jenkins-chip.is-aborted {
  color: color-mix(in srgb, var(--gb-amber) 68%, var(--gb-fg));
}
.mr-jenkins-chip.is-error {
  color: color-mix(in srgb, var(--gb-red) 78%, var(--gb-fg));
}

.mr-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mr-summary-item {
  padding: 5px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.4;
  font-weight: 500;
  border-left: 3px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
}
.mr-summary-link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mr-summary-link-main {
  min-width: 0;
  word-break: break-all;
}
.mr-summary-item.is-ok {
  border-left-color: var(--gb-green);
  background: color-mix(in srgb, var(--gb-green) 11%, transparent);
  color: color-mix(in srgb, var(--gb-green) 78%, var(--gb-fg));
}
.mr-summary-item.is-err {
  border-left-color: var(--gb-red);
  background: color-mix(in srgb, var(--gb-red) 11%, transparent);
  color: color-mix(in srgb, var(--gb-red) 78%, var(--gb-fg));
}
.mr-summary-item.is-warn {
  border-left-color: var(--gb-amber);
  background: color-mix(in srgb, var(--gb-amber) 11%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 78%, var(--gb-fg));
}
.mr-summary-item.is-info {
  border-left-color: var(--gb-primary);
  background: color-mix(in srgb, var(--gb-primary) 10%, transparent);
  color: color-mix(in srgb, var(--gb-primary) 78%, var(--gb-fg));
}

.mr-log-footer {
  display: flex;
  justify-content: flex-start;
}
.mr-log-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--gb-muted);
  font-size: 11.5px;
  cursor: pointer;
  transition: color 0.15s var(--gb-ease), background-color 0.15s var(--gb-ease);
}
.mr-log-toggle:hover {
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-fg) 6%, transparent);
}

.mr-log {
  margin: 0;
  max-height: 240px;
  overflow-y: auto;
  white-space: normal;
  word-break: break-word;
  font-family: var(--gb-font-sans);
  font-size: 12px;
  color: var(--gb-fg);
  line-height: 1.65;
  background: color-mix(in srgb, var(--gb-card) 86%, var(--gb-bg));
  border: 1px solid var(--gb-border);
  padding: 10px 12px;
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
:deep(.mr-line) {
  padding: 2px 6px;
  border-radius: 4px;
}
:deep(.mr-line-step) {
  margin: 4px 0 2px;
  padding: 5px 9px;
  border-left: 3px solid var(--gb-primary);
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, var(--gb-primary) 9%, transparent);
  color: color-mix(in srgb, var(--gb-primary) 72%, var(--gb-fg));
  font-weight: 600;
}
:deep(.mr-line-head) {
  margin: 4px 0 2px;
  padding: 5px 9px;
  border-left: 3px solid #9333ea;
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, #9333ea 10%, transparent);
  color: color-mix(in srgb, #9333ea 68%, var(--gb-fg));
  font-weight: 600;
}
:deep(.mr-line-ok) {
  margin: 2px 0;
  padding: 4px 9px;
  border-left: 3px solid var(--gb-green);
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, var(--gb-green) 9%, transparent);
  color: color-mix(in srgb, var(--gb-green) 72%, var(--gb-fg));
  font-weight: 500;
}
:deep(.mr-line-err) {
  margin: 2px 0;
  padding: 4px 9px;
  border-left: 3px solid var(--gb-red);
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, var(--gb-red) 10%, transparent);
  color: color-mix(in srgb, var(--gb-red) 72%, var(--gb-fg));
  font-weight: 500;
}
:deep(.mr-line-warn) {
  padding: 2px 8px;
  border-left: 2px solid color-mix(in srgb, var(--gb-amber) 68%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 74%, var(--gb-fg));
}
:deep(.mr-line-retry) {
  padding: 1px 8px 1px 12px;
  border-left: 2px solid color-mix(in srgb, var(--gb-amber) 36%, transparent);
  color: var(--gb-muted);
  font-size: 11.5px;
}
:deep(.mr-line-info) {
  padding: 2px 8px;
  color: color-mix(in srgb, var(--gb-primary) 72%, var(--gb-fg));
}
:deep(.mr-line-meta) {
  padding: 2px 8px 2px 14px;
  color: var(--gb-fg);
}
:deep(.mr-meta-label) {
  color: var(--gb-muted);
  font-weight: 500;
}
:deep(.mr-env-pill) {
  display: inline-block;
  padding: 0 5px;
  margin: 0 1px;
  border-radius: 4px;
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 500;
  background: color-mix(in srgb, var(--gb-fg) 6%, transparent);
  border: 1px solid color-mix(in srgb, var(--gb-fg) 14%, transparent);
  color: var(--gb-fg);
  line-height: 1.45;
}
:deep(.mr-log-url) {
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  text-decoration: none;
  border-bottom: 1px dashed color-mix(in srgb, var(--gb-primary) 55%, transparent);
  word-break: break-all;
  transition: color 0.15s var(--gb-ease), border-color 0.15s var(--gb-ease);
}
:deep(.mr-log-url:hover) {
  color: var(--gb-primary-hover);
  border-bottom-style: solid;
  border-bottom-color: var(--gb-primary-hover);
}
:deep(.mr-log-divider) {
  height: 1px;
  margin: 6px 2px;
  flex-shrink: 0;
  background: linear-gradient(90deg, var(--gb-border), color-mix(in srgb, var(--gb-border) 25%, transparent));
}
:deep(.mr-copy-btn) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 4px;
  font-family: var(--gb-font-sans);
  font-size: 11px;
  line-height: 1.45;
  font-weight: 500;
  cursor: pointer;
  color: color-mix(in srgb, var(--gb-fg) 78%, transparent);
  background: color-mix(in srgb, var(--gb-fg) 6%, transparent);
  border: 1px solid color-mix(in srgb, var(--gb-fg) 18%, transparent);
  transition: background-color 0.15s var(--gb-ease), border-color 0.15s var(--gb-ease), color 0.15s var(--gb-ease);
  vertical-align: middle;
  flex-shrink: 0;
}
:deep(.mr-copy-btn svg) {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  display: block;
}
:deep(.mr-copy-btn:hover) {
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-fg) 12%, transparent);
  border-color: color-mix(in srgb, var(--gb-fg) 34%, transparent);
}
:deep(.mr-copy-btn.is-copied) {
  color: color-mix(in srgb, #18a058 88%, var(--gb-fg));
  background: rgba(24, 160, 88, 0.14);
  border-color: rgba(24, 160, 88, 0.45);
}
:deep(.mr-copy-btn-inline) {
  margin-left: 5px;
}
</style>
