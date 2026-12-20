/**
 * Make Their Day Bouquets: checkout function (Cloudflare Worker)
 *
 * POST /checkout  → validates the order, creates a Square Payment Link (with delivery details), returns { url }.
 * The browser then sends the customer to Square to pay. Square emails the receipt and records the full order
 * (items, recipient, address, delivery date, gift message, instructions) in the Square Dashboard.
 *
 * Secrets / vars (see README.md): SQUARE_ACCESS_TOKEN (secret), SQUARE_LOCATION_ID, SQUARE_ENV, SITE_URL, ALLOWED_ORIGINS
 * Prices live HERE, never trust prices sent by the browser.
 */

const PRODUCTS = {
  "christmas-truck": { name: "Christmas Bounty", price: 15000 },
  "christmas-tree": { name: "Christmas Tree Centerpiece", price: 12500 },
  "christmas-candy-cane": { name: "Candy Cane Centerpiece", price: 12500 },
  "christmas-scarlet": { name: "Artful Christmas", price: 12500 },
  // Prices in cents. Products live on the website; you do NOT need to create them in Square.
  // Optional: add  squareName: "Item name in Square"  to use an existing Square catalog item instead.
  "petite-bouquet":       { name: "Petite Bouquet",       price: 5500 },
  "signature-arrangement": { name: "Signature Arrangement", price: 10000 },
  "deluxe-arrangement":   { name: "Deluxe Arrangement",   price: 15000 },   // listed as "$150+" on the site
  "sunset-soiree": { name: "Sunset Soirée", price: 15000 },
  "golden-hour-hand-wrapped": { name: "Golden Hour, Hand Wrapped", price: 7500 },
  "autumn-jewel": { name: "Autumn Jewel", price: 5500 },
  "lavender-love-vase": { name: "Lavender Love, Vase", price: 10000 },
  "lavender-love-hand-wrapped": { name: "Lavender Love, Hand Wrapped", price: 7500 },
  "rustic-romance": { name: "Rustic Romance", price: 5500 },
  "golden-hour-vase": { name: "Golden Hour, Vase", price: 10000 },
  "tea-and-sympathy": { name: "Tea and Sympathy", price: 10000 },
  "spanish-sunset": { name: "Spanish Sunset", price: 15000 }
};

// ZIP codes we deliver to: everywhere between Boulder Creek and Aptos (Santa Cruz County ZIPs, minus Watsonville). Keep in sync with js/shop.js.
const ZIPS = {
  "95001": "Aptos", "95003": "Aptos", "95005": "Ben Lomond", "95006": "Boulder Creek", "95007": "Brookdale",
  "95010": "Capitola", "95017": "Davenport", "95018": "Felton", "95041": "Mount Hermon",
  "95060": "Santa Cruz", "95061": "Santa Cruz", "95062": "Santa Cruz", "95063": "Santa Cruz", "95064": "Santa Cruz",
  "95065": "Santa Cruz", "95066": "Scotts Valley", "95067": "Scotts Valley", "95073": "Soquel"
};

const RULES = {
  cutoffHour: 11,                       // before 11:00 AM Pacific = same-day delivery allowed
  maxDaysAhead: 120,
  deliveryDays: [0, 1, 2, 3, 4, 5, 6],  // 0 = Sunday
  closedDates: []                       // e.g. ["2026-12-25"]
};

// ---- Event items: sold from the Events page through their own order form (/event-checkout). ----
// Each item can have several sizes; every size carries its own price (cents). Keep in sync with js/shop.js.
const EVENT_PRODUCTS = {
  "eucalyptus-garland-frame-swag": { name: "Eucalyptus Garland and Frame Swag", sizes: { standard: { label: "Standard", price: 15000 }, large: { label: "Large", price: 30000 } } },
  "whimsical-garden-centerpiece": { name: "Whimsical Garden Centerpiece", sizes: { standard: { label: "Standard", price: 12500 }, large: { label: "Large", price: 18500 } } },
  "white-rose-greenery-garland": { name: "White Rose & Mixed Greenery Garland", sizes: { standard: { label: "Standard", price: 30000 } },
    addons: { installation: { label: "Installation (per garland)", price: 15000, taxable: false } } },
  // Party package: any date from today on, delivery only. (A price of 0 would make an item "not orderable yet".)
  "bud-vase-party-package": { name: "Bud Vase Party Package", minDaysAhead: 0, sizes: { standard: { label: "Standard", price: 19500 } } },
  "grand-statement-arrangement": { name: "Grand Statement Arrangement", sizes: { standard: { label: "Standard", price: 32500 } } },
  // A rental of one set, so only one can be ordered at a time.
  "high-tea": { name: "High Tea", maxQty: 1, deposit: 5000, depositLabel: "Refundable deposit for the teapots and cups", sizes: { standard: { label: "Standard", price: 28500 } } }
};
const EVENT_RULES = { minDaysAhead: 7, maxDaysAhead: 365, maxQty: 50 };
// Event locations: anywhere in Santa Cruz County (regular flower delivery excludes Watsonville and Freedom, events do not).
const COUNTY_ZIPS = {
  "95001": "Aptos", "95003": "Aptos", "95005": "Ben Lomond", "95006": "Boulder Creek", "95007": "Brookdale",
  "95010": "Capitola", "95017": "Davenport", "95018": "Felton", "95019": "Freedom", "95041": "Mount Hermon",
  "95060": "Santa Cruz", "95061": "Santa Cruz", "95062": "Santa Cruz", "95063": "Santa Cruz", "95064": "Santa Cruz",
  "95065": "Santa Cruz", "95066": "Scotts Valley", "95067": "Scotts Valley", "95073": "Soquel",
  "95076": "Watsonville", "95077": "Watsonville"
};

// Coupon codes (cents). One use per email address. Optional: expires "YYYY-MM-DD" (last valid day, Pacific time).
// To add or retire a coupon, edit this list. The QR code link is  https://maketheirdaybouquets.com/?coupon=CODE&src=coupon
const COUPONS = {
  "THANKYOU10": { label: "$10 off your order", amountOff: 1000 }
};

/* ---------- pure helpers (also unit-tested) ---------- */
export function ptParts(now) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const g = t => parts.find(p => p.type === t).value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: +g("hour") };
}
const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export function earliestDate(now) { const p = ptParts(now); return p.hour < RULES.cutoffHour ? p.date : addDays(p.date, 1); }
export function dateProblem(ymd, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "") || isNaN(new Date(ymd + "T12:00:00Z"))) return "Please choose a valid delivery date.";
  if (ymd < earliestDate(now)) return "That delivery date is too soon. Same-day delivery requires ordering before 11:00 AM Pacific.";
  if (ymd > addDays(ptParts(now).date, RULES.maxDaysAhead)) return "That delivery date is too far ahead.";
  if (RULES.closedDates.includes(ymd)) return "We are not delivering on that date.";
  if (!RULES.deliveryDays.includes(new Date(ymd + "T12:00:00Z").getUTCDay())) return "We do not deliver on that day.";
  return "";
}
const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
const digits = v => String(v || "").replace(/\D/g, "");
export function normalizePhone(v) { let d = digits(v); if (d.length === 11 && d[0] === "1") d = d.slice(1); return d.length === 10 ? "+1" + d : ""; }

export function couponLookup(code, now = new Date()) {
  const c = String(code || "").trim().toUpperCase();
  const def = COUPONS[c];
  if (!def) return { error: "That coupon code isn't valid." };
  if (def.expires && ptParts(now).date > def.expires) return { error: "Sorry, that coupon has expired." };
  return { code: c, def };
}
// Discount in cents, never taking the order below $1.
export function couponDiscount(def, subtotal) { return Math.max(0, Math.min(def.amountOff, subtotal - 100)); }

/** Validates the browser payload. Returns { error } or { order } (a cleaned, trusted object). */
export function validateOrder(b, now = new Date()) {
  if (!b || typeof b !== "object") return { error: "Invalid request." };
  if (b.website) return { error: "Invalid request." }; // honeypot
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const p = PRODUCTS[it && it.id]; const qty = Math.floor(Number(it && it.qty));
    if (!p || !(qty >= 1 && qty <= 10)) return { error: "Your cart contains an item we couldn't recognize. Please refresh and try again." };
    const ex = items.find(x => x.id === it.id); if (ex) ex.qty += qty; else items.push({ id: it.id, qty });
  }
  if (!items.length || items.some(i => i.qty > 10)) return { error: "Your cart is empty or has too many of one item." };
  // Optional extras (chocolates, balloons), once per order. Same options and prices as the subscription add-ons.
  const addons = [];
  for (const id of (Array.isArray(b.addons) ? b.addons.slice(0, 5) : [])) {
    const ad = SUB_ADDONS[id]; if (!ad) return { error: "That extra isn't available." };
    if (addons.some(x => x.id === id)) continue;
    if (ad.group && addons.some(x => SUB_ADDONS[x.id].group === ad.group)) return { error: "Please choose just one balloon option." };
    addons.push({ id, label: ad.label, unit: ad.price });
  }
  const balloonOccasion = clean(b.balloonOccasion, 150);
  const hasBalloons = addons.some(a => SUB_ADDONS[a.id].group === "balloons");
  if (hasBalloons && !balloonOccasion) return { error: "Please tell us the occasion for your balloons." };

  const r = b.recipient || {}, c = b.customer || {};
  const zip = clean(r.zip, 10).slice(0, 5);
  if (!ZIPS[zip]) return { error: "Sorry, we deliver anywhere between Boulder Creek and Aptos, and that ZIP code is outside that area. For deliveries elsewhere, please email maketheirdaybouquets@gmail.com." };
  const dp = dateProblem(clean(b.deliveryDate, 10), now); if (dp) return { error: dp };
  const rname = clean(r.name, 80), address1 = clean(r.address1, 120);
  if (!rname) return { error: "Please enter the recipient's name." };
  if (!address1) return { error: "Please enter the delivery address." };
  const rphone = normalizePhone(r.phone); if (!rphone) return { error: "Please enter a valid recipient phone number." };
  const cname = clean(c.name, 80); if (!cname) return { error: "Please enter your name." };
  const cemail = clean(c.email, 120); if (!/^\S+@\S+\.\S+$/.test(cemail)) return { error: "Please enter a valid email address." };
  const cphone = normalizePhone(c.phone); if (!cphone) return { error: "Please enter a valid phone number for you." };

  let coupon = null;
  const rawCoupon = clean(b.coupon, 40);
  if (rawCoupon) {
    const c = couponLookup(rawCoupon, now); if (c.error) return { error: c.error };
    const sub = items.reduce((a, i) => a + PRODUCTS[i.id].price * i.qty, 0);
    const off = couponDiscount(c.def, sub); if (off <= 0) return { error: "Add a little more to your cart to use this coupon." };
    coupon = { code: c.code, amountOff: off };
  }

  return { order: {
    coupon,
    items, addons, balloonOccasion: hasBalloons ? balloonOccasion : "", deliveryDate: clean(b.deliveryDate, 10),
    recipient: { name: rname, phone: rphone, address1, address2: clean(r.address2, 80), zip, city: ZIPS[zip] },
    customer: { name: cname, email: cemail, phone: cphone },
    instructions: clean(b.instructions, 200), giftMessage: clean(b.giftMessage, 250), giftFrom: clean(b.giftFrom, 60)
  } };
}

