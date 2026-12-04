import assert from 'assert';
import { planMccCustomerBindings } from './settlement-mcc-binding.util';

const nameMatch = planMccCustomerBindings(
  [
    { id: 1, name: '陈吉男mcc-1 1234567890', linkedCustomerIds: [] },
    { id: 2, name: '其它', linkedCustomerIds: ['1111111111'] },
  ],
  [
    { mccCustomerId: '1234567890', customerIds: ['2222222222', '3333333333'] },
    { mccCustomerId: '9999999999', customerIds: ['1111111111'] },
  ],
);
assert.strictEqual(nameMatch.length, 1);
assert.strictEqual(nameMatch[0].adSourceId, 1);
assert.strictEqual(nameMatch[0].reason, 'name_match');
assert.deepStrictEqual(nameMatch[0].linkedCustomerIds, ['2222222222', '3333333333']);

const paired = planMccCustomerBindings(
  [
    { id: 10, name: 'mcc-a', linkedCustomerIds: [] },
    { id: 20, name: 'mcc-b', linkedCustomerIds: [] },
  ],
  [
    { mccCustomerId: '1000000001', customerIds: ['8111111111'] },
    { mccCustomerId: '1000000002', customerIds: ['8222222222'] },
  ],
);
assert.strictEqual(paired.length, 2);
assert.strictEqual(paired[0].reason, 'order_pair');
assert.strictEqual(paired[1].reason, 'order_pair');
assert.deepStrictEqual(
  paired.map((p) => p.linkedCustomerIds).sort((a, b) => a[0].localeCompare(b[0])),
  [['8111111111'], ['8222222222']],
);

const single = planMccCustomerBindings(
  [{ id: 3, name: 'only', linkedCustomerIds: [] }],
  [
    { mccCustomerId: '2000000001', customerIds: ['9111111111'] },
    { mccCustomerId: '2000000002', customerIds: ['9222222222'] },
  ],
);
assert.strictEqual(single.length, 1);
assert.strictEqual(single[0].reason, 'single_remainder');
assert.deepStrictEqual(single[0].linkedCustomerIds.sort(), ['9111111111', '9222222222']);

const keep = planMccCustomerBindings(
  [{ id: 5, name: 'bound', linkedCustomerIds: ['9999999999'] }],
  [{ mccCustomerId: '3000000001', customerIds: ['8888888888'] }],
);
assert.deepStrictEqual(keep, []);

console.log('settlement-mcc-binding.util.test.ts: ok');
