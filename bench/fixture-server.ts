/**
 * A small CRM web app used by tests and benchmarks. It behaves like real
 * software in the ways that matter here: content loads asynchronously, saves
 * go through an API with latency, and a "v2" release renames a button so
 * compiled habits have something to break on.
 *
 *   npm run fixture        # serves on http://localhost:4173
 */
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";

interface Contact {
  id: string;
  name: string;
  email: string;
  company: string;
  notes: { id: string; text: string }[];
}

const SEED: Contact[] = [
  { id: "C-1001", name: "Ada Lovelace", email: "ada@analytical.io", company: "Acme", notes: [] },
  { id: "C-1002", name: "Grace Hopper", email: "grace@cobol.dev", company: "Globex", notes: [] },
  { id: "C-1003", name: "Alan Turing", email: "alan@bletchley.uk", company: "Initech", notes: [] },
  { id: "C-1004", name: "Katherine Johnson", email: "kj@orbit.nasa", company: "Umbrella", notes: [] },
  { id: "C-1005", name: "Edsger Dijkstra", email: "ewd@shortest.path", company: "Acme", notes: [] },
];
const COMPANIES = ["Acme", "Globex", "Initech", "Umbrella"];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const layout = (title: string, body: string, csrf = "") => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="csrf-token" content="${csrf}"><title>${esc(title)} · TinyCRM</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1d1d1f}
 nav{display:flex;gap:1rem;align-items:center;margin-bottom:1.5rem} nav strong{margin-right:auto}
 table{width:100%;border-collapse:collapse} td,th{text-align:left;padding:.4rem;border-bottom:1px solid #ddd}
 label{display:block;margin:.8rem 0 .2rem} input,select,textarea{width:100%;padding:.4rem;font:inherit}
 button{margin-top:1rem;padding:.5rem 1rem;font:inherit} .muted{color:#888} .spinner{color:#888}
</style></head>
<body><nav><strong>TinyCRM</strong><a href="/">Contacts</a></nav>${body}</body></html>`;

export interface FixtureServer {
  url: string;
  close(): Promise<void>;
  setVariant(v: 1 | 2): void;
  /** Artificial API latency in ms (default 300). */
  setLatency(ms: number): void;
  /** API 2 retires /api/contacts writes (410 Gone) in favour of /api/v2/contacts; the UI follows. */
  setApiVersion(v: 1 | 2): void;
  /** HTTP requests served, by "METHOD path" (for measuring what an agent costs the site). */
  hits: Map<string, number>;
  contacts: Contact[];
}

export async function startFixtureServer(port = 0): Promise<FixtureServer> {
  const contacts: Contact[] = SEED.map((c) => ({ ...c }));
  let variant: 1 | 2 = 1;
  let latency = 300;
  let apiVersion: 1 | 2 = 1;
  let nextId = 1042;
  let nextNote = 1;
  const sessions = new Map<string, string>(); // sid -> csrf token
  const hits = new Map<string, number>();
  const writeBase = () => (apiVersion === 1 ? "/api/contacts" : "/api/v2/contacts");
  const later = (fn: () => void) => setTimeout(fn, latency);

  const listPage = (csrf: string) =>
    layout(
      "Contacts",
      `<h1>Contacts</h1>
<p><a href="/contacts/new">New contact</a></p>
<label for="q">Search contacts</label>
<input id="q" type="search" placeholder="Name or company">
<p id="status" class="spinner">Loading…</p>
<table><thead><tr><th>Name</th><th>Email</th><th>Company</th></tr></thead><tbody id="rows"></tbody></table>
<script>
 const rows = document.getElementById('rows'), status = document.getElementById('status');
 const esc = s => s.replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 let t;
 async function load(q) {
   status.textContent = 'Loading…';
   const res = await fetch('/api/contacts?q=' + encodeURIComponent(q));
   const data = await res.json();
   rows.innerHTML = data.map(c => '<tr><td><a href="/contacts/view?id=' + c.id + '">' + esc(c.name) + '</a></td><td>' + esc(c.email) + '</td><td>' + esc(c.company) + '</td></tr>').join('');
   status.textContent = data.length + ' contact(s)';
 }
 document.getElementById('q').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => load(e.target.value), 150); });
 load('');
</script>`,
      csrf,
    );

  const newPage = (csrf: string) => {
    const button =
      variant === 1
        ? `<button id="save" type="submit">Save contact</button>`
        : `<button id="submit-contact" type="submit">Create contact</button>`;
    return layout(
      "New contact",
      `<h1>New contact</h1>
<form id="f">
 <label for="name">Full name</label><input id="name" name="name" required>
 <label for="email">Email</label><input id="email" name="email" type="email" required>
 <label for="company">Company</label>
 <select id="company" name="company"><option value="">Choose…</option>${COMPANIES.map((c) => `<option>${c}</option>`).join("")}</select>
 <label for="notes">Notes</label><textarea id="notes" name="notes" rows="2"></textarea>
 ${button}
 <p id="msg" class="spinner"></p>
</form>
<script>
 document.getElementById('f').addEventListener('submit', async e => {
   e.preventDefault();
   const btn = e.target.querySelector('button'); btn.disabled = true;
   const msg = document.getElementById('msg'); msg.textContent = 'Saving…';
   const body = Object.fromEntries(new FormData(e.target));
   const csrf = document.querySelector('meta[name="csrf-token"]').content;
   const res = await fetch('${writeBase()}', { method: 'POST', headers: {'content-type':'application/json', 'x-csrf-token': csrf}, body: JSON.stringify(body) });
   if (!res.ok) { msg.textContent = 'Error: ' + (await res.text()); btn.disabled = false; return; }
   const c = await res.json();
   location.href = '/contacts/view?id=' + c.id + '&created=1';
 });
