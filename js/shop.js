/* Shared shop logic: products, cart, delivery rules.
   The Cloudflare Worker (worker/worker.js) repeats the delivery rules server-side and is the source of truth for prices. */
(function () {
  // Set this to the deployed Worker URL, e.g. "https://mtd-checkout.YOURNAME.workers.dev/checkout"
  const CHECKOUT_API = "https://mtd-checkout.stevenhinkel.workers.dev/checkout";

  const PRODUCTS = [
    {
      id: "christmas-truck", name: "Christmas Bounty", price: 15000,
      description: "Holiday arrangement in a keepsake-style truck tin.", image: "assets/img/xmas-truck-2.jpg", image800: "assets/img/800/xmas-truck-2.jpg", alt: "Red roses, red and white tulips, white mums and pine in a white tin with a red truck carrying a Christmas tree"
    },
    {
      id: "christmas-tree", name: "Christmas Tree Centerpiece", price: 12500,
      description: "A tabletop tree of fresh greens and blooms.", image: "assets/img/xmas-tree.jpg", image800: "assets/img/800/xmas-tree.jpg", alt: "Tabletop Christmas tree of fresh evergreens with red roses, red and white tulips and red berries"
    },
    {
      id: "christmas-candy-cane", name: "Candy Cane Centerpiece", price: 12500,
      description: "Arranged in a candy cane wrapped container.", image: "assets/img/xmas-candy-cane.jpg", image800: "assets/img/800/xmas-candy-cane.jpg", alt: "Red roses, burgundy leucadendron, a succulent and berries in a container wrapped in candy canes"
    },
    {
      id: "christmas-scarlet", name: "Artful Christmas", price: 12500,
      description: "Exact flowers vary by season.", image: "assets/img/xmas-scarlet.jpg", image800: "assets/img/800/xmas-scarlet.jpg", alt: "Red roses and anemone with a succulent, thistle, berries and eucalyptus in a cream vase"
    },
    {
      id: "petite-bouquet", name: "Petite Bouquet", price: 5500, // cents
      description: "A sweet, thoughtfully arranged bouquet, hand-wrapped and finished with a ribbon.",
      image: "assets/img/wildflower-deck.jpg", image800: "assets/img/800/wildflower-deck.jpg", alt: "Hand-wrapped bouquet with a ribbon"
    },
    {
      id: "signature-arrangement", name: "Signature Arrangement", price: 10000,
      description: "A full, lush floral arrangement, beautifully designed in a vase or container.",
      image: "assets/img/pink-bowl.jpg", image800: "assets/img/800/pink-bowl.jpg", alt: "Hot pink and orange roses, cosmos, marigold and gerbera daisies in a white bowl"
    },
    {
      id: "deluxe-arrangement", name: "Deluxe Arrangement", price: 15000, priceNote: "starting at",
      description: "Our most abundant, showstopping floral designs, artfully arranged in a vase or container.",
      image: "assets/img/lavender-magenta.jpg", image800: "assets/img/800/lavender-magenta.jpg", alt: "Lavender roses, magenta blooms and white daisies in a glass vase"
    },
    {
      id: "sunset-soiree", name: "Sunset Soirée", price: 15000,
      description: "Exact flowers vary by season.", image: "assets/img/pink-bowl.jpg", image800: "assets/img/800/pink-bowl.jpg", alt: "Pink and orange arrangement in a white bowl"
    },
    {
      id: "golden-hour-hand-wrapped", name: "Golden Hour, Hand Wrapped", price: 7500,
      description: "Exact flowers vary by season.", image: "assets/img/7166.jpg", image800: "assets/img/800/7166.jpg", alt: "Hand-wrapped bouquet of peach roses and daisies"
    },
    {
      id: "autumn-jewel", name: "Autumn Jewel", price: 5500,
      description: "Exact flowers vary by season.", image: "assets/img/purple-orange-bouquets.jpg", image800: "assets/img/800/purple-orange-bouquets.jpg", alt: "Purple and orange bouquets"
    },
    {
      id: "lavender-love-vase", name: "Lavender Love, Vase", price: 10000,
      description: "Exact flowers vary by season.", image: "assets/img/lavender-magenta.jpg", image800: "assets/img/800/lavender-magenta.jpg", alt: "Lavender roses and magenta blooms in a glass vase"
    },
    {
      id: "lavender-love-hand-wrapped", name: "Lavender Love, Hand Wrapped", price: 7500,
      description: "Exact flowers vary by season.", image: "assets/img/pink-white-bouquet.jpg", image800: "assets/img/800/pink-white-bouquet.jpg", alt: "Hand-wrapped bouquet of lavender roses and chrysanthemums"
    },
    {
      id: "rustic-romance", name: "Rustic Romance", price: 5500,
      description: "Exact flowers vary by season.", image: "assets/img/wildflower-deck.jpg", image800: "assets/img/800/wildflower-deck.jpg", alt: "Kraft-wrapped wildflower bouquet"
    },
    {
      id: "golden-hour-vase", name: "Golden Hour, Vase", price: 10000,
      description: "Exact flowers vary by season.", image: "assets/img/7165.jpg", image800: "assets/img/800/7165.jpg", alt: "Pink gerbera and yellow roses in a bowl"
    },
    {
      id: "spanish-sunset", name: "Spanish Sunset", price: 15000,
      description: "Exact flowers vary by season.", image: "assets/img/spanish-sunset.jpg", image800: "assets/img/800/spanish-sunset.jpg", alt: "Orange calla lilies, yellow ranunculus and red and orange roses in a textured gray bowl"
    },
    {
      id: "tea-and-sympathy", name: "Tea and Sympathy", price: 10000,
      description: "Includes a beautiful keepsake teapot.", image: "assets/img/tea-and-sympathy.jpg", image800: "assets/img/800/tea-and-sympathy.jpg", alt: "Floral china teapot filled with lilac alstroemeria, purple tulips and cream roses"
    }
  ];

  // ZIP codes we deliver to: everywhere between Boulder Creek and Aptos (Santa Cruz County ZIPs, minus Watsonville). See worker/README.md.
  const ZIPS = {
    "95001": "Aptos", "95003": "Aptos", "95005": "Ben Lomond", "95006": "Boulder Creek", "95007": "Brookdale",
    "95010": "Capitola", "95017": "Davenport", "95018": "Felton", "95041": "Mount Hermon",
    "95060": "Santa Cruz", "95061": "Santa Cruz", "95062": "Santa Cruz", "95063": "Santa Cruz", "95064": "Santa Cruz",
    "95065": "Santa Cruz", "95066": "Scotts Valley", "95067": "Scotts Valley", "95073": "Soquel"
  };

  const RULES = {
    cutoffHour: 11,          // order before 11:00 AM Pacific for same-day delivery
    maxDaysAhead: 120,
    deliveryDays: [0, 1, 2, 3, 4, 5, 6], // 0 = Sunday ... 6 = Saturday
    closedDates: []          // e.g. ["2026-12-25"]
  };

  const KEY = "mtd_cart_v1";
  const money = c => "$" + (c / 100).toFixed(2);
  const find = id => PRODUCTS.find(p => p.id === id);

  const Cart = {
    get() { try { return (JSON.parse(localStorage.getItem(KEY)) || []).filter(i => find(i.id) && i.qty > 0); } catch (_) { return []; } },
    save(items) { try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (_) {} document.dispatchEvent(new CustomEvent("cart:change")); },
    add(id, n = 1) { const items = this.get(); const it = items.find(i => i.id === id); if (it) it.qty = Math.min(10, it.qty + n); else items.push({ id, qty: Math.min(10, n) }); this.save(items); },
    setQty(id, qty) { let items = this.get(); const it = items.find(i => i.id === id); if (!it) return; it.qty = qty; items = items.filter(i => i.qty > 0); this.save(items); },
    clear() { this.save([]); },
    count() { return this.get().reduce((a, i) => a + i.qty, 0); },
    subtotal() { return this.get().reduce((a, i) => a + find(i.id).price * i.qty, 0); }
  };

  // Current date/time in Pacific time
  function ptNow() {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
    const g = t => parts.find(p => p.type === t).value;
    return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: +g("hour"), minute: +g("minute") };
  }
  const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  function earliestDate() { const n = ptNow(); return n.hour < RULES.cutoffHour ? n.date : addDays(n.date, 1); }
  function latestDate() { return addDays(ptNow().date, RULES.maxDaysAhead); }
  function dateProblem(ymd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "")) return "Please choose a delivery date.";
    if (ymd < earliestDate()) return "That date is too soon. Same-day delivery needs an order before 11:00 AM Pacific.";
    if (ymd > latestDate()) return "Please choose a date within the next " + RULES.maxDaysAhead + " days.";
    if (RULES.closedDates.includes(ymd)) return "We're not delivering on that date. Please choose another.";
    const dow = new Date(ymd + "T12:00:00Z").getUTCDay();
    if (!RULES.deliveryDays.includes(dow)) return "We don't deliver on that day. Please choose another.";
    return "";
  }
  const zipCity = z => ZIPS[String(z || "").trim()] || "";

  // ---- Event items (sold from events.html through event-order.html). Prices here are for display; the Worker decides the real price. ----
  const EVENT_API = CHECKOUT_API.replace(/\/checkout$/, "/event-checkout");
  const EVENT_RULES = { minDaysAhead: 7, maxDaysAhead: 365, maxQty: 50 };
  const EVENT_ITEMS = {
    "eucalyptus-garland-frame-swag": {
      sizeNote: "Choose Large for a thicker, fuller garland with more flowers and a swag for a larger frame.",
      name: "Eucalyptus Garland and Frame Swag",
      description: "A delicate 3 foot eucalyptus garland and a swag for an 11 x 16 frame, with roses in your color palette.",
      sizes: [{ id: "standard", label: "Standard", price: 15000 }, { id: "large", label: "Large", price: 30000 }]
    },
    "bud-vase-party-package": {
      name: "Bud Vase Party Package", minDaysAhead: 0,
      colorChoices: ["Soft and Romantic", "Bright and Bold", "Designer's Choice"],
      description: "32 bud vases, each filled with fresh seasonal blooms.",
      sizes: [{ id: "standard", label: "Standard", price: 19500 }]
    },
    "white-rose-greenery-garland": {
      name: "White Rose & Mixed Greenery Garland",
      orderNotice: "Your garland is delivered assembled and ready to place. If you would like it installed that will require an additional installation fee.",
      addons: [{ id: "installation", label: "Installation", note: "per garland", price: 15000 }],
      description: "A lush garland of fresh, textured greenery accented with classic white roses.",
      sizes: [{ id: "standard", label: "Standard", price: 30000 }]
    },
    "grand-statement-arrangement": {
      name: "Grand Statement Arrangement",
      description: "Bold, abundant and designed to impress. Featuring elegant calla lilies, lush hydrangeas, romantic roses, towering seasonal blooms and cascading greenery.",
      sizes: [{ id: "standard", label: "Standard", price: 32500 }]
    },
    "high-tea": {
      name: "High Tea", maxQty: 1, deposit: 5000, depositNote: "refundable deposit for the teapots and cups",
      description: "Rent my collection! Two porcelain teapots and 6 teacups with saucers all filled to the brim with luscious flowers in your color palette.",
      sizes: [{ id: "standard", label: "Standard", price: 28500 }]
    },
    "whimsical-garden-centerpiece": {
      name: "Whimsical Garden Centerpiece",
      description: "An airy, garden-inspired arrangement featuring romantic roses, hydrangeas, elegant calla lilies and seasonal blooms.",
      sizes: [{ id: "standard", label: "Standard", price: 12500 }, { id: "large", label: "Large", price: 18500 }]
    }
  };
  // Events can be anywhere in Santa Cruz County (regular delivery excludes Watsonville and Freedom).
  const COUNTY_ZIPS = Object.assign({}, ZIPS, { "95019": "Freedom", "95076": "Watsonville", "95077": "Watsonville" });
  function eventEarliest(days) { return addDays(ptNow().date, days == null ? EVENT_RULES.minDaysAhead : days); }
  function eventLatest() { return addDays(ptNow().date, EVENT_RULES.maxDaysAhead); }

  // ---- Flower subscriptions (subscriptions.html). Prices here are for display; the Worker decides the real price. Prices are per delivery. ----
  const SUB_API = CHECKOUT_API.replace(/\/checkout$/, "/subscription-checkout");
  const SUB_SIZES = [
    { id: "sweet-posy", name: "Sweet Posy", price: 5500, vase: false, blurb: "A sweet seasonal arrangement hand tied and wrapped with a ribbon. Ready for a vase upon delivery.", image: "assets/img/wildflower-deck.jpg", image800: "assets/img/800/wildflower-deck.jpg", alt: "A hand-tied seasonal bouquet" },
    { id: "the-classic", name: "The Classic", price: 7500, vase: true, blurb: "A beautiful, full, seasonal arrangement, vase included", image: "assets/img/pink-white-bouquet.jpg", image800: "assets/img/800/pink-white-bouquet.jpg", alt: "A seasonal bouquet of roses and blooms" },
    { id: "the-grand", name: "The Grand", price: 10000, vase: true, blurb: "Lush and abundant, vase included", image: "assets/img/7165.jpg", image800: "assets/img/800/7165.jpg", alt: "A lush seasonal arrangement in a vase" },
    { id: "the-luxe", name: "The Luxe", price: 20000, vase: true, blurb: "Our showstopper, designed to wow, vase included", image: "assets/img/spanish-sunset.jpg", image800: "assets/img/800/spanish-sunset.jpg", alt: "A grand seasonal arrangement with calla lilies and roses" }
  ];
  const SUB_FREQ = [{ id: "weekly", label: "Weekly", days: 7 }, { id: "biweekly", label: "Every other week", days: 14 }, { id: "monthly", label: "Monthly", months: 1 }];
  const SUB_ADDONS = [
    { id: "chocolates", name: "Donnelly's Chocolates", note: "12 piece box from award-winning local Donnelly's Chocolates", price: 5500, image: "assets/img/addon-chocolates.jpg", alt: "A red gift box of 12 Richard Donnelly milk chocolate caramels topped with sea salt" },
    { id: "balloons-joy", group: "balloons", name: "A Little Extra Joy", note: "One occasion-themed balloon", price: 900, image: "assets/img/addon-balloons-1.jpg", alt: "A red foil heart balloon" },
    { id: "balloons-double", group: "balloons", name: "Double the Fun", note: "Two foil balloons", price: 1600, image: "assets/img/addon-balloons-2.jpg", alt: "Gold and silver foil heart balloons" },
    { id: "balloons-celebrate", group: "balloons", name: "Let's Celebrate!", note: "Three coordinating foil balloons", price: 2300, image: "assets/img/addon-balloons-3.jpg", alt: "Three foil star balloons, including a Happy Birthday balloon" }
  ];
  const SUB_RULES = { maxDeliveries: 52, maxSpanDays: 400 };
  function addMonthsClamped(ymd, n) {
    const [y, m, d] = ymd.split("-").map(Number), t = (m - 1) + n, yy = y + Math.floor(t / 12), mm = ((t % 12) + 12) % 12;
    const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    return yy + "-" + String(mm + 1).padStart(2, "0") + "-" + String(Math.min(d, last)).padStart(2, "0");
  }
  function subscriptionDates(start, end, freqId) {
    const f = SUB_FREQ.find(x => x.id === freqId), out = [];
    if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}$/.test(end || "")) return out;
    for (let i = 0; i <= SUB_RULES.maxDeliveries; i++) {
      const d = f.days ? addDays(start, i * f.days) : addMonthsClamped(start, i * f.months);
      if (d > end) break; out.push(d);
    }
    return out;
  }

  // ---- Coupons: a QR code opens the site with ?coupon=CODE; the code is remembered and applied at checkout. ----
  // The Worker is the only place that decides whether a code is valid and what it is worth.
  const COUPON_API = CHECKOUT_API.replace(/\/checkout$/, "/coupon");
  const CKEY = "mtd_coupon_v1";
  const Coupon = {
    get() { try { return localStorage.getItem(CKEY) || ""; } catch (_) { return ""; } },
    set(c) { try { localStorage.setItem(CKEY, c); } catch (_) {} document.dispatchEvent(new CustomEvent("coupon:change")); },
    clear() { try { localStorage.removeItem(CKEY); } catch (_) {} document.dispatchEvent(new CustomEvent("coupon:change")); }
  };
  async function checkCoupon(code, subtotalCents) {
    try {
      const r = await fetch(COUPON_API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, subtotal: subtotalCents || 0 }) });
      return await r.json();
    } catch (_) { return { valid: false, message: "We couldn't check that code right now. Please try again." }; }
  }
  (function captureCouponFromLink() {
    let code = "";
    try { code = (new URLSearchParams(location.search).get("coupon") || "").trim().toUpperCase(); } catch (_) {}
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return;
    checkCoupon(code).then(res => {
      if (!res.valid) return;
      Coupon.set(code);
      const show = () => {
        const t = document.createElement("div");
        t.textContent = "Coupon applied: " + res.label + ". It'll be taken off at checkout.";
        t.setAttribute("role", "status");
        t.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:60;max-width:min(92vw,440px);background:#2b2a26;color:#fff;padding:13px 20px;border-radius:999px;font:500 14px/1.35 system-ui,sans-serif;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.25);transition:opacity .5s";
        document.body.appendChild(t);
        setTimeout(() => { t.style.opacity = "0"; setTimeout(() => t.remove(), 600); }, 7000);
      };
      if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
    });
  })();

  window.MTD = { SUB_API, SUB_SIZES, SUB_FREQ, SUB_ADDONS, SUB_RULES, subscriptionDates, addDays, CHECKOUT_API, EVENT_API, EVENT_ITEMS, EVENT_RULES, COUNTY_ZIPS, eventEarliest, eventLatest, PRODUCTS, ZIPS, RULES, Cart, Coupon, checkCoupon, money, find, earliestDate, latestDate, dateProblem, zipCity, ptNow };
})();
