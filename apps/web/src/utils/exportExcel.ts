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
  setCell(ws.getCell(2, 1), `日期范围：${startDate} ~ ${endDate}（扁平表，可筛选/排序）`, {
    align: 'left',
    font: { color: { argb: 'FF64748B' }, size: 11 },
  });
  ws.getRow(2).height = 20;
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
 * 导出商家分析：两张扁平表，避免合并单元格导致筛选/排序错乱。
 * - 商家汇总：一行一个商家
 * - 系列明细：一行一条广告系列（含用户、商家ID）
 */
export async function exportMerchantAnalysisExcel(
  items: MerchantAnalysisExportItem[],
  startDate: string,
  endDate: string,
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
  summaryWs.columns = [
    { width: 8 },
    { width: 14 },
    { width: 10 },
    { width: 10 },
    { width: 10 },
    { width: 12 },
    { width: 11 },
    { width: 10 },
    { width: 10 },
    { width: 11 },
    { width: 8 },
    { width: 11 },
    { width: 10 },
    { width: 8 },
  ];

  const detailHeaders = [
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
  const detailWs = wb.addWorksheet('系列明细', {
    views: [{ state: 'frozen', ySplit: 3, activeCell: 'A4' }],
  });
  writeMetaRows(detailWs, '平台商家分析 · 系列明细', startDate, endDate, detailHeaders.length);
  writeHeaderRow(detailWs, 3, detailHeaders);

  let detailIdx = 4;
  let userBand = 0;
  let lastUserKey = '';

  for (const m of items) {
    for (const c of m.campaigns) {
      const userKey = `${m.merchantId}|${c.username}`;
      if (userKey !== lastUserKey) {
        userBand += 1;
        lastUserKey = userKey;
      }
      const bandFill = userBand % 2 === 0 ? USER_BAND_FILL : undefined;
      const rejectionRate =
        c.rejectionRate ??
        (c.commission > 0 ? ((c.rejectedCommission ?? 0) / c.commission) * 100 : 0);
      const row = detailWs.getRow(detailIdx);
      row.height = 20;

      setCell(row.getCell(1), m.merchantId, { align: 'left', fill: bandFill });
      setCell(row.getCell(2), c.username, { align: 'left', fill: bandFill });
      setCell(row.getCell(3), c.affiliateAlias || '—', { align: 'left', fill: bandFill });
      setCell(row.getCell(4), c.campaignName || c.campaignId, { align: 'left', fill: bandFill });
      setCell(row.getCell(5), c.isOnline ? '在线' : '已暂停', { fill: bandFill });
      setCell(row.getCell(6), c.activeDays ?? 0, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(7), c.dailyBudget, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(8), c.impressions, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(9), c.clicks, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(10), c.cost, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(11), c.orderCount, { numFmt: NUM_FMT, fill: bandFill });
      setCell(row.getCell(12), c.commission, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(13), rejectionRate, {
        numFmt: PCT_FMT,
        font: rejectionFont(rejectionRate),
        fill: bandFill,
      });
      setCell(row.getCell(14), c.cr, { numFmt: PCT_FMT, fill: bandFill });
      setCell(row.getCell(15), c.epc, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(16), c.cpc, { numFmt: MONEY_FMT, fill: bandFill });
      setCell(row.getCell(17), c.roi, {
        numFmt: ROI_FMT,
        font: roiFont(c.roi),
        fill: bandFill,
      });
      detailIdx++;
    }
  }

  detailWs.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: Math.max(3, detailIdx - 1), column: detailHeaders.length },
  };
  detailWs.columns = [
    { width: 12 },
    { width: 12 },
    { width: 12 },
    { width: 42 },
    { width: 10 },
    { width: 10 },
    { width: 10 },
    { width: 10 },
    { width: 8 },
    { width: 11 },
    { width: 8 },
    { width: 11 },
    { width: 10 },
    { width: 8 },
    { width: 8 },
    { width: 8 },
    { width: 8 },
  ];

  const buffer = await wb.xlsx.writeBuffer();
  downloadExcelBuffer(buffer, `平台商家分析_${startDate}_${endDate}.xlsx`);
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
