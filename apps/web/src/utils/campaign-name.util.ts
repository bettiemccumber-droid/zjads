export interface ParsedCampaignName {
  affiliateAlias: string;
  merchantId: string;
  merchantSlug: string;
  /** 系列名第三段原文，保留大小写 */
  merchantName: string;
  /** 系列名第四段国家；识别不到则为空 */
  countryCode: string;
}

/**
 * 解析广告系列名：编号-联盟序号-商家名-国家-日期-商家ID
 * @example `126-fs5-Splits59-us-0915-8011738` → fs5 / Splits59 / US / 8011738
 */
export function parseCampaignName(name: string): ParsedCampaignName {
  const empty: ParsedCampaignName = {
    affiliateAlias: '',
    merchantId: '',
    merchantSlug: '',
    merchantName: '',
    countryCode: '',
  };
  const parts = name.split('-').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) {
    return empty;
  }

  const affiliateAlias = parts[1].toLowerCase();
  const merchantName = parts.length >= 3 ? parts[2] : '';
  const merchantSlug = merchantName.toLowerCase();
  const countryCode =
    parts.length >= 4 && /^[A-Za-z]{2}$/.test(parts[3]) ? parts[3].toUpperCase() : '';
  let merchantId = '';
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const segment = parts[i];
    if (/^\d{4,}$/.test(segment)) {
      merchantId = segment;
      break;
    }
  }

  return { affiliateAlias, merchantId, merchantSlug, merchantName, countryCode };
}

/**
 * 联盟序号前缀 → 系统 platformCode（与后端一致）
 */
export function platformCodeFromAlias(alias: string): string {
  const prefix = (alias || '').toLowerCase();
  if (prefix.startsWith('lh')) return 'linkhaitao';
  if (prefix.startsWith('pm')) return 'partnermatic';
  if (prefix.startsWith('lb')) return 'linkbux';
  if (prefix.startsWith('rw')) return 'rewardoo';
  if (prefix.startsWith('ui')) return 'ultrainfluence';
  if (prefix.startsWith('cg')) return 'collabglow';
  if (prefix.startsWith('fs')) return 'famesta';
  if (prefix.startsWith('bsh') || prefix.startsWith('bsp')) return 'brandsparkhub';
  return '';
}

/**
 * 从广告系列联盟序号推断平台名（与后端 campaign-name.util 一致）
 */
export function inferPlatformNameFromAlias(alias: string): string {
  const a = (alias || '').toLowerCase();
  if (a.startsWith('lh')) return 'LinkHaitao';
  if (a.startsWith('pm')) return 'PartnerMatic';
  if (a.startsWith('lb')) return 'LinkBux';
  if (a.startsWith('rw')) return 'Rewardoo';
  if (a.startsWith('ui')) return 'UltraInfluence';
  if (a.startsWith('cg')) return 'CollabGlow';
  if (a.startsWith('fs')) return 'Famesta';
  if (a.startsWith('bsh') || a.startsWith('bsp')) return 'Brandsparkhub';
  return '';
}

/**
 * 从广告系列行推断平台（优先 affiliateAlias，否则从系列名第二段解析）
 */
export function inferPlatformNameForCampaignRow(
  affiliateAlias: string,
  campaignName?: string,
): string {
  const fromField = inferPlatformNameFromAlias(affiliateAlias);
  if (fromField) return fromField;
  const parsed = parseCampaignName(campaignName ?? '');
  return inferPlatformNameFromAlias(parsed.affiliateAlias);
}
