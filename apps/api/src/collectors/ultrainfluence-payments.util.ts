import type { NetworkV2PaymentHalfTotals } from './network-v2-payment-details.util';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryForRange,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
  type NetworkV2PayoutPaymentLine,
} from './network-v2-payment-summary.util';

export type UltrainfluencePaymentSummaryRow = NetworkV2PaymentSummaryRow;
export type UltrainfluencePaymentHalfTotals = NetworkV2PaymentHalfTotals;
export type UltrainfluencePayoutPaymentLine = NetworkV2PayoutPaymentLine;

const UI_SUMMARY_CONFIG = {
  summaryUrl: 'https://api.ultrainfluence.com/api/payment_summary',
  source: 'ultrainfluence',
  networkLabel: 'UltraInfluence',
};

/**
 * 拉取 UltraInfluence Payment Summary
 * @see https://app.ultrainfluence.com/tools/apis/payment_summary_api/55
 */
export async function fetchUltrainfluencePaymentSummary(
  token: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<UltrainfluencePaymentSummaryRow[]> {
  return fetchNetworkV2PaymentSummaryForRange(UI_SUMMARY_CONFIG, token, rangeBegin, rangeEnd);
}

export const aggregateUltrainfluencePaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

/** @see splitNetworkV2SummaryForPayout */
export const splitUltrainfluenceSummaryForPayout = splitNetworkV2SummaryForPayout;
