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
function ToolRunner(el, spec, prospectId) {
  el.innerHTML = `
    <form class="card" style="display:grid;gap:10px">
      ${spec.fields.map((f) => `<label style="display:grid;gap:4px"><span class="small muted">${esc(f.label)}</span>${
        f.type === "textarea" ? `<textarea name="${f.name}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder)}"></textarea>`
        : f.type === "select" ? `<select name="${f.name}">${f.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select>`
        : `<input name="${f.name}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder)}">`}</label>`).join("")}
      <div><button type="submit">Run</button></div><div class="err small"></div>
    </form><div class="out"></div>`;
  const form = $("form", el), out = $(".out", el);
  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("[type=submit]", form), "Working…", async () => {
      out.innerHTML = "";
      const { result } = await api("run", { slug: spec.slug, input: Object.fromEntries(new FormData(form)), prospectId });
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
async function home() {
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
    </section>
    <section id="chat" style="max-width:680px;margin:0 auto" hidden>
      <h2>What should we build for you?</h2><div id="chatbox"></div>
    </section>
    <section class="steps">
      ${[["01", "Tell us the task", "Describe the manual work in your own words, in a short chat."],
         ["02", "We build the tool", "A tool made for how your team actually works."],
         ["03", "Try it free", "Use it during a free trial with your real work."],
         ["04", "Subscribe when it works", "Monthly pricing starts only once you agree it works."]]
        .map(([n, t, d]) => `<div class="card"><span class="n">${n}</span><b>${t}</b><span class="small muted">${d}</span></div>`).join("")}
    </section>
    <div class="chat-widget"><div class="panel" id="widget" hidden></div><button id="toggle">Tell us what to build</button></div>`;
  const openChat = () => {
    const s = $("#chat");
    if (s.hidden) { s.hidden = false; ChatBox($("#chatbox"), token, who); }
    s.scrollIntoView({ behavior: "smooth" });
  };
  $("#start").onclick = openChat;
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
  renderNav([["#overview", "Overview"], ["#prospects", "Prospects"], ["#outreach", "Outreach"], ["#chats", "Requests"], ["#messages", `Messages<span class="badge" data-unread></span>`], ["#tools", "Tools"]], user);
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
  const views = { overview, prospects: () => prospects(a), prospect: () => prospectDetail(a), outreach, chats, chat: () => chatDetail(a), tools, tool: () => toolDetail(a, b === "test" ? c : null), messages: () => (a ? founderThread(a, founderUser) : inbox()) };
  (views[view] ?? overview)().catch((e) => (main.innerHTML = notice(e.message)));
}

async function overview() {
  const { data } = await sb.from("prospects").select("status");
  const { count } = await sb.from("chats").select("id", { count: "exact", head: true }).not("completed_at", "is", null);
  const n = Object.fromEntries(STAGES.map((s) => [s, 0]));
  (data ?? []).forEach((p) => n[p.status]++);
  const { data: emails } = await sb.from("outreach_emails").select("status");
  const e = { sent: 0, failed: 0, replied: 0, not_interested: 0 };
  (emails ?? []).forEach((x) => (e[x.status] = (e[x.status] ?? 0) + 1));
  main.innerHTML = `<h1>Pipeline</h1><div class="stats">
    ${STAGES.map((s) => `<a class="card" href="#prospects/${s}"><span class="small muted">${s.replace("_", " ")}</span><b>${n[s]}</b></a>`).join("")}
    <a class="card" href="#chats"><span class="small muted">requests sent</span><b>${count ?? 0}</b></a>
    <a class="card" href="#messages"><span class="small muted">unread messages</span><b>${unreadCount}</b></a></div>
    <h2>Outreach</h2><div class="stats">
      <a class="card" href="#outreach"><span class="small muted">emails sent</span><b>${e.sent + e.replied + e.not_interested}</b></a>
      <a class="card" href="#outreach"><span class="small muted">replies</span><b>${e.replied}</b></a>
      <a class="card" href="#outreach"><span class="small muted">failed</span><b>${e.failed}</b></a>
    </div>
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

async function outreach() {
  const { data: emails, error } = await sb.from("outreach_emails").select("*, prospects(company_name)").order("sent_at", { ascending: false }).limit(300);
  if (error) throw error;
  main.innerHTML = `<h1>Outreach</h1><div id="msg"></div>
    <div class="card row" style="align-items:center">
      <span class="muted small" style="flex:1">Follow-ups go to prospects who haven't replied after a few days, up to 2 per company. Send the due ones now, or let the daily schedule do it.</span>
      <button id="fu">Send due follow-ups now</button>
    </div>
    <table><thead><tr><th>Sent</th><th>Company</th><th>Email</th><th>Subject</th><th>Status</th></tr></thead><tbody>
    ${(emails ?? []).map((m) => `<tr>
      <td class="small" style="white-space:nowrap">${fmt(m.sent_at)}</td>
      <td><a href="#prospect/${m.prospect_id}">${esc(m.prospects?.company_name ?? "—")}</a></td>
      <td class="small">${m.step ? `Follow-up ${m.step}` : "First"}</td>
      <td><details><summary>${esc(m.subject)}</summary><div class="small" style="white-space:pre-wrap;margin-top:8px">${esc(m.body)}</div></details>${m.error ? `<div class="err small">${esc(m.error)}</div>` : ""}</td>
      <td>${pill(m.status)}</td></tr>`).join("") || `<tr><td colspan="5" class="muted">No emails yet.</td></tr>`}</tbody></table>`;
  $("#fu").onclick = (e) => busy(e.target, "Sending…", async () => {
    const r = await api("followups");
    await outreach(); $("#msg").innerHTML = notice(`Sent ${r.sent} follow-ups.`);
  }, null);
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

function pricingPanel(chat) {
  const v = { ...PRICE_DEFAULTS, ...(chat.pricing?.inputs ?? {}) };
  const num = (k, label, step = 1) => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><input type="number" min="0" step="${step}" name="${k}" value="${esc(v[k])}"></label>`;
  const sel = (k, label, opts) => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><select name="${k}">${opts.map(([val, t]) => `<option value="${val}" ${String(v[k]) === val ? "selected" : ""}>${t}</option>`).join("")}</select></label>`;
  return `<form id="pricing" class="card">
    <p class="small muted" style="margin-top:0">Fill in what you know after diagnosing the request. The price updates as you type.</p>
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

function wirePricing(chatId) {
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
  form.oninput = update;
  update();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const inputs = Object.fromEntries(new FormData(form)), r = update();
    const pricing = { inputs, suggested: r.mid, low: r.low, high: r.high, saved_at: new Date().toISOString() };
    const { error } = await sb.from("chats").update({ pricing }).eq("id", chatId);
    $("#price-saved").textContent = error ? error.message : "Saved just now";
  };
}

// ---------- AI recommendation (made by Gemini when the customer presses Send) ----------
function recPanel(r) {
  if (!r) return `<p class="small muted" style="margin:0">No recommendation yet. It is made automatically when the customer presses Send request, or press the button.</p>`;
  if (r.error) return `<p class="err" style="margin:0">${esc(r.error)}</p>`;
  const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString()}`;
  const li = (a) => (a ?? []).map((x) => `<li>${esc(x)}</li>`).join("");
  return `<h3 style="margin:0 0 6px">${esc(r.tool_name)}</h3><p style="margin:0 0 14px">${esc(r.what_it_does)}</p>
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

function wireRec(chatId) {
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
    try {
      $("#rec").innerHTML = recPanel(await api("recommend", { chatId, rate: Number(rate.value) || undefined }));
      $("#rec-when").textContent = "Made just now";
      btn.textContent = "Regenerate";
    } catch (e) {
      $("#rec").innerHTML = `<p class="err" style="margin:0">${esc(e.message)}</p>`;
      btn.textContent = label;
    }
    btn.disabled = false;
  };
}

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
function quotePanel(c, quotes) {
  const r = c.recommendation && !c.recommendation.error ? c.recommendation : {};
  const monthly = r.monthly_price ?? c.pricing?.suggested ?? "";
  const field = (n, label, v, type = "text") => `<label style="display:grid;gap:4px"><span class="small muted">${label}</span><input name="${n}" type="${type}" ${type === "number" ? 'min="0" step="1"' : ""} value="${esc(v)}" ${n === "title" || n === "monthly_price" ? "required" : ""}></label>`;
  return `${quotes.map((q) => `<div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><b>Quote #${esc(q.number)}</b> · ${esc(q.title)} · ${money(q.setup_price)} setup + ${money(q.monthly_price)}/mo</div>
      <div>${quotePill(q.status)} <span class="small muted">${fmt(q.responded_at || q.created_at)}</span></div></div>`).join("")}
    <form id="quote" class="card" style="display:grid;gap:12px">
      <p class="small muted" style="margin:0">Check the numbers, then send. The customer sees it in their account with an alert, and can accept (subscribe) or decline.</p>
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

async function chatDetail(id) {
  const { data: c } = await sb.from("chats").select("*, prospects(*)").eq("id", id).maybeSingle();
  if (!c) return (main.innerHTML = notice("Chat not found."));
  const { data: quotes } = await sb.from("quotes").select("*").eq("chat_id", id).order("created_at");
  const p = c.prospects ?? {};
  main.innerHTML = `<div class="row" style="justify-content:space-between;align-items:center"><p class="small" style="margin:0"><a href="#chats">← Requests</a></p><button class="ghost small" id="del-chat">Delete this request</button></div>
    <h1>${esc(p.company_name ?? "Chat")}</h1>
    ${(c.transcript ?? []).some((t) => t.role === "error") ? `<div class="notice" style="border-left-color:#dc2626"><b>Gemini didn't answer in this chat.</b> The reason is shown in red in the transcript below. Check <a href="#overview">Setup check</a> on your Overview.</div>` : ""}
    <p class="muted small">${esc(p.contact_email)} ${p.website ? `· <a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : ""}</p>
    <h2>Build brief</h2><div class="card" style="white-space:pre-wrap">${esc(c.summary || "Not sent yet — the customer hasn't pressed Send request.")}</div>
    <p class="small">Next: add the tool to the Edge Function, publish it on <a href="#tools">Tools</a>, then start a trial for this company.</p>
    <h2>AI recommendation <span class="small muted" style="font-weight:600">only you see this</span></h2>
    <div class="card"><div id="rec">${recPanel(c.recommendation)}</div>
      <div class="right" style="margin-top:14px;gap:10px;align-items:center"><span class="small muted" id="rec-when">${c.recommendation?.made_at ? `Made ${fmt(c.recommendation.made_at)}` : ""}</span>
        <label class="small muted" style="display:flex;align-items:center;gap:6px">Your rate $<input id="rec-rate" type="number" min="1" value="${esc(c.recommendation?.hourly_rate ?? 75)}" style="width:80px">/h</label>
        <button id="rec-go">${c.recommendation ? "Regenerate" : "Get recommendation"}</button></div></div>
    <h2>Price calculator <span class="small muted" style="font-weight:600">manual backup</span></h2>${pricingPanel(c)}
    <h2>Quote for the customer</h2>${c.prospect_id ? quotePanel(c, quotes ?? []) : `<p class="muted small">This request isn't linked to a company.</p>`}
    <h2>Files (${(c.files ?? []).length})</h2><div id="files" class="card">${(c.files ?? []).length ? "Loading…" : `<span class="muted small">No files attached.</span>`}</div>
    <h2>Transcript</h2>${(c.transcript ?? []).map((t) => t.role === "error"
      ? `<div class="bubble" style="background:#fee4e4;color:#b91c1c;border:1px solid #fca5a5">⚠ ${esc(t.content)}</div>`
      : `<div class="bubble ${t.role}">${esc(t.content)}</div>`).join("")}`;
  $("#del-chat").onclick = (e) => {
    if (!confirm("Delete this request, its transcript and any attached files? This can't be undone.")) return;
    busy(e.target, "Deleting…", async () => { await api("delete_chat", { chatId: id }); location.hash = "#chats"; });
  };
  wirePricing(id);
  wireRec(id);
  if (c.prospect_id) wireQuote(c);
  if ((c.files ?? []).length) {
    const items = await Promise.all(c.files.map(async (f) => {
      const { data } = await sb.storage.from("request-files").createSignedUrl(f.path, 3600);
      const url = data?.signedUrl ?? "#";
      return `<a href="${esc(url)}" target="_blank" rel="noopener" class="card" style="display:grid;gap:6px;margin:0;padding:12px;font-weight:600">
        ${f.type?.startsWith("image/") ? `<img src="${esc(url)}" alt="" style="width:100%;height:140px;object-fit:cover;border-radius:10px">` : `<span style="font-size:28px">📄</span>`}
        <span class="small" style="word-break:break-all">${esc(f.name)}</span><span class="small muted">${Math.ceil((f.size || 0) / 1024)} KB</span></a>`;
    }));
    $("#files").outerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px">${items.join("")}</div>`;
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
      return `<tr><td><a href="#tool/${t.id}">${esc(t.name)}</a><div class="small muted">${esc(t.description)}</div></td><td class="small">${esc(t.slug)}</td><td>${n("trial")}</td><td>${n("subscribed")}</td><td>${n("expired")}</td></tr>`;
    }).join("")}</tbody></table>
    <h2>Publish a tool</h2>
    ${unpublished.length ? `<form id="publish" class="card row">
        <select name="slug">${unpublished.map((s) => `<option value="${s.slug}">${esc(s.name)} (${s.slug})</option>`).join("")}</select>
        <input name="stripe_price_id" placeholder="Stripe price id (price_…)">
        <input name="trial_days" type="number" value="14" min="1"><button>Publish</button></form>`
      : `<p class="muted small">Every tool in the Edge Function is published. Add a new one to the TOOLS list there.</p>`}`;
  const form = $("#publish");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form)), s = all.find((x) => x.slug === f.slug);
    const { error } = await sb.from("tools").insert({ slug: s.slug, name: s.name, description: s.description, stripe_price_id: f.stripe_price_id.trim() || null, trial_days: Number(f.trial_days) || 14 });
    if (error) alert(error.message); else tools();
  };
}

async function toolDetail(id, testProspect) {
  const { data: tool } = await sb.from("tools").select("*").eq("id", id).maybeSingle();
  if (!tool) return (main.innerHTML = notice("Tool not found."));
  const spec = (await specs()).find((s) => s.slug === tool.slug);
  const { data: access } = await sb.from("tool_access").select("*, prospects(company_name, contact_email)").eq("tool_id", id);
  const has = new Set((access ?? []).map((a) => a.prospect_id));
  const { data: cands } = await sb.from("prospects").select("id, company_name, status").in("status", ["chat_started", "replied", "trial", "subscribed"]).order("company_name");
  main.innerHTML = `<h1>${esc(tool.name)}</h1>
    <p class="muted">${esc(tool.description)} · <code>${esc(tool.slug)}</code> · ${tool.trial_days}-day trial · price ${tool.stripe_price_id ? esc(tool.stripe_price_id) : "<b>not set</b>"}</p>
    <h2>Start a trial</h2>
    <form id="grant" class="card row">
      <select name="prospectId" required>${(cands ?? []).filter((c) => !has.has(c.id)).map((c) => `<option value="${c.id}">${esc(c.company_name)} (${c.status})</option>`).join("")}</select>
      <input name="days" type="number" min="1" placeholder="${tool.trial_days} days"><button>Start trial + invite</button>
      <div class="err small" style="flex-basis:100%"></div>
    </form>
    <h2>Clients</h2>
    <table><thead><tr><th>Company</th><th>Status</th><th>Trial ends</th><th>Client settings</th><th></th></tr></thead><tbody>
    ${(access ?? []).map((a) => `<tr>
      <td>${esc(a.prospects.company_name)}<div class="small muted">${esc(a.prospects.contact_email)}</div></td>
      <td>${pill(a.status)}</td>
      <td class="small">${a.status === "trial" ? `${daysLeft(a.trial_ends_at)} days left` : new Date(a.trial_ends_at).toLocaleDateString()}</td>
      <td>${spec?.configFields?.length ? `<form class="cfg" data-id="${a.id}" style="display:grid;gap:6px">
          ${spec.configFields.map((f) => f.type === "textarea"
            ? `<textarea name="${f.name}" placeholder="${esc(f.label)}" style="min-height:60px">${esc(a.config?.[f.name])}</textarea>`
            : `<input name="${f.name}" placeholder="${esc(f.label)}" value="${esc(a.config?.[f.name])}">`).join("")}
          <button class="ghost small">Save</button></form>` : `<span class="muted small">none</span>`}</td>
      <td><a href="#tool/${id}/test/${a.prospect_id}">Test as client</a></td></tr>`).join("")}</tbody></table>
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
  if (testProspect && spec) ToolRunner($("#runner"), spec, testProspect);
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

async function clientRoute(user) {
  const [view, slug] = location.hash.slice(1).split("/");
  msgListener = null;
  if (view === "profile") return profileView(user, false);
  if (view === "messages") return threadView(user.prospect_id, "client", user.id, `<h1>Messages</h1><p class="muted small">Talk with the Ä2mate team about your requests and tools. You'll see a red number at the top when there's something new.</p>`);
  const { data: rows } = await sb.from("tool_access").select("*, tools(*)").eq("prospect_id", user.prospect_id);
  const active = (a) => a.status === "subscribed" || (a.status === "trial" && new Date(a.trial_ends_at) > Date.now());

  if (view === "tool") {
    const a = (rows ?? []).find((r) => r.tools.slug === slug);
    if (!a) return (main.innerHTML = notice("Tool not found."));
    if (!active(a)) return (main.innerHTML = `<h1>${esc(a.tools.name)}</h1><p>Your trial has ended. <a href="app.html">Subscribe</a> to keep using it.</p>`);
    const spec = (await specs()).find((s) => s.slug === slug);
    main.innerHTML = `<h1>${esc(a.tools.name)}</h1><p class="muted">${esc(a.tools.description)}</p><div id="runner"></div>`;
    return ToolRunner($("#runner"), spec);
  }

  const qs = new URLSearchParams(location.search);
  const { count: unread } = await sb.from("messages").select("id", { count: "exact", head: true }).eq("sender", "founder").is("read_at", null);
  const [{ data: quotes }, { data: co }] = await Promise.all([
    sb.from("quotes").select("*").order("created_at", { ascending: false }),
    sb.from("prospects").select("company_name").eq("id", user.prospect_id).maybeSingle(),
  ]);
  const company = co?.company_name ?? "";
  const open = (quotes ?? []).filter((q) => q.status === "sent"), done = (quotes ?? []).filter((q) => q.status !== "sent");
  main.innerHTML = `${open.length ? `<h1>New quote${open.length > 1 ? "s" : ""} for you</h1>
    ${open.map((q) => `${invoiceHTML(q, company)}<div class="right" style="margin:-4px 0 24px"><button class="ghost" data-print="${q.id}">Print / save PDF</button><button class="ghost" data-answer="no" data-id="${q.id}">Decline</button><button data-answer="yes" data-id="${q.id}">Accept &amp; subscribe</button></div>`).join("")}<div class="err small" id="qerr"></div>` : ""}
    <h1>Your tools</h1>
    ${unread ? `<a href="#messages" class="notice" style="display:block">You have ${unread} new message${unread === 1 ? "" : "s"} from Ä2mate. Open messages →</a>` : ""}
    ${qs.get("subscribed") ? notice("Thanks — your subscription is active.") : ""}<div class="err small" id="err"></div>
    ${(rows ?? []).map((a) => `<div class="card"><div class="row" style="align-items:center">
      <div style="flex:3"><b>${esc(a.tools.name)}</b> ${pill(a.status)}
        <div class="small muted">${esc(a.tools.description)}${a.status === "trial" ? ` · Free trial: ${daysLeft(a.trial_ends_at)} days left` : ""}${a.status === "expired" ? " · Trial ended. Subscribe to keep using it." : ""}</div></div>
      <div class="right" style="flex:0 0 auto">
        ${active(a) ? `<a href="#tool/${esc(a.tools.slug)}"><button>Open</button></a>` : ""}
        ${a.status !== "subscribed" ? `<button class="ghost" data-pay="checkout" data-slug="${esc(a.tools.slug)}">It works — subscribe</button>`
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
      $("main").insertAdjacentHTML("afterbegin", notice(yes ? "Thanks! You accepted the quote. We'll set up your tool and start your free trial. You'll get a message here when it's ready." : "Got it, the quote was declined. Feel free to message us with any questions."));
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
async function toDashboard() {
  quietSignOut = true;
  main.innerHTML = `<p class="muted">Signing in…</p>`;
  const { data } = await sb.auth.getSession();
  if (data.session) {
    const dash = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: "a2mate-founder" } });
    await dash.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  }
  await sb.auth.signOut({ scope: "local" });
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
