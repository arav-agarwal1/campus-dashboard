// Mock ATS server for autofill tests.  Run: bun test/apply/mock-server.ts  (PORT env overrides 4400)
import { mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dir;
const FIXTURES = join(HERE, "fixtures");
const OUT = join(HERE, "out");
mkdirSync(OUT, { recursive: true });

// route name -> confirmation phrase
const FORMS: Record<string, { file: string; phrase: string; title: string }> = {
  "greenhouse-classic": { file: "greenhouse-classic.html", phrase: "Thank you for applying", title: "Greenhouse (classic)" },
  "greenhouse-new": { file: "greenhouse-new.html", phrase: "Thank you for applying", title: "Greenhouse (job-boards, React style)" },
  lever: { file: "lever.html", phrase: "Thank you for applying", title: "Lever" },
  ashby: { file: "ashby.html", phrase: "Your application was received", title: "Ashby" },
  generic: { file: "generic.html", phrase: "Thank you for applying", title: "Generic careers form" },
  captcha: { file: "captcha.html", phrase: "Thank you for applying", title: "Greenhouse (classic) + hCaptcha" },
  workday: { file: "workday.html", phrase: "Application submitted", title: "Workday (multi-step)" },
  signup: { file: "signup.html", phrase: "Account created", title: "Candidate account sign-up" },
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function add(obj: Record<string, unknown>, k: string, v: unknown) {
  if (k in obj) {
    const cur = obj[k];
    obj[k] = Array.isArray(cur) ? [...cur, v] : [cur, v];
  } else obj[k] = v;
}

async function record(name: string, req: Request) {
  const ct = req.headers.get("content-type") || "";
  const fields: Record<string, unknown> = {};
  const files: { field: string; name: string; size: number; type: string }[] = [];
  if (ct.includes("application/json")) {
    const body = (await req.json()) as Record<string, unknown>;
    for (const [k, v] of Object.entries(body)) fields[k] = v;
  } else if (ct.includes("multipart/form-data") || ct.includes("application/x-www-form-urlencoded")) {
    const fd = await req.formData();
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") add(fields, k, v);
      else files.push({ field: k, name: v.name, size: v.size, type: v.type });
    }
  } else {
    fields.__raw = await req.text();
  }
  const rec = { name, receivedAt: new Date().toISOString(), contentType: ct.split(";")[0], fields, files };
  await Bun.write(join(OUT, `${name}.json`), JSON.stringify(rec, null, 2));
  return rec;
}

function thanksPage(phrase: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(phrase)}</title></head>
<body style="font-family:sans-serif;max-width:640px;margin:60px auto"><h1 id="confirmation">${esc(phrase)}</h1>
<p>Your application to Acme Robotics was received.</p></body></html>`;
}

// NOTE: the project .env sets PORT=4321 (bun auto-loads it), so the dedicated MOCK_ATS_PORT var is used; default 4400.
const port = Number(process.env.MOCK_ATS_PORT) || 4400;

const server = Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/") {
      const items = Object.entries(FORMS)
        .map(([n, f]) => `<li><a href="/${n}">/${n}</a> - ${esc(f.title)} (<a href="/out/${n}">last submission</a>)</li>`)
        .join("");
      return new Response(`<!doctype html><meta charset="utf-8"><title>Mock ATS</title><h1>Mock ATS fixtures</h1><ul>${items}</ul>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    // stub for the captcha iframe so no external network is needed
    if (path.startsWith("/_stub/hcaptcha.com")) {
      return new Response(
        `<!doctype html><html><body style="margin:0;font:12px sans-serif">hCaptcha stub frame (offline)</body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }

    const sub = path.match(/^\/submit\/([\w-]+)$/);
    if (sub && req.method === "POST") {
      const name = sub[1];
      const form = FORMS[name];
      if (!form) return new Response("unknown form", { status: 404 });
      const rec = await record(name, req);
      const wantsJson = (req.headers.get("accept") || "").includes("application/json");
      if (wantsJson) {
        return Response.json({ ok: true, message: form.phrase, fieldCount: Object.keys(rec.fields).length, files: rec.files.length });
      }
      return new Response(thanksPage(form.phrase), { headers: { "content-type": "text/html; charset=utf-8" } });
    }

    const reset = path.match(/^\/reset\/([\w-]+)$/);
    if (reset && req.method === "POST") {
      rmSync(join(OUT, `${reset[1]}.json`), { force: true });
      return Response.json({ ok: true });
    }

    const out = path.match(/^\/out\/([\w-]+)$/);
    if (out && req.method === "GET") {
      const f = Bun.file(join(OUT, `${out[1]}.json`));
      if (!(await f.exists())) return Response.json({ error: "no submission recorded" }, { status: 404 });
      return new Response(f, { headers: { "content-type": "application/json" } });
    }

    const name = path.slice(1);
    if (req.method === "GET" && FORMS[name]) {
      const p = join(FIXTURES, FORMS[name].file);
      if (!existsSync(p)) return new Response("fixture missing", { status: 500 });
      return new Response(Bun.file(p), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(`mock ATS server on http://localhost:${server.port}`);
