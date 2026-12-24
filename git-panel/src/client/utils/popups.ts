/**
 * 全局 UI 增强：自定义下拉弹层 + 悬浮即时提示
 * 严格对齐原版 git-branches index.html：
 *  - initCustomSelectPopups()  L13418-13500：接管所有非禁用单选 <select> 的 mousedown，
 *    渲染 .gb-cselect-pop 自定义弹层（>10 项带搜索框），选中后 set value + dispatch change(bubbles)
 *  - 全局 [data-tip] 悬浮提示（原版 #gbTooltip / .gb-tooltip）
 */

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
    const pr = pop.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pr.width - 8));
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const top = spaceBelow >= pr.height || spaceBelow >= r.top ? r.bottom + 4 : Math.max(8, r.top - pr.height - 4);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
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
      let left = r.left + r.width / 2 - tr.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tr.width - 8));
      let top = r.top - tr.height - 6;
      if (top < 8) top = r.bottom + 6;
      t.style.left = `${left}px`;
      t.style.top = `${top}px`;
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
