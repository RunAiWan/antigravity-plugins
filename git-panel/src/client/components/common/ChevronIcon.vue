<script setup lang="ts">
withDefaults(
  defineProps<{
    collapsed?: boolean;
    variant?: 'box' | 'inline';
    size?: number;
  }>(),
  {
    collapsed: true,
    variant: 'box',
    size: 13,
  },
);
</script>

<template>
  <span
    :class="[
      variant === 'box' ? 'gb-chevron-box' : 'gb-chevron-inline',
      { 'is-collapsed': collapsed, 'is-open': !collapsed },
    ]"
  >
    <svg
      :width="size"
      :height="size"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2.1"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="4 6 8 10 12 6" />
    </svg>
  </span>
</template>

<style scoped>
.gb-chevron-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  color: color-mix(in srgb, var(--gb-fg) 76%, transparent);
  background: color-mix(in srgb, var(--gb-fg) 7%, transparent);
  flex-shrink: 0;
  transform: rotate(180deg);
  transition: transform 0.22s var(--gb-ease), color 0.15s var(--gb-ease), background-color 0.15s var(--gb-ease);
}
.gb-chevron-box.is-collapsed {
  transform: rotate(0deg);
}
.gb-chevron-box:hover {
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-fg) 14%, transparent);
}
.gb-chevron-inline {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: color-mix(in srgb, var(--gb-fg) 70%, transparent);
  transition: transform 0.2s var(--gb-ease), color 0.15s var(--gb-ease);
}
.gb-chevron-inline.is-open {
  transform: rotate(180deg);
}
.gb-chevron-box svg,
.gb-chevron-inline svg {
  display: block;
}
</style>
