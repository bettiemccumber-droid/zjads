import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import axios from 'axios';
import { LB_API, LB_API2 } from '../collectors/linkbux-api.util';
import {
  dedupeLinkbuxMerchantCommissionRows,
  collectLinkbuxOpenPaymentBatches,
  fetchLinkbuxAvailableToWithdraw,
  fetchLinkbuxOpenPaymentBatches,
  fetchLinkbuxMerchantCommissions,
  fetchLinkbuxMerchantCommissionsByPaidDate,
  fetchLinkbuxMerchantCommissionsByPaymentId,
  linkbuxValidationBeginDate,
  type LinkbuxMerchantCommissionRow,
} from '../collectors/linkbux-payment-details.util';
import {
  extractLinkbuxPaymentSummaryCards,
  fetchLinkbuxPayments,
  isLinkbuxPaidStatus,
  linkbuxIsPendingPaymentStatus,
  parseLinkbuxPaymentDate,
  type LinkbuxPaymentRow,
} from '../collectors/linkbux-payments.util';
import {
  fetchRewardooPayments,
  fetchRewardooSummaryBalances,
  inferRewardooAvailableBalance,
  isRewardooActualStatus,
  isRewardooReceivableStatus,
  parseRewardooPaidDate,
  parseRewardooPaymentAmount,
  parseRewardooRequestDate,
  type RewardooPaymentRow,
} from '../collectors/rewardoo-payments.util';
import {
  fetchPartnermaticPaymentSummary,
  fetchPartnermaticPaymentSummaryByPaymentId,
} from '../collectors/partnermatic-payments.util';
import {
  fetchPartnermaticPaymentDetailsByPaymentId,
  fetchPartnermaticPaymentDetailsByValidationDate,
  partnermaticUnpaidWithdrawalIds,
  sumPartnermaticInTransitWithoutWithdrawalId,
} from '../collectors/partnermatic-payment-details.util';
import { fetchUltrainfluencePaymentSummary } from '../collectors/ultrainfluence-payments.util';
import { fetchUltrainfluencePaymentDetailsByValidationDate } from '../collectors/ultrainfluence-payment-details.util';
import { fetchFamestaPaymentSummary } from '../collectors/famesta-payments.util';
import { fetchFamestaPaymentDetailsByValidationDate } from '../collectors/famesta-payment-details.util';
import { fetchCollabglowPaymentSummary } from '../collectors/collabglow-payments.util';
import { fetchCollabglowPaymentDetailsByValidationDate } from '../collectors/collabglow-payment-details.util';
import { fetchBrandsparkhubPaymentSummary } from '../collectors/brandsparkhub-payments.util';
import { fetchBrandsparkhubPaymentDetailsByValidationDate } from '../collectors/brandsparkhub-payment-details.util';
import { fetchLinkhaitaoPaymentSummary, fetchLinkhaitaoPaymentSummaryByPaymentId, fetchLinkhaitaoWithdrawals, linkhaitaoOpenWithdrawalLine } from '../collectors/linkhaitao-payments.util';
import { fetchLinkhaitaoPaymentDetailsByPaymentId, fetchLinkhaitaoPaymentDetailsByValidationDate } from '../collectors/linkhaitao-payment-details.util';
import { collectNetworkV2OpenPaymentBatches } from '../collectors/network-v2-payment-details.util';
import {
  classifyV2UnpaidBalance,
  isNetworkV2SummaryActualStatus,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
} from '../collectors/network-v2-payment-summary.util';
import { AuthUser, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { monthToDateRange, roundMoney } from './settlement-monthly.util';

export type CommissionPayoutPlatform =
  | 'linkbux'
  | 'rewardoo'
  | 'linkhaitao'
  | 'partnermatic'
  | 'ultrainfluence'
  | 'famesta'
  | 'collabglow'
  | 'brandsparkhub';

const PLATFORM_NAMES: Record<CommissionPayoutPlatform, string> = {
  linkbux: 'LinkBux',
  rewardoo: 'Rewardoo',
  linkhaitao: 'LinkHaitao',
  partnermatic: 'PartnerMatic',
  ultrainfluence: 'UltraInfluence',
  famesta: 'Famesta',
  collabglow: 'CollabGlow',
  brandsparkhub: 'Brandsparkhub',
};

/** V2 系：Payment Summary → 打款列表（可提现字段 API 未暴露） */
const V2_SUMMARY_PLATFORMS = new Set<CommissionPayoutPlatform>([
  'linkhaitao',
  'partnermatic',
  'ultrainfluence',
  'famesta',
  'collabglow',
  'brandsparkhub',
]);

/** 全平台同步顺序（与下拉选项一致） */
export const COMMISSION_PAYOUT_PLATFORM_ORDER: CommissionPayoutPlatform[] = [
  'linkbux',
  'rewardoo',
  'linkhaitao',
  'partnermatic',
  'ultrainfluence',
  'famesta',
  'collabglow',
  'brandsparkhub',
];

const SUPPORTED_PAYOUT_PLATFORMS = new Set<string>(COMMISSION_PAYOUT_PLATFORM_ORDER);

/** 全量打款缓存键（对齐 LB Payment Summary：默认不按月切） */
export const COMMISSION_PAYOUT_LATEST_KEY = 'all';

/**
 * 付款日列表不返回这两笔 To be Paid。同步时只按单号补查。
 * 接口一旦返回已付，就不会再算进在途。
 */
const OPEN_WITHDRAWAL_IDS: Record<'partnermatic' | 'linkhaitao', string[]> = {
  partnermatic: ['8267853'],
  linkhaitao: ['8267553'],
};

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
  /** 是否来自本地缓存（未当场打联盟） */
  fromCache: boolean;
  /** 各账号最近同步时间（ISO），无缓存时为空 */
  lastSyncedAt: string | null;
}

export interface CommissionPayoutSyncAllPlatformResult {
  platform: CommissionPayoutPlatform;
  platformName: string;
  ok: boolean;
  accountCount: number;
  paymentCount: number;
  error?: string;
}

export interface CommissionPayoutSyncAllResult {
  platforms: CommissionPayoutSyncAllPlatformResult[];
  okCount: number;
  failCount: number;
  /** 当前选中平台的概览（方便前端刷新展示） */
  current: CommissionPayoutOverview;
}

