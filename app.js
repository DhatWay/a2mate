// Ä2mate — app.js (all pages). Plain JavaScript, no build step.
// 1) Put your Supabase project URL and anon (public) key below.
const SUPABASE_URL = "https://reukdoxtagehqyjoosur.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_pRnokhU182kIuuYvoWR9Dg_Pu--NbfL";

const page = document.body.dataset.page;
// The founder dashboard and the customer pages keep separate sign-ins, so you can be
// signed in as the founder in one tab and as a customer in another, in the same browser.
// A "set a new password" email link lands here with type=recovery in the address.
const recovering = /type=recovery/.test(location.hash + location.search);
// An expired or already-used email link comes back with an error in the address.
const authError = new URLSearchParams(location.hash.slice(1)).get("error_description");
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storageKey: page === "console" ? "a2mate-founder" : "a2mate-customer" },
});
// Also catch the reset link however it arrives, and always show "Set a new password".
let recoveryEvent = false;
sb.auth.onAuthStateChange((event) => { if (event === "PASSWORD_RECOVERY") recoveryEvent = true; });
const main = document.getElementById("main");

// ---------- helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const PILL_COLORS = { sent: "background:#d9fbe9;color:#059669", failed: "background:#fee4e4;color:#dc2626" };
const pill = (s) => `<span class="pill ${esc(s)}" style="${PILL_COLORS[s] ?? ""}">${esc(String(s).replace("_", " "))}</span>`;
const fmt = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 86400000));
const notice = (msg) => `<div class="notice">${esc(msg)}</div>`;

// Call the "api" Edge Function (Gemini, email, Stripe live there).
async function api(action, body = {}) {
  const { data, error } = await sb.functions.invoke("api", { body: { action, ...body } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch {}
    if (/failed to send a request/i.test(msg)) msg = "Can't reach the server right now. Please try again in a minute.";
    throw new Error(msg);
  }
  return data;
}

async function me() {
  const { data } = await sb.auth.getSession();
  watchAccount(data.session?.user.id ?? null);
  if (!data.session) return null;
  const { data: row } = await sb.from("users").select("*").eq("id", data.session.user.id).maybeSingle();
  return row;
}

// One browser holds one sign-in. If another tab signs in as someone else (or signs out),
// reload this page so it never shows one account's page with another account's data.
let watching = false;
let quietSignOut = false; // set while we sign out an account that doesn't belong on this page
function watchAccount(userId) {
  if (watching) return;
  watching = true;
  sb.auth.onAuthStateChange((_event, session) => {
    if (quietSignOut) return;
    if ((session?.user.id ?? null) !== userId) location.reload();
  });
}

// Run an async action on a button, showing a busy label and any error.
async function busy(btn, label, fn, errEl) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  if (errEl) errEl.textContent = "";
  try { await fn(); } catch (e) { if (errEl) errEl.textContent = e.message; else alert(e.message); }
  btn.disabled = false; btn.textContent = old;
}

// ---------- nav, install button, service worker ----------
let installEvent = null;
function renderNav(links, user) {
  const signedIn = !!user;
  document.getElementById("nav").innerHTML = `
    <a href="index.html" class="brand"><img src="logo.png" alt="Ä2mate"></a>
    ${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join("")}
    <button class="ghost small" id="install" hidden>Install app</button>
    ${signedIn ? `<span class="small who-tag">${esc(user.email)}</span><button class="ghost small" id="signout">Sign out</button>` : (page === "console" ? "" : `<a href="app.html#signin">Sign in</a><a href="app.html#signup">Create account</a>`)}`;
  $("#install").hidden = !installEvent;
  $("#install").onclick = async () => { await installEvent.prompt(); installEvent = null; $("#install").hidden = true; };
  if (signedIn) $("#signout").onclick = async () => { await sb.auth.signOut({ scope: "local" }); location.href = "index.html"; };
}
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installEvent = e;
  const b = $("#install"); if (b) b.hidden = false;
});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

// ---------- in-app messages (founder ⇄ customer) ----------
(() => {
  const st = document.createElement("style");
  st.textContent = `.badge{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;margin-left:6px;border-radius:999px;background:#ef4444;color:#fff;font-size:12px;font-weight:800;line-height:1}
  .badge:empty{display:none}
  .toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:80;background:var(--ink,#151937);color:#fff;padding:12px 18px;border-radius:14px;box-shadow:0 12px 30px rgba(0,0,0,.25);font-weight:600;cursor:pointer;max-width:calc(100vw - 32px)}
  .thread{display:flex;flex-direction:column;max-height:60vh;overflow-y:auto;padding:4px}
  .thread .meta{font-size:11px;opacity:.75;margin-top:4px}
  .inbox a.card{display:flex;justify-content:space-between;align-items:center;gap:12px}
  nav.top a{white-space:nowrap}
  @media (max-width:900px){nav.top{gap:12px;overflow-x:auto}nav.top a{font-size:13px}nav.top .brand img{height:38px}}`;
  document.head.append(st);
})();

let unreadCount = 0, msgListener = null;
const setBadge = (n) => { unreadCount = n; document.querySelectorAll("[data-unread]").forEach((b) => (b.textContent = n > 0 ? String(n) : "")); };
function toast(text, href) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = text;
  t.onclick = () => { location.hash = href; t.remove(); };
  document.body.append(t);
  setTimeout(() => t.remove(), 6000);
}
// Unread = messages from the other side that haven't been opened.
async function refreshUnread(role) {
  const { count } = await sb.from("messages").select("id", { count: "exact", head: true }).eq("sender", role === "founder" ? "client" : "founder").is("read_at", null);
  setBadge(count ?? 0);
}
// Live updates: badge, a pop-up note, and the open conversation all update when a message arrives.
function listenForMessages(role) {
  refreshUnread(role);
  sb.channel("messages-" + role)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, ({ new: m }) => {
      if (msgListener && msgListener(m)) return;
      const mine = (role === "founder") === (m.sender === "founder");
      if (mine) return;
      refreshUnread(role);
      toast(role === "founder" ? "New message from a customer" : "New message from Ä2mate", role === "founder" ? `#messages/${m.prospect_id}` : "#messages");
    })
    .subscribe();
}

// One conversation. Used by the founder (with a company) and by the customer (their own company).
async function threadView(prospectId, role, userId, title) {
  const { data: rows, error } = await sb.from("messages").select("*").eq("prospect_id", prospectId).order("created_at").limit(500);
  if (error) throw error;
  const bubble = (m) => `<div class="bubble ${(m.sender === "founder") === (role === "founder") ? "user" : "assistant"}">${esc(m.body.replace("Customer login", "Password reset"))}<div class="meta">${m.sender === "founder" ? "Ä2mate" : "Customer"} · ${fmt(m.created_at)}</div></div>`;
  main.innerHTML = `${title}
    <div class="card"><div class="thread">${(rows ?? []).map(bubble).join("") || `<p class="muted small" data-empty>No messages yet. Say hello!</p>`}</div>
      <form style="display:grid;gap:8px;margin-top:10px"><textarea name="body" placeholder="Write a message…" maxlength="5000" style="min-height:80px" required></textarea>
        <div class="err small"></div><div class="right"><button type="submit">Send</button></div></form></div>`;
  const list = $(".thread", main), form = $("form", main);
  const add = (m) => { $("[data-empty]", list)?.remove(); list.insertAdjacentHTML("beforeend", bubble(m)); list.scrollTop = list.scrollHeight; };
  list.scrollTop = list.scrollHeight;
  const markRead = async () => { await sb.rpc("mark_read", role === "founder" ? { p_prospect: prospectId } : {}); refreshUnread(role); };
  markRead();
  const shown = new Set((rows ?? []).map((m) => m.id));
  msgListener = (m) => {
    if (m.prospect_id !== prospectId || !document.body.contains(list)) return false;
    if (!shown.has(m.id)) { shown.add(m.id); add(m); }
    markRead();
    return true;
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const body = form.body.value.trim();
    if (!body) return;
    busy($("button", form), "Sending…", async () => {
      const { data, error } = await sb.from("messages").insert({ prospect_id: prospectId, sender: role, sender_id: userId, body }).select().single();
      if (error) throw error;
      form.body.value = "";
      if (!shown.has(data.id)) { shown.add(data.id); add(data); }
    }, $(".err", form));
  };
}

// Founder: everyone with a profile, newest conversation first.
async function inbox() {
  msgListener = null;
  const [{ data: people }, { data: msgs }] = await Promise.all([
    sb.from("users").select("full_name, email, prospect_id, prospects(company_name)").eq("role", "client").not("prospect_id", "is", null),
    sb.from("messages").select("prospect_id, sender, body, created_at, read_at").order("created_at", { ascending: false }).limit(1000),
  ]);
  const byCo = new Map();
  for (const u of people ?? []) if (!byCo.has(u.prospect_id)) byCo.set(u.prospect_id, { id: u.prospect_id, company: u.prospects?.company_name, who: u.full_name || u.email, last: null, unread: 0 });
  for (const m of msgs ?? []) {
    const c = byCo.get(m.prospect_id); if (!c) continue;
    c.last ??= m;
    if (m.sender === "client" && !m.read_at) c.unread++;
  }
  const list = [...byCo.values()].sort((a, b) => (b.last?.created_at ?? "").localeCompare(a.last?.created_at ?? ""));
  main.innerHTML = `<h1>Messages</h1>
    <p class="muted small">Customers show up here once they create their profile.</p>
    <div class="inbox">${list.map((c) => `<a class="card" href="#messages/${c.id}"><div><b>${esc(c.company)}</b> <span class="small muted">${esc(c.who)}</span>
      <div class="small muted">${c.last ? esc(c.last.body.slice(0, 90)) : "No messages yet"}</div></div>
      <div style="text-align:right;flex:0 0 auto"><span class="badge">${c.unread || ""}</span><div class="small muted">${c.last ? fmt(c.last.created_at) : ""}</div></div></a>`).join("") || notice("No customers have created a profile yet.")}</div>`;
}

async function founderThread(prospectId, user) {
  const { data: p } = await sb.from("prospects").select("company_name, contact_email").eq("id", prospectId).maybeSingle();
  if (!p) return (main.innerHTML = notice("Customer not found."));
  return threadView(prospectId, "founder", user.id, `<p class="small"><a href="#messages">← Messages</a> · <a href="#prospect/${prospectId}">Company details and password reset</a></p><h1>${esc(p.company_name)}</h1><p class="muted small">${esc(p.contact_email)}</p>`);
}

// Founder: paste emails to add customers before they sign up.
function wireAddCustomers(done) {
  const form = $("#add-customers");
  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("button", form), "Adding…", async () => {
      const lines = form.list.value.split(/\n/).map((l) => l.trim()).filter(Boolean);
      const rows = [], bad = [];
      for (const l of lines) {
        const [email, ...rest] = l.split(/[,;\t]/).map((x) => x.trim());
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { bad.push(l); continue; }
        rows.push({ contact_email: email.toLowerCase(), company_name: rest.join(", ") || email.split("@")[1], source: "added" });
      }
      if (!rows.length) throw new Error("No valid emails found. Put one per line, like: dana@oakline.com, Oakline Property");
      const { data: have } = await sb.from("prospects").select("contact_email").in("contact_email", rows.map((r) => r.contact_email));
      const known = new Set((have ?? []).map((h) => h.contact_email?.toLowerCase()));
      const fresh = rows.filter((r, i) => !known.has(r.contact_email) && rows.findIndex((x) => x.contact_email === r.contact_email) === i);
      if (fresh.length) { const { error } = await sb.from("prospects").insert(fresh); if (error) throw error; }
      await done();
      $("#msg").innerHTML = notice(`Added ${fresh.length} customer${fresh.length === 1 ? "" : "s"}.${rows.length - fresh.length ? ` ${rows.length - fresh.length} already on your list.` : ""}${bad.length ? ` Skipped ${bad.length} line(s) without a valid email.` : ""} When they create an account with that email, it links to them automatically.`);
    }, $(".err", form));
  };
}

// ---------- chat box (intake) ----------
// ---------- request guide: industry → pain points → follow-up questions ----------
const INDUSTRIES = [
  ["Home services (HVAC, plumbing, electrical)", ["Answering calls and booking jobs by hand", "Writing estimates and quotes", "Chasing unpaid invoices", "Dispatching techs and handling schedule changes", "Re-typing job notes and photos from the field", "Maintenance plan and seasonal tune-up reminders", "Asking for reviews after a job", "Tracking parts and truck inventory", "Following up on web and ad leads", "Permit and warranty paperwork"], ["ServiceTitan", "Housecall Pro", "Jobber", "QuickBooks"]],
  ["Dental and medical offices", ["Appointment reminders and no-shows", "Insurance eligibility checks", "Re-typing patient intake forms", "Recall reminders (cleanings, checkups)", "Prior authorizations", "Claim denials and billing follow-up", "Answering common questions (hours, prep, directions)", "Referral letters and records requests", "Filling last-minute cancellations from a waitlist", "Asking for reviews"], ["Dentrix", "Eaglesoft", "Open Dental", "athenahealth", "Weave"]],
  ["Real estate agents and teams", ["Following up on new leads fast", "Writing listing descriptions", "Scheduling showings", "Tracking deadlines on each deal", "Collecting documents from clients", "Market reports and CMAs", "Staying in touch with past clients", "Social posts for new listings", "Following up with open house visitors", "Tracking commissions and expenses"], ["Follow Up Boss", "kvCORE", "dotloop", "SkySlope", "MLS"]],
  ["Salons and spas", ["Booking by phone, text and DMs", "No-shows and deposits", "Appointment reminders", "Getting clients to rebook", "Filling cancellations", "Product inventory", "Calculating staff commissions", "Asking for reviews", "Birthday and promo messages", "Keeping client notes (formulas, preferences)"], ["Vagaro", "Square", "Boulevard", "GlossGenius", "Fresha"]],
  ["Restaurants", ["Phone orders and reservations", "Inventory counts and supplier orders", "Entering vendor invoices", "Staff schedules and shift swaps", "Replying to online reviews", "Catering inquiries and quotes", "Updating the menu on every site", "Daily sales reports", "Prep lists", "Tracking food cost"], ["Toast", "Square", "Clover", "OpenTable", "7shifts"]],
  ["Law offices", ["New client intake calls and forms", "Conflict checks", "Drafting documents from templates", "Tracking court dates and deadlines", "Time entry and billing", "Collecting documents from clients", "Case status updates to clients", "Summarizing records and discovery", "Chasing signatures", "Following up on leads"], ["Clio", "MyCase", "PracticePanther", "Lawmatics"]],
  ["Accounting and bookkeeping", ["Chasing clients for documents", "Entering receipts and invoices", "Categorizing bank transactions", "Monthly client reports", "Tax organizer intake", "Engagement letters", "Collecting payroll data", "Deadline reminders to clients", "Answering the same client questions", "Invoicing clients"], ["QuickBooks", "Xero", "Karbon", "TaxDome", "Canopy"]],
  ["Gyms and fitness studios", ["Following up on trial sign-ups", "Chasing failed payments", "Cancellations and keeping members", "Class bookings and waitlists", "New member onboarding messages", "Trainer schedules", "Reviews and referrals", "Answering member questions", "Tracking attendance", "Weekly reports"], ["Mindbody", "Glofox", "PushPress", "Zen Planner"]],
  ["Auto repair shops", ["Booking appointments", "Sending estimates and getting approval by text", "Quoting and ordering parts from several suppliers", "Status updates to customers", "Service reminders (oil changes, inspections)", "Writing invoices", "Asking for reviews", "Warranty claims", "Inspection photos and notes", "Answering calls for quotes"], ["Tekmetric", "Shopmonkey", "Mitchell 1", "AutoLeap"]],
  ["E-commerce stores", ["\"Where is my order?\" emails", "Returns and exchanges", "Syncing orders and shipping", "Writing product listings", "Keeping inventory in sync across channels", "Supplier reorders", "Replying to reviews", "Abandoned cart follow-up", "Sales reports", "Bookkeeping entries"], ["Shopify", "WooCommerce", "Amazon", "Etsy", "ShipStation"]],
  ["Property management", ["Taking maintenance requests and sending vendors", "Rent reminders and late notices", "Rental applications and screening", "Lease renewals", "Move-in and move-out inspections", "Owner statements", "Entering vendor invoices", "Scheduling showings", "Answering tenant questions", "Tracking inspection and compliance dates"], ["AppFolio", "Buildium", "Rent Manager", "Yardi", "DoorLoop"]],
  ["Insurance agencies", ["Re-typing quote info into carrier sites", "Renewal reminders", "Certificate of insurance requests", "Claim status follow-up", "Collecting policy documents", "Cross-sell outreach", "Commission reconciliation", "Following up on leads", "Policy changes and endorsements", "Keeping compliance records"], ["Applied Epic", "HawkSoft", "EZLynx", "AMS360"]],
  ["Cleaning services", ["Quote requests", "Booking and recurring schedules", "Assigning crews", "Checklists and photo proof", "Invoicing and payments", "Reschedules", "Supply tracking", "Asking for reviews", "Screening job applicants", "Following up on complaints"], ["Jobber", "ZenMaid", "Launch27", "Housecall Pro"]],
  ["Landscaping and lawn care", ["Estimates and measurements", "Seasonal contract renewals", "Crew routes and schedules", "Rescheduling for weather", "Invoicing", "Ordering materials", "Following up on leads", "Before and after photos", "Snow removal call-outs", "Upsell offers to current clients"], ["Jobber", "LMN", "Aspire", "SingleOps"]],
  ["Veterinary clinics", ["Appointment reminders", "Vaccine and wellness reminders", "Intake forms", "Prescription refill requests", "Lab result follow-ups", "Boarding and grooming bookings", "After-visit instructions", "Estimates and billing", "Asking for reviews", "Phone questions from pet owners"], ["ezyVet", "Cornerstone", "AVImark", "Shepherd", "PetDesk"]],
  ["Chiropractic and physical therapy", ["Scheduling and reminders", "Insurance verification", "Intake forms", "Sending home exercise plans", "No-show follow-up", "Visit notes", "Billing and claims", "Bringing back patients who stopped coming", "Tracking progress on care plans", "Asking for reviews"], ["WebPT", "ChiroTouch", "Jane", "Prompt"]],
  ["Childcare and tutoring", ["Enrollment questions and waitlists", "Tuition billing and late payments", "Attendance tracking", "Daily reports and parent messages", "Scheduling sessions and tutors", "Forms and immunization records", "Staff schedules and ratios", "Progress reports", "Reminders to parents", "Booking tours"], ["Brightwheel", "Procare", "TutorBird", "Teachworks"]],
  ["Photographers and event vendors", ["Replying to inquiries and checking availability", "Quotes and packages", "Contracts and deposits", "Event questionnaires and timelines", "Payment reminders", "Delivering galleries and files", "Asking for reviews", "Coordinating with other vendors", "Following up on leads", "Bookkeeping"], ["HoneyBook", "Dubsado", "17hats", "Pixieset"]],
  ["Mortgage and loan brokers", ["Collecting borrower documents", "Entering applications into the loan system", "Status updates to borrowers and agents", "Rate quote requests", "Tracking loan conditions", "Following up on leads", "Pre-approval letters", "Refinance alerts for past clients", "Disclosure deadlines", "Reports for referral partners"], ["Encompass", "Arive", "LendingPad", "Floify"]],
  ["Staffing and recruiting", ["Screening resumes", "Writing and posting jobs", "Scheduling interviews", "Following up with candidates", "Collecting timesheets", "Onboarding paperwork", "Taking job orders from clients", "Matching candidates to jobs", "Reference checks", "Invoicing clients"], ["Bullhorn", "JobAdder", "Greenhouse", "Indeed"]],
];
const FOLLOWUPS = {
  often: ["How often does this happen?", ["A few times a week", "Daily", "Dozens a day", "Hundreds a day"]],
  hours: ["Time your team spends on it each week", ["Under 2 hours", "2–5 hours", "5–10 hours", "10–20 hours", "20+ hours"]],
  people: ["How many people do this work?", ["1", "2–3", "4–10", "More than 10"]],
};
const CHANNELS = ["Phone", "Email", "Website form", "Text", "Paper or fax", "Walk-in", "Inside our software"];

(() => { // styles for the guide (kept here so styles.css doesn't change)
  const st = document.createElement("style");
  st.textContent = `.guide{border:1px solid var(--line);border-radius:14px;padding:10px 14px;background:var(--soft)}
  .guide summary{cursor:pointer;font-weight:700;padding:4px 0}
  .guide .q{display:grid;gap:6px;margin-top:12px}.guide .q>span{font-size:13px;font-weight:700}
  .chips{display:flex;flex-wrap:wrap;gap:6px}
  .chips label{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:1px solid var(--line);border-radius:999px;background:#fff;font-size:13px;cursor:pointer;user-select:none}
  .chips input{position:absolute;opacity:0;pointer-events:none}
  .chips label:has(input:checked){background:var(--grad);color:#fff;border-color:transparent}`;
  document.head.append(st);
})();

const chips = (name, opts, type = "checkbox") => `<div class="chips">${opts.map((o) => `<label><input type="${type}" name="${name}" value="${esc(o)}">${esc(o)}</label>`).join("")}</div>`;

function guideHTML(open) {
  return `<details class="guide" ${open ? "open" : ""}><summary>Help me explain (optional, takes 30 seconds)</summary>
    <div class="q"><span>Your industry</span><select name="g_industry"><option value="">Choose…</option>${INDUSTRIES.map(([n]) => `<option>${esc(n)}</option>`).join("")}<option value="other">Other</option></select>
      <input name="g_other" placeholder="Your industry" hidden></div>
    <div data-g-more hidden>
      <div class="q" data-g-pains><span>What takes up your team's time? (tick any)</span><div></div></div>
      ${Object.entries(FOLLOWUPS).map(([k, [q, o]]) => `<div class="q"><span>${q}</span>${chips("g_" + k, o, "radio")}</div>`).join("")}
      <div class="q"><span>Where does the information come in?</span>${chips("g_channels", CHANNELS)}</div>
      <div class="q" data-g-soft><span>What software do you use?</span><div></div></div>
      <div class="q"><span>What would "done" look like?</span><input name="g_done" placeholder="e.g. every job is in our sheet without anyone typing it"></div>
    </div></details>`;
}

function wireGuide(form) {
  const sel = form.g_industry, more = $("[data-g-more]", form);
  sel.onchange = () => {
    const ind = INDUSTRIES.find(([n]) => n === sel.value);
    form.g_other.hidden = sel.value !== "other";
    more.hidden = !sel.value;
    $("[data-g-pains]", form).hidden = !ind;
    $("[data-g-pains] div", form).outerHTML = ind ? chips("g_pains", [...ind[1], "Something else"]) : "<div></div>";
    $("[data-g-soft] div", form).outerHTML = chips("g_soft", [...(ind ? ind[2] : []), "Spreadsheets", "Paper", "Other"]);
  };
}

// Turns the ticked answers into plain text that goes to the assistant with the first message.
function guideText(form) {
  if (!form.g_industry) return "";
  const f = new FormData(form), all = (k) => f.getAll(k).join(", ");
  const industry = f.get("g_industry") === "other" ? f.get("g_other")?.trim() : f.get("g_industry");
  const rows = [
    ["Industry", industry], ["Tasks they want help with", all("g_pains")],
    ...Object.entries(FOLLOWUPS).map(([k, [q]]) => [q.replace(/\?$/, ""), f.get("g_" + k)]),
    ["Information comes in by", all("g_channels")], ["Software they use", all("g_soft")], ["Done looks like", f.get("g_done")?.trim()],
  ].filter(([, v]) => v);
  return rows.length ? `From the request form:\n${rows.map(([k, v]) => `• ${k}: ${v}`).join("\n")}` : "";
}

