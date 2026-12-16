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
const LOGO = '<img src="icons/logo.png" width="58" height="57" alt="" decoding="async">';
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
  const subs = [["teams", "Teams"], ["proof", "Proof of Points"], ["bible", "Bible"], ["pw", "Password"]];
  return h("div", {},
    h("p", {}, h("button", { class: "x", onclick: signOut }, "Sign out of HQ")),
    h("div", { class: "tabs" }, ...subs.map(([k, l]) => h("button", { class: S.sub === k ? "on" : "", onclick: () => { S.sub = k; S.hmsg = ""; render(); } }, l))),
    S.sub === "proof" ? proofCard() : S.sub === "bible" ? bibleCard() : S.sub === "pw" ? pwCard() : teamsCard());
}

/* ---------- layout ---------- */
function teamView() {
  const t = teamById(S.team) || { name: "…" };
  const tabs = S.team ? [["tasks", "Tasks"], ["feed", "Feed"], ["board", "Leaderboard"]] : [];
  tabs.push(["hq", "HQ"]);
  if (!tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];
  return h("div", {},
    S.team && h("div", { class: "card team" }, h("p", { class: "mut" }, "Team"), h("h2", {}, t.name), h("div", { class: "score mk" }, fmt(score(S.team)) + " pts")),
    h("div", { class: "tabs" }, ...tabs.map(([k, l]) => h("button", { class: S.tab === k ? "on" : "", onclick: () => { S.tab = k; render(); } }, l))),
    S.tab === "board" ? boardView() : S.tab === "feed" ? feedView() : S.tab === "hq" ? (S.hqok ? hqView() : lockCard()) : tasksView(),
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
