import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AuthUser, isAdmin, isCompanyWideScope, resolveOwnerUserId } from '../common/ownership.util';
import { PrismaService } from '../prisma/prisma.service';
import { persistPaymentHalvesByAccountOwner } from './settlement-commission-persist.util';
import { monthToDateRange } from './settlement-monthly.util';
import { SettlementReceivableCommissionService } from './settlement-receivable-commission.service';
import { SettlementActualCommissionService } from './settlement-actual-commission.service';
import { aggregateReceivableHalvesFromOrders } from './settlement-receivable-from-orders.util';
import { canEditSettlementActualCommission } from './settlement-report-scope.util';


export interface ReceivableFromOrdersResult {
  month: string;
  filledAccounts: number;
  receivableUsd: number;
  byAccount: Record<string, { usdH1: number; usdH2: number; alias: string; platform: string }>;
}

/**
 * 打款在途读失败时，用本月已通过且未支付的订单佣金补应收。
 * 不含待确认、不含拒付；成功读到在途（含 0）时不要调用。
 */
@Injectable()
export class SettlementReceivableFromOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receivable: SettlementReceivableCommissionService,
    private readonly actual: SettlementActualCommissionService,
  ) {}

  /**
   * 按结算月写入各渠道账号应收上下半月（按下单日归月，仅已通过）。
   * @param onlyAccountIds 只补这些账号；不传则补范围内全部账号
   */
  async fillForMonth(
    user: AuthUser,
    month: string,
    queryUserId?: number,
    onlyAccountIds?: number[],
  ): Promise<ReceivableFromOrdersResult> {
    if (!canEditSettlementActualCommission(user, queryUserId)) {
      throw new ForbiddenException('无权用订单回填该范围的应收佣金');
    }

    const ownerIds = await this.resolveOwnerUserIds(user, queryUserId);
    const onlyIds = onlyAccountIds?.filter((id) => Number.isFinite(id)) ?? [];
    const accounts = await this.prisma.channelAccount.findMany({
      where: {
        ownerUserId: { in: ownerIds },
        isActive: true,
        ...(onlyIds.length ? { id: { in: onlyIds } } : {}),
      },
      include: { platform: true },
      orderBy: { id: 'asc' },
    });
    if (!accounts.length) {
      return { month, filledAccounts: 0, receivableUsd: 0, byAccount: {} };
    }

    const { startDate, endDate } = monthToDateRange(month);
    const gte = new Date(`${startDate}T00:00:00.000Z`);
    const lte = new Date(`${endDate}T23:59:59.999Z`);
    const accountIds = accounts.map((a) => a.id);

    /**
     * 全公司回填不读 rawPayload（体积大、易超时）；按 normalizedStatus 归桶即可。
     * 单员工仍读 _commissionBreakdown，兼容 LH 等同单混状态。
     */
    const companyWide = isCompanyWideScope(user, queryUserId);
    const orders = await this.prisma.affiliateOrder.findMany({
      where: {
        channelAccountId: { in: accountIds },
        orderDate: { gte, lte },
      },
      select: companyWide
        ? {
            channelAccountId: true,
            commission: true,
            orderDate: true,
            confirmDate: true,
            normalizedStatus: true,
          }
        : {
            channelAccountId: true,
            commission: true,
            orderDate: true,
            confirmDate: true,
            normalizedStatus: true,
            rawPayload: true,
          },
    });

    const halves = aggregateReceivableHalvesFromOrders(orders, month);
    if (!Object.keys(halves).length) {
      return { month, filledAccounts: 0, receivableUsd: 0, byAccount: {} };
    }

    await persistPaymentHalvesByAccountOwner(
      this.receivable,
      this.actual,
      user,
      month,
      accounts.map((a) => ({ id: a.id, ownerUserId: a.ownerUserId })),
      halves,
      {},
    );

    const byAccount: ReceivableFromOrdersResult['byAccount'] = {};
    let receivableUsd = 0;
    const accById = new Map(accounts.map((a) => [a.id, a]));
    for (const [id, half] of Object.entries(halves)) {
      const acc = accById.get(Number(id));
      if (!acc) continue;
      const sum = half.usdH1 + half.usdH2;
      receivableUsd += sum;
      byAccount[id] = {
        usdH1: half.usdH1,
        usdH2: half.usdH2,
        alias: acc.affiliateAlias,
        platform: acc.platform.code,
      };
    }

    return {
      month,
      filledAccounts: Object.keys(byAccount).length,
      receivableUsd: Math.round(receivableUsd * 100) / 100,
      byAccount,
    };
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
