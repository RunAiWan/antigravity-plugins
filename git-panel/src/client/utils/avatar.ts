// 离线搞怪头像生成器（基于作者邮箱/姓名稳定哈希，零外网依赖）

const BG_PALETTES: Array<[string, string]> = [
  ['#3B82F6', '#1D4ED8'],
  ['#8B5CF6', '#5B21B6'],
  ['#EC4899', '#BE185D'],
  ['#F97316', '#C2410C'],
  ['#10B981', '#047857'],
  ['#06B6D4', '#0E7490'],
  ['#F59E0B', '#B45309'],
  ['#EF4444', '#991B1B'],
  ['#6366F1', '#3730A3'],
  ['#14B8A6', '#115E59'],
  ['#A855F7', '#6B21A8'],
  ['#84CC16', '#4D7C0F'],
];

const BODY_COLORS = [
  '#FF6B6B',
  '#4ECDC4',
  '#FFE66D',
  '#A78BFA',
  '#FB923C',
  '#38BDF8',
  '#F472B6',
  '#4ADE80',
  '#E2E8F0',
  '#FCD34D',
  '#C084FC',
  '#2DD4BF',
];

const ACCENT_COLORS = [
  '#111827',
  '#FDE047',
  '#38BDF8',
  '#FB7185',
  '#34D399',
  '#FFFFFF',
  '#F97316',
  '#A3E635',
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick<T>(arr: T[], hash: number, shift: number): T {
  return arr[((hash >>> shift) + (hash % 7) * shift) % arr.length];
}

function renderEyes(variant: number, accent: string): string {
  switch (variant % 6) {
    case 0: // 大小眼（搞怪经典）
      return `
        <circle cx="13" cy="17.5" r="3.4" fill="#fff" stroke="#1f2937" stroke-width="1"/>
        <circle cx="13.8" cy="17.8" r="1.4" fill="#1f2937"/>
        <circle cx="23" cy="17" r="2.2" fill="#fff" stroke="#1f2937" stroke-width="1"/>
        <circle cx="22.6" cy="17.2" r="1.1" fill="#1f2937"/>
      `;
    case 1: // 发光护目镜
      return `
        <rect x="8.5" y="14.5" width="19" height="6" rx="3" fill="#111827"/>
        <rect x="10.5" y="16" width="6" height="3" rx="1.5" fill="${accent}"/>
        <rect x="19.5" y="16" width="6" height="3" rx="1.5" fill="${accent}"/>
      `;
    case 2: // 独眼外星人
      return `
        <circle cx="18" cy="16.5" r="5" fill="#fff" stroke="#1f2937" stroke-width="1.2"/>
        <circle cx="18" cy="16.5" r="2.4" fill="#1f2937"/>
        <circle cx="19.2" cy="15.3" r="0.9" fill="#fff"/>
      `;
    case 3: // 酷炫墨镜
      return `
        <path d="M8.5 15.5h7.5l1.2 2h1.6l1.2-2h7.5v2.2c0 2.1-1.5 3.6-3.6 3.6h-1.8c-1.8 0-3-1-3.4-2.5h-1.4c-.4 1.5-1.6 2.5-3.4 2.5h-1.8c-2.1 0-3.6-1.5-3.6-3.6z" fill="#0f172a"/>
        <path d="M10.5 16.8h2.6M22.2 16.8h2.6" stroke="#93c5fd" stroke-width="1.1" stroke-linecap="round"/>
      `;
    case 4: // 星星眼
      return `
        <path d="M13 13.8l.9 2.2 2.3.2-1.8 1.5.6 2.3-2-1.2-2 1.2.6-2.3-1.8-1.5 2.3-.2z" fill="#fef08a" stroke="#1f2937" stroke-width="0.6"/>
        <path d="M23 13.8l.9 2.2 2.3.2-1.8 1.5.6 2.3-2-1.2-2 1.2.6-2.3-1.8-1.5 2.3-.2z" fill="#fef08a" stroke="#1f2937" stroke-width="0.6"/>
      `;
    default: // 眨眼俏皮
      return `
        <circle cx="13" cy="17" r="2.7" fill="#fff" stroke="#1f2937" stroke-width="1"/>
        <circle cx="13.5" cy="17.2" r="1.2" fill="#1f2937"/>
        <path d="M20.2 17.5c1-2 4.4-2 5.4 0" fill="none" stroke="#1f2937" stroke-width="1.8" stroke-linecap="round"/>
      `;
  }
}

function renderMouth(variant: number): string {
  switch (variant % 6) {
    case 0: // 露齿傻笑
      return `
        <path d="M12.5 23.2c2.5 3.6 8.5 3.6 11 0z" fill="#1f2937"/>
        <rect x="14.5" y="23.4" width="2.8" height="2" rx="0.4" fill="#fff"/>
        <rect x="18.7" y="23.4" width="2.8" height="2" rx="0.4" fill="#fff"/>
      `;
    case 1: // 吐舌头
      return `
        <path d="M12.5 23.5c2.2 1.6 8.8 1.6 11 0" fill="none" stroke="#1f2937" stroke-width="1.6" stroke-linecap="round"/>
        <path d="M16.5 24.4c0 2.6 3.2 2.6 3.2 0z" fill="#fb7185" stroke="#1f2937" stroke-width="0.7"/>
      `;
    case 2: // 机器人锯齿嘴
      return `
        <rect x="11.5" y="23" width="13" height="3.6" rx="1.6" fill="#1f2937"/>
        <path d="M14.5 23v3.6M18 23v3.6M21.5 23v3.6" stroke="#e2e8f0" stroke-width="0.9"/>
      `;
    case 3: // 惊讶 O 嘴
      return `<ellipse cx="18" cy="24.5" rx="2.6" ry="3" fill="#1f2937"/><ellipse cx="18" cy="25.5" rx="1.4" ry="1" fill="#fb7185"/>`;
    case 4: // 搞怪胡子
      return `
        <path d="M18 23.5c-1.8-1.7-4.5-1.4-5.4.6 1.8.8 3.8.5 5.4-.6zm0 0c1.8-1.7 4.5-1.4 5.4.6-1.8.8-3.8.5-5.4-.6z" fill="#1f2937"/>
        <path d="M15.8 26.2c1.2.7 3.2.7 4.4 0" fill="none" stroke="#1f2937" stroke-width="1.2" stroke-linecap="round"/>
      `;
    default: // 歪嘴坏笑
      return `<path d="M13 24.8c2.6 1.2 6.8.7 9.6-1.6" fill="none" stroke="#1f2937" stroke-width="1.7" stroke-linecap="round"/>`;
  }
}

function renderTopper(archetype: number, body: string, accent: string, variant: number): string {
  if (archetype === 0) {
    // 机器人天线 / 耳钉
    const antenna = variant % 2 === 0
      ? `<line x1="18" y1="9" x2="18" y2="3.5" stroke="#1f2937" stroke-width="1.8" stroke-linecap="round"/><circle cx="18" cy="3.2" r="2.2" fill="${accent}" stroke="#1f2937" stroke-width="0.8"/>`
      : `<path d="M18 9l-2-3.5h3.5l-1.5-2.8" fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    return `${antenna}<rect x="4.5" y="16" width="3" height="6" rx="1.2" fill="${accent}" stroke="#1f2937" stroke-width="0.8"/><rect x="28.5" y="16" width="3" height="6" rx="1.2" fill="${accent}" stroke="#1f2937" stroke-width="0.8"/>`;
  }
  if (archetype === 1) {
    // 小怪兽角 / 触角
    return variant % 2 === 0
      ? `<path d="M10.5 11.5L7.5 4.8l6 4.2z" fill="${accent}" stroke="#1f2937" stroke-width="0.9" stroke-linejoin="round"/><path d="M25.5 11.5l3-6.7-6 4.2z" fill="${accent}" stroke="#1f2937" stroke-width="0.9" stroke-linejoin="round"/>`
      : `<path d="M12 10.5C9.5 6.5 8 5.5 7 5" fill="none" stroke="#1f2937" stroke-width="1.6" stroke-linecap="round"/><circle cx="6.8" cy="4.8" r="2.1" fill="${accent}" stroke="#1f2937" stroke-width="0.8"/><path d="M24 10.5c2.5-4 4-5 5-5.5" fill="none" stroke="#1f2937" stroke-width="1.6" stroke-linecap="round"/><circle cx="29.2" cy="4.8" r="2.1" fill="${accent}" stroke="#1f2937" stroke-width="0.8"/>`;
  }
  if (archetype === 2) {
    // 猫耳 / 熊耳
    return variant % 2 === 0
      ? `<path d="M9 13.5L10.5 5l6 6z" fill="${body}" stroke="#1f2937" stroke-width="1" stroke-linejoin="round"/><path d="M27 13.5L25.5 5l-6 6z" fill="${body}" stroke="#1f2937" stroke-width="1" stroke-linejoin="round"/><path d="M10.8 11.5l.8-3.8 2.8 2.8zM25.2 11.5l-.8-3.8-2.8 2.8z" fill="#fb7185"/>`
      : `<circle cx="10.2" cy="10.2" r="4.2" fill="${body}" stroke="#1f2937" stroke-width="1"/><circle cx="25.8" cy="10.2" r="4.2" fill="${body}" stroke="#1f2937" stroke-width="1"/><circle cx="10.2" cy="10.2" r="2" fill="#fda4af"/><circle cx="25.8" cy="10.2" r="2" fill="#fda4af"/>`;
  }
  // 搞怪派对帽 / 皇冠
  return variant % 2 === 0
    ? `<path d="M11 11.5L18 2.5l7 9z" fill="${accent}" stroke="#1f2937" stroke-width="1" stroke-linejoin="round"/><circle cx="18" cy="2.6" r="2" fill="#fde047" stroke="#1f2937" stroke-width="0.8"/>`
    : `<path d="M10 11.5L11.5 5l4.2 3.5L18 3.5l2.3 5L24.5 5 26 11.5z" fill="#facc15" stroke="#1f2937" stroke-width="0.9" stroke-linejoin="round"/>`;
}

const avatarCache = new Map<string, string>();

/**
 * 生成确定性的搞怪头像 SVG data URI（同一作者始终对应同一头像）
 */
export function getQuirkyAvatarDataUri(seed: string): string {
  const key = String(seed || 'anonymous').trim().toLowerCase() || 'anonymous';
  const cached = avatarCache.get(key);
  if (cached) return cached;

  const h = hashSeed(key);
  const [bg1, bg2] = pick(BG_PALETTES, h, 3);
  const body = pick(BODY_COLORS, h, 7);
  const accent = pick(ACCENT_COLORS, h, 11);
  const archetype = (h >>> 4) % 4;
  const eyeVariant = (h >>> 9) % 6;
  const mouthVariant = (h >>> 15) % 6;
  const topVariant = (h >>> 21) % 2;
  const gradId = `g${h.toString(36)}`;

  const head = archetype === 0
    ? `<rect x="7" y="9" width="22" height="20" rx="5" fill="${body}" stroke="#1f2937" stroke-width="1.2"/>`
    : archetype === 1
      ? `<path d="M7.5 19.5C7.5 11.8 11.5 8.8 18 8.8s10.5 3 10.5 10.7c0 6.5-3.4 9.7-10.5 9.7s-10.5-3.2-10.5-9.7z" fill="${body}" stroke="#1f2937" stroke-width="1.2"/>`
      : `<circle cx="18" cy="19.2" r="10.5" fill="${body}" stroke="#1f2937" stroke-width="1.2"/>`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36">`
    + `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/>`
    + `</linearGradient></defs>`
    + `<rect width="36" height="36" rx="18" fill="url(#${gradId})"/>`
    + renderTopper(archetype, body, accent, topVariant)
    + head
    + renderEyes(eyeVariant, accent)
    + renderMouth(mouthVariant)
    + `</svg>`;

  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  avatarCache.set(key, uri);
  return uri;
}
