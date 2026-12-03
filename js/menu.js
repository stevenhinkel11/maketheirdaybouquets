/* Mobile menu: a hamburger button in the header (phones only) that opens a full-width list of pages. */
(function () {
  const header = document.querySelector("header");
  const nav = header && header.querySelector(".nav");
  if (!nav) return;

  const LINKS = [
    ["Home", "./"],
    ["Bouquets", "./#shop"],
    ["Events", "events.html"],
    ["Weddings", "wedding.html"],
    ["Subscriptions", "subscriptions.html"],
    ["Custom Orders", "order.html?type=custom"]
  ];
  const here = (location.pathname.split("/").pop() || "index.html").replace(/\.html$/, "");
  const isHere = href => { const p = href.split(/[?#]/)[0].replace(/\.html$/, "").replace(/^\.\/?$/, "index"); return p === here || (p === "" && here === "index"); };

  const css = document.createElement("style");
  css.textContent = `
  .menubtn{display:none;background:none;border:0;padding:8px;margin:-8px -8px -8px 4px;cursor:pointer;color:inherit;line-height:0}
  .menubtn span{display:block;width:22px;height:2px;background:currentColor;border-radius:2px;transition:transform .25s,opacity .2s}
  .menubtn span + span{margin-top:5px}
  .menubtn[aria-expanded=true] span:nth-child(1){transform:translateY(7px) rotate(45deg)}
  .menubtn[aria-expanded=true] span:nth-child(2){opacity:0}
  .menubtn[aria-expanded=true] span:nth-child(3){transform:translateY(-7px) rotate(-45deg)}
  .mobmenu{position:fixed;left:0;right:0;z-index:19;background:rgba(246,240,230,.98);backdrop-filter:blur(8px);border-bottom:1px solid rgba(43,42,38,.15);box-shadow:0 12px 24px rgba(30,28,22,.12);padding:6px var(--gutter,18px) 18px;display:none}
  .mobmenu.open{display:block}
  .mobmenu a{display:block;padding:14px 0;border-bottom:1px solid rgba(43,42,38,.1);font:italic 400 28px/1.1 'Cormorant Garamond',Georgia,serif;color:#2b2a26;text-decoration:none}
  .mobmenu a:last-child{border-bottom:0}
  .mobmenu a[aria-current=page]{color:#b9700f}
  @media(max-width:720px){
    .menubtn{display:inline-block}
    header.has-menu .nav > a{display:none}
  }
  @media(min-width:721px){.mobmenu{display:none !important}}`;
  document.head.appendChild(css);

  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "menubtn"; btn.setAttribute("aria-label", "Menu"); btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "mobmenu");
  btn.innerHTML = "<span></span><span></span><span></span>";
  nav.appendChild(btn);
  header.classList.add("has-menu");

  const menu = document.createElement("nav");
  menu.id = "mobmenu"; menu.className = "mobmenu"; menu.setAttribute("aria-label", "Main menu");
  menu.innerHTML = LINKS.map(([t, h]) => `<a href="${h}"${isHere(h) && h !== "./#shop" ? ' aria-current="page"' : ""}>${t}</a>`).join("");
  document.body.appendChild(menu);

  const place = () => { menu.style.top = header.getBoundingClientRect().bottom + "px"; };
  const setOpen = open => { place(); menu.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); };
  btn.addEventListener("click", () => setOpen(!menu.classList.contains("open")));
  menu.addEventListener("click", e => { if (e.target.closest("a")) setOpen(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") setOpen(false); });
  document.addEventListener("click", e => { if (menu.classList.contains("open") && !menu.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  window.addEventListener("resize", () => { if (innerWidth > 720) setOpen(false); else place(); });
})();
