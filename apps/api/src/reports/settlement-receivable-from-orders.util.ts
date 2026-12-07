/**
 * 结算应收兜底：按订单确认日（无则下单日）归入结算月上下半月。
 * 与年度报表「应收按 confirmDate」对齐；仅在打款 API/缓存无应收时使用。
 */

import { resolveOrderCommissionBuckets } from '../common/order-commission-buckets.util';
import type { CommissionHalf } from './settlement-commission-persist.util';
import { roundMoney } from './settlement-monthly.util';

export type OrderForReceivableBucket = {
  channelAccountId: number;
  commission: unknown;
  orderDate: Date;
  confirmDate: Date | null;
  normalizedStatus: Parameters<typeof resolveOrderCommissionBuckets>[0]['normalizedStatus'];
  rawPayload?: unknown;
};

/**
 * 将订单汇总为各渠道账号的应收上下半月（USD）
 */
export function aggregateReceivableHalvesFromOrders(
  orders: OrderForReceivableBucket[],
  month: string,
): Record<string, CommissionHalf> {
  const out = new Map<string, CommissionHalf>();
  if (!/^\d{4}-\d{2}$/.test(month)) return {};

  for (const o of orders) {
    const bucketDate = o.confirmDate ?? o.orderDate;
    const ymd = bucketDate.toISOString().slice(0, 10);
    if (!ymd.startsWith(`${month}-`)) continue;

    const buckets = resolveOrderCommissionBuckets(o);
    const amount = roundMoney(buckets.approved + buckets.pending);
    if (amount <= 0) continue;

    const day = Number(ymd.slice(8, 10));
    const key = String(o.channelAccountId);
    const half = out.get(key) ?? { usdH1: 0, usdH2: 0 };
    if (day <= 15) half.usdH1 = roundMoney(half.usdH1 + amount);
    else half.usdH2 = roundMoney(half.usdH2 + amount);
    out.set(key, half);
  }

  return Object.fromEntries(out.entries());
}
