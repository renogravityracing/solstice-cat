"use strict";
/* Solstice Cat: team scavenger-hunt tracker.
   Plain JavaScript, no build step. Data, logins and file storage come from Supabase;
   every rule that matters (team codes, the HQ password, who can write what) is enforced
   on the server by supabase/setup.sql, never by this file. */

const $ = s => document.querySelector(s);
const h = (t, a = {}, ...k) => {
  const e = document.createElement(t);
  for (const [n, v] of Object.entries(a)) {
    if (v == null || v === false) continue;
    if (n === "class") e.className = v;
    else if (n.startsWith("on")) e.addEventListener(n.slice(2), v);
    else e.setAttribute(n, v);
  }
  e.append(...k.flat().filter(x => x != null && x !== false));
  return e;
};

const cfg = window.APP_CONFIG || {};
const BUCKET = "proofs";
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const PATH_OK = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/;

const S = {
  sb: null, uid: null,
  team: null, hqok: false, hq: false,
  tab: "tasks", sub: "teams",
  tasks: [], teams: [], done: [], adminTeams: [],
  loading: true, err: "", setup: false,
  msg: "", perr: "", hmsg: "", pmsg: "", pbad: false,
  naming: false, pendingCode: "", arm: null, copied: null,
  editCat: null, noCat: false,
  busy: new Set()
};

/* ---------- small helpers ---------- */
const sortedTasks = () => [...S.tasks].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
const taskById = id => S.tasks.find(t => t.id === id);

/* Big scores read better with separators: 25,000 */
const fmt = n => Number(n || 0).toLocaleString("en-US");

/* Categories: an optional group heading per task. Blank means "Other". */
const OTHER = "Other";
const catOf = t => (t.category || "").trim();
const categories = () => {
  const seen = [];
  for (const t of sortedTasks()) { const c = catOf(t); if (c && !seen.includes(c)) seen.push(c); }
  return seen;
};
/* Tidy what was typed and reuse an existing spelling so "riding" and "Riding" stay one group. */
const cleanCat = v => {
  const c = String(v || "").replace(/\s+/g, " ").trim().slice(0, 30);
  return categories().find(x => x.toLowerCase() === c.toLowerCase()) || c;
};
/* Groups in order of first appearance on the list, with "Other" last. */
function groups(list) {
  const by = new Map();
  for (const t of list) { const c = catOf(t); if (!by.has(c)) by.set(c, []); by.get(c).push(t); }
  const names = [...by.keys()].filter(Boolean);
  if (by.has("")) names.push("");
  return names.map(name => ({ name, tasks: by.get(name) }));
}
const teamById = id => S.teams.find(t => t.id === id);
const proofFor = (team, task) => S.done.find(d => d.team_id === team && d.task_id === task);
const score = id => S.done.filter(d => d.team_id === id).reduce((s, d) => { const t = taskById(d.task_id); return s + (t ? +t.points || 0 : 0); }, 0);
const mediaUrl = p => PATH_OK.test(p || "") ? cfg.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/public/" + BUCKET + "/" + p : null;
const when = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

const isVid = f => /^video\//.test(f.type) || /\.(mp4|mov|m4v|webm|3gp)$/i.test(f.name || "");
const VT = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp" };
const vtype = f => {
  const x = ((f.name || "").split(".").pop() || "").toLowerCase();
  return /^video\/(mp4|quicktime|webm|x-m4v|3gpp)$/.test(f.type) ? f.type : (VT[x] || "video/mp4");
};
const VEXT = { "video/mp4": "mp4", "video/x-m4v": "m4v", "video/quicktime": "mov", "video/webm": "webm", "video/3gpp": "3gp" };

async function jpeg(f) {
  const b = await createImageBitmap(f);
  const k = Math.min(1, 1280 / Math.max(b.width, b.height));
  const c = document.createElement("canvas");
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
  c.getContext("2d").drawImage(b, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob(x => x ? ok(x) : no(new Error("Couldn’t read that photo.")), "image/jpeg", 0.82));
}

function errText(e) {
  const m = (e && (e.message || e.error_description)) || String(e || "");
  if (/too_many_attempts/.test(m)) return "Too many tries. Wait about 15 minutes and try again.";
  if (/not_admin/.test(m)) return "HQ signed you out. Sign in again.";
  if (/not_signed_in|JWT|jwt/.test(m)) return "Your session ended. Reload the page.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Can’t reach the server. Check your signal and try again.";
  return "Something went wrong: " + m;
}
const fail = (e, where = "perr") => { console.warn(e); S[where] = errText(e); render(); };

function uploadText(e) {
  const m = (e && (e.message || "")) + " " + ((e && (e.statusCode || e.status)) || "");
  if ((e && e.code === "too_large") || /exceeded|too large|payload|413/i.test(m)) return "That file is over 50 MB. Trim the video or record a shorter clip.";
  if (/mime|415|not supported|unsupported/i.test(m)) return "That file type isn’t supported. Use a photo, or an MP4 or MOV video.";
  if (/row-level security|403|unauthorized/i.test(m)) return "Your team can’t upload right now. Rejoin with your team code.";
  return errText(e);
}

/* ---------- media ---------- */
function media(d, alt, big) {
  const u = mediaUrl(d.path);
  if (!u) return null;
  if (d.kind === "video") {
    const v = u + "#t=0.1";
    return big
      ? h("video", { src: v, controls: "", playsinline: "", preload: "metadata", class: "fv", "aria-label": alt })
      : h("a", { href: u, target: "_blank", rel: "noopener", class: "vid", "aria-label": "Play video: " + alt },
          h("video", { src: v, preload: "metadata", muted: "", playsinline: "" }));
  }
  return h("a", { href: u, target: "_blank", rel: "noopener" }, h("img", { src: u, alt, loading: "lazy", class: big ? "fi" : "" }));
}

/* A playing video must not be wiped out by a live update: hold the redraw until it pauses. */
let dirty = false;
const playing = () => [...document.querySelectorAll("video")].some(v => !v.paused && !v.ended);
for (const ev of ["pause", "ended"]) addEventListener(ev, () => { if (dirty) { dirty = false; render(); } }, true);

/* ---------- data ---------- */
async function loadMe() {
  const m = await S.sb.from("members").select("team_id").maybeSingle();
  if (m.error) throw m.error;
  const had = S.team;
  S.team = m.data ? m.data.team_id : null;
  if (had && !S.team) S.msg = "Your team was removed. Enter a new code to rejoin.";
  /* The server can only ever take HQ access away from this screen, never hand it back:
     getting in always means typing the password (see unlock). */
  const a = await S.sb.rpc("is_admin");
  S.hqok = S.hqok && a.data === true;
}

