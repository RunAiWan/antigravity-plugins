import { computed, onMounted, onUnmounted, ref } from 'vue';
import { darkTheme } from 'naive-ui';

function parseLuminance(colorStr) {
  const m = String(colorStr || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) {
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const hex = String(colorStr || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  return null;
}

export function useTheme() {
  const isDark = ref(true);

  const detectTheme = () => {
    try {
      const root = document.documentElement;
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const lum = parseLuminance(bodyBg);
      if (lum !== null) {
        isDark.value = lum < 0.5;
        return;
      }
      if (root.classList.contains('dark')) {
        isDark.value = true;
        return;
      }
      if (root.classList.contains('light')) {
        isDark.value = false;
        return;
      }
      isDark.value = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
    } catch {
      isDark.value = true;
    }
  };

  let obs = null;
  let mq = null;

  onMounted(() => {
    detectTheme();
    obs = new MutationObserver(detectTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener?.('change', detectTheme);
  });

  onUnmounted(() => {
    obs?.disconnect();
    mq?.removeEventListener?.('change', detectTheme);
  });

  const naiveTheme = computed(() => (isDark.value ? darkTheme : null));
  const themeOverrides = computed(() => ({
    common: {
      fontSize: '12px',
      fontSizeSmall: '11.5px',
      heightSmall: '26px',
      heightTiny: '22px',
      borderRadius: '6px',
      primaryColor: '#3b82f6',
      primaryColorHover: '#2563eb',
      primaryColorPressed: '#1d4ed8',
    },
    Button: {
      paddingSmall: '0 8px',
      paddingTiny: '0 6px',
      fontSizeSmall: '11.5px',
      fontSizeTiny: '11px',
    },
    Tabs: {
      tabPaddingSmallLine: '5px 8px',
      tabPaddingSmallBar: '4px 8px',
      tabFontSizeSmall: '12px',
    },
  }));

  return { isDark, naiveTheme, themeOverrides };
}