/* ---------- Square ---------- */
function ptOffset(ymd) { // "-08:00" or "-07:00" for that date in Pacific time
  const s = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" }).formatToParts(new Date(ymd + "T20:00:00Z")).find(p => p.type === "timeZoneName").value;
  const h = parseInt(s.replace("GMT", ""), 10) || -8;
  return (h < 0 ? "-" : "+") + String(Math.abs(h)).padStart(2, "0") + ":00";
}
const squareBase = env => env.SQUARE_ENV === "sandbox" ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com";
async function sq(env, path, body) {
  const r = await fetch(squareBase(env) + path, { method: "POST", headers: { "Authorization": "Bearer " + env.SQUARE_ACCESS_TOKEN, "Square-Version": "2024-10-17", "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})); return { ok: r.ok, j };
}
const variationCache = {};
async function variationIdFor(env, product) {
  if (!product.squareName) return "";           // default: no Square catalog item needed
  if (variationCache[product.squareName]) return variationCache[product.squareName];
  const { ok, j } = await sq(env, "/v2/catalog/search-catalog-items", { text_filter: product.squareName, limit: 5 });
  if (!ok) return "";
  const item = (j.items || []).find(i => i.item_data && i.item_data.name.toLowerCase() === product.squareName.toLowerCase());
  const v = item && item.item_data.variations && item.item_data.variations[0];
  if (v) variationCache[product.squareName] = v.id;
  return v ? v.id : "";
}

/** Finds the sales tax configured in her Square account (Dashboard → Account & Settings → Sales taxes). */
let taxCache = null;
export async function salesTaxId(env) {
  if (taxCache) return taxCache;
  const { ok, j } = await sq(env, "/v2/catalog/search", { object_types: ["TAX"] });
  if (!ok) return "";
  const taxes = (j.objects || []).filter(t => t.tax_data && t.tax_data.enabled !== false && !t.is_deleted && (t.tax_data.inclusion_type || "ADDITIVE") === "ADDITIVE");
  const want = (env.SQUARE_TAX_NAME || "").toLowerCase();
  const pick = (want && taxes.find(t => t.tax_data.name.toLowerCase() === want)) || taxes[0];
  if (pick) taxCache = pick.id;
  return pick ? pick.id : "";
}

export function buildNote(o) {
  const bits = [];
  if (o.giftMessage) bits.push("CARD MESSAGE: " + o.giftMessage + (o.giftFrom ? " (from " + o.giftFrom + ")" : ""));
  else if (o.giftFrom) bits.push("CARD FROM: " + o.giftFrom);
  if (o.instructions) bits.push("DELIVERY NOTES: " + o.instructions);
  bits.push("ORDERED BY: " + o.customer.name + ", " + o.customer.phone + ", " + o.customer.email);
  return bits.join(" | ").slice(0, 490);
}

export async function createPaymentLink(env, o) {
  const lineItems = [];
  for (const it of o.items) {
    const p = PRODUCTS[it.id]; const vid = await variationIdFor(env, p);
    lineItems.push(vid ? { catalog_object_id: vid, quantity: String(it.qty) }
                       : { name: p.name + " (deliver " + shortDate(o.deliveryDate) + " to " + o.recipient.address1.replace(/[()]/g, " ") + ", " + o.recipient.city + ")", quantity: String(it.qty), base_price_money: { amount: p.price, currency: "USD" } });
  }
  for (const ad of (o.addons || [])) lineItems.push({ name: (ad.label + (SUB_ADDONS[ad.id].group === "balloons" && o.balloonOccasion ? " · Occasion: " + o.balloonOccasion : "")).slice(0, 500), quantity: "1", base_price_money: { amount: ad.unit, currency: "USD" }, note: "EXTRA added to this order" + (o.balloonOccasion && SUB_ADDONS[ad.id].group === "balloons" ? ". Occasion: " + o.balloonOccasion : "") });
  const useCatalog = lineItems.length > 0 && lineItems.every(l => l.catalog_object_id);
  const addr = { address_line_1: o.recipient.address1, address_line_2: o.recipient.address2 || undefined, locality: o.recipient.city, administrative_district_level_1: "CA", postal_code: o.recipient.zip, country: "US" };
  const deliverAt = o.deliveryDate + "T12:00:00" + ptOffset(o.deliveryDate);
  const recip = { display_name: o.recipient.name, phone_number: o.recipient.phone, address: addr };
  // Square payment links reject a DELIVERY fulfillment at payment time, so the default is "shipment" (shows as a proper
  // shipment in Square, with Ship-to address and due date). FULFILLMENT_MODE can be set to "none" as a fallback.
  const mode = (env.FULFILLMENT_MODE || "shipment").toLowerCase();
  const order = {
    location_id: env.SQUARE_LOCATION_ID,
    reference_id: ("MTD-" + o.deliveryDate).slice(0, 40),
    line_items: lineItems,
    metadata: {}
  };
  if (mode === "delivery") {
    order.fulfillments = [{ type: "DELIVERY", state: "PROPOSED", delivery_details: { recipient: recip, schedule_type: "SCHEDULED", deliver_at: deliverAt, note: buildNote(o) } }];
  } else if (mode === "shipment") {
    order.fulfillments = [{ type: "SHIPMENT", state: "PROPOSED", shipment_details: { recipient: recip, shipping_note: buildNote(o), expected_shipped_at: deliverAt } }];
  } else { // "none": keep everything in the line item note + metadata
    const where = [o.recipient.name, o.recipient.phone, o.recipient.address1, o.recipient.address2, o.recipient.city + ", CA " + o.recipient.zip].filter(Boolean).join(", ");
    for (const li of lineItems) li.note = ("DELIVER " + o.deliveryDate + " TO " + where + " | " + buildNote(o)).slice(0, 490);
  }
  // Structured order details (max 10 keys). The new-order email is built from these. Square rejects empty values.
  const md = {
    delivery_date: o.deliveryDate, recipient_name: o.recipient.name, recipient_phone: o.recipient.phone,
    address: [o.recipient.address1, o.recipient.address2, o.recipient.city + ", CA " + o.recipient.zip].filter(Boolean).join(", "),
    gift_message: o.giftMessage, gift_from: o.giftFrom, delivery_notes: o.instructions,
    buyer_name: o.customer.name, buyer_phone: o.customer.phone, buyer_email: o.customer.email
  };
  for (const [k, v] of Object.entries(md)) if (v) order.metadata[k] = String(v).slice(0, 250);
  if (o.coupon) order.discounts = [{ uid: "coupon-" + o.coupon.code, name: "Coupon " + o.coupon.code, type: "FIXED_AMOUNT", amount_money: { amount: o.coupon.amountOff, currency: "USD" }, scope: "ORDER" }];
  if (useCatalog) order.pricing_options = { auto_apply_taxes: true };
  else {
    // Custom line items don't carry tax by themselves: attach the sales tax already set up in her Square account.
    const taxId = await salesTaxId(env);
    if (taxId) order.taxes = [{ uid: "sales-tax", catalog_object_id: taxId, scope: "ORDER" }];
    else if (env.REQUIRE_TAX !== "false") { console.log("No sales tax found in Square"); const e = new Error("no-tax"); e.detail = "No sales tax found in this Square account. Create one in the Dashboard under Account & Settings → Sales taxes (or Items → Taxes)."; throw e; }
  }
  const linkBody = {
    idempotency_key: crypto.randomUUID(),
    order,
    checkout_options: { redirect_url: (env.SITE_URL || "https://maketheirdaybouquets.com") + "/order-complete.html", ask_for_shipping_address: false, allow_tipping: false }
  };
  // Pre-fill the buyer's email and phone so Square doesn't ask again (works when FULFILLMENT_MODE=none; with a shipment, Square shows the recipient's info instead). Square once rejected buyer_email together with a
  // fulfillment, so if it reports CONFLICTING_PARAMETERS we retry without it (the buyer then types it on Square's page).
  const pre = { buyer_email: o.customer.email };
  if (o.customer.phone) pre.buyer_phone_number = o.customer.phone;
  let res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, pre_populated_data: pre });
  if (!res.ok && JSON.stringify(res.j).includes("CONFLICTING_PARAMETERS")) {
    console.log("buyer_email conflicts with fulfillment; retrying without it");
    res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, idempotency_key: crypto.randomUUID() });
  }
  const { ok, j } = res;
  if (!ok || !j.payment_link) {
    console.log("Square error", JSON.stringify(j));
    const e = new Error("square"); e.detail = (j.errors || []).map(x => [x.category, x.code, x.field, x.detail].filter(Boolean).join(" · ")).join(" | ") || "no details"; throw e;
  }
  return { url: j.payment_link.url, embedUrl: j.payment_link.long_url || "", usedCatalog: useCatalog };
}

/* ---------- New-order email (Square webhook → Resend) ---------- */
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = c => "$" + ((Number(c) || 0) / 100).toFixed(2);
const prettyDate = ymd => /^\d{4}-\d{2}-\d{2}$/.test(ymd || "") ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(ymd + "T12:00:00Z")) : (ymd || "(no date)");
const shortDate = ymd => /^\d{4}-\d{2}-\d{2}$/.test(ymd || "") ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(ymd + "T12:00:00Z")) : "";

/** Builds the owner's new-order email from a Square order (+ optional payment). Pure, so it is unit-tested. */
/** Validates an event order from the Events page. Returns { error } or { order }. */
export function validateEventOrder(b, now = new Date()) {
  if (!b || typeof b !== "object") return { error: "Invalid request." };
  if (b.website) return { error: "Invalid request." }; // honeypot
  const prod = EVENT_PRODUCTS[b.item];
  if (!prod) return { error: "We couldn't find that item. Please go back to the Events page and try again." };
  const size = prod.sizes[b.size];
  if (!size) return { error: "Please choose a size." };
  const qty = Math.floor(Number(b.qty));
  const maxQty = prod.maxQty || EVENT_RULES.maxQty;
  if (!(qty >= 1 && qty <= maxQty)) return { error: maxQty === 1 ? "This item can be ordered one at a time." : "Please choose a quantity between 1 and " + maxQty + "." };
  if (!(size.price > 0)) return { error: "This item isn't available to order online yet. Please contact us." };
  const date = clean(b.eventDate, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + "T12:00:00Z"))) return { error: "Please choose your event date." };
  const today = ptParts(now).date;
  const minDays = prod.minDaysAhead != null ? prod.minDaysAhead : EVENT_RULES.minDaysAhead;
  if (date < addDays(today, minDays)) return { error: minDays === 0 ? "Please choose today or a later date." : "Event orders need at least " + minDays + " days' notice. For an earlier date, please email maketheirdaybouquets@gmail.com." };
  if (date > addDays(today, EVENT_RULES.maxDaysAhead)) return { error: "Please choose an event date within the next year." };
  const wantedAddons = Array.isArray(b.addons) ? b.addons.slice(0, 5) : [];
  const addons = [];
  for (const id of wantedAddons) {
    const ad = prod.addons && prod.addons[id];
    if (!ad) return { error: "That add-on isn't available for this item." };
    if (!addons.some(x => x.id === id)) addons.push({ id, label: ad.label, unit: ad.price, taxable: ad.taxable !== false });
  }
  const l = b.location || {}, c = b.customer || {};
  const zip = clean(l.zip, 10).slice(0, 5);
  if (!COUNTY_ZIPS[zip]) return { error: "Sorry, we serve events in Santa Cruz County, CA, and that ZIP code is outside it. For other locations, please email maketheirdaybouquets@gmail.com." };
  const address1 = clean(l.address1, 120); if (!address1) return { error: "Please enter the event location." };
  const palette = clean(b.palette, 200); if (!palette) return { error: "Please tell us your color palette." };
  const cname = clean(c.name, 80); if (!cname) return { error: "Please enter your name." };
  const cemail = clean(c.email, 120); if (!/^\S+@\S+\.\S+$/.test(cemail)) return { error: "Please enter a valid email address." };
  const cphone = normalizePhone(c.phone); if (!cphone) return { error: "Please enter a valid phone number." };
  return { order: {
    kind: "event", item: b.item, itemName: prod.name, size: b.size, sizeLabel: size.label, unit: size.price, deposit: prod.deposit || 0, depositLabel: prod.depositLabel || "Refundable deposit", addons, qty, eventDate: date,
    location: { address1, address2: clean(l.address2, 80), zip, city: COUNTY_ZIPS[zip] },
    palette, notes: clean(b.notes, 400), customer: { name: cname, email: cemail, phone: cphone }
  } };
}