async function loadAll() {
  let [tasks, teams, done] = await Promise.all([
    S.sb.from("tasks").select("id,title,points,sort_order,category").order("sort_order"),
    S.sb.from("teams").select("id,name,claimed,created_at"),
    S.sb.from("completions").select("id,team_id,task_id,path,kind,posted_at")
  ]);
  /* If this page was uploaded before the database got its category column, carry on without categories. */
  S.noCat = !!(tasks.error && /category/i.test(tasks.error.message || ""));
  if (S.noCat) tasks = await S.sb.from("tasks").select("id,title,points,sort_order").order("sort_order");
  for (const r of [tasks, teams, done]) if (r.error) throw r.error;
  S.tasks = tasks.data; S.teams = teams.data; S.done = done.data;
  if (S.hqok) {
    const r = await S.sb.rpc("admin_list_teams");
    S.adminTeams = r.error ? [] : r.data;
  } else S.adminTeams = [];
}

async function refreshNow(force) {
  if (!S.sb) return;
  try { await loadMe(); await loadAll(); render(!force); } catch (e) { console.warn("refresh failed", e); }
}
let refreshTimer = null;
const refresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refreshNow(false), 300); };

function listen() {
  const ch = S.sb.channel("live");
  for (const table of ["completions", "teams", "tasks"]) ch.on("postgres_changes", { event: "*", schema: "public", table }, refresh);
  ch.subscribe();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  addEventListener("online", refresh);
  setInterval(refresh, 60000);
}

/* ---------- team actions ---------- */
async function join() {
  const code = $("#code").value.trim();
  if (!code) return;
  S.msg = "";
  const r = await S.sb.rpc("join_team", { p_code: code, p_name: null });
  if (r.error) return fail(r.error, "msg");
  const st = r.data && r.data.status;
  if (st === "invalid") { S.msg = "That code isn’t on the list. Ask your organizer for a fresh one."; return render(); }
  if (st === "needs_name") { S.naming = true; S.pendingCode = code; return render(); }
  await afterJoin();
}
async function claim() {
  const name = $("#tname").value.trim();
  if (!name) return;
  const r = await S.sb.rpc("join_team", { p_code: S.pendingCode, p_name: name });
  if (r.error) return fail(r.error, "msg");
  if (!r.data || r.data.status !== "joined") { S.naming = false; S.msg = "That code isn’t on the list. Ask your organizer for a fresh one."; return render(); }
  await afterJoin();
}
async function afterJoin() {
  S.naming = false; S.pendingCode = ""; S.msg = ""; S.tab = "tasks"; S.hq = false;
  await loadMe(); await loadAll(); render();
}
async function leave() {
  const r = await S.sb.rpc("leave_team");
  if (r.error) return fail(r.error);
  S.team = null; S.tab = "tasks"; S.perr = ""; render();
}

function pick(task) {
  const i = h("input", { type: "file", accept: "image/*,video/*", style: "display:none" });
  document.body.append(i);
  i.addEventListener("change", () => { const f = i.files[0]; i.remove(); if (f) upload(task, f); }, { once: true });
  i.click();
}

async function upload(task, file) {
  S.busy.add(task.id); S.perr = ""; render();
  try {
    const vid = isVid(file);
    if (vid && file.size > MAX_VIDEO_BYTES) throw { code: "too_large" };
    let body = file, type = file.type;
    if (vid) type = vtype(file); else { body = await jpeg(file); type = "image/jpeg"; }
    const ext = vid ? VEXT[type] : "jpg";
    const path = S.team + "/" + task.id + "-" + Date.now().toString(36) + "." + ext;
    const store = S.sb.storage.from(BUCKET);
    const up = await store.upload(path, body, { contentType: type, upsert: false });
    if (up.error) throw up.error;
    const old = proofFor(S.team, task.id);
    const row = { team_id: S.team, task_id: task.id, path, kind: vid ? "video" : "image" };
    const r = await S.sb.from("completions").upsert(row, { onConflict: "team_id,task_id" });
    if (r.error) { await store.remove([path]); throw r.error; }
    if (old && old.path) await store.remove([old.path]);
    await refreshNow(true);
  } catch (e) { console.warn(e); S.perr = uploadText(e); }
  S.busy.delete(task.id); render();
}

async function removeProof(d) {
  const r = await S.sb.from("completions").delete().eq("id", d.id);
  if (r.error) return fail(r.error);
  await S.sb.storage.from(BUCKET).remove([d.path]);
  await refreshNow(true);
}

/* ---------- HQ actions ---------- */
async function unlock() {
  const p = $("#hqpw").value;
  if (!p) return;
  await hqLocking;
  const r = await S.sb.rpc("hq_unlock", { p_password: p });
  if (r.error) return fail(r.error, "hmsg");
  if (r.data === true) { S.hmsg = ""; S.hqok = true; S.sub = "teams"; await refreshNow(true); }
  else { S.hmsg = "Wrong password."; render(); }
}
/* HQ asks for the password every time. It signs out the moment you leave it, hide the app,
   or reload the page, and the sign-in is cleared on the server too. */
let hqLocking = Promise.resolve();
function leaveHq() {
  if (!S.hqok) return false;
  S.hqok = false; S.adminTeams = []; S.sub = "teams";
  S.hmsg = ""; S.pmsg = ""; S.pbad = false; S.editCat = null; S.arm = null;
  M.edit = null; M.rmode = null; M.hrow = null; M.herr = "";
  hqLocking = hqLocking.then(() => S.sb && S.sb.rpc("hq_lock")).catch(() => {});
  return true;
}
const hqOnScreen = () => !S.setup && !S.loading && !S.err && !!(S.team || S.hq) && S.tab === "hq";
function signOut() { leaveHq(); render(); }
document.addEventListener("visibilitychange", () => { if (document.hidden && leaveHq()) render(); });
addEventListener("pagehide", () => { leaveHq(); });
async function setPw() {
  const cur = $("#pcur").value, nw = $("#pnew").value;
  const note = (m, bad) => { S.pmsg = m; S.pbad = bad; render(); };
  const r = await S.sb.rpc("hq_set_password", { p_current: cur, p_new: nw });
  if (r.error) return note(errText(r.error), true);
  if (r.data === "ok") { $("#pcur").value = ""; $("#pnew").value = ""; return note("Password changed. Other devices are locked out of HQ.", false); }
  if (r.data === "too_short") return note("Use at least 6 characters.", true);
  return note("Current password is wrong.", true);
}
async function mint() {
  const r = await S.sb.rpc("admin_mint_code");
  if (r.error) return fail(r.error, "hmsg");
  await refreshNow(true);
}
async function delTeam(x) {
  try {
    const paths = S.done.filter(d => d.team_id === x.team_id).map(d => d.path);
    for (let i = 0; i < paths.length; i += 50) await S.sb.storage.from(BUCKET).remove(paths.slice(i, i + 50));
    const r = await S.sb.rpc("admin_delete_team", { p_team: x.team_id });
    if (r.error) throw r.error;
    await refreshNow(true);
  } catch (e) { fail(e, "hmsg"); }
}
async function addTask() {
  const title = $("#nt").value.trim(), pts = parseInt($("#np").value, 10);
  if (!title || !(pts > 0)) return;
  const row = { title, points: pts };
  if (!S.noCat) row.category = cleanCat($("#ncat").value);
  const r = await S.sb.from("tasks").insert(row);
  if (r.error) return fail(r.error, "hmsg");
  $("#nt").value = ""; $("#np").value = "";   // the category stays filled in, handy when adding several in a row
  await refreshNow(true);
}
async function saveCat(t) {
  const r = await S.sb.from("tasks").update({ category: cleanCat(document.getElementById("ec-" + t.id).value) }).eq("id", t.id);
  if (r.error) return fail(r.error, "hmsg");
  S.editCat = null;
  await refreshNow(true);
}
async function delTask(t) {
  try {
    const paths = S.done.filter(d => d.task_id === t.id).map(d => d.path);
    if (paths.length) await S.sb.storage.from(BUCKET).remove(paths);
    const r = await S.sb.from("tasks").delete().eq("id", t.id);
    if (r.error) throw r.error;
    await refreshNow(true);
  } catch (e) { fail(e, "hmsg"); }
}
async function copyCode(c) {
  try { await navigator.clipboard.writeText(c); S.copied = c; render(); setTimeout(() => { S.copied = null; render(true); }, 1600); } catch (e) { /* the code is on screen to copy by hand */ }
}

