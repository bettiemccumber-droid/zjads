import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryForRange,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
} from './network-v2-payment-summary.util';

export type LinkhaitaoPaymentSummaryRow = NetworkV2PaymentSummaryRow;

const LH_SUMMARY_CONFIG = {
  summaryUrl: 'https://api.linkhaitao.com/api/payment_summary',
  source: 'linkhaitao',
  networkLabel: 'LinkHaitao',
};

/**
 * 拉取 LinkHaitao Payment Summary（若站点开通；失败由调用方回退 Detail）。
 * @see https://www.linkhaitao.com/apis-v2/ （与 UI 系 payment_summary 同构）
 */
export async function fetchLinkhaitaoPaymentSummary(
  token: string,
  rangeBegin: string,
  rangeEnd: string,
): Promise<LinkhaitaoPaymentSummaryRow[]> {
  return fetchNetworkV2PaymentSummaryForRange(LH_SUMMARY_CONFIG, token, rangeBegin, rangeEnd);
}

export const aggregateLinkhaitaoPaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

export const splitLinkhaitaoSummaryForPayout = splitNetworkV2SummaryForPayout;