export async function createEventPaymentLink(env, o) {
  const label = o.itemName + (o.sizeLabel && o.sizeLabel !== "Standard" ? ", " + o.sizeLabel : "") + ((o.addons || []).length ? " + installation" : "");
  const where = [o.location.address1, o.location.address2, o.location.city + ", CA " + o.location.zip].filter(Boolean).join(", ");
  const note = ("EVENT " + o.eventDate + " AT " + where + " | PALETTE: " + o.palette + (o.notes ? " | NOTES: " + o.notes : "") +
    " | ORDERED BY: " + o.customer.name + ", " + o.customer.phone + ", " + o.customer.email).slice(0, 490);
  const order = {
    location_id: env.SQUARE_LOCATION_ID,
    reference_id: ("MTD-EVENT-" + o.eventDate).slice(0, 40),
    line_items: [{ name: (label + " (event " + shortDate(o.eventDate) + " at " + o.location.address1.replace(/[()]/g, " ") + ", " + o.location.city + ")").slice(0, 500),
      quantity: String(o.qty), base_price_money: { amount: o.unit, currency: "USD" }, note }],
    metadata: {}
  };
  // A refundable deposit is its own line, and sales tax applies only to the rental line, not the deposit.
  if (o.deposit > 0) order.line_items.push({ name: o.depositLabel.slice(0, 200), quantity: String(o.qty), base_price_money: { amount: o.deposit, currency: "USD" }, note: "REFUNDABLE DEPOSIT: refund when the items are returned" });
  // Optional add-ons (such as installation) are their own lines, one per item ordered.
  for (const ad of (o.addons || [])) order.line_items.push({ name: ad.label.slice(0, 200), quantity: String(o.qty), base_price_money: { amount: ad.unit, currency: "USD" }, note: "ADD-ON requested with this event order" });
  const hasUntaxedLines = o.deposit > 0 || (o.addons || []).some(a => !a.taxable);
  const md = { event_date: o.eventDate, event_item: label, event_address: where, event_palette: o.palette, event_notes: o.notes,
    buyer_name: o.customer.name, buyer_phone: o.customer.phone, buyer_email: o.customer.email };
  for (const [k, v] of Object.entries(md)) if (v) order.metadata[k] = String(v).slice(0, 250);
  const taxId = await salesTaxId(env);
  if (taxId && hasUntaxedLines) {
    // Tax only the rental/product line and any taxable add-ons; the deposit and untaxed add-ons are left out.
    order.taxes = [{ uid: "sales-tax", catalog_object_id: taxId, scope: "LINE_ITEM" }];
    order.line_items[0].applied_taxes = [{ tax_uid: "sales-tax" }];
    (o.addons || []).forEach((a, i) => { if (a.taxable) order.line_items[(o.deposit > 0 ? 2 : 1) + i].applied_taxes = [{ tax_uid: "sales-tax" }]; });
  }
  else if (taxId) order.taxes = [{ uid: "sales-tax", catalog_object_id: taxId, scope: "ORDER" }];
  else if (env.REQUIRE_TAX !== "false") { console.log("No sales tax found in Square"); const e = new Error("no-tax"); e.detail = "No sales tax found in this Square account."; throw e; }
  const linkBody = {
    idempotency_key: crypto.randomUUID(), order,
    checkout_options: { redirect_url: (env.SITE_URL || "https://maketheirdaybouquets.com") + "/order-complete.html", ask_for_shipping_address: false, allow_tipping: false }
  };
  const pre = { buyer_email: o.customer.email, buyer_phone_number: o.customer.phone };
  let res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, pre_populated_data: pre });
  if (!res.ok && JSON.stringify(res.j).includes("CONFLICTING_PARAMETERS")) res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, idempotency_key: crypto.randomUUID() });
  const { ok, j } = res;
  if (!ok || !j.payment_link) { console.log("Square error", JSON.stringify(j)); const e = new Error("square"); e.detail = (j.errors || []).map(x => [x.category, x.code, x.field, x.detail].filter(Boolean).join(" · ")).join(" | ") || "no details"; throw e; }
  return { url: j.payment_link.url, embedUrl: j.payment_link.long_url || "" };
}

// ---- Flower subscriptions: sold from the Subscriptions page through /subscription-checkout, prepaid for every delivery. ----
// Prices in cents, per delivery. Sweet Posy is hand tied; every other size includes the vase. Keep in sync with js/shop.js.
const SUB_SIZES = {
  "sweet-posy":  { label: "Sweet Posy",  price: 5500,  vase: false },
  "the-classic": { label: "The Classic", price: 7500,  vase: true },
  "the-grand":   { label: "The Grand",   price: 10000, vase: true },
  "the-luxe":    { label: "The Luxe",    price: 20000, vase: true }
};
const SUB_ADDONS = {   // per delivery
  "chocolates": { label: "Donnelly's Chocolates (12 piece box)", price: 5500 },
  "balloons-joy":       { label: "A Little Extra Joy (one occasion-themed balloon)", price: 900,  group: "balloons" },
  "balloons-double":    { label: "Double the Fun (two foil balloons)",               price: 1600, group: "balloons" },
  "balloons-celebrate": { label: "Let's Celebrate! (three coordinating foil balloons)", price: 2300, group: "balloons" }
};
const SUB_FREQ = { "weekly": { label: "Weekly", days: 7 }, "biweekly": { label: "Every other week", days: 14 }, "monthly": { label: "Monthly", months: 1 } };
const SUB_RULES = { maxDeliveries: 52, maxSpanDays: 400 };

const addMonthsClamped = (ymd, n) => { // same day of the month, clamped to the end of shorter months
  const [y, m, d] = ymd.split("-").map(Number); const t = (m - 1) + n, yy = y + Math.floor(t / 12), mm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return yy + "-" + String(mm + 1).padStart(2, "0") + "-" + String(Math.min(d, last)).padStart(2, "0");
};
/** Every delivery date from the first date, repeating each period, up to and including the end date. */
export function subscriptionDates(start, end, freq) {
  const f = SUB_FREQ[freq]; const out = [];
  if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}$/.test(end || "")) return out;
  for (let i = 0; i < SUB_RULES.maxDeliveries + 1; i++) {
    const d = f.days ? addDays(start, i * f.days) : addMonthsClamped(start, i * f.months);
    if (d > end) break; out.push(d);
  }
  return out;
}

/** Validates a subscription order from the Subscriptions page. Returns { error } or { order }. */
export function validateSubscriptionOrder(b, now = new Date()) {
  if (!b || typeof b !== "object") return { error: "Invalid request." };
  if (b.website) return { error: "Invalid request." }; // honeypot
  const size = SUB_SIZES[b.size]; if (!size) return { error: "Please choose a size." };
  const freq = SUB_FREQ[b.frequency]; if (!freq) return { error: "Please choose how often you'd like flowers." };
  const start = clean(b.startDate, 10), end = clean(b.endDate, 10);
  const dp = dateProblem(start, now); if (dp) return { error: "First delivery: " + dp.replace("delivery date", "first delivery date") };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || isNaN(new Date(end + "T12:00:00Z"))) return { error: "Please choose the date of your last delivery." };
  if (end < start) return { error: "Your last delivery date must be on or after your first." };
  if (end > addDays(start, SUB_RULES.maxSpanDays)) return { error: "Subscriptions can run for up to a year. For longer, please email maketheirdaybouquets@gmail.com." };
  const dates = subscriptionDates(start, end, b.frequency);
  if (dates.length < 1) return { error: "Please choose dates that include at least one delivery." };
  if (dates.length > SUB_RULES.maxDeliveries) return { error: "That's more than " + SUB_RULES.maxDeliveries + " deliveries. Please choose an earlier last delivery date." };
  const addons = [];
  // Each add-on says which deliveries get it: { id, dates: [...] } (a plain id means every delivery).
  for (const raw of (Array.isArray(b.addons) ? b.addons.slice(0, 5) : [])) {
    const id = raw && typeof raw === "object" ? raw.id : raw;
    const ad = SUB_ADDONS[id]; if (!ad) return { error: "That add-on isn't available." };
    if (addons.some(x => x.id === id)) continue;
    if (ad.group && addons.some(x => SUB_ADDONS[x.id].group === ad.group)) return { error: "Please choose just one balloon option." };
    let ds = dates;
    if (raw && typeof raw === "object" && Array.isArray(raw.dates)) {
      ds = dates.filter(d => raw.dates.includes(d));
      if (raw.dates.some(d => !dates.includes(d))) return { error: "One of your " + ad.label + " dates isn't one of your deliveries. Please check your add-ons." };
    }
    if (!ds.length) return { error: "Please choose at least one delivery for " + ad.label + ", or remove it." };
    addons.push({ id, label: ad.label, unit: ad.price, dates: ds, all: ds.length === dates.length });
  }
  // Balloons need an occasion (birthday, anniversary, ...) so the right balloons are chosen.
  const balloonOccasion = clean(b.balloonOccasion, 150);
  if (addons.some(a => SUB_ADDONS[a.id].group === "balloons") && !balloonOccasion) return { error: "Please tell us the occasion for your balloons." };
  const r = b.recipient || {}, c = b.customer || {};
  const zip = clean(r.zip, 10).slice(0, 5);
  if (!ZIPS[zip]) return { error: "Sorry, we deliver anywhere between Boulder Creek and Aptos, and that ZIP code is outside that area. For deliveries elsewhere, please email maketheirdaybouquets@gmail.com." };
  const rname = clean(r.name, 80), address1 = clean(r.address1, 120);
  if (!rname) return { error: "Please enter the recipient's name." };
  if (!address1) return { error: "Please enter the delivery address." };
  const rphone = normalizePhone(r.phone); if (!rphone) return { error: "Please enter a valid recipient phone number." };
  const cname = clean(c.name, 80); if (!cname) return { error: "Please enter your name." };
  const cemail = clean(c.email, 120); if (!/^\S+@\S+\.\S+$/.test(cemail)) return { error: "Please enter a valid email address." };
  const cphone = normalizePhone(c.phone); if (!cphone) return { error: "Please enter a valid phone number for you." };
  // Optional gift certificate: emailed to the buyer to print, and/or printed by us (delivered with the first flowers, or mailed to the buyer).
  const cr = b.certificate || {};
  const cert = { email: !!cr.email, print: cr.print === "with-delivery" || cr.print === "mail" ? cr.print : "", mailAddress: "" };
  if (cert.print === "mail") { cert.mailAddress = clean(cr.mailAddress, 160); if (!cert.mailAddress) return { error: "Please enter the mailing address for your printed gift certificate." }; }
  return { order: {
    kind: "subscription", size: b.size, sizeLabel: size.label, vase: size.vase, unit: size.price, frequency: b.frequency, frequencyLabel: freq.label,
    startDate: dates[0], endDate: dates[dates.length - 1], count: dates.length, addons,
    recipient: { name: rname, phone: rphone, address1, address2: clean(r.address2, 80), zip, city: ZIPS[zip] },
    customer: { name: cname, email: cemail, phone: cphone },
    palette: clean(b.palette, 200), instructions: clean(b.instructions, 200), giftMessage: clean(b.giftMessage, 250), giftFrom: clean(b.giftFrom, 60),
    certificate: cert, balloonOccasion: addons.some(a => SUB_ADDONS[a.id].group === "balloons") ? balloonOccasion : ""
  } };
}