/**
 * 佣金打款情况：LB / RW + V2 系（LH/PM/UI/FS/CG/BSH）。
 * 已结算按 Payment Paid Date 归月；可提现/在途为时点快照。
 */
@Injectable()
export class CommissionPayoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  /**
   * 打开页面：读全量打款缓存（对齐 LB）；month 仅作 Paid Date 可选筛选。
   */
  async overview(
    user: AuthUser,
    platform: string,
    month: string | undefined,
    queryUserId?: number,
  ): Promise<CommissionPayoutOverview> {
    const { code, filterMonth, startDate, endDate, accounts } = await this.resolveScope(
      user,
      platform,
      month,
      queryUserId,
    );

    const displayAccounts =
      code === 'rewardoo' ? this.collapseRewardooAccountsByToken(accounts) : accounts.map((a) => ({
            primary: a,
            aliases: [a.affiliateAlias].filter(Boolean),
            members: [a],
          }));

    const accountIds = displayAccounts.flatMap((g) => g.members.map((m) => m.id));
    const snapshots =
      accountIds.length === 0
        ? []
        : await this.prisma.commissionPayoutSnapshot.findMany({
            where: {
              platformCode: code,
              month: COMMISSION_PAYOUT_LATEST_KEY,
              channelAccountId: { in: accountIds },
            },
          });
    const snapByAccount = new Map(snapshots.map((s) => [s.channelAccountId, s]));

    const blocks: CommissionPayoutAccountBlock[] = [];
    for (const group of displayAccounts) {
      const snap =
        group.members.map((m) => snapByAccount.get(m.id)).find((s) => s != null) ?? null;
      const displayName =
        code === 'rewardoo'
          ? `Rewardoo 钱包 · ${group.primary.displayName}`
          : group.primary.displayName;
      const affiliateAlias =
        code === 'rewardoo'
          ? group.aliases.length
            ? group.aliases.join(' / ')
            : '账号级提现'
          : group.primary.affiliateAlias;

      if (!snap) {
        blocks.push({
          channelAccountId: group.primary.id,
          displayName,
          affiliateAlias,
          availableToWithdrawUsd: null,
          paymentInProgressUsd: 0,
          paidInMonthUsd: 0,
          paidInWindowUsd: 0,
          payments: [],
          orderSide: emptyOrderSide(),
          note:
            code === 'rewardoo'
              ? 'Rewardoo 提现按账号钱包，不按频道拆分。尚未同步，请点「同步联盟」'
              : '尚未同步打款，请点「同步联盟」',
        });
        continue;
      }
      const allPayments = parsePaymentsJson(snap.paymentsJson);
      const payments = filterMonth
        ? allPayments.filter((p) => p.paidDate?.startsWith(`${filterMonth}-`))
        : allPayments;
      const paidInMonthUsd = filterMonth
        ? roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0))
        : Number(snap.paidInMonthUsd);
      blocks.push({
        channelAccountId: group.primary.id,
        displayName,
        affiliateAlias,
        availableToWithdrawUsd:
          snap.availableToWithdrawUsd == null ? null : Number(snap.availableToWithdrawUsd),
        paymentInProgressUsd: Number(snap.paymentInProgressUsd),
        paidInMonthUsd,
        paidInWindowUsd: Number(snap.paidInWindowUsd),
        payments,
        orderSide: emptyOrderSide(),
        error: snap.lastError || undefined,
      });
    }

    const lastSyncedAt = snapshots.length
      ? snapshots
          .map((s) => s.syncedAt.getTime())
          .reduce((a, b) => Math.max(a, b), 0)
      : null;

    const viewBlocks =
      code === 'rewardoo' ? this.mergeRewardooDuplicateWallets(blocks) : blocks;

    return this.composeOverview(
      code,
      filterMonth || COMMISSION_PAYOUT_LATEST_KEY,
      startDate,
      endDate,
      viewBlocks,
      {
        fromCache: true,
        lastSyncedAt: lastSyncedAt ? new Date(lastSyncedAt).toISOString() : null,
        notes:
          code === 'rewardoo'
            ? [
                'Rewardoo 提现为账号钱包级：频道 Token 不同也可共用同一套打款记录（任一 Token 可拉全量）。',
                '月份为可选筛选，按 Paid Date 过滤列表。',
              ]
            : [
                '默认展示最近同步的全部打款（对齐各联盟 Payment / Payments 列表）。',
                '月份为可选筛选，按 Paid Date 过滤列表。',
              ],
      },
    );
  }

  /**
   * 依次同步全部已支持平台的打款缓存（慢；平台间串行，避免联盟限流叠加）。
   */
  async syncAll(
    user: AuthUser,
    currentPlatform: string,
    month: string | undefined,
    queryUserId?: number,
  ): Promise<CommissionPayoutSyncAllResult> {
    const platforms: CommissionPayoutSyncAllPlatformResult[] = [];

    for (const code of COMMISSION_PAYOUT_PLATFORM_ORDER) {
      try {
        const overview = await this.sync(user, code, month, queryUserId);
        const paymentCount = overview.accounts.reduce((s, a) => s + a.payments.length, 0);
        const accountErrors = overview.accounts.filter((a) => a.error).length;
        platforms.push({
          platform: code,
          platformName: PLATFORM_NAMES[code],
          ok: accountErrors === 0,
          accountCount: overview.accounts.length,
          paymentCount,
          error:
            accountErrors > 0
              ? `${accountErrors}/${overview.accounts.length} 个账号同步异常`
              : undefined,
        });
      } catch (err) {
        platforms.push({
          platform: code,
          platformName: PLATFORM_NAMES[code],
          ok: false,
          accountCount: 0,
          paymentCount: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const currentCode = SUPPORTED_PAYOUT_PLATFORMS.has(
      (currentPlatform || '').trim().toLowerCase(),
    )
      ? (currentPlatform || '').trim().toLowerCase()
      : 'linkbux';
    const current = await this.overview(user, currentCode, month, queryUserId);

    return {
      platforms,
      okCount: platforms.filter((p) => p.ok).length,
      failCount: platforms.filter((p) => !p.ok).length,
      current,
    };
  }

  /**
   * 同步联盟全量打款写入缓存（慢）；与后台 Payment 列表对齐。
   */
  async sync(
    user: AuthUser,
    platform: string,
    month: string | undefined,
    queryUserId?: number,
  ): Promise<CommissionPayoutOverview> {
    const { code, filterMonth, startDate, endDate, accounts } = await this.resolveScope(
      user,
      platform,
      month,
      queryUserId,
    );

    const blocks: CommissionPayoutAccountBlock[] = [];
    const syncedAt = new Date();

    if (code === 'rewardoo') {
      /**
       * RW 频道 Token 可不同，但打款是账号钱包级：任意一个可用 Token 拉到的 Payments
       * 即该钱包全部打款记录。成功一次后复用到全部频道，避免重复打接口与叠卡。
       */
      const groups = this.collapseRewardooAccountsByToken(accounts);
      let walletBlock: CommissionPayoutAccountBlock | null = null;
      let lastFail: CommissionPayoutAccountBlock | null = null;

      for (const group of groups) {
        const attempt = await this.buildRewardooAccountLatest(group.primary);
        if (attempt.error) {
          lastFail = attempt;
          continue;
        }
        /** 任一频道 Token 成功即拿到钱包全量打款，不再试其它频道 */
        walletBlock = attempt;
        break;
      }

      const shared = walletBlock ?? lastFail;
      if (!shared) {
        /* 无账号 */
      } else {
        const allAliases = [
          ...new Set(
            groups
              .flatMap((g) => g.aliases)
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ];
        const primaryName =
          groups.find((g) => g.primary.id === shared.channelAccountId)?.primary.displayName ??
          groups[0]?.primary.displayName ??
          shared.displayName;
        const payments = filterMonth
          ? shared.payments.filter((p) => p.paidDate?.startsWith(`${filterMonth}-`))
          : shared.payments;
        const viewBlock: CommissionPayoutAccountBlock = {
          ...shared,
          displayName: `Rewardoo 钱包 · ${primaryName}`,
          affiliateAlias: allAliases.length ? allAliases.join(' / ') : '账号级提现',
          payments,
          paidInMonthUsd: filterMonth
            ? roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0))
            : shared.paidInMonthUsd,
          orderSide: emptyOrderSide(),
        };
        blocks.push(viewBlock);
        for (const account of accounts) {
          await this.upsertPayoutSnapshot(code, account, shared, syncedAt);
        }
      }
    } else if (V2_SUMMARY_PLATFORMS.has(code)) {
      for (const account of accounts) {
        const block = await this.buildNetworkV2SummaryAccountLatest(code, account);
        const payments = filterMonth
          ? block.payments.filter((p) => p.paidDate?.startsWith(`${filterMonth}-`))
          : block.payments;
        blocks.push({
          ...block,
          payments,
          paidInMonthUsd: filterMonth
            ? roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0))
            : block.paidInMonthUsd,
          orderSide: emptyOrderSide(),
        });
        await this.upsertPayoutSnapshot(code, account, block, syncedAt);
      }
    } else {
      for (const account of accounts) {
        const block = await this.buildLinkbuxAccountLatest(account);
        const payments = filterMonth
          ? block.payments.filter((p) => p.paidDate?.startsWith(`${filterMonth}-`))
          : block.payments;
        blocks.push({
          ...block,
          payments,
          paidInMonthUsd: filterMonth
            ? roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0))
            : block.paidInMonthUsd,
          orderSide: emptyOrderSide(),
        });
        await this.upsertPayoutSnapshot(code, account, block, syncedAt);
      }
    }

    const viewBlocks =
      code === 'rewardoo' ? this.mergeRewardooDuplicateWallets(blocks) : blocks;

    return this.composeOverview(
      code,
      filterMonth || COMMISSION_PAYOUT_LATEST_KEY,
      startDate,
      endDate,
      viewBlocks,
      {
        fromCache: false,
        lastSyncedAt: syncedAt.toISOString(),
        notes:
          code === 'rewardoo'
            ? [
                'Rewardoo 打款按账号钱包：频道 Token 可不同，任一可用 Token 即可拉全量打款并写到全部频道。',
                '之后打开页面将直接读库，无需再等。',
              ]
            : [
                '已从联盟同步全量打款并写入本地缓存。',
                '之后打开页面将直接读库，无需再等。',
              ],
      },
    );
  }

  private async upsertPayoutSnapshot(
    code: CommissionPayoutPlatform,
    account: { id: number; ownerUserId: number },
    block: CommissionPayoutAccountBlock,
    syncedAt: Date,
  ) {
    await this.prisma.commissionPayoutSnapshot.upsert({
      where: {
        channelAccountId_platformCode_month: {
          channelAccountId: account.id,
          platformCode: code,
          month: COMMISSION_PAYOUT_LATEST_KEY,
        },
      },
      create: {
        ownerUserId: account.ownerUserId,
        platformCode: code,
        channelAccountId: account.id,
        month: COMMISSION_PAYOUT_LATEST_KEY,
        availableToWithdrawUsd: block.availableToWithdrawUsd,
        paymentInProgressUsd: block.paymentInProgressUsd,
        paidInMonthUsd: block.paidInMonthUsd,
        paidInWindowUsd: block.paidInWindowUsd,
        paymentsJson: block.payments as unknown as Prisma.InputJsonValue,
        note: (block.note ?? '').slice(0, 1500),
        lastError: (block.error ?? '').slice(0, 500),
        syncedAt,
      },
      update: {
        ownerUserId: account.ownerUserId,
        availableToWithdrawUsd: block.availableToWithdrawUsd,
        paymentInProgressUsd: block.paymentInProgressUsd,
        paidInMonthUsd: block.paidInMonthUsd,
        paidInWindowUsd: block.paidInWindowUsd,
        paymentsJson: block.payments as unknown as Prisma.InputJsonValue,
        note: (block.note ?? '').slice(0, 1500),
        lastError: (block.error ?? '').slice(0, 500),
        syncedAt,
      },
    });
  }

  /**
   * Rewardoo 提现按 API Token（出版社钱包）合并；同 Token 多频道只展示/同步一次。
   */
  private collapseRewardooAccountsByToken(
    accounts: Array<{
      id: number;
      displayName: string;
      affiliateAlias: string;
      credentialsEnc: string;
      ownerUserId: number;
    }>,
  ) {
    const groups = new Map<
      string,
      {
        primary: (typeof accounts)[number];
        aliases: string[];
        members: Array<(typeof accounts)[number]>;
      }
    >();

    for (const account of accounts) {
      let tokenKey = `id:${account.id}`;
      try {
        const cred = this.crypto.decrypt<{ apiToken: string }>(account.credentialsEnc);
        const token = cred.apiToken?.trim();
        if (token) tokenKey = `token:${token}`;
      } catch {
        /* 解密失败则按账号单独成组 */
      }
      const existing = groups.get(tokenKey);
      if (!existing) {
        groups.set(tokenKey, {
          primary: account,
          aliases: account.affiliateAlias ? [account.affiliateAlias] : [],
          members: [account],
        });
        continue;
      }
      existing.members.push(account);
      if (account.affiliateAlias && !existing.aliases.includes(account.affiliateAlias)) {
        existing.aliases.push(account.affiliateAlias);
      }
    }

    return [...groups.values()];
  }

  private async resolveScope(
    user: AuthUser,
    platform: string,
    month: string | undefined,
    queryUserId?: number,
  ) {
    const code = (platform || '').trim().toLowerCase();
    if (!SUPPORTED_PAYOUT_PLATFORMS.has(code)) {
      throw new BadRequestException(
        `目前支持 ${Object.values(PLATFORM_NAMES).join('、')}，其它平台后续接入`,
      );
    }
    const raw = (month || '').trim();
    const filterMonth = /^\d{4}-\d{2}$/.test(raw) ? raw : null;
    const orderMonth = filterMonth || new Date().toISOString().slice(0, 7);
    const { startDate, endDate } = monthToDateRange(orderMonth);
    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        ownerUserId: { in: ownerIds },
        isActive: true,
        platform: { code },
      },
      orderBy: [{ affiliateAlias: 'asc' }, { id: 'asc' }],
    });
    return {
      code: code as CommissionPayoutPlatform,
      filterMonth,
      startDate,
      endDate,
      accounts,
    };
  }

  private composeOverview(
    code: CommissionPayoutPlatform,
    month: string,
    startDate: string,
    endDate: string,
    blocks: CommissionPayoutAccountBlock[],
    meta: { fromCache: boolean; lastSyncedAt: string | null; notes: string[] },
  ): CommissionPayoutOverview {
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
      platform: code,
      platformName: PLATFORM_NAMES[code],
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
      notes: meta.notes,
      fromCache: meta.fromCache,
      lastSyncedAt: meta.lastSyncedAt,
    };
  }

  /**
   * V2 系（PM/UI/LH/FS/CG/BSH）Payment Summary → 打款列表。
   * 在途：列表里未付的提现，以及明细里已有纯数字提现单号、还没有 paid_date 的批次。
   * 没发起提现、没有提现单号的已核准余额记可提现。
   */
  private async buildNetworkV2SummaryAccountLatest(
    code: CommissionPayoutPlatform,
    account: {
      id: number;
      displayName: string;
      affiliateAlias: string;
      credentialsEnc: string;
      ownerUserId: number;
    },
  ): Promise<CommissionPayoutAccountBlock> {
    const today = new Date().toISOString().slice(0, 10);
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
          orderSide: emptyOrderSide(),
          error: 'Token 为空',
        };
      }

      const rangeBegin = shiftDays(today, -400);
      const rows = await this.fetchV2PaymentSummary(code, token, rangeBegin, today);
      const split = splitNetworkV2SummaryForPayout(rows);
      const payments = [...split.payments];
      let paymentInProgressUsd = split.paymentInProgressUsd;
      const paidIds = payments
        .filter((line) => isNetworkV2SummaryActualStatus(line.status))
        .map((line) => line.paymentId);
      let detailRows: Parameters<typeof partnermaticUnpaidWithdrawalIds>[0] = [];
      /**
       * Summary 按付款日过滤时会丢掉还没有 paid_date 的提现。
       * 明细里已经写上提现单号、却还没打款的，补进在途。
       */
      try {
        detailRows = await this.fetchV2ValidationDetails(code, token, rangeBegin, today);
        const openBatches = collectNetworkV2OpenPaymentBatches(detailRows, paidIds, today);
        const seen = new Set(payments.map((line) => line.paymentId).filter(Boolean));
        for (const batch of openBatches) {
          if (seen.has(batch.paymentId)) continue;
          seen.add(batch.paymentId);
          paymentInProgressUsd += batch.amountUsd;
          payments.push({
            paymentId: batch.paymentId,
            paidDate: null,
            requestDate: batch.requestDate || today,
            amountUsd: batch.amountUsd,
            status: 'In Progress',
            type: '—',
          });
        }
        if (code === 'partnermatic') {
          const noWithdrawalId = sumPartnermaticInTransitWithoutWithdrawalId(detailRows);
          if (noWithdrawalId > 0) {
            paymentInProgressUsd += noWithdrawalId;
            payments.push({
              paymentId: '',
              paidDate: null,
              requestDate: today,
              amountUsd: noWithdrawalId,
              status: 'In Progress',
              type: 'No payment id',
            });
          }
          paymentInProgressUsd = await this.refreshOpenWithdrawalsByPaymentId({
            token,
            channelAccountId: account.id,
            platformCode: 'partnermatic',
            detailRows,
            paidIds,
            today,
            payments,
            extraOpenIds: OPEN_WITHDRAWAL_IDS.partnermatic,
            fetchSummaryByPaymentId: fetchPartnermaticPaymentSummaryByPaymentId,
            fetchDetailsByPaymentId: fetchPartnermaticPaymentDetailsByPaymentId,
          });
        }
        paymentInProgressUsd = roundMoney(paymentInProgressUsd);
      } catch {
        /* 明细失败时保留 Summary 里已经拿到的在途 */
      }
      if (code === 'linkhaitao') {
        const listedOpenIds: string[] = [];
        try {
          const withdrawals = await fetchLinkhaitaoWithdrawals(token, rangeBegin, today);
          const have = new Set(payments.map((line) => line.paymentId).filter((id) => id.length > 0));
          for (const row of withdrawals) {
            const open = linkhaitaoOpenWithdrawalLine(row);
            if (!open || have.has(open.paymentId)) continue;
            have.add(open.paymentId);
            listedOpenIds.push(open.paymentId);
            payments.push(open);
          }
        } catch {
          /* 提现清单失败时，仍按已经知道的单号补查 */
        }
        paymentInProgressUsd = await this.refreshOpenWithdrawalsByPaymentId({
          token,
          channelAccountId: account.id,
          platformCode: 'linkhaitao',
          detailRows,
          paidIds,
          today,
          payments,
          extraOpenIds: [...OPEN_WITHDRAWAL_IDS.linkhaitao, ...listedOpenIds],
          fetchSummaryByPaymentId: fetchLinkhaitaoPaymentSummaryByPaymentId,
          fetchDetailsByPaymentId: fetchLinkhaitaoPaymentDetailsByPaymentId,
        });
      }
      const unpaidApproved = await this.resolveApprovedMinusPaidAvailable(
        account.id,
        split.paidTotalUsd,
      );
      const classified = classifyV2UnpaidBalance(paymentInProgressUsd, unpaidApproved);

      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: classified.availableUsd,
        paymentInProgressUsd: classified.inProgressUsd,
        paidInMonthUsd: split.paidTotalUsd,
        paidInWindowUsd: split.paidTotalUsd,
        payments,
        orderSide: emptyOrderSide(),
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
        orderSide: emptyOrderSide(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * 本地已核准佣金合计减去已付打款。没发起提现时这是可提现，不是在途。
   */
  private async resolveApprovedMinusPaidAvailable(
    channelAccountId: number,
    paidTotalUsd: number,
  ): Promise<number> {
    const agg = await this.prisma.affiliateOrder.aggregate({
      where: { channelAccountId, normalizedStatus: 'approved' },
      _sum: { commission: true },
    });
    const approved = Number(agg._sum.commission ?? 0);
    const paid = Number.isFinite(paidTotalUsd) ? paidTotalUsd : 0;
    if (!Number.isFinite(approved)) return 0;
    return roundMoney(Math.max(0, approved - paid));
  }

  /**
   * 在途补查只传 paymentId，不传付款日。
   * 单号来自未付明细、上次缓存，以及 LinkHaitao 提现清单里还没到账的行。
   */
  private async refreshOpenWithdrawalsByPaymentId(input: {
    token: string;
    channelAccountId: number;
    platformCode: 'partnermatic' | 'linkhaitao';
    detailRows: Parameters<typeof partnermaticUnpaidWithdrawalIds>[0];
    paidIds: string[];
    today: string;
    payments: CommissionPayoutPaymentLine[];
    extraOpenIds: string[];
    fetchSummaryByPaymentId: (token: string, paymentId: string) => Promise<NetworkV2PaymentSummaryRow[]>;
    fetchDetailsByPaymentId: (
      token: string,
      paymentId: string,
    ) => Promise<Parameters<typeof partnermaticUnpaidWithdrawalIds>[0]>;
  }): Promise<number> {
    const prior = await this.prisma.commissionPayoutSnapshot.findFirst({
      where: {
        channelAccountId: input.channelAccountId,
        platformCode: input.platformCode,
        month: COMMISSION_PAYOUT_LATEST_KEY,
      },
    });
    const knownOpenIds = [
      ...parsePaymentsJson(prior?.paymentsJson)
        .filter((line) => !isNetworkV2SummaryActualStatus(line.status))
        .map((line) => line.paymentId),
      ...input.extraOpenIds,
    ];
    const ids = partnermaticUnpaidWithdrawalIds(input.detailRows, input.paidIds, knownOpenIds).slice(0, 20);
    for (const id of ids) {
      try {
        const byIdRows = await input.fetchSummaryByPaymentId(input.token, id);
        const byId = splitNetworkV2SummaryForPayout(byIdRows);
        if (byId.payments.length) {
          const replaceIds = new Set(
            byId.payments.map((line) => line.paymentId).filter((paymentId) => paymentId.length > 0),
          );
          for (let i = input.payments.length - 1; i >= 0; i -= 1) {
            if (replaceIds.has(input.payments[i].paymentId)) input.payments.splice(i, 1);
          }
          input.payments.push(...byId.payments);
          continue;
        }
        const detailById = await input.fetchDetailsByPaymentId(input.token, id);
        const open = collectNetworkV2OpenPaymentBatches(detailById, input.paidIds, input.today);
        const batch = open.find((line) => line.paymentId === id);
        if (!batch) continue;
        for (let i = input.payments.length - 1; i >= 0; i -= 1) {
          if (input.payments[i].paymentId === id) input.payments.splice(i, 1);
        }
        input.payments.push({
          paymentId: id,
          paidDate: null,
          requestDate: batch.requestDate || input.today,
          amountUsd: batch.amountUsd,
          status: 'To be Paid',
          type: '—',
        });
      } catch {
        /* 按单号查询失败时，保留已经得到的行 */
      }
    }
    return roundMoney(
      input.payments
        .filter((line) => !isNetworkV2SummaryActualStatus(line.status))
        .reduce((sum, line) => sum + line.amountUsd, 0),
    );
  }

  /**
   * 按批准日拉 Payment Detail。必须同时带付款日，否则接口 30220。
   */
  private fetchV2ValidationDetails(
    code: CommissionPayoutPlatform,
    token: string,
    begin: string,
    end: string,
  ) {
    switch (code) {
      case 'linkhaitao':
        return fetchLinkhaitaoPaymentDetailsByValidationDate(token, begin, end);
      case 'ultrainfluence':
        return fetchUltrainfluencePaymentDetailsByValidationDate(token, begin, end);
      case 'famesta':
        return fetchFamestaPaymentDetailsByValidationDate(token, begin, end);
      case 'collabglow':
        return fetchCollabglowPaymentDetailsByValidationDate(token, begin, end);
      case 'brandsparkhub':
        return fetchBrandsparkhubPaymentDetailsByValidationDate(token, begin, end);
      case 'partnermatic':
      default:
        return fetchPartnermaticPaymentDetailsByValidationDate(token, begin, end);
    }
  }

  private fetchV2PaymentSummary(
    code: CommissionPayoutPlatform,
    token: string,
    rangeBegin: string,
    rangeEnd: string,
  ): Promise<NetworkV2PaymentSummaryRow[]> {
    switch (code) {
      case 'linkhaitao':
        return fetchLinkhaitaoPaymentSummary(token, rangeBegin, rangeEnd);
      case 'ultrainfluence':
        return fetchUltrainfluencePaymentSummary(token, rangeBegin, rangeEnd);
      case 'famesta':
        return fetchFamestaPaymentSummary(token, rangeBegin, rangeEnd);
      case 'collabglow':
        return fetchCollabglowPaymentSummary(token, rangeBegin, rangeEnd);
      case 'brandsparkhub':
        return fetchBrandsparkhubPaymentSummary(token, rangeBegin, rangeEnd);
      case 'partnermatic':
      default:
        return fetchPartnermaticPaymentSummary(token, rangeBegin, rangeEnd);
    }
  }

  /**
   * 拉取 Rewardoo Payments 列表，对齐后台 Payments（Paid Date / Request Date）。
   */
  private async buildRewardooAccountLatest(account: {
    id: number;
    displayName: string;
    affiliateAlias: string;
    credentialsEnc: string;
    ownerUserId: number;
  }): Promise<CommissionPayoutAccountBlock> {
    const today = new Date().toISOString().slice(0, 10);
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
          orderSide: emptyOrderSide(),
          error: 'Token 为空',
        };
      }

      const rangeBegin = shiftDays(today, -400);
      const rows = await fetchRewardooPayments(token, rangeBegin, today);
      const payments: CommissionPayoutPaymentLine[] = [];
      let paymentInProgressUsd = 0;

      for (const row of rows) {
        const status = String(row.status ?? '').trim();
        const amount = parseRewardooPaymentAmount(row);

        if (status === 'available_card') continue;

        if (amount <= 0 && !isRewardooReceivableStatus(status)) continue;

        if (isRewardooReceivableStatus(status)) {
          if (amount > 0) {
            paymentInProgressUsd += amount;
            const line = this.toRewardooPaymentLine(row, amount);
            if (!line.requestDate) line.requestDate = today;
            payments.push(line);
          }
          continue;
        }

        if (!isRewardooActualStatus(status)) continue;
        if (amount <= 0) continue;

        payments.push(this.toRewardooPaymentLine(row, amount));
      }

      /**
       * 可提现：还没申请提现的金额（实机 $4.11）。
       * 在途：已经有提现单号、但还不在已支付列表里的金额（后台 Payment in Progress）。
       */
      const paidIds = payments
        .filter((p) => isRewardooActualStatus(p.status))
        .map((p) => p.paymentId);
      const summary = await this.resolveRewardooSummary(token, paidIds);
      const availableToWithdrawUsd =
        summary != null ? summary.availableUsd : inferRewardooAvailableBalance(rows);
      const extraInProgress = summary
        ? roundMoney(summary.inProgressUsd - paymentInProgressUsd)
        : 0;
      if (extraInProgress > 0 && summary) {
        paymentInProgressUsd = roundMoney(summary.inProgressUsd);
        payments.push({
          paymentId: '',
          paidDate: null,
          requestDate: summary.inProgressRequestDate || today,
          amountUsd: extraInProgress,
          status: 'processing',
          type: 'Payment in Progress',
        });
      }

      payments.sort((a, b) =>
        String(b.paidDate || b.requestDate || '').localeCompare(
          String(a.paidDate || a.requestDate || ''),
        ),
      );

      const paidTotal = roundMoney(
        payments.reduce(
          (s, p) => (isRewardooReceivableStatus(p.status) ? s : s + p.amountUsd),
          0,
        ),
      );
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd,
        paymentInProgressUsd: roundMoney(paymentInProgressUsd),
        paidInMonthUsd: paidTotal,
        paidInWindowUsd: paidTotal,
        payments,
        orderSide: emptyOrderSide(),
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
        orderSide: emptyOrderSide(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Rewardoo 可提现和在途。Summary 失败时返回 null，可提现改用打款行上的账户余额。
   */
  private async resolveRewardooSummary(
    token: string,
    paidWithdrawalIds: string[],
  ): Promise<Awaited<ReturnType<typeof fetchRewardooSummaryBalances>> | null> {
    try {
      return await fetchRewardooSummaryBalances(token, paidWithdrawalIds);
    } catch {
      return null;
    }
  }

  private toRewardooPaymentLine(
    row: RewardooPaymentRow,
    amount: number,
  ): CommissionPayoutPaymentLine {
    const paymentId =
      row.withdrawal_id != null
        ? String(row.withdrawal_id)
        : row.payment_id != null
          ? String(row.payment_id)
          : '';
    return {
      paymentId,
      /** withdrawn 时 update_time ≈ 后台 Paid Date（官方 API 无 paid_date） */
      paidDate: parseRewardooPaidDate(row),
      /** withdrawal_time = Request Date */
      requestDate: parseRewardooRequestDate(row),
      amountUsd: roundMoney(amount),
      status: String(row.status ?? '').trim() || '—',
      type: row.withdrawal_account || row.bank_name ? 'Bank Wire' : '—',
    };
  }

  /**
   * 不同 Token 若拉到同一套 Payment ID（同一钱包），合并为一块，避免累计已支付翻倍。
   */
  private mergeRewardooDuplicateWallets(
    blocks: CommissionPayoutAccountBlock[],
  ): CommissionPayoutAccountBlock[] {
    const byFp = new Map<string, CommissionPayoutAccountBlock>();
    for (const block of blocks) {
      /**
       * 有打款列表按 Payment 指纹合并；同错同名异常卡也合并，避免 rw 叠出多张一样的「异常」。
       */
      const fp = block.payments.length
        ? block.payments
            .map((p) => `${p.paymentId}|${p.amountUsd.toFixed(2)}`)
            .sort()
            .join(';')
        : block.error
          ? `err:${String(block.error).slice(0, 120)}|${block.displayName}`
          : `empty:${block.displayName}`;
      const existing = byFp.get(fp);
      if (!existing) {
        byFp.set(fp, { ...block, payments: [...block.payments] });
        continue;
      }
      const aliases = new Set(
        [...String(existing.affiliateAlias).split('/'), ...String(block.affiliateAlias).split('/')]
          .map((s) => s.trim())
          .filter(Boolean),
      );
      existing.affiliateAlias = [...aliases].join(' / ') || existing.affiliateAlias;
      if (existing.availableToWithdrawUsd == null && block.availableToWithdrawUsd != null) {
        existing.availableToWithdrawUsd = block.availableToWithdrawUsd;
      }
      if (!existing.error && block.error) {
        /* 保留已成功的那份 */
      }
    }
    return [...byFp.values()];
  }

  /**
   * 拉取近期多月 Paid Date 打款，合成与 LB Payment Summary 类似的全量列表。
   */
  private async buildLinkbuxAccountLatest(account: {
    id: number;
    displayName: string;
    affiliateAlias: string;
    credentialsEnc: string;
    ownerUserId: number;
  }): Promise<CommissionPayoutAccountBlock> {
    const today = new Date().toISOString().slice(0, 10);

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
          orderSide: emptyOrderSide(),
          error: 'Token 为空',
        };
      }

      const cards = await this.fetchLinkbuxSummaryCards(token);
      const months = listRecentMonths(today, 12);
      let detailRows: LinkbuxMerchantCommissionRow[] = [];
      let detailError = '';

      for (const m of months) {
        const { startDate, endDate } = monthToDateRange(m);
        const validationEnd = endDate > today ? today : endDate;
        const validationBegin = linkbuxValidationBeginDate(validationEnd);
        try {
          const paidRows = await fetchLinkbuxMerchantCommissionsByPaidDate(
            token,
            validationBegin,
            validationEnd,
            startDate,
            endDate > today ? today : endDate,
          );
          detailRows.push(...paidRows);
        } catch (err) {
          detailError = err instanceof Error ? err.message : String(err);
        }
        /**
         * 按 paid_date 拉不到 In Progress。同一校验窗口再拉一遍，留下已有 payment_id、还没 paid_date 的行。
         */
        try {
          const validationRows = await fetchLinkbuxMerchantCommissions(
            token,
            validationBegin,
            validationEnd,
          );
          detailRows.push(...validationRows);
        } catch (err) {
          detailError = err instanceof Error ? err.message : String(err);
        }
      }
      detailRows = dedupeLinkbuxMerchantCommissionRows(detailRows);

      /** 不按月过滤，保留全部有 paid_date 的打款 */
      const fromDetails = this.paymentsFromMerchantCommissions(detailRows, null);
      let paymentInProgressUsd = fromDetails.paymentInProgressUsd;
      let payments = await this.refinePaidPaymentsByPaymentId(token, fromDetails.payments);

      try {
        const windowBegin = shiftDays(today, -400);
        const paymentRows = await fetchLinkbuxPayments(token, windowBegin, today);
        const historyLines = paymentRows
          .map((row) => this.toPaymentLine(row))
          .filter((line) => line.amountUsd > 0);
        const histPaid = historyLines.filter((p) => isLinkbuxPaidStatus(p.status));
        const histPending = roundMoney(
          historyLines
            .filter((p) => linkbuxIsPendingPaymentStatus(p.status))
            .reduce((s, p) => s + p.amountUsd, 0),
        );
        if (histPaid.length) {
          payments = this.mergePreferHistoryAmounts(payments, histPaid);
        }
        if (histPending > paymentInProgressUsd) {
          paymentInProgressUsd = histPending;
        }
      } catch {
        /* Payment Summary 列表常不可用；已用 payment_id 整笔明细，不提示 */
      }

      if (cards.paymentInProgressUsd != null && cards.paymentInProgressUsd > 0) {
        paymentInProgressUsd = roundMoney(cards.paymentInProgressUsd);
      }

      /**
       * 已付查询不含 In Progress。明细里有 payment_id、没有 paid_date 的，才是已发起的提现。
       */
      const openBatches = [...collectLinkbuxOpenPaymentBatches(detailRows, today)];
      try {
        openBatches.push(...(await fetchLinkbuxOpenPaymentBatches(token, today)));
      } catch {
        /* 补拉失败时保留上面已经按月拿到的在途 */
      }
      const seen = new Set(payments.map((p) => p.paymentId).filter(Boolean));
      const bestOpen = new Map<string, (typeof openBatches)[number]>();
      for (const batch of openBatches) {
        const prev = bestOpen.get(batch.paymentId);
        if (!prev || batch.amountUsd > prev.amountUsd) bestOpen.set(batch.paymentId, batch);
      }
      let openSum = 0;
      for (const batch of bestOpen.values()) {
        openSum += batch.amountUsd;
        if (seen.has(batch.paymentId)) continue;
        payments.push({
          paymentId: batch.paymentId,
          paidDate: null,
          requestDate: batch.requestDate || today,
          amountUsd: batch.amountUsd,
          status: 'In Progress',
          type: '—',
        });
      }
      openSum = roundMoney(openSum);
      if (openSum > paymentInProgressUsd) paymentInProgressUsd = openSum;

      const paidTotal = roundMoney(
        payments
          .filter((p) => !linkbuxIsPendingPaymentStatus(p.status))
          .reduce((s, p) => s + p.amountUsd, 0),
      );

      if (detailError && payments.length === 0 && paidTotal <= 0) {
        return {
          channelAccountId: account.id,
          displayName: account.displayName,
          affiliateAlias: account.affiliateAlias,
          availableToWithdrawUsd:
            cards.availableToWithdrawUsd != null
              ? roundMoney(cards.availableToWithdrawUsd)
              : null,
          paymentInProgressUsd: 0,
          paidInMonthUsd: 0,
          paidInWindowUsd:
            cards.totalCommissionPaidUsd != null
              ? roundMoney(cards.totalCommissionPaidUsd)
              : 0,
          payments: [],
          orderSide: emptyOrderSide(),
          error: detailError,
        };
      }

      payments = [...payments].sort((a, b) =>
        String(b.paidDate || b.requestDate || '').localeCompare(
          String(a.paidDate || a.requestDate || ''),
        ),
      );

      /**
       * 可提现：优先后台 get_payment 三卡；否则 Payment Details 中
       * paid_date 为空且无 payment_id 的 sale_comm 合计（官方可提现口径）。
       */
      let availableToWithdrawUsd =
        cards.availableToWithdrawUsd != null
          ? roundMoney(cards.availableToWithdrawUsd)
          : null;
      if (availableToWithdrawUsd == null) {
        try {
          availableToWithdrawUsd = await fetchLinkbuxAvailableToWithdraw(token, today);
        } catch {
          /* 可提现失败不影响打款列表 */
        }
      }

      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd,
        paymentInProgressUsd,
        paidInMonthUsd: paidTotal,
        paidInWindowUsd:
          cards.totalCommissionPaidUsd != null && cards.totalCommissionPaidUsd > 0
            ? roundMoney(cards.totalCommissionPaidUsd)
            : paidTotal,
        payments,
        orderSide: emptyOrderSide(),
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
        orderSide: emptyOrderSide(),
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
   * 从 merchant_commission 明细按 payment_id + paid_date 合成打款行（初值，金额稍后可按整笔校正）。
   */
  /**
   * 从 merchant_commission 明细按 payment_id + paid_date 合成打款行。
   * @param monthPrefix YYYY-MM；传 null 表示不过滤月份（全量）。
   */
  private paymentsFromMerchantCommissions(
    rows: LinkbuxMerchantCommissionRow[],
    monthPrefix: string | null,
  ): {
    paidInMonthUsd: number;
    paymentInProgressUsd: number;
    payments: CommissionPayoutPaymentLine[];
  } {
    const paidBuckets = new Map<string, CommissionPayoutPaymentLine>();
    let paymentInProgressUsd = 0;

    for (const row of rows) {
      const amount = parseLbMoney(row.sale_comm);
      if (amount <= 0) continue;
      const paidDate = parseLbYmd(row.paid_date);
      const settlementDate = parseLbYmd(row.settlement_date);
      const paymentId =
        row.payment_id != null && String(row.payment_id).trim() && String(row.payment_id) !== '0'
          ? String(row.payment_id).trim()
          : '';

      if (paidDate) {
        if (monthPrefix && !paidDate.startsWith(`${monthPrefix}-`)) continue;
        const key = paymentId || `no-pid|${paidDate}`;
        const prev = paidBuckets.get(key);
        if (prev) {
          prev.amountUsd = roundMoney(prev.amountUsd + amount);
          if (!prev.requestDate && settlementDate) prev.requestDate = settlementDate;
        } else {
          paidBuckets.set(key, {
            paymentId,
            paidDate,
            requestDate: settlementDate,
            amountUsd: roundMoney(amount),
            status: 'Paid',
            type: String(row.settlement_type ?? '').trim() || '—',
          });
        }
        continue;
      }

      // 有 payment_id、无 paid_date → 在途
      if (paymentId) {
        paymentInProgressUsd += amount;
      }
    }

    const payments = [...paidBuckets.values()];
    const paidInMonthUsd = roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0));
    return {
      paidInMonthUsd,
      paymentInProgressUsd: roundMoney(paymentInProgressUsd),
      payments,
    };
  }

  /**
   * 用 payment_id 整笔明细重算金额，对齐后台 Payment Summary 单笔。
   */
  private async refinePaidPaymentsByPaymentId(
    token: string,
    payments: CommissionPayoutPaymentLine[],
  ): Promise<CommissionPayoutPaymentLine[]> {
    const out: CommissionPayoutPaymentLine[] = [];
    for (const line of payments) {
      if (!line.paymentId) {
        out.push(line);
        continue;
      }
      try {
        const batch = dedupeLinkbuxMerchantCommissionRows(
          await fetchLinkbuxMerchantCommissionsByPaymentId(token, line.paymentId),
        );
        const sum = roundMoney(
          batch.reduce((s, row) => s + parseLbMoney(row.sale_comm), 0),
        );
        let paidDate = line.paidDate;
        let requestDate = line.requestDate;
        for (const row of batch) {
          const p = parseLbYmd(row.paid_date);
          const s = parseLbYmd(row.settlement_date);
          if (p && (!paidDate || p > paidDate)) paidDate = p;
          if (s && !requestDate) requestDate = s;
        }
        // 窗口加总可能偏大；以 payment_id 整笔为准。不写进页面提示。
        out.push({
          ...line,
          amountUsd: sum > 0 ? sum : line.amountUsd,
          paidDate: paidDate ?? line.paidDate,
          requestDate: requestDate ?? line.requestDate,
          status: 'Paid',
        });
      } catch {
        // 整笔重拉失败则沿用窗口加总，不打断列表
        out.push(line);
      }
    }
    return out;
  }

  /**
   * 付款历史有同 payment_id 时，金额以历史为准（后台 Summary 表）。
   */
  private mergePreferHistoryAmounts(
    detailLines: CommissionPayoutPaymentLine[],
    historyPaid: CommissionPayoutPaymentLine[],
  ): CommissionPayoutPaymentLine[] {
    const byId = new Map(
      historyPaid.filter((p) => p.paymentId).map((p) => [p.paymentId, p] as const),
    );
    const used = new Set<string>();
    const merged: CommissionPayoutPaymentLine[] = detailLines.map((line) => {
      if (!line.paymentId) return line;
      const hist = byId.get(line.paymentId);
      if (!hist) return line;
      used.add(line.paymentId);
      return {
        ...line,
        amountUsd: hist.amountUsd,
        paidDate: hist.paidDate ?? line.paidDate,
        requestDate: hist.requestDate ?? line.requestDate,
        status: hist.status || line.status,
        type: hist.type !== '—' ? hist.type : line.type,
      };
    });
    for (const hist of historyPaid) {
      if (!hist.paymentId || used.has(hist.paymentId)) continue;
      if (detailLines.some((d) => !d.paymentId && d.paidDate === hist.paidDate)) continue;
      merged.push(hist);
    }
    return merged;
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

/**
 * 从 endYmd 往前连续 count 个自然月（含当月），YYYY-MM 列表。
 */
function listRecentMonths(endYmd: string, count: number): string[] {
  const end = new Date(`${endYmd.slice(0, 7)}-01T12:00:00.000Z`);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(end);
    d.setUTCMonth(d.getUTCMonth() - i);
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

function parseLbMoney(v: unknown): number {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = parseFloat(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function parseLbYmd(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s || s.toLowerCase() === 'null' || s === '-' || s === '0000-00-00') return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})-(\d{2})-(\d{4})/);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  return null;
}

/**
 * 从缓存 JSON 还原打款明细行。
 */
function emptyOrderSide() {
  return { bookUsd: 0, approvedUsd: 0, pendingUsd: 0, rejectedUsd: 0 };
}

function parsePaymentsJson(raw: unknown): CommissionPayoutPaymentLine[] {
  if (!Array.isArray(raw)) return [];
  const out: CommissionPayoutPaymentLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const amountUsd = Number(row.amountUsd);
    out.push({
      paymentId: row.paymentId != null ? String(row.paymentId) : '',
      paidDate: row.paidDate != null ? String(row.paidDate) : null,
      requestDate: row.requestDate != null ? String(row.requestDate) : null,
      amountUsd: Number.isFinite(amountUsd) ? roundMoney(amountUsd) : 0,
      status: row.status != null ? String(row.status) : '—',
      type: row.type != null ? String(row.type) : '—',
    });
  }
  return out;
}
