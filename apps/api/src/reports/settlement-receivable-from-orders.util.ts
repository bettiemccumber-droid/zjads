/**
 * 结算应收兜底：按下单日归入结算月上下半月（与账期同月）。
 * 只计已通过（approved）且尚未支付的佣金，不含待确认、不含拒付。
 * 仅在打款在途读失败时使用，成功读到 0 不走这里。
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
 * 将订单汇总为各渠道账号的应收上下半月（USD）。
 * 归月/上下半月按 orderDate，避免确认日跨月导致账期有数、应收全 0。
 */
export function aggregateReceivableHalvesFromOrders(
  orders: OrderForReceivableBucket[],
  month: string,
): Record<string, CommissionHalf> {
  const out = new Map<string, CommissionHalf>();
  if (!/^\d{4}-\d{2}$/.test(month)) return {};

  for (const o of orders) {
    const ymd = o.orderDate.toISOString().slice(0, 10);
    if (!ymd.startsWith(`${month}-`)) continue;

    const buckets = resolveOrderCommissionBuckets(o);
    const amount = roundMoney(buckets.approved);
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
