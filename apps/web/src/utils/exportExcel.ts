import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';

export interface MerchantAnalysisExportItem {
  rank: number;
  merchantId: string;
  totalBudget: number;
  totalCost: number;
  totalCommission: number;
  totalRejectedCommission?: number;
  totalOrders: number;
  rejectionRate?: number;
  roi: number;
  campaignCount?: number;
  onlineCampaignCount?: number;
  isOnline?: boolean;
  maxActiveDays?: number;
  campaigns: Array<{
    userId?: number;
    username: string;
    campaignName: string;
    campaignId: string;
    affiliateAlias: string;
    campaignStatus?: string;
    isOnline?: boolean;
    activeDays?: number;
    dailyBudget: number;
    impressions: number;
    clicks: number;
    cost: number;
    orderCount: number;
    commission: number;
    rejectedCommission?: number;
    rejectionRate?: number;
    cr: number;
    epc: number;
    cpc: number;
    roi: number;
  }>;
}

/** 每日广告明细（某商家 + 某人 + 某系列 + 某天） */
export interface MerchantAnalysisDailyExportRow {
  merchantId: string;
  username: string;
  affiliateAlias: string;
  campaignName: string;
  campaignId: string;
  date: string;
  dailyBudget: number;
  impressions: number;
  clicks: number;
  cost: number;
  orderCount: number;
  commission: number;
  rejectedCommission?: number;
  roi: number;
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};

const MONEY_FMT = '$#,##0.00';
const PCT_FMT = '0.00"%"';
const NUM_FMT = '#,##0';
const ROI_FMT = '0.00';

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE2E8F0' },
};

const USER_BAND_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF5F8FC' },
};

/** 同商家聚合 · 商家汇总行（深色条，一眼分开商家） */
const MERCHANT_GROUP_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF334155' },
};

const MERCHANT_GROUP_FONT: Partial<ExcelJS.Font> = {
  bold: true,
  color: { argb: 'FFFFFFFF' },
};

/** 每日广告 · 换人/换商家时的浅底 */
const DAILY_GROUP_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F5F9' },
};

/** ROI 正数绿色 */
function roiFont(roi: number): Partial<ExcelJS.Font> {
  if (roi >= 1) return { color: { argb: 'FF16A34A' }, bold: true };
  if (roi >= 0) return { color: { argb: 'FFCA8A04' } };
  return { color: { argb: 'FFDC2626' } };
}

function rejectionFont(rate: number): Partial<ExcelJS.Font> | undefined {
  if (rate >= 25) return { color: { argb: 'FFDC2626' }, bold: true };
  if (rate >= 10) return { color: { argb: 'FFB91C1C' }, bold: true };
  if (rate > 0) return { color: { argb: 'FFEA580C' } };
  return { color: { argb: 'FF94A3B8' } };
}

/**
 * 写入单元格并应用边框
 */
function setCell(
  cell: ExcelJS.Cell,
  value: ExcelJS.CellValue,
  opts?: {
    font?: Partial<ExcelJS.Font>;
    fill?: ExcelJS.Fill;
    numFmt?: string;
    align?: 'left' | 'center' | 'right';
  },
) {
  cell.value = value;
  cell.border = THIN_BORDER;
  cell.alignment = { vertical: 'middle', horizontal: opts?.align ?? 'center' };
  if (opts?.font) cell.font = opts.font;
  if (opts?.fill) cell.fill = opts.fill;
  if (opts?.numFmt) cell.numFmt = opts.numFmt;
}

function writeHeaderRow(ws: ExcelJS.Worksheet, rowIdx: number, headers: string[]) {
  const row = ws.getRow(rowIdx);
  row.height = 24;
  headers.forEach((label, i) => {
    setCell(row.getCell(i + 1), label, {
      font: { bold: true, color: { argb: 'FF1E293B' } },
      fill: HEADER_FILL,
    });
  });
}