export async function createSubscriptionPaymentLink(env, o) {
  const plan = o.sizeLabel + ", " + o.frequencyLabel.toLowerCase();
  const where = [o.recipient.address1, o.recipient.address2, o.recipient.city + ", CA " + o.recipient.zip].filter(Boolean).join(", ");
  const note = ("SUBSCRIPTION: " + plan + ", " + o.count + " deliveries, " + o.startDate + " to " + o.endDate + " | DELIVER TO " + o.recipient.name + ", " + o.recipient.phone + ", " + where +
    (o.palette ? " | PALETTE: " + o.palette : "") + " | ORDERED BY: " + o.customer.name + ", " + o.customer.phone + ", " + o.customer.email).slice(0, 490);
  const line = (name, unit, n, nt) => ({ name: name.slice(0, 500), quantity: String(n), base_price_money: { amount: unit, currency: "USD" }, note: nt });
  const order = {
    location_id: env.SQUARE_LOCATION_ID,
    reference_id: ("MTD-SUB-" + o.startDate).slice(0, 40),
    line_items: [line("Flower subscription: " + plan + " (" + o.count + " deliveries, " + shortDate(o.startDate) + " to " + shortDate(o.endDate) + (o.vase ? ", vase included" : ", hand tied") + ")", o.unit, o.count, note)],
    metadata: {}
  };
  const mdy = ymd => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(ymd + "T12:00:00Z"));
  for (const ad of o.addons) order.line_items.push(line(ad.label + (ad.all ? " with every delivery" : " for " + ad.dates.map(mdy).join(", ")) + (SUB_ADDONS[ad.id].group === "balloons" && o.balloonOccasion ? " · Occasion: " + o.balloonOccasion : ""), ad.unit, ad.dates.length,
    ad.all ? "ADD-ON for every delivery of this subscription" : ("ADD-ON for these deliveries only: " + ad.dates.join(", "))));
  const md = {
    sub_plan: plan + " · " + o.count + " deliveries · " + o.startDate + " to " + o.endDate,
    recipient: o.recipient.name + ", " + o.recipient.phone, address: where, sub_palette: o.palette,
    gift_message: o.giftMessage ? o.giftMessage + (o.giftFrom ? " (from " + o.giftFrom + ")" : "") : (o.giftFrom ? "From " + o.giftFrom : ""), delivery_notes: o.instructions,
    gift_cert: [o.certificate.email ? "email" : "", o.certificate.print === "with-delivery" ? "print: deliver with first flowers" : o.certificate.print === "mail" ? "print: mail to " + o.certificate.mailAddress : ""].filter(Boolean).join("; "),
    buyer_name: o.customer.name, buyer_phone: o.customer.phone, buyer_email: o.customer.email
  };
  for (const [k, v] of Object.entries(md)) if (v) order.metadata[k] = String(v).slice(0, 250);
  const taxId = await salesTaxId(env);
  if (taxId) order.taxes = [{ uid: "sales-tax", catalog_object_id: taxId, scope: "ORDER" }];
  else if (env.REQUIRE_TAX !== "false") { console.log("No sales tax found in Square"); const e = new Error("no-tax"); e.detail = "No sales tax found in this Square account."; throw e; }
  const linkBody = {
    idempotency_key: crypto.randomUUID(), order,
    checkout_options: { redirect_url: (env.SITE_URL || "https://maketheirdaybouquets.com") + "/order-complete.html", ask_for_shipping_address: false, allow_tipping: false }
  };
  const pre = { buyer_email: o.customer.email, buyer_phone_number: o.customer.phone };
  let res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, pre_populated_data: pre });
  if (!res.ok && JSON.stringify(res.j).includes("CONFLICTING_PARAMETERS")) res = await sq(env, "/v2/online-checkout/payment-links", { ...linkBody, idempotency_key: crypto.randomUUID() });
  const { ok, j } = res;
  if (!ok || !j.payment_link) { console.log("Square error", JSON.stringify(j)); const e = new Error("square"); e.detail = (j.errors || []).map(x => [x.category, x.code, x.field, x.detail].filter(Boolean).join(" · ")).join(" | ") || "no details"; throw e; }
  return { url: j.payment_link.url, embedUrl: j.payment_link.long_url || "" };
}

function couponLine(order) {
  const d = (order.discounts || []).find(x => String(x.uid || "").startsWith("coupon-"));
  const amt = (order.total_discount_money && order.total_discount_money.amount) || (d && d.applied_money && d.applied_money.amount) || 0;
  return amt ? { name: (d && d.name) || "Coupon", amt } : null;
}
const couponRow = order => { const c = couponLine(order); return c ? `<tr><td style="padding:5px 0;color:#7a7468">${esc(c.name)}</td><td style="padding:5px 0;text-align:right;color:#7a7468">&minus;${usd(c.amt)}</td></tr>` : ""; };
const couponText = order => { const c = couponLine(order); return c ? c.name + ": -" + usd(c.amt) : ""; };

