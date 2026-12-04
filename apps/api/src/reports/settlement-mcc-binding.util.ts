/**
 * 将广告数据源（MCC 行）与 Google Ads 连接下的子账号做绑定，供结算按 MCC 拆分广告费。
 */

export interface MccBindingSource {
  id: number;
  name: string;
  linkedCustomerIds: string[];
}

export interface MccBindingConnection {
  mccCustomerId: string;
  customerIds: string[];
}

export interface MccBindingAssignment {
  adSourceId: number;
  linkedCustomerIds: string[];
  reason: 'keep' | 'name_match' | 'order_pair' | 'single_remainder';
}

/**
 * 计算应对哪些 AdDataSource 写入 linkedCustomerIds。
 * 已有绑定的保留；其余按：名称含 MCC 号 → 数量对等按序配对 → 唯一剩余源吃剩余子账号。
 */
export function planMccCustomerBindings(
  sources: MccBindingSource[],
  connections: MccBindingConnection[],
): MccBindingAssignment[] {
  const assignments: MccBindingAssignment[] = [];
  const usedConnectionKeys = new Set<string>();
  const assignedCustomers = new Set<string>();

  const normalized = sources.map((s) => ({
    id: s.id,
    name: (s.name || '').trim(),
    linked: uniqueDigits(s.linkedCustomerIds),
  }));

  for (const src of normalized) {
    if (src.linked.length) {
      src.linked.forEach((id) => assignedCustomers.add(id));
      assignments.push({
        adSourceId: src.id,
        linkedCustomerIds: src.linked,
        reason: 'keep',
      });
    }
  }

  const unbound = normalized.filter((s) => !s.linked.length);
  const connList = connections.map((c) => ({
    key: digits(c.mccCustomerId),
    mccCustomerId: digits(c.mccCustomerId),
    customerIds: uniqueDigits(c.customerIds),
  }));

  /** 1) 数据源名称里带有 MCC 客户号 */
  const stillAfterName: typeof unbound = [];
  for (const src of unbound) {
    const hit = connList.find(
      (c) =>
        c.mccCustomerId.length >= 6 &&
        !usedConnectionKeys.has(c.key) &&
        sourceNameMentionsMcc(src.name, c.mccCustomerId),
    );
    if (!hit) {
      stillAfterName.push(src);
      continue;
    }
    usedConnectionKeys.add(hit.key);
    const ids = hit.customerIds.filter((id) => !assignedCustomers.has(id));
    ids.forEach((id) => assignedCustomers.add(id));
    assignments.push({
      adSourceId: src.id,
      linkedCustomerIds: ids.length ? ids : hit.customerIds,
      reason: 'name_match',
    });
  }

  /** 2) 未绑定源数量 = 未用连接数量：按 id/名称序一一配对 */
  const unusedConns = connList.filter((c) => !usedConnectionKeys.has(c.key));
  if (stillAfterName.length > 0 && stillAfterName.length === unusedConns.length) {
    const sourcesSorted = [...stillAfterName].sort((a, b) => a.id - b.id || a.name.localeCompare(b.name));
    const connsSorted = [...unusedConns].sort((a, b) => a.mccCustomerId.localeCompare(b.mccCustomerId));
    for (let i = 0; i < sourcesSorted.length; i += 1) {
      const src = sourcesSorted[i];
      const conn = connsSorted[i];
      usedConnectionKeys.add(conn.key);
      const ids = conn.customerIds.filter((id) => !assignedCustomers.has(id));
      const linked = ids.length ? ids : conn.customerIds;
      linked.forEach((id) => assignedCustomers.add(id));
      assignments.push({
        adSourceId: src.id,
        linkedCustomerIds: linked,
        reason: 'order_pair',
      });
    }
    return assignments.filter((a) => a.reason !== 'keep');
  }

  /** 3) 只剩一个未绑定源：吃掉尚未分配的全部子账号 */
  const remainingSources = stillAfterName.filter(
    (s) => !assignments.some((a) => a.adSourceId === s.id && a.reason !== 'keep'),
  );
  if (remainingSources.length === 1) {
    const remainder = uniqueDigits(
      connList.flatMap((c) => c.customerIds).filter((id) => !assignedCustomers.has(id)),
    );
    if (remainder.length) {
      remainder.forEach((id) => assignedCustomers.add(id));
      assignments.push({
        adSourceId: remainingSources[0].id,
        linkedCustomerIds: remainder,
        reason: 'single_remainder',
      });
    }
  }

  return assignments.filter((a) => a.reason !== 'keep');
}

function sourceNameMentionsMcc(name: string, mccCustomerId: string): boolean {
  const compact = name.replace(/\D/g, '');
  if (mccCustomerId && compact.includes(mccCustomerId)) return true;
  if (mccCustomerId && name.includes(mccCustomerId)) return true;
  const dashed = mccCustomerId.replace(/(\d{3})(\d{3})(\d+)/, '$1-$2-$3');
  return Boolean(dashed && name.includes(dashed));
}

function digits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

function uniqueDigits(ids: string[]): string[] {
  return [...new Set(ids.map(digits).filter((id) => id.length >= 6))];
}
