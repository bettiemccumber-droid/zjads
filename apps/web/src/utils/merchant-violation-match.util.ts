import { normalizeOpsPlatform, opsPlatformShort } from './opsPlatform';

export type ViolationMatchItem = {
  platformCode: string;
  mid: string;
  name: string;
  merchantUrl?: string;
  note?: string;
};

export type ViolationHint = {
  /** exact：本平台 MID 命中；related：其他平台同名/同站命中 */
  kind: 'exact' | 'related';
  note: string;
  platforms: string[];
};

const MIN_KEY_LEN = 4;

/**
 * 商家名归一：去空格标点、常见后缀和国家码，便于 Autodoc / Auto Doc / Autodoc NL 互认。
 */
export function normalizeMerchantMatchKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(official|store|shop|online|inc|ltd|llc|gmbh|corp|co|the)\b/g, ' ')
    .replace(/\b(nl|uk|us|de|fr|es|it|au|ca|eu|be|at|ch|ie|pl|se|no|dk|fi)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/**
 * 从网址抽品牌键：autodoc.co.uk / auto-doc.fr → autodoc。
 */
export function merchantSiteBrandKey(url: string): string {
  const raw = (url || '').trim();
  if (!raw) return '';
  try {
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
      .hostname
      .toLowerCase()
      .replace(/^www\./, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return '';
    const multi = parts.length >= 3 && ['co', 'com', 'net', 'org'].includes(parts[parts.length - 2] || '');
    const brand = multi ? parts[parts.length - 3] || '' : parts[0] || '';
    return brand.replace(/[^a-z0-9]+/g, '');
  } catch {
    return '';
  }
}

export type ViolationMatchIndex = {
  byExact: Map<string, ViolationMatchItem>;
  byName: Map<string, ViolationMatchItem[]>;
  bySite: Map<string, ViolationMatchItem[]>;
};

/**
 * 违规名单建索引：精确用平台+MID；关联用归一商家名 / 站点品牌。
 */
export function buildViolationMatchIndex(items: ViolationMatchItem[]): ViolationMatchIndex {
  const byExact = new Map<string, ViolationMatchItem>();
  const byName = new Map<string, ViolationMatchItem[]>();
  const bySite = new Map<string, ViolationMatchItem[]>();

  const push = (map: Map<string, ViolationMatchItem[]>, key: string, item: ViolationMatchItem) => {
    if (key.length < MIN_KEY_LEN) return;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };

  for (const item of items) {
    const platform = normalizeOpsPlatform(item.platformCode);
    const mid = (item.mid || '').trim();
    if (platform && mid) {
      const exactKey = `${platform}:${mid}`;
      if (!byExact.has(exactKey)) byExact.set(exactKey, item);
    }
    push(byName, normalizeMerchantMatchKey(item.name), item);
    push(bySite, merchantSiteBrandKey(item.merchantUrl || ''), item);
  }

  return { byExact, byName, bySite };
}

function platformLabel(code: string): string {
  return opsPlatformShort(code) || normalizeOpsPlatform(code) || code;
}

/**
 * 查本行违规提示。先精确平台+MID，再按名称/域名找其他平台。
 * 不按跨平台 MID 关联（各联盟数字 MID 会撞号）。
 */
export function lookupViolationHint(
  index: ViolationMatchIndex,
  input: { platformCode: string; mid: string; name: string; merchantUrl?: string },
): ViolationHint | null {
  const platform = normalizeOpsPlatform(input.platformCode);
  const mid = (input.mid || '').trim();
  const exact = platform && mid ? index.byExact.get(`${platform}:${mid}`) : undefined;
  if (exact) {
    return {
      kind: 'exact',
      note: exact.note?.trim() || '该商家在违规名单中，领取前请确认',
      platforms: [platformLabel(exact.platformCode)],
    };
  }

  const related = new Map<string, ViolationMatchItem>();
  const collect = (items: ViolationMatchItem[] | undefined) => {
    for (const item of items || []) {
      const code = normalizeOpsPlatform(item.platformCode);
      if (!code || code === platform) continue;
      if (!related.has(code)) related.set(code, item);
    }
  };

  collect(index.byName.get(normalizeMerchantMatchKey(input.name)));
  collect(index.bySite.get(merchantSiteBrandKey(input.merchantUrl || '')));

  if (related.size === 0) return null;

  const platforms = [...related.keys()].map(platformLabel);
  const notes = [...related.values()]
    .map((item) => item.note?.trim())
    .filter(Boolean)
    .slice(0, 3);
  const detail = notes.length ? ` ${notes.join('；')}` : '';
  return {
    kind: 'related',
    note: `其他平台（${platforms.join('、')}）已有违规记录，本站也很可能违规。${detail}`.trim(),
    platforms,
  };
}
