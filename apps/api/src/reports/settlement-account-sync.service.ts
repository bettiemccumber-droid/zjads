import { Injectable } from '@nestjs/common';
import { AuthUser } from '../common/ownership.util';
import {
  AllPaymentsSyncResult,
  SettlementAllPaymentsSyncService,
} from './settlement-all-payments-sync.service';
import {
  GoogleAdsSpendSyncResult,
  SettlementGoogleAdsSpendSyncService,
} from './settlement-google-ads-spend-sync.service';

export interface SettlementAccountSyncResult {
  month: string;
  adSpend: GoogleAdsSpendSyncResult;
  payments: AllPaymentsSyncResult;
}

/**
 * 结算一键核算：先同步 Google 广告费，再从「佣金打款」缓存填应收/实收。
 */
@Injectable()
export class SettlementAccountSyncService {
  constructor(
    private readonly adSpend: SettlementGoogleAdsSpendSyncService,
    private readonly payments: SettlementAllPaymentsSyncService,
  ) {}

  /**
   * 按月核算：广告费 + 应收/实收（默认读佣金打款缓存）
   */
  async syncForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<SettlementAccountSyncResult> {
    const adSpend = await this.adSpend.syncForMonth(user, month, queryUserId);
    const payments = await this.payments.syncForMonth(user, month, queryUserId, { live: false });
    return { month, adSpend, payments };
  }
}
