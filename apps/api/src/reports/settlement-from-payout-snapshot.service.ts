import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AuthUser, isAdmin, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { PrismaService } from '../prisma/prisma.service';
import { COMMISSION_PAYOUT_LATEST_KEY } from './commission-payout.service';
import { persistPaymentHalvesByAccountOwner } from './settlement-commission-persist.util';
import { SettlementActualCommissionService } from './settlement-actual-commission.service';
import { SettlementReceivableCommissionService } from './settlement-receivable-commission.service';
import { canEditSettlementActualCommission } from './settlement-report-scope.util';
import { SettlementReceivableFromOrdersService } from './settlement-receivable-from-orders.service';
import {
  aggregatePayoutSnapshotForSettlement,
  dropMisfiledRewardooInProgressLines,
  keepSharedWalletAmount,
  parsePayoutSnapshotPaymentsJson,
  payoutWalletFingerprint,
  placeOpenInProgressInMonth,
  rewardooOpenInProgressUsd,
} from './settlement-from-payout-snapshot.util';
/**
 * 快照上的在途合计。非正数当 0。
 */
function roundOpenUsd(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100) / 100;
}

export interface PayoutSnapshotImportLine {
  channelAccountId: number;
  displayName: string;
  affiliateAlias: string;
  platformCode: string;
  receivable: { usdH1: number; usdH2: number };
  actual: { usdH1: number; usdH2: number };
  paymentRowCount: number;
  syncedAt: string | null;
  error?: string;
}

export interface PayoutSnapshotImportResult {
  month: string;
  source: 'commission_payout_snapshot';
  synced: PayoutSnapshotImportLine[];
}

/**
 * 结算应收/实收：直接取「佣金打款」已缓存的 paymentsJson，按月拆上下半月写入。
 */