export function buildEmail(order, payment) {
  const m = order.metadata || {};
  const items = (order.line_items || []).map(li => ({ name: (li.name || "Item").replace(/ \(deliver [^)]*\)$/, ""), qty: li.quantity || "1", total: li.total_money && li.total_money.amount }));
  const subtotal = (order.line_items || []).reduce((a, li) => a + ((li.gross_sales_money && li.gross_sales_money.amount) || 0), 0);
  const tax = order.total_tax_money && order.total_tax_money.amount, total = order.total_money && order.total_money.amount;
  const city = (m.address || "").split(",").slice(-2, -1)[0] ? (m.address.split(",").slice(-2, -1)[0] || "").trim() : "";
  const maps = m.address ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(m.address) : "";
  const payer = payment && payment.buyer_email_address;
  const receipt = payment && payment.receipt_url;
  const card = payment && payment.card_details && payment.card_details.card ? (payment.card_details.card.card_brand || "Card") + " ending " + payment.card_details.card.last_4 : "";
  const subject = "New order · deliver " + (shortDate(m.delivery_date) || "date?") + (city ? " · " + city : "") + (m.recipient_name ? " · " + m.recipient_name : "");

  const row = (k, v, raw) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;color:#2b2a26">${raw ? v : esc(v)}</td></tr>` : "";
  const h = t => `<h2 style="font:600 13px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:26px 0 6px">${esc(t)}</h2>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:15px/1.5 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;padding:26px 28px">
<div style="font:italic 26px Georgia,serif;margin-bottom:2px">New order</div>
<div style="color:#7a7468;margin-bottom:6px">Paid through the website${card ? " &middot; " + esc(card) : ""}</div>
${h("Deliver")}
<table style="border-collapse:collapse;width:100%">
${row("Date", prettyDate(m.delivery_date))}
${row("To", m.recipient_name)}
${row("Phone", m.recipient_phone ? `<a href="tel:${esc(m.recipient_phone)}" style="color:#2b2a26">${esc(m.recipient_phone)}</a>` : "", true)}
${row("Address", m.address ? `${esc(m.address)}${maps ? ` &nbsp;<a href="${esc(maps)}" style="color:#b9700f">Map</a>` : ""}` : "", true)}
${row("Delivery notes", m.delivery_notes)}
</table>
${m.gift_message || m.gift_from ? h("Card message") + `<div style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:12px 14px;border-radius:4px">${m.gift_message ? esc(m.gift_message) : ""}${m.gift_from ? `<div style="margin-top:6px;color:#7a7468">From: ${esc(m.gift_from)}</div>` : ""}</div>` : ""}
${h("Order")}
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${couponRow(order)}
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
${h("Ordered by")}
<table style="border-collapse:collapse;width:100%">
${row("Name", m.buyer_name)}
${row("Phone", m.buyer_phone ? `<a href="tel:${esc(m.buyer_phone)}" style="color:#2b2a26">${esc(m.buyer_phone)}</a>` : "", true)}
${row("Email", m.buyer_email ? `<a href="mailto:${esc(m.buyer_email)}" style="color:#2b2a26">${esc(m.buyer_email)}</a>` : "", true)}
${payer && payer !== m.buyer_email ? row("Receipt email (typed at payment)", payer) : ""}
</table>
${receipt ? `<p style="margin-top:22px"><a href="${esc(receipt)}" style="color:#b9700f">View the Square receipt</a></p>` : ""}
<p style="color:#9a948a;font-size:12px;margin-top:22px">Order ${esc(order.id || "")}</p>
</div></body></html>`;

  const text = ["NEW ORDER (paid through the website)", "",
    "DELIVER", "Date: " + prettyDate(m.delivery_date), "To: " + (m.recipient_name || ""), "Phone: " + (m.recipient_phone || ""), "Address: " + (m.address || ""),
    m.delivery_notes ? "Delivery notes: " + m.delivery_notes : "",
    m.gift_message || m.gift_from ? "\nCARD MESSAGE\n" + (m.gift_message || "") + (m.gift_from ? "\nFrom: " + m.gift_from : "") : "",
    "", "ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), couponText(order), tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    "", "ORDERED BY", "Name: " + (m.buyer_name || ""), "Phone: " + (m.buyer_phone || ""), "Email: " + (m.buyer_email || ""),
    receipt ? "\nReceipt: " + receipt : ""].filter(l => l !== "").join("\n");
  return { subject, html, text };
}


/** The customer-facing confirmation email (branded, no internal details). */
export function buildCustomerEmail(order, payment) {
  const m = order.metadata || {};
  const first = (m.buyer_name || "").trim().split(/\s+/)[0] || "there";
  const items = (order.line_items || []).map(li => ({ name: (li.name || "Item").replace(/ \(deliver [^)]*\)$/, ""), qty: li.quantity || "1", total: li.total_money && li.total_money.amount }));
  const subtotal = (order.line_items || []).reduce((a, li) => a + ((li.gross_sales_money && li.gross_sales_money.amount) || 0), 0);
  const tax = order.total_tax_money && order.total_tax_money.amount, total = order.total_money && order.total_money.amount;
  const subject = "Your order is confirmed · delivery " + (shortDate(m.delivery_date) || "");
  const row = (k, v) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${esc(v)}</td></tr>` : "";
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:16px/1.6 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#f6f0e6;text-align:center;padding:26px 20px 20px;border-bottom:3px solid #d98a1f">
<a href="https://maketheirdaybouquets.com" style="text-decoration:none"><img src="https://maketheirdaybouquets.com/assets/img/logo.jpg" width="84" height="84" alt="Make Their Day Bouquets" style="display:block;margin:0 auto 10px;border-radius:42px;border:0"><span style="font:italic 24px Georgia,serif;color:#2b2a26">Make Their Day Bouquets</span></a>
</div>
<div style="padding:28px 30px 26px">
<div style="font:italic 30px Georgia,serif;margin-bottom:4px">Thank you, ${esc(first)}!</div>
<p style="margin:0 0 18px;color:#4a4740">Your order is confirmed and we're getting your flowers ready. Here's everything we have:</p>
<div style="font:600 12px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:20px 0 6px">Delivery</div>
<table style="border-collapse:collapse;width:100%">
${row("Date", prettyDate(m.delivery_date))}${row("To", m.recipient_name)}${row("Address", m.address)}${row("Delivery notes", m.delivery_notes)}
</table>
${m.gift_message || m.gift_from ? `<div style="font:600 12px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:22px 0 6px">Your card message</div><div style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:12px 14px;border-radius:4px">${m.gift_message ? esc(m.gift_message) : ""}${m.gift_from ? `<div style="margin-top:6px;color:#7a7468">From: ${esc(m.gift_from)}</div>` : ""}</div>` : ""}
<div style="font:600 12px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:22px 0 6px">Your order</div>
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${couponRow(order)}
<tr><td style="padding:5px 0;color:#7a7468">Delivery</td><td style="padding:5px 0;text-align:right;color:#7a7468">Free</td></tr>
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
<p style="margin:24px 0 0;color:#4a4740">Square will send you a separate receipt for your payment. Need to change something? Just reply to this email and we'll help.</p>
<p style="margin:18px 0 0;font:italic 20px Georgia,serif">With love,<br>Make Their Day Bouquets</p>
</div>
<div style="background:#f6f0e6;text-align:center;padding:16px 20px;font-size:12px;color:#7a7468">Santa Cruz County, CA &middot; <a href="https://maketheirdaybouquets.com" style="color:#b9700f;text-decoration:none">maketheirdaybouquets.com</a> &middot; <a href="https://www.instagram.com/maketheirdaybouquets/" style="color:#b9700f;text-decoration:none">@maketheirdaybouquets</a></div>
</div></body></html>`;
  const text = ["Thank you, " + first + "!", "", "Your order is confirmed and we're getting your flowers ready.", "",
    "DELIVERY", "Date: " + prettyDate(m.delivery_date), "To: " + (m.recipient_name || ""), "Address: " + (m.address || ""), m.delivery_notes ? "Delivery notes: " + m.delivery_notes : "",
    m.gift_message || m.gift_from ? "\nYOUR CARD MESSAGE\n" + (m.gift_message || "") + (m.gift_from ? "\nFrom: " + m.gift_from : "") : "",
    "", "YOUR ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), couponText(order), "Delivery: Free", tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    "", "Square will send you a separate receipt. Need to change something? Just reply to this email.", "", "With love,", "Make Their Day Bouquets"].filter(l => l !== "").join("\n");
  return { subject, html, text };
}

/** Square signs webhooks: base64(HMAC-SHA256(key, notificationUrl + rawBody)). */
export async function verifySquareSignature(rawBody, header, url, key) {
  if (!header || !key) return false;
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(url + rawBody)));
  let b64 = ""; for (const b of sig) b64 += String.fromCharCode(b);
  b64 = btoa(b64);
  if (b64.length !== header.length) return false;
  let diff = 0; for (let i = 0; i < b64.length; i++) diff |= b64.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}

const sqGet = async (env, path) => { const r = await fetch(squareBase(env) + path, { headers: { "Authorization": "Bearer " + env.SQUARE_ACCESS_TOKEN, "Square-Version": "2024-10-17" } }); return { ok: r.ok, j: await r.json().catch(() => ({})) }; };
const emailed = new Set();

export async function handleWebhook(req, env) {
  const raw = await req.text();
  const url = env.WEBHOOK_URL || req.url;
  if (!(await verifySquareSignature(raw, req.headers.get("x-square-hmacsha256-signature"), url, env.SQUARE_WEBHOOK_SIGNATURE_KEY))) return new Response("bad signature", { status: 401 });
  let ev; try { ev = JSON.parse(raw); } catch (_) { return new Response("bad json", { status: 400 }); }
  const p = ev && ev.data && ev.data.object && ev.data.object.payment;
  // Only completed, non-refunded payments
  if (!String(ev.type || "").startsWith("payment.") || !p || p.status !== "COMPLETED" || !p.order_id) return new Response("ignored", { status: 200 });
  // Refunds also trigger payment.updated (sometimes before refunded_money is filled in), so skip anything with a refund attached.
  if ((p.refund_ids && p.refund_ids.length) || (p.refunded_money && p.refunded_money.amount > 0)) return new Response("ignored: refund", { status: 200 });
  // Late or replayed events (older than 2 hours) must never produce a "new order" email.
  if (p.created_at && Date.now() - Date.parse(p.created_at) > 2 * 60 * 60 * 1000) return new Response("ignored: old payment", { status: 200 });
  // Claim this payment BEFORE any async work, so notifications that arrive at the same moment can't all send an email.
  if (emailed.has(p.id)) return new Response("duplicate", { status: 200 });
  emailed.add(p.id);
  // Durable claim (survives restarts and works across Cloudflare instances). Written BEFORE sending; removed if sending fails.
  const kvKey = "sent:" + p.id;
  if (env.ORDERS_KV) {
    if (await env.ORDERS_KV.get(kvKey)) return new Response("duplicate", { status: 200 });
    await env.ORDERS_KV.put(kvKey, String(Date.now()), { expirationTtl: 60 * 60 * 24 * 14 });
  }
  const release = () => { emailed.delete(p.id); if (env.ORDERS_KV) return env.ORDERS_KV.delete(kvKey); };
  const { ok, j } = await sqGet(env, "/v2/orders/" + encodeURIComponent(p.order_id));
  if (!ok || !j.order) { await release(); console.log("order fetch failed", JSON.stringify(j)); return new Response("order fetch failed", { status: 500 }); }
  const isEvent = !!(j.order.metadata && j.order.metadata.event_date);
  const isSub = !!(j.order.metadata && j.order.metadata.sub_plan);
  if (!(j.order.metadata && (j.order.metadata.delivery_date || isEvent || isSub))) return new Response("not a website order", { status: 200 });
  { // remember that this email address has used its coupon (one use per email)
    const cp = (j.order.discounts || []).find(d => String(d.uid || "").startsWith("coupon-")), be = j.order.metadata.buyer_email;
    if (cp && be && env.ORDERS_KV) await env.ORDERS_KV.put("coupon:" + String(cp.uid).slice(7) + ":" + be.toLowerCase(), "1");
  }
  const { subject, html, text } = isSub ? buildSubscriptionEmail(j.order, p) : isEvent ? buildEventEmail(j.order, p) : buildEmail(j.order, p);
  if (!env.RESEND_API_KEY || !env.NOTIFY_TO) { await release(); console.log("email not configured"); return new Response("email not configured", { status: 500 }); }
  // Square sends payment.updated several times per payment (and Cloudflare may run several instances at once), so every
  // email carries an idempotency key tied to the payment: Resend ignores repeats of the same key.
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json", "Idempotency-Key": "owner-" + p.id },
    body: JSON.stringify({ from: env.NOTIFY_FROM || "Make Their Day Orders <onboarding@resend.dev>", to: env.NOTIFY_TO.split(",").map(s => s.trim()), subject, html, text, reply_to: (j.order.metadata.buyer_email || undefined) }) });
  if (!r.ok) { await release(); console.log("resend failed", r.status, await r.text()); return new Response("email failed", { status: 500 }); }

  // Customer confirmation (needs a verified sending domain: set CUSTOMER_FROM, e.g. "Make Their Day Bouquets <orders@maketheirdaybouquets.com>").
  // A failure here never blocks the owner email, which has already been sent.
  const buyer = j.order.metadata.buyer_email;
  if (env.CUSTOMER_FROM && buyer) {
    try {
      const c = isSub ? buildSubscriptionCustomerEmail(j.order, p) : isEvent ? buildEventCustomerEmail(j.order, p) : buildCustomerEmail(j.order, p);
      const cr = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json", "Idempotency-Key": "customer-" + p.id },
        body: JSON.stringify({ from: env.CUSTOMER_FROM, to: [buyer], subject: c.subject, html: c.html, text: c.text, reply_to: env.NOTIFY_TO.split(",")[0].trim() }) });
      if (!cr.ok) console.log("customer email failed", cr.status, await cr.text());
    } catch (e) { console.log("customer email error", String(e)); }
  }
  return new Response("sent", { status: 200 });
}

/* ---------- event order emails ---------- */
const eventRows = (order) => {
  const items = (order.line_items || []).map(li => ({ name: (li.name || "Item").replace(/ \(event [^)]*\)$/, ""), qty: li.quantity || "1", total: li.total_money && li.total_money.amount }));
  const subtotal = (order.line_items || []).reduce((a, li) => a + ((li.gross_sales_money && li.gross_sales_money.amount) || 0), 0);
  const tax = order.total_tax_money && order.total_tax_money.amount, total = order.total_money && order.total_money.amount;
  return { items, subtotal, tax, total };
};

export function buildEventEmail(order, payment) {
  const m = order.metadata || {};
  const { items, subtotal, tax, total } = eventRows(order);
  const city = (m.event_address || "").split(",").slice(-2, -1)[0] ? (m.event_address.split(",").slice(-2, -1)[0] || "").trim() : "";
  const maps = m.event_address ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(m.event_address) : "";
  const receipt = payment && payment.receipt_url;
  const deposit = items.find(i => /^Refundable deposit/i.test(i.name));
  const install = items.find(i => /^Installation/i.test(i.name));
  const subject = "New EVENT order · " + (m.event_item || "item") + " · event " + (shortDate(m.event_date) || "date?") + (city ? " · " + city : "") + (m.buyer_name ? " · " + m.buyer_name : "");
  const row = (k, v, raw) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;color:#2b2a26">${raw ? v : esc(v)}</td></tr>` : "";
  const h = t => `<h2 style="font:600 13px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:26px 0 6px">${esc(t)}</h2>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:15px/1.5 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;padding:26px 28px">
<div style="font:italic 26px Georgia,serif;margin-bottom:2px">New event order</div>
<div style="color:#7a7468;margin-bottom:6px">Paid through the website. <strong>Delivery and setup are not scheduled yet &mdash; contact the customer to confirm.</strong></div>
${h("Event")}
<table style="border-collapse:collapse;width:100%">
${row("Date", prettyDate(m.event_date))}
${row("Location", m.event_address ? `${esc(m.event_address)}${maps ? ` &nbsp;<a href="${esc(maps)}" style="color:#b9700f">Map</a>` : ""}` : "", true)}
${row("Color palette", m.event_palette)}
${row("Notes", m.event_notes)}
</table>
${h("Order")}
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
${deposit ? `<p style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:10px 12px;border-radius:4px;margin:10px 0 0"><strong>Includes a ${usd(deposit.total)} refundable deposit.</strong> Refund it in Square when the items are returned.</p>` : ""}
${install ? `<p style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:10px 12px;border-radius:4px;margin:10px 0 0"><strong>Installation was added (${usd(install.total)}).</strong> Confirm the arch or hanging location and timing with the customer.</p>` : ""}
${h("Ordered by")}
<table style="border-collapse:collapse;width:100%">
${row("Name", m.buyer_name)}
${row("Phone", m.buyer_phone ? `<a href="tel:${esc(m.buyer_phone)}" style="color:#2b2a26">${esc(m.buyer_phone)}</a>` : "", true)}
${row("Email", m.buyer_email ? `<a href="mailto:${esc(m.buyer_email)}" style="color:#2b2a26">${esc(m.buyer_email)}</a>` : "", true)}
</table>
${receipt ? `<p style="margin-top:22px"><a href="${esc(receipt)}" style="color:#b9700f">View the Square receipt</a></p>` : ""}
<p style="color:#9a948a;font-size:12px;margin-top:22px">Order ${esc(order.id || "")}</p>
</div></body></html>`;
  const text = ["NEW EVENT ORDER (paid through the website)", "Delivery and setup are not scheduled yet: contact the customer to confirm.", "",
    "EVENT", "Date: " + prettyDate(m.event_date), "Location: " + (m.event_address || ""), "Color palette: " + (m.event_palette || ""), m.event_notes ? "Notes: " + m.event_notes : "",
    "", "ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    deposit ? "Includes a " + usd(deposit.total) + " refundable deposit. Refund it in Square when the items are returned." : "",
    install ? "Installation was added (" + usd(install.total) + "). Confirm the arch or hanging location and timing with the customer." : "",
    "", "ORDERED BY", "Name: " + (m.buyer_name || ""), "Phone: " + (m.buyer_phone || ""), "Email: " + (m.buyer_email || ""),
    receipt ? "\nReceipt: " + receipt : ""].filter(l => l !== "").join("\n");
  return { subject, html, text };
}

export function buildEventCustomerEmail(order, payment) {
  const m = order.metadata || {};
  const first = (m.buyer_name || "").trim().split(/\s+/)[0] || "there";
  const { items, subtotal, tax, total } = eventRows(order);
  const subject = "Your event order is confirmed · " + (shortDate(m.event_date) || "");
  const row = (k, v) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${esc(v)}</td></tr>` : "";
  const hd = t => `<div style="font:600 12px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:22px 0 6px">${esc(t)}</div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:16px/1.6 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#f6f0e6;text-align:center;padding:26px 20px 20px;border-bottom:3px solid #d98a1f">
<a href="https://maketheirdaybouquets.com" style="text-decoration:none"><img src="https://maketheirdaybouquets.com/assets/img/logo.jpg" width="84" height="84" alt="Make Their Day Bouquets" style="display:block;margin:0 auto 10px;border-radius:42px;border:0"><span style="font:italic 24px Georgia,serif;color:#2b2a26">Make Their Day Bouquets</span></a>
</div>
<div style="padding:28px 30px 26px">
<div style="font:italic 30px Georgia,serif;margin-bottom:4px">Thank you, ${esc(first)}!</div>
<p style="margin:0 0 18px;color:#4a4740">Your event order is confirmed. We'll be in touch soon to confirm delivery and setup details. Here's what we have:</p>
${hd("Your event")}
<table style="border-collapse:collapse;width:100%">
${row("Date", prettyDate(m.event_date))}${row("Location", m.event_address)}${row("Color palette", m.event_palette)}${row("Notes", m.event_notes)}
</table>
${hd("Your order")}
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
${items.some(i => /^Refundable deposit/i.test(i.name)) ? `<p style="margin:18px 0 0;color:#4a4740">Your deposit is refundable. We will be in touch about returning the items and refunding it.</p>` : ""}
<p style="margin:24px 0 0;color:#4a4740">Square will send you a separate receipt for your payment. Need to change something? Just reply to this email and we'll help.</p>
<p style="margin:18px 0 0;font:italic 20px Georgia,serif">With love,<br>Make Their Day Bouquets</p>
</div>
<div style="background:#f6f0e6;text-align:center;padding:16px 20px;font-size:12px;color:#7a7468">Santa Cruz County, CA &middot; <a href="https://maketheirdaybouquets.com" style="color:#b9700f;text-decoration:none">maketheirdaybouquets.com</a> &middot; <a href="https://www.instagram.com/maketheirdaybouquets/" style="color:#b9700f;text-decoration:none">@maketheirdaybouquets</a></div>
</div></body></html>`;
  const text = ["Thank you, " + first + "!", "", "Your event order is confirmed. We'll be in touch soon to confirm delivery and setup details.", "",
    "YOUR EVENT", "Date: " + prettyDate(m.event_date), "Location: " + (m.event_address || ""), "Color palette: " + (m.event_palette || ""), m.event_notes ? "Notes: " + m.event_notes : "",
    "", "YOUR ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    "", "Square will send you a separate receipt. Need to change something? Just reply to this email.", "", "With love,", "Make Their Day Bouquets"].filter(l => l !== "").join("\n");
  return { subject, html, text };
}

