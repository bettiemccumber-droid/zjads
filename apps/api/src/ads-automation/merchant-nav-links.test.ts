import assert from 'assert';
import {
  assignUniqueSitelinkUrls,
  isMerchantHomepageUrl,
  normalizePageKey,
  sitelinkPageScore,
  sitelinkTextContradictsPage,
  sitelinkTextMatchesPage,
} from './ads-automation.util';
import { extractMerchantNavLinks } from './merchant-page-images';

const html = `
<html><body>
  <a href="/get-a-quote">Get a Quote</a>
  <a href="https://www.1800gotjunk.com/what-we-take">What We Take</a>
  <a href="/how-it-works">How It Works</a>
  <a href="https://other.com/x">External</a>
  <a href="/">Home</a>
  <a href="#top">Skip</a>
</body></html>
`;

const links = extractMerchantNavLinks(html, 'http://www.1800gotjunk.com/');
assert.strictEqual(links.length, 3);
assert.ok(links.some((item) => item.url.includes('/get-a-quote')));
assert.ok(links.every((item) => !normalizePageKey(item.url).endsWith('1800gotjunk.com/')));

// 国家子域登记、页面落在 ccTLD 时，仍算同站内链（Rusty：au.rusty.com → rusty.com.au）
const rustyHtml = `
<html><body>
  <a href="https://rusty.com.au/collections/boardshorts">Boardshorts</a>
  <a href="https://au.rusty.com/collections/bikinis">Bikinis</a>
  <a href="https://other.com/x">External</a>
</body></html>
`;
const rustyLinks = extractMerchantNavLinks(rustyHtml, 'https://au.rusty.com/');
assert.ok(rustyLinks.some((item) => item.url.includes('rusty.com.au/collections/boardshorts')));
assert.ok(rustyLinks.some((item) => item.url.includes('au.rusty.com/collections/bikinis')));
assert.ok(!rustyLinks.some((item) => item.url.includes('other.com')));
const rustyAssigned = assignUniqueSitelinkUrls(
  [
    { linkText: 'Home', description1: 'a', description2: 'b', finalUrl: '', verified: false },
    { linkText: 'Boardshorts', description1: 'a', description2: 'b', finalUrl: '', verified: false },
  ],
  'https://au.rusty.com/',
  [{ url: 'https://rusty.com.au/collections/boardshorts', label: 'Boardshorts' }],
);
assert.ok(isMerchantHomepageUrl(rustyAssigned[0].finalUrl, 'https://au.rusty.com/'));
assert.ok(rustyAssigned.some((item) => item.finalUrl.includes('rusty.com.au/collections/boardshorts')));

const sitelinks = assignUniqueSitelinkUrls(
  [
    { linkText: 'Get a Quote', description1: 'a', description2: 'b', finalUrl: '', verified: false },
    { linkText: 'What We Take', description1: 'a', description2: 'b', finalUrl: '', verified: false },
    { linkText: 'How It Works', description1: 'a', description2: 'b', finalUrl: '', verified: false },
  ],
  'http://www.1800gotjunk.com/',
  links,
);

assert.strictEqual(new Set(sitelinks.map((item) => normalizePageKey(item.finalUrl))).size, 3);
assert.strictEqual(normalizePageKey(sitelinks[0].finalUrl), normalizePageKey('http://www.1800gotjunk.com/'));
assert.ok(sitelinks.some((item) => item.finalUrl.includes('what-we-take')));
assert.ok(sitelinks.some((item) => item.finalUrl.includes('how-it-works')));
assert.ok(sitelinks.every((item) => item.finalUrl && !item.verified));
// 第 1 条固定官网；Get a Quote 文案在官网上，报价页留给文案对得上的行
assert.ok(/quote/i.test(sitelinks[0].linkText));

// 真实页不够时少生成，禁止 invent 假路径
const scarce = assignUniqueSitelinkUrls(
  [
    { linkText: 'Home', description1: 'a', description2: 'b', finalUrl: '', verified: false },
    { linkText: 'Quote', description1: 'a', description2: 'b', finalUrl: '', verified: false },
    { linkText: 'Extra 1', description1: 'a', description2: 'b', finalUrl: 'https://www.1800gotjunk.com/made-up-path', verified: false },
    { linkText: 'Extra 2', description1: 'a', description2: 'b', finalUrl: '', verified: false },
  ],
  'http://www.1800gotjunk.com/',
  [{ url: 'http://www.1800gotjunk.com/get-a-quote', label: 'Get a Quote' }],
);
assert.strictEqual(scarce.length, 2);
assert.strictEqual(normalizePageKey(scarce[0].finalUrl), normalizePageKey('http://www.1800gotjunk.com/'));
assert.ok(scarce[1].finalUrl.includes('get-a-quote'));
assert.ok(scarce.every((item) => !/made-up-path/i.test(item.finalUrl)));

