/* Fiches clients pour l'équipe DEALGLASS (site France, en-tête X-DG-Space: team).
   GET  /api/clients?q=texte          → clients connus (téléphone, nom ou e-mail), 8 au plus
   GET  /api/clients?id=<contactId>   → fiche : coordonnées, DEAL, véhicules et assurances connus, préremplissage
   POST /api/clients {action:"update", contactId, …coordonnées} → met à jour le contact Wix avec ce qui a changé */
import { loadConfig } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { HttpError } from "../lib/rules.js";
import { createClients } from "../lib/clients.js";

const MAX_BODY = 6000;

export function createClientsHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const svc = deps.svc || createClients({ wix });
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
    console.error("DG_CLIENTS", e?.message || e);
    return json({ ok: false, error: "erreur_interne" }, 500, origin);
  };
  const checkOrigin = req => {
    const origin = req.headers.get("origin") || "";
    if (!config.allowedOrigins.includes(origin)) throw new HttpError(403, "origine_non_autorisee");
    return origin;
  };
  return {
    async OPTIONS(req) {
      const origin = req.headers.get("origin") || "";
      return json(null, config.allowedOrigins.includes(origin) ? 204 : 403, origin);
    },
    async GET(req) {
      let origin = "";
      try {
        origin = checkOrigin(req);
        const user = await identify(req, wix, config);
        const p = new URL(req.url).searchParams;
        if (p.get("id")) return json({ ok: true, ...(await svc.get(user, p.get("id"))) }, 200, origin);
        return json({ ok: true, clients: await svc.search(user, p.get("q") || "") }, 200, origin);
      } catch (e) { return fail(e, origin); }
    },
    async POST(req) {
      let origin = "";
      try {
        origin = checkOrigin(req);
        const user = await identify(req, wix, config);
        const raw = await req.text();
        if (raw.length > MAX_BODY) throw new HttpError(413, "requete_trop_grande");
        let b = {};
        try { b = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json_invalide"); }
        if (b.action === "update") return json({ ok: true, ...(await svc.update(user, b)) }, 200, origin);
        throw new HttpError(400, "action_inconnue");
      } catch (e) { return fail(e, origin); }
    }
  };
}

const handler = createClientsHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
export const POST = req => handler.POST(req);
