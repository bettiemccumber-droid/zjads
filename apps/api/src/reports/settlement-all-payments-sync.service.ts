import { Injectable } from '@nestjs/common';
import { AuthUser, isCompanyWideScope } from '../common/ownership.util';
import { SettlementCollabglowPaymentsSyncService } from './settlement-collabglow-payments-sync.service';
import { SettlementBrandsparkhubPaymentsSyncService } from './settlement-brandsparkhub-payments-sync.service';
import { SettlementFamestaPaymentsSyncService } from './settlement-famesta-payments-sync.service';
import { SettlementLinkbuxPaymentsSyncService } from './settlement-linkbux-payments-sync.service';
import { SettlementLinkhaitaoPaymentsSyncService } from './settlement-linkhaitao-payments-sync.service';
import { SettlementPartnermaticPaymentsSyncService } from './settlement-partnermatic-payments-sync.service';
import { SettlementRewardooPaymentsSyncService } from './settlement-rewardoo-payments-sync.service';
import { SettlementUltrainfluencePaymentsSyncService } from './settlement-ultrainfluence-payments-sync.service';
import { SettlementFromPayoutSnapshotService } from './settlement-from-payout-snapshot.service';
import { SettlementReceivableFromOrdersService } from './settlement-receivable-from-orders.service';

export interface AllPaymentsSyncPlatformLine {
  displayName: string;
  affiliateAlias: string;
  receivableUsd: number;
  actualUsd: number;
  error?: string;
}

export interface AllPaymentsSyncResult {
  month: string;
  /** commission_payout_snapshot=读佣金打款缓存；live_api=再打联盟 */
  source: 'commission_payout_snapshot' | 'live_api';
  /** 打款无应收时，已用本月订单（下单日）回填应收 */
  receivableFromOrders?: boolean;
  /** 联盟实收为空时，已用佣金打款缓存 Paid 补实收 */
  actualFromPayoutCache?: boolean;
  platforms: Array<{
    platform: string;
    synced: number;
    failed: number;
    lines: AllPaymentsSyncPlatformLine[];
  }>;
}

/**
 * 结算应收/实收同步：默认读「佣金打款」缓存；无该月数据再打联盟；仍无应收则按下单日订单兜底。
 */
@Injectable()
export class SettlementAllPaymentsSyncService {
  constructor(
    private readonly fromSnapshot: SettlementFromPayoutSnapshotService,
    private readonly receivableFromOrders: SettlementReceivableFromOrdersService,
    private readonly rewardoo: SettlementRewardooPaymentsSyncService,
    private readonly linkbux: SettlementLinkbuxPaymentsSyncService,
    private readonly linkhaitao: SettlementLinkhaitaoPaymentsSyncService,
    private readonly partnermatic: SettlementPartnermaticPaymentsSyncService,
    private readonly ultrainfluence: SettlementUltrainfluencePaymentsSyncService,
    private readonly famesta: SettlementFamestaPaymentsSyncService,
    private readonly collabglow: SettlementCollabglowPaymentsSyncService,
    private readonly brandsparkhub: SettlementBrandsparkhubPaymentsSyncService,
  ) {}