const menuBurlington = 'https://www.thistle.co/menu/?kitchenName=Burlington';
const nextWeekBurlington = 'https://www.thistle.co/next-weeks-menu/?kitchenName=Burlington';
const nextWeekVacaville = 'https://www.thistle.co/next-weeks-menu/?kitchenName=Vacaville&utm_source=ads';
assert.notStrictEqual(normalizePageKey(menuBurlington), normalizePageKey(nextWeekBurlington));
assert.notStrictEqual(normalizePageKey(nextWeekBurlington), normalizePageKey(nextWeekVacaville));
assert.strictEqual(
  normalizePageKey(nextWeekVacaville),
  normalizePageKey('https://www.thistle.co/next-weeks-menu/?utm_source=ads&kitchenName=Vacaville'),
);

// 门店查询不是购买页；礼盒文案不能硬塞商品列表
assert.ok(sitelinkPageScore('https://algaecookingclub.com/store-locator', 'Find Stores') < 0);
assert.ok(sitelinkPageScore('https://algaecookingclub.com/products', 'Shop') >= 3);
assert.equal(
  sitelinkTextMatchesPage('Gift Sets', { url: 'https://algaecookingclub.com/products', label: 'Shop' }),
  false,
);
assert.equal(
  sitelinkTextMatchesPage('All Products', {
    url: 'https://algaecookingclub.com/store-locator',
    label: 'Find Stores',
  }),
  false,
);
assert.equal(
  sitelinkTextMatchesPage('New Arrivals', {
    url: 'https://algaecookingclub.com/products-new',
    label: 'New',
  }),
  true,
);
assert.equal(
  sitelinkTextContradictsPage('Gift Sets', {
    url: 'https://algaecookingclub.com/products',
    label: 'Shop',
  }),
  true,
);
assert.equal(
  sitelinkTextContradictsPage('All Products', {
    url: 'https://algaecookingclub.com/store-locator',
    label: 'Find Stores',
  }),
  true,
);
assert.equal(
  sitelinkTextContradictsPage('Mua ngay', {
    url: 'https://algaecookingclub.com/products',
    label: 'Shop',
  }),
  false,
);

const algae = assignUniqueSitelinkUrls(
  [
    {
      linkText: 'Algae Cooking Oil',
      description1: 'Premium algae oil',
      description2: 'High heat cooking',
      finalUrl: 'https://www.algaecookingclub.com/',
      verified: false,
    },
    {
      linkText: 'Gift Sets',
      description1: 'Curated oil sets',
      description2: 'Ready to ship',
      finalUrl: 'https://algaecookingclub.com/products',
      verified: false,
    },
    {
      linkText: 'New Arrivals',
      description1: 'Latest products',
      description2: 'Just added',
      finalUrl: 'https://algaecookingclub.com/products-new',
      verified: false,
    },
    {
      linkText: 'All Products',
      description1: 'Browse full lineup',
      description2: 'Singles and bundles',
      finalUrl: 'https://algaecookingclub.com/store-locator',
      verified: false,
    },
  ],
  'https://www.algaecookingclub.com/',
  [
    { url: 'https://algaecookingclub.com/products', label: 'Shop' },
    { url: 'https://algaecookingclub.com/products-new', label: 'New' },
    { url: 'https://algaecookingclub.com/store-locator', label: 'Find Stores' },
  ],
);
assert.strictEqual(normalizePageKey(algae[0].finalUrl), normalizePageKey('https://www.algaecookingclub.com/'));
assert.ok(algae.every((item) => !/store-locator/i.test(item.finalUrl)), '全部产品不得落到门店页');
assert.ok(!algae.some((item) => /gift sets/i.test(item.linkText)), '礼盒文案对不上真实页时应丢弃');
assert.ok(algae.some((item) => /products-new/i.test(item.finalUrl)));
assert.ok(algae.length >= 2 && algae.length <= 4);

console.log('merchant-nav-links.test ok');
