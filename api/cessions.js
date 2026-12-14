/* Cessions de créance des centres (appli Partner, en-tête X-DG-Space: partner).
   GET  /api/cessions                          liste des dossiers du centre
   GET  /api/cessions?id=…                     un dossier et la liste de ses pièces
   GET  /api/cessions?fromDeal=…               pré-remplissage depuis un DEAL payé du centre
   GET  /api/cessions?doc=…&part=n             un morceau d'une pièce justificative
   GET  /api/cessions?centre=1                 informations société du centre (cessionnaire)
   GET  /api/cessions?assureurs=1              assurances du centre (nom + e-mail sinistres)
   GET  /api/cessions?access=1                 mode test de la rubrique pour ce centre (lié au compte)
   POST /api/cessions { action, … }            save | remove | sign | sent | upload | removeDoc | photosForDeal |
                                               saveCentre | saveAssureur | removeAssureur */
import { loadConfig } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { HttpError } from "../lib/rules.js";
import { createCessions } from "../lib/cessions.js";

const MAX_BODY = 420000;

export function createCessionsHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const svc = deps.service || createCessions({ wix });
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
    console.error("DG_CESSIONS", e?.message || e);
    return json({ ok: false, error: "erreur_interne" }, 500, origin);
  };
  const checkOrigin = req => {
    const origin = req.headers.get("origin") || "";
    if (!config.allowedOrigins.includes(origin)) throw new HttpError(403, "origine_non_autorisee");
    return origin;
  };
  const clientIp = req => String(req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "").split(",")[0].trim();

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
        if (p.get("centre") === "1") return json({ ok: true, ...(await svc.centre(user)) }, 200, origin);
        if (p.get("access") === "1") return json({ ok: true, ...(await svc.access(user)) }, 200, origin);
        if (p.get("assureurs") === "1") return json({ ok: true, assureurs: await svc.assureurs(user) }, 200, origin);
        if (p.get("fromDeal")) return json({ ok: true, ...(await svc.fromDeal(user, p.get("fromDeal"))) }, 200, origin);
        if (p.get("doc")) return json({ ok: true, ...(await svc.docPart(user, p.get("doc"), p.get("part") || 0)) }, 200, origin);
        if (p.get("id")) return json({ ok: true, ...(await svc.get(user, p.get("id"))) }, 200, origin);
        return json({ ok: true, dossiers: await svc.list(user) }, 200, origin);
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
        const ok = (data, status = 200) => json({ ok: true, ...data }, status, origin);
        switch (b.action) {
          case "save": return ok(await svc.save(user, b.dossier || {}), b.dossier?.id ? 200 : 201);
          case "remove": return ok(await svc.remove(user, b.id));
          case "sign": return ok(await svc.sign(user, b.id, b, { ip: clientIp(req) }));
          case "sent": return ok(await svc.markSent(user, b.id, b.email));
          case "upload": return ok(await svc.uploadPart(user, b));
          case "removeDoc": return ok(await svc.removeDoc(user, b.docId));
          case "photosForDeal": return ok(await svc.forDeal(user, b.dealId));
          case "testAccess": return ok(await svc.setTestAccess(user, b.on === true));
          case "saveCentre": return ok(await svc.saveCentre(user, b.centre || {}));
          case "saveAssureur": return ok({ assureurs: await svc.saveAssureur(user, b.assureur || {}) });
          case "removeAssureur": return ok({ assureurs: await svc.removeAssureur(user, b.id) });
          default: throw new HttpError(400, "action_inconnue");
        }
      } catch (e) { return fail(e, origin); }
    }
  };
}

const handler = createCessionsHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
export const POST = req => handler.POST(req);