@Injectable()
export class SettlementFromPayoutSnapshotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receivable: SettlementReceivableCommissionService,
    private readonly actual: SettlementActualCommissionService,
    private readonly receivableFromOrders: SettlementReceivableFromOrdersService,
  ) {}

  /**
   * 从佣金打款快照导入本月应收/实收（不打联盟 API）
   */
  async importForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<PayoutSnapshotImportResult> {
    if (!canEditSettlementActualCommission(user, queryUserId)) {
      throw new ForbiddenException('无权从佣金打款导入该范围的应收/实收');
    }

    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        ownerUserId: { in: ownerIds },
        isActive: true,
        platform: {
          code: {
            in: [
              'rewardoo',
              'linkbux',
              'linkhaitao',
              'partnermatic',
              'ultrainfluence',
              'famesta',
              'collabglow',
              'brandsparkhub',
            ],
          },
        },
      },
      include: { platform: true },
      orderBy: { id: 'asc' },
    });

    const { receivableBatch, actualBatch, synced } = await this.evaluatePayoutMonth(accounts, month);

    const actualToSave: Record<string, { usdH1: number; usdH2: number }> = {};
    for (const [key, half] of Object.entries(actualBatch)) {
      if (half.usdH1 + half.usdH2 > 0) actualToSave[key] = half;
    }
    if (Object.keys(receivableBatch).length || Object.keys(actualToSave).length) {
      await persistPaymentHalvesByAccountOwner(
        this.receivable,
        this.actual,
        user,
        month,
        accounts.map((a) => ({ id: a.id, ownerUserId: a.ownerUserId })),
        receivableBatch,
        actualToSave,
      );
    }

    await this.fillApprovedUnpaidWhereUnread(user, month, queryUserId, synced);

    return { month, source: 'commission_payout_snapshot', synced };
  }

  /**
   * 按佣金打款缓存算出各月应收/实收，不写入结算表。
   * 应收含后来已支付的提现，仍记在申请日。
   */
  async readHalvesForOwners(
    ownerIds: number[],
    months: string[],
  ): Promise<
    Map<string, { receivable: Record<string, { usdH1: number; usdH2: number }>; actual: Record<string, { usdH1: number; usdH2: number }> }>
  > {
    const out = new Map<
      string,
      { receivable: Record<string, { usdH1: number; usdH2: number }>; actual: Record<string, { usdH1: number; usdH2: number }> }
    >();
    if (!ownerIds.length || !months.length) return out;
    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        ownerUserId: { in: ownerIds },
        isActive: true,
        platform: {
          code: {
            in: [
              'rewardoo',
              'linkbux',
              'linkhaitao',
              'partnermatic',
              'ultrainfluence',
              'famesta',
              'collabglow',
              'brandsparkhub',
            ],
          },
        },
      },
      include: { platform: true },
      orderBy: { id: 'asc' },
    });
    for (const month of months) {
      const evaluated = await this.evaluatePayoutMonth(accounts, month);
      out.set(month, { receivable: evaluated.receivableBatch, actual: evaluated.actualBatch });
    }
    return out;
  }

  /**
   * 把打款缓存拆成本月应收/实收。不落库。
   */
  private async evaluatePayoutMonth(
    accounts: Array<{
      id: number;
      displayName: string;
      affiliateAlias: string;
      ownerUserId: number;
      platform: { code: string };
    }>,
    month: string,
  ): Promise<{
    receivableBatch: Record<string, { usdH1: number; usdH2: number }>;
    actualBatch: Record<string, { usdH1: number; usdH2: number }>;
    synced: PayoutSnapshotImportLine[];
  }> {
    const accountIds = accounts.map((a) => a.id);
    const snapshots = accountIds.length
      ? await this.prisma.commissionPayoutSnapshot.findMany({
          where: {
            channelAccountId: { in: accountIds },
            month: COMMISSION_PAYOUT_LATEST_KEY,
          },
        })
      : [];
    const snapByAccount = new Map(snapshots.map((s) => [s.channelAccountId, s]));
    const receivableBatch: Record<string, { usdH1: number; usdH2: number }> = {};
    const actualBatch: Record<string, { usdH1: number; usdH2: number }> = {};
    const synced: PayoutSnapshotImportLine[] = [];
    /** 同一钱包已经记过的频道，避免多频道把同一笔在途加总 */
    const seenWallets = new Set<string>();

    for (const account of accounts) {
      const key = String(account.id);
      const snap = snapByAccount.get(account.id);
      if (!snap) {
        synced.push({
          channelAccountId: account.id,
          displayName: account.displayName,
          affiliateAlias: account.affiliateAlias,
          platformCode: account.platform.code,
          receivable: { usdH1: 0, usdH2: 0 },
          actual: { usdH1: 0, usdH2: 0 },
          paymentRowCount: 0,
          syncedAt: null,
          error: '无佣金打款缓存，请先在「佣金打款情况」同步该账号',
        });
        continue;
      }

      const rawLines = parsePayoutSnapshotPaymentsJson(snap.paymentsJson);
      const availableUsd =
        snap.availableToWithdrawUsd == null ? null : Number(snap.availableToWithdrawUsd);
      const lines =
        account.platform.code === 'rewardoo'
          ? dropMisfiledRewardooInProgressLines(rawLines, availableUsd)
          : rawLines;
      const agg = aggregatePayoutSnapshotForSettlement(lines, month);
      let receivable = { usdH1: agg.receivableH1, usdH2: agg.receivableH2 };
      let actual = { usdH1: agg.actualH1, usdH2: agg.actualH2 };
      /**
       * 明细里没有落在本月的提现时，才用在途卡片合计放进当前月。
       * 已支付的提现已经按申请日留在应收里，不会被卡片盖掉。
       */
      if (receivable.usdH1 + receivable.usdH2 <= 0) {
        const open =
          account.platform.code === 'rewardoo'
            ? rewardooOpenInProgressUsd({
                lines: rawLines,
                paymentInProgressUsd: Number(snap.paymentInProgressUsd),
                availableToWithdrawUsd:
                  snap.availableToWithdrawUsd == null ? null : Number(snap.availableToWithdrawUsd),
              })
            : roundOpenUsd(snap.paymentInProgressUsd);
        const today = new Date().toISOString().slice(0, 10);
        const anchor = today.startsWith(month) ? today : null;
        const placed = placeOpenInProgressInMonth(open, month, anchor);
        if (placed) receivable = placed;
      }
      const monthSum = receivable.usdH1 + receivable.usdH2 + actual.usdH1 + actual.usdH2;
      const cacheFailedEmpty = Boolean(snap.lastError?.trim()) && monthSum <= 0;
      let lineError: string | undefined =
        snap.lastError?.trim()
          ? `打款缓存曾报错：${snap.lastError.trim().slice(0, 120)}`
          : undefined;
      const keepWallet = keepSharedWalletAmount(
        seenWallets,
        account.ownerUserId,
        account.platform.code,
        payoutWalletFingerprint(lines, Number(snap.paymentInProgressUsd)),
      );
      if (!keepWallet) {
        receivable = { usdH1: 0, usdH2: 0 };
        actual = { usdH1: 0, usdH2: 0 };
        lineError = undefined;
      } else if (cacheFailedEmpty) {
        receivable = { usdH1: 0, usdH2: 0 };
        actual = { usdH1: 0, usdH2: 0 };
      } else if (monthSum > 0) {
        lineError = undefined;
      }
      receivableBatch[key] = receivable;
      actualBatch[key] = actual;
      synced.push({
        channelAccountId: account.id,
        displayName: account.displayName,
        affiliateAlias: account.affiliateAlias,
        platformCode: account.platform.code,
        receivable,
        actual,
        paymentRowCount: lines.length,
        syncedAt: snap.syncedAt?.toISOString?.() ?? null,
        error: lineError,
      });
    }

    return { receivableBatch, actualBatch, synced };
  }

  /**
   * 在途完全没读到（无缓存或缓存报错且金额为 0）时，只用已通过且未支付的订单佣金补应收。
   * 成功读到在途、包括真的是 0，都不补。
   */
  private async fillApprovedUnpaidWhereUnread(
    user: AuthUser,
    month: string,
    queryUserId: number | undefined,
    synced: PayoutSnapshotImportLine[],
  ): Promise<void> {
    const unreadIds = synced
      .filter((line) => Boolean(line.error) && line.receivable.usdH1 + line.receivable.usdH2 <= 0)
      .map((line) => line.channelAccountId);
    if (!unreadIds.length) return;

    const filled = await this.receivableFromOrders.fillForMonth(
      user,
      month,
      queryUserId,
      unreadIds,
    );
    for (const line of synced) {
      const half = filled.byAccount[String(line.channelAccountId)];
      if (!half) continue;
      line.receivable = { usdH1: half.usdH1, usdH2: half.usdH2 };
      line.error = undefined;
    }
  }

  private async resolveOwnerUserIds(user: AuthUser, queryUserId?: number): Promise<number[]> {
    if (isCompanyWideScope(user, queryUserId)) {
      if (!isAdmin(user)) return [];
      const employees = await this.prisma.user.findMany({
        where: { isActive: true, role: { not: UserRole.ADMIN } },
        select: { id: true },
      });
      return employees.map((e) => e.id);
    }
    return [resolveOwnerUserId(user, queryUserId)];
  }
}
