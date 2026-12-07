<template>
  <n-config-provider :theme="naiveTheme" :theme-overrides="themeOverrides">
    <n-message-provider>
      <MainShell />
    </n-message-provider>
  </n-config-provider>
</template>

<script setup>
import { defineComponent, h, onMounted, onUnmounted } from 'vue';
import { NConfigProvider, NInput, NMessageProvider, NTab, NTabs, useMessage } from 'naive-ui';
import { useTheme } from './composables/useTheme.js';
import { createGitStore } from './composables/useGitStore.js';
import TopBar from './components/TopBar.vue';
import MergeConflictArea from './components/MergeConflictArea.vue';
import MrPanel from './components/MrPanel.vue';
import CurrentBranchCard from './components/CurrentBranchCard.vue';
import WorktreePanel from './components/WorktreePanel.vue';
import CommitBox from './components/CommitBox.vue';
import RepoTabContent from './components/RepoTabContent.vue';
import SubReposDock from './components/SubReposDock.vue';

const { naiveTheme, themeOverrides } = useTheme();

const MainShell = defineComponent({
  setup() {
    const message = useMessage();
    const store = createGitStore(message);

    onMounted(() => store.startTimers());
    onUnmounted(() => store.stopTimers());

    return () => {
      const repo = store.state.repo;
      const localCnt = repo?.localBranches?.length || 0;
      const remoteCnt = repo?.remoteBranches?.length || 0;
      const wtCnt = repo?.worktrees?.length || 0;
      const chgCnt = repo?.changes?.total || 0;
      const stashCnt = repo?.stashes?.length || 0;

      return h('div', { class: 'gb-app' }, [
        h(TopBar, { store }),
        h(MergeConflictArea, { store }),
        h(MrPanel, { store }),
        h(CurrentBranchCard, { store }),
        !store.state.mainCollapsed &&
          h('div', { class: 'gb-main-body' }, [
            h(
              NTabs,
              {
                type: 'segment',
                size: 'small',
                value: store.state.tab,
                'onUpdate:value': (v) => store.switchTab(v),
              },
              {
                default: () => [
                  h(NTab, { name: 'local' }, () => (localCnt ? `本地 (${localCnt})` : '本地')),
                  h(NTab, { name: 'remote' }, () => (remoteCnt ? `远程 (${remoteCnt})` : '远程')),
                  h(NTab, { name: 'worktrees' }, () => (wtCnt ? `工作树 (${wtCnt})` : '工作树')),
                  h(NTab, { name: 'changes' }, () => (chgCnt ? `提交 (${chgCnt})` : '提交')),
                  h(NTab, { name: 'stash' }, () => (stashCnt ? `贮藏 (${stashCnt})` : '贮藏')),
                  h(NTab, { name: 'commits' }, () => '日志'),
                ],
              }
            ),
            h(WorktreePanel, { store }),
            h(CommitBox, { store }),
            h(NInput, {
              size: 'small',
              clearable: true,
              value: store.state.query,
              placeholder: '搜索分支名或提交说明…',
              'onUpdate:value': (v) => {
                store.state.query = v;
              },
            }),
            h(RepoTabContent, { store }),
          ]),
        h(SubReposDock, { store }),
      ]);
    };
  },
});
</script>
