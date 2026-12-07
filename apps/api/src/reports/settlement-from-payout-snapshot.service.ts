import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AuthUser, isAdmin, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { PrismaService } from '../prisma/prisma.service';
import { COMMISSION_PAYOUT_LATEST_KEY } from './commission-payout.service';
import { persistPaymentHalvesByAccountOwner } from './settlement-commission-persist.util';
import { SettlementActualCommissionService } from './settlement-actual-commission.service';
import { SettlementReceivableCommissionService } from './settlement-receivable-commission.service';
import { canEditSettlementActualCommission } from './settlement-report-scope.util';
import {
  aggregatePayoutSnapshotForSettlement,
  parsePayoutSnapshotPaymentsJson,
} from './settlement-from-payout-snapshot.util';
import { stashPaymentSyncHalves } from './settlement-payment-sync-feedback.util';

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

      const lines = parsePayoutSnapshotPaymentsJson(snap.paymentsJson);
      const agg = aggregatePayoutSnapshotForSettlement(lines, month);
      const receivable = { usdH1: agg.receivableH1, usdH2: agg.receivableH2 };
      const actual = { usdH1: agg.actualH1, usdH2: agg.actualH2 };
      /**
       * 缓存读取成功就写入在途应收，含 0，避免旧的订单账面留在应收里。
       * 缓存报错且本月金额为 0 时不覆盖。
       */
      const monthSum = receivable.usdH1 + receivable.usdH2 + actual.usdH1 + actual.usdH2;
      const cacheFailedEmpty = Boolean(snap.lastError?.trim()) && monthSum <= 0;
      let lineError: string | undefined =
        snap.lastError?.trim()
          ? `打款缓存曾报错：${snap.lastError.trim().slice(0, 120)}`
          : undefined;
      if (!cacheFailedEmpty) {
        stashPaymentSyncHalves(receivableBatch, actualBatch, key, receivable, actual);
        if (monthSum > 0) lineError = undefined;
      }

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

    if (Object.keys(receivableBatch).length || Object.keys(actualBatch).length) {
      await persistPaymentHalvesByAccountOwner(
        this.receivable,
        this.actual,
        user,
        month,
        accounts.map((a) => ({ id: a.id, ownerUserId: a.ownerUserId })),
        receivableBatch,
        actualBatch,
      );
    }

    return { month, source: 'commission_payout_snapshot', synced };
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