function ChatBox(el, token, who) {
  let chatId = null;
  el.innerHTML = `
    <div class="card">
      <div class="chat-log"><div class="bubble assistant">Hi! In your own words, what's a task your team does by hand that you'd like a tool for?</div></div>
      <form style="display:grid;gap:8px;margin-top:8px">
        ${token || who ? "" : `<div class="row who"><input name="company" placeholder="Company name" required><input name="email" type="email" placeholder="Work email" required></div>`}
        ${guideHTML(!el.closest(".chat-widget"))}
        <textarea name="message" style="min-height:70px" placeholder="Type your message…"></textarea>
        <div class="err small"></div>
        <input type="file" multiple hidden accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx">
        <div class="small muted" data-hint>After your first message you can attach screenshots, sample documents or spreadsheets.</div>
        <div class="right"><button type="button" class="ghost" data-attach hidden>Attach files</button><button type="submit">Send</button><button type="button" class="ghost" data-done hidden>Send request</button></div>
      </form>
    </div>`;
  const log = $(".chat-log", el), form = $("form", el), err = $(".err", el), done = $("[data-done]", el);
  const attachBtn = $("[data-attach]", el), picker = $("input[type=file]", el);
  wireGuide(form);
  attachBtn.onclick = () => picker.click();
  picker.onchange = () => busy(attachBtn, "Uploading…", async () => {
    for (const file of picker.files) {
      if (file.size > 15 * 1024 * 1024) throw new Error(`${file.name} is over 15 MB.`);
      const { path, token: t } = await api("upload_url", { chatId, name: file.name, type: file.type, size: file.size });
      const { error } = await sb.storage.from("request-files").uploadToSignedUrl(path, t, file, { contentType: file.type || undefined });
      if (error) throw error;
      await api("attach", { chatId, file: { path, name: file.name, type: file.type, size: file.size } });
      add("user", `📎 ${file.name}`);
    }
    picker.value = "";
    add("assistant", "Got your file. Add a note about what it shows, or press Send request when you're done.");
  }, err);
  const add = (role, text) => { log.insertAdjacentHTML("beforeend", `<div class="bubble ${role}">${esc(text)}</div>`); log.scrollTop = log.scrollHeight; };
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(form), typed = f.get("message").trim(), picks = chatId ? "" : guideText(form);
    if (!typed && !picks) { err.textContent = "Type a message, or pick your industry above."; return; }
    const message = [picks, typed && (picks ? `In their words: ${typed}` : typed)].filter(Boolean).join("\n\n");
    busy($("[type=submit]", form), "…", async () => {
      add("user", message); form.message.value = "";
      try {
        const r = await api("chat", { chatId, token, company: who?.company ?? f.get("company"), email: who?.email ?? f.get("email"), message });
        chatId = r.chatId; add("assistant", r.reply);
        const whoRow = $(".who", el); if (whoRow) whoRow.remove();
        done.hidden = false; attachBtn.hidden = false; $("[data-hint]", el).hidden = true;
        $(".guide", el)?.remove();
      } catch (e) { log.lastElementChild.remove(); form.message.value = typed; throw e; }
    }, err);
  };
  done.onclick = () => busy(done, "Sending…", async () => {
    await api("chat_complete", { chatId });
    el.innerHTML = `<div class="card">Thanks — your request was sent to the Ä2mate team. We'll reply in your Messages.</div>`;
  }, err);
}

// ---------- tool runner (works for every tool) ----------
function ToolRunner(el, spec, prospectId, opts = {}) {
  el.innerHTML = `
    <form class="card" style="display:grid;gap:10px">
      ${spec.fields.map((f) => `<label style="display:grid;gap:4px"><span class="small muted">${esc(f.label)}</span>${
        f.type === "textarea" ? `<textarea name="${f.name}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder)}"></textarea>`
        : f.type === "select" ? `<select name="${f.name}">${f.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select>`
        : `<input name="${f.name}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder)}">`}</label>`).join("")}
      <div><button type="submit">Run</button></div><div class="err small"></div>
    </form><div class="out"></div>`;
  const form = $("form", el), out = $(".out", el);
  for (const x of opts.example ?? []) { const f = form.elements[x.field]; if (f) f.value = x.value; }
  if (opts.button) $("[type=submit]", form).textContent = opts.button;
  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("[type=submit]", form), "Working…", async () => {
      out.innerHTML = "";
      const input = Object.fromEntries(new FormData(form));
      const { result } = opts.test ? await api("test_tool", { slug: spec.slug, input }) : await api("run", { slug: spec.slug, input, prospectId });
      if (result.kind === "text") out.innerHTML = `<div class="card" style="white-space:pre-wrap">${esc(result.text)}</div>`;
      else {
        out.innerHTML = `<div class="card result-table"><table><thead><tr>${result.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${result.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>
          <button class="ghost" style="margin-top:12px">Copy for spreadsheet</button></div>`;
        $("button", out).onclick = () => navigator.clipboard.writeText([result.columns, ...result.rows].map((r) => r.join("\t")).join("\n"));
      }
    }, $(".err", form));
  };
}

// =====================================================================
// HOME (landing + chat)
// =====================================================================
// ---------- home page artwork (inline SVG, no image files) ----------
const ICON = {
  home: '<path d="M3 11l9-7 9 7v9H3z"/><path d="M14 20v-5l3-3 2 2-3 3"/>',
  tooth: '<path d="M7 3c-3 0-4 3-3 6 1 2 1 4 2 8 .5 2 2 3 2.5 1L10 13h4l1.5 5c.5 2 2 1 2.5-1 1-4 1-6 2-8 1-3 0-6-3-6-2 0-3 1-5 1S9 3 7 3z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 7.5L20 18M8.5 16.5L20 6"/>',
  fork: '<path d="M7 3v8M4 3v5a3 3 0 006 0V3M7 11v10M17 3c-2 2-3 5-3 8h3v10"/>',
  scale: '<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 6a3 3 0 006 0zM19 7l-3 6a3 3 0 006 0z"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>',
  dumbbell: '<path d="M6 7v10M3 9v6M18 7v10M21 9v6M6 12h12"/>',
  car: '<path d="M5 16l1.5-5a2 2 0 012-1.5h7a2 2 0 012 1.5L19 16"/><rect x="3" y="16" width="18" height="3" rx="1"/><circle cx="7" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>',
  cart: '<path d="M3 4h2l2.5 11h11l2-8H6.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/>',
  building: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M11 21v-3h2v3"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  sparkle: '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  leaf: '<path d="M5 19C5 10 10 4 20 4c0 10-6 15-15 15z"/><path d="M5 19l8-8"/>',
  paw: '<circle cx="6" cy="10" r="2"/><circle cx="10" cy="6" r="2"/><circle cx="14" cy="6" r="2"/><circle cx="18" cy="10" r="2"/><path d="M12 12c-3 0-6 4-5 6.5 1 1.5 3 .5 5 .5s4 1 5-.5c1-2.5-2-6.5-5-6.5z"/>',
  pulse: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
  book: '<path d="M4 5a2 2 0 012-2h13v15H6a2 2 0 00-2 2z"/><path d="M4 20a2 2 0 002 1h13v-3"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  percent: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M9.5 17.5l5-5"/><circle cx="10" cy="13" r=".8"/><circle cx="14" cy="17" r=".8"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0112 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.5A5 5 0 0121 20"/>',
  doc: '<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h8"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l2 2H4z"/><path d="M10 20a2 2 0 004 0"/>',
  dollar: '<circle cx="12" cy="12" r="9"/><path d="M15 9c-.5-1-1.5-1.5-3-1.5s-3 .8-3 2.2c0 3 6 1.5 6 4.6 0 1.4-1.5 2.2-3 2.2s-2.5-.5-3-1.5M12 6v12"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-4M12 16V8M16 16v-6"/>',
  wand: '<path d="M4 20L16 8M14 6l4 4"/><path d="M18 3v3M16.5 4.5h3M7 4v2M6 5h2M20 13v2M19 14h2"/>',
};
const INDUSTRY_ICONS = ["home", "tooth", "key", "scissors", "fork", "scale", "calc", "dumbbell", "car", "cart", "building", "shield", "sparkle", "leaf", "paw", "pulse", "book", "camera", "percent", "people"];
const icon = (k, size = 24) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="url(#a2g)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] ?? ICON.wand}</svg>`;
// One shared gradient (cyan → blue → violet) that every icon uses.
const ART_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <linearGradient id="a2g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2eedee"/><stop offset=".5" stop-color="#35a8f7"/><stop offset="1" stop-color="#8d3ce4"/></linearGradient></defs></svg>`;
// Hero picture: messy manual work on the left, the tool in the middle, finished work on the right.
const HERO_ART = `<svg class="hero-art" viewBox="0 0 640 240" role="img" aria-label="Manual work going into an automation tool and coming out done">
  <defs><linearGradient id="a2h" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2eedee"/><stop offset=".5" stop-color="#35a8f7"/><stop offset="1" stop-color="#8d3ce4"/></linearGradient>
    <filter id="a2s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#151937" flood-opacity=".14"/></filter></defs>
  <g filter="url(#a2s)">
    <g transform="rotate(-8 95 120)"><rect x="40" y="56" width="110" height="136" rx="10" fill="#fff" stroke="#e3e6ef"/></g>
    <g transform="rotate(5 110 120)"><rect x="56" y="48" width="110" height="136" rx="10" fill="#fff" stroke="#e3e6ef"/>
      <path d="M74 76h70M74 94h56M74 112h66M74 130h40M74 148h60" stroke="#c9cede" stroke-width="6" stroke-linecap="round"/></g>
    <circle cx="160" cy="54" r="24" fill="#fff" stroke="#e3e6ef"/><path d="M160 40v14l9 7" stroke="#151937" stroke-width="4" fill="none" stroke-linecap="round"/>
  </g>
  <path d="M196 120h70" stroke="url(#a2h)" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 12"/>
  <g filter="url(#a2s)"><rect x="268" y="56" width="128" height="128" rx="30" fill="#151937"/>
    <path d="M332 82l34 13v24c0 21-15 33-34 38-19-5-34-17-34-38V95z" fill="none" stroke="url(#a2h)" stroke-width="6" stroke-linejoin="round"/>
    <path d="M318 124l11 11 21-23" fill="none" stroke="url(#a2h)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="282" cy="70" r="4" fill="#2eedee"/><circle cx="382" cy="170" r="4" fill="#8d3ce4"/></g>
  <path d="M398 120h64" stroke="url(#a2h)" stroke-width="5" stroke-linecap="round"/><path d="M452 110l12 10-12 10" stroke="#8d3ce4" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  <g filter="url(#a2s)"><rect x="474" y="46" width="132" height="148" rx="14" fill="#fff" stroke="#e3e6ef"/>
    ${[78, 112, 146].map((y) => `<circle cx="500" cy="${y}" r="11" fill="url(#a2h)"/><path d="M495 ${y}l4 4 7-8" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M520 ${y}h62" stroke="#c9cede" stroke-width="6" stroke-linecap="round"/>`).join("")}
    <text x="540" y="182" text-anchor="middle" font-size="13" font-weight="800" fill="#151937">Done</text></g>
  <text x="110" y="226" text-anchor="middle" font-size="14" font-weight="700" fill="#6b7190">Work done by hand</text>
  <text x="332" y="226" text-anchor="middle" font-size="14" font-weight="700" fill="#6b7190">Your custom tool</text>
  <text x="540" y="226" text-anchor="middle" font-size="14" font-weight="700" fill="#6b7190">Handled for you</text></svg>`;

// =====================================================================
// PRIVACY POLICY AND TERMS (index.html#privacy, index.html#terms)
// Fill in the four blanks below. While any blank is left, the pages show a "draft" banner.
// Have a lawyer read both pages before you launch.
// =====================================================================
const LEGAL = {
  business: "[Your legal business name, e.g. Ä2mate LLC]",
  email: "[Contact email, e.g. hello@yourdomain.com]",
  address: "[Mailing address]",
  state: "[Your state, e.g. Georgia]",
  updated: "December 24, 2026",
};
function legalPage(kind) {
  const L = Object.fromEntries(Object.entries(LEGAL).map(([k, v]) => [k, esc(v)]));
  const draft = Object.values(LEGAL).some((v) => v.startsWith("["));
  const banner = draft ? `<div class="notice" style="border-left-color:#f59e0b"><b>Draft.</b> Fill in the blanks in brackets and have a lawyer review this page before launch.</div>` : "";
  const privacy = `<h1>Privacy Policy</h1><p class="muted small">Last updated ${L.updated}</p>${banner}
    <p>This policy explains what ${L.business} ("Ä2mate", "we") collects when you use this website and our tools, why, and who helps us run it. Questions: ${L.email}.</p>
    <h2>What we collect</h2>
    <ul><li><b>Account details:</b> your company name, email address and password. Passwords are stored by our sign-in provider in scrambled (hashed) form; we never see them.</li>
      <li><b>Your requests:</b> what you type in the request chat, your answers to the quick questions, and any files you attach.</li>
      <li><b>Messages</b> between you and us inside your account.</li>
      <li><b>Tool use:</b> what you paste into a tool is sent to the AI to produce your result; we don't save it. We do count how often you use each tool, for your time-saved report.</li>
      <li><b>Your software's data:</b> the custom software we build and host for you stores what it needs to do its job (for example the records it processes, and connections to accounts you choose to link). We keep it separate from other customers' data and use it only to run your software.</li>
      <li><b>Quotes and billing:</b> quotes we send you and whether you accept them. Card payments are handled by Stripe; we never receive or store your card number.</li>
      <li><b>Business contact information</b> about companies we may email, gathered from public websites and business listings (company name, website, business email address).</li></ul>
    <h2>How we use it</h2>
    <p>To understand what you need, prepare quotes, build and run your tools, talk with you, bill you if you subscribe, and send a small number of business emails to companies that may benefit from our service. We don't sell personal information and we don't show ads.</p>
    <h2>Who helps us run the service</h2>
    <ul><li><b>Supabase</b> stores our database, files and sign-ins.</li>
      <li><b>Google Gemini</b> (an AI service) reads your requests and the text you put into your tools so it can answer, suggest a tool and produce results. [If you use Gemini's free tier, Google may use this content to improve its products; on a paid plan it does not. Update this sentence to match your plan.]</li>
      <li><b>Stripe</b> processes payments.</li>
      <li><b>Zoho</b> sends and receives our email.</li>
      <li><b>Tavily</b> runs web searches we use to find businesses.</li>
      <li><b>GitHub Pages</b> hosts this website.</li></ul>
    <p>Each of these companies handles data under its own privacy terms.</p>
    <h2>Cookies and storage</h2><p>We keep you signed in using your browser's local storage. We don't use advertising or tracking cookies.</p>
    <h2>Business emails and opting out</h2><p>Every outreach email includes a link to stop further emails, and replying "stop" works too. Once you opt out or reply, we don't email you again.</p>
    <h2>How long we keep it</h2><p>We keep your account and requests while your account is open. When access to your software ends, we keep its data 30 days so you can renew or get a copy. Ask us to delete your account and we'll delete your data within 30 days, except records we must keep for tax or legal reasons.</p>
    <h2>Your choices</h2><p>You can ask to see, correct or delete your information, or close your account, by emailing ${L.email}. Depending on where you live, you may have more rights under local law.</p>
    <h2>Security</h2><p>Data is sent over encrypted connections, and access is limited by account. No system is perfectly secure, so please use a strong password.</p>
    <h2>Children</h2><p>This service is for businesses and isn't meant for anyone under 18.</p>
    <h2>Changes</h2><p>If we change this policy we'll update the date above, and tell account holders about important changes.</p>
    <h2>Contact</h2><p>${L.business}<br>${L.address}<br>${L.email}</p>`;
  const terms = `<h1>Terms of Service</h1><p class="muted small">Last updated ${L.updated}</p>${banner}
    <p>These terms are an agreement between you (the business using Ä2mate) and ${L.business} ("we"). By creating an account or using a tool, you agree to them.</p>
    <h2>What we provide</h2><p>You describe how your team works today and what gets in the way. We may offer a quote for custom software that does that work for you, largely on its own. If you accept, we build it, host it and make it available in your account, where you can open it or install it on your devices.</p>
    <h2>The software stays with us</h2><p>We host and run the software we build for you; you get the right to use it while your trial or subscription is active. We don't hand over its code. Its automatic jobs run only while your access is active.</p>
    <h2>Quotes, free trials and subscriptions</h2>
    <ul><li>A quote shows the monthly price, any one-time setup fee, and the length of the free trial. Accepting a quote starts a free trial; nothing is charged when you accept.</li>
      <li>To keep using a tool after the trial, you subscribe. Subscriptions are billed monthly in advance through Stripe until you cancel. Any setup fee is charged when you subscribe.</li>
      <li>You can cancel any time from the <b>Billing</b> button in your account. Cancelling stops future charges; you keep access until the end of the period you've paid for. [Refund policy: state yours here, e.g. "Payments are non-refundable except where the law requires."]</li>
      <li>If a payment fails, you have 7 days to update your card under <b>Billing</b>. After that, access is paused and automatic jobs stop until payment goes through.</li>
      <li>When access ends (trial over, cancelled or unpaid), we keep your data for 30 days. During that time you can renew and pick up where you left off, or ask us for a copy of your data. After 30 days we may delete it.</li>
      <li>If we change a price, we'll tell you at least 30 days before it applies to you.</li></ul>
    <h2>Partner links</h2><p>Our site may recommend other companies' software. Some of those are partner links: if you sign up through them we may earn a commission, at no extra cost to you. Their products are covered by their own terms.</p>
    <h2>Your account</h2><p>Keep your password private. You're responsible for what happens under your account and for the information you put into it. You must be authorized to act for the business you sign up for.</p>
    <h2>Using the tools responsibly</h2><p>Tools use AI, and AI can make mistakes. Check results before relying on them, especially anything sent to customers, money matters, or legal, medical or safety decisions. Don't put information into a tool that you're not allowed to share, and don't use the service for anything illegal, harmful or abusive.</p>
    <h2>Your content</h2><p>What you put into Ä2mate stays yours. You give us permission to store and process it only to run the service for you, as described in our <a href="index.html#privacy">Privacy Policy</a>.</p>
    <h2>Availability</h2><p>We work to keep the service running but can't promise it will always be available or error-free. Outside services we rely on, including the AI provider, are sometimes busy or down.</p>
    <h2>Ending the service</h2><p>You can close your account any time. We may suspend or close accounts that break these terms or don't pay. If we stop offering a tool, we'll give you notice and stop billing you for it.</p>
    <h2>Limits on our responsibility</h2><p>The service is provided "as is." To the extent the law allows, we aren't liable for indirect or lost-profit damages, and our total liability for any claim is limited to what you paid us in the 3 months before it.</p>
    <h2>Governing law</h2><p>These terms are governed by the laws of ${L.state}, USA.</p>
    <h2>Changes</h2><p>We may update these terms. We'll change the date above and tell account holders about important changes before they apply.</p>
    <h2>Contact</h2><p>${L.business}<br>${L.address}<br>${L.email}</p>`;
  main.innerHTML = `<article class="legal">${kind === "terms" ? terms : privacy}<p class="small" style="margin-top:32px"><a href="index.html">← Back to Ä2mate</a></p></article>`;
  scrollTo(0, 0);
}
// A small footer with the policy links on the public and customer pages.
if (page !== "console") {
  const f = document.createElement("footer");
  f.className = "site-foot";
  f.innerHTML = `© ${new Date().getFullYear()} Ä2mate <a href="index.html#privacy">Privacy</a> <a href="index.html#terms">Terms</a>`;
  document.addEventListener("DOMContentLoaded", () => document.body.append(f));
  if (document.readyState !== "loading") document.body.append(f);
}
if (page === "index") addEventListener("hashchange", () => { if (["#privacy", "#terms"].includes(location.hash) || location.hash === "") home(); });

async function home() {
  if (location.hash === "#privacy" || location.hash === "#terms") { renderNav([], null); return legalPage(location.hash.slice(1)); }
  const user = await me();
  renderNav(user?.role === "client" ? [["app.html#", "My tools"]] : [], user?.role === "client" ? user : null);
  const token = new URLSearchParams(location.search).get("p");
  // A signed-in customer's request is linked to the company in their profile.
  let who = null;
  if (user?.role === "client" && user.prospect_id) {
    const { data: c } = await sb.from("prospects").select("company_name").eq("id", user.prospect_id).maybeSingle();
    who = { email: user.email, company: c?.company_name ?? "" };
  }
  main.innerHTML = `
    <section class="hero">
      <span class="eyebrow">Custom automation, built for you</span>
      <h1>Tell us the work you do by hand. <span class="grad">We'll build the tool.</span></h1>
      <p class="muted">You only subscribe once you've tried it and agree it works.</p>
      <button id="start">Start the conversation</button>
      ${ART_DEFS}${HERO_ART}
    </section>
    <section id="chat" style="max-width:680px;margin:0 auto" hidden>
      <h2>What should we build for you?</h2><div id="chatbox"></div>
    </section>
    <h2 class="mid" style="margin-top:56px">How it works</h2>
    <section class="steps">
      ${[["01", "Tell us the task", "Describe the manual work in your own words, in a short chat."],
         ["02", "We build your 2.0", "We rebuild how you work today as software that runs by itself, with a short tutorial."],
         ["03", "Try it free", "Open it from your account or install it on your computer or phone, and use it with your real work."],
         ["04", "Subscribe when it works", "Monthly pricing starts only once you agree it works."]]
        .map(([n, t, d]) => `<div class="card"><span class="n">${n}</span><b>${t}</b><span class="small muted">${d}</span></div>`).join("")}
    </section>
    <h2 class="mid" style="margin-top:56px">What we offer</h2>
    <p class="mid muted" style="max-width:640px;margin:0 auto 18px">Custom tools that take repetitive work off your team's plate. A few examples of what we build:</p>
    <section class="offer">
      ${[["doc", "Paperwork and data entry", "Turn emails, PDFs and forms into clean rows in your spreadsheet or system, without retyping."],
         ["chat", "Customer replies", "Draft answers to common customer questions in your company's voice, ready to check and send."],
         ["bell", "Scheduling and reminders", "Confirmations, reminders and follow-ups that go out on time, every time."],
         ["dollar", "Invoices and payment follow-ups", "Keep track of who owes what and send polite reminders."],
         ["chart", "Reports and summaries", "Daily or weekly summaries pulled together for you from the places your data lives."],
         ["wand", "Something else", "If your team does it by hand over and over, tell us about it. That's what we build."]]
        .map(([i, t, d]) => `<div class="card"><span class="ico-tile">${icon(i, 26)}</span><b>${t}</b><span class="small muted">${d}</span></div>`).join("")}
    </section>
    <h2 class="mid" style="margin-top:56px">Built for businesses like yours</h2>
    <p class="mid muted" style="max-width:640px;margin:0 auto 18px">We know the everyday tasks in these industries, so you don't have to explain from scratch.</p>
    <div class="ind-grid">${INDUSTRIES.map(([n], i) => `<div class="ind">${icon(INDUSTRY_ICONS[i])}<span>${esc(n)}</span></div>`).join("")}</div>
    <div id="partners-home"></div>
    <div class="mid" style="margin:40px 0 20px"><button id="start2">Tell us what you need</button></div>
    <div class="chat-widget"><div class="panel" id="widget" hidden></div><button id="toggle">Tell us what to build</button></div>`;
  const openChat = () => {
    const s = $("#chat");
    if (s.hidden) { s.hidden = false; ChatBox($("#chatbox"), token, who); }
    s.scrollIntoView({ behavior: "smooth" });
  };
  // Partner software you've switched on (shown only if there are any), with a clear commission note.
  sb.from("partners").select("name, category, description, url").eq("active", true).order("created_at").then(({ data }) => {
    if (!data?.length || !$("#partners-home")) return;
    $("#partners-home").innerHTML = `<h2 class="mid" style="margin-top:56px">Works well with</h2>
      <p class="mid muted" style="max-width:640px;margin:0 auto 18px">Software our customers use alongside what we build.</p>
      <section class="offer">${data.map((x) => `<a class="card" href="${esc(x.url)}" target="_blank" rel="noopener sponsored" style="color:inherit"><b>${esc(x.name)}</b><span class="small muted">${esc(x.category ?? "")}</span><span class="small">${esc(x.description ?? "")}</span></a>`).join("")}</section>
      <p class="mid small muted" style="margin-top:10px">Some of these are partner links: if you sign up through them, Ä2mate may earn a commission. It doesn't change your price.</p>`;
  }, () => {});
  $("#start").onclick = openChat;
  $("#start2").onclick = openChat;
  if (token || location.hash === "#chat") openChat();
  $("#toggle").onclick = () => {
    const w = $("#widget");
    if (!w.innerHTML) ChatBox(w, token, who);
    w.hidden = !w.hidden;
    $("#toggle").textContent = w.hidden ? "Tell us what to build" : "Close";
  };
}

