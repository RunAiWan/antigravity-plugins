<template>
  <div class="gb-list">
    <div v-if="!repo || repo.ok === false" class="gb-empty">
      {{ repo?.error || (store.state.activeWorkspace ? '正在读取 Git 信息…' : '当前会话未打开 Git 仓库') }}
    </div>

    <!-- 1. 本地分支 -->
    <template v-else-if="store.state.tab === 'local'">
      <div v-if="!filteredLocal.length" class="gb-empty">暂无匹配的本地分支</div>
      <div v-for="b in filteredLocal" :key="b.name" class="gb-item" :class="{ current: b.current }">
        <div class="gb-item-main">
          <div class="gb-item-title">
            <span v-if="b.current" class="gb-dot ok" />
            <span>{{ b.name }}</span>
            <n-tag v-if="b.upstream" size="tiny" :bordered="false">→ {{ b.upstream }}</n-tag>
          </div>
          <div class="gb-item-sub">{{ b.subject || '' }} {{ b.relTime || '' }}</div>
        </div>
        <div class="gb-actions-row">
          <n-button v-if="!b.current" size="tiny" type="primary" secondary @click="store.runSimpleAction('/api/checkout', { branch: b.name }, `已切换到 ${b.name}`)">切换</n-button>
          <n-button v-if="!b.current" size="tiny" @click="store.runSimpleAction('/api/merge', { action: 'merge', branch: b.name })">合并</n-button>
          <n-button size="tiny" @click="quickWorktreeFromBranch(b.name)">+树</n-button>
          <n-popconfirm v-if="!b.current" @positive-click="store.runSimpleAction('/api/delete', { branch: b.name, force: false })">
            <template #trigger>
              <n-button size="tiny" type="error" secondary>删</n-button>
            </template>
            确认删除本地分支 {{ b.name }}？
          </n-popconfirm>
        </div>
      </div>
    </template>

    <!-- 2. 远程分支 -->
    <template v-else-if="store.state.tab === 'remote'">
      <div v-if="!filteredRemote.length" class="gb-empty">暂无匹配的远程分支</div>
      <div v-for="b in filteredRemote" :key="b.full" class="gb-item">
        <div class="gb-item-main">
          <div class="gb-item-title">{{ b.full }}</div>
          <div class="gb-item-sub">{{ b.subject || '' }} {{ b.relTime || '' }}</div>
        </div>
        <div class="gb-actions-row">
          <n-button size="tiny" type="primary" secondary @click="store.runSimpleAction('/api/checkout', { branch: b.full, isRemote: true })">检出</n-button>
          <n-button size="tiny" @click="store.runSimpleAction('/api/merge', { action: 'merge', branch: b.full })">合并</n-button>
          <n-button size="tiny" @click="quickWorktreeFromBranch(b.full)">+树</n-button>
          <n-popconfirm @positive-click="store.runSimpleAction('/api/delete-remote', { branch: b.full })">
            <template #trigger>
              <n-button size="tiny" type="error" secondary>删</n-button>
            </template>
            确认删除远程分支 {{ b.full }}？
          </n-popconfirm>
        </div>
      </div>
    </template>

    <!-- 3. 工作树 -->
    <template v-else-if="store.state.tab === 'worktrees'">
      <div class="gb-banner-head" style="padding: 2px 2px 4px;">
        <span style="font-size: 11.5px; color: var(--gb-muted);">共 {{ filteredWorktrees.length }} 个工作树（免 stash 并行开发）</span>
        <div class="gb-actions-row">
          <n-button size="tiny" @click="store.runSimpleAction('/api/worktree/prune', {}, '已清理失效记录')">清理残留</n-button>
          <n-button size="tiny" type="success" secondary @click="store.runSimpleAction('/api/worktree/clean-merged', {})">🧹 清理已合入</n-button>
          <n-button size="tiny" type="primary" @click="store.state.wtFormOpen = !store.state.wtFormOpen">+ 新建工作树</n-button>
        </div>
      </div>
      <div v-if="!filteredWorktrees.length" class="gb-empty">暂无工作树</div>
      <div v-for="w in filteredWorktrees" :key="w.path" class="gb-item" :class="{ current: w.isCurrent }">
        <div class="gb-item-main">
          <div class="gb-item-title">
            <span v-if="w.isCurrent" class="gb-dot ok" />
            <span>{{ w.branch || (w.detached ? 'detached' : w.name) }}</span>
            <n-tag v-if="w.isMain" size="tiny" type="info" :bordered="false">主工作区</n-tag>
            <n-tag v-if="w.isCurrent" size="tiny" type="success" :bordered="false">当前面板</n-tag>
          </div>
          <div class="gb-item-sub">{{ w.path }}</div>
        </div>
        <div class="gb-actions-row">
          <n-button v-if="!w.isCurrent" size="tiny" type="primary" secondary @click="store.selectWorkspace(w.path)">切入</n-button>
          <n-button size="tiny" @click="store.openWorktreeSession(w.path, w.branch)">+会话</n-button>
          <n-button size="tiny" @click="openWtTool(w.path, 'terminal')">终端</n-button>
          <n-button size="tiny" @click="openWtTool(w.path, 'explorer')">访达</n-button>
          <n-button v-if="!w.isMain && !w.hasNodeModules" size="tiny" type="success" secondary @click="linkWtDeps(w.path)">链依赖</n-button>
          <n-popconfirm v-if="!w.isMain" @positive-click="removeWorktree(w.path, false)">
            <template #trigger>
              <n-button size="tiny" type="error" secondary>移除</n-button>
            </template>
            确认移除工作树 {{ w.branch || w.path }}？
          </n-popconfirm>
        </div>
      </div>
    </template>

    <!-- 4. 提交（更改 + Diff） -->
    <template v-else-if="store.state.tab === 'changes'">
      <div v-if="!(repo.changes?.total)" class="gb-empty">工作区干净，暂无未提交改动</div>
      <template v-else>
        <!-- 暂存区 -->
        <template v-if="stagedFiles.length">
          <div class="gb-banner-head" style="padding: 2px 2px;">
            <span style="font-size: 11.5px; font-weight: 600; cursor: pointer;" @click="store.state.collapsedGroups.staged = !store.state.collapsedGroups.staged">
              {{ store.state.collapsedGroups.staged ? '▸' : '▾' }} 暂存的更改 ({{ stagedFiles.length }})
            </span>
            <n-button size="tiny" @click="store.runSimpleAction('/api/stage', { action: 'unstage-all' })">− 全部取消</n-button>
          </div>
          <template v-if="!store.state.collapsedGroups.staged">
            <div v-for="f in stagedFiles" :key="`s:${f.file}`">
              <div class="gb-file-row" @click="toggleDiff(f, true)" @dblclick="openFileInApp(f.file, repo.repoRoot, store.notify)" @contextmenu.prevent="openFileMenu($event, f, true)">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1;">
                  <span class="gb-ext-pill">{{ extLabel(f.file) }}</span>
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;">{{ f.file }}</span>
                </div>
                <div class="gb-actions-row" @click.stop>
                  <n-tag size="tiny" type="success" :bordered="false">{{ f.code || 'M' }}</n-tag>
                  <n-button size="tiny" @click="openFileInApp(f.file, repo.repoRoot, store.notify)">↗</n-button>
                  <n-button size="tiny" @click="store.runSimpleAction('/api/stage', { action: 'unstage', file: f.file })">−</n-button>
                </div>
              </div>
              <div v-if="store.state.expandedDiffKey === diffKey(f.file, true)" class="gb-diff-box">
                <div v-for="(line, i) in getDiffLines(f.file, true)" :key="i" class="gb-diff-line" :class="line.cls">{{ line.text }}</div>
              </div>
            </div>
          </template>
        </template>

        <!-- 未暂存 / 冲突 -->
        <template v-if="unstagedFiles.length">
          <div class="gb-banner-head" style="padding: 4px 2px 2px;">
            <span style="font-size: 11.5px; font-weight: 600; cursor: pointer;" @click="store.state.collapsedGroups.unstaged = !store.state.collapsedGroups.unstaged">
              {{ store.state.collapsedGroups.unstaged ? '▸' : '▾' }} 更改 ({{ unstagedFiles.length }})
            </span>
            <n-button size="tiny" @click="store.runSimpleAction('/api/stage', { action: 'stage-all' })">+ 全部暂存</n-button>
          </div>
          <template v-if="!store.state.collapsedGroups.unstaged">
            <div v-for="f in unstagedFiles" :key="`u:${f.file}`">
              <div class="gb-file-row" @click="toggleDiff(f, false)" @dblclick="openFileInApp(f.file, repo.repoRoot, store.notify)" @contextmenu.prevent="openFileMenu($event, f, false)">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1;">
                  <span class="gb-ext-pill">{{ extLabel(f.file) }}</span>
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px;">{{ f.file }}</span>
                </div>
                <div class="gb-actions-row" @click.stop>
                  <n-tag size="tiny" :type="f.conflict ? 'error' : 'warning'" :bordered="false">{{ f.conflict ? 'C' : (f.code || 'M') }}</n-tag>
                  <n-button size="tiny" @click="openFileInApp(f.file, repo.repoRoot, store.notify)">↗</n-button>
                  <n-popconfirm @positive-click="store.runSimpleAction('/api/discard', { file: f.file, untracked: !!f.untracked }, '已撤销更改')">
                    <template #trigger>
                      <n-button size="tiny" type="error" secondary>↺</n-button>
                    </template>
                    确认撤销 {{ f.file }} 的本地修改？
                  </n-popconfirm>
                  <n-button size="tiny" @click="store.runSimpleAction('/api/stage', { action: 'stage', file: f.file })">+</n-button>
                </div>
              </div>
              <div v-if="store.state.expandedDiffKey === diffKey(f.file, false)" class="gb-diff-box">
                <div v-for="(line, i) in getDiffLines(f.file, false)" :key="i" class="gb-diff-line" :class="line.cls">{{ line.text }}</div>
              </div>
            </div>
          </template>
        </template>
      </template>

      <n-dropdown
        placement="bottom-start"
        trigger="manual"
        :x="ctxMenu.x"
        :y="ctxMenu.y"
        :options="ctxMenuOptions"
        :show="ctxMenu.show"
        @clickoutside="ctxMenu.show = false"
        @select="onCtxSelect"
      />
    </template>

    <!-- 5. 贮藏 (Stash) -->
    <template v-else-if="store.state.tab === 'stash'">
      <div class="gb-banner-head" style="padding: 2px 2px 4px;">
        <span style="font-size: 12px; font-weight: 600;">Stash 贮藏列表 ({{ (repo.stashes || []).length }})</span>
        <n-button
          size="tiny"
          type="warning"
          secondary
          :disabled="(repo.changes?.total || 0) === 0"
          @click="store.runSimpleAction('/api/stash', { action: 'push' }, '已贮藏当前改动')"
        >
          + 贮藏当前改动
        </n-button>
      </div>
      <div v-if="!(repo.stashes || []).length" class="gb-empty">暂无 Stash 贮藏记录</div>
      <div v-for="s in repo.stashes || []" :key="s.ref" class="gb-item">
        <div class="gb-item-main">
          <div class="gb-item-title">{{ s.ref }} · {{ s.message }}</div>
          <div class="gb-item-sub">{{ s.relTime || '' }}</div>
        </div>
        <div class="gb-actions-row">
          <n-button size="tiny" type="primary" @click="store.runSimpleAction('/api/stash', { action: 'pop', ref: s.ref })">Pop</n-button>
          <n-button size="tiny" @click="store.runSimpleAction('/api/stash', { action: 'apply', ref: s.ref })">应用</n-button>
          <n-popconfirm @positive-click="store.runSimpleAction('/api/stash', { action: 'drop', ref: s.ref })">
            <template #trigger>
              <n-button size="tiny" type="error" secondary>删</n-button>
            </template>
            确认删除 {{ s.ref }}？
          </n-popconfirm>
        </div>
      </div>
    </template>

    <!-- 6. 提交日志 -->
    <template v-else-if="store.state.tab === 'commits'">
      <div class="gb-banner-head" style="padding: 2px 2px 4px;">
        <span style="font-size: 12px; font-weight: 600;">最近提交 ({{ filteredCommits.length }})</span>
        <n-popconfirm @positive-click="store.runSimpleAction('/api/reset-last', {}, '已撤回上次提交到暂存区')">
          <template #trigger>
            <n-button size="tiny" type="warning" secondary>撤回上次提交</n-button>
          </template>
          确认执行 git reset --soft HEAD~1 撤回上次提交（保留改动到暂存区）？
        </n-popconfirm>
      </div>
      <div v-if="!filteredCommits.length" class="gb-empty">暂无匹配提交记录</div>
      <div v-for="c in filteredCommits" :key="c.hash" style="display: flex; flex-direction: column; gap: 4px;">
        <div class="gb-item" style="cursor: pointer;" @click="toggleCommitDetail(c.hash)">
          <div class="gb-item-main">
            <div class="gb-item-title">
              <n-tag size="tiny" :bordered="false">{{ c.shortHash || c.hash.slice(0, 7) }}</n-tag>
              <span>{{ c.subject }}</span>
            </div>
            <div class="gb-item-sub">{{ c.author }} · {{ c.relTime }}</div>
          </div>
        </div>
        <div v-if="store.state.expandedCommitHash === c.hash" class="gb-card" style="padding: 6px 8px;">
          <div v-if="!store.state.commitDetailCache[c.hash]" style="font-size: 11px; color: var(--gb-muted);">加载提交详情中…</div>
          <div v-for="cf in store.state.commitDetailCache[c.hash]?.files || []" :key="cf.file" style="margin-bottom: 4px;">
            <div class="gb-file-row" @click="toggleCommitFileDiff(c.hash, cf.file)">
              <span style="font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">{{ cf.file }}</span>
              <n-tag size="tiny" :bordered="false">{{ cf.status || 'M' }}</n-tag>
            </div>
            <div v-if="store.state.expandedCommitFileKey === `${c.hash}:${cf.file}`" class="gb-diff-box">
              <div
                v-for="(line, idx) in parseDiffLines(store.state.commitFileDiffCache[`${c.hash}:${cf.file}`] || '加载中…')"
                :key="idx"
                class="gb-diff-line"
                :class="line.cls"
              >
                {{ line.text }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, reactive } from 'vue';
