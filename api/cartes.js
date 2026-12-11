/* Cartes bancaires enregistrées d'un centre (appli Partner, en-tête X-DG-Space: partner).
   GET  /api/cartes                         liste des cartes (marque, 4 derniers chiffres, expiration) et limite
   POST /api/cartes  { action: "add" }      lien vers la page Stripe sécurisée pour enregistrer une carte
   POST /api/cartes  { action: "remove", id } supprimer une carte du centre */
import { loadConfig } from "../lib/config.js";
import { createWix } from "../lib/wix.js";
import { identify } from "../lib/auth.js";
import { HttpError } from "../lib/rules.js";
import { createStripe, WebhookError } from "../lib/stripe-invoices.js";
import { createCards } from "../lib/cards.js";

export function createCardsHandler(deps = {}) {
  const config = deps.config || loadConfig();
  const wix = deps.wix || createWix(config);
  const getCards = () => deps.cards || createCards({ wix, stripe: deps.stripe || createStripe(config.stripeKey), config });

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
    if (e instanceof HttpError || e instanceof WebhookError) {
      if (e instanceof WebhookError) console.error("DG_CARTES", e.code, e.detail || "");
      return json({ ok: false, error: e.code }, e.status, origin);
    }
    console.error("DG_CARTES", e?.message || e);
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
        if (!config.stripeKey) throw new HttpError(503, "service_non_configure");
        const user = await identify(req, wix, config);
        return json({ ok: true, ...(await getCards().list(user)) }, 200, origin);
      } catch (e) { return fail(e, origin); }
    },
    async POST(req) {
      let origin = "";
      try {
        origin = checkOrigin(req);
        if (!config.stripeKey) throw new HttpError(503, "service_non_configure");
        const user = await identify(req, wix, config);
        const raw = await req.text();
        if (raw.length > 2000) throw new HttpError(413, "requete_trop_grande");
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "json_invalide"); }
        const cards = getCards();
        if (body.action === "add") {
          const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
          const member = await wix.currentMember(token);
          return json({ ok: true, ...(await cards.add(user, member.email)) }, 200, origin);
        }
        if (body.action === "remove") return json({ ok: true, ...(await cards.remove(user, body.id)) }, 200, origin);
        throw new HttpError(400, "action_inconnue");
      } catch (e) { return fail(e, origin); }
    }
  };
}

const handler = createCardsHandler();
export const OPTIONS = req => handler.OPTIONS(req);
export const GET = req => handler.GET(req);
export const POST = req => handler.POST(req);
