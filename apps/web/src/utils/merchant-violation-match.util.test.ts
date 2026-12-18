import assert from 'node:assert/strict';
import {
  buildViolationMatchIndex,
  lookupViolationHint,
  merchantSiteBrandKey,
  normalizeMerchantMatchKey,
} from './merchant-violation-match.util';

assert.equal(normalizeMerchantMatchKey('Autodoc NL'), 'autodoc');
assert.equal(normalizeMerchantMatchKey('Auto Doc'), 'autodoc');
assert.equal(normalizeMerchantMatchKey('Autodoc'), 'autodoc');
assert.equal(merchantSiteBrandKey('https://autodoc.co.uk/'), 'autodoc');
assert.equal(merchantSiteBrandKey('https://www.auto-doc.fr/shop'), 'autodoc');
assert.equal(merchantSiteBrandKey('https://autodoc.nl'), 'autodoc');

const index = buildViolationMatchIndex([
  {
    platformCode: 'linkhaitao',
    mid: '1001',
    name: 'Auto Doc',
    merchantUrl: 'https://www.auto-doc.fr/',
    note: '政策违规',
  },
  {
    platformCode: 'partnermatic',
    mid: '122421',
    name: 'Autodoc',
    merchantUrl: 'https://autodoc.co.uk/',
    note: '',
  },
  {
    platformCode: 'shoplooks',
    mid: '88',
    name: 'Autodoc NL',
    merchantUrl: 'https://autodoc.nl/',
  },
]);

const exact = lookupViolationHint(index, {
  platformCode: 'pm',
  mid: '122421',
  name: 'Autodoc',
  merchantUrl: 'https://autodoc.co.uk/',
});
assert.equal(exact?.kind, 'exact');

const related = lookupViolationHint(index, {
  platformCode: 'rewardoo',
  mid: '122421',
  name: 'Autodoc',
  merchantUrl: 'https://www.autodoc.com/',
});
assert.equal(related?.kind, 'related');
assert.ok(related?.platforms.includes('LH'));
assert.ok(related?.platforms.includes('PM'));
assert.ok(related?.note.includes('其他平台'));

/** 同 MID 不同商家不能跨平台误伤（PM Movida vs RW Autodoc） */
const movida = lookupViolationHint(index, {
  platformCode: 'rewardoo',
  mid: '122421',
  name: 'Movida - Aluguel',
  merchantUrl: 'https://www.movida.com.br/',
});
assert.equal(movida, null);

console.log('merchant-violation-match.util.test.ts: ok');
