import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { SettlementActualCommissionService } from './settlement-actual-commission.service';
import { SettlementAdSpendService } from './settlement-ad-spend.service';
import { SettlementMonthlyReportService } from './settlement-monthly-report.service';
import { SettlementPayoutInfoService } from './settlement-payout-info.service';
import { SettlementReceivableCommissionService } from './settlement-receivable-commission.service';
import { SettlementLinkbuxPaymentsSyncService } from './settlement-linkbux-payments-sync.service';
import { SettlementLinkhaitaoPaymentsSyncService } from './settlement-linkhaitao-payments-sync.service';
import { SettlementPartnermaticPaymentsSyncService } from './settlement-partnermatic-payments-sync.service';
import { SettlementUltrainfluencePaymentsSyncService } from './settlement-ultrainfluence-payments-sync.service';
import { SettlementFamestaPaymentsSyncService } from './settlement-famesta-payments-sync.service';
import { SettlementCollabglowPaymentsSyncService } from './settlement-collabglow-payments-sync.service';
import { SettlementBrandsparkhubPaymentsSyncService } from './settlement-brandsparkhub-payments-sync.service';
import { SettlementAllPaymentsSyncService } from './settlement-all-payments-sync.service';
import { SettlementRewardooPaymentsSyncService } from './settlement-rewardoo-payments-sync.service';
import { SettlementUsdCnyRateService } from './settlement-usd-cny-rate.service';
import { SettlementGoogleAdsSpendSyncService } from './settlement-google-ads-spend-sync.service';
import { SettlementAccountSyncService } from './settlement-account-sync.service';
import { SettlementFromPayoutSnapshotService } from './settlement-from-payout-snapshot.service';
import { SettlementReceivableFromOrdersService } from './settlement-receivable-from-orders.service';
import { CommissionPayoutService } from './commission-payout.service';
import { CryptoService } from '../common/crypto.service';
import { GoogleAdsClient } from '../ads-automation/google-ads.client';

@Module({
  controllers: [ReportsController],
  providers: [
    ReportsService,
    CommissionPayoutService,
    SettlementActualCommissionService,
    SettlementAdSpendService,
    SettlementUsdCnyRateService,
    SettlementPayoutInfoService,
    SettlementReceivableCommissionService,
    SettlementRewardooPaymentsSyncService,
    SettlementLinkbuxPaymentsSyncService,
    SettlementLinkhaitaoPaymentsSyncService,
    SettlementPartnermaticPaymentsSyncService,
    SettlementUltrainfluencePaymentsSyncService,
    SettlementFamestaPaymentsSyncService,
    SettlementCollabglowPaymentsSyncService,
    SettlementBrandsparkhubPaymentsSyncService,
    SettlementAllPaymentsSyncService,
    SettlementFromPayoutSnapshotService,
    SettlementReceivableFromOrdersService,
    SettlementGoogleAdsSpendSyncService,
    SettlementAccountSyncService,
    GoogleAdsClient,
    CryptoService,
    SettlementMonthlyReportService,
  ],
  exports: [
    ReportsService,
    SettlementActualCommissionService,
    SettlementAdSpendService,
    SettlementUsdCnyRateService,
    SettlementPayoutInfoService,
    SettlementReceivableCommissionService,
    SettlementMonthlyReportService,
  ],
})
export class ReportsModule {}
