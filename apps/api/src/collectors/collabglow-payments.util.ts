import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryForRange,
  splitNetworkV2SummaryForPayout,
} from './network-v2-payment-summary.util';

const CG_SUMMARY_CONFIG = {
  summaryUrl: 'https://api.collabglow.com/api/payment_summary',
  source: 'collabglow',
  networkLabel: 'CollabGlow',
};

/**
 * 拉取 CollabGlow Payment Summary
 */
export const fetchCollabglowPaymentSummary = (
  token: string,
  rangeBegin: string,
  rangeEnd: string,
) => fetchNetworkV2PaymentSummaryForRange(CG_SUMMARY_CONFIG, token, rangeBegin, rangeEnd);

export const aggregateCollabglowPaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

export const splitCollabglowSummaryForPayout = splitNetworkV2SummaryForPayout;
