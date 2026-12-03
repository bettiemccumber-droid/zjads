import { BadRequestException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import axios from 'axios';
import { LB_API, LB_API2 } from '../collectors/linkbux-api.util';
import {
  extractLinkbuxPaymentSummaryCards,
  fetchLinkbuxPayments,
  isLinkbuxPaidStatus,
  linkbuxIsPendingPaymentStatus,
  parseLinkbuxPaymentDate,
  type LinkbuxPaymentRow,
} from '../collectors/linkbux-payments.util';
import { resolveOrderCommissionBuckets } from '../common/order-commission-buckets.util';
import { AuthUser, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { monthToDateRange, roundMoney } from './settlement-monthly.util';

export type CommissionPayoutPlatform = 'linkbux';

export interface CommissionPayoutPaymentLine {
  paymentId: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

export interface CommissionPayoutAccountBlock {
  channelAccountId: number;
  displayName: string;
  affiliateAlias: string;
  /** 可提现（时点；API 有则用，否则 null） */
  availableToWithdrawUsd: number | null;
  /** 在途 Payment in progress */
  paymentInProgressUsd: number;
  /** 本月已支付：按 Paid Date 落入所选月 */
  paidInMonthUsd: number;
  /** 拉取窗口内累计已支付（明细合计） */
  paidInWindowUsd: number;
  payments: CommissionPayoutPaymentLine[];
  /** 交易侧对照（按 orderDate 落在所选月） */
  orderSide: {
    bookUsd: number;
    approvedUsd: number;
    pendingUsd: number;
    rejectedUsd: number;
  };
  error?: string;
  note?: string;
}

export interface CommissionPayoutOverview {
  platform: CommissionPayoutPlatform;
  platformName: string;
  month: string;
  startDate: string;
  endDate: string;
  accounts: CommissionPayoutAccountBlock[];
  totals: {
    availableToWithdrawUsd: number | null;
    paymentInProgressUsd: number;
    paidInMonthUsd: number;
    paidInWindowUsd: number;
    bookUsd: number;
    approvedUsd: number;
    pendingUsd: number;
    rejectedUsd: number;
  };
  notes: string[];
}

/**
 * 佣金打款情况：先按平台实现。当前仅 LinkBux。
 * 已结算按 Payment Paid Date 归月；可提现/在途为时点快照。
 */
@Injectable()
export class CommissionPayoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async overview(
    user: AuthUser,
    platform: string,
    month: string,
    queryUserId?: number,
  ): Promise<CommissionPayoutOverview> {
    const code = (platform || '').trim().toLowerCase();
    if (code !== 'linkbux') {
      throw new BadRequestException('目前仅支持 LinkBux，其它平台后续按同样口径接入');
    }
    if (!/^\d{4}-\d{2}$/.test(month.trim())) {
      throw new BadRequestException('month 格式须为 YYYY-MM');
    }

    const { startDate, endDate } = monthToDateRange(month);
    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        ownerUserId: { in: ownerIds },
        isActive: true,
        platform: { code: 'linkbux' },
      },
      orderBy: [{ affiliateAlias: 'asc' }, { id: 'asc' }],
    });

    const blocks: CommissionPayoutAccountBlock[] = [];
    for (const account of accounts) {
      blocks.push(await this.buildLinkbuxAccount(account, month, startDate, endDate));
    }

    const sumFinite = (pick: (b: CommissionPayoutAccountBlock) => number | null) => {
      let sum = 0;
      let any = false;
      for (const b of blocks) {
        const v = pick(b);
        if (v == null || !Number.isFinite(v)) continue;
        sum += v;
        any = true;
      }
      return any ? roundMoney(sum) : null;
    };

    return {
      platform: 'linkbux',
      platformName: 'LinkBux',
      month,
      startDate,
      endDate,
      accounts: blocks,
      totals: {
        availableToWithdrawUsd: sumFinite((b) => b.availableToWithdrawUsd),
        paymentInProgressUsd: roundMoney(
          blocks.reduce((s, b) => s + b.paymentInProgressUsd, 0),
        ),
        paidInMonthUsd: roundMoney(blocks.reduce((s, b) => s + b.paidInMonthUsd, 0)),
        paidInWindowUsd: roundMoney(blocks.reduce((s, b) => s + b.paidInWindowUsd, 0)),
        bookUsd: roundMoney(blocks.reduce((s, b) => s + b.orderSide.bookUsd, 0)),
        approvedUsd: roundMoney(blocks.reduce((s, b) => s + b.orderSide.approvedUsd, 0)),
        pendingUsd: roundMoney(blocks.reduce((s, b) => s + b.orderSide.pendingUsd, 0)),
        rejectedUsd: roundMoney(blocks.reduce((s, b) => s + b.orderSide.rejectedUsd, 0)),
      },
      notes: [
        '已结算（本月已支付）按 Payment 明细 Paid Date 落入所选月。',
        '可提现 / 在途为当前时点，不按月累加。',
        '交易侧账面/pending/拒付按订单 orderDate 落入所选月，便于对照后台 Reports。',
        '其它联盟平台将按同一口径逐个接入。',
      ],
    };
  }

  private async buildLinkbuxAccount(
    account: {
      id: number;
      displayName: string;
      affiliateAlias: string;
      credentialsEnc: string;
      ownerUserId: number;
    },
    month: string,
    startDate: string,
    endDate: string,
  ): Promise<CommissionPayoutAccountBlock> {
    const orderSide = await this.orderSideForAccount(account.id, startDate, endDate);
    try {
      const cred = this.crypto.decrypt<{ apiToken: string }>(account.credentialsEnc);
      const token = cred.apiToken?.trim();
      if (!token) {
        return {
          channelAccountId: account.id,
          displayName: account.displayName,
          affiliateAlias: account.affiliateAlias,
          availableToWithdrawUsd: null,
          paymentInProgressUsd: 0,
          paidInMonthUsd: 0,
          paidInWindowUsd: 0,
          payments: [],
          orderSide,
          error: 'Token 为空',
        };
      }

      const cards = await this.fetchLinkbuxSummaryCards(token);
      let paymentRows: LinkbuxPaymentRow[] = [];
      let fetchNote = '';
      try {
        // 多拉一段历史，避免月初 Paid Date 跨月漏单；列表仍按月过滤
        const windowBegin = shiftDays(startDate, -62);
        paymentRows = await fetchLinkbuxPayments(token, windowBegin, endDate);
      } catch (err) {
        fetchNote = err instanceof Error ? err.message : String(err);
      }

      const payments = paymentRows
        .map((row) => this.toPaymentLine(row))
        .filter((line) => line.amountUsd > 0);

      const paidInMonthUsd = roundMoney(
        payments
          .filter((p) => isLinkbuxPaidStatus(p.status) && p.paidDate?.startsWith(`${month}-`))
          .reduce((s, p) => s + p.amountUsd, 0),
      );
      const paidInWindowUsd = roundMoney(
        payments
          .filter((p) => isLinkbuxPaidStatus(p.status))
          .reduce((s, p) => s + p.amountUsd, 0),
      );
      const pendingFromRows = roundMoney(
        payments
          .filter((p) => linkbuxIsPendingPaymentStatus(p.status))
          .reduce((s, p) => s + p.amountUsd, 0),
      );
      const paymentInProgressUsd =
        cards.paymentInProgressUsd != null && cards.paymentInProgressUsd > 0
          ? roundMoney(cards.paymentInProgressUsd)
          : pendingFromRows;

      const monthPayments = payments
        .filter((p) => {
          if (isLinkbuxPaidStatus(p.status)) {
            return Boolean(p.paidDate?.startsWith(`${month}-`));
          }
          if (linkbuxIsPendingPaymentStatus(p.status)) {
            const d = p.requestDate || p.paidDate;
            return !d || d.startsWith(`${month}-`) || paymentInProgressUsd > 0;
          }
          return false;
        })
        .sort((a, b) => String(b.paidDate || b.requestDate || '').localeCompare(String(a.paidDate || a.requestDate || '')));

      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd:
          cards.availableToWithdrawUsd != null
            ? roundMoney(cards.availableToWithdrawUsd)
            : null,
        paymentInProgressUsd,
        paidInMonthUsd,
        paidInWindowUsd:
          cards.totalCommissionPaidUsd != null && cards.totalCommissionPaidUsd > 0
            ? roundMoney(cards.totalCommissionPaidUsd)
            : paidInWindowUsd,
        payments: monthPayments,
        orderSide,
        note: fetchNote || undefined,
        error: fetchNote && monthPayments.length === 0 ? fetchNote : undefined,
      };
    } catch (err) {
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: null,
        paymentInProgressUsd: 0,
        paidInMonthUsd: 0,
        paidInWindowUsd: 0,
        payments: [],
        orderSide,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private toPaymentLine(row: LinkbuxPaymentRow): CommissionPayoutPaymentLine {
    const amount =
      Number(String(row.amount ?? '').replace(/,/g, '')) ||
      Number(String(row.payment_amount ?? '').replace(/,/g, '')) ||
      Number(String(row.total ?? '').replace(/,/g, '')) ||
      0;
    const paidDate = parseLinkbuxPaymentDate(row, true);
    const requestDate = parseLinkbuxPaymentDate(row, false);
    return {
      paymentId: row.payment_id != null ? String(row.payment_id) : '',
      paidDate,
      requestDate,
      amountUsd: roundMoney(amount),
      status: String(row.status ?? '').trim() || '—',
      type: String(row.type ?? '').trim() || '—',
    };
  }

  /**
   * 尝试从 get_payment 响应读顶部三卡；失败则全 null。
   */
  private async fetchLinkbuxSummaryCards(token: string) {
    const empty = extractLinkbuxPaymentSummaryCards(null);
    for (const base of [LB_API2, LB_API]) {
      try {
        const { data } = await axios.get(base, {
          params: {
            mod: 'payment',
            op: 'get_payment',
            token: token.trim(),
            type: 'json',
          },
          timeout: 60000,
          validateStatus: () => true,
        });
        const cards = extractLinkbuxPaymentSummaryCards(data);
        if (
          cards.availableToWithdrawUsd != null ||
          cards.paymentInProgressUsd != null ||
          cards.totalCommissionPaidUsd != null
        ) {
          return cards;
        }
      } catch {
        /* 下一地址 */
      }
    }
    return empty;
  }

  private async orderSideForAccount(channelAccountId: number, startDate: string, endDate: string) {
    const orders = await this.prisma.affiliateOrder.findMany({
      where: {
        channelAccountId,
        orderDate: {
          gte: new Date(`${startDate}T00:00:00.000Z`),
          lte: new Date(`${endDate}T23:59:59.999Z`),
        },
      },
      select: { commission: true, normalizedStatus: true, rawPayload: true },
    });
    let bookUsd = 0;
    let approvedUsd = 0;
    let pendingUsd = 0;
    let rejectedUsd = 0;
    for (const o of orders) {
      const comm = Number(o.commission);
      if (!Number.isFinite(comm)) continue;
      bookUsd += comm;
      const buckets = resolveOrderCommissionBuckets(o);
      approvedUsd += buckets.approved;
      pendingUsd += buckets.pending;
      rejectedUsd += buckets.rejected;
    }
    return {
      bookUsd: roundMoney(bookUsd),
      approvedUsd: roundMoney(approvedUsd),
      pendingUsd: roundMoney(pendingUsd),
      rejectedUsd: roundMoney(rejectedUsd),
    };
  }

  private async resolveOwnerUserIds(user: AuthUser, queryUserId?: number): Promise<number[]> {
    if (isCompanyWideScope(user, queryUserId)) {
      const employees = await this.prisma.user.findMany({
        where: { isActive: true, role: { not: UserRole.ADMIN } },
        select: { id: true },
      });
      return employees.map((e) => e.id);
    }
    return [resolveOwnerUserId(user, queryUserId)];
  }
}

function shiftDays(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
