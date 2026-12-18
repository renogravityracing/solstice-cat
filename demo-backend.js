/* Solstice Cat PREVIEW: a stand-in for Supabase that lives in this page's memory.
   The real app.js and styles.css run unchanged on top of it. Nothing here talks to your
   live project, and everything resets when the page reloads. It only copies the calls
   app.js makes, so it can't prove that your real database, logins or storage work. */
(function () {
  "use strict";
  const PREFIX = "https://demo.invalid/storage/v1/object/public/proofs/";
  const hex = n => { let s = ""; for (let i = 0; i < n; i++) s += "0123456789abcdef"[Math.floor(Math.random() * 16)]; return s; };
  const uuid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : [hex(8), hex(4), "4" + hex(3), "8" + hex(3), hex(12)].join("-"));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const clone = x => JSON.parse(JSON.stringify(x));
  const ok = data => ({ data, error: null });
  const bad = message => ({ data: null, error: { message } });

  const st = { admin: false, pw: "CIA2026", me: null, tasks: [], teams: [], codes: {}, done: [], blobs: new Map() };

  /* ---------- sample content ---------- */
  function art(hue, label) {
    const c = document.createElement("canvas"); c.width = 640; c.height = 480;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 0, 480);
    grad.addColorStop(0, "hsl(" + hue + ",60%,16%)"); grad.addColorStop(1, "hsl(" + (hue + 40) + ",70%,46%)");
    g.fillStyle = grad; g.fillRect(0, 0, 640, 480);
    g.fillStyle = "rgba(255,255,255,.85)";
    for (let i = 0; i < 44; i++) { g.beginPath(); g.arc((i * 97) % 640, (i * 53) % 300, 1 + (i % 3), 0, 7); g.fill(); }
    g.fillStyle = "#ffc83a"; g.beginPath(); g.arc(320, 420, 120, Math.PI, 0); g.fill();
    g.fillStyle = "#fff"; g.font = "bold 34px sans-serif"; g.textAlign = "center"; g.fillText(label, 320, 70);
    g.font = "20px sans-serif"; g.fillText("sample photo", 320, 104);
    return c.toDataURL("image/jpeg", 0.8);
  }
  const T = { a: uuid(), b: uuid(), c: uuid(), d: uuid() };
  const ago = m => new Date(Date.now() - m * 60000).toISOString();
  st.teams = [
    { id: T.a, name: "Frostbite Flyers", claimed: true, created_at: ago(900) },
    { id: T.b, name: "Midnight Spokes", claimed: true, created_at: ago(880) },
    { id: T.c, name: "Solstice Sprockets", claimed: true, created_at: ago(860) },
    { id: T.d, name: "", claimed: false, created_at: ago(30) }
  ];
  st.codes = { "SPOKE-DEMO-001": T.a, "SPOKE-DEMO-002": T.b, "SPOKE-DEMO-003": T.c, "SPOKE-NEW-001": T.d };
  const task = (title, points, category) => { const t = { id: uuid(), title, points, category, sort_order: st.tasks.length + 1 }; st.tasks.push(t); return t; };
  const t1 = task("Team photo with every bike in the crew", 10, "Team");
  const t2 = task("Ride through a tunnel and shout your team name", 250, "Riding");
  const t3 = task("Night ride with lights on every bike", 1500, "Riding");
  const t4 = task("Visit a local bike shop and learn one repair trick", 15, "Repairs");
  const t5 = task("Fix a flat in under five minutes", 25000, "Repairs");
  task("Find the biggest string-light display in town and ride under it", 40, "");
  const proof = (team, tk, hue, label, mins) => {
    const path = team + "/" + tk.id + "-seed.jpg";
    st.blobs.set(path, art(hue, label));
    st.done.push({ id: uuid(), team_id: team, task_id: tk.id, path, kind: "image", posted_at: ago(mins) });
  };
  proof(T.a, t1, 215, "Frostbite Flyers", 190);
  proof(T.b, t5, 330, "Midnight Spokes", 75);
  proof(T.c, t2, 35, "Solstice Sprockets", 45);
  proof(T.c, t4, 160, "Solstice Sprockets", 20);

  /* ---------- tables ---------- */
  async function run(q) {
    await wait(80);
    if (q.table === "members") {
      const row = st.me ? { team_id: st.me } : null;
      return ok(q.single ? row : (row ? [row] : []));
    }
    const rows = { tasks: st.tasks, teams: st.teams, completions: st.done }[q.table];
    if (!rows) return bad("unknown table " + q.table);
    const match = r => q.filters.every(([c, v]) => r[c] === v);

    if (q.op === "select") {
      let out = rows.filter(match);
      if (q.order) out = [...out].sort((a, b) => (a[q.order] > b[q.order]) - (a[q.order] < b[q.order]));
      return ok(clone(out));
    }
    if (q.table === "tasks") {
      if (!st.admin) return bad("new row violates row-level security policy for table \"tasks\"");
      if (q.op === "insert") {
        const r = q.payload, title = String(r.title || "").trim(), pts = Number(r.points);
        if (!title || title.length > 120) return bad("violates check constraint \"tasks_title_check\"");
        if (!Number.isInteger(pts) || pts < 1 || pts > 25000) return bad("violates check constraint \"tasks_points_check\"");
        st.tasks.push({ id: uuid(), title, points: pts, category: String(r.category || "").trim().slice(0, 30), sort_order: Math.max(0, ...st.tasks.map(t => t.sort_order || 0)) + 1 });
        return ok(null);
      }
      if (q.op === "update") { rows.filter(match).forEach(r => Object.assign(r, q.payload)); return ok(null); }
      if (q.op === "delete") {
        const gone = rows.filter(match).map(r => r.id);
        st.tasks = st.tasks.filter(t => !gone.includes(t.id));
        st.done = st.done.filter(d => !gone.includes(d.task_id));
        return ok(null);
      }
    }
    if (q.table === "completions") {
      if (q.op === "upsert") {
        const r = q.payload;
        if (!st.me || r.team_id !== st.me) return bad("new row violates row-level security policy for table \"completions\"");
        const row = { id: uuid(), team_id: r.team_id, task_id: r.task_id, path: r.path, kind: r.kind, posted_at: new Date().toISOString() };
        const i = st.done.findIndex(d => d.team_id === r.team_id && d.task_id === r.task_id);
        if (i >= 0) st.done[i] = row; else st.done.push(row);
        return ok(null);
      }
      if (q.op === "delete") {
        const gone = st.done.filter(d => match(d) && (st.admin || d.team_id === st.me)).map(d => d.id);
        st.done = st.done.filter(d => !gone.includes(d.id));
        return ok(null);
      }
    }
    return bad("not allowed");
  }
  function from(table) {
    const q = { table, op: "select", filters: [], order: null, single: false, payload: null };
    const b = {
      select() { return b; }, order(c) { q.order = c; return b; }, eq(c, v) { q.filters.push([c, v]); return b; },
      maybeSingle() { q.single = true; return b; },
      insert(r) { q.op = "insert"; q.payload = r; return b; }, update(p) { q.op = "update"; q.payload = p; return b; },
      upsert(r) { q.op = "upsert"; q.payload = r; return b; }, delete() { q.op = "delete"; return b; },
      then(a, c) { return run(q).then(a, c); }
    };
    return b;
  }

  /* ---------- the database functions ---------- */
  const randCode = () => { const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", p = n => Array.from({ length: n }, () => A[Math.floor(Math.random() * A.length)]).join(""); return "SPOKE-" + p(3) + "-" + p(3); };
  async function rpc(name, a = {}) {
    await wait(80);
    const needAdmin = () => (st.admin ? null : bad("not_admin"));
    switch (name) {
      case "is_admin": return ok(st.admin);
      case "hq_lock": st.admin = false; return ok(null);
      case "hq_unlock": if (a.p_password === st.pw) { st.admin = true; return ok(true); } return ok(false);
      case "hq_set_password": {
        const e = needAdmin(); if (e) return e;
        if (a.p_current !== st.pw) return ok("wrong");
        if (String(a.p_new || "").length < 6) return ok("too_short");
        st.pw = a.p_new; return ok("ok");
      }
      case "join_team": {
        const id = st.codes[String(a.p_code || "").trim().toUpperCase()];
        const t = st.teams.find(x => x.id === id);
        if (!t) return ok({ status: "invalid" });
        if (!t.claimed) {
          const nm = String(a.p_name || "").trim().slice(0, 40);
          if (!nm) return ok({ status: "needs_name" });
          t.name = nm; t.claimed = true;
        }
        st.me = t.id; return ok({ status: "joined" });
      }
      case "leave_team": st.me = null; return ok(null);
      case "admin_mint_code": {
        const e = needAdmin(); if (e) return e;
        const id = uuid(), code = randCode();
        st.teams.push({ id, name: "", claimed: false, created_at: new Date().toISOString() }); st.codes[code] = id; return ok(code);
      }
      case "admin_list_teams": {
        const e = needAdmin(); if (e) return e;
        return ok(st.teams.map(t => ({ team_id: t.id, name: t.name, claimed: t.claimed, code: Object.keys(st.codes).find(c => st.codes[c] === t.id) })));
      }
      case "admin_delete_team": {
        const e = needAdmin(); if (e) return e;
        st.teams = st.teams.filter(t => t.id !== a.p_team); st.done = st.done.filter(d => d.team_id !== a.p_team);
        for (const c of Object.keys(st.codes)) if (st.codes[c] === a.p_team) delete st.codes[c];
        if (st.me === a.p_team) st.me = null;
        return ok(null);
      }
    }
    return bad("unknown function " + name);
  }

  const client = {
    auth: {
      getSession: async () => ok({ session: { user: { id: "demo-user" } } }),
      signInAnonymously: async () => ok({ session: { user: { id: "demo-user" } } })
    },
    from, rpc,
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    storage: {
      from: () => ({
        async upload(path, body) {
          await wait(450);
          if (!st.me) return { data: null, error: { message: "new row violates row-level security policy", statusCode: "403" } };
          st.blobs.set(path, URL.createObjectURL(body)); return ok({ path });
        },
        async remove(paths) {
          for (const p of paths) { const u = st.blobs.get(p); if (u && u.startsWith("blob:")) URL.revokeObjectURL(u); st.blobs.delete(p); }
          return ok([]);
        }
      })
    }
  };
  window.supabase = { createClient: () => client };

  /* ---------- show uploaded media without a server ----------
     app.js points photos and videos at the storage address. Here that address doesn't exist,
     so each such address is swapped for the in-memory copy as soon as it lands on the page. */
  function fix(el) {
    for (const a of ["src", "href"]) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v && v.startsWith(PREFIX)) {
        const [p, frag] = v.slice(PREFIX.length).split("#");
        const u = st.blobs.get(p);
        if (u) el.setAttribute(a, u + (frag ? "#" + frag : ""));
      }
    }
  }
  new MutationObserver(ms => {
    for (const m of ms) {
      if (m.type === "attributes") fix(m.target);
      for (const n of m.addedNodes) if (n.nodeType === 1) { fix(n); n.querySelectorAll("[src],[href]").forEach(fix); }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "href"] });

  /* Tapping a thumbnail opens it large in place (a new tab can't open in-memory files). */
  function closeBox() { const o = document.getElementById("demo-box"); if (o) o.remove(); }
  addEventListener("keydown", e => { if (e.key === "Escape") closeBox(); });
  addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("a[target=_blank]");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!/^(blob:|data:)/.test(href)) return;
    e.preventDefault(); closeBox();
    const vid = !!a.querySelector("video");
    const box = document.createElement("div"); box.id = "demo-box";
    box.style.cssText = "position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(3,5,20,.9);padding:56px 16px 16px";
    const m = document.createElement(vid ? "video" : "img"); m.src = href;
    if (vid) { m.controls = true; m.autoplay = true; m.setAttribute("playsinline", ""); }
    m.style.cssText = "max-width:100%;max-height:100%;border:3px solid #f3efe2;background:#000";
    const x = document.createElement("button"); x.textContent = "Close"; x.style.cssText = "position:absolute;top:14px;right:14px;margin:0";
    x.addEventListener("click", closeBox);
    box.addEventListener("click", ev => { if (ev.target === box) closeBox(); });
    box.append(m, x); document.body.append(box);
  }, true);
})();
