import type { NetworkV2PaymentHalfTotals } from './network-v2-payment-details.util';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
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

export const aggregatePartnermaticPaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

/** @see splitNetworkV2SummaryForPayout */
export const splitPartnermaticSummaryForPayout = splitNetworkV2SummaryForPayout;