/* Two taps to confirm anything destructive. */
const kill = (id, label, fn, cls = "x") => h("button", {
  class: cls, onclick: () => {
    if (S.arm === id) { S.arm = null; fn(); }
    else { S.arm = id; render(); setTimeout(() => { if (S.arm === id) { S.arm = null; render(true); } }, 4000); }
  }
}, S.arm === id ? "Tap again" : label);

/* ---------- screens ---------- */
const LOGO = '<img src="logo.png" width="58" height="57" alt="" decoding="async">';
/* One logo element, reused on every redraw, so the picture never reloads or flickers. */
let logoEl = null;
function logo() { if (!logoEl) { logoEl = h("span"); logoEl.innerHTML = LOGO; } return logoEl; }
const head = () => h("header", {}, logo(), h("div", {}, h("h1", {}, "Solstice Cat")));
const onEnter = fn => e => { if (e.key === "Enter") fn(); };

const setupCard = () => h("div", { class: "card" }, h("h2", {}, "Almost ready"),
  h("p", {}, "This app needs your Supabase address and key. Open config.js, paste them in, then redeploy."));

const joinCard = () => h("div", { class: "card" }, h("h2", {}, "Team Login"),
  h("p", {}, "Invite only. Enter the team code your organizer gave you."),
  h("input", { id: "code", placeholder: "SPOKE-XXX-XXX", autocapitalize: "characters", autocomplete: "off", autocorrect: "off", spellcheck: "false", onkeydown: onEnter(join) }),
  S.msg && h("p", { class: "err" }, S.msg),
  h("button", { class: "yel", onclick: join }, "Ring it in"),
  h("button", { class: "yel", onclick: () => { S.hq = true; S.tab = "hq"; render(); } }, "Organizer HQ"),
  h("p", { class: "mut hint" }, "Tip: add this page to your home screen to use it like an app."));

const nameCard = () => h("div", { class: "card" }, h("h2", {}, "Fresh code"), h("p", {}, "Your crew is new. Pick a team name."),
  h("input", { id: "tname", placeholder: "Team name", maxlength: "40", autocomplete: "off", onkeydown: onEnter(claim) }),
  S.msg && h("p", { class: "err" }, S.msg),
  h("button", { onclick: claim }, "Claim it"));

function tasksView() {
  const L = sortedTasks();
  if (!L.length) return h("div", { class: "card" }, h("p", {}, S.hqok ? "The Bible is empty. Add tasks in HQ." : "No tasks on the list yet. Check back soon."));
  const G = groups(L), flat = G.length === 1 && !G[0].name;
  return h("div", { class: "card" }, S.perr && h("p", { class: "err" }, S.perr),
    h("p", { class: "mut" }, "Points count once a photo or video is uploaded."),
    ...G.flatMap(g => [
      !flat && catHead(g, g.tasks.filter(hasProof).length + " of " + g.tasks.length + " done"),
      ...g.tasks.map(taskRow)
    ]));
}

const hasProof = t => { const d = proofFor(S.team, t.id); return !!(d && mediaUrl(d.path)); };
const catHead = (g, note) => h("h3", { class: "cat" }, h("span", {}, g.name || OTHER), h("span", { class: "mut" }, note));

function taskRow(t) {
  const d = proofFor(S.team, t.id), on = !!(d && mediaUrl(d.path)), busy = S.busy.has(t.id);
  return h("div", { class: "row" + (on ? " done" : "") },
    h("button", { class: "chk" + (on ? " on" : ""), "aria-label": on ? "Done: " + t.title : "Add photo or video proof for " + t.title, onclick: () => { if (!on && !busy) pick(t); } }, on ? "★" : ""),
    h("span", { class: "t" }, t.title), h("span", { class: "pts" }, fmt(t.points) + " pts"),
    h("div", { class: "pf" }, on && media(d, "Proof for " + t.title),
      !on && h("button", { class: "x add", disabled: busy ? "" : null, onclick: () => { if (!busy) pick(t); } }, busy ? "Uploading…" : "Add photo or video"),
      on && h("button", { class: "x blk", onclick: () => removeProof(d) }, "Remove")));
}

function feedView() {
  const P = S.done.filter(d => mediaUrl(d.path)).sort((a, b) => new Date(b.posted_at) - new Date(a.posted_at));
  return h("div", { class: "card" }, h("h2", {}, "Feed"),
    P.length ? P.map(d => {
      const t = taskById(d.task_id), m = teamById(d.team_id), title = t ? t.title : "Removed task";
      return h("div", { class: "post" },
        h("div", { class: "ph" }, h("span", { class: "mk" }, m && m.name ? m.name : "A crew"), h("span", { class: "mut when" }, when(d.posted_at))),
        h("div", { class: "pt" }, h("span", {}, title), t && h("span", { class: "pts" }, fmt(t.points) + " pts")),
        media(d, "Proof for " + title, true));
    }) : h("p", {}, "Nothing posted yet. Upload a photo or video on a task and it lands here."));
}

function boardView() {
  const R = S.teams.filter(x => x.claimed).map(x => ({ ...x, s: score(x.id) })).sort((a, b) => b.s - a.s);
  return h("div", { class: "card" }, h("h2", {}, "Leaderboard"),
    R.length ? R.map((x, i) => h("div", { class: "row" + (x.id === S.team ? " me" : "") }, h("span", { class: "mk" }, "#" + (i + 1)), h("span", { class: "t" }, x.name), h("span", { class: "pts" }, fmt(x.s) + " pts")))
             : h("p", {}, "No crews under the stars yet."));
}

