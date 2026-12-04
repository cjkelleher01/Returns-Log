// Shared data API for the Returns Processing Portal.
// Replaces the Claude artifact database with Netlify Blobs (one JSON document, atomic updates).
import { getStore } from "@netlify/blobs";

const KEY = "state";
const COLLECTIONS = ["receipts", "completions", "config"];
const ID_RE = /^[A-Za-z0-9_\-.]{1,80}$/;
const empty = () => ({ receipts: {}, completions: {}, config: {} });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

export default async (req) => {
  // Optional shared access key: set PORTAL_KEY in Netlify site settings to require it.
  const need = Netlify.env.get("PORTAL_KEY");
  if (need && req.headers.get("x-portal-key") !== need) return json({ error: "unauthorized" }, 401);

  const store = getStore({ name: "returns-portal", consistency: "strong" });
  const parts = new URL(req.url).pathname
    .replace(/^\/api\/?/, "")
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);

  if (req.method === "GET" && parts[0] === "data") {
    const d = await store.get(KEY, { type: "json" });
    return json({ ...empty(), ...(d || {}) });
  }

  let body = null;
  if (req.method === "PUT" || req.method === "POST") {
    const text = await req.text();
    if (text.length > 4_000_000) return json({ error: "too large" }, 413);
    try { body = JSON.parse(text); } catch { return json({ error: "bad json" }, 400); }
    if (!isObj(body)) return json({ error: "bad body" }, 400);
  }

  const isDoc = parts[0] === "doc" && COLLECTIONS.includes(parts[1]) && ID_RE.test(parts[2] || "") && parts.length === 3;
  const isImport = parts[0] === "import" && req.method === "POST";
  if (!(isDoc && (req.method === "PUT" || req.method === "DELETE")) && !isImport) return json({ error: "not found" }, 404);

  // Read-modify-write with conditional writes so simultaneous saves never overwrite each other.
  for (let i = 0; i < 8; i++) {
    const cur = await store.getWithMetadata(KEY, { type: "json" });
    const data = { ...empty(), ...((cur && cur.data) || {}) };
    if (isImport) {
      if (isObj(body.receipts)) data.receipts = body.receipts;
      if (isObj(body.completions)) data.completions = body.completions;
      if (isObj(body.config)) data.config = body.config;
    } else if (parts[1] === "config") {
      data.config = req.method === "DELETE" ? {} : body;
    } else if (req.method === "DELETE") {
      delete data[parts[1]][parts[2]];
    } else {
      data[parts[1]][parts[2]] = body;
    }
    const opts = cur && cur.etag ? { onlyIfMatch: cur.etag } : { onlyIfNew: true };
    const res = await store.setJSON(KEY, data, opts);
    if (!res || res.modified !== false) return json({ ok: true });
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  }
  return json({ error: "busy, try again" }, 409);
};

export const config = { path: "/api/*" };
