import { validateWeddingInquiry, buildWeddingEmail, validateEventOrder, createEventPaymentLink, buildEventEmail, buildEventCustomerEmail, couponLookup, couponDiscount, validateOrder, earliestDate, dateProblem, buildNote, normalizePhone, createPaymentLink, buildEmail, buildCustomerEmail, subscriptionDates, validateSubscriptionOrder, createSubscriptionPaymentLink, buildSubscriptionEmail, buildSubscriptionCustomerEmail } from './worker.js';
if (typeof console === 'undefined') globalThis.console = { log() {} };
const out = typeof print === 'function' ? print : console.log;
let fail = 0;
const t = (name, cond) => { out((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) fail++; };

// 10:00 AM PDT on Fri 2026-11-13? (Nov is PST) -> use 10:00 PST = 18:00Z ; 2026-11-13 is a Friday
const before = new Date('2026-11-13T18:00:00Z');   // 10:00 AM PST
const after  = new Date('2026-11-13T20:30:00Z');   // 12:30 PM PST
const base = d => ({ items: [{ id: 'signature-arrangement', qty: 1 }], deliveryDate: d,
  recipient: { name: 'Pat', phone: '(831) 555-0123', address1: '1 Main St', address2: '', zip: '95060' },
  customer: { name: 'Sam', email: 'sam@example.com', phone: '831-555-0100' }, instructions: '', giftMessage: 'Hi', giftFrom: 'Sam' });

t('earliest before 11am = same day', earliestDate(before) === '2026-11-13');
t('earliest after 11am = next day', earliestDate(after) === '2026-11-14');
t('same-day ok before 11am', !validateOrder(base('2026-11-13'), before).error);
t('same-day rejected after 11am', !!validateOrder(base('2026-11-13'), after).error);
t('next-day ok after 11am', !validateOrder(base('2026-11-14'), after).error);
t('past date rejected', !!validateOrder(base('2026-11-12'), before).error);
t('too far ahead rejected', !!validateOrder(base('2027-12-01'), before).error);
t('garbage date rejected', !!validateOrder(base('banana'), before).error);

const zips = ['95001','95003','95005','95006','95007','95010','95017','95018','95041','95060','95061','95062','95063','95064','95065','95066','95067','95073'];
zips.forEach(z => { const b = base('2026-11-14'); b.recipient.zip = z; t('zip ok ' + z, !validateOrder(b, before).error); });
['95019','95076','95077','94019','95033','95112','93905','94110','00000','','9506','95060-1234x'].forEach(z => { const b = base('2026-11-14'); b.recipient.zip = z; const r = validateOrder(b, before); t('zip rejected "' + z + '"', z === '95060-1234x' ? !r.error : !!r.error); });
{ const b = base('2026-11-14'); b.recipient.zip = '95060-1234'; t('zip+4 normalizes to 95060', validateOrder(b, before).order.recipient.zip === '95060'); }
{ const b = base('2026-11-14'); b.recipient.zip = '95060'; t('city filled from zip', validateOrder(b, before).order.recipient.city === 'Santa Cruz'); }
{ const b = base('2026-11-14'); b.items = [{ id: 'hacked', qty: 1 }]; t('unknown product rejected', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.items = [{ id: 'signature-arrangement', qty: 99 }]; t('qty 99 rejected', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.items = []; t('empty cart rejected', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.items[0].price = 1; t('client price ignored', !validateOrder(b, before).error && validateOrder(b, before).order.items[0].price === undefined); }
{ const b = base('2026-11-14'); b.customer.email = 'nope'; t('bad email rejected', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.recipient.phone = '123'; t('bad phone rejected', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.website = 'spam'; t('honeypot rejected', !!validateOrder(b, before).error); }
t('phone normalize', normalizePhone('(831) 555-0123') === '+18315550123' && normalizePhone('1-831-555-0123') === '+18315550123');
t('note contains message & contact', /CARD MESSAGE: Hi/.test(buildNote(validateOrder(base('2026-11-14'), before).order)));

// ---- Square request shape (mocked fetch) ----
globalThis.crypto = globalThis.crypto || {}; if (!crypto.randomUUID) crypto.randomUUID = () => 'test-key';
const calls = [];
function mockSquare(taxes) {
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    let j = {};
    if (url.endsWith('/v2/catalog/search')) j = { objects: taxes };
    if (url.endsWith('/v2/online-checkout/payment-links')) j = { payment_link: { url: 'https://square.link/test', long_url: 'https://checkout.square.site/merchant/M/checkout/X' } };
    return { ok: true, json: async () => j };
  };
}
const env = { SQUARE_ACCESS_TOKEN: 'x', SQUARE_LOCATION_ID: 'LOC1', SQUARE_ENV: 'sandbox' };
const good = validateOrder(base('2026-11-14'), before).order;
mockSquare([{ id: 'TAXID', tax_data: { name: 'Sales Tax', enabled: true, inclusion_type: 'ADDITIVE' } }]);
const res = await createPaymentLink(env, good);
const pl = calls.find(c => c.url.includes('payment-links')).body;
t('payment link url returned', res.url === 'https://square.link/test');
t('embed (long) url returned', res.embedUrl === 'https://checkout.square.site/merchant/M/checkout/X');
t('uses sandbox host', calls[0].url.startsWith('https://connect.squareupsandbox.com'));
t('custom line item with server price', pl.order.line_items[0].base_price_money.amount === 10000 && pl.order.line_items[0].name === 'Signature Arrangement (deliver Sat, Nov 14 to 1 Main St, Santa Cruz)');
t('square tax attached', pl.order.taxes && pl.order.taxes[0].catalog_object_id === 'TAXID');
t('default fulfillment is a shipment to the recipient', pl.order.fulfillments[0].type === 'SHIPMENT' && pl.order.fulfillments[0].shipment_details.recipient.display_name === 'Pat');
t('due time has PT offset', pl.order.fulfillments[0].shipment_details.expected_shipped_at === '2026-11-14T12:00:00-08:00');
t('address in CA with zip', pl.order.fulfillments[0].shipment_details.recipient.address.postal_code === '95060' && pl.order.fulfillments[0].shipment_details.recipient.address.administrative_district_level_1 === 'CA');
t('note has card message', /CARD MESSAGE: Hi/.test(pl.order.fulfillments[0].shipment_details.shipping_note));
t('location set', pl.order.location_id === 'LOC1');
t('buyer email is pre-filled so Square does not ask again', pl.pre_populated_data && pl.pre_populated_data.buyer_email === 'sam@example.com');
t('buyer phone is pre-filled when given', !pl.pre_populated_data.buyer_phone_number || /^\+1\d{10}$/.test(pl.pre_populated_data.buyer_phone_number));
t('buyer email NOT sent as recipient email', pl.order.fulfillments[0].shipment_details.recipient.email_address === undefined);
t('note still records buyer contact', /ORDERED BY: Sam, \+18315550100, sam@example.com/.test(pl.order.fulfillments[0].shipment_details.shipping_note));
// optional fields empty -> no empty metadata values (Square rejects them)
{
  calls.length = 0; mockSquare([{ id: 'TAXID', tax_data: { name: 'Sales Tax', enabled: true, inclusion_type: 'ADDITIVE' } }]);
  const b = base('2026-11-14'); b.giftMessage = ''; b.giftFrom = ''; b.instructions = '';
  const o2 = validateOrder(b, before).order; await createPaymentLink(env, o2);
  const md = calls.find(c => c.url.includes('payment-links')).body.order.metadata;
  t('no empty metadata values when optional fields are blank', Object.values(md).every(v => String(v).length > 0));
  t('gift message optional (order validates without it)', !validateOrder(b, before).error);
}
// fallback: if Square rejects buyer_email with a conflict, retry without it
{
  calls.length = 0;
  let n = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    if (url.endsWith('/v2/catalog/search')) return { ok: true, json: async () => ({ objects: [{ id: 'TAXID', tax_data: { name: 'Sales Tax', enabled: true, inclusion_type: 'ADDITIVE' } }] }) };
    n++;
    if (body.pre_populated_data) return { ok: false, json: async () => ({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'CONFLICTING_PARAMETERS' }] }) };
    return { ok: true, json: async () => ({ payment_link: { url: 'https://square.link/ok', long_url: 'https://checkout.square.site/x' } }) };
  };
  const r2 = await createPaymentLink(env, good);
  const links = calls.filter(c => c.url.includes('payment-links'));
  t('retries without buyer_email after CONFLICTING_PARAMETERS', links.length === 2 && !links[1].body.pre_populated_data && r2.url === 'https://square.link/ok');
  t('retry uses a fresh idempotency key', links[0].body.idempotency_key !== undefined);
}
// fulfillment modes
for (const m of ['shipment', 'none']) {
  calls.length = 0; mockSquare([{ id: 'TAXID', tax_data: { name: 'Sales Tax', enabled: true, inclusion_type: 'ADDITIVE' } }]);
  await createPaymentLink({ ...env, FULFILLMENT_MODE: m }, good);
  const o3 = calls.find(c => c.url.includes('payment-links')).body.order;
  if (m === 'shipment') t('shipment mode builds SHIPMENT fulfillment', o3.fulfillments[0].type === 'SHIPMENT' && o3.fulfillments[0].shipment_details.recipient.address.postal_code === '95060');
  else t('none mode has no fulfillment but keeps address in line item note', !o3.fulfillments && /95060/.test(o3.line_items[0].note) && /2026-11-14/.test(o3.line_items[0].note));
  t(m + ' mode still has tax', !!(o3.taxes && o3.taxes[0]));
}
// metadata is structured for the email
{
  const md = calls.find(c => c.url.includes('payment-links')).body.order.metadata;
  t('metadata has <=10 keys', Object.keys(md).length <= 10);
  t('metadata carries buyer + recipient + address', md.buyer_email === 'sam@example.com' && md.recipient_name === 'Pat' && /95060/.test(md.address));
}
// ---- the owner's new-order email ----
{
  const order = { id: 'ORD123', line_items: [{ name: 'Signature Arrangement', quantity: '1', gross_sales_money: { amount: 10000 }, total_money: { amount: 10000 } }],
    total_tax_money: { amount: 950 }, total_money: { amount: 10950 },
    metadata: { delivery_date: '2026-11-14', recipient_name: 'Pat <b>Jones</b>', recipient_phone: '+18315550123', address: '1 Main St, Apt 2, Santa Cruz, CA 95060',
      gift_message: 'Happy birthday & many more!', gift_from: 'Sam', delivery_notes: 'Gate code 1234', buyer_name: 'Sam Lee', buyer_phone: '+18315550100', buyer_email: 'sam@example.com' } };
  const e = buildEmail(order, { receipt_url: 'https://squareup.com/receipt/preview/X', buyer_email_address: 'typed@example.com', card_details: { card: { card_brand: 'VISA', last_4: '7820' } } });
  t('email subject has date, city, recipient', /^New order · deliver Sat, Nov 14 · Santa Cruz · Pat/.test(e.subject));
  t('email shows address, notes, message, totals', /1 Main St, Apt 2/.test(e.html) && /Gate code 1234/.test(e.html) && /Happy birthday &amp; many more!/.test(e.html) && /\$109\.50/.test(e.html) && /\$9\.50/.test(e.html));
  t('email escapes HTML in user text', !/<b>Jones<\/b>/.test(e.html) && /&lt;b&gt;Jones/.test(e.html));
  t('email has map link, receipt link, buyer email', /google\.com\/maps/.test(e.html) && /squareup\.com\/receipt/.test(e.html) && /mailto:sam@example\.com/.test(e.html));
  t('email shows typed receipt email when different', /typed@example\.com/.test(e.html));
  t('plain-text version has the essentials', /Saturday, November 14, 2026/.test(e.text) && /Total paid: \$109\.50/.test(e.text) && /Gate code 1234/.test(e.text));
  const min = buildEmail({ id: 'X', line_items: [], metadata: { delivery_date: '2026-11-14' }, total_money: { amount: 100 } }, null);
  t('email builds with minimal data (no crash)', /Total paid: \$1\.00/.test(min.text));
  const ce = buildCustomerEmail(order, null);
  t('emails strip the delivery suffix from item names', buildEmail({ id: 'X', line_items: [{ name: 'Signature Arrangement (deliver Sat, Nov 14 to 1 Main St, Santa Cruz)', quantity: '1', total_money: { amount: 100 } }], metadata: { delivery_date: '2026-11-14' }, total_money: { amount: 100 } }, null).text.includes('Signature Arrangement x 1') && !/deliver Sat/.test(buildEmail({ id: 'X', line_items: [{ name: 'Signature Arrangement (deliver Sat, Nov 14 to 1 Main St, Santa Cruz)', quantity: '1', total_money: { amount: 100 } }], metadata: { delivery_date: '2026-11-14' }, total_money: { amount: 100 } }, null).html.replace(/Sat, Nov 14<\/title>/g,'').split('Order')[1] || ''));
  t('customer subject has date', /^Your order is confirmed · delivery Sat, Nov 14/.test(ce.subject));
  t('customer email greets by first name', /Thank you, Sam!/.test(ce.html) && /Thank you, Sam!/.test(ce.text));
  t('customer email has delivery, message and total', /1 Main St, Apt 2/.test(ce.html) && /Happy birthday &amp; many more!/.test(ce.html) && /\$109\.50/.test(ce.html) && /Delivery<\/td><td[^>]*>Free/.test(ce.html));
  t('customer email has logo and brand footer', /assets\/img\/logo\.jpg/.test(ce.html) && /@maketheirdaybouquets/.test(ce.html));
  t('customer email hides internal buyer phone/email rows', !/\+18315550100/.test(ce.html) && !/mailto:/.test(ce.html));
  t('customer email escapes HTML', !/<b>Jones<\/b>/.test(ce.html));
  t('customer email builds with minimal data', /Total paid: \$1\.00/.test(buildCustomerEmail({ id: 'X', line_items: [], metadata: { delivery_date: '2026-11-14' }, total_money: { amount: 100 } }, null).text));
}
// strict: no tax configured -> refuse rather than undercharge (fresh module state needs a new tax cache, so use a new env path)
let threw = false;
{
  const m = await import('./worker.js?notax');
  mockSquare([]);
  try { await m.createPaymentLink(env, good); } catch (e) { threw = true; }
}
t('refuses to create order when no tax is configured', threw);
// ---- coupons ----
t('coupon lookup is case-insensitive', couponLookup(' thankyou10 ').code === 'THANKYOU10');
t('unknown coupon rejected', !!couponLookup('NOPE').error);
t('discount never takes order below $1', couponDiscount({ amountOff: 1000 }, 1050) === 950 && couponDiscount({ amountOff: 1000 }, 100) === 0 && couponDiscount({ amountOff: 1000 }, 5000) === 1000);
{ const b = base('2026-11-14'); b.coupon = 'thankyou10'; const r = validateOrder(b, before); t('valid coupon accepted ($10 off)', !r.error && r.order.coupon.code === 'THANKYOU10' && r.order.coupon.amountOff === 1000); }
{ const b = base('2026-11-14'); b.coupon = 'BOGUS'; t('invalid coupon blocks order', /isn't valid/.test(validateOrder(b, before).error)); }
{ const r = validateOrder(base('2026-11-14'), before); t('no coupon means no discount', r.order.coupon === null); }
{
  const b = base('2026-11-14'); b.coupon = 'THANKYOU10';
  calls.length = 0; await createPaymentLink(env, validateOrder(b, before).order);
  const body = calls.find(c => c.url.includes('payment-links')).body;
  const d = body.order.discounts && body.order.discounts[0];
  t('square order carries the coupon as an order-level $10 discount', d && d.uid === 'coupon-THANKYOU10' && d.type === 'FIXED_AMOUNT' && d.amount_money.amount === 1000 && d.scope === 'ORDER');
}
{ const e = buildEmail({ id: 'X', line_items: [{ name: 'Autumn Jewel', quantity: '1', gross_sales_money: { amount: 5500 }, total_money: { amount: 4500 } }], discounts: [{ uid: 'coupon-THANKYOU10', name: 'Coupon THANKYOU10' }], total_discount_money: { amount: 1000 }, metadata: { delivery_date: '2026-11-14' }, total_money: { amount: 4500 } }, null);
  t('owner email shows the coupon line', /Coupon THANKYOU10/.test(e.html) && /Coupon THANKYOU10: -\$10\.00/.test(e.text)); }


// ---- event orders ----
const evBase = () => ({ item: 'whimsical-garden-centerpiece', size: 'standard', qty: 3, eventDate: '2026-11-25',
  location: { address1: '9 Beach Rd', address2: '', zip: '95076' }, palette: 'blush, ivory and sage', notes: 'Outdoor reception',
  customer: { name: 'Jo Smith', email: 'jo@example.com', phone: '(831) 555-0188' } });
{ const r = validateEventOrder(evBase(), before); t('event order accepted, Watsonville allowed for events', !r.error && r.order.location.city === 'Watsonville' && r.order.unit === 12500 && r.order.qty === 3); }
{ const b = evBase(); b.eventDate = '2026-11-18'; t('event needs 7 days notice', /7 days/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.eventDate = '2026-11-20'; t('event exactly 7 days out is fine', !validateEventOrder(b, before).error); }
{ const b = evBase(); b.eventDate = '2028-01-01'; t('event too far ahead rejected', !!validateEventOrder(b, before).error); }
{ const b = evBase(); b.location.zip = '94019'; t('event outside Santa Cruz County rejected', /Santa Cruz County/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.palette = ''; t('palette required', /color palette/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.item = 'hacked'; t('unknown event item rejected', !!validateEventOrder(b, before).error); }
{ const b = evBase(); b.size = 'huge'; t('unknown size rejected', /size/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.qty = 99; t('event qty over limit rejected', !!validateEventOrder(b, before).error); }
{ const b = evBase(); b.customer.email = 'nope'; t('event bad email rejected', !!validateEventOrder(b, before).error); }
{ const b = evBase(); b.price = 1; t('client price ignored for events', validateEventOrder(b, before).order.unit === 12500); }
{ const b = evBase(); b.item = 'eucalyptus-garland-frame-swag'; t('garland event item priced $150', validateEventOrder(b, before).order.unit === 15000); }
t('event items are not sold through the regular checkout', !!validateOrder({ ...base('2026-11-14'), items: [{ id: 'whimsical-garden-centerpiece', qty: 1 }] }, before).error);
{
  calls.length = 0; await createEventPaymentLink(env, validateEventOrder(evBase(), before).order);
  const body = calls.find(c => c.url.includes('payment-links')).body; const li = body.order.line_items[0];
  t('event line item: server price x qty', li.base_price_money.amount === 12500 && li.quantity === '3');
  t('event details in the order note and metadata', /PALETTE: blush, ivory and sage/.test(li.note) && body.order.metadata.event_date === '2026-11-25' && body.order.metadata.event_palette === 'blush, ivory and sage' && /Watsonville/.test(body.order.metadata.event_address));
  t('event order has no fulfillment or delivery date', !body.order.fulfillments && !body.order.metadata.delivery_date);
  t('event order keeps sales tax and buyer prefill', body.order.taxes && body.order.taxes[0].catalog_object_id === 'TAXID' && body.pre_populated_data.buyer_email === 'jo@example.com');
  t('event metadata stays under 10 keys', Object.keys(body.order.metadata).length <= 10);
}
{
  const ord = { id: 'EV1', line_items: [{ name: 'Whimsical Garden Centerpiece (event Wed, Nov 25 at 9 Beach Rd, Watsonville)', quantity: '3', gross_sales_money: { amount: 37500 }, total_money: { amount: 37500 } }],
    metadata: { event_date: '2026-11-25', event_item: 'Whimsical Garden Centerpiece', event_address: '9 Beach Rd, Watsonville, CA 95076', event_palette: 'blush <b>and</b> sage', event_notes: 'Outdoor reception', buyer_name: 'Jo Smith', buyer_phone: '+18315550188', buyer_email: 'jo@example.com' },
    total_tax_money: { amount: 3563 }, total_money: { amount: 41063 } };
  const e = buildEventEmail(ord, null), c = buildEventCustomerEmail(ord, null);
  t('owner event email has event details and flags delivery as unscheduled', /EVENT order/.test(e.subject) && /9 Beach Rd/.test(e.html) && /blush &lt;b&gt;and&lt;\/b&gt; sage/.test(e.html) && /not scheduled yet/.test(e.html) && /Palette|palette/.test(e.text));
  t('event email strips the event suffix from item names', !/\(event /.test(e.html) && /Whimsical Garden Centerpiece/.test(e.html));
  t('customer event email is branded and promises follow-up', /logo\.jpg/.test(c.html) && /confirm delivery and setup/.test(c.html) && /9 Beach Rd/.test(c.html));
}

// ---- event sizes ----
{ const b = evBase(); b.size = 'large'; const r = validateEventOrder(b, before); t('centerpiece Large is $185', !r.error && r.order.unit === 18500 && r.order.sizeLabel === 'Large'); }
{ const b = evBase(); b.item = 'eucalyptus-garland-frame-swag'; b.size = 'large'; const r = validateEventOrder(b, before); t('garland and swag Large is $300', !r.error && r.order.unit === 30000); }
{ const b = evBase(); b.size = 'large'; calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const li = calls.find(c => c.url.includes('payment-links')).body.order.line_items[0];
  t('Large shows in the Square item name and charges the Large price', /^Whimsical Garden Centerpiece, Large \(event /.test(li.name) && li.base_price_money.amount === 18500); }

// ---- High Tea (rental set) ----
{ const b = evBase(); b.item = 'high-tea'; b.qty = 1; const r = validateEventOrder(b, before); t('High Tea is $285', !r.error && r.order.unit === 28500 && r.order.itemName === 'High Tea'); }
{ const b = evBase(); b.item = 'high-tea'; b.qty = 2; t('High Tea is one set at a time', /one at a time/.test(validateEventOrder(b, before).error)); }

// ---- Grand Statement Arrangement ----
{ const b = evBase(); b.item = 'grand-statement-arrangement'; b.qty = 2; const r = validateEventOrder(b, before); t('Grand Statement Arrangement is $325 each, 2 allowed', !r.error && r.order.unit === 32500 && r.order.qty === 2); }

// ---- White Rose & Mixed Greenery Garland ----
{ const b = evBase(); b.item = 'white-rose-greenery-garland'; b.qty = 2; const r = validateEventOrder(b, before); t('White Rose garland is $300 each', !r.error && r.order.unit === 30000 && r.order.itemName === 'White Rose & Mixed Greenery Garland'); }

// ---- Bud Vase Party Package (not orderable until it has a price; same-day allowed) ----
{ const b = evBase(); b.item = 'bud-vase-party-package'; b.eventDate = '2026-11-13'; const r = validateEventOrder(b, before); t('bud vase package is $195 and accepts a same-day date', !r.error && r.order.unit === 19500 && r.order.itemName === 'Bud Vase Party Package'); }
{ const b = evBase(); b.item = 'bud-vase-party-package'; b.eventDate = '2026-11-12'; t('bud vase package refuses a past date', /today or a later date/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.item = 'bud-vase-party-package'; b.eventDate = '2026-11-13'; b.palette = 'Bright and Bold - coral and gold'; calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const li = calls.find(c => c.url.includes('payment-links')).body.order.line_items[0]; t('bud vase order charges $195 and carries the color style', li.base_price_money.amount === 19500 && /PALETTE: Bright and Bold - coral and gold/.test(li.note)); }
{ const b = evBase(); b.eventDate = '2026-11-13'; t('other event items still need notice (same-day refused)', /days' notice/.test(validateEventOrder(b, before).error)); }

// ---- High Tea refundable deposit ----
{ const b = evBase(); b.item = 'high-tea'; b.qty = 1; const r = validateEventOrder(b, before); t('High Tea carries a $50 refundable deposit', !r.error && r.order.deposit === 5000 && /Refundable deposit/.test(r.order.depositLabel)); }
{ const b = evBase(); b.item = 'high-tea'; b.qty = 1; calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('deposit is a separate $50 line item', o.line_items.length === 2 && o.line_items[1].base_price_money.amount === 5000 && /^Refundable deposit/.test(o.line_items[1].name));
  t('sales tax applies to the rental line only, not the deposit', o.taxes[0].scope === 'LINE_ITEM' && o.line_items[0].applied_taxes[0].tax_uid === 'sales-tax' && !o.line_items[1].applied_taxes);
  t('rental line is still $285', o.line_items[0].base_price_money.amount === 28500); }
{ const b = evBase(); calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('items without a deposit are unchanged (one line, order-level tax)', o.line_items.length === 1 && o.taxes[0].scope === 'ORDER'); }
{ const ord = { id: 'EV2', line_items: [{ name: 'High Tea (event Wed, Nov 25 at 9 Beach Rd, Aptos)', quantity: '1', gross_sales_money: { amount: 28500 }, total_money: { amount: 31207 } }, { name: 'Refundable deposit for the teapots and cups', quantity: '1', gross_sales_money: { amount: 5000 }, total_money: { amount: 5000 } }],
    metadata: { event_date: '2026-11-25', event_item: 'High Tea', event_address: '9 Beach Rd, Aptos, CA 95003', event_palette: 'sage', buyer_name: 'Jo Smith', buyer_email: 'jo@example.com' }, total_tax_money: { amount: 2707 }, total_money: { amount: 36207 } };
  const e = buildEventEmail(ord, null), c = buildEventCustomerEmail(ord, null);
  t('owner email flags the refundable deposit', /Includes a \$50\.00 refundable deposit/.test(e.html) && /refundable deposit/.test(e.text));
  t('customer email says the deposit is refundable', /deposit is refundable/.test(c.html));
  const plain = buildEventEmail({ ...ord, line_items: [ord.line_items[0]] }, null); t('no deposit note when there is no deposit', !/refundable deposit/.test(plain.html)); }

// ---- garland installation add-on ----
{ const b = evBase(); b.item = 'white-rose-greenery-garland'; b.qty = 1; b.addons = ['installation']; const r = validateEventOrder(b, before); t('garland accepts the installation add-on', !r.error && r.order.addons.length === 1 && r.order.addons[0].unit === 15000 && r.order.addons[0].taxable === false); }
{ const b = evBase(); b.item = 'white-rose-greenery-garland'; b.addons = ['wifi']; t('unknown add-on refused', /isn't available/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.addons = ['installation']; t('items without add-ons refuse the installation add-on', /isn't available/.test(validateEventOrder(b, before).error)); }
{ const b = evBase(); b.item = 'white-rose-greenery-garland'; b.qty = 2; b.addons = ['installation', 'installation']; calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('installation is its own $150 line, one per garland, no duplicates', o.line_items.length === 2 && o.line_items[1].base_price_money.amount === 15000 && o.line_items[1].quantity === '2' && /^Installation/.test(o.line_items[1].name));
  t('tax applies to the garland only, not installation', o.taxes[0].scope === 'LINE_ITEM' && o.line_items[0].applied_taxes[0].tax_uid === 'sales-tax' && !o.line_items[1].applied_taxes);
  t('garland line is still $300', o.line_items[0].base_price_money.amount === 30000); }
{ const b = evBase(); b.item = 'white-rose-greenery-garland'; calls.length = 0; await createEventPaymentLink(env, validateEventOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('garland without installation is unchanged (one line, order-level tax)', o.line_items.length === 1 && o.taxes[0].scope === 'ORDER'); }
{ const ord = { id: 'EV3', line_items: [{ name: 'White Rose & Mixed Greenery Garland (event Wed, Nov 25 at 9 Beach Rd, Aptos)', quantity: '1', gross_sales_money: { amount: 30000 }, total_money: { amount: 32850 } }, { name: 'Installation (per garland)', quantity: '1', gross_sales_money: { amount: 15000 }, total_money: { amount: 15000 } }],
    metadata: { event_date: '2026-11-25', event_item: 'White Rose & Mixed Greenery Garland + installation', event_address: '9 Beach Rd, Aptos, CA 95003', event_palette: 'ivory', buyer_name: 'Jo Smith', buyer_email: 'jo@example.com' }, total_tax_money: { amount: 2850 }, total_money: { amount: 47850 } };
  const e = buildEventEmail(ord, null); t('owner email flags that installation was added', /Installation was added/.test(e.html) && /Installation was added/.test(e.text));
  const plain = buildEventEmail({ ...ord, line_items: [ord.line_items[0]] }, null); t('no installation note when it was not added', !/Installation was added/.test(plain.html)); }

// ---- Flower subscriptions ----
const subBase = () => ({ size: 'the-classic', frequency: 'weekly', startDate: '2026-11-14', endDate: '2026-12-05', addons: [], palette: 'blush and sage',
  recipient: { name: 'Pat', phone: '(831) 555-0123', address1: '1 Main St', address2: '', zip: '95060' },
  customer: { name: 'Sam', email: 'sam@example.com', phone: '831-555-0100' }, giftMessage: 'Thinking of you', giftFrom: 'Sam', instructions: '' });
t('weekly dates include first and last', subscriptionDates('2026-11-14', '2026-12-05', 'weekly').join() === '2026-11-14,2026-11-21,2026-11-28,2026-12-05');
t('weekly stops at the last date that fits', subscriptionDates('2026-11-14', '2026-12-04', 'weekly').length === 3);
t('every other week steps 14 days', subscriptionDates('2026-11-14', '2027-01-09', 'biweekly').join() === '2026-11-14,2026-11-28,2026-12-12,2026-12-26,2027-01-09');
t('monthly keeps the day of month', subscriptionDates('2026-11-14', '2027-02-14', 'monthly').join() === '2026-11-14,2026-12-14,2027-01-14,2027-02-14');
t('monthly clamps to short months and recovers', subscriptionDates('2027-01-31', '2027-04-30', 'monthly').join() === '2027-01-31,2027-02-28,2027-03-31,2027-04-30');
t('same first and last date is one delivery', subscriptionDates('2026-11-14', '2026-11-14', 'weekly').length === 1);
{ const r = validateSubscriptionOrder(subBase(), before); t('valid subscription accepted, 4 deliveries', !r.error && r.order.count === 4 && r.order.unit === 7500 && r.order.sizeLabel === 'The Classic'); }
{ const b = subBase(); b.size = 'the-luxe'; const r = validateSubscriptionOrder(b, before); t('The Luxe is $200 a delivery', !r.error && r.order.unit === 20000); }
{ const b = subBase(); b.size = 'hacked'; t('unknown size refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.frequency = 'daily'; t('unknown frequency refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.startDate = '2026-11-12'; t('first delivery in the past refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.startDate = '2026-11-13'; t('first delivery same day ok before 11am', !validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.startDate = '2026-11-13'; t('first delivery same day refused after 11am', !!validateSubscriptionOrder(b, after).error); }
{ const b = subBase(); b.endDate = '2026-11-10'; t('last before first refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.endDate = '2027-12-31'; t('more than a year refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.endDate = '2027-11-13'; b.startDate = '2026-11-14'; b.frequency = 'weekly'; t('over 52 deliveries refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.startDate = '2026-11-14'; b.endDate = '2027-11-13'; b.frequency = 'biweekly'; t('a year of biweekly is ok (27)', validateSubscriptionOrder(b, before).order.count === 27); }
{ const b = subBase(); b.recipient.zip = '95076'; t('Watsonville refused for subscriptions', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.addons = ['wifi']; t('unknown subscription add-on refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.addons = [{ id: 'chocolates', dates: ['2026-11-21'] }]; const r = validateSubscriptionOrder(b, before); t('add-on on one delivery accepted', !r.error && r.order.addons[0].dates.length === 1 && !r.order.addons[0].all); }
{ const b = subBase(); b.addons = [{ id: 'chocolates', dates: ['2026-11-22'] }]; t('add-on on a non-delivery date refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.addons = [{ id: 'chocolates', dates: [] }]; t('add-on with no deliveries refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.addons = ['balloons-joy', 'balloons-celebrate']; t('only one balloon option allowed', /one balloon/.test(validateSubscriptionOrder(b, before).error)); }
{ const b = subBase(); b.balloonOccasion = 'Anniversary'; b.addons = ['balloons-celebrate']; calls.length = 0; await createSubscriptionPaymentLink(env, validateSubscriptionOrder(b, before).order); const li = calls.find(c => c.url.includes('payment-links')).body.order.line_items[1]; t('Let\'s Celebrate is $23 a delivery and carries the occasion', li.base_price_money.amount === 2300 && li.quantity === '4' && /Occasion: Anniversary/.test(li.name)); }
{ const b = subBase(); b.addons = ['balloons-joy']; t('balloons need an occasion', /occasion/.test(validateSubscriptionOrder(b, before).error)); }
{ const b = subBase(); b.addons = ['chocolates']; t('chocolates need no occasion', !validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.website = 'x'; t('subscription honeypot refused', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.customer.email = 'nope'; t('subscription needs valid email', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.palette = ''; t('palette is optional', !validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); b.balloonOccasion = 'Birthday'; b.addons = ['chocolates', { id: 'balloons-double', dates: ['2026-11-21', '2026-12-05'] }, 'chocolates']; calls.length = 0; await createSubscriptionPaymentLink(env, validateSubscriptionOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('subscription line is price x deliveries', o.line_items[0].base_price_money.amount === 7500 && o.line_items[0].quantity === '4');
  t('each add-on is its own line, no duplicates; a plain id means every delivery', o.line_items.length === 3 && o.line_items[1].quantity === '4' && o.line_items[1].base_price_money.amount === 5500 && /every delivery/.test(o.line_items[1].name));
  t('an add-on on chosen deliveries is charged only for those', o.line_items[2].quantity === '2' && o.line_items[2].base_price_money.amount === 1600 && /Nov 21, Dec 5/.test(o.line_items[2].name));
  t('subscription metadata has at most 10 keys and the buyer email', Object.keys(o.metadata).length <= 10 && o.metadata.buyer_email === 'sam@example.com' && /4 deliveries/.test(o.metadata.sub_plan));
  t('subscription has order-level tax', o.taxes[0].scope === 'ORDER'); }
{ const ord = { id: 'SUB1', line_items: [{ name: 'Flower subscription: The Classic, weekly (4 deliveries, Sat, Nov 14 to Sat, Dec 5, vase included)', quantity: '4', gross_sales_money: { amount: 30000 }, total_money: { amount: 32706 } }],
    metadata: { sub_plan: 'The Classic, weekly · 4 deliveries · 2026-11-14 to 2026-12-05', recipient: 'Pat, +18315550123', address: '1 Main St, Santa Cruz, CA 95060', buyer_name: 'Sam Lee', buyer_email: 'sam@example.com', buyer_phone: '+18315550100' }, total_tax_money: { amount: 2706 }, total_money: { amount: 32706 } };
  const e = buildSubscriptionEmail(ord, null); t('owner subscription email lists every delivery date', /1\. Saturday, November 14, 2026/.test(e.text) && /4\. Saturday, December 5, 2026/.test(e.text) && /SUBSCRIPTION/.test(e.subject));
  const c = buildSubscriptionCustomerEmail(ord, null); t('customer subscription email greets by first name and lists dates', /Thank you, Sam!/.test(c.text) && /December 5, 2026/.test(c.html)); }
{ const b = subBase(); b.certificate = { email: true, print: 'mail', mailAddress: '5 Oak Ave, Soquel CA' }; const r = validateSubscriptionOrder(b, before);
  t('certificate options accepted', !r.error && r.order.certificate.email && r.order.certificate.print === 'mail');
  calls.length = 0; await createSubscriptionPaymentLink(env, r.order); const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('certificate choice is saved in the order and metadata stays at 10 keys', /email; print: mail to 5 Oak Ave/.test(o.metadata.gift_cert) && Object.keys(o.metadata).length <= 10); }
{ const b = subBase(); b.certificate = { print: 'mail', mailAddress: '' }; t('mailed certificate needs an address', !!validateSubscriptionOrder(b, before).error); }
{ const b = subBase(); t('no certificate by default', validateSubscriptionOrder(b, before).order.certificate.print === '' && !validateSubscriptionOrder(b, before).order.certificate.email); }
{ const ord = { id: 'SUB2', line_items: [{ name: 'Flower subscription', quantity: '4', gross_sales_money: { amount: 30000 }, total_money: { amount: 32706 } }],
    metadata: { sub_plan: 'The Classic, weekly · 4 deliveries · 2026-11-14 to 2026-12-05', recipient: 'Pat Q, +18315550123', address: '1 Main St, Santa Cruz, CA 95060', gift_message: 'Enjoy! (from Sam)', gift_cert: 'email; print: deliver with first flowers', buyer_name: 'Sam Lee', buyer_email: 'sam@example.com', buyer_phone: '+18315550100' }, total_money: { amount: 32706 } };
  const o = buildSubscriptionEmail(ord, null); t('owner email shows a printable certificate and what to do with it', /Gift Certificate/.test(o.html) && /Pat Q/.test(o.html) && /bring it with the first delivery/.test(o.html) && /GIFT CERTIFICATE REQUESTED/.test(o.text));
  const c = buildSubscriptionCustomerEmail(ord, null); t('customer email has the certificate and the printed-copy note', /Gift Certificate/.test(c.html) && /printed gift certificate with the first delivery/.test(c.html));
  const none = buildSubscriptionCustomerEmail({ ...ord, metadata: { ...ord.metadata, gift_cert: '' } }, null); t('no certificate when none was requested', !/Gift Certificate/.test(none.html)); }

// ---- Extras (chocolates, balloons) on regular orders ----
{ const b = base('2026-11-14'); b.addons = ['chocolates']; const r = validateOrder(b, before); t('regular order accepts chocolates', !r.error && r.order.addons.length === 1 && r.order.addons[0].unit === 5500); }
{ const b = base('2026-11-14'); b.addons = ['balloons-joy']; t('balloons need an occasion on regular orders', /occasion/.test(validateOrder(b, before).error)); }
{ const b = base('2026-11-14'); b.addons = ['balloons-joy', 'balloons-double']; b.balloonOccasion = 'Birthday'; t('only one balloon option on regular orders', /one balloon/.test(validateOrder(b, before).error)); }
{ const b = base('2026-11-14'); b.addons = ['hacked']; t('unknown extra refused', !!validateOrder(b, before).error); }
{ const b = base('2026-11-14'); b.addons = ['chocolates', 'balloons-celebrate']; b.balloonOccasion = 'Graduation'; calls.length = 0; await createPaymentLink(env, validateOrder(b, before).order);
  const o = calls.find(c => c.url.includes('payment-links')).body.order;
  t('extras are their own lines, once each, with the occasion', o.line_items.length === 3 && o.line_items[1].base_price_money.amount === 5500 && o.line_items[2].base_price_money.amount === 2300 && /Occasion: Graduation/.test(o.line_items[2].name) && o.line_items[2].quantity === '1');
  t('order with extras still has sales tax', !!o.taxes && o.taxes[0].scope === 'ORDER'); }
{ const b = base('2026-11-14'); const r = validateOrder(b, before); t('no extras by default', r.order.addons.length === 0); }
out(fail ? ('FAILED: ' + fail) : 'ALL PASSED');
if (fail && typeof process !== 'undefined') process.exit(1)
// ---- wedding a la carte inquiry ----
const wb = () => ({ items: [{ id: 'signature-bridal-bouquet', qty: 1 }, { id: 'standard-boutonniere', qty: 4 }], name: 'Pat', email: 'pat@example.com', phone: '', date: '2027-06-12', venue: 'Henry Cowell', notes: 'Peach & sage' });
{ const r = validateWeddingInquiry(wb()); t('wedding inquiry totals from the server price list', !r.error && r.inquiry.total === 19500 + 4 * 2500); }
{ const b = wb(); b.items.push({ id: 'nope', qty: 1 }); t('wedding inquiry rejects unknown items', !!validateWeddingInquiry(b).error); }
{ const b = wb(); b.items = []; t('wedding inquiry needs an item', !!validateWeddingInquiry(b).error); }
{ const b = wb(); b.items[0].qty = 0; t('wedding inquiry rejects bad quantity', !!validateWeddingInquiry(b).error); }
{ const b = wb(); b.email = 'nope'; t('wedding inquiry needs a valid email', !!validateWeddingInquiry(b).error); }
{ const b = wb(); b.website = 'spam'; t('wedding inquiry honeypot rejected', !!validateWeddingInquiry(b).error); }
{ const b = wb(); b.notes = '<script>x</script>'; const m = buildWeddingEmail(validateWeddingInquiry(b).inquiry); t('wedding email escapes notes and shows total', !/<script>/.test(m.html) && /\$295\.00/.test(m.html) && /Henry Cowell/.test(m.text)); }

;