/**
 * Korea Plain 인터랙티브 영문 유틸리티 도구 6종 + 허브 페이지 HTML 빌더.
 * - 외부 CDN·라이브러리 의존성 0건 (Blogger CSP/CORS 완전 안전)
 * - 모든 CSS는 `.kp-tool` 범위로 격리 (기존 Blogger 테마와 충돌 방지)
 * - 각 페이지마다 유효한 WebApplication + FAQPage JSON-LD 포함
 */

export type KoreaToolSpec = {
  id: string;
  title: string;
  shortTitle: string;
  category: "Arrival & Transit" | "Everyday Korea" | "Food & Ordering";
  accent: string;
  badge: string;
  summary: string;
  description: string;
  bodyHtml: string;
  scriptJs: string;
  faqs: Array<{ q: string; a: string }>;
  relatedLinks: Array<{ label: string; url: string }>;
};

const BASE_CSS = `<style>
.kp-tool{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:760px;margin:0 auto;color:#0F172A;line-height:1.6}
.kp-tool *{box-sizing:border-box}
.kp-tool-card{background:#FAF8F4;border:1px solid #E2E8F0;border-radius:16px;padding:24px;margin:20px 0}
.kp-tool-white{background:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;padding:18px;margin-top:16px}
.kp-tool-badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.03em;text-transform:uppercase;color:#fff;margin-bottom:10px}
.kp-tool h2{font-size:20px;font-weight:800;margin:24px 0 10px;color:#0F172A}
.kp-tool h3{font-size:16px;font-weight:700;margin:16px 0 6px;color:#1E293B}
.kp-tool p{margin:0 0 12px;color:#334155}
.kp-tool-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
.kp-tool label{display:block;font-size:13px;font-weight:700;color:#334155;margin-bottom:6px}
.kp-tool select,.kp-tool input[type="number"],.kp-tool input[type="text"]{width:100%;padding:11px 12px;border:1px solid #CBD5E1;border-radius:10px;font-size:15px;background:#fff;color:#0F172A}
.kp-tool-btn{display:inline-block;padding:11px 18px;border:none;border-radius:10px;font-size:14px;font-weight:700;color:#fff;cursor:pointer;margin-top:14px}
.kp-tool-result{background:#fff;border:2px solid #0F172A;border-radius:14px;padding:18px;margin-top:18px}
.kp-tool-kpi{font-size:26px;font-weight:900;margin:4px 0 8px;color:#0F172A}
.kp-tool-sub{font-size:14px;color:#475569;margin:0}
.kp-tool-table{width:100%;border-collapse:collapse;margin:14px 0;font-size:14px;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #E2E8F0}
.kp-tool-table th,.kp-tool-table td{padding:10px 12px;text-align:left;border-bottom:1px solid #E2E8F0}
.kp-tool-table th{background:#F1F5F9;font-weight:700;color:#0F172A}
.kp-tool-table tr:last-child td{border-bottom:none}
.kp-tool-note{background:#EFF6FF;border-left:4px solid #0284C7;padding:12px 14px;border-radius:8px;font-size:14px;color:#1E3A8A;margin:14px 0}
.kp-tool-warn{background:#FEF3C7;border-left:4px solid #D97706;padding:12px 14px;border-radius:8px;font-size:14px;color:#78350F;margin:14px 0}
.kp-tool-links{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}
.kp-tool-links a{display:inline-block;padding:8px 14px;background:#F1F5F9;border-radius:8px;color:#0F172A;text-decoration:none;font-size:14px;font-weight:600}
.kp-tool-links a:hover{background:#E2E8F0}
.kp-tool-hub-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin:20px 0}
.kp-tool-hub-card{display:block;background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:18px;text-decoration:none;color:#0F172A}
.kp-tool-hub-card:hover{border-color:#0284C7}
</style>`;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildFaqJsonLd(faqs: Array<{ q: string; a: string }>): string {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  });
}

function buildWebAppJsonLd(spec: KoreaToolSpec, pageUrl?: string): string {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: spec.title,
    description: spec.description,
    applicationCategory: "TravelApplication",
    operatingSystem: "All",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    ...(pageUrl ? { url: pageUrl } : {}),
  });
}

export const KOREA_TOOLS_HUB_TITLE = "Free Korea Travel & Living Tools";