  async syncForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
    opts?: { live?: boolean },
  ): Promise<AllPaymentsSyncResult> {
    /**
     * 实收默认只读「佣金打款」缓存（快，不拖垮结算页）。
     * 全公司范围禁止自动打联盟（会卡死）；仅显式 live=true 且非全公司时才按月打联盟。
     * 单员工：缓存该月无 Paid/Request，或 live=true 时才打联盟。
     */
    const companyWide = isCompanyWideScope(user, queryUserId);
    const fromCache = await this.syncFromPayoutSnapshot(user, month, queryUserId);
    let result = fromCache;
    const cacheHasPayout = sumPaymentsUsd(fromCache) > 0;
    const needLive =
      !companyWide && (opts?.live === true || !cacheHasPayout);

    if (needLive) {
      const live = await this.syncFromLiveApis(user, month, queryUserId);
      if (sumPaymentsUsd(live) > 0) {
        result = live;
        if (sumActualUsd(live) <= 0 && sumActualUsd(fromCache) > 0) {
          const restored = await this.syncFromPayoutSnapshot(user, month, queryUserId);
          result = {
            ...live,
            actualFromPayoutCache: true,
            platforms: [...live.platforms, ...restored.platforms],
          };
        }
      } else if (cacheHasPayout) {
        result = await this.syncFromPayoutSnapshot(user, month, queryUserId);
        result = { ...result, actualFromPayoutCache: true };
      } else {
        result = live;
      }
    } else {
      result = {
        ...fromCache,
        actualFromPayoutCache: sumActualUsd(fromCache) > 0,
      };
    }

    /** 每次核算末尾用本月订单补应收（本地库，不打联盟） */
    result = await this.applyReceivableFromOrdersFallback(user, month, queryUserId, result);
    return result;
  }

  /**
   * 从佣金打款本地缓存导入（快，与打款页同源）
   */
  private async syncFromPayoutSnapshot(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<AllPaymentsSyncResult> {
    const result = await this.fromSnapshot.importForMonth(user, month, queryUserId);
    const byPlatform = new Map<
      string,
      {
        synced: number;
        failed: number;
        lines: AllPaymentsSyncPlatformLine[];
      }
    >();

    for (const line of result.synced) {
      const platform = line.platformCode || 'unknown';
      const bucket = byPlatform.get(platform) ?? { synced: 0, failed: 0, lines: [] };
      const hasError = Boolean(line.error);
      if (hasError) bucket.failed += 1;
      else bucket.synced += 1;
      bucket.lines.push({
        displayName: line.displayName,
        affiliateAlias: line.affiliateAlias,
        receivableUsd: line.receivable.usdH1 + line.receivable.usdH2,
        actualUsd: line.actual.usdH1 + line.actual.usdH2,
        error: line.error,
      });
      byPlatform.set(platform, bucket);
    }

    return {
      month,
      source: 'commission_payout_snapshot',
      platforms: [...byPlatform.entries()].map(([platform, v]) => ({
        platform,
        synced: v.synced,
        failed: v.failed,
        lines: v.lines,
      })),
    };
  }

  /**
   * 逐平台打联盟 Payment API（慢；一键核算或缓存无该月时用）
   */
  private async syncFromLiveApis(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<AllPaymentsSyncResult> {
    const runners: Array<{ platform: string; run: () => Promise<{ synced: unknown[] }> }> = [
      { platform: 'rewardoo', run: () => this.rewardoo.syncForMonth(user, month, queryUserId) },
      { platform: 'linkbux', run: () => this.linkbux.syncForMonth(user, month, queryUserId) },
      { platform: 'linkhaitao', run: () => this.linkhaitao.syncForMonth(user, month, queryUserId) },
      {
        platform: 'partnermatic',
        run: () => this.partnermatic.syncForMonth(user, month, queryUserId),
      },
      {
        platform: 'ultrainfluence',
        run: () => this.ultrainfluence.syncForMonth(user, month, queryUserId),
      },
      { platform: 'famesta', run: () => this.famesta.syncForMonth(user, month, queryUserId) },
      { platform: 'collabglow', run: () => this.collabglow.syncForMonth(user, month, queryUserId) },
      {
        platform: 'brandsparkhub',
        run: () => this.brandsparkhub.syncForMonth(user, month, queryUserId),
      },
    ];

    const platforms: AllPaymentsSyncResult['platforms'] = [];
    for (const { platform, run } of runners) {
      try {
        const result = await run();
        const lines = result.synced as Array<{
          displayName: string;
          affiliateAlias: string;
          receivable?: { usdH1: number; usdH2: number };
          actual?: { usdH1: number; usdH2: number };
          error?: string;
        }>;
        platforms.push({
          platform,
          synced: lines.filter((l) => !l.error).length,
          failed: lines.filter((l) => l.error).length,
          lines: lines.map((l) => ({
            displayName: l.displayName,
            affiliateAlias: l.affiliateAlias,
            receivableUsd: (l.receivable?.usdH1 ?? 0) + (l.receivable?.usdH2 ?? 0),
            actualUsd: (l.actual?.usdH1 ?? 0) + (l.actual?.usdH2 ?? 0),
            error: l.error,
          })),
        });
      } catch {
        platforms.push({ platform, synced: 0, failed: 1, lines: [] });
      }
    }

    return { month, source: 'live_api', platforms };
  }

  /**
   * 打款侧无应收金额时仍会调用：用本月订单（下单日）回填应收，并合并进返回结果供前端提示。
   */
  private async applyReceivableFromOrdersFallback(
    user: AuthUser,
    month: string,
    queryUserId: number | undefined,
    base: AllPaymentsSyncResult,
  ): Promise<AllPaymentsSyncResult> {
    const filled = await this.receivableFromOrders.fillForMonth(user, month, queryUserId);
    if (filled.filledAccounts <= 0 || filled.receivableUsd <= 0) {
      return base;
    }

    /** 附加一行汇总，供前端提示；单元格数据已写入应收表 */
    return {
      ...base,
      receivableFromOrders: true,
      platforms: [
        ...base.platforms,
        {
          platform: 'orders_book',
          synced: filled.filledAccounts,
          failed: 0,
          lines: [
            {
              displayName: '订单下单日回填应收',
              affiliateAlias: 'orders',
              receivableUsd: filled.receivableUsd,
              actualUsd: 0,
            },
          ],
        },
      ],
    };
  }
}

/**
 * 汇总同步结果中的应收+实收（用于判断缓存是否覆盖结算月）
 */
function sumPaymentsUsd(result: AllPaymentsSyncResult): number {
  let sum = 0;
  for (const p of result.platforms) {
    for (const line of p.lines) {
      sum += Number(line.receivableUsd || 0) + Number(line.actualUsd || 0);
    }
  }
  return Math.round(sum * 100) / 100;
}

function sumReceivableUsd(result: AllPaymentsSyncResult): number {
  let sum = 0;
  for (const p of result.platforms) {
    for (const line of p.lines) {
      sum += Number(line.receivableUsd || 0);
    }
  }
  return Math.round(sum * 100) / 100;
}

function sumActualUsd(result: AllPaymentsSyncResult): number {
  let sum = 0;
  for (const p of result.platforms) {
    for (const line of p.lines) {
      sum += Number(line.actualUsd || 0);
    }
  }
  return Math.round(sum * 100) / 100;
}