import { NButton, NDropdown, NPopconfirm, NTag } from 'naive-ui';
import { apiGet, apiPost, extLabel, openFileInApp, parseDiffLines } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const repo = computed(() => props.store.state.repo);
const q = computed(() => props.store.state.query.trim().toLowerCase());

const filteredLocal = computed(() =>
  (repo.value?.localBranches || []).filter((b) => !q.value || b.name.toLowerCase().includes(q.value))
);
const filteredRemote = computed(() =>
  (repo.value?.remoteBranches || []).filter((b) => !q.value || b.full.toLowerCase().includes(q.value))
);
const filteredWorktrees = computed(() =>
  (repo.value?.worktrees || []).filter(
    (w) => !q.value || (w.branch || '').toLowerCase().includes(q.value) || (w.path || '').toLowerCase().includes(q.value)
  )
);
const filteredCommits = computed(() =>
  (repo.value?.commits || []).filter(
    (c) => !q.value || (c.subject || '').toLowerCase().includes(q.value) || (c.hash || '').includes(q.value)
  )
);

const stagedFiles = computed(() => {
  const list = repo.value?.changes?.stagedFiles || [];
  return q.value ? list.filter((f) => f.file.toLowerCase().includes(q.value)) : list;
});
const unstagedFiles = computed(() => {
  const list = [...(repo.value?.changes?.conflictFiles || []), ...(repo.value?.changes?.unstagedFiles || [])];
  return q.value ? list.filter((f) => f.file.toLowerCase().includes(q.value)) : list;
});