// =====================================================================
// FOUNDER CONSOLE
// =====================================================================
const STAGES = ["new", "contacted", "replied", "chat_started", "trial", "subscribed", "not_interested"];
let SPECS = null;
const specs = async () => (SPECS ??= await api("specs"));

async function consolePage() {
  const user = await me();
  if (!user) return loginView("founder");
  if (user.role !== "founder") { // nothing here for other accounts: sign them out quietly
    quietSignOut = true;
    await sb.auth.signOut({ scope: "local" });
    return loginView("founder", "Wrong email or password.");
  }
  renderNav([["#overview", "Home"], ["#chats", "Requests"], ["#prospects", "Customers"], ["#outreach", "Outreach"], ["#messages", `Messages<span class="badge" data-unread></span>`], ["#tools", "Tools"], ["#launch", "Launch"], ["#settings", "Settings"]], user);
  founderUser = user;
  window.onhashchange = route;
  listenForMessages("founder");
  route();
}

let founderUser = null;
function route() {
  const [view, a, b, c] = (location.hash.slice(1) || "overview").split("/");
  msgListener = null;
  main.innerHTML = `<p class="muted">Loading…</p>`;
  const views = { overview, prospects: () => prospects(a), prospect: () => prospectDetail(a), outreach, chats, chat: () => chatDetail(a), tools, tool: () => toolDetail(a, b === "test" ? c : null), messages: () => (a ? founderThread(a, founderUser) : inbox()), settings, launch };
  (views[view] ?? overview)().catch((e) => (main.innerHTML = notice(e.message)));
}

