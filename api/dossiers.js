/* Informations véhicule des DEAL d'un centre, visibles AVANT acceptation (appli Partner).
   GET /api/dossiers?ids=id1,id2,…   (en-tête X-DG-Space: partner)
   Renvoie, pour les seuls DEAL attribués à ce centre : immatriculation, modèle et assurance
   (véhicules 1 à 3). Jamais le nom, le téléphone, l'e-mail ni l'adresse du client.
   Décision de Chris du 11/12/2026 : le centre doit voir l'immatriculation et l'assurance avant d'accepter. */
import { loadConfig, COLLECTIONS } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { HttpError } from "../lib/rules.js";

const VISIBLE_STATUSES = new Set(["assigned", "accepted", "paid", "realized", "done", "completed"]);
const FIELDS = ["plate", "vehicle", "insurance", "plate2", "vehicle2", "insurance2", "plate3", "vehicle3", "insurance3"];
const clean = v => typeof v === "string" ? v.trim().slice(0, 80) : "";

export function vehicleInfo(deal) {
  const out = {};
  for (const f of FIELDS) { const v = clean(deal[f]); if (v) out[f] = v; }
  return out;
}

export function createDossiersHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const cors = origin => config.allowedOrigins.includes(origin) ? {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,OPTIONS",
    "access-control-allow-headers": "Authorization,Content-Type,X-DG-Space",
    "access-control-max-age": "600",
    vary: "Origin"
  } : {};
  const json = (data, status, origin) => new Response(status === 204 ? null : JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...cors(origin) }
  });
  return {
    async OPTIONS(req) {
      const origin = req.headers.get("origin") || "";
      return json(null, config.allowedOrigins.includes(origin) ? 204 : 403, origin);
    },
    async GET(req) {
      let origin = "";
      try {
        origin = req.headers.get("origin") || "";
        if (!config.allowedOrigins.includes(origin)) throw new HttpError(403, "origine_non_autorisee");
        const user = await identify(req, wix, config);
        if (user.role !== "partner") throw new HttpError(403, "reserve_aux_centres");
        const ids = [...new Set(String(new URL(req.url).searchParams.get("ids") || "").split(",").map(x => x.trim()).filter(x => /^[A-Za-z0-9-]{8,64}$/.test(x)))].slice(0, 60);
        if (!ids.length) return json({ ok: true, deals: {} }, 200, origin);
        const wanted = new Set(ids);
        const rows = await wix.queryAll(COLLECTIONS.deals, { assignedPartnerKey: user.partnerKey });
        const deals = {};
        for (const row of rows) {
          if (!wanted.has(row.id) || row.assignedPartnerKey !== user.partnerKey) continue;
          if (!VISIBLE_STATUSES.has(String(row.status || "").toLowerCase())) continue;
          deals[row.id] = vehicleInfo(row);
        }
        return json({ ok: true, deals }, 200, origin);
      } catch (e) {
        if (e instanceof HttpError) return json({ ok: false, error: e.code }, e.status, origin);
        console.error("DG_DOSSIERS", e?.message || e);
        return json({ ok: false, error: "erreur_interne" }, 500, origin);
      }
    }
  };
}

const handler = createDossiersHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
