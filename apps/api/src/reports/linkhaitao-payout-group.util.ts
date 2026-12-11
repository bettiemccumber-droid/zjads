/**
 * LinkHaitao 打款按员工和联盟序号合并。
 * 同一个序号下的多个内容站共用一个提现钱包。
 */
export interface LinkhaitaoPayoutAccount {
  id: number;
  ownerUserId: number;
  displayName: string;
  affiliateAlias: string;
}

export interface LinkhaitaoPayoutGroup<T extends LinkhaitaoPayoutAccount> {
  alias: string;
  primary: T;
  members: T[];
}

/**
 * 同一员工、同一联盟序号合成一组。没有序号的账号各自单独成组。
 * @param accounts 当前范围内的 LinkHaitao 渠道账号
 */
export function groupLinkhaitaoPayoutAccounts<T extends LinkhaitaoPayoutAccount>(
  accounts: T[],
): LinkhaitaoPayoutGroup<T>[] {
  const groups = new Map<string, LinkhaitaoPayoutGroup<T>>();
  for (const account of [...accounts].sort((a, b) => a.id - b.id)) {
    const alias = account.affiliateAlias.trim().toLowerCase();
    const key = alias ? `${account.ownerUserId}|${alias}` : `id:${account.id}`;
    const existing = groups.get(key);
    if (existing) {
      existing.members.push(account);
      continue;
    }
    groups.set(key, { alias, primary: account, members: [account] });
  }
  return [...groups.values()];
}

/**
 * 卡片标题。同名只写一次，不同内容站用斜杠隔开。
 * @param members 同一钱包里的渠道账号
 */
export function linkhaitaoPayoutTitle(members: Array<{ displayName: string }>): string {
  const names = [...new Set(members.map((member) => member.displayName.trim()).filter(Boolean))];
  return names.join(' / ');
}

/**
 * 同一钱包留下信息更全的那份缓存。登录与否不参与比较。
 * @param snapshots 这些渠道账号各自的打款缓存
 */
export function pickRicherLinkhaitaoSnapshot<
  T extends {
    channelAccountId: number;
    paymentInProgressUsd: unknown;
    availableToWithdrawUsd: unknown;
    paidInWindowUsd: unknown;
    paymentsJson: unknown;
  },
>(snapshots: T[]): T | null {
  if (!snapshots.length) return null;
  const score = (row: T) => {
    const payments = Array.isArray(row.paymentsJson) ? row.paymentsJson.length : 0;
    const inProgress = finite(row.paymentInProgressUsd);
    const available = row.availableToWithdrawUsd == null ? 0 : finite(row.availableToWithdrawUsd);
    const paid = finite(row.paidInWindowUsd);
    return payments * 1_000_000_000 + inProgress * 1_000_000 + available * 1_000 + paid;
  };
  return [...snapshots].sort(
    (a, b) => score(b) - score(a) || a.channelAccountId - b.channelAccountId,
  )[0];
}

/**
 * @param value 金额字段，缓存里可能是 Decimal
 */
function finite(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}
