import type { CommissionHalf } from './settlement-commission-persist.util';

function halfSum(half: CommissionHalf): number {
  return half.usdH1 + half.usdH2;
}

/**
 * 打款读取成功后落库。
 * 应收按在途结果写入，含 0，用来换掉此前误写成订单账面的数。
 * 实收仅在大于 0 时写入，避免把手工实收盖成 0。
 */
export function stashPaymentSyncHalves(
  receivableBatch: Record<string, CommissionHalf>,
  actualBatch: Record<string, CommissionHalf>,
  accountKey: string,
  receivable: CommissionHalf,
  actual: CommissionHalf,
): void {
  receivableBatch[accountKey] = {
    usdH1: receivable.usdH1,
    usdH2: receivable.usdH2,
  };
  if (halfSum(actual) > 0) {
    actualBatch[accountKey] = {
      usdH1: actual.usdH1,
      usdH2: actual.usdH2,
    };
  }
}

/**
 * 有打款行但本月在途和已付都是 0 时的提示。应收会按 0 落库。
 */
export function zeroAggregateHint(month: string, apiRowCount: number): string | undefined {
  if (apiRowCount <= 0) {
    return `${month} 打款 API 返回 0 行，应收按 0 写入（该月没有在途）`;
  }
  return `${apiRowCount} 条打款未计入 ${month}（Request/Paid 日期或状态与后台不一致），应收按 0 写入`;
}

/**
 * LinkBux Payment Details 专用提示（无 Request Date 字段）
 */
export function linkbuxZeroAggregateHint(
  month: string,
  fetchedRowCount: number,
  commissionRowCount: number,
): string {
  if (fetchedRowCount <= 0) {
    return `${month} LinkBux 打款 API 无返回行，应收按 0 写入（核对 Token 或该月是否有 Pending）`;
  }
  if (commissionRowCount > 0) {
    return `${month} 在途/已付为 0：明细 ${commissionRowCount} 行不在该月；若后台有 Pending，请核对付款历史是否返回当月 payment_id。应收已按 0 写入`;
  }
  return `${month} 在途/已付为 0（拉取 ${fetchedRowCount} 条多为历史付款，未匹配当月 Pending 或 paid_date），应收已按 0 写入`;
}
