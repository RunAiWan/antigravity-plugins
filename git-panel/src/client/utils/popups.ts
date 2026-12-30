/**
 * 全局 UI 增强：自定义下拉弹层 + 悬浮即时提示
 * 严格对齐原版 git-branches index.html：
 *  - initCustomSelectPopups()  L13418-13500：接管所有非禁用单选 <select> 的 mousedown，
 *    渲染 .gb-cselect-pop 自定义弹层（>10 项带搜索框），选中后 set value + dispatch change(bubbles)
 *  - 全局 [data-tip] 悬浮提示（原版 #gbTooltip / .gb-tooltip）
 */

export interface FloatingMenuStyle {
  left: string;
  top?: string;
  bottom?: string;
  maxHeight: string;
  maxWidth: string;
  transformOrigin: string;
  visibility?: 'visible' | 'hidden';
  opacity?: string;
  pointerEvents?: 'auto' | 'none';
}

export interface FloatingPositionOptions {
  /** 相对锚点水平对齐方式，默认 right（右对齐触发按钮） */
  align?: 'left' | 'right';
  /** 与视口边缘的安全边距（px） */
  pad?: number;
  /** 与触发锚点之间的间距（px） */
  gap?: number;
  /** 尚未测量到宽度时的回退宽度（px） */
  fallbackWidth?: number;
  /** 尚未测量到高度时的回退高度（px） */
  fallbackHeight?: number;
  /** 弹层自身期望的最大高度上限（px） */
  maxHeight?: number;
  /** 极端矮视口下的最小可用高度兜底（px） */
  minMaxHeight?: number;
}

/**
 * 通用悬浮下拉面板视口边界定位（兼容 macOS / Windows 滚动条与 DPI 缩放）：
 * - 水平方向：优先按 align 对齐，越界自动尝试反侧对齐，最终硬钳制在视口内；
 * - 垂直方向：下方完整放得下则向下，否则上方完整放得下则向上，否则取空间更大一侧；
 * - 向上展开时使用 bottom 锚定，内容动态增高（如异步加载/展开更多）会平滑向上生长，绝不遮挡按钮或超出边界。
 */
export function computeFloatingPosition(
  anchor: HTMLElement,
  menuEl: HTMLElement | null,
  opts: FloatingPositionOptions = {},
): FloatingMenuStyle {
  const align = opts.align ?? 'right';
  const pad = opts.pad ?? 8;
  const gap = opts.gap ?? 4;
  const maxHeightCap = opts.maxHeight ?? 420;
  const minMaxHeight = opts.minMaxHeight ?? 120;
  const fallbackWidth = opts.fallbackWidth ?? 220;
  const fallbackHeight = opts.fallbackHeight ?? 180;

  const vw =
    Math.min(
      window.innerWidth || 0,
      document.documentElement.clientWidth || window.innerWidth || 0,
    ) || window.innerWidth;
  const vh =
    Math.min(
      window.innerHeight || 0,
      document.documentElement.clientHeight || window.innerHeight || 0,
    ) || window.innerHeight;

  const rect = anchor.getBoundingClientRect();
  const maxAllowedW = Math.max(120, vw - pad * 2);
  const rawW = menuEl?.offsetWidth || fallbackWidth;
  const effectiveW = Math.min(rawW, maxAllowedW);

  let measuredH = fallbackHeight;
  if (menuEl) {
    const prevMaxH = menuEl.style.maxHeight;
    menuEl.style.maxHeight = `${maxHeightCap}px`;
    measuredH = Math.max(menuEl.offsetHeight, menuEl.scrollHeight) || fallbackHeight;
    menuEl.style.maxHeight = prevMaxH;
  }
  const desiredH = Math.min(maxHeightCap, measuredH);

  let left = align === 'left' ? rect.left : rect.right - effectiveW;
  let originX: 'left' | 'right' = align;
  if (align === 'right' && left < pad && rect.left + effectiveW <= vw - pad) {
    left = rect.left;
    originX = 'left';
  } else if (align === 'left' && left + effectiveW > vw - pad && rect.right - effectiveW >= pad) {
    left = rect.right - effectiveW;
    originX = 'right';
  }
  left = Math.max(pad, Math.min(left, vw - effectiveW - pad));

  const spaceBelow = Math.max(0, vh - rect.bottom - pad - gap);
  const spaceAbove = Math.max(0, rect.top - pad - gap);
  const openBelow =
    spaceBelow >= desiredH
      ? true
      : spaceAbove >= desiredH
        ? false
        : spaceBelow >= spaceAbove;

  const viewportMaxH = Math.max(80, vh - pad * 2);

  if (openBelow) {
    const availH = Math.min(maxHeightCap, viewportMaxH, Math.max(minMaxHeight, spaceBelow));
    const top = Math.max(pad, Math.min(rect.bottom + gap, vh - pad - availH));
    return {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      bottom: 'auto',
      maxHeight: `${Math.round(availH)}px`,
      maxWidth: `${Math.round(maxAllowedW)}px`,
      transformOrigin: `${originX} top`,
    };
  }

  const availH = Math.min(maxHeightCap, viewportMaxH, Math.max(minMaxHeight, spaceAbove));
  const bottom = Math.max(pad, Math.min(vh - rect.top + gap, vh - pad - availH));
  return {
    left: `${Math.round(left)}px`,
    top: 'auto',
    bottom: `${Math.round(bottom)}px`,
    maxHeight: `${Math.round(availH)}px`,
    maxWidth: `${Math.round(maxAllowedW)}px`,
    transformOrigin: `${originX} bottom`,
  };
}

