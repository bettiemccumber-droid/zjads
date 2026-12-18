import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import axios from 'axios';
import { LB_API, LB_API2 } from '../collectors/linkbux-api.util';
import {
  dedupeLinkbuxMerchantCommissionRows,
  collectLinkbuxOpenPaymentBatches,
  fetchLinkbuxAvailableToWithdraw,
  fetchLinkbuxOpenPaymentBatches,
  fetchLinkbuxMerchantCommissionsByPaidDate,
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
  snapRewardooCycleRequestDate,
  type RewardooPaymentRow,
} from '../collectors/rewardoo-payments.util';
import { fetchPartnermaticPaymentSummary } from '../collectors/partnermatic-payments.util';
import { fetchUltrainfluencePaymentSummary } from '../collectors/ultrainfluence-payments.util';
import { fetchFamestaPaymentSummary } from '../collectors/famesta-payments.util';
import { fetchCollabglowPaymentSummary } from '../collectors/collabglow-payments.util';
import { fetchBrandsparkhubPaymentSummary } from '../collectors/brandsparkhub-payments.util';
import { fetchLinkhaitaoPaymentSummary } from '../collectors/linkhaitao-payments.util';
import {
  classifyV2UnpaidBalance,
  isNetworkV2SummaryActualStatus,
  splitNetworkV2SummaryForPayout,
  type NetworkV2PaymentSummaryRow,
} from '../collectors/network-v2-payment-summary.util';
import { AuthUser, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  groupLinkhaitaoPayoutAccounts,
  linkhaitaoPayoutTitle,
  pickRicherLinkhaitaoSnapshot,
} from './linkhaitao-payout-group.util';
import { monthToDateRange, roundMoney } from './settlement-monthly.util';
import {
  fetchPartnermaticPortalCards,
  fetchPartnermaticPortalHistory,
  isPartnermaticPortalOpen,
  signInPartnermaticPortal,
} from './payout-portal/partnermatic-portal';
import {
  fetchRewardooPortalPayments,
  isRewardooPortalOpen,
  signInRewardooPortal,
} from './payout-portal/rewardoo-portal';
import {
  fetchLinkhaitaoCaptchaImage,
  fetchLinkhaitaoPortalCards,
  fetchLinkhaitaoPortalHistory,
  isLinkhaitaoPortalOpen,
  signInLinkhaitaoPortal,
} from './payout-portal/linkhaitao-portal';
import {
  fetchLinkbuxPortalSummary,
  isLinkbuxPortalOpen,
  signInLinkbuxPortal,
} from './payout-portal/linkbux-portal';
import {
  fetchNetworkV2PortalCards,
  fetchNetworkV2PortalHistory,
  isNetworkV2PortalOpen,
  NETWORK_V2_PORTALS,
  signInNetworkV2Portal,
  type NetworkV2PortalCode,
} from './payout-portal/network-v2-portal';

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

export interface CommissionPayoutPaymentLine {
  paymentId: string;
  paidDate: string | null;
  requestDate: string | null;
  amountUsd: number;
  status: string;
  type: string;
}

export interface PayoutLoginSummary {
  id: number;
  username: string;
}