</script>`,
      csrf,
    );
  };

  const viewPage = (c: Contact | undefined, created: boolean, csrf: string) =>
    c
      ? layout(
          c.name,
          `${created ? '<p role="status">Contact created.</p>' : ""}
<h1>${esc(c.name)}</h1>
<dl><dt>Contact ID</dt><dd>${c.id}</dd><dt>Email</dt><dd>${esc(c.email)}</dd><dt>Company</dt><dd>${esc(c.company)}</dd></dl>
<h2>Notes</h2>
<ul id="notes">${c.notes.map((n) => `<li>${esc(n.text)}</li>`).join("")}</ul>
<form id="nf"><label for="note">Note</label><textarea id="note" name="text" rows="2"></textarea>
<button type="submit">Add note</button> <span id="nmsg" class="spinner"></span></form>
<p><a href="/">Back to contacts</a></p>
<script>
 document.getElementById('nf').addEventListener('submit', async e => {
   e.preventDefault();
   const text = document.getElementById('note').value, msg = document.getElementById('nmsg');
   msg.textContent = 'Saving…';
   const csrf = document.querySelector('meta[name="csrf-token"]').content;
   const res = await fetch('${writeBase()}/${c.id}/notes', { method: 'POST', headers: {'content-type':'application/json', 'x-csrf-token': csrf}, body: JSON.stringify({ text }) });
   if (!res.ok) { msg.textContent = 'Error: ' + (await res.text()); return; }
   const n = await res.json();
   const li = document.createElement('li'); li.textContent = n.text; document.getElementById('notes').appendChild(li);
   document.getElementById('note').value = ''; msg.textContent = 'Note added.';
 });
</script>`,
          csrf,
        )
      : layout("Not found", "<h1>Contact not found</h1>", csrf);

  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const json = (code: number, v: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    const key = `${req.method} ${u.pathname}`;
    hits.set(key, (hits.get(key) ?? 0) + 1);
    // Session cookie (HttpOnly, so page scripts never see it) and a per-session CSRF token.
    let sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (!sid || !sessions.has(sid)) {
      sid = randomBytes(12).toString("hex");
      sessions.set(sid, randomBytes(16).toString("hex"));
      res.setHeader("set-cookie", `sid=${sid}; HttpOnly; Path=/; SameSite=Lax`);
    }
    const csrf = sessions.get(sid)!;
    const html = (s: string) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(s);
    };
    if (req.method === "GET" && u.pathname === "/") return html(listPage(csrf));
    if (req.method === "GET" && u.pathname === "/contacts/new") return html(newPage(csrf));
    if (req.method === "GET" && u.pathname === "/contacts/view") {
      return html(viewPage(contacts.find((c) => c.id === u.searchParams.get("id")), u.searchParams.has("created"), csrf));
    }
    if (req.method === "POST" && req.headers["x-csrf-token"] !== csrf) return json(403, "missing or invalid CSRF token");
    if (req.method === "POST" && apiVersion === 2 && u.pathname.startsWith("/api/contacts")) {
      return json(410, "gone: use /api/v2/contacts");
    }
    const base = apiVersion === 1 ? "/api/contacts" : "/api/v2/contacts";
    const noteRoute = new RegExp(`^${base}/(C-\\d+)/notes$`).exec(u.pathname);
    if (req.method === "POST" && noteRoute) {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () =>
        later(() => {
          const c = contacts.find((x) => x.id === noteRoute[1]);
          if (!c) return json(404, "no such contact");
          try {
            const b = JSON.parse(body) as { text?: string };
            if (!b.text) return json(400, "text is required");
            const n = { id: `N-${nextNote++}`, text: b.text };
            c.notes.push(n);
            json(201, { ...n, contactId: c.id });
          } catch {
            json(400, "bad json");
          }
        }),
      );
      return;
    }
    if (req.method === "GET" && u.pathname === "/api/contacts") {
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      const hits = contacts.filter((c) => !q || c.name.toLowerCase().includes(q) || c.company.toLowerCase().includes(q));
      return later(() => json(200, hits));
    }
    if (req.method === "POST" && u.pathname === base) {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () =>
        later(() => {
          try {
            const b = JSON.parse(body) as Partial<Contact>;
            if (!b.name || !b.email || !b.company) return json(400, "name, email and company are required");
            const c: Contact = { id: `C-${nextId++}`, name: b.name, email: b.email, company: b.company, notes: [] };
            contacts.push(c);
            json(201, { id: c.id, name: c.name, email: c.email, company: c.company });
          } catch {
            json(400, "bad json");
          }
        }),
      );
      return;
    }
    res.writeHead(404).end("not found");
  });

  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise((r) => server.close(() => r())),
    setVariant: (v) => (variant = v),
    setLatency: (ms) => (latency = ms),
    setApiVersion: (v) => (apiVersion = v),
    hits,
    contacts,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.PORT ?? 4173);
  const s = await startFixtureServer(port);
  if (process.env.VARIANT === "2") s.setVariant(2);
  console.log(`TinyCRM fixture on ${s.url} (variant ${process.env.VARIANT ?? 1})`);
}