/* ---------- subscription order emails ---------- */
const subFreq = m => { const t = String((m && m.sub_plan) || "").split(" · ")[0].split(", ").slice(1).join(", ").toLowerCase(); return Object.keys(SUB_FREQ).find(k => SUB_FREQ[k].label.toLowerCase() === t) || "weekly"; };
const subSchedule = m => { const [a, b] = String(m.sub_plan || "").split(" · ")[2] ? String(m.sub_plan).split(" · ")[2].split(" to ") : []; return subscriptionDates(a, b, subFreq(m)); };
const subPlanText = m => String((m && m.sub_plan) || "").split(" · ").slice(0, 2).join(" · ");
const subRecipientName = m => { const x = String((m && m.recipient) || ""); const k = x.lastIndexOf(", +"); return k > 0 ? x.slice(0, k) : x; };
const prettyShort = ymd => /^\d{4}-\d{2}-\d{2}$/.test(ymd || "") ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).format(new Date(ymd + "T12:00:00Z")) : "";

/** A printable gift certificate card (inline styles, so it prints from an email). */
function certificateHtml(m, dates) {
  const plan = subPlanText(m).replace(" · ", " · ");
  const first = dates[0], last = dates[dates.length - 1];
  return `<table role="presentation" style="width:100%;border-collapse:separate;border:3px double #b9700f;border-radius:6px;background:#fffdf8;margin:12px 0"><tr><td style="padding:30px 26px;text-align:center">
<div style="font:600 11px Arial,sans-serif;letter-spacing:.28em;text-transform:uppercase;color:#b9700f">Make Their Day Bouquets</div>
<div style="font:italic 38px Georgia,serif;margin:10px 0 2px;color:#2b2a26">Gift Certificate</div>
<div style="font:italic 20px Georgia,serif;color:#7a7468;margin-bottom:18px">A flower subscription, just for you</div>
<div style="font:600 11px Arial,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#7a7468">For</div>
<div style="font:italic 30px Georgia,serif;margin:2px 0 16px">${esc(subRecipientName(m))}</div>
<div style="font:16px/1.6 Arial,sans-serif;color:#4a4740">${esc(plan)}<br>${dates.length} delivery${dates.length === 1 ? "" : " deliveries"} of fresh, seasonal flowers<br>${first ? esc(prettyShort(first)) + (dates.length > 1 ? " &ndash; " + esc(prettyShort(last)) : "") : ""}</div>
${m.gift_message ? `<div style="font:italic 19px/1.5 Georgia,serif;margin:18px auto 0;max-width:420px;color:#2b2a26">&ldquo;${esc(m.gift_message)}&rdquo;</div>` : ""}
<div style="font:13px/1.6 Arial,sans-serif;color:#7a7468;margin-top:20px">Your flowers will arrive at your door on each delivery date. Nothing more to do!<br>Questions? maketheirdaybouquets@gmail.com</div>
</td></tr></table>`;
}
const certText = (m, dates) => ["GIFT CERTIFICATE", "A flower subscription for " + subRecipientName(m), subPlanText(m) + ", " + dates.length + " deliveries", dates.length ? prettyShort(dates[0]) + (dates.length > 1 ? " - " + prettyShort(dates[dates.length - 1]) : "") : "", m.gift_message ? '"' + m.gift_message + '"' : ""].filter(Boolean).join("\n");

