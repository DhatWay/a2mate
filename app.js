// Ä2mate — app.js (all pages). Plain JavaScript, no build step.
// 1) Put your Supabase project URL and anon (public) key below.
const SUPABASE_URL = "https://reukdoxtagehqyjoosur.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_pRnokhU182kIuuYvoWR9Dg_Pu--NbfL";

const page = document.body.dataset.page;
// The founder dashboard and the customer pages keep separate sign-ins, so you can be
// signed in as the founder in one tab and as a customer in another, in the same browser.
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storageKey: page === "console" ? "a2mate-founder" : "a2mate-customer" },
});
const main = document.getElementById("main");

// ---------- helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pill = (s) => `<span class="pill ${esc(s)}">${esc(String(s).replace("_", " "))}</span>`;
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 86400000));
const notice = (msg) => `<div class="notice">${esc(msg)}</div>`;

// Call the "api" Edge Function (Claude, email, Stripe live there).
async function api(action, body = {}) {
  const { data, error } = await sb.functions.invoke("api", { body: { action, ...body } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch {}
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
function watchAccount(userId) {
  if (watching) return;
  watching = true;
  sb.auth.onAuthStateChange((_event, session) => {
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
    ${signedIn ? `<span class="small who-tag">${esc(user.email)} · ${user.role === "founder" ? "founder" : "customer"}</span><button class="ghost small" id="signout">Sign out</button>` : `<a href="app.html#signin">Sign in</a><a href="app.html#signup">Create account</a>`}`;
  $("#install").hidden = !installEvent;
  $("#install").onclick = async () => { await installEvent.prompt(); installEvent = null; $("#install").hidden = true; };
  if (signedIn) $("#signout").onclick = async () => { await sb.auth.signOut(); location.href = "index.html"; };
}
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installEvent = e;
  const b = $("#install"); if (b) b.hidden = false;
});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

// ---------- chat box (intake) ----------
function ChatBox(el, token, who) {
  let chatId = null;
  el.innerHTML = `
    <div class="card">
      <div class="chat-log"><div class="bubble assistant">Hi! In your own words, what's a task your team does by hand that you'd like a tool for?</div></div>
      <form style="display:grid;gap:8px;margin-top:8px">
        ${token || who ? "" : `<div class="row who"><input name="company" placeholder="Company name" required><input name="email" type="email" placeholder="Work email" required></div>`}
        <textarea name="message" style="min-height:70px" placeholder="Type your message…" required></textarea>
        <div class="err small"></div>
        <div class="right"><button type="submit">Send</button><button type="button" class="ghost" data-done hidden>Send to founder</button></div>
      </form>
    </div>`;
  const log = $(".chat-log", el), form = $("form", el), err = $(".err", el), done = $("[data-done]", el);
  const add = (role, text) => { log.insertAdjacentHTML("beforeend", `<div class="bubble ${role}">${esc(text)}</div>`); log.scrollTop = log.scrollHeight; };
  form.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(form), message = f.get("message");
    busy($("[type=submit]", form), "…", async () => {
      add("user", message); form.message.value = "";
      try {
        const r = await api("chat", { chatId, token, company: who?.company ?? f.get("company"), email: who?.email ?? f.get("email"), message });
        chatId = r.chatId; add("assistant", r.reply);
        const whoRow = $(".who", el); if (whoRow) whoRow.remove();
        done.hidden = false;
      } catch (e) { log.lastElementChild.remove(); form.message.value = message; throw e; }
    }, err);
  };
  done.onclick = () => busy(done, "Sending…", async () => {
    await api("chat_complete", { chatId });
    el.innerHTML = `<div class="card">Thanks — your request was sent to the founder. You'll hear back by email.</div>`;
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
  renderNav(user?.role === "client" ? [["app.html#", "My tools"]] : user ? [["console.html", "Dashboard"]] : [], user);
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
  if (user.role !== "founder") {
    renderNav([], user);
    main.innerHTML = `<div class="card center"><h1>Founder dashboard</h1>
      <p><b>${esc(user.email)}</b> is a customer account, so it can't open the dashboard. Sign out here and sign in with your founder email.</p>
      <button id="switch">Sign out</button></div>`;
    $("#switch").onclick = async () => { await sb.auth.signOut(); location.reload(); };
    return;
  }
  renderNav([["#overview", "Overview"], ["#prospects", "Prospects"], ["#chats", "Requests"], ["#tools", "Tools"]], user);
  window.onhashchange = route;
  route();
}

function route() {
  const [view, a, b, c] = (location.hash.slice(1) || "overview").split("/");
  main.innerHTML = `<p class="muted">Loading…</p>`;
  const views = { overview, prospects: () => prospects(a), chats, chat: () => chatDetail(a), tools, tool: () => toolDetail(a, b === "test" ? c : null) };
  (views[view] ?? overview)().catch((e) => (main.innerHTML = notice(e.message)));
}

async function overview() {
  const { data } = await sb.from("prospects").select("status");
  const { count } = await sb.from("chats").select("id", { count: "exact", head: true }).not("completed_at", "is", null);
  const n = Object.fromEntries(STAGES.map((s) => [s, 0]));
  (data ?? []).forEach((p) => n[p.status]++);
  main.innerHTML = `<h1>Pipeline</h1><div class="stats">
    ${STAGES.map((s) => `<a class="card" href="#prospects/${s}"><span class="small muted">${s.replace("_", " ")}</span><b>${n[s]}</b></a>`).join("")}
    <a class="card" href="#chats"><span class="small muted">requests sent</span><b>${count ?? 0}</b></a></div>`;
}

async function prospects(status) {
  let q = sb.from("prospects").select("*, outreach_emails(count)").order("created_at", { ascending: false }).limit(500);
  if (status) q = q.eq("status", status);
  const { data: rows, error } = await q;
  if (error) throw error;
  main.innerHTML = `
    <h1>Prospects ${status ? pill(status) : ""}</h1><div id="msg"></div>
    <form class="card" id="scout"><b>Scout for companies</b>
      <div class="row" style="margin-top:10px">
        <input name="industry" placeholder="Industry, e.g. dental clinics" required>
        <input name="location" placeholder="Location, e.g. Austin TX">
        <label class="small"><input type="checkbox" name="sources" value="job_post" checked> Job posts</label>
        <label class="small"><input type="checkbox" name="sources" value="website"> Websites</label>
        <label class="small"><input type="checkbox" name="sources" value="directory"> Directories</label>
        <button>Run</button>
      </div><div class="err small"></div></form>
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
      <td>${p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.company_name)}</a>` : esc(p.company_name)}</td>
      <td>${esc(p.industry)}</td><td class="small">${esc(p.contact_email) || `<span class="muted">none</span>`}</td>
      <td class="small">${esc(p.source)}</td><td class="small" style="min-width:220px;max-width:320px">${esc(p.signal)}</td>
      <td>${p.outreach_emails?.[0]?.count ?? 0}</td><td>${pill(p.status)}</td>
      <td style="white-space:nowrap">${p.status === "contacted" ? `<button class="ghost small" data-mark="replied" data-id="${p.id}">Replied</button> <button class="ghost small" data-mark="not_interested" data-id="${p.id}">Not interested</button>` : ""}</td>
    </tr>`).join("")}</tbody></table>`;

  $("#scout").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    busy($("button", e.target), "Scouting… (a few minutes)", async () => {
      const r = await api("scout", { industry: f.get("industry"), location: f.get("location"), sources: f.getAll("sources") });
      await prospects(status); $("#msg").innerHTML = notice(`Scouting added ${r.added} new companies.`);
    }, $(".err", e.target));
  };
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

async function chats() {
  const { data, error } = await sb.from("chats").select("id, summary, transcript, created_at, completed_at, prospects(company_name, contact_email)")
    .order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  main.innerHTML = `<h1>Requests</h1>
    <p class="muted small">Every chat from a customer or visitor. "Sent" means they pressed Send to founder and a build brief is ready.</p>
    ${(data ?? []).map((c) => {
      const preview = c.summary || (c.transcript ?? []).find((t) => t.role === "user")?.content || "";
      return `<a class="card" href="#chat/${c.id}" style="display:block;color:inherit">
        <b>${esc(c.prospects?.company_name ?? "Unknown")}</b> ${c.completed_at ? pill("sent") : `<span class="pill trial">in progress</span>`}
        <span class="small muted">${esc(c.prospects?.contact_email)} · ${new Date(c.completed_at || c.created_at).toLocaleString()}</span>
        <p class="small muted" style="white-space:pre-wrap;margin:6px 0 0">${esc(preview.slice(0, 300))}</p></a>`;
    }).join("") || `<p class="muted">No requests yet.</p>`}`;
}

async function chatDetail(id) {
  const { data: c } = await sb.from("chats").select("*, prospects(*)").eq("id", id).maybeSingle();
  if (!c) return (main.innerHTML = notice("Chat not found."));
  const p = c.prospects ?? {};
  main.innerHTML = `<h1>${esc(p.company_name ?? "Chat")}</h1>
    <p class="muted small">${esc(p.contact_email)} ${p.website ? `· <a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : ""}</p>
    <h2>Build brief</h2><div class="card" style="white-space:pre-wrap">${esc(c.summary || "Not sent yet — the customer hasn't pressed Send to founder.")}</div>
    <p class="small">Next: add the tool to the Edge Function, publish it on <a href="#tools">Tools</a>, then start a trial for this company.</p>
    <h2>Transcript</h2>${(c.transcript ?? []).map((t) => `<div class="bubble ${t.role}">${esc(t.content)}</div>`).join("")}`;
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
  if (user.role === "founder") {
    renderNav([["console.html", "Dashboard"]], user);
    main.innerHTML = `<div class="card center"><h1>Customer area</h1>
      <p>You're signed in here with your founder account. Your dashboard is separate: <a href="console.html">open the founder dashboard</a>.
      To test as a customer, sign out here and sign in with a customer email.</p><button id="switch">Sign out</button></div>`;
    $("#switch").onclick = async () => { await sb.auth.signOut(); location.reload(); };
    return;
  }
  renderNav([["app.html#", "My tools"], ["index.html#chat", "Request a tool"], ["app.html#profile", "Profile"]], user);
  // New customers create their profile (name + company) before anything else.
  if (!user.prospect_id) return profileView(user, true);
  window.onhashchange = () => clientRoute(user);
  clientRoute(user);
}

async function profileView(user, isNew) {
  let company = {};
  if (user.prospect_id) company = (await sb.from("prospects").select("*").eq("id", user.prospect_id).maybeSingle()).data ?? {};
  main.innerHTML = `<div class="card" style="max-width:620px;margin:0 auto">
    <h1>${isNew ? "Create your profile" : "Your profile"}</h1>
    ${isNew ? `<p class="muted">Tell us who you are and which company you're with. You'll only do this once.</p>` : ""}
    <form style="display:grid;gap:12px">
      <label style="display:grid;gap:4px"><span class="small muted">Your name</span><input name="full_name" required value="${esc(user.full_name)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Email</span><input value="${esc(user.email)}" disabled style="background:var(--soft);color:var(--muted)"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Phone (optional)</span><input name="phone" type="tel" value="${esc(user.phone)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Company name</span><input name="company" required value="${esc(company.company_name)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Company website (optional)</span><input name="website" placeholder="https://…" value="${esc(company.website)}"></label>
      <label style="display:grid;gap:4px"><span class="small muted">Industry (optional)</span><input name="industry" placeholder="e.g. dental clinic, logistics" value="${esc(company.industry)}"></label>
      <div><button type="submit">${isNew ? "Create profile" : "Save"}</button></div>
      <div class="err small"></div>
    </form></div>`;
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
  if (view === "profile") return profileView(user, false);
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
  main.innerHTML = `<h1>Your tools</h1>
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
}

function loginView(mode = location.hash === "#signup" ? "signup" : "signin") {
  renderNav([], null);
  const signup = mode === "signup", founder = mode === "founder";
  main.innerHTML = `<div class="card center">
    <h1>${signup ? "Create your account" : founder ? "Founder sign-in" : "Sign in"}</h1>
    <p class="muted small">${signup ? "Enter your work email. We'll send a link to finish setting up your account." : "We'll email you a sign-in link. No password needed."}</p>
    <form style="display:grid;gap:10px"><input type="email" name="email" placeholder="you@company.com" required>
    <button>${signup ? "Create account" : "Email me a link"}</button><div class="err small"></div></form>
    <p class="small" style="margin:14px 0 0">${founder ? `Customer? <a href="app.html">Sign in here</a>` : signup ? `Already have an account? <a href="#signin" data-mode="signin">Sign in</a>` : `New here? <a href="#signup" data-mode="signup">Create an account</a>`}</p></div>`;
  const modeLink = $("[data-mode]", main);
  if (modeLink) modeLink.onclick = (e) => { e.preventDefault(); loginView(e.target.dataset.mode); };
  const form = $("form", main);
  form.onsubmit = (e) => {
    e.preventDefault();
    busy($("button", form), "Sending…", async () => {
      const { error } = await sb.auth.signInWithOtp({
        email: form.email.value.trim(),
        options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: signup },
      });
      if (error) throw new Error(!signup && /sign ?ups? not allowed|not found/i.test(error.message) ? "No account found for that email. Create an account first." : error.message);
      main.innerHTML = `<div class="card center"><h1>Check your inbox</h1><p>We sent a link to <b>${esc(form.email.value)}</b>. Open it on this device.</p></div>`;
    }, $(".err", form));
  };
}

// ---------- start ----------
({ index: home, console: consolePage, app: appPage })[page]?.();
