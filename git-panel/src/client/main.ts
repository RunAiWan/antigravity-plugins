import { createApp } from 'vue';
import './styles/tokens.css';
import { installSevMindBridge } from './orca/bridge';
import App from './App.vue';

// No-op under Antigravity; under SevMind it wires `window.sidecar` to the plugin worker before mount.
installSevMindBridge();

function detectLightTheme(): boolean {
  const root = document.documentElement;
  if (root.classList.contains('light')) return true;
  if (root.classList.contains('dark')) return false;
  try {
    // 与 CompareModal 一致：按宿主 --gb-bg 实际颜色亮度判定，兼容 Antigravity / SevMind
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;color:var(--gb-bg, #101014)';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 > 140;
  } catch {}
  return false;
}

function syncLightClass(): void {
  document.documentElement.classList.toggle('gb-light', detectLightTheme());
}

createApp(App).mount('#app');
syncLightClass();
requestAnimationFrame(syncLightClass);
setTimeout(syncLightClass, 200);
new MutationObserver(syncLightClass).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
if (document.body) new MutationObserver(syncLightClass).observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
