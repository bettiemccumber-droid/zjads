import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/ownership.util';
import { SettlementCollabglowPaymentsSyncService } from './settlement-collabglow-payments-sync.service';
import { SettlementBrandsparkhubPaymentsSyncService } from './settlement-brandsparkhub-payments-sync.service';
import { SettlementFamestaPaymentsSyncService } from './settlement-famesta-payments-sync.service';
import { SettlementLinkbuxPaymentsSyncService } from './settlement-linkbux-payments-sync.service';
import { SettlementLinkhaitaoPaymentsSyncService } from './settlement-linkhaitao-payments-sync.service';
import { SettlementPartnermaticPaymentsSyncService } from './settlement-partnermatic-payments-sync.service';
import { SettlementRewardooPaymentsSyncService } from './settlement-rewardoo-payments-sync.service';
import { SettlementUltrainfluencePaymentsSyncService } from './settlement-ultrainfluence-payments-sync.service';
import { SettlementFromPayoutSnapshotService } from './settlement-from-payout-snapshot.service';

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
  platforms: Array<{
    platform: string;
    synced: number;
    failed: number;
    lines: AllPaymentsSyncPlatformLine[];
  }>;
}

/**
 * 结算应收/实收同步：默认直接取「佣金打款」缓存；live=true 时才重新打联盟 API。
 */
@Injectable()
export class SettlementAllPaymentsSyncService {
  constructor(
    private readonly fromSnapshot: SettlementFromPayoutSnapshotService,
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
    if (!opts?.live) {
      return this.syncFromPayoutSnapshot(user, month, queryUserId);
    }
    return this.syncFromLiveApis(user, month, queryUserId);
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
   * 原路径：逐平台打联盟 Payment API（慢，缓存为空或要强刷时用）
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
}