/**
 * 判断悬浮弹层的触发锚点当前是否仍在视口及所有滚动/裁剪祖先的可视区域内。
 * 用于异步 loading 期间跟随滚动定位：锚点滚出可视区时自动隐藏浮层，滚回后无损恢复贴合。
 */
export function isFloatingAnchorVisible(anchor: HTMLElement | null): boolean {
  if (!anchor || !anchor.isConnected) return false;
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;

  const vw =
    Math.min(
      window.innerWidth || 0,
      document.documentElement.clientWidth || window.innerWidth || 0,
    ) || window.innerWidth;
  const vh =
    Math.min(
      window.innerHeight || 0,
      document.documentElement.clientHeight || window.innerHeight || 0,
    ) || window.innerHeight;

  if (rect.bottom <= 2 || rect.top >= vh - 2 || rect.right <= 2 || rect.left >= vw - 2) {
    return false;
  }

  let parent = anchor.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    const clipY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
    const clipX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
    if (clipY || clipX) {
      const pr = parent.getBoundingClientRect();
      if (clipY && (rect.bottom <= pr.top + 2 || rect.top >= pr.bottom - 2)) return false;
      if (clipX && (rect.right <= pr.left + 2 || rect.left >= pr.right - 2)) return false;
    }
    parent = parent.parentElement;
  }

  return true;
}

/**
 * 在滚动/缩放期间实时同步悬浮菜单位置：
 * - 锚点可见：返回最新的视口边界安全坐标；
 * - 锚点滚出可视区或已卸载：返回保持原坐标但不可见且不拦截事件的隐藏样式（滚回后可无损恢复）。
 */
