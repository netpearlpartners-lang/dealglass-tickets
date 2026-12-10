/* Point d'entrée HTTP unique du service tickets.
   GET    /api/tickets                 liste (filtres : status, type, priority, partnerKey, dealId, assignee, q)
   GET    /api/tickets?id=…            un ticket et son fil
   GET    /api/tickets?meta=1          libellés (types, catégories, priorités, statuts)
   POST   /api/tickets                 créer un ticket
   POST   /api/tickets?id=…            action : reply, note, status, assign, update
   POST   /api/tickets?migrate=1       reprise des signalements (admin, { "dryRun": true|false }) */
import { loadConfig } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { createService } from "../lib/service.js";
import { HttpError, TYPES, CATEGORIES, PRIORITIES, STATUSES } from "../lib/rules.js";

export function createHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const service = deps.service || createService({ wix, config });

  const cors = origin => config.allowedOrigins.includes(origin) ? {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "Authorization,Content-Type,X-DG-Space",
    "access-control-max-age": "600",
    vary: "Origin"
  } : {};
  const json = (data, status, origin) => new Response(status === 204 ? null : JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...cors(origin) }
  });
  const fail = (e, origin) => {
    if (e instanceof HttpError) return json({ ok: false, error: e.code }, e.status, origin);
    console.error("DG_TICKETS", e?.message || e);
    return json({ ok: false, error: "erreur_interne" }, 500, origin);
  };
  const checkOrigin = req => {
    const origin = req.headers.get("origin") || "";
    if (!config.allowedOrigins.includes(origin)) throw new HttpError(403, "origine_non_autorisee");
    return origin;
  };
  async function readBody(req) {
    const raw = await req.text();
    if (raw.length > 20000) throw new HttpError(413, "requete_trop_grande");
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw new HttpError(400, "json_invalide"); }
  }

  return {
    async OPTIONS(req) {
      const origin = req.headers.get("origin") || "";
      return json(null, config.allowedOrigins.includes(origin) ? 204 : 403, origin);
    },
    async GET(req) {
      let origin = "";
      try {
        origin = checkOrigin(req);
        const url = new URL(req.url);
        if (url.searchParams.get("meta") === "1") return json({ ok: true, types: TYPES, categories: CATEGORIES, priorities: PRIORITIES, statuses: STATUSES }, 200, origin);
        const user = await identify(req, wix, config);
        const id = url.searchParams.get("id");
        if (id) return json({ ok: true, ...(await service.get(user, id)) }, 200, origin);
        const filters = Object.fromEntries(["status", "type", "priority", "partnerKey", "dealId", "assignee", "q"].map(k => [k, url.searchParams.get(k) || ""]));
        return json({ ok: true, role: user.role, ...(await service.list(user, filters)) }, 200, origin);
      } catch (e) { return fail(e, origin); }
    },
    async POST(req) {
      let origin = "";
      try {
        origin = checkOrigin(req);
        const url = new URL(req.url);
        const user = await identify(req, wix, config);
        const body = await readBody(req);
        if (url.searchParams.get("migrate") === "1") return json({ ok: true, ...(await service.migrateLegacy(user, { dryRun: body.dryRun !== false })) }, 200, origin);
        const id = url.searchParams.get("id");
        if (id) return json({ ok: true, ...(await service.act(user, id, body)) }, 200, origin);
        return json({ ok: true, ...(await service.create(user, body)) }, 201, origin);
      } catch (e) { return fail(e, origin); }
    }
  };
}

const handler = createHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
export const POST = req => handler.POST(req);
