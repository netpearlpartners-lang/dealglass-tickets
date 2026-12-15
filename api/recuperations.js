/* Récupération d'un DEAL : décision d'impact sur le score du centre (administrateur seulement, site France).
   GET  /api/recuperations            → liste des motifs (impact par défaut)
   POST /api/recuperations {action:"decide", dealId, partnerKey, partnerName, reasonCode, reason, impact, wasAccepted, outOfZone, recoveryRef}
   En-tête X-DG-Space: team. À appeler APRÈS la récupération faite par le serveur de paiement. */
import { loadConfig } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { HttpError } from "../lib/rules.js";
import { createRecoveries } from "../lib/recoveries.js";

const MAX_BODY = 8000;

export function createRecoveriesHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const svc = deps.svc || createRecoveries({ wix, clock: deps.clock });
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
    console.error("DG_RECUPERATIONS", e?.message || e);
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
        const view = new URL(req.url).searchParams.get("view");
        if (view === "echecs") return json({ ok: true, failures: await svc.failures(user) }, 200, origin);
        if (view === "montants") return json({ ok: true, amounts: await svc.amounts(user) }, 200, origin);
        if (user.role !== "admin") throw new HttpError(403, "reserve_administrateur");
        return json({ ok: true, reasons: svc.reasons() }, 200, origin);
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
        if (b.action === "decide") return json({ ok: true, ...(await svc.decide(user, b)) }, 200, origin);
        if (b.action === "revoke_realization") return json({ ok: true, ...(await svc.revokeRealization(user, b)) }, 200, origin);
        if (b.action === "restore_realization") return json({ ok: true, ...(await svc.restoreRealization(user, b)) }, 200, origin);
        throw new HttpError(400, "action_inconnue");
      } catch (e) { return fail(e, origin); }
    }
  };
}

const handler = createRecoveriesHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
export const POST = req => handler.POST(req);
