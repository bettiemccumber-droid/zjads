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
 * 结算一键核算：广告费 + 打款（实收默认佣金打款缓存，避免全员打联盟拖垮页面）。
 */
@Injectable()
export class SettlementAccountSyncService {
  constructor(
    private readonly adSpend: SettlementGoogleAdsSpendSyncService,
    private readonly payments: SettlementAllPaymentsSyncService,
  ) {}

  /**
   * 按月核算：广告费后填应收/实收（缓存优先，仅缓存无该月打款时才打联盟）
   */
  async syncForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<SettlementAccountSyncResult> {
    const adSpend = await this.adSpend.syncForMonth(user, month, queryUserId);
    const payments = await this.payments.syncForMonth(user, month, queryUserId, {
      live: false,
    });
    return { month, adSpend, payments };
  }
}