export function buildSubscriptionEmail(order, payment) {
  const m = order.metadata || {};
  const { items, subtotal, tax, total } = eventRows(order);
  const dates = subSchedule(m);
  const maps = m.address ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(m.address) : "";
  const receipt = payment && payment.receipt_url;
  const subject = "New SUBSCRIPTION · " + (subPlanText(m) || "plan") + (m.buyer_name ? " · " + m.buyer_name : "");
  const row = (k, v, raw) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;color:#2b2a26">${raw ? v : esc(v)}</td></tr>` : "";
  const h = t => `<h2 style="font:600 13px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:26px 0 6px">${esc(t)}</h2>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:15px/1.5 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;padding:26px 28px">
<div style="font:italic 26px Georgia,serif;margin-bottom:2px">New subscription</div>
<div style="color:#7a7468;margin-bottom:6px">Paid in full through the website (${dates.length} deliveries).</div>
${h("Subscription")}
<table style="border-collapse:collapse;width:100%">
${row("Plan", subPlanText(m))}${row("Color palette", m.sub_palette)}${row("Deliver to", m.recipient)}
${row("Address", m.address ? `${esc(m.address)}${maps ? ` &nbsp;<a href="${esc(maps)}" style="color:#b9700f">Map</a>` : ""}` : "", true)}
${row("Card message", m.gift_message)}${row("Delivery notes", m.delivery_notes)}
</table>
${m.gift_cert ? h("Gift certificate") + `<p style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:10px 12px;border-radius:4px;margin:0 0 8px"><strong>The customer asked for a gift certificate:</strong> ${esc(m.gift_cert)}.${/print/.test(m.gift_cert) ? " Print this one" + (/deliver with first/.test(m.gift_cert) ? " and bring it with the first delivery (" + esc(prettyDate(dates[0])) + ")." : " and mail it to them.") : ""}</p>` + certificateHtml(m, dates) : ""}
${h("Delivery dates")}
<p style="margin:0;line-height:1.9">${dates.map((d, i) => `${i + 1}. ${esc(prettyDate(d))}`).join("<br>")}</p>
${h("Order")}
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
${h("Ordered by")}
<table style="border-collapse:collapse;width:100%">
${row("Name", m.buyer_name)}
${row("Phone", m.buyer_phone ? `<a href="tel:${esc(m.buyer_phone)}" style="color:#2b2a26">${esc(m.buyer_phone)}</a>` : "", true)}
${row("Email", m.buyer_email ? `<a href="mailto:${esc(m.buyer_email)}" style="color:#2b2a26">${esc(m.buyer_email)}</a>` : "", true)}
</table>
${receipt ? `<p style="margin-top:22px"><a href="${esc(receipt)}" style="color:#b9700f">View the Square receipt</a></p>` : ""}
<p style="color:#9a948a;font-size:12px;margin-top:22px">Order ${esc(order.id || "")}</p>
</div></body></html>`;
  const text = ["NEW SUBSCRIPTION (paid in full through the website)", "", "Plan: " + (subPlanText(m) || ""), m.sub_palette ? "Color palette: " + m.sub_palette : "", "Deliver to: " + (m.recipient || ""), "Address: " + (m.address || ""),
    m.gift_message ? "Card message: " + m.gift_message : "", m.delivery_notes ? "Delivery notes: " + m.delivery_notes : "",
    m.gift_cert ? "\nGIFT CERTIFICATE REQUESTED: " + m.gift_cert + "\n" + certText(m, dates) : "",
    "", "DELIVERY DATES", ...dates.map((d, i) => (i + 1) + ". " + prettyDate(d)),
    "", "ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    "", "ORDERED BY", "Name: " + (m.buyer_name || ""), "Phone: " + (m.buyer_phone || ""), "Email: " + (m.buyer_email || ""),
    receipt ? "\nReceipt: " + receipt : ""].filter(l => l !== "").join("\n");
  return { subject, html, text };
}

export function buildSubscriptionCustomerEmail(order, payment) {
  const m = order.metadata || {};
  const first = (m.buyer_name || "").trim().split(/\s+/)[0] || "there";
  const { items, subtotal, tax, total } = eventRows(order);
  const dates = subSchedule(m);
  const subject = "Your flower subscription is confirmed";
  const row = (k, v) => v ? `<tr><td style="padding:6px 14px 6px 0;color:#7a7468;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${esc(v)}</td></tr>` : "";
  const hd = t => `<div style="font:600 12px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#b9700f;margin:22px 0 6px">${esc(t)}</div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f6f0e6;padding:22px 12px;font:16px/1.6 Arial,sans-serif;color:#2b2a26">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#f6f0e6;text-align:center;padding:26px 20px 20px;border-bottom:3px solid #d98a1f">
<a href="https://maketheirdaybouquets.com" style="text-decoration:none"><img src="https://maketheirdaybouquets.com/assets/img/logo.jpg" width="84" height="84" alt="Make Their Day Bouquets" style="display:block;margin:0 auto 10px;border-radius:42px;border:0"><span style="font:italic 24px Georgia,serif;color:#2b2a26">Make Their Day Bouquets</span></a>
</div>
<div style="padding:28px 30px 26px">
<div style="font:italic 30px Georgia,serif;margin-bottom:4px">Thank you, ${esc(first)}!</div>
<p style="margin:0 0 18px;color:#4a4740">Your flower subscription is confirmed. Fresh, seasonal flowers are on their way. Here's what we have:</p>
${hd("Your subscription")}
<table style="border-collapse:collapse;width:100%">
${row("Plan", subPlanText(m))}${row("Color palette", m.sub_palette)}${row("Deliver to", m.recipient)}${row("Address", m.address)}${row("Card message", m.gift_message)}
</table>
${/email/.test(m.gift_cert || "") ? hd("Your gift certificate") + `<p style="margin:0;color:#4a4740">Print this email, or save it as a PDF, to give as a gift.</p>` + certificateHtml(m, dates) : ""}
${/print:/.test(m.gift_cert || "") ? `<p style="background:#fdf3e1;border-left:4px solid #d98a1f;padding:10px 12px;border-radius:4px;margin:16px 0 0">${/deliver with first/.test(m.gift_cert) ? "We'll bring a printed gift certificate with the first delivery." : "We'll mail a printed gift certificate to you."}</p>` : ""}
${hd("Your delivery dates")}
<p style="margin:0;line-height:1.9">${dates.map((d, i) => `${i + 1}. ${esc(prettyDate(d))}`).join("<br>")}</p>
${hd("Your order")}
<table style="border-collapse:collapse;width:100%">
${items.map(i => `<tr><td style="padding:5px 0">${esc(i.name)} × ${esc(i.qty)}</td><td style="padding:5px 0;text-align:right">${usd(i.total)}</td></tr>`).join("")}
${subtotal ? `<tr><td style="padding:5px 0;color:#7a7468">Subtotal</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(subtotal)}</td></tr>` : ""}
${tax ? `<tr><td style="padding:5px 0;color:#7a7468">Tax</td><td style="padding:5px 0;text-align:right;color:#7a7468">${usd(tax)}</td></tr>` : ""}
<tr><td style="padding:8px 0;border-top:1px solid #e3dccf;font-weight:bold">Total paid</td><td style="padding:8px 0;border-top:1px solid #e3dccf;text-align:right;font-weight:bold">${usd(total)}</td></tr>
</table>
<p style="margin:24px 0 0;color:#4a4740">Square will send you a separate receipt for your payment. Need to change a date or a detail? Just reply to this email and we'll help.</p>
<p style="margin:18px 0 0;font:italic 20px Georgia,serif">With love,<br>Make Their Day Bouquets</p>
</div>
<div style="background:#f6f0e6;text-align:center;padding:16px 20px;font-size:12px;color:#7a7468">Santa Cruz County, CA &middot; <a href="https://maketheirdaybouquets.com" style="color:#b9700f;text-decoration:none">maketheirdaybouquets.com</a> &middot; <a href="https://www.instagram.com/maketheirdaybouquets/" style="color:#b9700f;text-decoration:none">@maketheirdaybouquets</a></div>
</div></body></html>`;
  const text = ["Thank you, " + first + "!", "", "Your flower subscription is confirmed.", "", "Plan: " + (subPlanText(m) || ""), "Deliver to: " + (m.recipient || ""), "Address: " + (m.address || ""),
    /email/.test(m.gift_cert || "") ? "\nYOUR GIFT CERTIFICATE (print this email or save it as a PDF)\n" + certText(m, dates) : "",
    /print:/.test(m.gift_cert || "") ? (/deliver with first/.test(m.gift_cert) ? "We'll bring a printed gift certificate with the first delivery." : "We'll mail a printed gift certificate to you.") : "",
    "", "YOUR DELIVERY DATES", ...dates.map((d, i) => (i + 1) + ". " + prettyDate(d)),
    "", "YOUR ORDER", ...items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), tax ? "Tax: " + usd(tax) : "", "Total paid: " + usd(total),
    "", "Square will send you a separate receipt. Need to change something? Just reply to this email.", "", "With love,", "Make Their Day Bouquets"].filter(l => l !== "").join("\n");
  return { subject, html, text };
}