function diffKey(file, staged) {
  return `${props.store.state.activeWorkspace}:${staged ? 1 : 0}:${file}`;
}

async function toggleDiff(f, staged) {
  const key = diffKey(f.file, staged);
  if (props.store.state.expandedDiffKey === key) {
    props.store.state.expandedDiffKey = null;
    return;
  }
  props.store.state.expandedDiffKey = key;
  if (!props.store.state.diffCache[key]) {
    const res = await apiGet(
      `/api/diff?workspace=${encodeURIComponent(props.store.state.activeWorkspace)}&file=${encodeURIComponent(f.file)}&staged=${staged ? '1' : '0'}&untracked=${f.untracked ? '1' : '0'}`
    );
    props.store.state.diffCache[key] = res?.diff || '(无文本差异)';
  }
}

function getDiffLines(file, staged) {
  const raw = props.store.state.diffCache[diffKey(file, staged)] || '正在加载 Diff…';
  return parseDiffLines(raw);
}

async function toggleCommitDetail(hash) {
  if (props.store.state.expandedCommitHash === hash) {
    props.store.state.expandedCommitHash = null;
    return;
  }
  props.store.state.expandedCommitHash = hash;
  if (!props.store.state.commitDetailCache[hash]) {
    const res = await apiGet(`/api/commit-detail?workspace=${encodeURIComponent(props.store.state.activeWorkspace)}&hash=${encodeURIComponent(hash)}`);
    props.store.state.commitDetailCache[hash] = res || { files: [] };
  }
}