function writeMetaRows(
  ws: ExcelJS.Worksheet,
  title: string,
  startDate: string,
  endDate: string,
  colCount: number,
) {
  ws.mergeCells(1, 1, 1, colCount);
  setCell(ws.getCell(1, 1), title, {
    font: { bold: true, size: 14 },
    align: 'left',
  });
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, colCount);
  setCell(
    ws.getCell(2, 1),
    `日期：${startDate} ~ ${endDate} ｜ 用法：同商家聚合里深色行=商家合计；每日广告用「分组」或商家ID/用户筛选某人某店`,
    {
      align: 'left',
      font: { color: { argb: 'FF64748B' }, size: 11 },
    },
  );
  ws.getRow(2).height = 20;
}

function applyColumnWidths(ws: ExcelJS.Worksheet, widths: number[]) {
  widths.forEach((width, i) => {
    ws.getColumn(i + 1).width = width;
  });
}

/**
 * 触发浏览器下载
 */
function downloadExcelBuffer(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * 导出商家分析（三张表）：
 * 1. 商家汇总 — 一行一个商家
 * 2. 同商家聚合 — 每个商家先汇总行，再挂系列行（无合并单元格，用「行类型」区分）
 * 3. 每日广告 — 某商家+某人+某系列的逐日投放（可按商家ID/用户筛选）
 */
export async function exportMerchantAnalysisExcel(
  items: MerchantAnalysisExportItem[],
  startDate: string,
  endDate: string,
  dailyRows: MerchantAnalysisDailyExportRow[] = [],
): Promise<void> {
  const wb = new ExcelJS.Workbook();

  const summaryHeaders = [
    '排名',
    '商家ID',
    '状态',
    '在线系列',
    '系列数',
    '最长投放天',
    '预算',
    '展示',
    '点击',
    '广告费',
    '订单',
    '佣金',
    '拒付率%',
    'ROI',
  ];
  const summaryWs = wb.addWorksheet('商家汇总', {
    views: [{ state: 'frozen', ySplit: 3, activeCell: 'A4' }],
  });
  writeMetaRows(summaryWs, '平台商家分析 · 商家汇总', startDate, endDate, summaryHeaders.length);
  writeHeaderRow(summaryWs, 3, summaryHeaders);

  let summaryIdx = 4;
  for (const m of items) {
    const totalImpressions = m.campaigns.reduce((s, c) => s + c.impressions, 0);
    const totalClicks = m.campaigns.reduce((s, c) => s + c.clicks, 0);
    const rejectionRate =
      m.rejectionRate ??
      (m.totalCommission > 0
        ? ((m.totalRejectedCommission ?? 0) / m.totalCommission) * 100
        : 0);
    const campaignCount = m.campaignCount ?? m.campaigns.length;
    const onlineCount = m.onlineCampaignCount ?? m.campaigns.filter((c) => c.isOnline).length;
    const row = summaryWs.getRow(summaryIdx);
    row.height = 20;

    setCell(row.getCell(1), m.rank, { numFmt: NUM_FMT });
    setCell(row.getCell(2), m.merchantId, { align: 'left' });
    setCell(row.getCell(3), m.isOnline ? '有在线' : '已停');
    setCell(row.getCell(4), onlineCount, { numFmt: NUM_FMT });
    setCell(row.getCell(5), campaignCount, { numFmt: NUM_FMT });
    setCell(row.getCell(6), m.maxActiveDays ?? 0, { numFmt: NUM_FMT });
    setCell(row.getCell(7), m.totalBudget, { numFmt: MONEY_FMT });
    setCell(row.getCell(8), totalImpressions, { numFmt: NUM_FMT });
    setCell(row.getCell(9), totalClicks, { numFmt: NUM_FMT });
    setCell(row.getCell(10), m.totalCost, { numFmt: MONEY_FMT });
    setCell(row.getCell(11), m.totalOrders, { numFmt: NUM_FMT });
    setCell(row.getCell(12), m.totalCommission, { numFmt: MONEY_FMT });
    setCell(row.getCell(13), rejectionRate, {
      numFmt: PCT_FMT,
      font: rejectionFont(rejectionRate),
    });
    setCell(row.getCell(14), m.roi, { numFmt: ROI_FMT, font: roiFont(m.roi) });
    summaryIdx++;
  }

  summaryWs.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: Math.max(3, summaryIdx - 1), column: summaryHeaders.length },
  };
  applyColumnWidths(summaryWs, [8, 14, 10, 10, 10, 12, 12, 12, 10, 14, 10, 16, 10, 10]);

  const groupHeaders = [
    '行类型',
    '商家ID',
    '用户',
    '渠道账号',
    '广告系列',
    '状态',
    '投放天数',
    '预算',
    '展示',
    '点击',
    '广告费',
    '订单',
    '佣金',
    '拒付率%',
    'CR%',
    'EPC',
    'CPC',
    'ROI',
  ];
  const groupWs = wb.addWorksheet('同商家聚合', {
    views: [{ state: 'frozen', ySplit: 3, activeCell: 'A4' }],
  });
  writeMetaRows(groupWs, '平台商家分析 · 同商家聚合', startDate, endDate, groupHeaders.length);
  writeHeaderRow(groupWs, 3, groupHeaders);

  let groupIdx = 4;
  for (const m of items) {
    const totalImpressions = m.campaigns.reduce((s, c) => s + c.impressions, 0);
    const totalClicks = m.campaigns.reduce((s, c) => s + c.clicks, 0);
    const rejectionRate =
      m.rejectionRate ??
      (m.totalCommission > 0
        ? ((m.totalRejectedCommission ?? 0) / m.totalCommission) * 100
        : 0);
    const cr = totalClicks > 0 ? (m.totalOrders / totalClicks) * 100 : 0;
    const epc = totalClicks > 0 ? m.totalCommission / totalClicks : 0;
    const cpc = totalClicks > 0 ? m.totalCost / totalClicks : 0;
    const fill = MERCHANT_GROUP_FILL;
    const sumFont = MERCHANT_GROUP_FONT;
    const sumRow = groupWs.getRow(groupIdx);
    sumRow.height = 24;

    setCell(sumRow.getCell(1), '【商家】', {
      font: sumFont,
      fill,
      align: 'center',
    });
    setCell(sumRow.getCell(2), m.merchantId, {
      font: sumFont,
      fill,
      align: 'left',
    });
    setCell(sumRow.getCell(3), '', { fill });
    setCell(sumRow.getCell(4), '', { fill });
    setCell(sumRow.getCell(5), `合计 · ${m.campaigns.length} 条系列`, {
      font: sumFont,
      fill,
      align: 'left',
    });
    setCell(sumRow.getCell(6), m.isOnline ? '有在线' : '已停', {
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(7), m.maxActiveDays ?? 0, {
      numFmt: NUM_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(8), m.totalBudget, {
      numFmt: MONEY_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(9), totalImpressions, {
      numFmt: NUM_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(10), totalClicks, {
      numFmt: NUM_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(11), m.totalCost, {
      numFmt: MONEY_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(12), m.totalOrders, {
      numFmt: NUM_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(13), m.totalCommission, {
      numFmt: MONEY_FMT,
      font: sumFont,
      fill,
    });
    setCell(sumRow.getCell(14), rejectionRate, {
      numFmt: PCT_FMT,
      font: {
        bold: true,
        color: rejectionRate >= 10 ? { argb: 'FFFECACA' } : { argb: 'FFFFFFFF' },
      },
      fill,
    });
    setCell(sumRow.getCell(15), cr, { numFmt: PCT_FMT, font: sumFont, fill });
    setCell(sumRow.getCell(16), epc, { numFmt: MONEY_FMT, font: sumFont, fill });
    setCell(sumRow.getCell(17), cpc, { numFmt: MONEY_FMT, font: sumFont, fill });
    setCell(sumRow.getCell(18), m.roi, {
      numFmt: ROI_FMT,
      font: {
        bold: true,
        color:
          m.roi >= 1
            ? { argb: 'FF86EFAC' }
            : m.roi >= 0
              ? { argb: 'FFFDE68A' }
              : { argb: 'FFFECACA' },
      },
      fill,
    });
    groupIdx++;

    let userBand = 0;
    let lastUser = '';
    for (const c of m.campaigns) {
      if (c.username !== lastUser) {
        userBand += 1;
        lastUser = c.username;
      }
      const bandFill = userBand % 2 === 0 ? USER_BAND_FILL : undefined;
      const rowRejection =
        c.rejectionRate ??
        (c.commission > 0 ? ((c.rejectedCommission ?? 0) / c.commission) * 100 : 0);
      const row = groupWs.getRow(groupIdx);
      row.height = 20;

      setCell(row.getCell(1), '系列', { fill: bandFill });
      setCell(row.getCell(2), m.merchantId, { align: 'left', fill: bandFill });
      setCell(row.getCell(3), c.username, {
        align: 'left',
        fill: bandFill,
        font: { bold: true },
      });
      setCell(row.getCell(4), c.affiliateAlias || '', { align: 'left', fill: bandFill });
      setCell(row.getCell(5), `  · ${c.campaignName || c.campaignId}`, {
        align: 'left',
        fill: bandFill,
      });
      setCell(row.getCell(6), c.isOnline ? '在线' : '已暂停', { fill: bandFill });
      setCell(row.getCell(7), c.activeDays ?? 0, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(8), c.dailyBudget, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(9), c.impressions, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(10), c.clicks, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(11), c.cost, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(12), c.orderCount, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(13), c.commission, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(14), rowRejection, {
        numFmt: PCT_FMT,
        font: rejectionFont(rowRejection),
        fill: bandFill,
      });
      setCell(row.getCell(15), c.cr, { numFmt: PCT_FMT, fill: bandFill });
      setCell(row.getCell(16), c.epc, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(17), c.cpc, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(18), c.roi, {
        numFmt: ROI_FMT,
        font: roiFont(c.roi),
        fill: bandFill,
      });
      groupIdx++;
    }
  }

  groupWs.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: Math.max(3, groupIdx - 1), column: groupHeaders.length },
  };
  applyColumnWidths(groupWs, [
    10, 12, 12, 12, 44, 10, 10, 12, 12, 10, 14, 10, 16, 10, 8, 10, 10, 10,
  ]);

  const dailyHeaders = [
    '分组',
    '商家ID',
    '用户',
    '渠道账号',
    '广告系列',
    '日期',
    '预算',
    '展示',
    '点击',
    '广告费',
    '订单',
    '佣金',
    '拒付佣金',
    '拒付率%',
    'ROI',
  ];
  const dailyWs = wb.addWorksheet('每日广告', {
    views: [{ state: 'frozen', ySplit: 3, activeCell: 'A4' }],
  });
  writeMetaRows(dailyWs, '平台商家分析 · 每日广告明细', startDate, endDate, dailyHeaders.length);
  writeHeaderRow(dailyWs, 3, dailyHeaders);

  const sortedDaily = [...dailyRows].sort(
    (a, b) =>
      a.merchantId.localeCompare(b.merchantId) ||
      a.username.localeCompare(b.username, 'zh-CN') ||
      a.campaignName.localeCompare(b.campaignName) ||
      a.date.localeCompare(b.date),
  );

  let dailyIdx = 4;
  let groupBand = 0;
  let lastGroupKey = '';
  for (const d of sortedDaily) {
    const groupKey = `${d.merchantId}|${d.username}`;
    const groupLabel = `商家${d.merchantId} · ${d.username}`;
    if (groupKey !== lastGroupKey) {
      groupBand += 1;
      lastGroupKey = groupKey;
    }
    const bandFill = groupBand % 2 === 0 ? DAILY_GROUP_FILL : undefined;
    const rejected = Number(d.rejectedCommission ?? 0);
    const rejectionRate = d.commission > 0 ? (rejected / d.commission) * 100 : 0;
    const row = dailyWs.getRow(dailyIdx);
    row.height = 20;
    setCell(row.getCell(1), groupLabel, {
      align: 'left',
      fill: bandFill,
      font: { bold: true, color: { argb: 'FF334155' } },
    });
    setCell(row.getCell(2), d.merchantId, { align: 'left', fill: bandFill });
    setCell(row.getCell(3), d.username, { align: 'left', fill: bandFill });
    setCell(row.getCell(4), d.affiliateAlias || '', { align: 'left', fill: bandFill });
    setCell(row.getCell(5), d.campaignName || d.campaignId, { align: 'left', fill: bandFill });
    setCell(row.getCell(6), d.date, { align: 'center', fill: bandFill });
    setCell(row.getCell(7), d.dailyBudget, { numFmt: MONEY_FMT, fill: bandFill });
    setCell(row.getCell(8), d.impressions, { numFmt: NUM_FMT, fill: bandFill });
    setCell(row.getCell(9), d.clicks, { numFmt: NUM_FMT, fill: bandFill });
    setCell(row.getCell(10), d.cost, { numFmt: MONEY_FMT, fill: bandFill });
    setCell(row.getCell(11), d.orderCount, { numFmt: NUM_FMT, fill: bandFill });
    setCell(row.getCell(12), d.commission, { numFmt: MONEY_FMT, fill: bandFill });
    setCell(row.getCell(13), rejected, {
      numFmt: MONEY_FMT,
      font: rejected > 0 ? { color: { argb: 'FFDC2626' } } : undefined,
      fill: bandFill,
    });
    setCell(row.getCell(14), rejectionRate, {
      numFmt: PCT_FMT,
      font: rejectionFont(rejectionRate),
      fill: bandFill,
    });
    setCell(row.getCell(15), d.roi, {
      numFmt: ROI_FMT,
      font: roiFont(d.roi),
      fill: bandFill,
    });
    dailyIdx++;
  }

  dailyWs.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: Math.max(3, dailyIdx - 1), column: dailyHeaders.length },
  };
  applyColumnWidths(dailyWs, [22, 12, 12, 10, 42, 12, 12, 12, 10, 14, 10, 16, 12, 10, 10]);

  const buffer = await wb.xlsx.writeBuffer();
  downloadExcelBuffer(buffer, `平台商家分析_三表_${startDate}_${endDate}.xlsx`);
}

export interface PlatformOverviewExportData {
  users: {
    total: number;
    active: number;
    channelAccountCount: number;
    adSourceCount: number;
  };
  orders: {
    orderCount: number;
    totalCommission: number;
    pendingCommission: number;
    rejectedCommission: number;
  };
  ads: {
    totalAdSpend: number;
    impressions: number;
    clicks: number;
    overallRoi: number;
  };
  revenue: {
    totalCommission: number;
    totalAdSpend: number;
    profit: number;
  };
  byEmployee: Array<{
    username: string;
    orderCount: number;
    totalCommission: number;
    totalAdSpend: number;
    profit: number;
    roi: number;
    rejectedCommission: number;
  }>;
}

/**
 * 导出平台概览为 Excel（汇总指标 + 员工对比）
 */
export function exportPlatformOverviewExcel(
  data: PlatformOverviewExportData,
  startDate: string,
  endDate: string,
): void {
  const summaryRows = [
    { 指标: '总用户', 数值: data.users.total },
    { 指标: '活跃员工', 数值: data.users.active },
    { 指标: '平台账号', 数值: data.users.channelAccountCount },
    { 指标: '广告 Sheet', 数值: data.users.adSourceCount },
    { 指标: '总订单', 数值: data.orders.orderCount },
    { 指标: '总佣金', 数值: data.orders.totalCommission },
    { 指标: '待确认佣金', 数值: data.orders.pendingCommission },
    { 指标: '失效/拒绝佣金', 数值: data.orders.rejectedCommission },
    { 指标: '总广告费', 数值: data.ads.totalAdSpend },
    { 指标: '展示', 数值: data.ads.impressions },
    { 指标: '点击', 数值: data.ads.clicks },
    { 指标: '整体 ROI', 数值: data.ads.overallRoi },
    { 指标: '净利润', 数值: data.revenue.profit },
  ];

  const employeeRows = data.byEmployee.map((e) => ({
    员工: e.username,
    订单: e.orderCount,
    佣金: e.totalCommission,
    广告费: e.totalAdSpend,
    利润: e.profit,
    ROI: e.roi,
    失效佣金: e.rejectedCommission,
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), '平台汇总');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(employeeRows), '员工对比');
  XLSX.writeFile(wb, `平台统计_${startDate}_${endDate}.xlsx`);
}
