import type { NetworkV2PaymentHalfTotals } from './network-v2-payment-details.util';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryForRange,
  isNetworkV2SummaryActualStatus,
  isNetworkV2SummaryReceivableStatus,
  parseNetworkV2SummaryAmount,
  parseNetworkV2SummaryPaidDate,
  parseNetworkV2SummaryRequestDate,
  type NetworkV2PaymentSummaryRow,
} from './network-v2-payment-summary.util';

export type PartnermaticPaymentSummaryRow = NetworkV2PaymentSummaryRow;
export type PartnermaticPaymentHalfTotals = NetworkV2PaymentHalfTotals;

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

/** 佣金打款页：Summary 行 → 列表字段 */
export interface PartnermaticPayoutPaymentLine {
  paymentId: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

/**
 * 将 Payment Summary 拆成已付列表 + 在途合计（对齐后台 Payments）。
 */
export function splitPartnermaticSummaryForPayout(rows: PartnermaticPaymentSummaryRow[]): {
  payments: PartnermaticPayoutPaymentLine[];
  paymentInProgressUsd: number;
  paidTotalUsd: number;
} {
  const payments: PartnermaticPayoutPaymentLine[] = [];
  let paymentInProgressUsd = 0;

  for (const row of rows) {
    const amount = parseNetworkV2SummaryAmount(row);
    if (amount <= 0) continue;
    const status = String(row.status ?? '').trim();

    if (isNetworkV2SummaryReceivableStatus(status)) {
      paymentInProgressUsd += amount;
      continue;
    }
    if (!isNetworkV2SummaryActualStatus(status)) continue;

    payments.push({
      paymentId: row.payment_id != null ? String(row.payment_id) : '',
      paidDate: parseNetworkV2SummaryPaidDate(row),
      requestDate: parseNetworkV2SummaryRequestDate(row),
      amountUsd: Math.round(amount * 100) / 100,
      status: status || 'Paid',
      type: '—',
    });
  }

  payments.sort((a, b) =>
    String(b.paidDate || b.requestDate || '').localeCompare(
      String(a.paidDate || a.requestDate || ''),
    ),
  );

  const paidTotalUsd = Math.round(payments.reduce((s, p) => s + p.amountUsd, 0) * 100) / 100;
  return {
    payments,
    paymentInProgressUsd: Math.round(paymentInProgressUsd * 100) / 100,
    paidTotalUsd,
  };
}