async function overview() {
  const [{ data: reqs }, { data: quotes }, { count: people }] = await Promise.all([
    sb.from("chats").select("*, prospects(company_name)").order("created_at", { ascending: false }).limit(200),
    sb.from("quotes").select("id, number, title, status, chat_id, prospect_id, responded_at, prospects(company_name)").order("created_at", { ascending: false }).limit(200),
    sb.from("users").select("id", { count: "exact", head: true }).eq("role", "client"),
  ]);
  const R = reqs ?? [], Q = quotes ?? [];
  const co = (x) => esc(x.prospects?.company_name ?? "A customer");
  const todo = [
    ...Q.filter((q) => q.status === "accepted" && !R.find((c) => c.id === q.chat_id)?.ready_at).map((q) => [`✅ <b>${co(q)}</b> accepted quote #${esc(q.number)} (${esc(q.title)}). Set up their tool and start the trial.`, q.chat_id ? `#chat/${q.chat_id}` : `#prospect/${q.prospect_id}`]),
    ...R.filter((c) => c.completed_at && !Q.some((q) => q.chat_id === c.id)).map((c) => [`📝 New request from <b>${co(c)}</b>. Check the price and send a quote.`, `#chat/${c.id}`]),
    ...(unreadCount ? [[`💬 ${unreadCount} unread message${unreadCount === 1 ? "" : "s"}.`, "#messages"]] : []),
    ...R.filter((c) => (c.transcript ?? []).some((t) => t.role === "error")).slice(0, 5).map((c) => [`⚠️ The assistant couldn't answer in <b>${co(c)}</b>'s chat. Take a look.`, `#chat/${c.id}`]),
  ];
  const waiting = Q.filter((q) => q.status === "sent");
  main.innerHTML = `<h1>Needs you today</h1>
    ${todo.length ? `<div class="todo">${todo.map(([t, h]) => `<a class="card" href="${h}"><span>${t}</span><span class="muted">→</span></a>`).join("")}</div>`
      : `<div class="card"><b>You're all caught up.</b> <span class="muted small">New requests, accepted quotes and messages will show up here.</span></div>`}
    ${waiting.length ? `<p class="small muted">Waiting on customers: ${waiting.map((q) => `<a href="#chat/${q.chat_id}">${co(q)} (quote #${esc(q.number)})</a>`).join(", ")}</p>` : ""}
    <h2>At a glance</h2><div class="stats">
      <a class="card" href="#prospects"><span class="small muted">customers signed up</span><b>${people ?? 0}</b></a>
      <a class="card" href="#chats"><span class="small muted">requests sent</span><b>${R.filter((c) => c.completed_at).length}</b></a>
      <a class="card" href="#chats"><span class="small muted">quotes sent</span><b>${Q.length}</b></a>
      <a class="card" href="#chats"><span class="small muted">quotes accepted</span><b>${Q.filter((q) => q.status === "accepted").length}</b></a>
    </div>
    <p class="small muted" style="margin-top:18px">Server status, keys and the Gemini test are under <a href="#settings">Settings</a>.</p>`;
  launchState().then((L) => {
    if (!L.next || !$("h1")) return;
    $("h1").insertAdjacentHTML("afterend", `<a class="card launch-next" href="#launch"><span>🚀 <b>Launch checklist: ${L.done} of ${L.items.length} done.</b> Next: ${esc(L.next.title)}</span><span class="muted">→</span></a>`);
  }).catch(() => {});
}

// =====================================================================
// LAUNCH CHECKLIST: ticks itself when the site can see a step is done; tap to tick the rest.
// Secret values stay in Supabase; this only asks the server whether each one is set.
// =====================================================================
const SERVER_VERSION = "gemini-15";
// Progress (where you are, ticks, your domain and Zoho address) is saved in the database so it
// survives the move to your own domain. Secret values are never typed here: only into Supabase.
let LP = null;
async function loadProgress() {
  const { data, error } = await sb.from("autopilot").select("launch").eq("id", 1).maybeSingle();
  LP = !error && data ? { ...(data.launch ?? {}), _db: true } : { ...JSON.parse(localStorage.getItem("a2mate-launch") || "{}"), _db: false };
  LP.ticks ??= {}; LP.pos ??= 0; LP.sub ??= 0;
  return LP;
}
async function saveProgress() {
  const { _db, secretSuggestion, ...v } = LP; // the suggested APP_SECRET is never saved anywhere
  localStorage.setItem("a2mate-launch", JSON.stringify(v));
  if (_db) await sb.from("autopilot").update({ launch: v }).eq("id", 1);
}

async function launchState() {
  if (!LP) await loadProgress();
  let h = null; try { h = await api("health"); } catch { /* server unreachable */ }
  const k = h?.keys ?? {};
  const has = async (table, col = "id") => !(await sb.from(table).select(col).limit(1)).error;
  const [q, ap, spec, ready, launchCol, subs, firstSent] = await Promise.all([
    has("quotes"), sb.from("autopilot").select("*").eq("id", 1).maybeSingle(), has("tools", "kind"), has("chats", "ready_at"), has("partners"),
    sb.from("subscriptions").select("id", { count: "exact", head: true }),
    sb.from("outreach_emails").select("sent_at").eq("status", "sent").order("sent_at").limit(1).maybeSingle(),
  ]);
  const a = ap.data, t = LP.ticks;
  const ref = (SUPABASE_URL.match(/https:\/\/([^.]+)\.supabase\.co/) || [])[1] || "YOUR-PROJECT";
  const SB = `https://supabase.com/dashboard/project/${ref}`;
  const domain = (LP.domain || "").trim(), D = domain || "yourdomain.com", email = (LP.email || "").trim(), E = email || `you@${D}`;
  const ownDomain = !/github\.io$/.test(location.hostname) && !/localhost|127\.0\.0\.1/.test(location.hostname);
  const warmDays = firstSent.data ? Math.floor((Date.now() - new Date(firstSent.data.sent_at)) / 86400000) : 0;
  const legalDone = !Object.values(LEGAL).some((v) => v.startsWith("["));
  const hook = `${SUPABASE_URL.replace(/\/$/, "")}/functions/v1/api`;
  // One helper per kind of action. Each action = one small thing to do on one page.
  const secretStep = (name, value, valueNote) => ({ t: `Tap <b>Add new secret</b>. Name: <b>${name}</b>. Value: ${valueNote}. Then <b>Save</b>.`, url: `${SB}/functions/secrets`, label: "Open Supabase secrets", copy: [["Name", name], ...(value ? [["Value", value]] : [])] });
  const items = [
    { id: "db", title: "Update your database", when: "Now (free)", done: q && !!a && spec && ready && launchCol,
      miss: !a ? "update-8.sql hasn't been run." : !q || !ready ? "update-7.sql hasn't been run." : !spec || !launchCol ? "The newest update-9.sql hasn't been run yet (run it again; it's safe)." : "",
      actions: [
        { t: "Open a new SQL query in Supabase. Paste all of <b>update-7.sql</b> from the files I sent, then tap <b>Run</b>.", url: `${SB}/sql/new`, label: "Open SQL editor" },
        { t: "Open another new query. Paste all of <b>update-8.sql</b>, then <b>Run</b>.", url: `${SB}/sql/new`, label: "Open SQL editor" },
        { t: "One more new query. Paste all of <b>update-9.sql</b>, then <b>Run</b>. All three are safe to run again.", url: `${SB}/sql/new`, label: "Open SQL editor" }] },
    { id: "server", title: "Update the server code", when: "Now (free)", done: h?.version === SERVER_VERSION,
      miss: h ? `The live server is ${h.version ?? "an old version"}, not ${SERVER_VERSION}.` : "Can't reach the server.",
      actions: [{ t: `Tap the function named <b>api</b>, then <b>Code</b>. Select everything, delete it, paste the newest <b>edge-function-api.ts</b>, then tap <b>Deploy</b>.`, url: `${SB}/functions`, label: "Open Edge Functions" }] },
    { id: "keys", title: "Add the basic server keys", when: "Now (free)", done: !!(k.APP_URL && k.APP_SECRET && k.GEMINI_API_KEY && k.TAVILY_API_KEY),
      miss: `Missing in Supabase secrets: ${["APP_URL", "APP_SECRET", "GEMINI_API_KEY", "TAVILY_API_KEY"].filter((x) => !k[x]).join(", ")}.`,
      actions: [
        secretStep("APP_URL", location.origin + location.pathname.replace(/\/[^/]*$/, ""), "your site's address (skip if it's already there)"),
        secretStep("APP_SECRET", LP.secretSuggestion ??= Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join(""), "a long random string (use the one below). It signs the links in your emails"),
        { t: "Create a Gemini API key (free) and copy it.", url: "https://aistudio.google.com/apikey", label: "Open Google AI Studio" },
        secretStep("GEMINI_API_KEY", "", "paste the Gemini key"),
        { t: "Sign in to Tavily (free plan) and copy your API key from the dashboard.", url: "https://app.tavily.com", label: "Open Tavily" },
        secretStep("TAVILY_API_KEY", "", "paste the Tavily key")] },
    { id: "schedule", title: "Connect the outreach autopilot", when: "Now (free)", done: !!a?.fn_url && !!a?.last_run,
      miss: a?.fn_url ? "Connected. Waiting for the first run (within 3 hours). You can press Run now on Outreach." : "Open the Outreach page once.",
      actions: [{ t: "Open <b>Outreach</b> once. That connects the schedule. Press <b>Run now</b> if you want to see it work (nothing is sent).", url: "#outreach", label: "Open Outreach", same: true }] },
    { id: "stripe", title: "Stripe in test mode", when: "Now (free)", done: !!(k.STRIPE_SECRET_KEY && k.STRIPE_WEBHOOK_SECRET),
      miss: !k.STRIPE_SECRET_KEY ? "STRIPE_SECRET_KEY isn't in Supabase secrets yet." : "STRIPE_WEBHOOK_SECRET isn't in Supabase secrets yet.",
      actions: [
        { t: "Create your Stripe account (an individual account is fine). You start in a test sandbox, so nothing real is charged.", url: "https://dashboard.stripe.com/register", label: "Open Stripe sign-up" },
        { t: "Find the <b>Secret key</b> (starts with <b>sk_test_</b>), tap <b>Reveal</b>, and copy it.", url: "https://dashboard.stripe.com/test/apikeys", label: "Open Stripe API keys" },
        secretStep("STRIPE_SECRET_KEY", "", "paste the sk_test_ key you just copied"),
        { t: "Tap <b>Create new destination</b> (or <b>Add endpoint</b>). Choose <b>Events on your account</b>. Search and tick these 3 events, then <b>Continue</b>.", url: "https://dashboard.stripe.com/test/webhooks", label: "Open Stripe webhooks", copy: [["Event 1", "checkout.session.completed"], ["Event 2", "customer.subscription.updated"], ["Event 3", "customer.subscription.deleted"]] },
        { t: "Choose <b>Webhook</b>, paste this as the <b>Endpoint URL</b>, then tap <b>Create destination</b>.", copy: [["Endpoint URL", hook]] },
        { t: "On the new destination, find <b>Signing secret</b>, tap <b>Reveal</b> and copy it (starts with <b>whsec_</b>)." },
        secretStep("STRIPE_WEBHOOK_SECRET", "", "paste the whsec_ secret"),
        { t: "Turn on the <b>Customer portal</b> (this is your customer's Billing button): tap <b>Activate</b> / <b>Save</b>.", url: "https://dashboard.stripe.com/test/settings/billing/portal", label: "Open Customer portal settings" }] },
    { id: "testpay", title: "Try a test payment", when: "Now (free)", done: (subs.count ?? 0) > 0, miss: "No payment has come through yet.",
      actions: [
        { t: "In another tab, sign in as your test customer (your second Gmail). On a tool in <b>My tools</b>, tap <b>Keep it</b>.", url: "app.html", label: "Open the customer page" },
        { t: "Pay with this test card, any future date and any 3-digit code. Then come back and tap <b>Check it</b>.", copy: [["Test card", "4242 4242 4242 4242"]] }] },
    { id: "domain", title: "Buy your domain", when: "2–3 weeks before launch (~$10/year)", manual: true,
      actions: [
        { t: "Search for your name (for example geta2mate.com) and buy it. Cloudflare charges cost price.", url: "https://domains.cloudflare.com/", label: "Open Cloudflare domains" },
        { t: "Type the domain you bought. Every later step will use it.", input: { key: "domain", label: "Your domain", ph: "geta2mate.com" } }] },
    { id: "connect", title: "Point the domain at your site", when: "Right after buying", done: ownDomain && h?.app_url === location.origin,
      miss: !ownDomain ? "Open this dashboard at your new address to tick this." : `APP_URL is still ${h?.app_url || "empty"}.`,
      actions: [
        { t: `In Cloudflare open <b>${esc(D)}</b> → <b>DNS</b> → <b>Records</b> → <b>Add record</b>. Type <b>CNAME</b>, name <b>www</b>, target below, and set the cloud to <b>DNS only</b> (grey). <b>Save</b>.`, url: "https://dash.cloudflare.com/", label: "Open Cloudflare", copy: [["Name", "www"], ["Target", "dhatway.github.io"]] },
        { t: "Add 4 more records: type <b>A</b>, name <b>@</b>, one for each address below, cloud <b>DNS only</b>.", copy: [["Name", "@"], ["IP 1", "185.199.108.153"], ["IP 2", "185.199.109.153"], ["IP 3", "185.199.110.153"], ["IP 4", "185.199.111.153"]] },
        { t: "In GitHub Pages, under <b>Custom domain</b>, paste your domain and tap <b>Save</b>. When the check turns green (can take an hour), tick <b>Enforce HTTPS</b>.", url: "https://github.com/dhatway/a2mate/settings/pages", label: "Open GitHub Pages settings", copy: [["Custom domain", D]] },
        { t: "In Supabase secrets, find <b>APP_URL</b>, tap the <b>⋯</b> → <b>Edit</b>, change the value to this and <b>Save</b>.", url: `${SB}/functions/secrets`, label: "Open Supabase secrets", copy: [["Value", `https://${D}`]] },
        { t: "Open your dashboard at the new address and sign in again (browsers keep sign-ins per address). Then tap <b>Check it</b> there.", url: `https://${D}/console.html`, label: `Open ${D}` }] },
    { id: "authurl", title: "Tell Supabase sign-in about the new address", when: "Same day", manual: true,
      actions: [{ t: "Set <b>Site URL</b> to the first value and <b>Save</b>. Under <b>Redirect URLs</b> tap <b>Add URL</b>, paste the second, <b>Save</b>. Keep the old github.io one for now.", url: `${SB}/auth/url-configuration`, label: "Open Auth URL settings", copy: [["Site URL", `https://${D}`], ["Redirect URL", `https://${D}/**`]] }] },
    { id: "zoho", title: "Set up your Zoho mailbox", when: "Right after the domain (~$1/month)", done: !!(k.SMTP_HOST && k.SMTP_USER && k.SMTP_PASS && k.EMAIL_FROM),
      miss: `Missing in Supabase secrets: ${["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM"].filter((x) => !k[x]).join(", ")}.`,
      actions: [
        { t: `Sign up for <b>Mail Lite</b> with your domain <b>${esc(D)}</b>. Zoho shows DNS records to add (MX, SPF, DKIM): add each in Cloudflare → DNS → Records, then let Zoho verify.`, url: "https://www.zoho.com/mail/zohomail-pricing.html", label: "Open Zoho Mail pricing" },
        { t: "Type the address you created. Later steps will use it.", input: { key: "email", label: "Your Zoho address", ph: `you@${D}` } },
        { t: "Turn on IMAP so the autopilot can see who replied: <b>Settings</b> → <b>Mail Accounts</b> → your address → <b>IMAP</b> → tick <b>IMAP Access</b>.", url: "https://mail.zoho.com/zm/#settings/all/mailaccounts", label: "Open Zoho Mail settings" },
        { t: "Make an app password: <b>Security</b> → <b>Application Specific Passwords</b> → <b>Generate New Password</b>, name it Ä2mate, copy it. Zoho shows it only once.", url: "https://accounts.zoho.com/home#security/security_pwd", label: "Open Zoho account security" },
        secretStep("SMTP_HOST", "smtppro.zoho.com", "<b>smtppro.zoho.com</b>"),
        secretStep("SMTP_USER", E, `your Zoho address (${esc(E)})`),
        secretStep("SMTP_PASS", "", "paste the app password"),
        secretStep("EMAIL_FROM", `Ä2mate <${E}>`, `the name and address people see`)] },
    { id: "address", title: "Your name and mailing address", when: "With the mailbox", done: !!(k.FOUNDER_NAME && k.POSTAL_ADDRESS),
      miss: `Missing in Supabase secrets: ${["FOUNDER_NAME", "POSTAL_ADDRESS"].filter((x) => !k[x]).join(", ")}.`,
      actions: [
        { t: "The law (CAN-SPAM) needs a real mailing address in every cold email. A PO box or virtual mailbox is fine. Get one if you don't have it." },
        secretStep("FOUNDER_NAME", "", "your name as it should sign emails"),
        secretStep("POSTAL_ADDRESS", "", "the mailing address on one line")] },
    { id: "resetmail", title: "Password-reset codes from your Zoho address", when: "With the mailbox", manual: true,
      actions: [
        { t: "Turn on <b>Enable custom SMTP</b> and fill in the values below. Password = the Zoho app password. Then <b>Save</b>.", url: `${SB}/auth/smtp`, label: "Open Supabase SMTP settings", copy: [["Sender email", E], ["Sender name", "Ä2mate"], ["Host", "smtppro.zoho.com"], ["Port", "465"], ["Username", E]] },
        { t: "Open <b>Reset Password</b>, add this line to the message body, and <b>Save</b>.", url: `${SB}/auth/templates`, label: "Open email templates", copy: [["Line to add", "Your code: {{ .Token }}"]] },
        { t: "Try <b>Forgot password?</b> with your test customer. When the code arrives, tick this step done.", url: "app.html", label: "Open the sign-in page" }] },
    { id: "sending", title: "Turn on sending and warm up the address", when: "2 weeks before launch", done: !!a?.sending && warmDays >= 14,
      miss: a?.sending ? `Warm-up: day ${warmDays + 1} of 14. Keep it at 10 a day.` : "Sending is still off.",
      actions: [{ t: "Turn <b>Sending</b> on and leave <b>Emails per day</b> at 10 for 14 days, so inboxes learn to trust the new address. This step ticks itself after day 14.", url: "#outreach", label: "Open Outreach", same: true }] },
    { id: "legal", title: "Finish the privacy policy and terms", when: "Before launch", done: legalDone && !!t.lawyer,
      miss: !legalDone ? "Some blanks in brackets are still empty in app.js." : "Tick the box once a lawyer has read them.",
      actions: [
        { t: "In GitHub open <b>app.js</b> → ✏️ edit. Search for <b>const LEGAL</b> and replace the 4 bracketed blanks. Also fix the 2 bracketed notes on the pages (Gemini plan, refunds). <b>Commit</b>.", url: "https://github.com/dhatway/a2mate/blob/main/app.js", label: "Open app.js on GitHub" },
        { t: "Read both pages, then have a lawyer review them.", url: "index.html#privacy", label: "Open Privacy page", tick: "lawyer", tickLabel: "A lawyer reviewed them" }] },
    { id: "gemini", title: "Turn on Gemini's paid plan", when: "Before real customers send files", manual: true,
      actions: [{ t: "On the free plan Google may use what's sent to Gemini to improve its products. Next to your API key, tap <b>Set up billing</b>. You pay only for what you use and your key stays the same.", url: "https://aistudio.google.com/apikey", label: "Open Google AI Studio" }] },
    { id: "live", title: "Switch Stripe to live", when: "Launch day", manual: true,
      actions: [
        { t: "Finish Stripe's account questions (business details, bank account for payouts) to activate live payments.", url: "https://dashboard.stripe.com/account/onboarding", label: "Open Stripe activation" },
        { t: "Copy your live <b>Secret key</b> (sk_live_), then in Supabase edit <b>STRIPE_SECRET_KEY</b> and paste it.", url: "https://dashboard.stripe.com/apikeys", label: "Open live API keys" },
        { t: "Create a live webhook destination exactly like the test one (same 3 events, same URL), then edit <b>STRIPE_WEBHOOK_SECRET</b> in Supabase with its new whsec_ secret.", url: "https://dashboard.stripe.com/webhooks", label: "Open live webhooks", copy: [["Endpoint URL", hook]] },
        { t: "Activate the live Customer portal.", url: "https://dashboard.stripe.com/settings/billing/portal", label: "Open live Customer portal" }] },
    { id: "cap", title: "Raise outreach to 30–40 a day", when: "After the 2-week warm-up", done: (a?.daily_cap ?? 0) >= 30, miss: "Emails per day is still under 30.",
      actions: [{ t: "Set <b>Emails per day</b> to 30 (later 40) and tap <b>Save</b>.", url: "#outreach", label: "Open Outreach", same: true }] },
    { id: "fulltest", title: "Full test as a customer", when: "Launch day", manual: true,
      actions: [{ t: "As your test customer: create an account, send a request, accept a quote, use the tool, tap <b>Keep it</b> and pay. As you: check it all showed up. Then tick this step. You're live. 🎉", url: "app.html", label: "Open the customer page" }] },
  ];
  for (const it of items) it.done = it.manual ? !!t[it.id] : !!it.done;
  return { items, done: items.filter((i) => i.done).length, next: items.find((i) => !i.done), saved: LP._db };
}

// Guided mode: one small action at a time.
async function launch() {
  main.innerHTML = `<h1>Launch</h1><p class="muted small">Loading…</p>`;
  const L = await launchState();
  if (LP.pos >= L.items.length) LP.pos = L.items.length - 1;
  const it = L.items[LP.pos], acts = it.actions;
  if (LP.sub >= acts.length) LP.sub = acts.length - 1;
  const ac = acts[LP.sub];
  const last = LP.sub === acts.length - 1;
  main.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px"><h1 style="margin-bottom:6px">Launch</h1><a href="#" id="g-all" class="small">See all steps</a></div>
    <div class="bar" style="margin:0 0 6px"><span style="width:${Math.round((L.done / L.items.length) * 100)}%"></span></div>
    <p class="small muted" style="margin:0 0 18px">${L.done} of ${L.items.length} done${L.saved ? "" : " · progress is saved on this device until update-9.sql is run"}</p>
    <div class="card guide-card">
      <div class="small muted">Step ${LP.pos + 1} of ${L.items.length} · ${esc(it.when)}${it.done ? ` · <span style="color:#059669;font-weight:700">✓ done</span>` : ""}</div>
      <h2 style="margin:6px 0 4px">${esc(it.title)}</h2>
      <div class="dots">${acts.map((_, i) => `<span class="${i < LP.sub ? "past" : i === LP.sub ? "now" : ""}"></span>`).join("")}</div>
      <p class="g-text">${ac.t}</p>
      ${ac.url ? `<a class="g-open" href="${esc(ac.url)}" ${ac.same ? "" : `target="_blank" rel="noopener"`}>${esc(ac.label)} ${ac.same ? "→" : "↗"}</a>` : ""}
      ${(ac.copy ?? []).map(([lab, val]) => `<div class="g-copy"><span class="small muted">${esc(lab)}</span><code>${esc(val)}</code><button type="button" class="ghost small" data-copy="${esc(val)}">Copy</button></div>`).join("")}
      ${ac.input ? `<label class="g-input"><span class="small muted">${esc(ac.input.label)}</span><input id="g-in" value="${esc(LP[ac.input.key] ?? "")}" placeholder="${esc(ac.input.ph)}"></label>` : ""}
      ${ac.tick ? `<label class="small" style="display:flex;gap:8px;align-items:center;margin-top:12px"><input type="checkbox" id="g-tick" ${LP.ticks[ac.tick] ? "checked" : ""}> ${esc(ac.tickLabel)}</label>` : ""}
      <div id="g-check-out" class="small" style="margin-top:12px"></div>
      <div class="g-nav">
        <button type="button" class="ghost" id="g-back" ${LP.pos === 0 && LP.sub === 0 ? "disabled" : ""}>← Back</button>
        <span style="flex:1"></span>
        ${last ? (it.manual ? `<button type="button" id="g-done">${it.done ? "Done ✓ Next step →" : "I did it ✓ Next step →"}</button>`
          : `<button type="button" class="ghost" id="g-check">Check it</button><button type="button" id="g-next">${it.done ? "Next step →" : "Skip for now →"}</button>`)
          : `<button type="button" id="g-next">Next →</button>`}
      </div>
    </div>`;
  const persistInput = async () => { if (ac.input) { LP[ac.input.key] = $("#g-in").value.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, ""); } };
  const go = async (dp, ds) => {
    await persistInput();
    if (ds !== undefined) LP.sub = ds;
    if (dp) { LP.pos = Math.max(0, Math.min(L.items.length - 1, LP.pos + dp)); LP.sub = dp < 0 ? L.items[LP.pos].actions.length - 1 : 0; }
    await saveProgress(); launch(); scrollTo(0, 0);
  };
  document.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copied ✓"; setTimeout(() => (b.textContent = "Copy"), 1500); }));
  const tk = $("#g-tick"); if (tk) tk.onchange = async () => { LP.ticks[ac.tick] = tk.checked; await saveProgress(); };
  $("#g-back").onclick = () => (LP.sub > 0 ? go(0, LP.sub - 1) : go(-1));
  const nx = $("#g-next"); if (nx) nx.onclick = () => (last ? go(1) : go(0, LP.sub + 1));
  const dn = $("#g-done"); if (dn) dn.onclick = async () => { LP.ticks[it.id] = true; go(1); };
  const ck = $("#g-check"); if (ck) ck.onclick = () => busy(ck, "Checking…", async () => {
    await persistInput(); await saveProgress();
    const L2 = await launchState(), i2 = L2.items[LP.pos];
    $("#g-check-out").innerHTML = i2.done ? `<span style="color:#059669;font-weight:700">✓ It worked. This step is done.</span>` : `<span class="err">Not yet: ${esc(i2.miss || "not finished")}</span>`;
    if (i2.done) { $("#g-next").textContent = "Next step →"; }
  }, $("#g-check-out"));
  $("#g-all").onclick = (e) => { e.preventDefault(); launchList(L); };
}

// All steps at a glance; tap one to jump to it.
function launchList(L) {
  main.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px"><h1>All launch steps</h1><a href="#" id="g-back2" class="small">Back to the guide</a></div>
    <div class="card"><b>${L.done} of ${L.items.length} done</b><div class="bar"><span style="width:${Math.round((L.done / L.items.length) * 100)}%"></span></div></div>
    ${L.items.map((it, i) => `<a href="#" class="card launch-item${it.done ? " done" : ""}${it === L.next ? " next" : ""}" data-jump="${i}">
      <span class="tick">${it.done ? "✓" : i + 1}</span><span class="t"><b>${esc(it.title)}</b>${it === L.next ? ` <span class="pill trial">next</span>` : ""}<span class="small muted">${esc(it.when)} · ${it.manual ? "you tick it" : "⚡ ticks itself"}</span></span></a>`).join("")}`;
  $("#g-back2").onclick = (e) => { e.preventDefault(); launch(); };
  document.querySelectorAll("[data-jump]").forEach((x) => (x.onclick = async (e) => { e.preventDefault(); LP.pos = Number(x.dataset.jump); LP.sub = 0; await saveProgress(); launch(); }));
}

async function settings() {
  main.innerHTML = `<h1>Settings</h1>
    <h2>Setup check</h2><div class="card" id="health"><span class="muted small">Checking your server…</span></div>`;
  try {
    const h = await api("health");
    if (!h.version) {
      $("#health").innerHTML = `<span class="err"><b>Your "api" function is an old version.</b></span>
        <p class="small" style="margin:8px 0 0">It still uses the old AI setup, so chats can't reach Gemini. In Supabase → Edge Functions → api → Code, replace everything with the latest <code>edge-function-api.ts</code> and press Deploy.</p>`;
      return;
    }
    const missing = Object.entries(h.keys).filter(([, ok]) => !ok).map(([k]) => k);
    $("#health").innerHTML = `<b>Server is running</b> <span class="small muted">(version ${esc(h.version)}, AI model ${esc(h.model)})</span><br>` + (missing.length
      ? `<span class="err">Missing secrets:</span> ${missing.map((k) => `<code>${k}</code>`).join(" ")}<p class="small muted" style="margin:8px 0 0">Add them in Supabase → Edge Functions → Secrets. Features that need a missing key won't work until it's added. Stripe keys can wait until you start charging.</p>`
      : `All keys are set.`) +
      `<div class="right" style="align-items:center;margin-top:10px"><span class="small" id="ai-out"></span><button class="ghost small" id="ai-test">Test Gemini</button></div>`;
    $("#ai-test").onclick = (e) => busy(e.target, "Testing…", async () => {
      $("#ai-out").innerHTML = "";
      try { $("#ai-out").textContent = "✓ " + (await api("test_ai")).reply; }
      catch (x) { $("#ai-out").innerHTML = `<span class="err">${esc(x.message)}</span>`; }
    });
  } catch (err) {
    if (/sign in/i.test(err.message)) {
      $("#health").innerHTML = `<span class="err">Your sign-in has expired.</span> <p class="small" style="margin:8px 0 0">The server is running. Press <b>Sign out</b> at the top, then sign in again.</p>`;
      return;
    }
    $("#health").innerHTML = `<span class="err">Can't reach the "api" Edge Function.</span>
      <p class="small" style="margin:8px 0 0">In Supabase → Edge Functions: check a function named exactly <code>api</code> is deployed, and that "Verify JWT" is off. Error: ${esc(err.message)}</p>`;
  }
}

async function prospects(status) {
  let q = sb.from("prospects").select("*, outreach_emails(count)").order("created_at", { ascending: false }).limit(500);
  if (status) q = q.eq("status", status);
  const { data: rows, error } = await q;
  if (error) throw error;
  main.innerHTML = `
    <h1>Prospects ${status ? pill(status) : ""}</h1><div id="msg"></div>
    <form class="card" id="scout" style="display:grid;gap:10px"><b>Scout for companies</b>
      <span class="small muted">Tick industries (the same 20 as the customer form) and/or type your own.</span>
      ${chips("industries", INDUSTRIES.map(([n]) => n))}
      <input name="custom" placeholder="Other industries, separated by commas (e.g. funeral homes, HVAC suppliers)">
      <div class="row">
        <input name="location" placeholder="Location, e.g. Austin TX">
        <label class="small"><input type="checkbox" name="sources" value="job_post" checked> Job posts</label>
        <label class="small"><input type="checkbox" name="sources" value="website"> Websites</label>
        <label class="small"><input type="checkbox" name="sources" value="directory"> Directories</label>
      </div>
      <div class="right" style="align-items:center"><span class="small muted" id="scout-cost"></span><button>Run</button></div>
      <div class="err small"></div></form>
    <details class="card" id="runs"><summary>Scouting history</summary><div class="small muted" style="margin-top:8px">Loading…</div></details>
    <details class="card"><summary>Add customers by email</summary>
      <form id="add-customers" style="display:grid;gap:8px;margin-top:10px">
        <span class="small muted">One per line: email, then the company name if you know it. When they create an account with that email, their profile and messages are linked automatically.</span>
        <textarea name="list" placeholder="dana@oakline.com, Oakline Property&#10;sam@brightsmile.com, Bright Smile Dental" required></textarea>
        <div class="err small"></div><div><button>Add customers</button></div></form></details>
    <details class="card"><summary>Add a company by hand</summary>
      <form id="add" class="row" style="margin-top:10px">
        <input name="company_name" placeholder="Company" required><input name="website" placeholder="https://…">
        <input name="industry" placeholder="Industry"><input name="contact_email" type="email" placeholder="Email">
        <input name="signal" placeholder="Signal (what's manual)"><button>Add</button>
      </form></details>
    <div class="row" style="justify-content:space-between;margin:18px 0 10px">
      <span class="muted small">Tick new prospects, then send personalized first emails. Follow-ups go out automatically.</span>
      <button id="send" style="flex:0 0 auto">Email selected</button>
    </div>
    <table><thead><tr><th></th><th>Company</th><th>Industry</th><th>Email</th><th>Source</th><th>Signal</th><th>Emails</th><th>Status</th><th></th></tr></thead>
    <tbody>${(rows ?? []).map((p) => `<tr>
      <td>${p.status === "new" && p.contact_email ? `<input type="checkbox" class="pick" value="${p.id}">` : ""}</td>
      <td><a href="#prospect/${p.id}">${esc(p.company_name)}</a></td>
      <td>${esc(p.industry)}</td><td class="small">${esc(p.contact_email) || `<span class="muted">none</span>`}</td>
      <td class="small">${esc(p.source)}</td><td class="small" style="min-width:220px;max-width:320px">${esc(p.signal)}</td>
      <td>${p.outreach_emails?.[0]?.count ?? 0}</td><td>${pill(p.status)}</td>
      <td style="white-space:nowrap">${p.status === "contacted" ? `<button class="ghost small" data-mark="replied" data-id="${p.id}">Replied</button> <button class="ghost small" data-mark="not_interested" data-id="${p.id}">Not interested</button>` : ""}</td>
    </tr>`).join("")}</tbody></table>`;

  sb.from("scout_runs").select("*").order("created_at", { ascending: false }).limit(20).then(({ data: runs }) => {
    $("#runs div").outerHTML = runs?.length
      ? `<table style="margin-top:10px;box-shadow:none"><thead><tr><th>When</th><th>Industry</th><th>Location</th><th>Sources</th><th>Found</th><th>Added</th></tr></thead><tbody>
        ${runs.map((r) => `<tr><td class="small">${fmt(r.created_at)}</td><td>${esc(r.industry)}</td><td>${esc(r.location)}</td><td class="small">${esc((r.sources ?? []).join(", "))}</td><td>${r.found}</td><td>${r.added}</td></tr>`).join("")}</tbody></table>`
      : `<p class="small muted">No scouting runs yet.</p>`;
  });
  // Each industry × each source is one Tavily search (free tier: 1,000 a month).
  const scoutForm = $("#scout");
  const picked = () => {
    const f = new FormData(scoutForm);
    const list = [...f.getAll("industries"), ...String(f.get("custom") ?? "").split(",").map((x) => x.trim()).filter(Boolean)];
    return { f, list: [...new Set(list)], sources: f.getAll("sources") };
  };
  const cost = () => {
    const { list, sources } = picked(), n = list.length * Math.max(1, sources.length);
    $("#scout-cost").textContent = list.length ? `${list.length} industr${list.length === 1 ? "y" : "ies"} · uses ${n} search${n === 1 ? "" : "es"}` : "";
  };
  scoutForm.oninput = cost; scoutForm.onchange = cost;
  scoutForm.onsubmit = (e) => {
    e.preventDefault();
    const { f, list, sources } = picked(), btn = $("button", scoutForm), err = $(".err", scoutForm);
    if (!list.length) { err.textContent = "Tick at least one industry or type one."; return; }
    busy(btn, "Scouting…", async () => {
      let added = 0;
      const failed = [];
      for (const [i, industry] of list.entries()) {
        btn.textContent = `Scouting ${i + 1} of ${list.length}…`;
        try { added += (await api("scout", { industry, location: f.get("location"), sources })).added; }
        catch (x) { failed.push(`${industry}: ${x.message}`); if (/limit/i.test(x.message)) break; }
      }
      await prospects(status);
      $("#msg").innerHTML = notice(`Scouting added ${added} new compan${added === 1 ? "y" : "ies"}.${failed.length ? ` Problems: ${failed.join(" · ")}` : ""}`);
    }, err);
  };
  wireAddCustomers(() => prospects(status));
  $("#add").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    for (const k in f) f[k] = f[k].trim() || null;
    if (f.contact_email) f.contact_email = f.contact_email.toLowerCase();
    const { error } = await sb.from("prospects").insert({ ...f, source: "manual" });
    if (error) alert(error.message); else prospects(status);
  };
  $("#send").onclick = (e) => {
    const ids = [...document.querySelectorAll(".pick:checked")].map((c) => c.value);
    if (!ids.length) return alert("Tick at least one new prospect.");
    busy(e.target, "Sending…", async () => {
      const r = await api("send", { ids });
      await prospects(status); $("#msg").innerHTML = notice(`Sent ${r.sent} emails.`);
    });
  };
  document.querySelectorAll("[data-mark]").forEach((b) => (b.onclick = async () => {
    const { id, mark } = b.dataset;
    await sb.from("prospects").update({ status: mark }).eq("id", id);
    const { data: last } = await sb.from("outreach_emails").select("id").eq("prospect_id", id).order("sent_at", { ascending: false }).limit(1).maybeSingle();
    if (last) await sb.from("outreach_emails").update({ status: mark }).eq("id", last.id);
    prospects(status);
  }));
}

async function prospectDetail(id) {
  const { data: p } = await sb.from("prospects").select("*").eq("id", id).maybeSingle();
  if (!p) return (main.innerHTML = notice("Prospect not found."));
  const { data: account } = await sb.from("users").select("id, full_name, email").eq("prospect_id", id).eq("role", "client").limit(1).maybeSingle();
  const [{ data: emails }, { data: reqs }, { data: access }] = await Promise.all([
    sb.from("outreach_emails").select("*").eq("prospect_id", id).order("sent_at", { ascending: false }),
    sb.from("chats").select("id, created_at, completed_at").eq("prospect_id", id).order("created_at", { ascending: false }),
    sb.from("tool_access").select("*, tools(name)").eq("prospect_id", id),
  ]);
  const field = (k, label, type = "text") => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><input name="${k}" type="${type}" value="${esc(p[k])}"></label>`;
  main.innerHTML = `<p class="small"><a href="#prospects">← Prospects</a></p>
    <h1>${esc(p.company_name)} ${pill(p.status)}</h1>
    <p class="muted small">Source: ${esc(p.source)} · added ${fmt(p.created_at)}</p>
    ${p.reply_text ? `<div class="card"><b>They wrote back</b><p class="small" style="white-space:pre-wrap;margin:8px 0 0">${esc(p.reply_text)}</p><p class="small muted" style="margin:8px 0 0">Answer from your mailbox. New problems in it are listed on the Outreach page.</p></div>` : ""}
    <form id="edit" class="card" style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">
      ${field("company_name", "Company")}${field("website", "Website")}${field("industry", "Industry")}${field("contact_email", "Email", "email")}
      <label style="display:grid;gap:4px"><span class="small muted">Status</span><select name="status">${STAGES.map((s) => `<option ${s === p.status ? "selected" : ""} value="${s}">${s.replace("_", " ")}</option>`).join("")}</select></label>
      <label style="display:grid;gap:4px;grid-column:1/-1"><span class="small muted">Signal (why they're a fit)</span><textarea name="signal" style="min-height:70px">${esc(p.signal)}</textarea></label>
      <div class="right" style="grid-column:1/-1"><button type="button" class="ghost" id="del">Delete</button><button>Save</button></div>
    </form>
    <h2>Write an email</h2>
    <div class="card" id="composer">
      <p class="small muted" style="margin-top:0">Gemini drafts it from the signal. You can edit everything before it goes out.</p>
      <button id="draft" ${p.contact_email ? "" : "disabled"}>${p.contact_email ? "Draft an email" : "Add an email address first"}</button>
      <div class="err small"></div>
    </div>
    <h2>Emails (${emails?.length ?? 0})</h2>
    ${(emails ?? []).map((m) => `<details class="card"><summary>${pill(m.status)} <b>${esc(m.subject)}</b> <span class="small muted">· ${m.step ? `follow-up ${m.step}` : "first email"} · ${fmt(m.sent_at)}</span></summary>
      ${m.error ? `<p class="err small">${esc(m.error)}</p>` : ""}<div class="small" style="white-space:pre-wrap;margin-top:10px">${esc(m.body)}</div></details>`).join("") || `<p class="muted small">No emails yet.</p>`}
    <h2>Password reset</h2>
    <form id="temp-pw" class="card" style="display:grid;gap:10px">
      <span class="small muted">${account ? `For <b>${esc(account.email)}</b>. If they're locked out, set a new password here and send it to them (no email is sent).` : p.contact_email ? `They haven't signed up yet. You can set up a password for <b>${esc(p.contact_email)}</b> and send it to them (no email is sent).` : "Add an email address above first."}</span>
      ${account || p.contact_email ? `<div class="row"><input name="password" type="text" minlength="8" placeholder="Temporary password (8+ characters)" autocomplete="off" required>
        <button type="button" class="ghost" data-gen style="flex:0 0 auto">Make one</button><button type="submit" style="flex:0 0 auto">${account ? "Set password" : "Set up password"}</button></div>` : ""}
      <div class="small" data-out></div></form>
    <h2>Messages</h2>${account ? `<a class="card" style="display:block" href="#messages/${id}">Open conversation with ${esc(account.full_name || account.email)} →</a>` : `<p class="muted small">Messages open once they create their profile${p.contact_email ? ` with ${esc(p.contact_email)}` : ""}.</p>`}
    <h2>Requests</h2>
    ${(reqs ?? []).map((c) => `<a class="card" style="display:block" href="#chat/${c.id}">${c.completed_at ? pill("sent") : `<span class="pill trial">in progress</span>`} <span class="small muted">${fmt(c.created_at)}</span></a>`).join("") || `<p class="muted small">No requests yet.</p>`}
    <h2>Tools</h2>
    ${(access ?? []).map((a) => `<div class="card"><b>${esc(a.tools?.name)}</b> ${pill(a.status)} <a class="small" href="#tool/${a.tool_id}">Manage</a></div>`).join("") || `<p class="muted small">No tools yet.</p>`}`;

  const tp = $("#temp-pw");
  if ($("[data-gen]", tp)) {
    $("[data-gen]", tp).onclick = () => {
      const a = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint32Array(12));
      tp.password.value = [...r].map((n) => a[n % a.length]).join("");
    };
    tp.onsubmit = (e) => {
      e.preventDefault();
      const out = $("[data-out]", tp), pw = tp.password.value;
      busy($("[type=submit]", tp), "Saving…", async () => {
        const r = await api("set_password", { prospectId: id, password: pw });
        out.className = "small";
        out.innerHTML = `✓ Password ${r.created ? "set up" : "set"}. Send them their new password: <b>${esc(pw)}</b> (for ${esc(r.email)}). They can change it later on their Profile page.`;
        if (r.created) setTimeout(() => prospectDetail(id), 4000);
      }, out);
    };
  }
  $("#edit").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    for (const k in f) f[k] = f[k].trim() || null;
    if (f.contact_email) f.contact_email = f.contact_email.toLowerCase();
    const { error } = await sb.from("prospects").update(f).eq("id", id);
    if (error) alert(error.message); else prospectDetail(id);
  };
  $("#del").onclick = async () => {
    if (!confirm(`Delete ${p.company_name} and its emails and requests?`)) return;
    const { error } = await sb.from("prospects").delete().eq("id", id);
    if (error) alert(error.message); else location.hash = "#prospects";
  };
  $("#draft").onclick = (e) => busy(e.target, "Drafting…", async () => {
    const d = await api("draft", { prospectId: id });
    $("#composer").innerHTML = `<form style="display:grid;gap:10px">
      <input name="subject" value="${esc(d.subject)}" required>
      <textarea name="body" style="min-height:260px" required>${esc(d.body)}</textarea>
      <div class="right"><button type="button" class="ghost" id="cancel">Cancel</button><button>Send this email</button></div><div class="err small"></div></form>`;
    $("#cancel").onclick = () => prospectDetail(id);
    const form = $("#composer form");
    form.onsubmit = (ev) => {
      ev.preventDefault();
      busy($("button:not(.ghost)", form), "Sending…", async () => {
        await api("send_one", { prospectId: id, subject: form.subject.value, body: form.body.value });
        await prospectDetail(id);
      }, $(".err", form));
    };
  }, $("#composer .err"));
}

// New problems heard from email replies and requests, by industry. "Use in emails" adds one to the
// list the autopilot draws on; "Not useful" hides it.
function problemsCard(rows, news, err) {
  if (err) return `<div class="card"><b>Problems we're hearing</b><p class="small muted" style="margin:6px 0 0">Run <b>update-9.sql</b> again in Supabase to turn this on.</p></div>`;
  const fresh = rows.filter((r) => r.status === "new"), known = rows.filter((r) => r.status === "known");
  const from = (r) => r.source === "reply" ? `<a href="#prospect/${r.prospect_id}">reply from ${esc(r.prospects?.company_name ?? "a company")}</a>` : r.source === "request" ? `<a href="#chat/${r.chat_id}">request on your site</a>` : "added by you";
  return `<h2>Problems we're hearing ${fresh.length ? `<span class="pill trial">${fresh.length} new</span>` : ""}</h2>
    <div class="card">
      <p class="small muted" style="margin-top:0">Each email names problems that are common in that industry, plus what's current this year (a fresh search per industry every 30 days), and asks what else eats their time. Problems that aren't on our lists yet show up here, from email replies and requests on your site.</p>
      ${fresh.map((r) => `<div class="prob"><div><span class="pill">${esc(r.industry)}</span> <b>${esc(r.problem)}</b>
          ${r.detail ? `<div class="small" style="margin-top:4px">“${esc(r.detail)}”</div>` : ""}
          <div class="small muted">${from(r)} · ${fmt(r.created_at)}</div></div>
        <div class="prob-btns"><button class="small" data-prob="${r.id}" data-to="known">Use in emails</button><button class="ghost small" data-prob="${r.id}" data-to="dismissed">Not useful</button></div></div>`).join("")
        || `<p class="small muted">Nothing new yet. New problems appear here after people reply or send a request.</p>`}
      <details style="margin-top:12px"><summary class="small"><b>Added to emails (${known.length})</b></summary>
        ${known.map((r) => `<div class="small" style="margin-top:6px"><span class="pill">${esc(r.industry)}</span> ${esc(r.problem)} <a href="#" class="small" data-prob="${r.id}" data-to="dismissed">remove</a></div>`).join("") || `<p class="small muted">None yet.</p>`}
        <form id="prob-add" class="row" style="margin-top:10px;align-items:end">
          <label style="display:grid;gap:4px;flex:1"><span class="small muted">Industry</span><select name="industry">${INDUSTRIES.map(([n]) => `<option>${esc(n)}</option>`).join("")}</select></label>
          <label style="display:grid;gap:4px;flex:2"><span class="small muted">Add a problem you know about</span><input name="problem" placeholder="e.g. Tenants texting photos of repairs at night"></label>
          <button class="ghost">Add</button>
        </form></details>
      <details style="margin-top:8px"><summary class="small"><b>What's current in each industry (${news.length} of 20 looked up)</b></summary>
        ${news.map((n) => `<div style="margin-top:10px"><b class="small">${esc(n.industry)}</b> <span class="small muted">looked up ${fmt(n.made_at)}</span>
          <ul class="small" style="margin:4px 0 0;padding-left:18px">${(n.problems ?? []).map((c) => `<li>${esc(c.problem)}: <span class="muted">${esc(c.why_now)}</span>${/^https?:/.test(c.source) ? ` <a href="${esc(c.source)}" target="_blank" rel="noopener">source</a>` : ""}</li>`).join("") || `<li class="muted">Nothing found.</li>`}</ul></div>`).join("")
          || `<p class="small muted">Filled in as the autopilot writes emails for each industry.</p>`}
      </details>
    </div>`;
}

async function outreach() {
  const [{ data: ap, error: apErr }, { data: queue }, { data: runs }, { data: emails }] = await Promise.all([
    sb.from("autopilot").select("*").eq("id", 1).maybeSingle(),
    sb.from("outreach_queue").select("*, prospects(company_name, contact_email, industry)").eq("status", "queued").order("created_at").limit(100),
    sb.from("scout_runs").select("*").order("created_at", { ascending: false }).limit(8),
    sb.from("outreach_emails").select("*, prospects(company_name)").order("sent_at", { ascending: false }).limit(200),
  ]);
  const [{ data: heard, error: heardErr }, { data: news }] = await Promise.all([
    sb.from("industry_problems").select("*, prospects(company_name)").neq("status", "dismissed").order("created_at", { ascending: false }).limit(200),
    sb.from("industry_news").select("*").order("industry"),
  ]);
  if (apErr || !ap) {
    main.innerHTML = `<h1>Outreach</h1>${notice('To turn on the autopilot, run <b>update-8.sql</b> in Supabase → SQL Editor, then open this page again.')}`;
    return;
  }
  let st = { problems: [], sent_today: 0 };
  try { st = await api("autopilot"); } catch { /* server not updated yet */ }
  const next = INDUSTRIES[ap.next_index % INDUSTRIES.length][0];
  const r = ap.last_result ?? {};
  const canSend = !st.problems?.length;
  main.innerHTML = `<h1>Outreach</h1><div id="msg"></div>
    <div class="card auto">
      <div class="auto-head">
        <div><b style="font-size:20px">Autopilot</b> ${ap.enabled ? `<span class="pill subscribed">on</span>` : `<span class="pill expired">paused</span>`}
          <div class="small muted">Every 3 hours it moves to the next of your 20 industries, finds new companies and writes their first email. Nothing to select.</div></div>
        <label class="switch"><input type="checkbox" id="ap-on" ${ap.enabled ? "checked" : ""}><span></span></label>
      </div>
      <div class="stats" style="margin-top:14px">
        <div class="card"><span class="small muted">next industry</span><b style="font-size:18px;line-height:1.2">${esc(next)}</b></div>
        <div class="card"><span class="small muted">emails waiting</span><b>${(queue ?? []).length}</b></div>
        <div class="card"><span class="small muted">sent today</span><b>${st.sent_today ?? 0}<span class="small muted" style="font-size:14px"> / ${ap.daily_cap}</span></b></div>
      </div>
      <p class="small" style="margin:12px 0 0">${ap.last_run ? `<b>Last run</b> ${fmt(ap.last_run)}: ${r.error ? `<span class="err">${esc(niceErr(r.error))}</span>` : `${esc(r.industry ?? "")}: found ${r.found ?? 0} new compan${r.found === 1 ? "y" : "ies"}, wrote ${r.drafted ?? 0} email${r.drafted === 1 ? "" : "s"}, sent ${r.sent ?? 0}.`}
        ${r.scout_error ? `<br><span class="err">Search: ${esc(r.scout_error)}</span>` : ""}${r.draft_error ? `<br><span class="err">Writing: ${esc(niceErr(r.draft_error))}</span>` : ""}${r.send_error ? `<br><span class="err">Sending: ${esc(r.send_error)}</span>` : ""}${r.replies ? `<br>Found ${r.replies} new repl${r.replies === 1 ? "y" : "ies"} in your inbox. They won't get any more emails.${r.problems ? ` ${r.problems} new problem${r.problems === 1 ? "" : "s"} logged below.` : ""}` : ""}${r.inbox_error ? `<br><span class="err">${esc(r.inbox_error)}</span>` : ""}`
        : `<span class="muted">It hasn't run yet. The first run starts within 3 hours, or press Run now.</span>`}</p>
      <div class="right" style="margin-top:10px"><button class="ghost" id="ap-run">Run now</button></div>
    </div>

    <div class="card">
      <div class="auto-head">
        <div><b>Sending</b> ${ap.sending && canSend ? `<span class="pill subscribed">on</span>` : `<span class="pill expired">off</span>`}
          <div class="small muted">${canSend ? "When on, queued emails go out one at a time from your mailbox, up to your daily limit. Before each send it checks your inbox: anyone who wrote back, or tapped the opt-out link, is never emailed again. If the inbox can't be read, no follow-ups go out that time."
            : `Emails wait in the queue until a sender is set up. Missing: ${st.problems.map(esc).join(", ")}.`}</div></div>
        <label class="switch"><input type="checkbox" id="ap-send" ${ap.sending ? "checked" : ""} ${canSend ? "" : "disabled"}><span></span></label>
      </div>
      <form id="ap-form" class="row" style="margin-top:14px;align-items:end">
        <label style="display:grid;gap:4px;flex:2"><span class="small muted">Where to look</span><input name="location" value="${esc(ap.location)}" placeholder="e.g. Texas, or United States"></label>
        <label style="display:grid;gap:4px;flex:1"><span class="small muted">Emails per day (start with 10)</span><input name="daily_cap" type="number" min="0" max="200" value="${esc(ap.daily_cap)}"></label>
        <button class="ghost">Save</button>
      </form>
    </div>

    ${problemsCard(heard ?? [], news ?? [], heardErr)}

    <h2>Waiting to send (${(queue ?? []).length})</h2>
    ${(queue ?? []).map((q) => `<div class="card" style="padding:14px 18px"><div class="row" style="justify-content:space-between;align-items:center;gap:10px">
        <div style="flex:3"><a href="#prospect/${q.prospect_id}"><b>${esc(q.prospects?.company_name ?? "")}</b></a> <span class="small muted">${esc(q.prospects?.contact_email ?? "")} · ${esc(q.prospects?.industry ?? "")}</span>
          <details><summary class="small">${esc(q.subject)}</summary><div class="small" style="white-space:pre-wrap;margin-top:8px">${esc(q.body)}</div></details></div>
        <button class="ghost small" data-skip="${q.id}" style="flex:0 0 auto">Don't send</button></div></div>`).join("") || `<p class="muted small">Nothing waiting. New emails appear here after each run.</p>`}

    <h2>Recent searches</h2>
    <table><thead><tr><th>When</th><th>Industry</th><th>Looked at</th><th>New companies</th></tr></thead><tbody>
    ${(runs ?? []).map((x) => `<tr><td class="small">${fmt(x.created_at)}</td><td>${esc(x.industry)}</td><td>${x.found}</td><td>${x.added}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No searches yet.</td></tr>`}</tbody></table>

    <h2>Sent emails</h2>
    <table><thead><tr><th>Sent</th><th>Company</th><th>Type</th><th>Subject</th><th>Status</th></tr></thead><tbody>
    ${(emails ?? []).map((m) => `<tr>
      <td class="small" style="white-space:nowrap">${fmt(m.sent_at)}</td>
      <td><a href="#prospect/${m.prospect_id}">${esc(m.prospects?.company_name ?? "—")}</a></td>
      <td class="small">${m.step ? `Follow-up ${m.step}` : "First"}</td>
      <td><details><summary>${esc(m.subject)}</summary><div class="small" style="white-space:pre-wrap;margin-top:8px">${esc(m.body)}</div></details>${m.error ? `<div class="err small">${esc(m.error)}</div>` : ""}</td>
      <td>${pill(m.status)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">No emails sent yet.</td></tr>`}</tbody></table>`;

  const save = async (vals) => { const { error } = await sb.from("autopilot").update(vals).eq("id", 1); if (error) alert(error.message); await outreach(); };
  $("#ap-on").onchange = (e) => save({ enabled: e.target.checked });
  $("#ap-send").onchange = (e) => {
    if (e.target.checked && !confirm(`Start sending real emails, up to ${ap.daily_cap} a day? You can turn it off any time.`)) { e.target.checked = false; return; }
    save({ sending: e.target.checked });
  };
  $("#ap-form").onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); save({ location: f.location.trim() || "United States", daily_cap: Math.min(200, Math.max(0, Number(f.daily_cap) || 0)) }); };
  document.querySelectorAll("[data-prob]").forEach((b) => (b.onclick = async () => {
    const { error } = await sb.from("industry_problems").update({ status: b.dataset.to }).eq("id", b.dataset.prob);
    if (error) return alert(error.message);
    await outreach();
  }));
  const addP = $("#prob-add");
  if (addP) addP.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(addP));
    if (!f.problem.trim()) return;
    const { error } = await sb.from("industry_problems").insert({ industry: f.industry, problem: f.problem.trim(), source: "manual", status: "known" });
    if (error) return alert(error.message);
    await outreach();
  };
  document.querySelectorAll("[data-skip]").forEach((b) => (b.onclick = async () => {
    await sb.from("outreach_queue").update({ status: "skipped" }).eq("id", b.dataset.skip);
    b.closest(".card").remove();
  }));
  $("#ap-run").onclick = (e) => busy(e.target, "Running… (about a minute)", async () => {
    const before = ap.last_run;
    await api("autopilot_run");
    for (let i = 0; i < 30; i++) {
      await new Promise((res) => setTimeout(res, 5000));
      const { data } = await sb.from("autopilot").select("last_run").eq("id", 1).maybeSingle();
      if (data?.last_run && data.last_run !== before) break;
    }
    await outreach();
  }, $("#msg"));
}

async function chats() {
  const { data, error } = await sb.from("chats").select("id, summary, transcript, pricing, created_at, completed_at, prospects(company_name, contact_email), quotes(status, created_at)")
    .order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  main.innerHTML = `<h1>Requests</h1>
    <p class="muted small">Every chat from a customer or visitor. "Sent" means they pressed Send request and a build brief is ready.</p>
    ${(data ?? []).map((c) => {
      const preview = c.summary || (c.transcript ?? []).find((t) => t.role === "user")?.content || "";
      return `<a class="card" href="#chat/${c.id}" style="display:block;color:inherit">
        <b>${esc(c.prospects?.company_name ?? "Unknown")}</b> ${c.completed_at ? pill("sent") : `<span class="pill trial">in progress</span>`}
        ${(c.quotes ?? []).length ? quotePill([...c.quotes].sort((a, b) => b.created_at.localeCompare(a.created_at))[0].status).replace("waiting for answer", "quote sent") : ""}
        ${(c.transcript ?? []).some((t) => t.role === "error") ? `<span class="pill failed" style="background:#fee4e4;color:#dc2626">AI error</span>` : ""}
        ${c.pricing ? `<span class="pill" style="background:#efe7ff;color:#6d28d9">$${c.pricing.suggested}/mo</span>` : ""}
        <span class="small muted">${esc(c.prospects?.contact_email)} · ${new Date(c.completed_at || c.created_at).toLocaleString()}</span>
        <p class="small muted" style="white-space:pre-wrap;margin:6px 0 0">${esc(preview.slice(0, 300))}</p></a>`;
    }).join("") || `<p class="muted">No requests yet.</p>`}`;
}

// ---------- pricing calculator (runs in the browser, no keys needed) ----------
// Price = the larger of (a) what it costs you to build, run and look after the tool,
// and (b) a fair share (about a quarter) of the money it saves the client each month.
const PRICE_DEFAULTS = { buildHours: 10, yourRate: 75, savedHours: 20, theirRate: 25, users: 1, complexity: "medium", runCost: 5, reusable: "no" };
function priceCalc(i) {
  const n = (k) => Math.max(0, Number(i[k]) || 0);
  const maintHours = { simple: 0.5, medium: 1, complex: 2 }[i.complexity] ?? 1;
  const value = n("savedHours") * n("theirRate") * Math.max(1, n("users"));     // client's monthly savings
  const recoverMonths = i.reusable === "yes" ? 36 : 12;                          // reusable tools pay back over more clients
  const floor = n("runCost") * 1.5 + maintHours * n("yourRate") + (n("buildHours") * n("yourRate")) / recoverMonths;
  const round = (x) => (x < 20 ? Math.ceil(x) : Math.ceil((x + 1) / 5) * 5 - 1); // rounds up to e.g. 149, 249
  const low = round(Math.max(floor, value * 0.15));
  const mid = round(Math.max(floor * 1.1, value * 0.25));
  const high = round(Math.max(floor * 1.25, value * 0.35));
  return { value: Math.round(value), floor: Math.round(floor), low, mid, high, keeps: Math.round(value - mid), payback: n("buildHours") * n("yourRate") / Math.max(1, mid - n("runCost") - maintHours * n("yourRate")) };
}

// The "Help me explain" answers the customer ticked are saved as text in their first message.
function formAnswers(c) {
  const t = (c.transcript ?? []).find((x) => x.role === "user" && /From the request form:/.test(x.content || ""));
  const a = {};
  if (t) for (const line of t.content.split("\n")) { const m = line.match(/^•\s*([^:]+):\s*(.+)$/); if (m) a[m[1].trim()] = m[2].trim(); }
  return { industry: a["Industry"], tasks: (a["Tasks they want help with"] || "").split(", ").filter((x) => x && x !== "Something else"),
    often: a["How often does this happen"], hours: a["Time your team spends on it each week"], people: a["How many people do this work"],
    channels: a["Information comes in by"], software: a["Software they use"], done: a["Done looks like"] };
}
const WEEKLY_HOURS = { "Under 2 hours": 1, "2–5 hours": 3.5, "5–10 hours": 7.5, "10–20 hours": 15, "20+ hours": 25 };
const PEOPLE_N = { "1": 1, "2–3": 3, "4–10": 7, "More than 10": 12 };
const RUN_COST = { "A few times a week": 5, "Daily": 5, "Dozens a day": 10, "Hundreds a day": 20 };
// Customer's answers → calculator numbers. Assumes the tool takes over about 3/4 of the time they spend today.
function answersToInputs(ans) {
  const out = {}, users = PEOPLE_N[ans.people], weekly = WEEKLY_HOURS[ans.hours];
  if (users) out.users = users;
  if (weekly) out.savedHours = Math.max(1, Math.round((weekly * 4.33 * 0.75) / (users || 1)));
  if (RUN_COST[ans.often]) out.runCost = RUN_COST[ans.often];
  return out;
}
const goodRec = (r) => (r && !r.error && r.tool_name ? r : null);
// A plain starting name and description, used until Gemini answers.
function starterQuote(c, ans) {
  const co = c.prospects?.company_name || "your team";
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  if (!ans.tasks.length) {
    const brief = (c.summary || "").replace(/^\s*(Problem|Request|Summary):\s*/i, "").trim();
    return { title: "Custom automation tool", description: brief ? cap(brief).slice(0, 400) : `A custom tool for ${co} that takes over work your team does by hand today.` };
  }
  let d = `A custom tool for ${co} that takes over ${ans.tasks.map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join(" and ")}`;
  if (ans.channels) d += `, handling what comes in by ${ans.channels.toLowerCase()}`;
  if (ans.software) d += `, and putting it into ${ans.software.toLowerCase()}`;
  d += ".";
  if (ans.done) d += ` Goal: ${cap(ans.done.replace(/\.$/, ""))}.`;
  return { title: cap(ans.tasks[0].replace(/ by hand$/i, "")).slice(0, 70), description: d };
}

function pricingPanel(chat, seed = {}) {
  const v = { ...PRICE_DEFAULTS, ...seed, ...(chat.pricing?.inputs ?? {}) };
  const num = (k, label, step = 1) => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><input type="number" min="0" step="${step}" name="${k}" value="${esc(v[k])}"></label>`;
  const sel = (k, label, opts) => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><select name="${k}">${opts.map(([val, t]) => `<option value="${val}" ${String(v[k]) === val ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;
  return `<form id="pricing" class="card">
    <p class="small muted" style="margin-top:0" id="price-from"></p>
    <div style="display:grid;gap:12px;align-items:end;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
      ${num("buildHours", "Your hours to build it")}${num("yourRate", "Your hourly rate ($)")}
      ${num("savedHours", "Hours saved per person, per month")}${num("theirRate", "Their hourly cost of that work ($)")}
      ${num("users", "People at the company using it")}${num("runCost", "Running cost per month ($)")}
      ${sel("complexity", "Upkeep", [["simple", "Simple: rarely needs changes"], ["medium", "Medium: occasional fixes"], ["complex", "Complex: regular attention"]])}
      ${sel("reusable", "Reusable for other clients?", [["no", "No, custom for them"], ["yes", "Yes, reusable"]])}
    </div>
    <div id="price-out" style="margin-top:18px"></div>
    <div class="right" style="margin-top:12px"><span class="small muted" id="price-saved">${chat.pricing ? `Saved ${fmt(chat.pricing.saved_at)}` : ""}</span><button type="submit">Save price to this request</button></div>
  </form>`;
}

function wirePricing(chatId, onPrice = () => {}) {
  const form = $("#pricing"), out = $("#price-out");
  const update = () => {
    const r = priceCalc(Object.fromEntries(new FormData(form)));
    out.innerHTML = `<div class="stats">
        <div class="card"><span class="small muted">suggested</span><b>$${r.mid}</b><span class="small muted">per month</span></div>
        <div class="card"><span class="small muted">range</span><b style="font-size:28px">$${r.low}–$${r.high}</b><span class="small muted">per month</span></div>
        <div class="card"><span class="small muted">saves them</span><b style="font-size:28px">$${r.value.toLocaleString()}</b><span class="small muted">per month</span></div>
      </div>
      <p class="small" style="margin:14px 0 0">Your break-even is about <b>$${r.floor}/month</b> (running cost, upkeep, and earning back your build time).
      At $${r.mid}/month the client still keeps about <b>$${r.keeps.toLocaleString()}/month</b> of savings${r.payback > 0 && isFinite(r.payback) ? `, and your build time is paid back in about <b>${Math.ceil(r.payback)} month${Math.ceil(r.payback) === 1 ? "" : "s"}</b>` : ""}.
      ${r.value < r.floor ? `<br><span class="err">This tool saves them less than it costs you to run. Consider a simpler version, or making it reusable for other clients.</span>` : ""}</p>`;
    return r;
  };
  form.oninput = (e) => { e.target.dataset.typed = 1; onPrice(update(), "the calculator"); };
  form.fill = (vals) => { for (const [k, v] of Object.entries(vals)) { const el = form.elements[k]; if (el && !el.dataset.typed && v != null && v !== "") el.value = v; } return update(); };
  update();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const inputs = Object.fromEntries(new FormData(form)), r = update();
    const pricing = { inputs, suggested: r.mid, low: r.low, high: r.high, saved_at: new Date().toISOString() };
    const { error } = await sb.from("chats").update({ pricing }).eq("id", chatId);
    $("#price-saved").textContent = error ? error.message : "Saved just now";
  };
}

const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString(); };
const hrs = (min) => { const h = min / 60; return h < 1 ? `${Math.round(min)} min` : `${h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)} hour${h === 1 ? "" : "s"}`; };

// Customer's view of where each request stands.
const STEPS = ["Received", "Quoted", "Building", "Ready"];
function trackerHTML(reqs, quotes) {
  if (!reqs.length) return "";
  return `<h2>Your requests</h2>${reqs.map((r, i) => {
    const qs = quotes.filter((q) => q.chat_id === r.id);
    const declined = qs.length && qs.every((q) => q.status === "declined");
    const at = r.ready_at ? 3 : qs.some((q) => q.status === "accepted") ? 2 : qs.some((q) => q.status === "sent") ? 1 : 0;
    const title = qs[0]?.title ?? `Request ${reqs.length - i}`;
    const note = declined ? "You declined the quote. Message us if you'd like changes."
      : ["We have your request and are working out the best tool and price.", "Your quote is ready. Check it above.", "You accepted. We're building and setting up your tool.", "Your tool is ready. Open it below."][at];
    return `<div class="card track"><div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:baseline"><b>${esc(title)}</b><span class="small muted">sent ${fmt(r.completed_at)}</span></div>
      <ol>${STEPS.map((s, n) => `<li class="${n < at ? "done" : n === at && !declined ? "now" : ""}"><span>${n < at ? "✓" : n + 1}</span>${s}</li>`).join("")}</ol>
      <p class="small muted" style="margin:0">${note}</p></div>`;
  }).join("")}`;
}

// Turns raw Gemini errors into one plain sentence.
function niceErr(msg = "") {
  if (/503|429|high demand|UNAVAILABLE|overloaded|busy|RESOURCE_EXHAUSTED|free limit/i.test(msg)) return "Gemini was busy (that's on Google's side, not your setup). Tap Regenerate in a few minutes.";
  const m = msg.match(/"message":\s*"([^"]+)"/);
  return m ? m[1] : msg.replace(/^Gemini didn't answer:\s*/, "");
}

// ---------- AI recommendation (made by Gemini when the customer presses Send) ----------
function recPanel(r) {
  if (!r) return `<p class="small muted" style="margin:0">No recommendation yet. It is made automatically when the customer presses Send request, or press the button.</p>`;
  if (r.error) return `<p class="err" style="margin:0 0 6px">${esc(niceErr(r.error))}</p><p class="small muted" style="margin:0">${r.made_at ? `That was at ${fmt(r.made_at)}. ` : ""}You don't have to wait: the calculator below already has a price from the customer's answers, and step 3 is filled in from it.</p>`;
  const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString()}`;
  const li = (a) => (a ?? []).map((x) => `<li>${esc(x)}</li>`).join("");
  const sec = (t, a, ol) => (a ?? []).length ? `<p class="small" style="margin-bottom:4px"><b>${t}</b></p><${ol ? "ol" : "ul"} class="small" style="margin-top:0">${li(a)}</${ol ? "ol" : "ul"}>` : "";
  const concept = r.new_version ? `<div class="concept">
      ${sec("How they do it now", r.current_steps, true)}
      <p class="small" style="margin-bottom:4px"><b>Their 2.0 version</b></p><p class="small" style="margin-top:0">${esc(r.new_version)}</p>
      ${sec("Runs by itself when", r.runs_by_itself)}${sec("A person still approves", r.person_approves)}${sec("Connects to", r.connections)}
      ${(r.partner_software ?? []).length ? `<p class="small" style="margin-bottom:4px"><b>Outside software that would plug in well</b></p><ul class="small" style="margin-top:0">${r.partner_software.map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.why)}</li>`).join("")}</ul>` : ""}
    </div>` : "";
  return `<h3 style="margin:0 0 6px">${esc(r.tool_name)}</h3><p style="margin:0 0 14px">${esc(r.what_it_does)}</p>${concept}
    <div class="stats">
      <div class="card"><span class="small muted">build time with AI</span><b>${esc(r.build_hours)} h</b><span class="small muted">at ${usd(r.hourly_rate)}/h</span></div>
      <div class="card"><span class="small muted">suggested price</span><b>${usd(r.monthly_price)}</b><span class="small muted">per month</span></div>
      <div class="card"><span class="small muted">range</span><b style="font-size:28px">${usd(r.price_low)}–${usd(r.price_high)}</b><span class="small muted">per month</span></div>
      <div class="card"><span class="small muted">setup fee</span><b style="font-size:28px">${usd(r.setup_price)}</b><span class="small muted">one time</span></div>
    </div>
    <p class="small"><b>Why this price:</b> ${esc(r.price_reasoning)}</p>
    <p class="small"><b>Why these hours:</b> ${esc(r.hours_reasoning)}</p>
    <p class="small"><b>Reuse:</b> ${esc(r.reuse)}</p>
    <p class="small" style="margin-bottom:4px"><b>How to build it</b></p><ol class="small" style="margin-top:0">${li(r.build_steps)}</ol>
    ${(r.risks ?? []).length ? `<p class="small" style="margin-bottom:4px"><b>Watch out for</b></p><ul class="small" style="margin-top:0">${li(r.risks)}</ul>` : ""}
    ${(r.questions ?? []).length ? `<p class="small" style="margin-bottom:4px"><b>Ask the client first</b></p><ul class="small" style="margin-top:0">${li(r.questions)}</ul>` : ""}
    ${r.build_prompt ? `<div class="row" style="justify-content:space-between;align-items:center;margin:16px 0 6px"><b>Build prompt</b><button type="button" class="ghost small" data-copy>Copy prompt</button></div>
      <pre data-prompt style="white-space:pre-wrap;max-height:320px;overflow:auto;background:var(--soft);border:1px solid var(--line);border-radius:12px;padding:12px;font-size:13px;margin:0">${esc(r.build_prompt)}</pre>` : ""}`;
}

function wireRec(chatId, onRec = () => {}, prev = null) {
  const btn = $("#rec-go"), rate = $("#rec-rate");
  $("#rec").onclick = async (e) => {
    if (!e.target.matches("[data-copy]")) return;
    await navigator.clipboard.writeText($("[data-prompt]", $("#rec")).textContent);
    e.target.textContent = "Copied!"; setTimeout(() => (e.target.textContent = "Copy prompt"), 1500);
  };
  rate.value = localStorage.getItem("a2mate-rate") || rate.value;
  btn.onclick = async () => {
    localStorage.setItem("a2mate-rate", rate.value);
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Asking Gemini…";
    let r;
    try { r = await api("recommend", { chatId, rate: Number(rate.value) || undefined }); } catch (e) { r = { error: e.message }; }
    if (goodRec(r)) {
      prev = r;
      $("#rec").innerHTML = recPanel(r);
      $("#rec-when").textContent = "Made just now";
      btn.textContent = "Regenerate";
      onRec(r);
    } else if (prev) {
      // Gemini failed this time: keep the earlier suggestion (and put it back in the database).
      await sb.from("chats").update({ recommendation: prev }).eq("id", chatId);
      $("#rec").innerHTML = `<p class="err small" style="margin:0 0 12px">${esc(niceErr(r.error))} Showing the earlier suggestion.</p>` + recPanel(prev);
      btn.textContent = label;
    } else {
      $("#rec").innerHTML = recPanel({ ...r, made_at: new Date().toISOString() });
      $("#rec-when").textContent = "";
      btn.textContent = label;
    }
    btn.disabled = false;
  };
}

(() => {
  const st = document.createElement("style");
  st.textContent = `.track ol{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;list-style:none;padding:0;margin:14px 0 10px;counter-reset:none}
  .track li{display:flex;flex-direction:column;align-items:center;gap:6px;font-size:13px;font-weight:700;color:#8b90a8;position:relative}
  .track li span{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:#eef0f6;color:#8b90a8;font-size:13px;z-index:1}
  .track li:not(:first-child)::before{content:"";position:absolute;top:15px;right:50%;width:100%;height:3px;background:#eef0f6}
  .track li.done,.track li.now{color:var(--ink,#151937)}
  .track li.done span{background:var(--grad);color:#fff}.track li.done::before,.track li.now::before{background:linear-gradient(90deg,#2eedee,#8d3ce4)!important}
  .track li.now span{background:#151937;color:#fff;box-shadow:0 0 0 4px rgba(53,168,247,.25)}
  .saved{display:flex;align-items:center;gap:16px}.saved b{font-size:34px;line-height:1}
  .answers dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0;font-size:14px}.answers dt{color:#6b7190;font-weight:600}.answers dd{margin:0}
  .pick{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .auto-head{display:flex;justify-content:space-between;align-items:center;gap:16px}
  .switch{position:relative;display:inline-block;width:56px;height:32px;flex:none}.switch input{opacity:0;width:0;height:0}
  .switch span{position:absolute;inset:0;border-radius:999px;background:#d7dbe7;transition:.2s;cursor:pointer}
  .switch span::before{content:"";position:absolute;width:24px;height:24px;left:4px;top:4px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.2);transition:.2s}
  .switch input:checked+span{background:linear-gradient(90deg,#2eedee,#8d3ce4)}.switch input:checked+span::before{transform:translateX(24px)}
  .switch input:disabled+span{opacity:.45;cursor:not-allowed}
  .explain{background:linear-gradient(135deg,rgba(46,237,238,.08),rgba(141,60,228,.08))}
  .center-card{text-align:center;padding:32px}
  .answers-dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0;font-size:14px}.answers-dl dt{color:#6b7190;font-weight:600}.answers-dl dd{margin:0}
  .legal{max-width:760px;margin:0 auto}.legal h2{margin-top:28px}.legal p,.legal li{line-height:1.6}
  .site-foot{text-align:center;padding:28px 16px 40px;font-size:13px;color:#6b7190}.site-foot a{margin:0 8px}
  .bar{height:10px;border-radius:99px;background:#eef0f6;margin-top:12px;overflow:hidden}.bar span{display:block;height:100%;background:linear-gradient(90deg,#2eedee,#8d3ce4)}
  a.launch-item{display:flex;gap:14px;align-items:center;color:inherit;margin-bottom:10px}.launch-item summary{display:flex;gap:14px;align-items:center;list-style:none;cursor:pointer}
  .guide-card{padding:26px}.g-text{font-size:17px;line-height:1.6;margin:14px 0}
  .g-open{display:block;text-align:center;padding:16px;border-radius:14px;background:var(--grad);color:#fff!important;font-weight:800;font-size:17px;margin:6px 0 14px;text-decoration:none}
  .g-copy{display:grid;grid-template-columns:110px 1fr auto;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:12px;margin-top:8px;background:#fff}
  .g-copy code{word-break:break-all;font-size:14px}
  .g-input{display:grid;gap:6px;margin-top:10px}
  .g-nav{display:flex;gap:10px;align-items:center;margin-top:22px;flex-wrap:wrap}
  .dots{display:flex;gap:6px;margin-top:8px}.dots span{width:26px;height:6px;border-radius:9px;background:#e3e6ef}.dots .past{background:#8d3ce4}.dots .now{background:linear-gradient(90deg,#2eedee,#8d3ce4)}.launch-item summary::-webkit-details-marker{display:none}
  details.launch-item{display:block}.launch-item .t{display:grid;gap:2px;justify-items:start}.launch-item .pill,#build .pill{width:max-content;flex:none}
  .fld{display:grid;gap:4px}.concept{background:var(--soft);border:1px solid var(--line);border-radius:14px;padding:4px 16px 8px;margin:0 0 16px}
  .prob{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line)}.prob:first-of-type{border-top:0}.prob .pill{width:max-content}.prob-btns{display:flex;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end}
  .launch-item .tick{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:50%;background:#eef0f6;color:#6b7190;font-weight:800}
  .launch-item.done .tick{background:var(--grad);color:#fff}.launch-item.done .t b{color:#6b7190}
  .launch-item.next{box-shadow:0 0 0 3px rgba(53,168,247,.45),var(--shadow-sm)}
  .launch-item .how ol{margin:12px 0 0;padding-left:20px}.launch-item .how li{margin:6px 0;line-height:1.55}
  .launch-next{display:flex;justify-content:space-between;align-items:center;color:inherit;background:linear-gradient(135deg,rgba(46,237,238,.1),rgba(141,60,228,.1))}
  .tabs{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0}
  .tabs button{background:#fff;color:var(--ink,#151937);border:1px solid var(--line);box-shadow:var(--shadow-sm)}
  .tabs button.on{background:var(--grad);color:#fff;border-color:transparent}
  .todo a.card{display:flex;justify-content:space-between;align-items:center;gap:12px;color:inherit;margin-bottom:10px}
  .mid{text-align:center}
  .offer{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}
  .offer .card{display:grid;gap:8px;margin:0}
  .hero-art{display:block;width:100%;max-width:640px;height:auto;margin:44px auto 0}
  .ico-tile{display:grid;place-items:center;width:48px;height:48px;border-radius:14px;background:#151937}
  .ind-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));max-width:1000px;margin:0 auto}
  .ind{display:flex;align-items:center;gap:12px;padding:12px 14px;background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow-sm);font-size:14px;font-weight:600}
  .ind .ico{flex:none;padding:7px;width:38px;height:38px;border-radius:11px;background:#151937}
  details.card summary{cursor:pointer}`;
  document.head.append(st);
})();

// ---------- quotes (invoice-style offer the customer can accept) ----------
(() => {
  const st = document.createElement("style");
  st.textContent = `.invoice{background:#fff;border:1px solid var(--line);border-radius:18px;padding:22px;box-shadow:var(--shadow-sm);margin-bottom:16px}
  .invoice .head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:2px solid var(--line);padding-bottom:12px;margin-bottom:12px}
  .invoice .head img{height:40px}
  .invoice table{width:100%;border-collapse:collapse;box-shadow:none;margin:8px 0}
  .invoice td{padding:8px 4px;border-bottom:1px solid var(--line)}
  .invoice td:last-child{text-align:right;white-space:nowrap;font-weight:700}
  .invoice .total td{border-bottom:0;font-size:18px}`;
  document.head.append(st);
})();
const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const QUOTE_PILL = { sent: "background:#e0f2fe;color:#0369a1", accepted: "background:#d9fbe9;color:#059669", declined: "background:#fee4e4;color:#dc2626" };
const quotePill = (st) => `<span class="pill" style="${QUOTE_PILL[st] ?? ""}">${st === "sent" ? "waiting for answer" : esc(st)}</span>`;

function invoiceHTML(q, company) {
  return `<div class="invoice">
    <div class="head"><div><img src="logo.png" alt="Ä2mate"><div class="small muted" style="margin-top:6px">Quote #${esc(q.number)} · ${fmt(q.created_at)}</div></div>
      <div style="text-align:right"><div class="small muted">Prepared for</div><b>${esc(company)}</b><div style="margin-top:6px">${quotePill(q.status)}</div></div></div>
    <h3 style="margin:0 0 4px">${esc(q.title)}</h3>
    ${q.description ? `<p class="small" style="margin:0 0 8px;white-space:pre-wrap">${esc(q.description)}</p>` : ""}
    <table>
      ${Number(q.setup_price) ? `<tr><td>One-time setup</td><td>${money(q.setup_price)}</td></tr>` : ""}
      <tr><td>Monthly subscription</td><td>${money(q.monthly_price)} / month</td></tr>
      ${q.trial_days ? `<tr><td>Free trial before billing starts</td><td>${esc(q.trial_days)} days</td></tr>` : ""}
      <tr class="total"><td>Due today</td><td>$0</td></tr>
    </table>
    ${q.notes ? `<p class="small muted" style="white-space:pre-wrap;margin:8px 0 0">${esc(q.notes)}</p>` : ""}
    <p class="small muted" style="margin:10px 0 0">No payment is taken when you accept. We set up your tool, you try it free, and billing starts only after the trial.</p>
  </div>`;
}

function printQuote(q, company) {
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<!doctype html><html><head><title>Ä2mate quote #${esc(q.number)}</title><link rel="stylesheet" href="${new URL("styles.css", location.href)}">
    <style>body{padding:24px;background:#fff}.invoice{box-shadow:none}img{height:40px}</style></head><body>${invoiceHTML(q, company).replace('src="logo.png"', `src="${new URL("logo.png", location.href)}"`)}
    <script>setTimeout(() => print(), 400)<\/script></body></html>`);
  w.document.close();
}

// Founder: the "Send quote" form on a request, filled in from Gemini's recommendation or the calculator.
function quotePanel(c, quotes, start = {}) {
  const r = { tool_name: start.title, what_it_does: start.description, setup_price: start.setup_price, ...(goodRec(c.recommendation) ?? {}) };
  const monthly = c.pricing?.suggested ?? r.monthly_price ?? start.monthly_price ?? "";
  const field = (n, label, v, type = "text") => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><input name="${n}" type="${type}" ${type === "number" ? 'min="0" step="1"' : ""} value="${esc(v)}" ${n === "title" || n === "monthly_price" ? "required" : ""}></label>`;
  return `${quotes.map((q) => `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><b>Quote #${esc(q.number)}</b> · ${esc(q.title)} · ${money(q.setup_price)} setup + ${money(q.monthly_price)}/mo</div>
      <div>${quotePill(q.status)} <span class="small muted">${fmt(q.responded_at || q.created_at)}</span></div></div>`).join("")}
    <form id="quote" class="card" style="display:grid;gap:12px">
      <p class="small muted" style="margin:0">Check it, change anything, then send. The customer sees it in their account with an alert, and can accept or decline. <span id="q-src"></span></p>
      <div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
        ${field("title", "Tool name", r.tool_name ?? "")}${field("setup_price", "One-time setup ($)", r.setup_price ?? 0, "number")}
        ${field("monthly_price", "Monthly price ($)", monthly, "number")}${field("trial_days", "Free trial (days)", 14, "number")}
      </div>
      <label style="display:grid;gap:4px"><span class="small muted">What it does (shown to the customer)</span><textarea name="description">${esc(r.what_it_does ?? "")}</textarea></label>
      <label style="display:grid;gap:4px"><span class="small muted">Note to the customer (optional)</span><input name="notes" placeholder="e.g. Includes setup on your shared inbox and one round of changes."></label>
      <div class="err small"></div><div class="right"><button type="submit">Send quote to customer</button></div>
    </form>`;
}

function wireQuote(c) {
  const form = $("#quote");
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    busy($("[type=submit]", form), "Sending…", async () => {
      const { data: q, error } = await sb.from("quotes").insert({
        prospect_id: c.prospect_id, chat_id: c.id, title: f.title.trim(), description: f.description.trim() || null, notes: f.notes.trim() || null,
        setup_price: Number(f.setup_price) || 0, monthly_price: Number(f.monthly_price) || 0, trial_days: Number(f.trial_days) || 0,
      }).select().single();
      if (error) throw error;
      await sb.from("messages").insert({ prospect_id: c.prospect_id, sender: "founder", sender_id: founderUser?.id,
        body: `📄 I've sent you quote #${q.number} for "${q.title}": ${money(q.setup_price)} setup + ${money(q.monthly_price)}/month, with a ${q.trial_days}-day free trial. Open "My tools" to review it and accept or decline.` });
      chatDetail(c.id);
    }, $(".err", form));
  };
}

// Marks a request ready: the customer's tracker moves to "Ready" and they get a message.
async function markReady(c, name) {
  const { error } = await sb.from("chats").update({ ready_at: new Date().toISOString() }).eq("id", c.id);
  if (error) throw new Error(/ready_at/.test(error.message) ? "Run update-7.sql in Supabase first." : error.message);
  await sb.from("messages").insert({ prospect_id: c.prospect_id, sender: "founder", sender_id: founderUser?.id,
    body: `🎉 "${name}" is ready, and your free trial has started. Open My tools to use it. The tutorial shows the first time you open it.` });
}

const customSlug = (chatId) => `custom-${chatId.replace(/-/g, "").slice(0, 10)}`;
// Step 4: you build their 2.0 software yourself (any way you like), then add it here.
// It shows in their account with an Open button, a tutorial and install steps; Ä2mate controls access.
async function buildPanel(c, quotes) {
  const el = $("#build"), q = quotes.find((x) => x.status === "accepted");
  const { data: tool } = await sb.from("tools").select("*").eq("chat_id", c.id).eq("kind", "app").maybeSingle(); // empty until update-9.sql is run
  await appPanel(el, { tool, prospectId: c.prospect_id, chat: c, start: { name: q?.title ?? goodRec(c.recommendation)?.tool_name ?? "", description: q?.description ?? goodRec(c.recommendation)?.new_version ?? "", trial_days: q?.trial_days ?? 14 }, done: () => chatDetail(c.id) });
}

const openLink = (slug) => `${location.origin}${location.pathname.replace(/[^/]*$/, "")}app.html#open/${slug}`;
const JOB_EVERY = [["", "No automatic job from Ä2mate"], ["15", "Every 15 minutes"], ["60", "Every hour"], ["360", "Every 6 hours"], ["1440", "Once a day"]];
async function appPanel(el, { tool, prospectId, chat, start = {}, done }) {
  let key = "", given = null;
  if (tool) {
    key = (await sb.from("app_keys").select("key").eq("tool_id", tool.id).maybeSingle()).data?.key ?? "";
    if (prospectId) given = (await sb.from("tool_access").select("*").eq("tool_id", tool.id).eq("prospect_id", prospectId).maybeSingle()).data;
  }
  const v = (k) => esc(tool?.[k] ?? start[k] ?? "");
  const fnUrl = `${SUPABASE_URL.replace(/\/$/, "")}/functions/v1/api`;
  el.innerHTML = `
    ${tool ? `<div class="card"><div class="row" style="justify-content:space-between;align-items:baseline"><h3 style="margin:0">${esc(tool.name)}</h3>${given ? `<span class="pill subscribed">in their account</span>` : `<span class="pill trial">not given yet</span>`}</div>
      ${given ? `<p class="small muted" style="margin:6px 0 0">${given.status === "trial" ? `Free trial until ${new Date(given.trial_ends_at).toLocaleDateString()}.` : `Status: ${esc(given.status)}.`}${tool.job_url ? ` Last automatic job: ${given.last_job_at ? `${fmt(given.last_job_at)}, ${esc(given.last_job_result ?? "")}` : "not run yet"}.` : ""}</p>
        <div class="right" style="margin-top:8px">${tool.job_url ? `<button class="ghost small" id="app-job">Run the job now</button>` : ""}${tool.app_url ? `<button class="ghost small" id="app-open">Open it as they would ↗</button>` : ""}</div><div class="small" id="app-job-out"></div>` : ""}
    </div>` : `<div class="card explain"><b>How delivery works.</b> You build their 2.0 software yourself and put it online. Then fill this in: it appears in their account with an <b>Open</b> button, your tutorial and steps to install it on their computer or phone. Ä2mate checks their trial or subscription every time it opens and before every automatic job.</div>`}
    <form id="app-form" class="card" style="display:grid;gap:12px">
      <label class="fld"><span class="small muted">Name the customer sees</span><input name="name" required value="${v("name")}"></label>
      <label class="fld"><span class="small muted">What it does (one or two sentences)</span><textarea name="description" style="min-height:60px">${v("description")}</textarea></label>
      <label class="fld"><span class="small muted">Your app's link (https://…). You can add it later if it's not online yet.</span><input name="app_url" type="url" placeholder="https://oakline.yourdomain.com" value="${v("app_url")}"></label>
      <label class="fld"><span class="small muted">Tutorial they see the first time they open it (plain text, steps on new lines)</span><textarea name="tutorial" style="min-height:110px" placeholder="1. Connect your inbox…">${v("tutorial")}</textarea></label>
      <label class="fld"><span class="small muted">Tutorial video link (optional)</span><input name="video_url" type="url" placeholder="https://…" value="${v("video_url")}"></label>
      <div class="row" style="gap:12px">
        <label class="fld" style="flex:2"><span class="small muted">Automatic job link (optional; Ä2mate calls it on a schedule)</span><input name="job_url" type="url" placeholder="https://…/job" value="${v("job_url")}"></label>
        <label class="fld" style="flex:1"><span class="small muted">How often</span><select name="job_every_min">${JOB_EVERY.map(([m, t]) => `<option value="${m}" ${String(tool?.job_every_min ?? "") === m ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="fld" style="flex:1"><span class="small muted">Free trial days</span><input name="trial_days" type="number" min="1" max="90" value="${v("trial_days") || 14}"></label>
      </div>
      <div class="right"><span class="err small"></span>
        ${tool ? `<button class="ghost">Save changes</button>` : ""}
        ${!given && prospectId ? `<button data-start="1">${tool ? "Give it to the customer" : "Add it and start their free trial"}</button>` : ""}</div>
    </form>
    ${tool ? `<details class="card" ${key && !given ? "open" : ""}><summary><b>Plug your app into Ä2mate</b> <span class="small muted">(for you or your AI coding assistant)</span></summary>
      <p class="small">Paste these into your app's <b>server</b> settings. Never put the key in a web page.</p>
      ${[["Ä2mate check URL", fnUrl], ["App key (secret)", key], ["Open link (for the installed icon)", openLink(tool.slug)]].map(([l, x]) => `<div class="g-copy"><span class="small muted">${l}</span><code>${esc(x)}</code><button type="button" class="ghost small" data-copy="${esc(x)}">Copy</button></div>`).join("")}
      <ol class="small" style="line-height:1.6">
        <li><b>When they open it:</b> your link gets <code>?a2m=PASS</code>. Your server POSTs <code>{"action":"app_check","token":"PASS"}</code> to the check URL with header <code>x-app-key: KEY</code>. Answer 200 with <code>ok: true</code> = let them in (you get <code>customer.id</code> and <code>customer.company</code>). Anything else = show "Open this from your Ä2mate account".</li>
        <li><b>Before every automatic job:</b> POST <code>{"action":"app_check","customer":"CUSTOMER_ID"}</code> the same way and skip the job unless <code>ok: true</code>.</li>
        <li><b>Jobs Ä2mate starts (optional):</b> your job link gets a POST with <code>{customer, company, access, config}</code> and header <code>x-a2mate-key: KEY</code>. Check the header matches. It's only called while their access is active.</li>
        <li><b>Installable:</b> add a web app manifest (name, icons, start_url) and a service worker, so they can install it on a computer or phone. When there's no valid session (like opening from the icon), send them to the Open link above. It checks access and sends them back with a fresh pass.</li>
        <li>Keep the important work and their data on your server. If access ends, keep their data 30 days and offer a download.</li>
      </ol>
      <pre class="small" style="white-space:pre-wrap;background:var(--soft);border:1px solid var(--line);border-radius:12px;padding:12px">// Node / Deno example (server side)
const r = await fetch(A2MATE_CHECK_URL, { method: "POST",
  headers: { "content-type": "application/json", "x-app-key": process.env.A2MATE_APP_KEY },
  body: JSON.stringify({ action: "app_check", token: passFromUrl }) });
const a = await r.json();
if (!r.ok || !a.ok) return showLocked(a.error ?? a.state);
startSession(a.customer.id, a.customer.company);</pre>
    </details>` : ""}`;
  el.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copied ✓"; setTimeout(() => (b.textContent = "Copy"), 1500); }));
  const form = $("#app-form", el);
  let startNow = false;
  form.querySelectorAll("button").forEach((b) => (b.onclick = () => (startNow = !!b.dataset.start)));
  form.onsubmit = (e) => {
    e.preventDefault();
    const btn = e.submitter ?? $("button", form), f = Object.fromEntries(new FormData(form));
    busy(btn, startNow ? "Starting their trial…" : "Saving…", async () => {
      await api("save_app", { ...f, toolId: tool?.id, prospectId, chatId: chat?.id, start: startNow });
      if (startNow && chat && !chat.ready_at) await markReady(chat, f.name);
      await done();
    }, $(".err", form));
  };
  const ob = $("#app-open", el);
  if (ob) ob.onclick = () => busy(ob, "Opening…", async () => { window.open((await api("open_app", { slug: tool.slug, prospectId })).url, "_blank", "noopener"); }, $("#app-job-out", el));
  const jb = $("#app-job", el);
  if (jb) jb.onclick = () => busy(jb, "Running…", async () => { const r = await api("run_job", { accessId: given.id }); $("#app-job-out", el).textContent = `Ran ${r.ran}, skipped ${r.skipped}.`; await done(); }, $("#app-job-out", el));
}

async function chatDetail(id) {
  const { data: c } = await sb.from("chats").select("*, prospects(*)").eq("id", id).maybeSingle();
  if (!c) return (main.innerHTML = notice("Chat not found."));
  const { data: quotes } = await sb.from("quotes").select("*").eq("chat_id", id).order("created_at");
  const p = c.prospects ?? {};
  const hasErr = (c.transcript ?? []).some((t) => t.role === "error");
  const nFiles = (c.files ?? []).length;
  const accepted = (quotes ?? []).some((q) => q.status === "accepted");
  // One flow: the customer's answers → calculator → quote. Gemini improves it when it answers.
  const ans = formAnswers(c), rec = goodRec(c.recommendation);
  const seed = { ...answersToInputs(ans), ...(rec ? { buildHours: rec.build_hours, yourRate: rec.hourly_rate } : {}) };
  const calc0 = priceCalc({ ...PRICE_DEFAULTS, ...seed, ...(c.pricing?.inputs ?? {}) });
  const start = { ...starterQuote(c, ans), monthly_price: calc0.mid, setup_price: 0 };
  const ansRows = [["Industry", ans.industry], ["Tasks", ans.tasks.join(", ")], ["How often", ans.often], ["Time each week", ans.hours], ["People", ans.people], ["Comes in by", ans.channels], ["Software", ans.software], ["Done looks like", ans.done]].filter(([, v]) => v);
  main.innerHTML = `<div class="row" style="justify-content:space-between;align-items:center"><p class="small" style="margin:0"><a href="#chats">← Requests</a></p><button class="ghost small" id="del-chat">Delete this request</button></div>
    <h1 style="margin-bottom:4px">${esc(p.company_name ?? "Request")}</h1>
    <p class="muted small" style="margin-top:0">${esc(p.contact_email)} ${p.website ? `· <a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : ""} · ${c.completed_at ? "sent " + fmt(c.completed_at) : "still chatting"}</p>
    <div class="tabs">
      <button type="button" data-tab="need">1. What they need</button>
      <button type="button" data-tab="price">2. Price</button>
      <button type="button" data-tab="quote">3. Send quote${(quotes ?? []).length ? " ✓" : ""}</button>
      ${accepted ? `<button type="button" data-tab="build">4. Deliver the software${c.ready_at ? " ✓" : ""}</button>` : ""}
    </div>
    <section data-pane="need">
      ${hasErr ? `<div class="notice" style="border-left-color:#dc2626">The assistant couldn't answer at one point in this chat: ${esc(niceErr((c.transcript.find((t) => t.role === "error") || {}).content))}</div>` : ""}
      ${ansRows.length ? `<div class="card answers"><p class="small muted" style="margin:0 0 8px">Their answers</p><dl>${ansRows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl></div>` : ""}
      <div class="card" style="white-space:pre-wrap">${esc(c.summary || "Not sent yet. The customer is still chatting and hasn't pressed Send request.")}</div>
      <details class="card"><summary><b>Full conversation</b> <span class="small muted">(${(c.transcript ?? []).filter((t) => t.role !== "error").length} messages)</span></summary>
        <div style="margin-top:10px">${(c.transcript ?? []).map((t) => t.role === "error"
          ? `<div class="bubble" style="background:#fee4e4;color:#b91c1c;border:1px solid #fca5a5">⚠ ${esc(niceErr(t.content))}</div>`
          : `<div class="bubble ${t.role}">${esc(t.content)}</div>`).join("")}</div></details>
      <details class="card"${nFiles ? " open" : ""}><summary><b>Files</b> <span class="small muted">(${nFiles})</span></summary>
        <div id="files" style="margin-top:10px">${nFiles ? "Loading…" : `<span class="muted small">No files attached.</span>`}</div></details>
      <div class="right"><button type="button" data-next="price">Next: price →</button></div>
    </section>
    <section data-pane="price" hidden>
      <div class="card"><p class="small muted" style="margin-top:0">Gemini's suggestion. Only you see this.</p><div id="rec">${recPanel(c.recommendation)}</div>
        <div class="right" style="margin-top:14px;gap:10px;align-items:center"><span class="small muted" id="rec-when">${rec?.made_at ? `Made ${fmt(rec.made_at)}` : ""}</span>
          <label class="small muted" style="display:flex;align-items:center;gap:6px">Your rate $<input id="rec-rate" type="number" min="1" value="${esc(c.recommendation?.hourly_rate ?? 75)}" style="width:80px">/h</label>
          <button id="rec-go">${c.recommendation ? "Regenerate" : "Get recommendation"}</button></div></div>
      <details class="card" id="calc"${rec ? "" : " open"}><summary><b>Price calculator</b> <span class="small muted">(works without Gemini)</span></summary><div style="margin-top:10px">${pricingPanel(c, seed)}</div></details>
      <div class="card pick"><span id="pick"></span><button type="button" data-next="quote">Next: send quote →</button></div>
    </section>
    <section data-pane="quote" hidden>
      ${c.prospect_id ? quotePanel(c, quotes ?? [], start) : `<p class="muted small">This request isn't linked to a company.</p>`}
      ${accepted ? `<div class="card pick"><span><b>They accepted.</b> Next, build their software and deliver it.</span><button type="button" data-next="build">Next: deliver the software →</button></div>`
        : `<p class="small muted">After they accept, step 4 appears: you add the software you built, and it shows in their account.</p>`}
    </section>
    <section data-pane="build" hidden>
      <div id="build"><p class="muted small">Loading…</p></div>
    </section>`;
  const show = (t) => {
    document.querySelectorAll("[data-pane]").forEach((x) => (x.hidden = x.dataset.pane !== t));
    document.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x.dataset.tab === t));
  };
  document.querySelectorAll("[data-tab]").forEach((x) => (x.onclick = () => show(x.dataset.tab)));
  document.querySelectorAll("[data-next]").forEach((x) => (x.onclick = () => { show(x.dataset.next); scrollTo({ top: 0, behavior: "smooth" }); }));
  show(accepted && !c.ready_at ? "build" : (quotes ?? []).length ? "quote" : "need");
  if (accepted) buildPanel(c, quotes ?? []);
  if ((quotes ?? []).some((q) => q.status === "accepted") && $("#quote")) {
    const d = document.createElement("details"); d.className = "card";
    d.innerHTML = `<summary><b>Send another quote</b> <span class="small muted">(only if something changed)</span></summary>`;
    const f = $("#quote"); f.replaceWith(d); f.classList.remove("card"); f.style.marginTop = "12px"; d.append(f);
  }

  $("#del-chat").onclick = (e) => {
    if (!confirm("Delete this request, its transcript and any attached files? This can't be undone.")) return;
    busy(e.target, "Deleting…", async () => { await api("delete_chat", { chatId: id }); location.hash = "#chats"; });
  };
  // What goes into the quote, and where it came from. Fields you typed in step 3 are never overwritten.
  const qf = $("#quote");
  if (qf) qf.addEventListener("input", (e) => (e.target.dataset.typed = 1));
  const pick = (vals, src) => {
    if (qf) for (const [k, v] of Object.entries(vals)) { const el = qf.elements[k]; if (el && !el.dataset.typed && v != null && v !== "") el.value = v; }
    const m = qf?.elements.monthly_price.value ?? vals.monthly_price, su = qf?.elements.setup_price.value ?? vals.setup_price ?? 0;
    $("#pick").innerHTML = `Going into the quote: <b>$${esc(m)}/month</b>${Number(su) ? ` + <b>$${esc(su)} setup</b>` : ""} <span class="small muted">(from ${src})</span>`;
    if ($("#q-src")) $("#q-src").textContent = `Filled in from ${src}${src === "Gemini" ? "" : " and the customer's answers"}.`;
  };
  $("#price-from").textContent = c.pricing ? "Your saved numbers. The price updates as you type."
    : ansRows.length ? `Filled in from the customer's answers${[ans.hours && ans.hours + " a week", ans.people && ans.people + " people", ans.often && ans.often.toLowerCase()].filter(Boolean).map((x) => ", " + x).join("")}${rec ? ", plus Gemini's build hours" : ""}. Change anything that looks off.`
    : "The customer skipped the quick questions, so these are starting guesses. Read step 1 and adjust.";
  wirePricing(id, (r) => pick({ monthly_price: r.mid }, "the calculator"));
  wireRec(id, (r) => {
    const r2 = $("#pricing").fill({ buildHours: r.build_hours, yourRate: r.hourly_rate });
    pick({ title: r.tool_name, description: r.what_it_does, monthly_price: r.monthly_price ?? r2.mid, setup_price: r.setup_price }, "Gemini");
  }, rec);
  if (c.prospect_id) wireQuote(c);
  pick({}, c.pricing ? "your saved calculator price" : rec ? "Gemini" : "the calculator");
  if ((c.files ?? []).length) {
    const items = await Promise.all(c.files.map(async (f) => {
      const { data } = await sb.storage.from("request-files").createSignedUrl(f.path, 3600);
      const url = data?.signedUrl ?? "#";
      return `<a href="${esc(url)}" target="_blank" rel="noopener" class="card" style="display:grid;gap:6px;margin:0;padding:12px;font-weight:600">
        ${f.type?.startsWith("image/") ? `<img src="${esc(url)}" alt="" style="width:100%;height:140px;object-fit:cover;border-radius:10px">` : `<span style="font-size:28px">📄</span>`}
        <span class="small" style="word-break:break-all">${esc(f.name)}</span><span class="small muted">${Math.ceil((f.size || 0) / 1024)} KB</span></a>`;
    }));
    $("#files").outerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px;margin-top:10px">${items.join("")}</div>`;
  }
}

async function tools() {
  const [{ data }, all] = await Promise.all([sb.from("tools").select("*, tool_access(status)").order("created_at", { ascending: false }), specs()]);
  const have = new Set((data ?? []).map((t) => t.slug));
  const unpublished = all.filter((s) => !have.has(s.slug));
  main.innerHTML = `<h1>Tools</h1>
    <table><thead><tr><th>Tool</th><th>Slug</th><th>In trial</th><th>Subscribed</th><th>Expired</th></tr></thead><tbody>
    ${(data ?? []).map((t) => {
      const n = (s) => t.tool_access.filter((a) => a.status === s).length;
      return `<tr><td><a href="#tool/${t.id}">${esc(t.name)}</a>${t.kind === "app" ? ` <span class="pill" style="background:#efe7ff;color:#6d28d9">your software</span>` : ""}<div class="small muted">${esc(t.description)}</div></td><td class="small">${esc(t.slug)}</td><td>${n("trial")}</td><td>${n("subscribed")}</td><td>${n("expired")}</td></tr>`;
    }).join("")}</tbody></table>
    <h2>Publish a tool</h2>
    ${unpublished.length ? `<form id="publish" class="card row">
        <select name="slug">${unpublished.map((s) => `<option value="${s.slug}">${esc(s.name)} (${s.slug})</option>`).join("")}</select>
        <input name="trial_days" type="number" value="14" min="1"><button>Publish</button></form>`
      : `<p class="muted small">Every tool in the Edge Function is published. Add a new one to the TOOLS list there.</p>`}
    <p class="small muted">Software you build for a customer is added from their request (step 4), and shows here too.</p>
    <div id="partners"></div>`;
  partnersSection($("#partners"));
  const form = $("#publish");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form)), s = all.find((x) => x.slug === f.slug);
    const { error } = await sb.from("tools").insert({ slug: s.slug, name: s.name, description: s.description, trial_days: Number(f.trial_days) || 14 });
    if (error) alert(error.message); else tools();
  };
}

// Partner software: outside products you recommend on your site, with your partner (commission) link.
// Only the ones you switch on show on the home page, under a clear note about commissions.
async function partnersSection(el) {
  const { data: rows, error } = await sb.from("partners").select("*").order("created_at");
  if (error) { el.innerHTML = `<h2>Partner software</h2><p class="small muted">Run <b>update-9.sql</b> again in Supabase to turn this on.</p>`; return; }
  el.innerHTML = `<h2>Partner software</h2>
    <p class="small muted" style="margin-top:0">Outside products that work well with what you build. Add your partner or referral link once you've joined their program. Switched-on ones show on your home page under "Works well with", with a note that you may earn a commission.</p>
    ${(rows ?? []).map((r) => `<div class="card prob"><div><b>${esc(r.name)}</b> <span class="small muted">${esc(r.category ?? "")}</span><div class="small">${esc(r.description ?? "")}</div>${r.url ? `<a class="small" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>` : `<span class="small muted">No partner link yet</span>`}</div>
      <div class="prob-btns"><label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-pon="${r.id}" ${r.active ? "checked" : ""} ${r.url ? "" : "disabled"}> On my site</label><button class="ghost small" data-pdel="${r.id}">Remove</button></div></div>`).join("") || `<p class="small muted">None yet.</p>`}
    <form id="p-add" class="card" style="display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
      <input name="name" placeholder="Name, e.g. Calendly" required><input name="category" placeholder="Category, e.g. Scheduling">
      <input name="url" type="url" placeholder="Your partner link (https://…)"><input name="description" placeholder="What it does, one line" style="grid-column:1/-1">
      <div class="right" style="grid-column:1/-1"><button class="ghost">Add partner</button></div></form>
    <div class="card"><div class="row" style="justify-content:space-between;align-items:center"><span class="small"><b>Ask Gemini</b> which outside software would plug in best, based on your 20 industries and recent requests.</span><button class="ghost" id="p-ask">Ask Gemini</button></div><div id="p-ideas"></div></div>`;
  const add = async (row) => { const { error } = await sb.from("partners").insert(row); if (error) return alert(error.message); partnersSection(el); };
  $("#p-add", el).onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); add({ name: f.name.trim(), category: f.category.trim(), url: f.url.trim() || null, description: f.description.trim() }); };
  el.querySelectorAll("[data-pon]").forEach((x) => (x.onchange = async () => { await sb.from("partners").update({ active: x.checked }).eq("id", x.dataset.pon); }));
  el.querySelectorAll("[data-pdel]").forEach((x) => (x.onclick = async () => { if (!confirm("Remove this partner?")) return; await sb.from("partners").delete().eq("id", x.dataset.pdel); partnersSection(el); }));
  $("#p-ask", el).onclick = (e) => busy(e.target, "Gemini is thinking…", async () => {
    const r = await api("partner_ideas");
    $("#p-ideas", el).innerHTML = (r.ideas ?? []).map((x, i) => `<div class="prob"><div><b>${esc(x.name)}</b> <span class="small muted">${esc(x.category)}</span><div class="small">${esc(x.why)}</div><div class="small muted">${esc((x.industries ?? []).join(", "))} · Check: ${esc(x.check)}</div></div><div class="prob-btns"><button class="ghost small" data-idea="${i}">Add</button></div></div>`).join("");
    $("#p-ideas", el).querySelectorAll("[data-idea]").forEach((b) => (b.onclick = () => { const x = r.ideas[b.dataset.idea]; add({ name: x.name, category: x.category, description: x.why.slice(0, 200) }); }));
  }, $("#p-ideas", el));
}

async function toolDetail(id, testProspect) {
  const { data: tool } = await sb.from("tools").select("*").eq("id", id).maybeSingle();
  if (!tool) return (main.innerHTML = notice("Tool not found."));
  const spec = tool.spec ? { ...tool.spec, slug: tool.slug, configFields: [] } : (await specs()).find((s) => s.slug === tool.slug);
  const { data: access } = await sb.from("tool_access").select("*, prospects(company_name, contact_email)").eq("tool_id", id);
  const { data: runs } = await sb.from("tool_runs").select("tool_access_id").gte("created_at", monthStart()).in("tool_access_id", (access ?? []).map((a) => a.id));
  const usesOf = (a) => (runs ?? []).filter((r) => r.tool_access_id === a.id).length;
  const has = new Set((access ?? []).map((a) => a.prospect_id));
  const { data: cands } = await sb.from("prospects").select("id, company_name, status").in("status", ["chat_started", "replied", "trial", "subscribed"]).order("company_name");
  main.innerHTML = `<h1>${esc(tool.name)}</h1>
    <p class="muted">${esc(tool.description)} · <code>${esc(tool.slug)}</code> · ${tool.trial_days}-day trial · price comes from each customer's accepted quote</p>
    ${tool.kind === "app" ? `<div id="app-edit"></div>` : ""}
    <h2>Start a trial</h2>
    <form id="grant" class="card row">
      <select name="prospectId" required>${(cands ?? []).filter((c) => !has.has(c.id)).map((c) => `<option value="${c.id}">${esc(c.company_name)} (${c.status})</option>`).join("")}</select>
      <input name="days" type="number" min="1" placeholder="${tool.trial_days} days"><button>Start trial + invite</button>
      <div class="err small" style="flex-basis:100%"></div>
    </form>
    <h2>Clients</h2>
    <table><thead><tr><th>Company</th><th>Status</th><th>Trial ends</th><th>Time saved</th><th>Client settings</th><th></th></tr></thead><tbody>
    ${(access ?? []).map((a) => `<tr>
      <td>${esc(a.prospects.company_name)}<div class="small muted">${esc(a.prospects.contact_email)}</div></td>
      <td>${pill(a.status)}</td>
      <td class="small">${a.status === "trial" ? `${daysLeft(a.trial_ends_at)} days left` : new Date(a.trial_ends_at).toLocaleDateString()}</td>
      <td class="small"><b>${usesOf(a)}</b> uses this month${a.minutes_per_run ? ` · about ${hrs(usesOf(a) * a.minutes_per_run)} saved` : ""}
        <form class="mins" data-id="${a.id}" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input name="m" type="number" min="0" max="1440" value="${esc(a.minutes_per_run ?? "")}" placeholder="min" style="width:70px"><span class="muted">min per use</span><button class="ghost small">Save</button></form></td>
      <td>${spec?.configFields?.length ? `<form class="cfg" data-id="${a.id}" style="display:grid;gap:6px">
          ${spec.configFields.map((f) => f.type === "textarea"
            ? `<textarea name="${f.name}" placeholder="${esc(f.label)}" style="min-height:60px">${esc(a.config?.[f.name])}</textarea>`
            : `<input name="${f.name}" placeholder="${esc(f.label)}" value="${esc(a.config?.[f.name])}">`).join("")}
          <button class="ghost small">Save</button></form>` : `<span class="muted small">none</span>`}</td>
      <td>${tool.kind === "app" ? `<span class="small">${tool.job_url ? `Last job: ${a.last_job_at ? `${fmt(a.last_job_at)}<br>${esc(a.last_job_result ?? "")}` : "not run yet"}` : ""}</span>` : `<a href="#tool/${id}/test/${a.prospect_id}">Test as client</a>`}</td></tr>`).join("")}</tbody></table>
    ${testProspect && spec ? `<h2>Test run</h2><div id="runner"></div>` : ""}`;

  $("#grant").onsubmit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    busy($("button", e.target), "Starting…", async () => { await api("grant", { toolId: id, ...f }); await toolDetail(id); }, $(".err", e.target));
  };
  document.querySelectorAll("form.cfg").forEach((form) => (form.onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.from("tool_access").update({ config: Object.fromEntries(new FormData(form)) }).eq("id", form.dataset.id);
    if (error) alert(error.message); else $("button", form).textContent = "Saved";
  }));
  document.querySelectorAll("form.mins").forEach((form) => (form.onsubmit = async (e) => {
    e.preventDefault();
    const v = form.m.value === "" ? null : Number(form.m.value);
    const { error } = await sb.from("tool_access").update({ minutes_per_run: v }).eq("id", form.dataset.id);
    if (error) alert(/minutes_per_run/.test(error.message) ? "Run update-7.sql in Supabase first." : error.message); else $("button", form).textContent = "Saved";
  }));
  if (testProspect && spec) ToolRunner($("#runner"), spec, testProspect);
  if (tool.kind === "app") appPanel($("#app-edit"), { tool, prospectId: null, done: () => toolDetail(id) });
}

// =====================================================================
// CLIENT APP (sign-in + my tools)
// =====================================================================
async function appPage() {
  const user = await me();
  if (!user) return loginView();
  if (user.role === "founder") return toDashboard();
  renderNav([["app.html#", "My tools"], ["app.html#messages", `Messages<span class="badge" data-unread></span>`], ["index.html#chat", "Request a tool"], ["app.html#profile", "Profile"]], user);
  // New customers create their profile (name + company) before anything else.
  // If you added their email already, the company is filled in for them.
  if (!user.prospect_id) return profileView(user, true);
  window.onhashchange = () => clientRoute(user);
  listenForMessages("client");
  clientRoute(user);
}

async function profileView(user, isNew) {
  let company = {};
  if (user.prospect_id) company = (await sb.from("prospects").select("*").eq("id", user.prospect_id).maybeSingle()).data ?? {};
  main.innerHTML = `<div class="card" style="max-width:620px;margin:0 auto">
    <h1>${isNew ? "Create your profile" : "Your profile"}</h1>
    ${isNew ? `<p class="muted">Tell us who you are and which company you're with. You'll only do this once.</p>` : ""}
    <form style="display:grid;gap:12px">
      <label style="display:grid;gap:4px"><span class="small muted">Your name (optional)</span><input name="full_name" value="${esc(user.full_name)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Email</span><input value="${esc(user.email)}" disabled style="background:var(--soft);color:var(--muted)"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Phone (optional)</span><input name="phone" type="tel" value="${esc(user.phone)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Company name</span><input name="company" required value="${esc(company.company_name)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Company website (optional)</span><input name="website" placeholder="https://…" value="${esc(company.website)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Industry (optional)</span><input name="industry" placeholder="e.g. dental clinic, logistics" value="${esc(company.industry)}"></label>
      <div><button type="submit">${isNew ? "Create profile" : "Save"}</button></div>
      <div class="err small"></div>
    </form>
    ${isNew ? "" : `<form id="pw" style="display:grid;gap:10px;margin-top:22px;border-top:1px solid var(--line);padding-top:18px">
      <b>Change password</b>
      <input type="password" name="p1" placeholder="New password (8+ characters)" minlength="8" autocomplete="new-password" required>
      <input type="password" name="p2" placeholder="Type it again" minlength="8" autocomplete="new-password" required>
      <div><button type="submit" class="ghost">Change password</button></div><div class="small" data-out></div></form>`}</div>`;
  const pw = $("#pw", main);
  if (pw) pw.onsubmit = (e) => {
    e.preventDefault();
    const out = $("[data-out]", pw);
    busy($("button", pw), "Saving…", async () => {
      if (pw.p1.value !== pw.p2.value) throw new Error("The two passwords don't match.");
      const { error } = await sb.auth.updateUser({ password: pw.p1.value });
      if (error) throw error;
      pw.reset(); out.className = "small"; out.textContent = "✓ Password changed.";
    }, out);
  };
  const form = $("form", main);
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    busy($("button", form), "Saving…", async () => {
      const { error } = await sb.rpc("save_profile", {
        p_full_name: f.full_name, p_phone: f.phone, p_company: f.company, p_website: f.website, p_industry: f.industry,
      });
      if (error) throw error;
      location.replace("app.html");
    }, $(".err", form));
  };
}

// Same rule as the server: 7 days to fix a failed payment, then locked; data kept 30 days after access ends.
function accessInfo(a) {
  const day = 86400000, now = Date.now();
  if (a.status === "subscribed") {
    if (!a.payment_failed_at) return { ok: true, state: "subscribed" };
    const due = new Date(a.payment_failed_at).getTime() + 7 * day;
    return now < due ? { ok: true, state: "payment_failed", payBy: due } : { ok: false, state: "payment_failed", keptUntil: due + 30 * day };
  }
  if (a.status === "trial" && new Date(a.trial_ends_at).getTime() > now) return { ok: true, state: "trial" };
  return { ok: false, state: "ended", keptUntil: new Date(a.ended_at ?? a.trial_ends_at).getTime() + 30 * day };
}
function accessNote(a) {
  const i = accessInfo(a), d = (t) => new Date(t).toLocaleDateString();
  if (i.state === "payment_failed" && i.ok) return `<div class="small err" style="margin-top:4px">Your last payment didn't go through. Update your card under <b>Billing</b> by ${d(i.payBy)} to keep using it.</div>`;
  if (!i.ok) return `<div class="small" style="margin-top:4px"><b>Access has ended.</b> Your data is kept until ${d(i.keptUntil)}. ${i.state === "payment_failed" ? "Update your card under Billing" : "Subscribe"} to pick up where you left off, or message us for a copy of your data.</div>`;
  return "";
}

async function clientRoute(user) {
  const [view, slug] = location.hash.slice(1).split("/");
  msgListener = null;
  if (view === "profile") return profileView(user, false);
  if (view === "messages") return threadView(user.prospect_id, "client", user.id, `<h1>Messages</h1><p class="muted small">Talk with the Ä2mate team about your requests and tools. You'll see a red number at the top when there's something new.</p>`);
  const { data: rows } = await sb.from("tool_access").select("*, tools(*)").eq("prospect_id", user.prospect_id);
  const active = (a) => accessInfo(a).ok;

  // From the installed icon or the Open button: check access on the server, then go to the software.
  if (view === "open") {
    main.innerHTML = `<div class="card center-card"><p>Opening…</p><div class="err small" id="open-err"></div></div>`;
    try { location.replace((await api("open_app", { slug })).url); }
    catch (e) { $("#open-err").innerHTML = `${esc(e.message)}<br><a href="app.html">Back to My tools</a>`; }
    return;
  }
  // Tutorial and install steps (shown before the first open).
  if (view === "guide") {
    const a = (rows ?? []).find((r) => r.tools.slug === slug);
    if (!a) return (main.innerHTML = notice("Not found."));
    localStorage.setItem(`a2m-guide-${slug}`, "1");
    const t = a.tools;
    main.innerHTML = `<p class="small"><a href="app.html">← My tools</a></p><h1>${esc(t.name)}</h1><p class="muted">${esc(t.description)}</p>
      <div class="card"><h2 style="margin-top:0">Getting started</h2>
        ${t.tutorial ? `<div style="white-space:pre-wrap;line-height:1.6">${esc(t.tutorial)}</div>` : `<p class="muted">Open it and follow the steps on screen. Message us any time if you get stuck.</p>`}
        ${/^https:/.test(t.video_url ?? "") ? `<p><a href="${esc(t.video_url)}" target="_blank" rel="noopener">▶ Watch the tutorial video</a></p>` : ""}
        ${active(a) ? `<div class="right"><a href="#open/${esc(slug)}"><button>Open ${esc(t.name)}</button></a></div>` : ""}</div>
      <div class="card"><h2 style="margin-top:0">Install it like regular software</h2>
        <p class="small muted" style="margin-top:0">First open it with the button above, then:</p>
        <dl class="answers-dl"><dt>Computer</dt><dd>In Chrome or Edge, click the install icon at the right end of the address bar (a screen with a down arrow), then <b>Install</b>.</dd>
          <dt>Android</dt><dd>In Chrome, tap the <b>⋮</b> menu, then <b>Add to Home screen</b> or <b>Install app</b>.</dd>
          <dt>iPhone / iPad</dt><dd>In Safari, tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</dd></dl>
        <p class="small muted">The icon works while your trial or subscription is active. If it asks you to sign in, sign in to your Ä2mate account and it opens.</p></div>`;
    return;
  }

  if (view === "tool") {
    const a = (rows ?? []).find((r) => r.tools.slug === slug);
    if (!a) return (main.innerHTML = notice("Tool not found."));
    if (!active(a)) return (main.innerHTML = `<h1>${esc(a.tools.name)}</h1><p>Your trial has ended. <a href="app.html">Subscribe</a> to keep using it.</p>`);
    const spec = a.tools.spec ? { ...a.tools.spec, slug } : (await specs()).find((s) => s.slug === slug);
    main.innerHTML = `<h1>${esc(a.tools.name)}</h1><p class="muted">${esc(a.tools.description)}</p><div id="runner"></div>`;
    return ToolRunner($("#runner"), spec);
  }

  const qs = new URLSearchParams(location.search);
  const { count: unread } = await sb.from("messages").select("id", { count: "exact", head: true }).eq("sender", "founder").is("read_at", null);
  const [{ data: quotes }, { data: co }, { data: reqs }, { data: runs }] = await Promise.all([
    sb.from("quotes").select("*").order("created_at", { ascending: false }),
    sb.from("prospects").select("company_name").eq("id", user.prospect_id).maybeSingle(),
    sb.rpc("my_requests"),
    sb.from("tool_runs").select("tool_access_id").gte("created_at", monthStart()),
  ]);
  const uses = (a) => (runs ?? []).filter((r) => r.tool_access_id === a.id).length;
  // Same rule as the server: the accepted quote with the tool's name, otherwise the latest accepted one.
  const accepted = (quotes ?? []).filter((q) => q.status === "accepted").sort((x, y) => String(y.responded_at).localeCompare(String(x.responded_at)));
  const priceOf = (a) => { const q = accepted.find((x) => x.title.trim().toLowerCase() === a.tools.name.trim().toLowerCase()) ?? accepted[0]; return q && Number(q.monthly_price) > 0 ? `${money(q.monthly_price)}/month` : ""; };
  const savedMin = (rows ?? []).reduce((t, a) => t + uses(a) * (a.minutes_per_run || 0), 0);
  const monthName = new Date().toLocaleString(undefined, { month: "long" });
  const company = co?.company_name ?? "";
  const open = (quotes ?? []).filter((q) => q.status === "sent"), done = (quotes ?? []).filter((q) => q.status !== "sent");
  main.innerHTML = `${open.length ? `<h1>New quote${open.length > 1 ? "s" : ""} for you</h1>
    ${open.map((q) => `${invoiceHTML(q, company)}<div class="right" style="margin:-4px 0 24px"><button class="ghost" data-print="${q.id}">Print / save PDF</button><button class="ghost" data-answer="no" data-id="${q.id}">Decline</button><button data-answer="yes" data-id="${q.id}">Start free trial</button></div>
      <p class="small muted" style="text-align:right;margin:-14px 0 24px">Free for ${esc(q.trial_days)} days, then ${money(q.monthly_price)} a month if you keep it${Number(q.setup_price) ? `, plus ${money(q.setup_price)} one-time setup` : ""}. Nothing is charged now.</p>`).join("")}<div class="err small" id="qerr"></div>` : ""}
    ${trackerHTML(reqs ?? [], quotes ?? [])}
    <h1>Your tools</h1>
    ${savedMin ? `<div class="card saved">${ART_DEFS}<span class="ico-tile">${icon("chart", 26)}</span><div><b>About ${hrs(savedMin)}</b><div class="small muted">saved in ${monthName} so far. This is an estimate: each use is counted, times the minutes one use saves you.</div></div></div>` : ""}
    ${unread ? `<a href="#messages" class="notice" style="display:block">You have ${unread} new message${unread === 1 ? "" : "s"} from Ä2mate. Open messages →</a>` : ""}
    ${qs.get("subscribed") ? notice("Thanks — your subscription is active.") : ""}<div class="err small" id="err"></div>
    ${(rows ?? []).map((a) => `<div class="card"><div class="row" style="align-items:center">
      <div style="flex:3"><b>${esc(a.tools.name)}</b> ${pill(a.status)}
        <div class="small muted">${esc(a.tools.description)}${a.status === "trial" && active(a) ? ` · Free trial: ${daysLeft(a.trial_ends_at)} days left` : ""}</div>
        ${accessNote(a)}
        ${uses(a) ? `<div class="small" style="margin-top:4px">Used ${uses(a)} time${uses(a) === 1 ? "" : "s"} in ${monthName}${a.minutes_per_run ? ` · about ${hrs(uses(a) * a.minutes_per_run)} saved (estimate)` : ""}</div>` : ""}</div>
      <div class="right" style="flex:0 0 auto">
        ${active(a) ? (a.tools.kind === "app"
          ? `<a href="#${localStorage.getItem(`a2m-guide-${a.tools.slug}`) ? "open" : "guide"}/${esc(a.tools.slug)}"><button>Open</button></a><a href="#guide/${esc(a.tools.slug)}"><button class="ghost">Tutorial and install</button></a>`
          : `<a href="#tool/${esc(a.tools.slug)}"><button>Open</button></a>`) : ""}
        ${a.status !== "subscribed" ? `<button class="${active(a) ? "ghost" : ""}" data-pay="checkout" data-slug="${esc(a.tools.slug)}">${priceOf(a) ? `Keep it: ${priceOf(a)}` : "It works — subscribe"}</button>`
          : `<button class="ghost" data-pay="portal" data-slug="${esc(a.tools.slug)}">Billing</button>`}
      </div></div></div>`).join("") || `<div class="card"><b>No tools yet.</b><p class="muted small" style="margin:6px 0 0">Tell us what you'd like built and we'll set up your free trial. <a href="index.html#chat">Start the conversation</a></p></div>`}`;
  document.querySelectorAll("[data-pay]").forEach((b) => (b.onclick = () =>
    busy(b, "Opening…", async () => { location.href = (await api(b.dataset.pay, { slug: b.dataset.slug })).url; }, $("#err"))));
  if (done.length) main.insertAdjacentHTML("beforeend", `<h2>Past quotes</h2>${done.map((q) => `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><div><b>Quote #${esc(q.number)}</b> · ${esc(q.title)} · ${money(q.monthly_price)}/mo</div><div>${quotePill(q.status)} <button class="ghost small" data-print="${q.id}">Print</button></div></div>`).join("")}`);
  document.querySelectorAll("[data-print]").forEach((b) => (b.onclick = () => printQuote(quotes.find((q) => q.id === b.dataset.print), company)));
  document.querySelectorAll("[data-answer]").forEach((b) => (b.onclick = () => {
    const yes = b.dataset.answer === "yes";
    if (!yes && !confirm("Decline this quote?")) return;
    busy(b, yes ? "Accepting…" : "Declining…", async () => {
      const { error } = await sb.rpc("respond_quote", { p_id: b.dataset.id, p_accept: yes });
      if (error) throw error;
      await clientRoute(user);
      $("main").insertAdjacentHTML("afterbegin", notice(yes ? "Thanks! Your free trial is on the way. We'll set up your tool and start your trial. You'll get a message here when it's ready." : "Got it, the quote was declined. Feel free to message us with any questions."));
    }, $("#qerr"));
  }));
}

function loginView(mode = location.hash === "#signup" ? "signup" : "signin", startError = "") {
  renderNav([], null);
  const signup = mode === "signup", founder = mode === "founder";
  const back = location.origin + location.pathname;
  main.innerHTML = `<div class="card center">
    <h1>${signup ? "Create your account" : "Sign in"}</h1>
    ${authError ? `<div class="notice" style="border-left-color:#dc2626;text-align:left">That email link didn't work (${esc(authError)}). Email apps sometimes open links before you do, which uses them up. Tap <b>Forgot password?</b> again and type the <b>code</b> from the new email, or ask us for a temporary password.</div>` : ""}
    <form style="display:grid;gap:10px">
      ${signup ? `<input name="company" placeholder="Company name" autocomplete="organization" required>` : ""}
      <input type="email" name="email" placeholder="you@company.com" autocomplete="email" required>

      <input type="password" name="password" placeholder="${signup ? "Choose a password (8+ characters)" : "Password"}" autocomplete="${signup ? "new-password" : "current-password"}" minlength="${signup ? 8 : 1}" required>
      <button type="submit">${signup ? "Create account" : "Sign in"}</button>
      <div class="err small"></div>
      ${signup ? "" : `<a href="#" class="small" data-forgot>Forgot password?</a>`}
    </form>
    <p class="small" style="margin:14px 0 0">${founder ? "" : signup ? `Already have an account? <a href="#signin" data-mode="signin">Sign in</a>` : `New here? <a href="#signup" data-mode="signup">Create an account</a>`}</p></div>`;
  const modeLink = $("[data-mode]", main);
  if (modeLink) modeLink.onclick = (e) => { e.preventDefault(); loginView(e.target.dataset.mode); };
  const form = $("form", main), err = $(".err", form);
  if (startError) err.textContent = startError;
  const email = () => form.email.value.trim();
  // After an email goes out: type the code from the email here (no link tapping needed), or use the link.
  const sent = (what, type) => {
    const addr = email();
    main.innerHTML = `<div class="card center"><h1>Check your inbox</h1><p>We sent ${what} to <b>${esc(addr)}</b>. Type it here (it can take a minute to arrive, and check Spam).</p>
      ${type ? `<form style="display:grid;gap:10px"><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="6-digit code" required>
        <button type="submit">Continue</button><div class="err small"></div></form>` : ""}
      <p class="small muted">Keep this page open while you check your email.</p></div>`;
    const f = $("form", main);
    if (f) f.onsubmit = (e) => {
      e.preventDefault();
      busy($("button", f), "Checking…", async () => {
        const { error } = await sb.auth.verifyOtp({ email: addr, token: f.code.value.replace(/\s/g, ""), type });
        if (error) throw new Error(/expired|invalid/i.test(error.message) ? "That code is wrong or has expired. Check the newest email, or ask for a new one." : error.message);
        if (type === "recovery") return newPasswordView();
        location.reload();
      }, $(".err", f));
    };
  };
  const needEmail = () => { if (!email() || !form.email.checkValidity()) throw new Error("Enter your email first."); };

  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("[type=submit]", form), signup ? "Creating…" : "Signing in…", async () => {
      if (signup) {
        const company = form.company.value.trim();
        const { data, error } = await sb.auth.signUp({ email: email(), password: form.password.value, options: { emailRedirectTo: back, data: { company } } });
        if (error) throw new Error(/already registered|already exists/i.test(error.message) ? "That email already has an account. Sign in instead." : error.message);
        if (!data.session) {
          if (data.user && !data.user.identities?.length) throw new Error("That email already has an account. Sign in instead.");
          throw new Error("Your account was made, but the site is set to confirm emails first, so you can't sign in yet. Please let us know.");
        }
        // Save the company straight away, so there's nothing else to fill in.
        try { await sb.rpc("save_profile", { p_full_name: null, p_phone: null, p_company: company, p_website: null, p_industry: null }); } catch { /* the profile page will ask instead */ }
        location.replace("app.html");
        return;
      }
      const { error } = await sb.auth.signInWithPassword({ email: email(), password: form.password.value });
      if (error) throw new Error(/invalid login/i.test(error.message) ? "Wrong email or password. No password yet? Tap Forgot password to set one." : error.message);
      location.reload();
    }, err);
  };
  const forgot = $("[data-forgot]", form);
  if (forgot) forgot.onclick = (e) => {
    e.preventDefault();
    busy(forgot, "Sending…", async () => {
      needEmail();
      // A 6-digit code is emailed; they type it on the next screen and choose a new password.
      const { error } = await sb.auth.resetPasswordForEmail(email(), { redirectTo: back });
      if (!error) return sent("a 6-digit code", "recovery");
      if (founder) throw error; // founder backup: the SQL line in SETUP.md
      // If email can't go out right now (for example the hourly limit), the founder is told instead.
      await api("reset_request", { email: email() }).catch(() => {});
      main.innerHTML = `<div class="card center"><h1>Request sent</h1>
        <p>We couldn't email a code just now, so the Ä2mate team has been told. If <b>${esc(email())}</b> has an account, we'll check it's you and help you get back in.</p>
        <p class="small"><a href="app.html">Back to sign in</a></p></div>`;
    }, err);
  };
}

// Opened from a "set a new password" email.
async function newPasswordView() {
  renderNav([], null);
  main.innerHTML = `<div class="card center"><h1>Set a new password</h1>
    <form style="display:grid;gap:10px">
      <input type="password" name="p1" placeholder="New password (8+ characters)" minlength="8" autocomplete="new-password" required>
      <input type="password" name="p2" placeholder="Type it again" minlength="8" autocomplete="new-password" required>
      <button type="submit">Save password</button><div class="err small"></div></form></div>`;
  const form = $("form", main);
  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("button", form), "Saving…", async () => {
      if (form.p1.value !== form.p2.value) throw new Error("The two passwords don't match.");
      const { error } = await sb.auth.updateUser({ password: form.p1.value });
      if (error) throw error;
      location.replace(location.pathname);
    }, $(".err", form));
  };
}

// The founder signed in on a customer page: move the sign-in over to the dashboard and open it.
// The same sign-in is handed over (not signed out: a sign-out would end it on the server too),
// and this page's stored copy is simply removed.
async function toDashboard() {
  quietSignOut = true;
  main.innerHTML = `<p class="muted">Signing in…</p>`;
  sb.auth.stopAutoRefresh(); // this page must never refresh the token the dashboard now owns
  const { data } = await sb.auth.getSession();
  if (data.session) {
    const dash = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: "a2mate-founder", autoRefreshToken: false } });
    await dash.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  }
  Object.keys(localStorage).filter((k) => k.startsWith("a2mate-customer")).forEach((k) => localStorage.removeItem(k));
  location.replace("console.html");
}

// ---------- show / hide password (the eye button) ----------
(() => {
  const st = document.createElement("style");
  st.textContent = `.pw-wrap{position:relative;display:block}.pw-wrap input{width:100%;padding-right:52px}
  .pw-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:0;box-shadow:none;padding:8px;min-width:0;cursor:pointer;color:var(--muted,#667);line-height:0}
  .pw-eye:hover,.pw-eye:active{background:none;transform:translateY(-50%)}`;
  document.head.append(st);
  const EYE = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const EYE_OFF = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10.4 10.4 0 0 1 12 19C5 19 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 5.2A9.6 9.6 0 0 1 12 5c7 0 11 7 11 7a18.6 18.6 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2"/><path d="M1 1l22 22"/></svg>`;
  const addEyes = () => document.querySelectorAll('input[type="password"]:not([data-eye])').forEach((inp) => {
    inp.dataset.eye = "1";
    const wrap = document.createElement("span");
    wrap.className = "pw-wrap";
    inp.replaceWith(wrap); wrap.append(inp);
    const b = document.createElement("button");
    b.type = "button"; b.className = "pw-eye"; b.innerHTML = EYE; b.setAttribute("aria-label", "Show password");
    b.onclick = () => {
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.innerHTML = show ? EYE_OFF : EYE; b.setAttribute("aria-label", show ? "Hide password" : "Show password");
      inp.focus();
    };
    wrap.append(b);
  });
  new MutationObserver(addEyes).observe(document.getElementById("main"), { childList: true, subtree: true });
})();

// ---------- start ----------
// Wait until the sign-in library has read the address, so a reset link always opens "Set a new password".
sb.auth.getSession().finally(() => {
  if (recovering || recoveryEvent) newPasswordView();
  else ({ index: home, console: consolePage, app: appPage })[page]?.();
});