export const KOREA_TOOL_SPECS: readonly KoreaToolSpec[] = [
  {
    id: "plug-voltage",
    title: "Korea Plug, Voltage & Adapter Checker",
    shortTitle: "Plug & Voltage Checker",
    category: "Everyday Korea",
    accent: "#059669",
    badge: "Everyday Korea",
    summary: "Check if your home plug or appliance needs an adapter or voltage converter in South Korea (220V, 60Hz, Type C/F).",
    description: "Interactive South Korea electrical plug, 220V voltage, and Type C/F adapter compatibility checker by country and device.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-country">Your Home Country / Plug</label>
      <select id="kp-country">
        <option value="us">USA / Canada (Type A/B, 120V)</option>
        <option value="jp">Japan (Type A, 100V)</option>
        <option value="uk">UK / Singapore / HK (Type G, 230V)</option>
        <option value="eu">Europe / Germany / France (Type C/F, 230V)</option>
        <option value="au">Australia / NZ (Type I, 230V)</option>
        <option value="tw">Taiwan (Type A/B, 110V)</option>
      </select>
    </div>
    <div>
      <label for="kp-device">Device You Are Bringing</label>
      <select id="kp-device">
        <option value="dual">Phone / Laptop / Camera Charger (100-240V)</option>
        <option value="hair">Hair Dryer / Curling Iron / Straightener</option>
        <option value="shaver">Electric Shaver / Toothbrush</option>
        <option value="kettle">Travel Kettle / Rice Cooker / Steam Iron</option>
      </select>
    </div>
  </div>
  <div id="kp-plug-out" class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-plug-verdict">Adapter Needed</div>
    <p class="kp-tool-sub" id="kp-plug-detail">Select your country and device above for an instant answer.</p>
  </div>
</div>

<h2>South Korea Electrical Standards Reference</h2>
<table class="kp-tool-table">
  <thead><tr><th>Item</th><th>South Korea Standard</th><th>Note for Travelers</th></tr></thead>
  <tbody>
    <tr><td>Standard Voltage</td><td>220V</td><td>Higher than US (120V) and Japan (100V)</td></tr>
    <tr><td>Frequency</td><td>60Hz</td><td>Same as US; EU/UK is 50Hz</td></tr>
    <tr><td>Plug Types</td><td>Type C &amp; Type F</td><td>Two round pins (4.8mm F fits snugger than 4.0mm C)</td></tr>
    <tr><td>Where to Buy Locally</td><td>Daiso, CU, GS25</td><td>₩1,000–₩5,000 at Daiso; higher at airport counters</td></tr>
  </tbody>
</table>
<div class="kp-tool-warn"><strong>Safety Tip:</strong> Always read the fine print on your charger brick. If it says <code>INPUT: 100-240V~ 50/60Hz</code>, you only need a simple plug shape adapter — never a heavy voltage transformer.</div>`,
    scriptJs: `(function(){
  var cEl=document.getElementById("kp-country"),dEl=document.getElementById("kp-device");
  var vEl=document.getElementById("kp-plug-verdict"),tEl=document.getElementById("kp-plug-detail");
  if(!cEl||!dEl||!vEl||!tEl) return;
  function update(){
    var c=cEl.value,d=dEl.value;
    var lowV=(c==="us"||c==="jp"||c==="tw");
    var samePlug=(c==="eu");
    if(samePlug){
      vEl.textContent="No Adapter Needed (Plug Directly In)";
      vEl.style.color="#059669";
      tEl.textContent="European Type C/F plugs and 230V appliances work directly in Korean 220V wall sockets. Loose 4.0mm Type C pins may wiggle slightly—recessed Type F outlets still accept them.";
      return;
    }
    if(d==="dual"){
      vEl.textContent="Simple Plug Adapter Only (No Converter)";
      vEl.style.color="#0284C7";
      tEl.textContent="Modern phones, laptops, tablets, and cameras support 100-240V. Bring a Type C/F plug shape adapter (₩1,000–₩3,000 at Daiso in Korea).";
      return;
    }
    if(lowV&&(d==="hair"||d==="kettle")){
      vEl.textContent="Do NOT Plug In — High Fire/Damage Risk";
      vEl.style.color="#B91C1C";
      tEl.textContent="Single-voltage 100–120V heating devices draw high wattage and can blow fuses or burn out on Korea's 220V grid. Use the hotel hair dryer or buy a dual-voltage travel unit.";
      return;
    }
    if(lowV){
      vEl.textContent="Check Label First (Adapter + Possible Converter)";
      vEl.style.color="#D97706";
      tEl.textContent="Some shavers/toothbrushes are 100-240V while older bases are 110V only. Check for '100-240V' on the handle or charger before plugging in with a Type C/F adapter.";
      return;
    }
    vEl.textContent="Simple Plug Adapter Only (230V Compatible)";
    vEl.style.color="#0284C7";
    tEl.textContent="Your country uses 230V, which matches Korea's 220V safely. Just pack a sturdy Type F grounded adapter so heavy plugs stay secure in recessed Korean sockets.";
  }
  cEl.addEventListener("change",update);dEl.addEventListener("change",update);update();
})();`,
    faqs: [
      {
        q: "Does South Korea use Type C or Type F plugs?",
        a: "South Korea primarily uses Type F grounded sockets with two 4.8mm round pins, which also accept thinner Type C (Europlug) two-pin plugs.",
      },
      {
        q: "Where can I buy a cheap plug adapter in Seoul?",
        a: "Daiso sells basic Korea plug adapters for ₩1,000–₩3,000. Convenience stores like CU and GS25 stock them for around ₩4,000–₩7,000.",
      },
      {
        q: "Will a US iPhone or MacBook charger work in Korea?",
        a: "Yes. Apple USB-C chargers are dual voltage (100-240V, 50/60Hz), so you only need a passive Type C/F plug adapter.",
      },
    ],
    relatedLinks: [
      { label: "Full Korea Electrical Adapter Guide", url: "https://www.koreaplain.com/2026/12/what-electrical-adapter-do-you-need-for.html" },
      { label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" },
    ],
  },
  {
    id: "icn-transit",
    title: "Incheon Airport to Seoul Transit Calculator",
    shortTitle: "ICN Transit Calculator",
    category: "Arrival & Transit",
    accent: "#0284C7",
    badge: "Arrival & Transit",
    summary: "Compare total KRW cost and travel time for AREX All-Stop, AREX Express, Limousine Bus, and Taxi by group size.",
    description: "Calculate and compare total fare and travel time from Incheon International Airport (T1/T2) to Seoul Station, Hongdae, Myeongdong, or Gangnam.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-term">Arrival Terminal</label>
      <select id="kp-term">
        <option value="t1">Terminal 1 (T1)</option>
        <option value="t2">Terminal 2 (T2, +7 min)</option>
      </select>
    </div>
    <div>
      <label for="kp-dest">Seoul Destination</label>
      <select id="kp-dest">
        <option value="hongdae">Hongdae (Hongik Univ.)</option>
        <option value="seoul">Seoul Station</option>
        <option value="myeongdong">Myeongdong</option>
        <option value="gangnam">Gangnam</option>
      </select>
    </div>
    <div>
      <label for="kp-pax">Travelers (Adults)</label>
      <input id="kp-pax" type="number" min="1" max="8" value="2" />
    </div>
    <div>
      <label for="kp-late">Arrival Time</label>
      <select id="kp-late">
        <option value="day">Daytime (05:30–22:30)</option>
        <option value="night">Late Night (23:00–04:30)</option>
      </select>
    </div>
  </div>
  <div id="kp-transit-out" class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-transit-best">Best Value: AREX All-Stop</div>
    <p class="kp-tool-sub" id="kp-transit-summary"></p>
    <table class="kp-tool-table" style="margin-top:12px">
      <thead><tr><th>Option</th><th>Total Fare (Group)</th><th>Est. Time</th><th>Note</th></tr></thead>
      <tbody id="kp-transit-rows"></tbody>
    </table>
  </div>
</div>
<div class="kp-tool-note"><strong>Local Tip:</strong> AREX Express does <em>not</em> stop at Hongdae. If you are staying in Hongdae, take the cheaper All-Stop train with a T-money card. Estimates are standard 2026 base fares excluding rare traffic spikes.</div>`,
    scriptJs: `(function(){
  var tEl=document.getElementById("kp-term"),dEl=document.getElementById("kp-dest"),pEl=document.getElementById("kp-pax"),nEl=document.getElementById("kp-late");
  var bEl=document.getElementById("kp-transit-best"),sEl=document.getElementById("kp-transit-summary"),rEl=document.getElementById("kp-transit-rows");
  if(!tEl||!dEl||!pEl||!nEl||!bEl||!sEl||!rEl) return;
  function fmt(n){return "₩"+Math.round(n).toLocaleString("en-US");}
  function update(){
    var tAdd=tEl.value==="t2"?7:0;
    var dest=dEl.value;
    var pax=Math.max(1,Math.min(8,parseInt(pEl.value,10)||1));
    var night=nEl.value==="night";
    var arexAll={name:"AREX All-Stop (T-money)",fare:(dest==="gangnam"?4950:4450)*pax,time:(dest==="hongdae"?52:dest==="seoul"?59:dest==="myeongdong"?69:82)+tAdd,note:dest==="hongdae"?"Direct, no transfer":"Best budget choice"};
    var arexExp={name:"AREX Express (Non-stop)",fare:(13000*pax)+(dest==="seoul"?0:1550*pax),time:(dest==="seoul"?43:dest==="hongdae"?62:dest==="myeongdong"?56:75)+tAdd,note:dest==="seoul"?"Reserved seat direct":"Skips Hongdae"};
    var bus={name:"Airport Limousine Bus",fare:17000*pax,time:(dest==="hongdae"?65:dest==="seoul"?70:dest==="myeongdong"?75:80)+tAdd,note:"Direct curbside hotel drop"};
    var cars=Math.ceil(pax/3);
    var taxiBase=dest==="gangnam"?75000:dest==="myeongdong"?65000:60000;
    var taxi={name:"Standard Taxi ("+cars+" car"+(cars>1?"s":"")+")",fare:Math.round(taxiBase*(night?1.25:1))*cars,time:(dest==="hongdae"?55:65)+tAdd,note:night?"Includes ~25% late surcharge":"Door-to-door incl. toll est."};
    var opts=night?[bus,taxi]:[arexAll,arexExp,bus,taxi];
    if(night) bus.note="Night bus N6701/N6702 (~1–2h interval)";
    var cheapest=opts.reduce(function(a,b){return a.fare<=b.fare?a:b;});
    bEl.textContent="Lowest Total: "+cheapest.name+" ("+fmt(cheapest.fare)+")";
    sEl.textContent=pax+" traveler(s) from "+tEl.value.toUpperCase()+" to "+dEl.options[dEl.selectedIndex].text+(night?" (late night)":" (daytime)")+".";
    rEl.innerHTML=opts.map(function(o){return "<tr><td><strong>"+o.name+"</strong></td><td>"+fmt(o.fare)+"</td><td>~"+o.time+" min</td><td>"+o.note+"</td></tr>";}).join("");
  }
  [tEl,dEl,pEl,nEl].forEach(function(el){el.addEventListener("change",update);el.addEventListener("input",update);});
  update();
})();`,
    faqs: [
      {
        q: "Does the AREX Express train stop at Hongdae?",
        a: "No. AREX Express runs non-stop between Incheon Airport and Seoul Station. For Hongdae, board the All-Stop commuter train.",
      },
      {
        q: "Is a taxi cheaper than the airport bus for a family of 4?",
        a: "For 4 adults, airport limousine buses cost ₩68,000 total (4 × ₩17,000), which is nearly identical to a single standard taxi to Myeongdong or Seoul Station if luggage fits.",
      },
    ],
    relatedLinks: [
      { label: "Seoul Station T-Luggage Guide", url: "https://www.koreaplain.com/2026/12/how-to-use-t-luggage-at-seoul-station.html" },
      { label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" },
    ],
  },
  {
    id: "vat-refund",
    title: "Korea VAT Tax Refund Calculator",
    shortTitle: "VAT Tax Refund Calculator",
    category: "Everyday Korea",
    accent: "#059669",
    badge: "Everyday Korea",
    summary: "Estimate your actual Korea shopping tax refund (10% VAT minus operator fee) for immediate vs airport refund.",
    description: "Calculate South Korea tourist tax refund amounts for purchases over ₩15,000 including Olive Young immediate refunds and Incheon Airport refund tiers.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-spend">Receipt Purchase Total (KRW)</label>
      <input id="kp-spend" type="number" min="0" step="1000" value="150000" />
    </div>
    <div>
      <label for="kp-refund-mode">Refund Method</label>
      <select id="kp-refund-mode">
        <option value="immediate">Immediate In-Store Refund (Passport Shown)</option>
        <option value="airport">Airport Kiosk / Counter Refund</option>
      </select>
    </div>
  </div>
  <div class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-vat-amt">₩9,000</div>
    <p class="kp-tool-sub" id="kp-vat-detail"></p>
  </div>
</div>

<h2>How Korea Tax Refunds Actually Work</h2>
<table class="kp-tool-table">
  <thead><tr><th>Rule</th><th>Limit / Threshold</th></tr></thead>
  <tbody>
    <tr><td>Minimum Single Receipt</td><td>₩15,000 KRW (raised from ₩30,000)</td></tr>
    <tr><td>Immediate Refund Per Transaction</td><td>Under ₩1,000,000 KRW</td></tr>
    <tr><td>Total Immediate Refund Cap Per Trip</td><td>₩5,000,000 KRW</td></tr>
    <tr><td>Effective Net Refund Rate</td><td>Typically ~6%–8% after agency handling fee</td></tr>
  </tbody>
</table>`,
    scriptJs: `(function(){
  var sEl=document.getElementById("kp-spend"),mEl=document.getElementById("kp-refund-mode");
  var aEl=document.getElementById("kp-vat-amt"),dEl=document.getElementById("kp-vat-detail");
  if(!sEl||!mEl||!aEl||!dEl) return;
  function fmt(n){return "₩"+Math.round(n).toLocaleString("en-US");}
  function update(){
    var amt=Math.max(0,parseInt(sEl.value,10)||0);
    var mode=mEl.value;
    if(amt<15000){
      aEl.textContent="₩0 (Below Minimum)";
      aEl.style.color="#B91C1C";
      dEl.textContent="A single receipt must be at least ₩15,000 KRW at a participating tax-free store to qualify.";
      return;
    }
    var vat=amt/11;
    var netRate=amt<50000?0.06:amt<200000?0.067:amt<500000?0.072:0.077;
    var est=Math.floor((amt*netRate)/500)*500;
    if(est>vat) est=Math.floor(vat/500)*500;
    if(mode==="immediate"&&amt>=1000000){
      aEl.textContent="Est. "+fmt(est)+" (Airport Required)";
      aEl.style.color="#D97706";
      dEl.textContent="Receipts of ₩1,000,000+ exceed the immediate in-store limit. Collect a refund slip and claim at the airport kiosk before departure.";
      return;
    }
    aEl.textContent="Est. "+fmt(est)+" (~"+((est/amt)*100).toFixed(1)+"%)";
    aEl.style.color="#059669";
    dEl.textContent="Included 10% VAT is "+fmt(vat)+". After tax-refund operator service fees (Global Blue / Global Tax Free), your net cash or discount is typically "+fmt(est)+". Final net pay: "+fmt(amt-est)+".";
  }
  sEl.addEventListener("input",update);mEl.addEventListener("change",update);update();
})();`,
    faqs: [
      {
        q: "Why don't I get the full 10% VAT back in Korea?",
        a: "Tax-free prices include VAT as 1/11 (~9.09%) of the sticker price, and refund agencies deduct a processing fee, leaving roughly 6%–8% net refund.",
      },
      {
        q: "Do I need to show my physical passport for immediate refund?",
        a: "Yes. Stores like Olive Young, Daiso, and department stores require your physical passport at checkout for immediate tax deduction.",
      },
    ],
    relatedLinks: [{ label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" }],
  },
  {
    id: "size-converter",
    title: "Korean Clothing & Shoe Size Converter",
    shortTitle: "KR Size Converter",
    category: "Everyday Korea",
    accent: "#059669",
    badge: "Everyday Korea",
    summary: "Convert US, UK, and EU shoe sizes to Korean millimeters (mm) and translate KR clothing labels (44–88, 90–115).",
    description: "Free US/UK/EU to South Korea shoe (mm) and clothing (44-88, 90-115) size converter for shopping in Seoul.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-size-type">Category</label>
      <select id="kp-size-type">
        <option value="shoe-m">Men's Shoes (mm)</option>
        <option value="shoe-w">Women's Shoes (mm)</option>
        <option value="top-m">Men's Tops (90–115)</option>
        <option value="top-w">Women's Tops (44–88)</option>
      </select>
    </div>
    <div>
      <label for="kp-size-val">Your US / Standard Size</label>
      <select id="kp-size-val"></select>
    </div>
  </div>
  <div class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-size-out">KR 270 mm</div>
    <p class="kp-tool-sub" id="kp-size-detail"></p>
  </div>
</div>
<div class="kp-tool-note"><strong>Shopping Tip:</strong> Korean shoes are labeled strictly in exact foot length in millimeters (e.g., <code>240</code>, <code>270</code>). Most unisex Korean fashion brands sell oversized "Free Size (F)" roughly equivalent to US Women's S–L.</div>`,
    scriptJs: `(function(){
  var tEl=document.getElementById("kp-size-type"),vEl=document.getElementById("kp-size-val");
  var oEl=document.getElementById("kp-size-out"),dEl=document.getElementById("kp-size-detail");
  if(!tEl||!vEl||!oEl||!dEl) return;
  var MAPS={
    "shoe-m":[
      {us:"US 6",kr:"240 mm",extra:"UK 5 · EU 38.5"},{us:"US 7",kr:"250 mm",extra:"UK 6 · EU 40"},
      {us:"US 8",kr:"260 mm",extra:"UK 7 · EU 41"},{us:"US 9",kr:"270 mm",extra:"UK 8 · EU 42.5"},
      {us:"US 10",kr:"280 mm",extra:"UK 9 · EU 44"},{us:"US 11",kr:"290 mm",extra:"UK 10 · EU 45"},
      {us:"US 12",kr:"300 mm",extra:"UK 11 · EU 46"}
    ],
    "shoe-w":[
      {us:"US 5",kr:"220 mm",extra:"UK 2.5 · EU 35.5"},{us:"US 6",kr:"230 mm",extra:"UK 3.5 · EU 36.5"},
      {us:"US 7",kr:"240 mm",extra:"UK 4.5 · EU 38"},{us:"US 8",kr:"250 mm",extra:"UK 5.5 · EU 39"},
      {us:"US 9",kr:"260 mm",extra:"UK 6.5 · EU 40.5"},{us:"US 10",kr:"270 mm",extra:"UK 7.5 · EU 42"}
    ],
    "top-m":[
      {us:"XS",kr:"90 (S)",extra:"Chest ~35 in / 90 cm"},{us:"S",kr:"95 (M)",extra:"Chest ~37 in / 95 cm"},
      {us:"M",kr:"100 (L)",extra:"Chest ~39 in / 100 cm"},{us:"L",kr:"105 (XL)",extra:"Chest ~41 in / 105 cm"},
      {us:"XL",kr:"110 (2XL)",extra:"Chest ~43 in / 110 cm"},{us:"XXL",kr:"115 (3XL)",extra:"Chest ~45 in / 115 cm"}
    ],
    "top-w":[
      {us:"XS / US 2",kr:"44 (XS)",extra:"Bust ~80 cm"},{us:"S / US 4",kr:"55 (S)",extra:"Bust ~85 cm"},
      {us:"M / US 6–8",kr:"66 (M)",extra:"Bust ~90 cm"},{us:"L / US 10",kr:"77 (L)",extra:"Bust ~95 cm"},
      {us:"XL / US 12",kr:"88 (XL)",extra:"Bust ~100 cm"}
    ]
  };
  function fill(){
    var arr=MAPS[tEl.value]||[];
    vEl.innerHTML=arr.map(function(x,i){return "<option value='"+i+"'>"+x.us+"</option>";}).join("");
    if(arr.length>2) vEl.value="2";
    show();
  }
  function show(){
    var arr=MAPS[tEl.value]||[];
    var item=arr[parseInt(vEl.value,10)||0];
    if(!item) return;
    oEl.textContent="KR "+item.kr;
    dEl.textContent=item.us+" ≈ "+item.extra+" (Korean domestic sizing often runs slightly slimmer; size up if between sizes.)";
  }
  tEl.addEventListener("change",fill);vEl.addEventListener("change",show);fill();
})();`,
    faqs: [
      {
        q: "What do Korean sizes 44, 55, 66, 77 mean?",
        a: "They are traditional Korean women's sizing codes roughly corresponding to XS (44), S (55), M (66), L (77), and XL (88).",
      },
      {
        q: "Is Korean size 100 a US Medium or Large?",
        a: "In Korean men's clothing, size 100 refers to a 100cm chest (~39 in) and usually fits like a slim US Medium or relaxed Korean Large.",
      },
    ],
    relatedLinks: [{ label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" }],
  },
  {
    id: "climate-tmoney",
    title: "Seoul Climate Card vs T-money Calculator",
    shortTitle: "Climate Card vs T-money",
    category: "Arrival & Transit",
    accent: "#0284C7",
    badge: "Arrival & Transit",
    summary: "Find out whether Seoul's unlimited Climate Card tourist pass beats pay-per-ride T-money for your trip length.",
    description: "Calculate the break-even point between Seoul's Climate Card short-term pass (1, 2, 3, 5, 7, or 30 days) and a standard T-money transit card.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-days">Days Inside Seoul</label>
      <select id="kp-days">
        <option value="1">1 Day (Pass ₩5,000)</option>
        <option value="2">2 Days (Pass ₩8,000)</option>
        <option value="3" selected>3 Days (Pass ₩10,000)</option>
        <option value="5">5 Days (Pass ₩15,000)</option>
        <option value="7">7 Days (Pass ₩20,000)</option>
        <option value="30">30 Days (Pass ₩62,000)</option>
      </select>
    </div>
    <div>
      <label for="kp-rides">Paid Transit Rides per Day</label>
      <input id="kp-rides" type="number" min="1" max="12" value="3" />
    </div>
    <div>
      <label for="kp-card-fee">Need Physical Card? (₩3,000)</label>
      <select id="kp-card-fee">
        <option value="yes">Yes, buying a new card (+₩3,000)</option>
        <option value="no">No, already have a card</option>
      </select>
    </div>
  </div>
  <div class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-cc-winner">Climate Card Wins</div>
    <p class="kp-tool-sub" id="kp-cc-detail"></p>
  </div>
</div>
<div class="kp-tool-note"><strong>Coverage Warning:</strong> Climate Card works on Seoul city buses and most subway lines inside Seoul, but it does <em>not</em> cover rides starting outside Seoul (like Gyeonggi buses, Shinbundang Line, or boarding AREX from Incheon Airport).</div>`,
    scriptJs: `(function(){
  var dEl=document.getElementById("kp-days"),rEl=document.getElementById("kp-rides"),fEl=document.getElementById("kp-card-fee");
  var wEl=document.getElementById("kp-cc-winner"),tEl=document.getElementById("kp-cc-detail");
  if(!dEl||!rEl||!fEl||!wEl||!tEl) return;
  var PASS={1:5000,2:8000,3:10000,5:15000,7:20000,30:62000};
  function fmt(n){return "₩"+Math.round(n).toLocaleString("en-US");}
  function update(){
    var days=parseInt(dEl.value,10)||3;
    var rides=Math.max(1,Math.min(12,parseInt(rEl.value,10)||3));
    var fee=fEl.value==="yes"?3000:0;
    var ccTotal=(PASS[days]||10000)+fee;
    var tmTotal=(days*rides*1550)+fee;
    var diff=tmTotal-ccTotal;
    if(diff>0){
      wEl.textContent="Climate Card Saves "+fmt(diff);
      wEl.style.color="#059669";
    } else if(diff<0){
      wEl.textContent="T-money Saves "+fmt(-diff);
      wEl.style.color="#0284C7";
    } else {
      wEl.textContent="Exact Tie ("+fmt(ccTotal)+")";
      wEl.style.color="#0F172A";
    }
    tEl.textContent="Climate Card "+days+"-day pass: "+fmt(ccTotal)+" vs T-money ("+(days*rides)+" rides @ ~₩1,550): "+fmt(tmTotal)+". Break-even is "+Math.ceil(PASS[days]/1550)+" rides total.";
  }
  [dEl,rEl,fEl].forEach(function(el){el.addEventListener("change",update);el.addEventListener("input",update);});
  update();
})();`,
    faqs: [
      {
        q: "Can I use the Seoul Climate Card to ride from Incheon Airport?",
        a: "No. You cannot board AREX at Incheon Airport with a Climate Card, though some short-term passes allow exiting at Incheon Airport from Seoul.",
      },
      {
        q: "How many rides make the 3-day Climate Card worth it?",
        a: "At ₩10,000 for the 3-day pass and ~₩1,550 per subway/bus trip, 7 rides in 3 days (just over 2 rides/day) beats T-money.",
      },
    ],
    relatedLinks: [{ label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" }],
  },
  {
    id: "bill-split",
    title: "Korean Restaurant Bill Split & No-Tip Calculator",
    shortTitle: "Bill Split & No-Tip",
    category: "Food & Ordering",
    accent: "#D97706",
    badge: "Food & Ordering",
    summary: "Split a Korean dining bill cleanly with zero tipping math—plus estimate foreign card FX markup.",
    description: "Split group restaurant bills in South Korea accurately (0% tip) and estimate each person's share in KRW with optional foreign card FX fee.",
    bodyHtml: `
<div class="kp-tool-card">
  <div class="kp-tool-grid">
    <div>
      <label for="kp-bill">Total Bill (KRW)</label>
      <input id="kp-bill" type="number" min="0" step="1000" value="84000" />
    </div>
    <div>
      <label for="kp-people">Number of Diners</label>
      <input id="kp-people" type="number" min="1" max="20" value="3" />
    </div>
    <div>
      <label for="kp-fx">Foreign Card FX Fee (%)</label>
      <select id="kp-fx">
        <option value="0">0% (Local Cash / Wise / No-FX Card)</option>
        <option value="1.5">1.5% (Typical Credit Card)</option>
        <option value="3">3.0% (Standard FX Markup)</option>
      </select>
    </div>
  </div>
  <div class="kp-tool-result">
    <div class="kp-tool-kpi" id="kp-bill-each">₩28,000 / person</div>
    <p class="kp-tool-sub" id="kp-bill-detail"></p>
  </div>
</div>
<div class="kp-tool-note"><strong>No-Tipping Rule in Korea:</strong> Tip is <strong>0%</strong> everywhere in South Korea—BBQ restaurants, cafés, bars, and taxis. Always choose <strong>KRW (Korean Won)</strong> instead of your home currency if a card terminal offers Dynamic Currency Conversion.</div>`,
    scriptJs: `(function(){
  var bEl=document.getElementById("kp-bill"),pEl=document.getElementById("kp-people"),fEl=document.getElementById("kp-fx");
  var eEl=document.getElementById("kp-bill-each"),dEl=document.getElementById("kp-bill-detail");
  if(!bEl||!pEl||!fEl||!eEl||!dEl) return;
  function fmt(n){return "₩"+Math.round(n).toLocaleString("en-US");}
  function update(){
    var bill=Math.max(0,parseInt(bEl.value,10)||0);
    var people=Math.max(1,Math.min(20,parseInt(pEl.value,10)||1));
    var fx=parseFloat(fEl.value)||0;
    var total=bill*(1+fx/100);
    var each=total/people;
    eEl.textContent=fmt(each)+" / person";
    dEl.textContent="Tip: ₩0 (not expected in Korea). Total with "+fx.toFixed(1)+"% card FX fee: "+fmt(total)+" ("+people+" diners). Rounded cash split: "+fmt(Math.ceil(each/100)*100)+" each.";
  }
  [bEl,pEl,fEl].forEach(function(el){el.addEventListener("input",update);el.addEventListener("change",update);});
  update();
})();`,
    faqs: [
      {
        q: "Should I leave a tip at Korean BBQ restaurants?",
        a: "No. Tipping is not customary in South Korea, and staff may even chase after you thinking you forgot your change.",
      },
      {
        q: "Can Korean restaurants split the check onto multiple cards?",
        a: "Yes. Most casual restaurants accept split card payments at the front counter when you ask politely ('Ttaro gyesan-haejuseyo').",
      },
    ],
    relatedLinks: [{ label: "All Korea Plain Guides", url: "https://www.koreaplain.com/p/all-guides.html" }],
  },
];

export function buildKoreaToolHtml(spec: KoreaToolSpec, pageUrl?: string): string {
  const faqHtml = spec.faqs
    .map((f) => `<h3>${escapeHtml(f.q)}</h3><p>${escapeHtml(f.a)}</p>`)
    .join("\n");
  const relatedHtml = spec.relatedLinks
    .map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`)
    .join("\n");

  return `${BASE_CSS}
<div class="kp-tool">
  <span class="kp-tool-badge" style="background:${spec.accent}">${escapeHtml(spec.badge)}</span>
  <p>${escapeHtml(spec.summary)}</p>
  ${spec.bodyHtml}
  <h2>Frequently Asked Questions</h2>
  ${faqHtml}
  <h2>Related Guides</h2>
  <div class="kp-tool-links">
    ${relatedHtml}
    <a href="https://www.koreaplain.com/p/free-korea-travel-living-tools.html">All Free Korea Tools</a>
  </div>
</div>
<script>${spec.scriptJs}</script>
<script type="application/ld+json">${buildWebAppJsonLd(spec, pageUrl)}</script>
<script type="application/ld+json">${buildFaqJsonLd(spec.faqs)}</script>`;
}

export function buildKoreaToolsHubHtml(
  liveTools: Array<{ spec: KoreaToolSpec; url: string }>
): string {
  const cardsHtml = liveTools
    .map(
      ({ spec, url }) => `
    <a class="kp-tool-hub-card" href="${escapeHtml(url)}">
      <span class="kp-tool-badge" style="background:${spec.accent}">${escapeHtml(spec.badge)}</span>
      <h3 style="margin:4px 0 8px">${escapeHtml(spec.title)}</h3>
      <p style="font-size:14px;color:#475569;margin:0">${escapeHtml(spec.summary)}</p>
    </a>`
    )
    .join("\n");

  return `${BASE_CSS}
<div class="kp-tool">
  <p>Free, no-signup interactive calculators and checkers built for travelers and residents in South Korea. All calculations run directly in your browser using current 2026 baseline rates.</p>
  <div class="kp-tool-hub-grid">
    ${cardsHtml}
  </div>
  <div class="kp-tool-note">Looking for detailed step-by-step explanations? Browse our <a href="https://www.koreaplain.com/p/all-guides.html"><strong>All Korea Plain Guides</strong></a> directory.</div>
</div>`;
}
