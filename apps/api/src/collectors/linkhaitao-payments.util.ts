import axios from 'axios';
import { parseNetworkV2Ymd } from './network-v2-payment-details.util';
import {
  aggregateNetworkV2PaymentSummaryForSettlement,
  fetchNetworkV2PaymentSummaryByPaymentId,
  fetchNetworkV2PaymentSummaryForRange,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
} from './network-v2-payment-summary.util';
import { LH_API_BASE } from './linkhaitao-api.util';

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

/**
 * 已有提现单号、还没有付款日时，按 paymentId 查这一笔。
 * @see https://www.linkhaitao.com/apis-v2/payment_summary_api
 */
export async function fetchLinkhaitaoPaymentSummaryByPaymentId(
  token: string,
  paymentId: string,
): Promise<LinkhaitaoPaymentSummaryRow[]> {
  return fetchNetworkV2PaymentSummaryByPaymentId(LH_SUMMARY_CONFIG, token, paymentId);
}

export const aggregateLinkhaitaoPaymentSummaryForSettlement =
  aggregateNetworkV2PaymentSummaryForSettlement;

export const splitLinkhaitaoSummaryForPayout = splitNetworkV2SummaryForPayout;

/** 提现清单里的一笔。paid_status 为成功提现时已到账。 */
export interface LinkhaitaoWithdrawalRow {
  withdrawal_id?: string | number;
  created_date?: string | null;
  payment_date?: string | null;
  paid_status?: string | null;
  total?: string | number | null;
}

/**
 * 有付款日，或状态是成功提现 / Paid，算已支付。
 * To be Paid 含有 paid 这个词，不能按「包含 paid」判断。
 */
export function isLinkhaitaoWithdrawalPaid(row: LinkhaitaoWithdrawalRow): boolean {
  if (parseNetworkV2Ymd(row.payment_date)) return true;
  const status = String(row.paid_status ?? '').trim().toLowerCase();
  return status.includes('成功') || status === 'paid' || status.includes('success') || status === 'completed';
}

/**
 * 提现清单里还没到账的一行。已支付返回 null。
 */
export function linkhaitaoOpenWithdrawalLine(row: LinkhaitaoWithdrawalRow): {
  paymentId: string;
  paidDate: null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
} | null {
  if (isLinkhaitaoWithdrawalPaid(row)) return null;
  const paymentId = String(row.withdrawal_id ?? '').trim();
  if (!/^\d+$/.test(paymentId) || paymentId === '0') return null;
  const amountUsd = Number(String(row.total ?? '').replace(/,/g, ''));
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;
  return {
    paymentId,
    paidDate: null,
    requestDate: parseNetworkV2Ymd(row.created_date),
    amountUsd: Math.round(amountUsd * 100) / 100,
    status: String(row.paid_status ?? '').trim() || 'To be Paid',
    type: '—',
  };
}

/**
 * 提现清单。payment_begin / payment_end 是支付日期，未传会 1003。
 * @see https://www.linkhaitao.com/api.php?mod=linkpayment&op=payment2
 */
export async function fetchLinkhaitaoWithdrawals(
  token: string,
  paymentBegin: string,
  paymentEnd: string,
): Promise<LinkhaitaoWithdrawalRow[]> {
  const all: LinkhaitaoWithdrawalRow[] = [];
  let page = 1;
  while (page <= 20) {
    const { data } = await axios.get(LH_API_BASE, {
      params: {
        mod: 'linkpayment',
        op: 'payment2',
        token: token.trim(),
        type: 'json',
        payment_begin: paymentBegin,
        payment_end: paymentEnd,
        page,
        per_page: 2000,
      },
      timeout: 120000,
      validateStatus: () => true,
    });
    const root = data as Record<string, unknown>;
    const code = (root.status as Record<string, unknown> | undefined)?.code ?? root.code;
    if (code !== 0 && code !== '0') {
      const msg = String(
        (root.status as Record<string, unknown> | undefined)?.msg ?? root.msg ?? root.message ?? 'LinkHaitao 提现清单错误',
      );
      throw new Error(`${msg} (code=${String(code)})`);
    }
    const payload = (root.data as Record<string, unknown> | undefined) ?? root;
    const list = Array.isArray(payload.list) ? (payload.list as LinkhaitaoWithdrawalRow[]) : [];
    all.push(...list);
    if (list.length < 2000) break;
    page += 1;
  }
  return all;
}
