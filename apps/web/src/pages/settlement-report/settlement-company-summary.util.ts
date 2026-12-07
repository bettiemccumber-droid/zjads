export type SummaryColumnInput = {
  key: string;
  label: string;
  platformName: string;
  accountHint: string;
  ownerUserId?: number;
  ownerUsername?: string;
};

export type DisplayColumn = SummaryColumnInput & {
  /** 汇总列对应的底层渠道账号 key；细分时即自身 */
  sourceKeys: string[];
};

/**
 * 全公司佣金矩阵：按员工汇总列（默认），避免每个渠道账号各占一列。
 */
export function buildEmployeeSummaryColumns(columns: SummaryColumnInput[]): DisplayColumn[] {
  const groups = new Map<number, { username: string; keys: string[]; labels: string[] }>();
  for (const c of columns) {
    const ownerId = c.ownerUserId;
    if (ownerId == null) {
      groups.set(-Number(c.key) || groups.size, {
        username: c.accountHint || c.label,
        keys: [c.key],
        labels: [c.label],
      });
      continue;
    }
    const g = groups.get(ownerId) ?? {
      username: c.ownerUsername || `用户${ownerId}`,
      keys: [],
      labels: [],
    };
    g.keys.push(c.key);
    g.labels.push(c.label);
    groups.set(ownerId, g);
  }

  return [...groups.entries()].map(([ownerId, g]) => ({
    key: `user:${ownerId}`,
    label: g.username,
    platformName: '员工汇总',
    accountHint: `${g.keys.length} 个渠道 · ${g.labels.slice(0, 4).join(' / ')}${
      g.labels.length > 4 ? '…' : ''
    }`,
    ownerUserId: ownerId > 0 ? ownerId : undefined,
    ownerUsername: g.username,
    sourceKeys: g.keys,
  }));
}

/**
 * 细分：每渠道一列，sourceKeys 仅自身。
 */
export function buildDetailColumns(columns: SummaryColumnInput[]): DisplayColumn[] {
  return columns.map((c) => ({ ...c, sourceKeys: [c.key] }));
}

export type AdSpendSummaryInput = {
  mccLabel: string;
  currency: string;
  librarySpendUsd: number;
  adjustmentUsd: number;
  spendUsd: number;
  ownerUserId?: number;
  ownerUsername?: string;
  adSourceId: number;
};

export type AdSpendSummaryRow = {
  key: string;
  mccLabel: string;
  currency: string;
  librarySpendUsd: number;
  adjustmentUsd: number;
  spendUsd: number;
  ownerUserId?: number;
  mccCount: number;
};

/**
 * 全公司广告费按员工汇总一行。
 */
export function buildEmployeeAdSpendSummary(
  rows: AdSpendSummaryInput[],
  draftBySourceId: Map<
    number,
    { librarySpendUsd: number; adjustmentUsd: number; spendUsd: number }
  >,
): AdSpendSummaryRow[] {
  const groups = new Map<
    number,
    {
      username: string;
      library: number;
      adjustment: number;
      spend: number;
      count: number;
      currencies: Set<string>;
    }
  >();

  for (const r of rows) {
    const ownerId = r.ownerUserId ?? -r.adSourceId;
    const draft = draftBySourceId.get(r.adSourceId);
    const library = draft?.librarySpendUsd ?? r.librarySpendUsd;
    const adjustment = draft?.adjustmentUsd ?? r.adjustmentUsd;
    const spend = draft?.spendUsd ?? r.spendUsd;
    const g = groups.get(ownerId) ?? {
      username: r.ownerUsername || `用户${ownerId}`,
      library: 0,
      adjustment: 0,
      spend: 0,
      count: 0,
      currencies: new Set<string>(),
    };
    g.library += library;
    g.adjustment += adjustment;
    g.spend += spend;
    g.count += 1;
    g.currencies.add(r.currency || 'USD');
    groups.set(ownerId, g);
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  return [...groups.entries()].map(([ownerId, g]) => ({
    key: `user:${ownerId}`,
    mccLabel: g.username,
    currency: g.currencies.size === 1 ? [...g.currencies][0] : '混合',
    librarySpendUsd: round2(g.library),
    adjustmentUsd: round2(g.adjustment),
    spendUsd: round2(g.spend),
    ownerUserId: ownerId > 0 ? ownerId : undefined,
    mccCount: g.count,
  }));
}
