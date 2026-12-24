/**
 * 主仓库面板折叠/展开高度动画
 * 严格对齐原版 git-branches index.html L8322-8413：
 * 通过临时内联 height/margin-top/opacity + .is-animating 过渡实现平滑收合，
 * 结束后清理内联样式并切换 .hidden / dock .expanded-full（dock 由 Vue 响应式驱动）。
 */

interface AnimatableEl extends HTMLElement {
  _animTimer?: number | null;
  _animEndHandler?: ((ev: TransitionEvent) => void) | null;
}

function clearMainRepoAnim(mainBody: AnimatableEl): void {
  if (mainBody._animTimer != null) {
    window.clearTimeout(mainBody._animTimer);
    mainBody._animTimer = null;
  }
  if (mainBody._animEndHandler) {
    mainBody.removeEventListener('transitionend', mainBody._animEndHandler);
    mainBody._animEndHandler = null;
  }
  mainBody.classList.remove('is-animating');
}

function clearMainRepoInlineStyles(mainBody: AnimatableEl): void {
  mainBody.style.flex = '';
  mainBody.style.maxHeight = '';
  mainBody.style.height = '';
  mainBody.style.marginTop = '';
  mainBody.style.opacity = '';
}

export function animateMainRepoToggle(mainBody: HTMLElement | null, collapsed: boolean): void {
  if (!mainBody) return;
  const el = mainBody as AnimatableEl;
  clearMainRepoAnim(el);

  const wasHidden = el.classList.contains('hidden');
  const curRect = wasHidden ? null : el.getBoundingClientRect();
  const cs = wasHidden ? null : getComputedStyle(el);
  const curH = curRect ? curRect.height : 0;
  const curOpacity = cs ? cs.opacity : '0';
  const curMarginTop = cs ? cs.marginTop : '-8px';

  const finish = (): void => {
    clearMainRepoAnim(el);
    clearMainRepoInlineStyles(el);
    el.classList.toggle('hidden', collapsed);
  };

  if (collapsed) {
    if (curH <= 1) {
      finish();
      return;
    }
    el.classList.remove('hidden');
    el.style.flex = '0 0 auto';
    el.style.maxHeight = 'none';
    el.style.height = `${curH.toFixed(2)}px`;
    el.style.marginTop = curMarginTop;
    el.style.opacity = curOpacity;
    void el.offsetHeight;

    el.classList.add('is-animating');
    el.style.height = '0px';
    el.style.marginTop = '-8px';
    el.style.opacity = '0';
  } else {
    clearMainRepoInlineStyles(el);
    el.classList.remove('hidden');
    const targetH = el.getBoundingClientRect().height;
    if (targetH <= 1) {
      finish();
      return;
    }
    el.style.flex = '0 0 auto';
    el.style.maxHeight = 'none';
    el.style.height = `${curH.toFixed(2)}px`;
    el.style.marginTop = curMarginTop;
    el.style.opacity = curOpacity;
    void el.offsetHeight;

    el.classList.add('is-animating');
    el.style.height = `${targetH.toFixed(2)}px`;
    el.style.marginTop = '0px';
    el.style.opacity = '1';
  }

  const onEnd = (ev: TransitionEvent): void => {
    if (ev.target !== el || ev.propertyName !== 'height') return;
    finish();
  };
  el._animEndHandler = onEnd;
  el.addEventListener('transitionend', onEnd);
  el._animTimer = window.setTimeout(finish, 260);
}