export interface PayoutLoginState {
  channelAccountId: number;
  payoutLoginSaved: boolean;
  payoutLoginUsername: string;
  payoutLogins: PayoutLoginSummary[];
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
  /** 是否已保存联盟后台登录。密码不下发。 */
  payoutLoginSaved?: boolean;
  /** 已保存的登录名，多个用顿号隔开 */
  payoutLoginUsername?: string;
  /** 已保存的登录。同一渠道可以有多套。 */
  payoutLogins?: PayoutLoginSummary[];
  /** 渠道所属员工。Rewardoo 合并钱包时不能跨员工。 */
  ownerUserId?: number;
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
      code === 'rewardoo'
        ? this.collapseRewardooAccountsByToken(accounts)
        : code === 'linkhaitao'
          ? groupLinkhaitaoPayoutAccounts(accounts).map((group) => ({
              primary: group.primary,
              aliases: group.alias ? [group.alias] : [],
              members: group.members,
            }))
          : accounts.map((a) => ({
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
    const lhLoginIds =
      code === 'linkhaitao' && accountIds.length
        ? new Set(
            (
              await this.prisma.commissionPayoutLogin.findMany({
                where: { channelAccountId: { in: accountIds } },
                select: { channelAccountId: true },
              })
            ).map((row) => row.channelAccountId),
          )
        : new Set<number>();

    const blocks: CommissionPayoutAccountBlock[] = [];
    for (const group of displayAccounts) {
      const memberSnaps = group.members
        .map((member) => snapByAccount.get(member.id))
        .filter((row): row is NonNullable<typeof row> => row != null);
      const snap =
        code === 'linkhaitao'
          ? pickRicherLinkhaitaoSnapshot(memberSnaps)
          : (memberSnaps[0] ?? null);
      const loginMember =
        code === 'linkhaitao'
          ? group.members.find((member) => lhLoginIds.has(member.id))
          : undefined;
      const displayName =
        code === 'rewardoo'
          ? `Rewardoo 钱包 · ${group.primary.displayName}`
          : code === 'linkhaitao'
            ? linkhaitaoPayoutTitle(group.members) || group.primary.displayName
            : group.primary.displayName;
      const affiliateAlias =
        code === 'rewardoo'
          ? group.aliases.length
            ? group.aliases.join(' / ')
            : '账号级提现'
          : group.primary.affiliateAlias;

      const shownAccountId = loginMember?.id ?? snap?.channelAccountId ?? group.primary.id;
      if (!snap) {
        blocks.push({
          channelAccountId: shownAccountId,
          ownerUserId: group.primary.ownerUserId,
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
        channelAccountId: shownAccountId,
        ownerUserId: group.primary.ownerUserId,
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
    await this.attachPayoutLogins(viewBlocks);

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
                'Rewardoo 提现按员工的账号钱包。同一员工、同一账号名的多个 channel 共用一份打款，不会写到其他员工。',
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
    captchaCode?: string,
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
       * 每个员工、每个账号名单独拉钱包。
       * 同一账号的多个 channel 可以共用这一次结果，不能写到其他员工或其他账号。
       */
      const accountGroups = new Map<string, typeof accounts>();
      for (const account of accounts) {
        const name = account.displayName.trim().toLowerCase();
        const key = name
          ? `${account.ownerUserId}|${name}`
          : `${account.ownerUserId}|id:${account.id}`;
        const list = accountGroups.get(key);
        if (list) list.push(account);
        else accountGroups.set(key, [account]);
      }

      for (const groupAccounts of accountGroups.values()) {
        const groups = this.collapseRewardooAccountsByToken(groupAccounts);
        let walletBlock: CommissionPayoutAccountBlock | null = null;
        let lastFail: CommissionPayoutAccountBlock | null = null;

        /**
         * 保存了后台登录就读 Payment 页。失败时保留上次结果，不再改用 Token 汇总。
         * 没保存登录的账号仍走 Token。
         */
        const portal = await this.readSavedRewardooPortal(groupAccounts);
        if (portal) {
          if (portal.error) lastFail = portal;
          else walletBlock = portal;
        } else {
          for (const group of groups) {
            const attempt = await this.buildRewardooAccountLatest(group.primary);
            if (attempt.error) {
              lastFail = attempt;
              continue;
            }
            walletBlock = attempt;
            break;
          }
        }

        const shared = walletBlock ?? lastFail;
        if (!shared) continue;

        const allAliases = [
          ...new Set(
            groups
              .flatMap((g) => g.aliases)
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ];
        const primaryName = groupAccounts[0]?.displayName || shared.displayName;
        const payments = filterMonth
          ? shared.payments.filter((p) => p.paidDate?.startsWith(`${filterMonth}-`))
          : shared.payments;
        blocks.push({
          ...shared,
          ownerUserId: groupAccounts[0]?.ownerUserId,
          displayName: `Rewardoo 钱包 · ${primaryName}`,
          affiliateAlias: allAliases.length ? allAliases.join(' / ') : '账号级提现',
          payments,
          paidInMonthUsd: filterMonth
            ? roundMoney(payments.reduce((s, p) => s + p.amountUsd, 0))
            : shared.paidInMonthUsd,
          orderSide: emptyOrderSide(),
        });
        for (const account of groupAccounts) {
          await this.upsertPayoutSnapshot(code, account, shared, syncedAt);
        }
      }
    } else if (code === 'linkhaitao') {
      const captcha = { code: (captchaCode ?? '').trim() };
      const loginRows = await this.prisma.commissionPayoutLogin.findMany({
        where: { channelAccountId: { in: accounts.map((account) => account.id) } },
        select: { channelAccountId: true },
      });
      const loginIds = new Set(loginRows.map((row) => row.channelAccountId));
      for (const group of groupLinkhaitaoPayoutAccounts(accounts)) {
        const lead = group.members.find((member) => loginIds.has(member.id)) ?? group.primary;
        const block = await this.buildNetworkV2SummaryAccountLatest(code, lead, captcha);
        const payments = filterMonth
          ? block.payments.filter((payment) => payment.paidDate?.startsWith(`${filterMonth}-`))
          : block.payments;
        blocks.push({
          ...block,
          channelAccountId: lead.id,
          ownerUserId: lead.ownerUserId,
          displayName: linkhaitaoPayoutTitle(group.members) || lead.displayName,
          affiliateAlias: group.alias || lead.affiliateAlias,
          payments,
          paidInMonthUsd: filterMonth
            ? roundMoney(payments.reduce((sum, payment) => sum + payment.amountUsd, 0))
            : block.paidInMonthUsd,
          orderSide: emptyOrderSide(),
        });
        for (const member of group.members) {
          await this.upsertPayoutSnapshot(code, member, block, syncedAt);
        }
      }
    } else if (V2_SUMMARY_PLATFORMS.has(code)) {
      const captcha = { code: (captchaCode ?? '').trim() };
      for (const account of accounts) {
        const block = await this.buildNetworkV2SummaryAccountLatest(code, account, captcha);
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
    await this.attachPayoutLogins(viewBlocks);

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
                'Rewardoo 按员工的账号分别同步。同一账号的多个 channel 共用这一次结果，不会写到其他员工。',
                '保存了联盟后台登录的账号，按 Payment 页的提现单读取。没保存登录的仍用接口 Token。',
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
   * Rewardoo 提现按员工 + API Token 合并。
   * 同一个人的同 Token 多频道只展示/同步一次，不能把两个员工并成一个钱包。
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
        if (token) tokenKey = `token:${account.ownerUserId}:${token}`;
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
   * 在途：付款列表里状态还不是已付的提现。没有付款日的行，这个接口不会返回。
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
    captcha?: { code: string },
  ): Promise<CommissionPayoutAccountBlock> {
    if (code === 'partnermatic') {
      const fromLogin = await this.readSavedPartnermaticPortal(account);
      if (fromLogin) return fromLogin;
    }
    if (code in NETWORK_V2_PORTALS) {
      const fromLogin = await this.readSavedNetworkV2Portal(code as NetworkV2PortalCode, account);
      if (fromLogin) return fromLogin;
    }
    if (code === 'linkhaitao' && captcha?.code) {
      const fromCaptcha = await this.readLinkhaitaoPortalWithCaptcha(account, captcha);
      if (fromCaptcha) return fromCaptcha;
    }
    const today = new Date().toISOString().slice(0, 10);
    try {
      const cred = this.crypto.decrypt<{ apiToken: string }>(account.credentialsEnc);
      const token = cred.apiToken?.trim();
      if (!token) {
        const emptyToken: CommissionPayoutAccountBlock = {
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
        if (code === 'linkhaitao') return this.keepLinkhaitaoPreviousOpen(account, emptyToken);
        return emptyToken;
      }

      const rangeBegin = shiftDays(today, -400);
      const rows = await this.fetchV2PaymentSummary(code, token, rangeBegin, today);
      const split = splitNetworkV2SummaryForPayout(rows);
      const payments = [...split.payments];
      const paymentInProgressUsd = split.paymentInProgressUsd;
      const unpaidApproved = await this.resolveApprovedMinusPaidAvailable(
        account.id,
        split.paidTotalUsd,
      );
      const classified = classifyV2UnpaidBalance(paymentInProgressUsd, unpaidApproved);

      const tokenBlock: CommissionPayoutAccountBlock = {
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
      if (code === 'linkhaitao') return this.keepLinkhaitaoPreviousOpen(account, tokenBlock);
      return tokenBlock;
    } catch (err) {
      const failed: CommissionPayoutAccountBlock = {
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
      if (code === 'linkhaitao') return this.keepLinkhaitaoPreviousOpen(account, failed);
      return failed;
    }
  }

  /**
   * 已保存登录且这次带了验证码时，登录并读提现记录。
   * 验证码只能用一次，所以只用最早保存的那一套。
   * 没有保存登录则返回 null，验证码留给下一个账号。
   * 登录失败保留上次结果。
   */
  private async readLinkhaitaoPortalWithCaptcha(
    account: { id: number; displayName: string; affiliateAlias: string },
    captcha: { code: string },
  ): Promise<CommissionPayoutAccountBlock | null> {
    const logins = await this.payoutLoginsFor(account.id);
    const login = logins[0];
    if (!login) return null;
    const code = captcha.code.trim();
    captcha.code = '';
    try {
      const password = this.crypto.decrypt<{ password?: string }>(login.passwordEnc).password ?? '';
      const token = await signInLinkhaitaoPortal(login.username, password, code);
      const cards = await fetchLinkhaitaoPortalCards(token);
      const history = await fetchLinkhaitaoPortalHistory(token);
      const payments: CommissionPayoutPaymentLine[] = history.map((line) => ({
        paymentId: line.paymentId,
        paidDate: line.paidDate,
        requestDate: line.requestDate,
        amountUsd: line.amountUsd,
        status: line.status,
        type: line.type,
      }));
      const openSum = roundMoney(
        history.filter(isLinkhaitaoPortalOpen).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      const paidSum = roundMoney(
        history.filter((line) => line.paidDate).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: cards.availableToWithdrawUsd,
        paymentInProgressUsd: cards.paymentInProgressUsd ?? openSum,
        paidInMonthUsd: cards.totalCommissionPaidUsd ?? paidSum,
        paidInWindowUsd: cards.totalCommissionPaidUsd ?? paidSum,
        payments,
        orderSide: emptyOrderSide(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const previous = await this.previousPayoutBlock(account, 'linkhaitao');
      if (!previous) {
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
          error: message,
        };
      }
      return { ...previous, error: message };
    }
  }

  /**
   * 这次没有验证码时，已支付仍用 token 结果，在途保留上次读到的未付提现。
   * 没保存登录的账号不改。
   */
  private async keepLinkhaitaoPreviousOpen(
    account: { id: number; displayName: string; affiliateAlias: string },
    tokenBlock: CommissionPayoutAccountBlock,
  ): Promise<CommissionPayoutAccountBlock> {
    const login = await this.prisma.commissionPayoutLogin.findFirst({
      where: { channelAccountId: account.id },
      select: { channelAccountId: true },
    });
    if (!login) return tokenBlock;
    const previous = await this.previousPayoutBlock(account, 'linkhaitao');
    if (!previous) return tokenBlock;
    const paidIds = new Set(
      tokenBlock.payments
        .filter((line) => line.paidDate || isNetworkV2SummaryActualStatus(line.status))
        .map((line) => line.paymentId)
        .filter(Boolean),
    );
    const openLines = previous.payments.filter(
      (line) =>
        line.paymentId &&
        !paidIds.has(line.paymentId) &&
        !line.paidDate &&
        !isNetworkV2SummaryActualStatus(line.status),
    );
    const openSum = roundMoney(openLines.reduce((sum, line) => sum + line.amountUsd, 0));
    return {
      ...tokenBlock,
      availableToWithdrawUsd: previous.availableToWithdrawUsd ?? tokenBlock.availableToWithdrawUsd,
      paymentInProgressUsd: openLines.length ? openSum : previous.paymentInProgressUsd,
      payments: [...tokenBlock.payments, ...openLines],
      error: tokenBlock.error,
    };
  }

  /**
   * 读上次写入的打款缓存，还原成账号块。没有缓存时返回 null。
   */
  private async previousPayoutBlock(
    account: { id: number; displayName: string; affiliateAlias: string },
    platformCode: CommissionPayoutPlatform,
  ): Promise<CommissionPayoutAccountBlock | null> {
    const previous = await this.prisma.commissionPayoutSnapshot.findFirst({
      where: {
        channelAccountId: account.id,
        platformCode,
        month: COMMISSION_PAYOUT_LATEST_KEY,
      },
    });
    if (!previous) return null;
    return {
      channelAccountId: account.id,
      displayName: account.displayName,
      affiliateAlias: account.affiliateAlias,
      availableToWithdrawUsd:
        previous.availableToWithdrawUsd == null ? null : Number(previous.availableToWithdrawUsd),
      paymentInProgressUsd: Number(previous.paymentInProgressUsd),
      paidInMonthUsd: Number(previous.paidInMonthUsd),
      paidInWindowUsd: Number(previous.paidInWindowUsd),
      payments: parsePaymentsJson(previous.paymentsJson),
      orderSide: emptyOrderSide(),
    };
  }

  /**
   * 已保存联盟后台登录时，读 Payment History 整页。
   * 没有保存登录则返回 null，继续走原来的 token 同步。
   * 登录失败时保留上次打款结果。
   */
  private async readSavedPartnermaticPortal(account: {
    id: number;
    displayName: string;
    affiliateAlias: string;
  }): Promise<CommissionPayoutAccountBlock | null> {
    const logins = await this.payoutLoginsFor(account.id);
    if (!logins.length) return null;
    let message = '登录失败';
    for (const login of logins) {
    try {
      const password = this.crypto.decrypt<{ password?: string }>(login.passwordEnc).password ?? '';
      const token = await signInPartnermaticPortal(login.username, password);
      const cards = await fetchPartnermaticPortalCards(token);
      const history = await fetchPartnermaticPortalHistory(token);
      const payments: CommissionPayoutPaymentLine[] = history.map((line) => ({
        paymentId: line.paymentId,
        paidDate: line.paidDate,
        requestDate: line.requestDate,
        amountUsd: line.amountUsd,
        status: line.status,
        type: line.type,
      }));
      const openSum = roundMoney(
        history.filter(isPartnermaticPortalOpen).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      const paidSum = roundMoney(
        history.filter((line) => line.paidDate).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: cards.availableToWithdrawUsd,
        paymentInProgressUsd: cards.paymentInProgressUsd ?? openSum,
        paidInMonthUsd: cards.totalCommissionPaidUsd ?? paidSum,
        paidInWindowUsd: cards.totalCommissionPaidUsd ?? paidSum,
        payments,
        orderSide: emptyOrderSide(),
      };
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      continue;
    }
    }
    {
      const previous = await this.prisma.commissionPayoutSnapshot.findFirst({
        where: {
          channelAccountId: account.id,
          platformCode: 'partnermatic',
          month: COMMISSION_PAYOUT_LATEST_KEY,
        },
      });
      if (!previous) {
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
          error: message,
        };
      }
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd:
          previous.availableToWithdrawUsd == null ? null : Number(previous.availableToWithdrawUsd),
        paymentInProgressUsd: Number(previous.paymentInProgressUsd),
        paidInMonthUsd: Number(previous.paidInMonthUsd),
        paidInWindowUsd: Number(previous.paidInWindowUsd),
        payments: parsePaymentsJson(previous.paymentsJson),
        orderSide: emptyOrderSide(),
        error: message,
      };
    }
  }

  /**
   * UltraInfluence、Famesta、CollabGlow、Brandsparkhub。
   * 已保存联盟后台登录时，按 PartnerMatic 同一套 Payment History 读。
   * 可提现用页面 Available。没有未付提现时在途是 0，不把可提现挪进去。
   * 没有保存登录则返回 null，继续走原来的 token 同步。登录失败保留上次结果。
   */
  private async readSavedNetworkV2Portal(
    code: NetworkV2PortalCode,
    account: {
      id: number;
      displayName: string;
      affiliateAlias: string;
    },
  ): Promise<CommissionPayoutAccountBlock | null> {
    const logins = await this.payoutLoginsFor(account.id);
    if (!logins.length) return null;
    const site = NETWORK_V2_PORTALS[code];
    let message = '登录失败';
    for (const login of logins) {
    try {
      const password = this.crypto.decrypt<{ password?: string }>(login.passwordEnc).password ?? '';
      const token = await signInNetworkV2Portal(code, login.username, password);
      const cards = await fetchNetworkV2PortalCards(code, token);
      const history = await fetchNetworkV2PortalHistory(code, token);
      const payments: CommissionPayoutPaymentLine[] = history.map((line) => ({
        paymentId: line.paymentId,
        paidDate: line.paidDate,
        requestDate: line.requestDate,
        amountUsd: line.amountUsd,
        status: line.status,
        type: line.type,
      }));
      const openSum = roundMoney(
        history.filter(isNetworkV2PortalOpen).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      const paidSum = roundMoney(
        history.filter((line) => line.paidDate).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: cards.availableToWithdrawUsd,
        paymentInProgressUsd: cards.paymentInProgressUsd ?? openSum,
        paidInMonthUsd: cards.totalCommissionPaidUsd ?? paidSum,
        paidInWindowUsd: cards.totalCommissionPaidUsd ?? paidSum,
        payments,
        orderSide: emptyOrderSide(),
      };
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      continue;
    }
    }
    {
      const previous = await this.previousPayoutBlock(account, code);
      if (!previous) {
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
          error: `${site.label}：${message}`,
        };
      }
      return { ...previous, error: `${site.label}：${message}` };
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
   * 这个账号组里只要有一个保存了联盟后台登录，就登录 Payment 页。
   * 可提现用 Available to Withdraw，在途用 to be paid 那一行，已支付用有付款日的行。
   * 不把佣金汇总差额补进在途。没有保存登录时返回 null，继续走 Token。
   * 登录失败保留上次打款结果，不把在途写成 0。
   */
  private async readSavedRewardooPortal(
    accounts: Array<{ id: number; displayName: string; affiliateAlias: string }>,
  ): Promise<CommissionPayoutAccountBlock | null> {
    let loginAccount: { id: number; displayName: string; affiliateAlias: string } | null = null;
    let message = '登录失败';
    for (const account of accounts) {
      const rows = await this.payoutLoginsFor(account.id);
      for (const login of rows) {
        if (!login.username.trim()) continue;
        loginAccount = account;
        try {
      const password = this.crypto.decrypt<{ password?: string }>(login.passwordEnc).password ?? '';
      if (!password) throw new Error('后台密码为空');
      const session = await signInRewardooPortal(login.username, password, account.displayName);
      const { lines, cards } = await fetchRewardooPortalPayments(session);
      const payments: CommissionPayoutPaymentLine[] = lines.map((line) => ({
        paymentId: line.paymentId,
        paidDate: line.paidDate,
        requestDate: line.requestDate,
        amountUsd: line.amountUsd,
        status: line.status,
        type: line.type,
      }));
      const openSum = roundMoney(
        lines.filter(isRewardooPortalOpen).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      const paidSum = roundMoney(
        lines.filter((line) => line.paidDate).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      return {
        channelAccountId: loginAccount.id,
        displayName: loginAccount.displayName,
        affiliateAlias: loginAccount.affiliateAlias,
        availableToWithdrawUsd: cards.availableToWithdrawUsd,
        paymentInProgressUsd: cards.paymentInProgressUsd ?? openSum,
        paidInMonthUsd: cards.totalCommissionPaidUsd ?? paidSum,
        paidInWindowUsd: cards.totalCommissionPaidUsd ?? paidSum,
        payments,
        orderSide: emptyOrderSide(),
      };
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
      }
    }
    if (!loginAccount) return null;
    {
      const error = `Rewardoo 后台登录失败，在途保持上次结果：${message}`;
      let previous = await this.previousPayoutBlock(loginAccount, 'rewardoo');
      if (!previous) {
        for (const account of accounts) {
          previous = await this.previousPayoutBlock(account, 'rewardoo');
          if (previous) break;
        }
      }
      if (!previous) {
        return {
          channelAccountId: loginAccount.id,
          displayName: loginAccount.displayName,
          affiliateAlias: loginAccount.affiliateAlias,
          availableToWithdrawUsd: null,
          paymentInProgressUsd: 0,
          paidInMonthUsd: 0,
          paidInWindowUsd: 0,
          payments: [],
          orderSide: emptyOrderSide(),
          error,
        };
      }
      return { ...previous, error };
    }
  }

  /**
   * 没有保存后台登录时，用接口 Token 拉 Rewardoo Payments。
   * 这一路的在途仍是佣金汇总，和 Payment 页的提现单可能对不上。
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
            // 在途缺申请日时按 RW 5/15 档补，禁止落成今天或中间日
            if (!line.requestDate) line.requestDate = snapRewardooCycleRequestDate(null, today);
            else line.requestDate = snapRewardooCycleRequestDate(line.requestDate, today);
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
       * Summary 补行也要带单号，申请日收到 5/15（例如 12-11 → 12-15）。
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
          paymentId: summary.inProgressPaymentId || '',
          paidDate: null,
          requestDate: snapRewardooCycleRequestDate(summary.inProgressRequestDate, today),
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
   * 同一员工下，不同 Token 若拉到同一套 Payment ID，合并为一块。
   * 不跨员工合并，避免全公司同步时把别人的钱包折进同一个人。
   */
  private mergeRewardooDuplicateWallets(
    blocks: CommissionPayoutAccountBlock[],
  ): CommissionPayoutAccountBlock[] {
    const byFp = new Map<string, CommissionPayoutAccountBlock>();
    for (const block of blocks) {
      /**
       * 有打款列表按 Payment 指纹合并；同错同名异常卡也合并，避免 rw 叠出多张一样的「异常」。
       */
      const owner = block.ownerUserId ?? block.channelAccountId;
      const fp = block.payments.length
        ? `${owner}|${block.payments
            .map((p) => `${p.paymentId}|${p.amountUsd.toFixed(2)}`)
            .sort()
            .join(';')}`
        : block.error
          ? `${owner}|err:${String(block.error).slice(0, 120)}|${block.displayName}`
          : `${owner}|empty:${block.displayName}`;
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
   * 已保存联盟后台登录时，读 Payment Summary 整页。
   * 没有保存登录则返回 null，继续走原来的 token 同步。
   * In Progress 记在途，不把 DATE 当成付款日。登录失败时保留上次打款结果。
   */
  private async readSavedLinkbuxPortal(account: {
    id: number;
    displayName: string;
    affiliateAlias: string;
  }): Promise<CommissionPayoutAccountBlock | null> {
    const logins = await this.payoutLoginsFor(account.id);
    if (!logins.length) return null;
    let message = '登录失败';
    for (const login of logins) {
    try {
      const password = this.crypto.decrypt<{ password?: string }>(login.passwordEnc).password ?? '';
      const token = await signInLinkbuxPortal(login.username, password);
      const summary = await fetchLinkbuxPortalSummary(token);
      const payments: CommissionPayoutPaymentLine[] = summary.lines.map((line) => ({
        paymentId: line.paymentId,
        paidDate: line.paidDate,
        requestDate: line.requestDate,
        amountUsd: line.amountUsd,
        status: line.status,
        type: line.type,
      }));
      const openSum = roundMoney(
        summary.lines.filter(isLinkbuxPortalOpen).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      const paidSum = roundMoney(
        summary.lines.filter((line) => line.paidDate).reduce((sum, line) => sum + line.amountUsd, 0),
      );
      return {
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        availableToWithdrawUsd: summary.cards.availableToWithdrawUsd,
        paymentInProgressUsd: summary.cards.paymentInProgressUsd ?? openSum,
        paidInMonthUsd: summary.cards.totalCommissionPaidUsd ?? paidSum,
        paidInWindowUsd: summary.cards.totalCommissionPaidUsd ?? paidSum,
        payments,
        orderSide: emptyOrderSide(),
      };
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
      continue;
    }
    }
    {
      const previous = await this.previousPayoutBlock(account, 'linkbux');
      if (!previous) {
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
          error: message,
        };
      }
      return { ...previous, error: message };
    }
  }

  /**
   * 拉取近期多月 Paid Date 打款，合成与 LB Payment Summary 类似的全量列表。
   * 保存了联盟后台登录的账号改走页面状态，不走这里的 token。
   */
  private async buildLinkbuxAccountLatest(account: {
    id: number;
    displayName: string;
    affiliateAlias: string;
    credentialsEnc: string;
    ownerUserId: number;
  }): Promise<CommissionPayoutAccountBlock> {
    const fromLogin = await this.readSavedLinkbuxPortal(account);
    if (fromLogin) return fromLogin;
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
      }
      detailRows = dedupeLinkbuxMerchantCommissionRows(detailRows);

      /** 不按月过滤，保留全部有 paid_date 的打款 */
      const fromDetails = this.paymentsFromMerchantCommissions(detailRows, null);
      let paymentInProgressUsd = fromDetails.paymentInProgressUsd;
      let payments = fromDetails.payments;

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
       * 没有 paid_date、但已经有 payment_id 的，也是已发起的提现。
       * 本期付款日上的 paid_date 已在上面标成 In Progress，这里按单号避开，不重复加。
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
      if (cards.paymentInProgressUsd == null || cards.paymentInProgressUsd <= 0) {
        paymentInProgressUsd = roundMoney(
          payments
            .filter((p) => linkbuxIsPendingPaymentStatus(p.status))
            .reduce((s, p) => s + p.amountUsd, 0),
        );
      }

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
    const progressBuckets = new Map<string, CommissionPayoutPaymentLine>();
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

      if (!paymentId) continue;
      paymentInProgressUsd += amount;
      const prev = progressBuckets.get(paymentId);
      if (prev) {
        prev.amountUsd = roundMoney(prev.amountUsd + amount);
        if (!prev.requestDate && settlementDate) prev.requestDate = settlementDate;
        if (paidDate && (!prev.paidDate || paidDate > prev.paidDate)) prev.paidDate = paidDate;
      } else {
        progressBuckets.set(paymentId, {
          paymentId,
          paidDate,
          requestDate: settlementDate,
          amountUsd: roundMoney(amount),
          status: 'In Progress',
          type: String(row.settlement_type ?? '').trim() || '—',
        });
      }
    }

    const payments = [...paidBuckets.values(), ...progressBuckets.values()];
    const paidInMonthUsd = roundMoney(
      paidBuckets.size
        ? [...paidBuckets.values()].reduce((s, p) => s + p.amountUsd, 0)
        : 0,
    );
    return {
      paidInMonthUsd,
      paymentInProgressUsd: roundMoney(paymentInProgressUsd),
      payments,
    };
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

  /**
   * 取 LinkHaitao 这一次的登录验证码图片。
   */
  async linkhaitaoCaptchaImage(): Promise<{ image: string }> {
    return { image: await fetchLinkhaitaoCaptchaImage() };
  }

  /**
   * 保存一套联盟后台登录。同一渠道可以有多套。
   * 登录名已存在时更新这一套；密码留空则保留原密码。新登录名必须带密码。
   */
  async savePayoutLogin(
    user: AuthUser,
    channelAccountId: number,
    username: string,
    password: string | undefined,
    queryUserId?: number,
  ): Promise<PayoutLoginState> {
    const name = username.trim();
    if (!name) throw new BadRequestException('请填写登录名');
    if (name.length > 255) throw new BadRequestException('登录名过长');
    await this.assertPayoutLoginOwner(user, channelAccountId, queryUserId);
    const rows = await this.payoutLoginsFor(channelAccountId);
    const existing = rows.find((row) => row.username.trim().toLowerCase() === name.toLowerCase());
    const nextPassword = (password ?? '').trim();
    if (!nextPassword && !existing) throw new BadRequestException('请填写密码');
    const passwordEnc = nextPassword
      ? this.crypto.encrypt({ password: nextPassword })
      : existing!.passwordEnc;
    if (existing) {
      await this.prisma.commissionPayoutLogin.update({
        where: { id: existing.id },
        data: { username: name, passwordEnc },
      });
    } else {
      await this.prisma.commissionPayoutLogin.create({
        data: { channelAccountId, username: name, passwordEnc },
      });
    }
    return this.payoutLoginState(channelAccountId);
  }

  /**
   * 删除一套已保存的联盟后台登录。只删这一套，不影响同一渠道的其他登录。
   */
  async deletePayoutLogin(
    user: AuthUser,
    loginId: number,
    queryUserId?: number,
  ): Promise<PayoutLoginState> {
    if (!Number.isInteger(loginId) || loginId <= 0) {
      throw new BadRequestException('没有这条登录');
    }
    const row = await this.prisma.commissionPayoutLogin.findUnique({ where: { id: loginId } });
    if (!row) throw new BadRequestException('没有这条登录');
    await this.assertPayoutLoginOwner(user, row.channelAccountId, queryUserId);
    await this.prisma.commissionPayoutLogin.delete({ where: { id: loginId } });
    return this.payoutLoginState(row.channelAccountId);
  }

  /**
   * 给打款卡片附上已保存的登录列表。不读取、不返回密码。
   */
  private async attachPayoutLogins(blocks: CommissionPayoutAccountBlock[]): Promise<void> {
    const ids = blocks.map((block) => block.channelAccountId);
    if (!ids.length) return;
    const rows = await this.prisma.commissionPayoutLogin.findMany({
      where: { channelAccountId: { in: ids } },
      select: { id: true, channelAccountId: true, username: true },
      orderBy: { id: 'asc' },
    });
    const byId = new Map<number, PayoutLoginSummary[]>();
    for (const row of rows) {
      const list = byId.get(row.channelAccountId) ?? [];
      list.push({ id: row.id, username: row.username });
      byId.set(row.channelAccountId, list);
    }
    for (const block of blocks) {
      const list = byId.get(block.channelAccountId) ?? [];
      block.payoutLogins = list;
      block.payoutLoginSaved = list.length > 0;
      block.payoutLoginUsername = list.map((item) => item.username).join('、');
    }
  }

  /**
   * 一个渠道下已保存的登录，按保存先后。
   */
  private payoutLoginsFor(channelAccountId: number) {
    return this.prisma.commissionPayoutLogin.findMany({
      where: { channelAccountId },
      orderBy: { id: 'asc' },
    });
  }

  /**
   * 下发给页面的登录列表。不含密码。
   */
  private async payoutLoginState(channelAccountId: number): Promise<PayoutLoginState> {
    const rows = await this.payoutLoginsFor(channelAccountId);
    const payoutLogins = rows.map((row) => ({ id: row.id, username: row.username }));
    return {
      channelAccountId,
      payoutLoginSaved: payoutLogins.length > 0,
      payoutLoginUsername: payoutLogins.map((item) => item.username).join('、'),
      payoutLogins,
    };
  }

  /**
   * 当前用户是否能改这个渠道账号的后台登录。
   */
  private async assertPayoutLoginOwner(
    user: AuthUser,
    channelAccountId: number,
    queryUserId?: number,
  ): Promise<void> {
    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const account = await this.prisma.channelAccount.findFirst({
      where: { id: channelAccountId, ownerUserId: { in: ownerIds } },
      select: { id: true },
    });
    if (!account) throw new ForbiddenException('无权修改该账号的登录');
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