export function syncFloatingMenuStyle(
  anchor: HTMLElement | null,
  menuEl: HTMLElement | null,
  prevStyle: FloatingMenuStyle,
  opts: FloatingPositionOptions = {},
): FloatingMenuStyle {
  if (!isFloatingAnchorVisible(anchor)) {
    return {
      ...prevStyle,
      visibility: 'hidden',
      opacity: '0',
      pointerEvents: 'none',
    };
  }
  return {
    ...computeFloatingPosition(anchor!, menuEl, opts),
    visibility: 'visible',
    opacity: '1',
    pointerEvents: 'auto',
  };
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function initCustomSelectPopups(): void {
  let pop: HTMLDivElement | null = null;
  let activeSel: HTMLSelectElement | null = null;

  const closePop = (): void => {
    if (pop) {
      pop.remove();
      pop = null;
    }
    activeSel = null;
  };

  document.addEventListener('mousedown', (e) => {
    const target = e.target as HTMLElement | null;
    if (pop && target && !pop.contains(target) && target !== activeSel) closePop();
    const sel = target?.closest?.('select') as HTMLSelectElement | null;
    if (!sel || sel.disabled || sel.multiple) return;
    e.preventDefault();
    if (activeSel === sel) {
      closePop();
      return;
    }
    closePop();
    activeSel = sel;
    sel.focus();
    pop = document.createElement('div');
    pop.className = 'gb-cselect-pop';
    const opts = Array.from(sel.options).map((o) => ({
      value: o.value,
      label: o.textContent || o.value,
      disabled: o.disabled,
      selected: o.value === sel.value,
    }));
    const listEl = document.createElement('div');
    listEl.className = 'gb-cselect-list';
    const renderOpts = (kw = ''): void => {
      listEl.innerHTML = '';
      const q = kw.trim().toLowerCase();
      for (const opt of opts) {
        if (q && !opt.label.toLowerCase().includes(q)) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gb-cselect-opt' + (opt.selected ? ' active' : '');
        btn.disabled = opt.disabled;
        btn.innerHTML = `<span>${escapeHtml(opt.label)}</span>${opt.selected ? '<span>✓</span>' : ''}`;
        btn.addEventListener('click', () => {
          if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          closePop();
        });
        listEl.appendChild(btn);
      }
      if (!listEl.children.length) {
        const emp = document.createElement('div');
        emp.style.cssText = 'padding:8px;text-align:center;font-size:11.5px;color:var(--gb-muted)';
        emp.textContent = '无匹配项';
        listEl.appendChild(emp);
      }
    };
    if (opts.length > 10) {
      const search = document.createElement('input');
      search.className = 'gb-cselect-search';
      search.placeholder = '筛选选项…';
      search.addEventListener('input', () => renderOpts(search.value));
      pop.appendChild(search);
      setTimeout(() => search.focus(), 10);
    }
    renderOpts();
    pop.appendChild(listEl);
    document.body.appendChild(pop);
    const r = sel.getBoundingClientRect();
    pop.style.width = `${Math.max(r.width, 150)}px`;
    const pos = computeFloatingPosition(sel, pop, {
      align: 'left',
      fallbackWidth: Math.max(r.width, 150),
      fallbackHeight: 220,
      maxHeight: 280,
      minMaxHeight: 110,
    });
    pop.style.left = pos.left;
    pop.style.top = pos.top || 'auto';
    pop.style.bottom = pos.bottom || 'auto';
    pop.style.maxHeight = pos.maxHeight;
    pop.style.maxWidth = pos.maxWidth;
    pop.style.transformOrigin = pos.transformOrigin;
    const activeItem = listEl.querySelector('.active');
    if (activeItem) activeItem.scrollIntoView({ block: 'nearest' });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop) {
      e.stopPropagation();
      closePop();
    }
  }, true);
  window.addEventListener('blur', closePop);
  window.addEventListener('scroll', (e) => {
    if (!pop) return;
    const t = e.target as HTMLElement | null;
    if (t && pop.contains(t)) return;
    closePop();
  }, true);
}

/**
 * 输入框自动清空按钮：任何 [data-auto-clear] 按钮点击后清空同 wrap 内的 input/textarea 并派发 input 事件（v-model 同步）
 */
export function initAutoClearButtons(): void {
  document.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.('[data-auto-clear]') as HTMLElement | null;
    if (!btn) return;
    const wrap = btn.parentElement;
    const field = wrap?.querySelector('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
    if (!field) return;
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
  });
}

export function initGlobalTooltip(): void {
  let tip: HTMLDivElement | null = null;
  let showTimer: number | null = null;

  const ensureTip = (): HTMLDivElement => {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'gb-tooltip';
      document.body.appendChild(tip);
    }
    return tip;
  };
  const hide = (): void => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
    tip?.classList.remove('show');
  };

  document.addEventListener('mouseover', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (!el) {
      hide();
      return;
    }
    const text = el.getAttribute('data-tip') || '';
    if (!text) {
      hide();
      return;
    }
    if (el.hasAttribute('data-tip-overflow') && el.scrollWidth <= el.clientWidth + 1) {
      hide();
      return;
    }
    hide();
    showTimer = window.setTimeout(() => {
      const t = ensureTip();
      t.textContent = text;
      t.classList.add('show');
      const r = el.getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
      const vh = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
      let left = r.left + r.width / 2 - tr.width / 2;
      left = Math.max(8, Math.min(left, vw - tr.width - 8));
      let top = r.top - tr.height - 6;
      if (top < 8) top = r.bottom + 6;
      top = Math.max(8, Math.min(top, vh - tr.height - 8));
      t.style.left = `${Math.round(left)}px`;
      t.style.top = `${Math.round(top)}px`;
    }, 350);
  });
  document.addEventListener('mouseout', (e) => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]');
    if (el) hide();
  });
  window.addEventListener('blur', hide);
  document.addEventListener('mousedown', hide, true);
  window.addEventListener('scroll', hide, true);
}

/**
 * 滚动条按需显示：默认隐藏，仅在容器发生滚动时加上 .sb-visible，滚动停止后自动消失
 */
export function initAutoHideScrollbars(): void {
  const scrollTimers = new WeakMap<Element, number>();
  document.addEventListener(
    'scroll',
    (e) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el) return;
      el.classList.add('sb-visible');
      const prev = scrollTimers.get(el);
      if (prev !== undefined) window.clearTimeout(prev);
      scrollTimers.set(
        el,
        window.setTimeout(() => {
          scrollTimers.delete(el);
          el.classList.remove('sb-visible');
        }, 800),
      );
    },
    true,
  );
}
