import { Injectable } from '@nestjs/common';
import { AuthUser, isCompanyWideScope } from '../common/ownership.util';
import {
  AllPaymentsSyncResult,
  SettlementAllPaymentsSyncService,
} from './settlement-all-payments-sync.service';
import {
  GoogleAdsSpendSyncResult,
  SettlementGoogleAdsSpendSyncService,
} from './settlement-google-ads-spend-sync.service';
import { monthToDateRange } from './settlement-monthly.util';

export interface SettlementAccountSyncResult {
  month: string;
  adSpend: GoogleAdsSpendSyncResult;
  payments: AllPaymentsSyncResult;
  /** 全公司一键核算跳过了 Google Ads API（避免拖死页面） */
  skippedGoogleAdsApi?: boolean;
}

/**
 * 结算一键核算：广告费 + 打款（实收默认佣金打款缓存，避免全员打联盟拖垮页面）。
 * 全公司范围不再串行拉全员 Google Ads（会卡死）；沿用库内广告费，只快填应收/实收。
 */
@Injectable()
export class SettlementAccountSyncService {
  constructor(
    private readonly adSpend: SettlementGoogleAdsSpendSyncService,
    private readonly payments: SettlementAllPaymentsSyncService,
  ) {}

  /**
   * 按月核算：单员工会拉 Google 广告费；全公司跳过广告费 API，仅填应收/实收（缓存优先）。
   */
  async syncForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
  ): Promise<SettlementAccountSyncResult> {
    const companyWide = isCompanyWideScope(user, queryUserId);
    const adSpend = companyWide
      ? this.buildSkippedAdSpend(month)
      : await this.adSpend.syncForMonth(user, month, queryUserId);
    const payments = await this.payments.syncForMonth(user, month, queryUserId, {
      live: false,
    });
    return {
      month,
      adSpend,
      payments,
      skippedGoogleAdsApi: companyWide,
    };
  }

  /**
   * 全公司一键核算用的空广告费结果（不打 Google）
   */
  private buildSkippedAdSpend(month: string): GoogleAdsSpendSyncResult {
    const { startDate, endDate } = monthToDateRange(month);
    return {
      month,
      startDate,
      endDate,
      customers: [],
      upserted: 0,
      costUsd: 0,
      syncedCount: 0,
      noPermissionCount: 0,
      failedCount: 0,
      mccBoundCount: 0,
    };
  }
}