async function toggleCommitFileDiff(hash, file) {
  const k = `${hash}:${file}`;
  if (props.store.state.expandedCommitFileKey === k) {
    props.store.state.expandedCommitFileKey = null;
    return;
  }
  props.store.state.expandedCommitFileKey = k;
  if (!props.store.state.commitFileDiffCache[k]) {
    const res = await apiGet(
      `/api/commit-detail?workspace=${encodeURIComponent(props.store.state.activeWorkspace)}&hash=${encodeURIComponent(hash)}&file=${encodeURIComponent(file)}`
    );
    props.store.state.commitFileDiffCache[k] = res?.diff || '(无文本差异)';
  }
}

function quickWorktreeFromBranch(branchName) {
  props.store.switchTab('worktrees');
  props.store.state.wtFormOpen = true;
  props.store.notify.info(`请在新建工作树表单中选择 ${branchName}`);
}

async function openWtTool(wtPath, target) {
  const res = await apiPost('/api/worktree/open', { workspace: props.store.state.activeWorkspace, worktreePath: wtPath, target });
  if (!res?.ok) props.store.notify.err(res?.error || '打开失败');
}

async function linkWtDeps(wtPath) {
  const res = await apiPost('/api/worktree/link-deps', { workspace: props.store.state.activeWorkspace, worktreePath: wtPath });
  if (res?.ok) {
    props.store.notify.ok(res.message || '依赖软链完成');
    await props.store.loadState(false);
  } else {
    props.store.notify.err(res?.error || '链接依赖失败');
  }
}