/* ---------- HQ ---------- */
const lockCard = () => h("div", { class: "card" }, h("h2", {}, "HQ Sign In"),
  h("p", { class: "mut" }, "Enter the HQ password every time you open HQ."),
  h("input", { id: "hqpw", type: "password", placeholder: "HQ password", autocomplete: "off", onkeydown: onEnter(unlock) }),
  S.hmsg && h("p", { class: "err" }, S.hmsg), h("button", { onclick: unlock }, "Sign in"));

function teamsCard() {
  return h("div", { class: "card" }, h("h2", {}, "Teams and codes"),
    h("p", { class: "mut" }, "Give each team its own code. Deleting a team removes its code, its members and its uploads."),
    h("button", { onclick: mint }, "Mint a code"),
    S.hmsg && h("p", { class: "err" }, S.hmsg),
    ...S.adminTeams.map(x => h("div", { class: "row" },
      h("div", { class: "t" }, h("div", {}, x.claimed ? x.name + " (" + fmt(score(x.team_id)) + " pts)" : "Unclaimed code"), h("div", { class: "mk code" }, x.code)),
      h("button", { class: "x yel", onclick: () => copyCode(x.code) }, S.copied === x.code ? "Copied" : "Copy"),
      kill(x.team_id, x.claimed ? "Delete team" : "Delete code", () => delTeam(x), "x pink"))));
}

function proofCard() {
  const P = S.done.filter(d => mediaUrl(d.path)).sort((a, b) => new Date(b.posted_at) - new Date(a.posted_at));
  return h("div", { class: "card" }, h("h2", {}, "Proof of Points"),
    P.length ? P.map(d => {
      const t = taskById(d.task_id), m = teamById(d.team_id);
      return h("div", { class: "row" }, media(d, "Proof upload"),
        h("span", { class: "t" }, (m && m.name ? m.name : "?") + ": " + (t ? t.title : "removed task")),
        h("button", { class: "x pink", onclick: () => removeProof(d) }, "Reject"));
    }) : h("p", {}, "No uploads yet."));
}

const bibleRow = t => h("div", { class: "row" },
  h("span", { class: "t" }, t.title + " (" + fmt(t.points) + " pts)"),
  !S.noCat && h("button", { class: "x", "aria-label": "Change the category of " + t.title, onclick: () => { S.editCat = S.editCat === t.id ? null : t.id; render(); } }, "Category"),
  kill("task-" + t.id, "Delete", () => delTask(t)),
  !S.noCat && S.editCat === t.id && h("div", { class: "ed" },
    h("input", { id: "ec-" + t.id, value: catOf(t), placeholder: "Category (blank = Other)", list: "cats", maxlength: "30", autocomplete: "off", onkeydown: onEnter(() => saveCat(t)) }),
    h("button", { class: "x", onclick: () => saveCat(t) }, "Save"),
    h("button", { class: "x", onclick: () => { S.editCat = null; render(); } }, "Cancel")));

function bibleCard() {
  const G = groups(sortedTasks()), flat = G.length === 1 && !G[0].name;
  return h("div", { class: "card" }, h("h2", {}, "Bible"),
    h("input", { id: "nt", placeholder: "New task", autocomplete: "off", maxlength: "120" }),
    h("input", { id: "np", type: "number", inputmode: "numeric", placeholder: "Points", min: "1", max: "25000", onkeydown: onEnter(addTask) }),
    !S.noCat && h("input", { id: "ncat", placeholder: "Category (optional)", list: "cats", maxlength: "30", autocomplete: "off", onkeydown: onEnter(addTask) }),
    h("datalist", { id: "cats" }, ...categories().map(c => h("option", { value: c }))),
    h("button", { onclick: addTask }, "Add task"),
    S.hmsg && h("p", { class: "err" }, S.hmsg),
    S.noCat && h("p", { class: "mut" }, "Categories switch on once the database update from the README has been applied."),
    ...G.flatMap(g => [
      !flat && catHead(g, g.tasks.length + (g.tasks.length === 1 ? " task" : " tasks")),
      ...g.tasks.map(bibleRow)
    ]));
}

const pwCard = () => h("div", { class: "card" }, h("h2", {}, "HQ password"),
  h("input", { id: "pcur", type: "password", placeholder: "Current password", autocomplete: "off" }),
  h("input", { id: "pnew", type: "password", placeholder: "New password (6+ characters)", autocomplete: "new-password", onkeydown: onEnter(setPw) }),
  S.pmsg && h("p", { class: S.pbad ? "err" : "mut" }, S.pmsg), h("button", { onclick: setPw }, "Change password"));

function hqView() {
  const subs = [["teams", "Teams"], ["proof", "Proof of Points"], ["bible", "Bible"], ["seek", "Hunts"], ["rides", "Ride Plans"], ["pw", "Password"]];
  return h("div", {},
    h("p", {}, h("button", { class: "x", onclick: signOut }, "Sign out of HQ")),
    h("div", { class: "tabs" }, ...subs.map(([k, l]) => h("button", { class: S.sub === k ? "on" : "", onclick: () => { S.sub = k; S.hmsg = ""; M.hrow = null; M.herr = ""; render(); } }, l))),
    S.sub === "proof" ? proofCard() : S.sub === "bible" ? bibleCard() : S.sub === "seek" ? hqSeek() : S.sub === "rides" ? hqRides() : S.sub === "pw" ? pwCard() : teamsCard());
}

/* ---------- Hide and Go Seek and Rides (mock-up) ----------
   Sample data kept in memory only. Nothing in these tabs talks to the database yet:
   a reload puts the samples back, and nothing is shared between phones.
   Hunts and finds are shared by HQ and the teams, so what HQ does shows on the team tab. */
