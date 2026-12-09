/**
 * 广告日花费来源：google_ads_api 优先于 sheet，避免两边并存时广告费双计。
 * Sheet 常带 `123-456-7890`，API 为纯数字，比较时统一去非数字。
 */

function dateKey(date: Date | string): string {
  if (typeof date === 'string') {
    return date.slice(0, 10);
  }
  return date.toISOString().slice(0, 10);
}

/** Google 客户号去横杠，便于 Sheet / API 对齐 */
export function normalizeGoogleCustomerId(customerId: string): string {
  return (customerId || '').replace(/\D/g, '');
}

/**
 * 同一 Google 子账号只保留一条。
 * `6796746178` 与 `679-674-6178` 视为同一个号，保留首次出现的写法。
 */
export function uniqueGoogleCustomerIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const value = (raw || '').trim();
    if (!value) continue;
    const key = normalizeGoogleCustomerId(value) || value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * 列表里是否已有这个 Google 子账号（忽略横杠）。
 */
export function listHasGoogleCustomerId(ids: readonly string[], customerId: string): boolean {
  const key = normalizeGoogleCustomerId(customerId) || customerId.trim();
  if (!key) return false;
  return ids.some((id) => (normalizeGoogleCustomerId(id) || id.trim()) === key);
}

/**
 * 查询时同时匹配纯数字与 xxx-xxx-xxxx，避免漏掉另一写法。
 */
export function expandGoogleCustomerIdVariants(ids: string[]): string[] {
  const out = new Set<string>();
  for (const raw of ids) {
    const digits = normalizeGoogleCustomerId(raw);
    if (!digits) continue;
    out.add(digits);
    if (digits.length === 10) {
      out.add(`${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`);
    }
  }
  return [...out];
}

/**
 * 同一天、同一 Google 子账号若已有 API 行，则丢掉 Sheet 行
 *（customerId 横杠差异或 campaignId 不一致时都会叠成双倍花费）。
 */
export function preferGoogleAdsApiDailyRows<
  T extends { date: Date | string; customerId: string; source?: string | null },
>(rows: T[]): T[] {
  const apiKeys = new Set<string>();
  for (const row of rows) {
    if ((row.source || '') === 'google_ads_api') {
      const cid = normalizeGoogleCustomerId(row.customerId);
      if (!cid) continue;
      apiKeys.add(`${dateKey(row.date)}|${cid}`);
    }
  }
  if (!apiKeys.size) return rows;
  return rows.filter((row) => {
    const source = (row.source || 'sheet').trim() || 'sheet';
    if (source === 'google_ads_api') return true;
    if (source !== 'sheet') return true;
    const cid = normalizeGoogleCustomerId(row.customerId);
    if (!cid) return true;
    return !apiKeys.has(`${dateKey(row.date)}|${cid}`);
  });
}