async function removeWorktree(wtPath, deleteBranch) {
  const res = await apiPost('/api/worktree/remove', {
    workspace: props.store.state.activeWorkspace,
    worktreePath: wtPath,
    deleteBranch,
  });
  if (res?.ok) {
    props.store.notify.ok(res.message || '工作树已移除');
    await props.store.loadState(false);
  } else {
    props.store.notify.err(res?.error || '移除工作树失败');
  }
}

const ctxMenu = reactive({ show: false, x: 0, y: 0, file: '', conflict: false, staged: false, untracked: false });
const ctxMenuOptions = computed(() => {
  const opts = [];
  if (ctxMenu.conflict) {
    opts.push({ label: '使用“我的”版本解决', key: 'ours' });
    opts.push({ label: '使用“他们的”版本解决', key: 'theirs' });
    opts.push({ type: 'divider', key: 'd1' });
  }
  opts.push({ label: '打开文件', key: 'open' });
  opts.push({ label: ctxMenu.staged ? '取消暂存' : '暂存更改', key: ctxMenu.staged ? 'unstage' : 'stage' });
  if (!ctxMenu.staged) {
    opts.push({ label: '撤销本地更改', key: 'discard' });
  }
  return opts;
});

function openFileMenu(e, f, staged) {
  ctxMenu.x = e.clientX;
  ctxMenu.y = e.clientY;
  ctxMenu.file = f.file;
  ctxMenu.conflict = !!f.conflict;
  ctxMenu.staged = staged;
  ctxMenu.untracked = !!f.untracked;
  ctxMenu.show = true;
}

async function onCtxSelect(key) {
  ctxMenu.show = false;
  if (key === 'open') openFileInApp(ctxMenu.file, repo.value?.repoRoot, props.store.notify);
  else if (key === 'ours' || key === 'theirs') {
    await props.store.runSimpleAction('/api/resolve-conflict', { file: ctxMenu.file, side: key }, '冲突已处理');
  } else if (key === 'stage' || key === 'unstage') {
    await props.store.runSimpleAction('/api/stage', { action: key, file: ctxMenu.file });
  } else if (key === 'discard') {
    await props.store.runSimpleAction('/api/discard', { file: ctxMenu.file, untracked: ctxMenu.untracked }, '已撤销更改');
  }
}
</script>