const M = { for: undefined, hunts: null, finds: [], rides: null, goingBy: {}, err: "", herr: "", hrow: null, edit: null, rmode: null, np: null, rl: [], rp: [] };
const PREVIEW = "Preview with sample data. Nothing here is saved or shared yet.";
function mockFor() { if (M.for !== S.team) Object.assign(M, { for: S.team, err: "" }); }
const myName = () => (teamById(S.team) || {}).name || "Your crew";
const p2 = n => String(n).padStart(2, "0");
const isoDay = off => { const d = new Date(); d.setDate(d.getDate() + off); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); };
const dayLabel = iso => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const timeLabel = t => t ? new Date("2000-01-01T" + t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
const val = id => ($("#" + id).value || "").trim();
const clearIn = (...ids) => ids.forEach(i => { $("#" + i).value = ""; });

/* Hide and Go Seek. HQ adds and updates the hunts (HQ tab, Hunts). Teams find them and upload a photo. */
const uid = () => "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const dropUrl = u => { if (u && /^blob:/.test(u)) URL.revokeObjectURL(u); };
const picLink = (url, alt) => h("a", { class: "pic", href: url, target: "_blank", rel: "noopener" }, h("img", { src: url, alt, loading: "lazy" }));
const teamsList = () => S.teams.filter(t => t.claimed);
const findsOf = s => M.finds.filter(f => f.hunt === s.id);
const myFind = s => M.finds.find(f => f.hunt === s.id && f.team === S.team);
const bad = e => (e && e.message) || "Couldn’t read that photo.";
const goodPts = n => Number.isInteger(n) && n >= 1 && n <= 100;
const PTS_MSG = "Points must be a whole number from 1 to 100.";

/* Opens the photo picker, shrinks the photo, and gives back a temporary link to it (or null if they backed out). */
const pickPhoto = () => new Promise((ok, no) => {
  const i = h("input", { type: "file", accept: "image/*", style: "display:none" });
  document.body.append(i);
  i.addEventListener("cancel", () => { i.remove(); ok(null); }, { once: true });
  i.addEventListener("change", async () => {
    const f = i.files[0]; i.remove();
    if (!f) return ok(null);
    if (!/^image\//.test(f.type || "")) return no(new Error("Pick a photo, not a video or another kind of file."));
    try { ok(URL.createObjectURL(await jpeg(f))); } catch (e) { no(e); }
  }, { once: true });
  i.click();
});

function hunts() {
  if (!M.hunts) {
    M.hunts = [
      { id: "h1", clue: "Low and blue, where the river slips under the road.", area: "Riverside", pts: 25, photo: null, closed: false },
      { id: "h2", clue: "Ask the bike with the broken bell. Check behind its seat.", area: "Midtown", pts: 15, photo: null, closed: false },
      { id: "h3", clue: "Last light on the longest night. Look up, not down.", area: "Old town", pts: 40, photo: null, closed: true }
    ];
    M.finds.push({ id: "f0", hunt: "h3", team: "sample-1", name: "Night Owls", photo: null, how: "meetup" });
  }
  return M.hunts;
}

/* ----- team side: see the hunts, add a photo when you find one ----- */
async function findIt(s) {
  M.err = "";
  let url;
  try { url = await pickPhoto(); } catch (e) { M.err = bad(e); return render(); }
  if (!url) return;
  if (s.closed || myFind(s)) { dropUrl(url); return render(); }
  M.finds.push({ id: uid(), hunt: s.id, team: S.team, name: myName(), photo: url, how: "photo" });
  render();
}
const dropFind = f => { dropUrl(f.photo); M.finds = M.finds.filter(x => x !== f); };

function seekRow(s) {
  const mine = myFind(s), other = findsOf(s).some(f => f.team !== S.team);
  return h("div", { class: "row nochk" + (s.closed && !mine ? " gone" : "") },
    h("span", { class: "t" }, h("div", { class: "mk" }, s.clue), s.area && h("div", { class: "mut" }, s.area), s.photo && picLink(s.photo, "Photo clue")),
    h("span", { class: "pts" }, fmt(s.pts) + " pts"),
    h("div", { class: "pf" },
      mine ? [
        mine.photo && picLink(mine.photo, "Your photo"),
        h("span", { class: "mut" }, mine.how === "photo" ? "You found it ★" : "Found at the meet up ★"),
        mine.how === "photo" && h("button", { class: "x blk", onclick: () => { dropFind(mine); render(); } }, "Remove")]
      : s.closed ? h("span", { class: "mut" }, other ? "Found by another crew. Finders keepers." : "Closed")
      : h("button", { class: "x add", onclick: () => findIt(s) }, "Add photo")));
}

function seekView() {
  mockFor();
  const L = hunts(), got = L.filter(s => myFind(s)), total = L.filter(s => !s.closed || myFind(s)).length;
  return h("div", { class: "card" }, h("h2", {}, "Hide and Go Seek"),
    h("p", { class: "mut" }, "Finders keepers. Take a photo by the location and upload here or bring the item to the final meet up"),
    h("div", { class: "row nochk" },
      h("span", { class: "t mk" }, "Your crew has found " + got.length + " of " + total),
      h("span", { class: "pts" }, fmt(got.reduce((n, s) => n + s.pts, 0)) + " pts")),
    M.err && h("p", { class: "err" }, M.err),
    h("h3", { class: "cat" }, h("span", {}, "On the hunt"), h("span", { class: "mut" }, L.length + (L.length === 1 ? " hunt" : " hunts"))),
    L.length ? L.map(seekRow) : h("p", { class: "mut" }, "No hunts yet. HQ adds them."),
    h("p", { class: "mut hint" }, PREVIEW));
}

/* ----- HQ side (HQ tab, Hunts): add, update, close and delete hunts, and see who found what ----- */
const rowMsg = s => M.hrow && M.hrow.id === s.id && h("p", { class: "err" }, M.hrow.text);
const rowErr = (s, text) => { M.hrow = { id: s.id, text }; render(); };

async function newPhoto() {
  M.herr = "";
  try { const u = await pickPhoto(); if (u) { dropUrl(M.np); M.np = u; } } catch (e) { M.herr = bad(e); }
  render();
}
function addHunt() {
  const clue = val("hz-clue"), area = val("hz-area"), raw = val("hz-pts"), pts = raw === "" ? 10 : Number(raw);
  M.herr = !clue ? "Write a clue first." : !goodPts(pts) ? PTS_MSG : "";
  if (!M.herr) {
    hunts().unshift({ id: uid(), clue, area, pts, photo: M.np, closed: false });
    M.np = null; clearIn("hz-clue", "hz-area", "hz-pts");
  }
  render();
}
async function setPhoto(s) {
  M.hrow = null;
  try { const u = await pickPhoto(); if (u) { dropUrl(s.photo); s.photo = u; } } catch (e) { M.hrow = { id: s.id, text: bad(e) }; }
  render();
}
function saveHunt(s) {
  const clue = val("he-clue-" + s.id), area = val("he-area-" + s.id), pts = Number(val("he-pts-" + s.id));
  if (!clue) return rowErr(s, "The clue can’t be empty.");
  if (!goodPts(pts)) return rowErr(s, PTS_MSG);
  Object.assign(s, { clue, area, pts }); M.edit = null; M.hrow = null; render();
}
function delHunt(s) {
  dropUrl(s.photo); findsOf(s).forEach(dropFind);
  M.hunts = hunts().filter(x => x !== s); if (M.edit === s.id) M.edit = null; M.hrow = null; render();
}
function award(s) {
  const t = teamsList().find(x => x.id === ($("#aw-" + s.id).value || ""));
  if (!t) return rowErr(s, "Pick a team first.");
  if (findsOf(s).some(f => f.team === t.id)) return rowErr(s, t.name + " already has this one.");
  M.finds.push({ id: uid(), hunt: s.id, team: t.id, name: t.name, photo: null, how: "meetup" });
  s.closed = true; M.hrow = null; render();
}

function huntAdmin(s) {
  const fs = findsOf(s), eid = k => "he-" + k + "-" + s.id;
  return h("div", { class: "row nochk" },
    h("span", { class: "t" }, h("div", { class: "mk" }, s.clue), h("div", { class: "mut" }, (s.area || "No area given") + " · " + (s.closed ? "Closed" : "Open")), s.photo && picLink(s.photo, "Photo clue")),
    h("span", { class: "pts" }, fmt(s.pts) + " pts"),
    M.edit === s.id && h("div", { class: "ed" },
      h("input", { id: eid("clue"), value: s.clue, maxlength: "120", "aria-label": "Clue", autocomplete: "off" }),
      h("input", { id: eid("area"), value: s.area || "", maxlength: "40", placeholder: "Area", "aria-label": "Area", autocomplete: "off" }),
      h("input", { id: eid("pts"), type: "number", inputmode: "numeric", value: String(s.pts), min: "1", max: "100", "aria-label": "Points", onkeydown: onEnter(() => saveHunt(s)) }),
      h("button", { class: "x add", onclick: () => saveHunt(s) }, "Save"),
      h("button", { class: "x", onclick: () => { M.edit = null; M.hrow = null; render(); } }, "Cancel")),
    h("div", { class: "pf" },
      M.edit !== s.id && h("button", { class: "x", onclick: () => { M.edit = s.id; M.hrow = null; render(); } }, "Edit"),
      h("button", { class: "x", onclick: () => setPhoto(s) }, s.photo ? "Change photo" : "Add photo"),
      s.photo && h("button", { class: "x", onclick: () => { dropUrl(s.photo); s.photo = null; render(); } }, "Remove photo"),
      h("button", { class: "x yel", onclick: () => { s.closed = !s.closed; render(); } }, s.closed ? "Reopen" : "Close hunt"),
      kill("hz-" + s.id, "Delete", () => delHunt(s), "x pink")),
    rowMsg(s),
    h("div", { class: "fl" },
      h("div", { class: "mut" }, fs.length ? fs.length + (fs.length === 1 ? " find" : " finds") : "No finds yet"),
      ...fs.map(f => h("div", { class: "fnd" },
        f.photo && picLink(f.photo, "Photo from " + f.name),
        h("span", { class: "t" }, f.name + (f.how === "photo" ? " sent a photo" : " brought it to the meet up")),
        kill("hf-" + f.id, "Reject", () => { dropFind(f); render(); }, "x pink"))),
      h("div", { class: "ed" },
        h("select", { id: "aw-" + s.id, "aria-label": "Team that brought it to the meet up" },
          h("option", { value: "" }, "Pick a team…"), ...teamsList().map(t => h("option", { value: t.id }, t.name))),
        h("button", { class: "x add", onclick: () => award(s) }, "Mark found"))));
}

function hqSeek() {
  const L = hunts();
  return h("div", { class: "card" }, h("h2", {}, "Hide and Go Seek"),
    h("p", { class: "mut" }, "Add and update the hunts here. Teams see them on their Hide and Go Seek tab and add a photo when they find one."),
    h("h3", { class: "cat" }, h("span", {}, "New hunt")),
    h("input", { id: "hz-clue", placeholder: "Clue (no spoilers)", maxlength: "120", autocomplete: "off" }),
    h("input", { id: "hz-area", placeholder: "Area, like Midtown (optional)", maxlength: "40", autocomplete: "off" }),
    h("input", { id: "hz-pts", type: "number", inputmode: "numeric", placeholder: "Points (1 to 100, default 10)", min: "1", max: "100", onkeydown: onEnter(addHunt) }),
    h("div", { class: "ed" },
      M.np && picLink(M.np, "Photo for the new hunt"),
      h("button", { class: "x", onclick: newPhoto }, M.np ? "Change photo" : "Add photo"),
      M.np && h("button", { class: "x", onclick: () => { dropUrl(M.np); M.np = null; render(); } }, "Remove photo")),
    M.herr && h("p", { class: "err" }, M.herr),
    h("button", { onclick: addHunt }, "Add hunt"),
    h("h3", { class: "cat" }, h("span", {}, "Hunts"), h("span", { class: "mut" }, L.length + (L.length === 1 ? " hunt" : " hunts"))),
    L.length ? L.map(huntAdmin) : h("p", { class: "mut" }, "No hunts yet. Add the first one above."),
    h("p", { class: "mut hint" }, PREVIEW));
}

/* Rides. HQ adds and updates them (HQ tab, Ride Plans), with Strava or other links and photos. Teams see them and tap I'm in. */
const MAX_PH = 6, MAX_LK = 5;
function rides() {
  if (!M.rides) M.rides = [
    { id: "r1", title: "Solstice lights ride", d: isoDay(3), t: "18:30", spot: "The usual spot", note: "14 mi, easy pace. Lights on every bike.", n: 9, photos: [],
      links: [{ url: "https://www.strava.com/routes/123456789", label: "Strava route (sample link)" }] },
    { id: "r2", title: "Coffee and a spin", d: isoDay(1), t: "09:00", spot: "Outside the coffee shop", note: "8 mi, chill. Pastry stop halfway.", n: 5, photos: [], links: [] },
    { id: "r3", title: "New Year’s Eve roll", d: isoDay(13), t: "21:00", spot: "Downtown, by the big sign", note: "20 mi, spicy. Bring a bell and some noise.", n: 14, photos: [], links: [] }
  ];
  return M.rides;
}
const going = () => M.goingBy[S.team] || (M.goingBy[S.team] = new Set());
const riders = r => r.n + Object.values(M.goingBy).filter(g => g.has(r.id)).length;
const byWhen = L => [...L].sort((x, y) => (x.d + x.t).localeCompare(y.d + y.t));

/* A link has to be a real web address. Anything else (javascript:, mailto:, plain words) is refused. */
function cleanLink(rawUrl, rawLabel) {
  let u = (rawUrl || "").trim();
  if (!u) return { err: "Paste a link first." };
  if (u.length > 300) return { err: "That link is too long." };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = "https://" + u;
  let url; try { url = new URL(u); } catch (e) { return { err: "That doesn’t look like a web link." }; }
  if (!/^https?:$/.test(url.protocol)) return { err: "Use a web link, like https://www.strava.com/routes/…" };
  /* Browsers differ on odd host names (some turn spaces into %20), so insist on a plain domain name and no embedded password. */
  if (url.username || url.password || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(url.hostname)) return { err: "That doesn’t look like a web link." };
  const label = (rawLabel || "").trim().slice(0, 40) || (/(^|\.)strava\.com$/i.test(url.hostname) ? "Strava route" : url.hostname.replace(/^www\./, ""));
  return { link: { url: url.href, label } };
}
const linkEl = l => h("a", { class: "lnk", href: l.url, target: "_blank", rel: "noopener noreferrer" }, l.label + " ↗");

/* ----- team side: see the rides, tap I'm in ----- */
const goRide = r => { const g = going(); g.has(r.id) ? g.delete(r.id) : g.add(r.id); render(); };

function rideRow(r) {
  const inn = going().has(r.id), n = riders(r);
  return h("div", { class: "row nochk" },
    h("span", { class: "t" }, h("div", { class: "mk" }, r.title),
      h("div", { class: "mut" }, timeLabel(r.t) + " · " + r.spot),
      r.note && h("div", { class: "mut" }, r.note)),
    h("span", { class: "pts" }, dayLabel(r.d)),
    r.photos.length ? h("div", { class: "thumbs" }, ...r.photos.map(u => picLink(u, "Photo for " + r.title))) : null,
    r.links.length ? h("div", { class: "lks" }, ...r.links.map(linkEl)) : null,
    h("div", { class: "pf" }, h("span", { class: "mut" }, n + (n === 1 ? " rider in" : " riders in")),
      h("button", { class: "x " + (inn ? "yel" : "add"), "aria-pressed": inn ? "true" : "false", onclick: () => goRide(r) }, inn ? "I’m in ✓" : "I’m in")));
}

function ridesView() {
  mockFor();
  const L = byWhen(rides());
  return h("div", { class: "card" }, h("h2", {}, "Rides"),
    h("p", { class: "mut" }, "Ride or Die"),
    h("h3", { class: "cat" }, h("span", {}, "Coming up"), h("span", { class: "mut" }, L.length + (L.length === 1 ? " ride" : " rides"))),
    L.length ? L.map(rideRow) : h("p", { class: "mut" }, "No rides posted yet. HQ adds them here."),
    h("p", { class: "mut hint" }, PREVIEW));
}

/* ----- HQ side (HQ tab, Ride Plans): add, update and delete rides, with links and photos ----- */
const thumbWithRemove = (url, alt, onRemove) => h("div", { class: "th" }, picLink(url, alt), h("button", { class: "x", onclick: onRemove }, "Remove"));
const linkWithRemove = (l, onRemove) => h("span", { class: "lk" }, linkEl(l), h("button", { class: "x", onclick: onRemove }, "Remove"));

async function draftPhoto() {
  M.herr = "";
  if (M.rp.length >= MAX_PH) { M.herr = "Up to " + MAX_PH + " photos per ride."; return render(); }
  try { const u = await pickPhoto(); if (u) M.rp.push(u); } catch (e) { M.herr = bad(e); }
  render();
}
function draftLink() {
  if (M.rl.length >= MAX_LK) { M.herr = "Up to " + MAX_LK + " links per ride."; return render(); }
  const r = cleanLink($("#nr-url").value, $("#nr-lbl").value);
  M.herr = r.err || "";
  if (r.link) { M.rl.push(r.link); clearIn("nr-url", "nr-lbl"); }
  render();
}
function addRide() {
  const title = val("nr-title"), d = $("#nr-date").value, t = $("#nr-time").value, spot = val("nr-spot"), note = val("nr-note");
  M.herr = !title ? "Give the ride a name." : !d ? "Pick a date." : d < isoDay(0) ? "Pick today or a later date." : !t ? "Pick a start time." : !spot ? "Say where you are meeting." : "";
  let extra = null;
  if (!M.herr && val("nr-url")) {        /* a link that was typed but not added yet still counts */
    if (M.rl.length >= MAX_LK) M.herr = "Up to " + MAX_LK + " links per ride.";
    else { const r = cleanLink($("#nr-url").value, $("#nr-lbl").value); if (r.err) M.herr = r.err; else extra = r.link; }
  }
  if (!M.herr) {
    rides().push({ id: uid(), title, d, t, spot, note, n: 0, links: extra ? [...M.rl, extra] : M.rl, photos: M.rp });
    M.rl = []; M.rp = []; clearIn("nr-title", "nr-date", "nr-time", "nr-spot", "nr-note", "nr-url", "nr-lbl");
  }
  render();
}
async function ridePhoto(r) {
  M.hrow = null;
  if (r.photos.length >= MAX_PH) return rowErr(r, "Up to " + MAX_PH + " photos per ride.");
  try { const u = await pickPhoto(); if (u) r.photos.push(u); } catch (e) { M.hrow = { id: r.id, text: bad(e) }; }
  render();
}
function saveRide(r) {
  const k = x => val("re-" + x + "-" + r.id), title = k("title"), d = $("#re-date-" + r.id).value, t = $("#re-time-" + r.id).value, spot = k("spot"), note = k("note");
  if (!title) return rowErr(r, "Give the ride a name.");
  if (!d) return rowErr(r, "Pick a date.");
  if (d !== r.d && d < isoDay(0)) return rowErr(r, "Pick today or a later date.");
  if (!t) return rowErr(r, "Pick a start time.");
  if (!spot) return rowErr(r, "Say where you are meeting.");
  Object.assign(r, { title, d, t, spot, note }); M.rmode = null; M.hrow = null; render();
}
function saveRideLink(r) {
  if (r.links.length >= MAX_LK) return rowErr(r, "Up to " + MAX_LK + " links per ride.");
  const c = cleanLink($("#rk-url-" + r.id).value, $("#rk-lbl-" + r.id).value);
  if (c.err) return rowErr(r, c.err);
  r.links.push(c.link); M.rmode = null; M.hrow = null; render();
}
function delRide(r) {
  r.photos.forEach(dropUrl);
  Object.values(M.goingBy).forEach(g => g.delete(r.id));
  M.rides = rides().filter(x => x !== r); if (M.rmode && M.rmode.id === r.id) M.rmode = null; M.hrow = null; render();
}

function rideAdmin(r) {
  const eid = k => "re-" + k + "-" + r.id, mode = M.rmode && M.rmode.id === r.id ? M.rmode.kind : "", n = riders(r);
  const open = kind => () => { M.rmode = { id: r.id, kind }; M.hrow = null; render(); };
  return h("div", { class: "row nochk" },
    h("span", { class: "t" }, h("div", { class: "mk" }, r.title),
      h("div", { class: "mut" }, timeLabel(r.t) + " · " + r.spot),
      r.note && h("div", { class: "mut" }, r.note),
      h("div", { class: "mut" }, n + (n === 1 ? " rider in" : " riders in"))),
    h("span", { class: "pts" }, dayLabel(r.d)),
    r.links.length ? h("div", { class: "lks" }, ...r.links.map((l, i) => linkWithRemove(l, () => { r.links.splice(i, 1); render(); }))) : null,
    r.photos.length ? h("div", { class: "thumbs" }, ...r.photos.map((u, i) => thumbWithRemove(u, "Photo for " + r.title, () => { dropUrl(u); r.photos.splice(i, 1); render(); }))) : null,
    mode === "edit" && h("div", { class: "ed" },
      h("input", { id: eid("title"), value: r.title, maxlength: "60", "aria-label": "Ride name", autocomplete: "off" }),
      h("div", { class: "two" },
        h("input", { id: eid("date"), type: "date", value: r.d, "aria-label": "Date" }),
        h("input", { id: eid("time"), type: "time", value: r.t, "aria-label": "Start time" })),
      h("input", { id: eid("spot"), value: r.spot, maxlength: "80", "aria-label": "Where we meet", autocomplete: "off" }),
      h("input", { id: eid("note"), value: r.note || "", maxlength: "100", placeholder: "Distance, pace, notes", "aria-label": "Notes", autocomplete: "off" }),
      h("button", { class: "x add", onclick: () => saveRide(r) }, "Save"),
      h("button", { class: "x", onclick: () => { M.rmode = null; M.hrow = null; render(); } }, "Cancel")),
    mode === "link" && h("div", { class: "ed" },
      h("input", { id: "rk-url-" + r.id, class: "wide", inputmode: "url", placeholder: "Link (Strava, map…)", "aria-label": "Link", autocomplete: "off", onkeydown: onEnter(() => saveRideLink(r)) }),
      h("input", { id: "rk-lbl-" + r.id, maxlength: "40", placeholder: "Label (optional)", "aria-label": "Link label", autocomplete: "off", onkeydown: onEnter(() => saveRideLink(r)) }),
      h("button", { class: "x add", onclick: () => saveRideLink(r) }, "Save link"),
      h("button", { class: "x", onclick: () => { M.rmode = null; M.hrow = null; render(); } }, "Cancel")),
    h("div", { class: "pf" },
      mode !== "edit" && h("button", { class: "x", onclick: open("edit") }, "Edit"),
      mode !== "link" && h("button", { class: "x", onclick: open("link") }, "Add link"),
      h("button", { class: "x", onclick: () => ridePhoto(r) }, "Add photo"),
      kill("hr-" + r.id, "Delete", () => delRide(r), "x pink")),
    rowMsg(r));
}

function hqRides() {
  const L = byWhen(rides());
  return h("div", { class: "card" }, h("h2", {}, "Ride plans"),
    h("p", { class: "mut" }, "Add and update the rides here. Teams see them on their Rides tab and tap I’m in. Add Strava or other links, and photos."),
    h("h3", { class: "cat" }, h("span", {}, "New ride")),
    h("input", { id: "nr-title", placeholder: "Ride name", maxlength: "60", autocomplete: "off" }),
    h("div", { class: "two" },
      h("input", { id: "nr-date", type: "date", "aria-label": "Date", min: isoDay(0) }),
      h("input", { id: "nr-time", type: "time", "aria-label": "Start time" })),
    h("input", { id: "nr-spot", placeholder: "Where do we meet?", maxlength: "80", autocomplete: "off" }),
    h("input", { id: "nr-note", placeholder: "Distance, pace, notes", maxlength: "100", autocomplete: "off" }),
    h("div", { class: "ed" },
      h("input", { id: "nr-url", class: "wide", inputmode: "url", placeholder: "Link (Strava, map…)", "aria-label": "Link", autocomplete: "off", onkeydown: onEnter(draftLink) }),
      h("input", { id: "nr-lbl", maxlength: "40", placeholder: "Label (optional)", "aria-label": "Link label", autocomplete: "off", onkeydown: onEnter(draftLink) }),
      h("button", { class: "x", onclick: draftLink }, "Add link")),
    M.rl.length ? h("div", { class: "lks" }, ...M.rl.map((l, i) => linkWithRemove(l, () => { M.rl.splice(i, 1); render(); }))) : null,
    M.rp.length ? h("div", { class: "thumbs" }, ...M.rp.map((u, i) => thumbWithRemove(u, "Photo for the new ride", () => { dropUrl(u); M.rp.splice(i, 1); render(); }))) : null,
    h("div", { class: "ed" }, h("button", { class: "x", onclick: draftPhoto }, M.rp.length ? "Add another photo" : "Add photo")),
    M.herr && h("p", { class: "err" }, M.herr),
    h("button", { onclick: addRide }, "Add ride"),
    h("h3", { class: "cat" }, h("span", {}, "Rides"), h("span", { class: "mut" }, L.length + (L.length === 1 ? " ride" : " rides"))),
    L.length ? L.map(rideAdmin) : h("p", { class: "mut" }, "No rides yet. Add the first one above."),
    h("p", { class: "mut hint" }, PREVIEW));
}

/* ---------- layout ---------- */
function teamView() {
  const t = teamById(S.team) || { name: "…" };
  const tabs = S.team ? [["tasks", "Tasks"], ["feed", "Feed"], ["board", "Leaderboard"], ["seek", "Hide and Go Seek"], ["rides", "Rides"]] : [];
  tabs.push(["hq", "HQ"]);
  if (!tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];
  return h("div", {},
    S.team && h("div", { class: "card team" }, h("p", { class: "mut" }, "Team"), h("h2", {}, t.name), h("div", { class: "score mk" }, fmt(score(S.team)) + " pts")),
    h("div", { class: "tabs" }, ...tabs.map(([k, l]) => h("button", { class: S.tab === k ? "on" : "", onclick: () => { S.tab = k; M.err = ""; render(); } }, l))),
    S.tab === "board" ? boardView() : S.tab === "feed" ? feedView() : S.tab === "seek" ? seekView() : S.tab === "rides" ? ridesView() : S.tab === "hq" ? (S.hqok ? hqView() : lockCard()) : tasksView(),
    S.team ? h("button", { class: "x pink", onclick: leave }, "Swap team") : h("button", { class: "x pink", onclick: () => { S.hq = false; render(); } }, "Back"));
}

function body() {
  if (S.setup) return setupCard();
  if (S.loading) return h("p", { class: "mk" }, "Lighting the lanterns…");
  if (S.err) return h("p", { class: "err" }, S.err);
  if (!S.team && !S.hq) return S.naming ? nameCard() : joinCard();
  return teamView();
}

function render(soft) {
  if (S.hqok && !hqOnScreen()) leaveHq();   // HQ is not on screen, so it signs out
  if (soft && playing()) { dirty = true; return; }
  const keep = {};
  document.querySelectorAll("input").forEach(i => { if (i.type !== "file") keep[i.id] = i.value; });
  const f = document.activeElement && document.activeElement.id;
  $("#app").replaceChildren(head(), h("div", { class: "chain" }), body());
  for (const k in keep) { const i = document.getElementById(k); if (i && keep[k]) i.value = keep[k]; }
  if (f) { const e = document.getElementById(f); if (e) e.focus(); }
}

/* ---------- start ---------- */
async function boot() {
  render();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || /YOUR-PROJECT|YOUR-ANON/.test(cfg.SUPABASE_URL + cfg.SUPABASE_ANON_KEY)) {
    S.setup = true; S.loading = false; return render();
  }
  try {
    if (!window.supabase) throw new Error("Failed to fetch");
    S.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    let { data: { session } } = await S.sb.auth.getSession();
    if (!session) {
      const r = await S.sb.auth.signInAnonymously();
      if (r.error) throw r.error;
      session = r.data.session;
    }
    S.uid = session.user.id;
    await S.sb.rpc("hq_lock");   // a fresh start always begins signed out of HQ
    await loadMe(); await loadAll();
    S.loading = false; render();
    listen();
  } catch (e) {
    console.warn(e);
    S.loading = false;
    S.err = /anonymous/i.test((e && e.message) || "")
      ? "Sign-ins are switched off. In Supabase, open Authentication, then Sign In / Providers, and turn on Anonymous sign-ins."
      : errText(e);
    render();
  }
}
boot();
