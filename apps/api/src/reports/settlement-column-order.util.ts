/** 竞品常见联盟序号列顺序（未出现的 alias 排在后面按字母序） */
const DEFAULT_ALIAS_ORDER = ['rw1', 'rw2', 'lh', 'cg', 'lb1', 'lb2', 'pm'];

/**
 * 解析环境变量 SETTLEMENT_ALIAS_ORDER（逗号分隔）或使用默认顺序
 */
export function resolveSettlementAliasOrder(): string[] {
  const raw = process.env.SETTLEMENT_ALIAS_ORDER?.trim();
  if (!raw) return DEFAULT_ALIAS_ORDER;
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 按竞品列序排序 matrix 列
 */
export function sortSettlementColumns<T extends { key: string; affiliateAlias: string }>(
  columns: T[],
): T[] {
  const order = resolveSettlementAliasOrder();
  const rank = (alias: string) => {
    const i = order.indexOf(alias.toLowerCase());
    return i >= 0 ? i : order.length + 1;
  };
  return [...columns].sort((a, b) => {
    const ra = rank(a.affiliateAlias);
    const rb = rank(b.affiliateAlias);
    if (ra !== rb) return ra - rb;
    return a.key.localeCompare(b.key);
  });
}

export interface SettlementAccountColumnSource {
  id: number;
  ownerUserId: number;
  platformCode: string;
  platformName: string;
  displayName: string;
  affiliateAlias: string;
  ownerUsername: string;
}

export interface SettlementAccountColumnGroup {
  /** 这一列落在 id 最小的那个 channel 上 */
  key: string;
  memberIds: number[];
  /** 账号名（渠道别名），例如 ajiusblogs（rw5） */
  label: string;
  /** 平台名，放在账号名下面 */
  accountHint: string;
  affiliateAlias: string;
  platformCode: string;
  platformName: string;
  ownerUserId: number;
  ownerUsername: string;
}

/**
 * 报表账号列标题。别名保持原样小写，括号用全角。
 * 同一账号有多个别名时用斜杠隔开。
 */
export function settlementAccountTitle(displayName: string, aliases: string[]): string {
  const name = displayName.trim();
  const order = resolveSettlementAliasOrder();
  const shown = [...new Set(
    aliases.map((alias) => alias.trim().toLowerCase()).filter((alias) => alias && alias !== 'default'),
  )].sort((a, b) => {
    const ra = order.indexOf(a);
    const rb = order.indexOf(b);
    const va = ra >= 0 ? ra : order.length;
    const vb = rb >= 0 ? rb : order.length;
    if (va !== vb) return va - vb;
    return a.localeCompare(b);
  });
  const aliasText = shown.join(' / ');
  if (name && aliasText) return `${name}（${aliasText}）`;
  return name || aliasText || '未命名';
}

/**
 * 同一员工、同一平台、同一账号名的多个 channel 合成一列。
 * 没有账号名的 channel 各自单独成列。
 */
export function groupSettlementAccountColumns(
  accounts: SettlementAccountColumnSource[],
): SettlementAccountColumnGroup[] {
  const buckets = new Map<string, SettlementAccountColumnSource[]>();
  for (const account of [...accounts].sort((a, b) => a.id - b.id)) {
    const name = account.displayName.trim().toLowerCase();
    const bucketKey = name
      ? `${account.ownerUserId}|${account.platformCode.trim().toLowerCase()}|${name}`
      : `id:${account.id}`;
    const list = buckets.get(bucketKey);
    if (list) list.push(account);
    else buckets.set(bucketKey, [account]);
  }

  return [...buckets.values()].map((members) => {
    const primary = members[0];
    const aliases = members.map((member) => member.affiliateAlias);
    const title = settlementAccountTitle(primary.displayName, aliases);
    const alias = (primary.affiliateAlias || 'default').trim().toLowerCase() || 'default';
    return {
      key: String(primary.id),
      memberIds: members.map((member) => member.id),
      label: title,
      accountHint: primary.platformName,
      affiliateAlias: alias,
      platformCode: primary.platformCode,
      platformName: primary.platformName,
      ownerUserId: primary.ownerUserId,
      ownerUsername: primary.ownerUsername,
    };
  });
}

/**
 * 结算矩阵列头展示（同 alias 多账号时 RW1/RW2 或 alias2）
 */
export function settlementColumnDisplayLabel(
  affiliateAlias: string,
  platformCode: string,
  duplicateIndex: number,
  duplicateCount: number,
): string {
  const alias = (affiliateAlias || 'default').toLowerCase();
  if (duplicateCount <= 1) {
    const order = resolveSettlementAliasOrder();
    const hit = order.find((o) => o === alias);
    if (hit) return hit.toUpperCase();
    return alias.toUpperCase().slice(0, 4);
  }
  if (platformCode === 'rewardoo') {
    return `RW${duplicateIndex + 1}`;
  }
  return `${alias.toUpperCase()}${duplicateIndex + 1}`;
}
