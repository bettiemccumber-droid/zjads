import {
  parseNetworkV2Ymd,
  type NetworkV2PaymentHalfTotals,
} from './network-v2-payment-details.util';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryByPaymentId,
  fetchNetworkV2PaymentSummaryForRange,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
  type NetworkV2PayoutPaymentLine,
} from './network-v2-payment-summary.util';

export type PartnermaticPaymentSummaryRow = NetworkV2PaymentSummaryRow;
export type PartnermaticPaymentHalfTotals = NetworkV2PaymentHalfTotals;
export type PartnermaticPayoutPaymentLine = NetworkV2PayoutPaymentLine;

const PM_SUMMARY_CONFIG = {
  summaryUrl: 'https://api.partnermatic.com/api/payment_summary',
  source: 'partnermatic',
  networkLabel: 'Partnermatic',
};

/**
 * 拉取 Partnermatic Payment Summary
 * @see https://app.partnermatic.com/tools/apis/payment_summary_api/5
 */
export async function fetchPartnermaticPaymentSummary(
  token: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<PartnermaticPaymentSummaryRow[]> {
  return fetchNetworkV2PaymentSummaryForRange(PM_SUMMARY_CONFIG, token, rangeBegin, rangeEnd);
}

/**
 * 已有提现单号、还没有付款日时，按 paymentId 查这一笔。
 * @see https://app.partnermatic.com/tools/apis/payment_summary_api/5
 */
export async function fetchPartnermaticPaymentSummaryByPaymentId(
  token: string,
  paymentId: string,
): Promise<PartnermaticPaymentSummaryRow[]> {
  return fetchNetworkV2PaymentSummaryByPaymentId(PM_SUMMARY_CONFIG, token, paymentId);
}

export const aggregatePartnermaticPaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

/** @see splitNetworkV2SummaryForPayout */
export const splitPartnermaticSummaryForPayout = splitNetworkV2SummaryForPayout;

/** Transaction API 里和支付状态有关的字段 */
export interface PartnermaticTransactionPaidFields {
  status?: string | null;
  paid_status?: string | number | null;
  paid_date?: string | null;
  settlement_date?: string | null;
  sale_comm?: string | number | null;
}

/**
 * 已通过、已有结算日、paid_status 仍为 0 且没有 paid_date 的订单佣金。
 * Pending、Rejected、已标记支付的订单不计入。
 */
export function sumPartnermaticSettledUnpaidCommission(
  rows: PartnermaticTransactionPaidFields[],
): number {
  let sum = 0;
  for (const row of rows) {
    if (String(row.status ?? '').trim().toLowerCase() !== 'approved') continue;
    if (String(row.paid_status ?? '').trim() !== '0') continue;
    if (parseNetworkV2Ymd(row.paid_date)) continue;
    if (!parseNetworkV2Ymd(row.settlement_date)) continue;
    const comm = Number(String(row.sale_comm ?? '').replace(/,/g, ''));
    if (!Number.isFinite(comm) || comm <= 0) continue;
    sum += comm;
  }
  return Math.round(sum * 100) / 100;
}