/* ---------- Wedding a la carte inquiries ---------- */
// Same list and prices as wedding.html. Prices are an estimate; the Worker recomputes the total from this list.
export const WEDDING_MENU = [
  { cat: "Bridal Bouquets & Personal Flowers", items: [
    { id: "petite-bridal-bouquet", name: "Petite Bridal Bouquet", price: 14500 },
    { id: "signature-bridal-bouquet", name: "Signature Bridal Bouquet", price: 19500 },
    { id: "deluxe-bridal-bouquet", name: "Deluxe Bridal Bouquet", price: 25000 },
    { id: "cascading-bridal-bouquet", name: "Cascading Bridal Bouquet", price: 28500 },
    { id: "bridesmaid-bouquet", name: "Bridesmaid Bouquet", price: 9500 },
    { id: "petite-bridesmaid-bouquet", name: "Petite Bridesmaid Bouquet", price: 7500 },
    { id: "maid-of-honor-bouquet", name: "Maid of Honor Bouquet", price: 11500 },
    { id: "toss-bouquet", name: "Toss Bouquet", price: 4500 },
    { id: "flower-girl-bouquet", name: "Flower Girl Bouquet", price: 4500 },
    { id: "flower-girl-basket-with-flowers", name: "Flower Girl Basket with Flowers", price: 5500 },
    { id: "flower-girl-petals", name: "Flower Girl Petals", price: 2000 },
    { id: "standard-boutonniere", name: "Standard Boutonniere", price: 2500 },
    { id: "pocket-boutonniere", name: "Pocket Boutonniere", price: 3500 },
    { id: "pin-on-corsage", name: "Pin-On Corsage", price: 3500 },
    { id: "wrist-corsage", name: "Wrist Corsage", price: 4500 },
    { id: "flower-crown", name: "Flower Crown", price: 6500 },
    { id: "floral-hair-comb", name: "Floral Hair Comb", price: 3000 },
    { id: "floral-hairpins", name: "Floral Hairpins", price: 1500 },
    { id: "floral-jewelry", name: "Floral Jewelry", price: 4500 } ] },
  { cat: "Reception Flowers & Centerpieces", items: [
    { id: "individual-bud-vase", name: "Individual Bud Vase", price: 2000 },
    { id: "bud-vase-trio", name: "Bud Vase Trio", price: 5500 },
    { id: "petite-centerpiece", name: "Petite Centerpiece", price: 6500 },
    { id: "signature-centerpiece", name: "Signature Centerpiece", price: 12500 },
    { id: "deluxe-centerpiece", name: "Deluxe Centerpiece", price: 17500 },
    { id: "elevated-centerpiece", name: "Elevated Centerpiece", price: 25000 },
    { id: "sweetheart-table-arrangement", name: "Sweetheart Table Arrangement", price: 17500 },
    { id: "long-and-low-table-arrangement", name: "Long and Low Table Arrangement", price: 19500 },
    { id: "welcome-table-arrangement", name: "Welcome Table Arrangement", price: 9500 },
    { id: "guest-book-table-arrangement", name: "Guest Book Table Arrangement", price: 8500 },
    { id: "bar-arrangement", name: "Bar Arrangement", price: 13500 },
    { id: "buffet-arrangement", name: "Buffet Arrangement", price: 17500 },
    { id: "cake-flowers-loose-stems", name: "Cake Flowers (Loose Stems)", price: 3500 },
    { id: "cake-table-arrangement", name: "Cake Table Arrangement", price: 8500 },
    { id: "greenery-garland", name: "Greenery Garland", price: 2000, unit: "per foot" },
    { id: "greenery-garland-with-floral-accents", name: "Greenery Garland with Floral Accents", price: 3500, unit: "per foot" },
    { id: "flower-heavy-garland", name: "Flower-Heavy Garland", price: 6500, unit: "per foot" } ] },
  { cat: "Ceremony Flowers", items: [
    { id: "aisle-chair-or-pew-flowers", name: "Aisle Chair or Pew Flowers", price: 3500, unit: "each" },
    { id: "ground-meadow-arrangement", name: "Ground Meadow Arrangement", price: 12500, unit: "each" },
    { id: "ceremony-urn-arrangement", name: "Ceremony Urn Arrangement", price: 25000, unit: "each" },
    { id: "single-arch-floral-accent", name: "Single Arch Floral Accent", price: 22500 },
    { id: "two-piece-arch-design", name: "Two-Piece Arch Design", price: 45000 },
    { id: "large-partial-floral-arch", name: "Large Partial Floral Arch", price: 75000 },
    { id: "full-floral-arch", name: "Full Floral Arch", price: 150000 } ] },
  { cat: "Delivery & Additional Services", items: [
    { id: "small-local-wedding-delivery", name: "Small Local Wedding Delivery", price: 5000 },
    { id: "large-wedding-delivery", name: "Large Wedding Delivery", price: 10000, unit: "$100–$150, based on size and distance" },
    { id: "reception-setup", name: "Reception Setup", price: 15000 },
    { id: "ceremony-installation", name: "Ceremony Installation", price: 15000 },
    { id: "ceremony-to-reception-floral-repurposing", name: "Ceremony-to-Reception Floral Repurposing", price: 10000 },
    { id: "breakdown-and-collection", name: "Breakdown and Collection", price: 15000 },
    { id: "additional-on-site-labor", name: "Additional On-Site Labor", price: 6000, unit: "per person, per hour" } ] }
];
export function validateWeddingInquiry(b) {
  if (!b || typeof b !== "object") return { error: "Invalid request." };
  if (b.website) return { error: "Invalid request." }; // honeypot
  const lookup = {}; WEDDING_MENU.forEach(c => c.items.forEach(i => { lookup[i.id] = i; }));
  const seen = {}, items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const def = lookup[it && it.id], q = Number(it && it.qty);
    if (!def) return { error: "One of those items isn't on our menu." };
    if (!Number.isInteger(q) || q < 1 || q > 99) return { error: "Please check the quantities." };
    if (seen[def.id]) return { error: "Please check the quantities." };
    seen[def.id] = 1; items.push({ name: def.name + (def.unit && def.unit !== "each" ? " (" + def.unit + ")" : ""), qty: q, unit: def.price, total: def.price * q });
  }
  if (!items.length) return { error: "Please add at least one item." };
  const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
  const name = str(b.name, 100), email = str(b.email, 200), date = str(b.date, 10);
  if (!name) return { error: "Please enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Please enter a valid email address." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Please enter your wedding date." };
  return { inquiry: { items, total: items.reduce((s, i) => s + i.total, 0), name, email, phone: str(b.phone, 40), date, venue: str(b.venue, 200), notes: str(b.notes, 2000) } };
}
export function buildWeddingEmail(q) {
  const rows = q.items.map(i => `<tr><td style="padding:6px 14px 6px 0">${esc(i.name)} &times; ${i.qty}</td><td style="padding:6px 0;text-align:right">${usd(i.total)}</td></tr>`).join("");
  const info = (k, v) => v ? `<tr><td style="padding:4px 14px 4px 0;color:#7a7468;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v).replace(/\n/g, "<br>")}</td></tr>` : "";
  const html = `<div style="font-family:Georgia,serif;color:#2b2a26;max-width:560px"><h2 style="font-weight:500">Wedding inquiry from ${esc(q.name)}</h2>
<table style="margin-bottom:14px">${info("Email", q.email)}${info("Phone", q.phone)}${info("Wedding date", q.date)}${info("Venue", q.venue)}${info("Notes", q.notes)}</table>
<table style="width:100%;border-top:1px solid #ddd;border-collapse:collapse">${rows}<tr><td style="padding:10px 0;border-top:1px solid #ddd"><b>Estimated total</b></td><td style="padding:10px 0;border-top:1px solid #ddd;text-align:right"><b>${usd(q.total)}</b></td></tr></table>
<p style="color:#7a7468;font-size:13px">All prices are starting prices; delivery, setup and tax are quoted separately. Full-service weddings have a $1,500 floral minimum; there is no minimum for pickup-only orders. Reply to this email to reach ${esc(q.name)}.</p></div>`;
  const text = ["Wedding inquiry from " + q.name, "Email: " + q.email, q.phone && "Phone: " + q.phone, "Wedding date: " + q.date, q.venue && "Venue: " + q.venue, q.notes && "Notes: " + q.notes, "",
    ...q.items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), "Estimated total: " + usd(q.total)].filter(l => l).join("\n");
  return { subject: "Wedding inquiry: " + q.name + " (" + q.date + ")", html, text };
}
export function buildWeddingCustomerEmail(q) {
  const rows = q.items.map(i => `<tr><td style="padding:6px 14px 6px 0">${esc(i.name)} &times; ${i.qty}</td><td style="padding:6px 0;text-align:right">${usd(i.total)}</td></tr>`).join("");
  const html = `<div style="font-family:Georgia,serif;color:#2b2a26;max-width:560px"><h2 style="font-weight:500">Thank you, ${esc(q.name)}!</h2>
<p>We received your wedding flower inquiry for ${esc(q.date)} and will be in touch soon with a personal quote.</p>
<table style="width:100%;border-top:1px solid #ddd;border-collapse:collapse">${rows}<tr><td style="padding:10px 0;border-top:1px solid #ddd"><b>Estimated total</b></td><td style="padding:10px 0;border-top:1px solid #ddd;text-align:right"><b>${usd(q.total)}</b></td></tr></table>
<p style="color:#7a7468;font-size:13px">All prices are starting prices. Final pricing depends on flower selection, seasonal availability, arrangement size and design complexity. Delivery, setup, installation, rentals and breakdown are quoted separately. Full-service weddings have a $1,500 floral minimum; there is no minimum for pickup-only a la carte orders.</p><p>With love,<br>Make Their Day Bouquets</p></div>`;
  const text = ["Thank you, " + q.name + "!", "We received your wedding flower inquiry for " + q.date + " and will be in touch soon with a personal quote.", "", ...q.items.map(i => i.name + " x " + i.qty + "  " + usd(i.total)), "Estimated total: " + usd(q.total), "", "This is an estimate only. Delivery, setup and tax are quoted separately.", "", "With love,", "Make Their Day Bouquets"].join("\n");
  return { subject: "We received your wedding flower inquiry", html, text };
}
export async function sendWeddingInquiry(env, q) {
  if (!env.RESEND_API_KEY || !env.NOTIFY_TO) throw new Error("email not configured");
  const mail = buildWeddingEmail(q);
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.NOTIFY_FROM || "Make Their Day Orders <onboarding@resend.dev>", to: env.NOTIFY_TO.split(",").map(s => s.trim()), subject: mail.subject, html: mail.html, text: mail.text, reply_to: q.email }) });
  if (!r.ok) throw new Error("resend failed " + r.status);
  if (env.CUSTOMER_FROM) {
    try { const c = buildWeddingCustomerEmail(q);
      await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ from: env.CUSTOMER_FROM, to: [q.email], subject: c.subject, html: c.html, text: c.text, reply_to: env.NOTIFY_TO.split(",")[0].trim() }) });
    } catch (e) { console.log("wedding customer email error", String(e)); }
  }
}

/* ---------- HTTP ---------- */
function cors(env, req) {
  const allowed = (env.ALLOWED_ORIGINS || "https://maketheirdaybouquets.com,https://www.maketheirdaybouquets.com,https://stevenhinkel11.github.io").split(",").map(s => s.trim());
  const origin = req.headers.get("Origin") || "";
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return { "Access-Control-Allow-Origin": ok ? origin : allowed[0], "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
}
const json = (obj, status, h) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...h } });

export default {
  async fetch(req, env) {
    const h = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/webhook") return handleWebhook(req, env);
    if (req.method === "POST" && path === "/coupon") {
      let b; try { b = await req.json(); } catch (_) { return json({ valid: false, message: "Invalid request." }, 400, h); }
      const c = couponLookup(b && b.code); if (c.error) return json({ valid: false, message: c.error }, 200, h);
      const sub = Number(b.subtotal) || 0, off = sub > 0 ? couponDiscount(c.def, sub) : c.def.amountOff;
      if (sub > 0 && off <= 0) return json({ valid: false, message: "Add a little more to your cart to use this coupon." }, 200, h);
      return json({ valid: true, code: c.code, label: c.def.label, amountOff: off }, 200, h);
    }
    if (req.method === "POST" && path === "/wedding-inquiry") {
      let b; try { b = await req.json(); } catch (_) { return json({ error: "Invalid request." }, 400, h); }
      const v = validateWeddingInquiry(b); if (v.error) return json({ error: v.error }, 400, h);
      try { await sendWeddingInquiry(env, v.inquiry); return json({ ok: true }, 200, h); }
      catch (e) { console.log("wedding inquiry failed", String(e)); return json({ error: "We couldn't send that right now. Please try again, or email us directly." }, 502, h); }
    }
    if (req.method === "POST" && path === "/subscription-checkout") {
      let b; try { b = await req.json(); } catch (_) { return json({ error: "Invalid request." }, 400, h); }
      const v = validateSubscriptionOrder(b); if (v.error) return json({ error: v.error }, 400, h);
      try { const { url, embedUrl } = await createSubscriptionPaymentLink(env, v.order); return json({ url, embedUrl }, 200, h); }
      catch (e) { return json({ error: "We couldn't start checkout right now. Please try again, or contact us.", detail: env.SQUARE_ENV === "sandbox" ? (e.detail || String(e.message || e)) : undefined }, 502, h); }
    }
    if (req.method === "POST" && path === "/event-checkout") {
      let b; try { b = await req.json(); } catch (_) { return json({ error: "Invalid request." }, 400, h); }
      const v = validateEventOrder(b); if (v.error) return json({ error: v.error }, 400, h);
      try { const { url, embedUrl } = await createEventPaymentLink(env, v.order); return json({ url, embedUrl }, 200, h); }
      catch (e) { return json({ error: "We couldn't start checkout right now. Please try again, or contact us.", detail: env.SQUARE_ENV === "sandbox" ? (e.detail || String(e.message || e)) : undefined }, 502, h); }
    }
    if (req.method !== "POST" || path !== "/checkout") return json({ error: "Not found." }, 404, h);
    let body; try { body = await req.json(); } catch (_) { return json({ error: "Invalid request." }, 400, h); }
    const v = validateOrder(body); if (v.error) return json({ error: v.error }, 400, h);
    if (v.order.coupon && env.ORDERS_KV && await env.ORDERS_KV.get("coupon:" + v.order.coupon.code + ":" + v.order.customer.email.toLowerCase()))
      return json({ error: "That coupon has already been used with this email address." }, 400, h);
    try { const { url, embedUrl } = await createPaymentLink(env, v.order); return json({ url, embedUrl }, 200, h); }
    catch (e) { return json({ error: "We couldn't start checkout right now. Please try again, or contact us.", detail: env.SQUARE_ENV === "sandbox" ? (e.detail || String(e.message || e)) : undefined }, 502, h); }
  }
};
