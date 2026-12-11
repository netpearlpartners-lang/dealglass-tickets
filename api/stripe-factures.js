/* Webhook Stripe : facture automatique des recharges de solde payées par carte.
   POST /api/stripe-factures   (appelé uniquement par Stripe, signature vérifiée)
   Variables Vercel : STRIPE_INVOICES_KEY (clé restreinte : Factures et Clients en écriture),
                      STRIPE_INVOICES_WEBHOOK_SECRET (secret de signature du webhook).
   Sans ces variables, le service ne fait rien et répond 503. */
import { verifySignature, createStripe, topupFromEvent, invoiceTopup, WebhookError } from "../lib/stripe-invoices.js";

export function createInvoiceHandler(deps = {}) {
  const env = deps.env || process.env;
  const json = (data, status) => new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
  return {
    async POST(req) {
      try {
        const secret = env.STRIPE_INVOICES_WEBHOOK_SECRET || "";
        const key = env.STRIPE_INVOICES_KEY || "";
        if (!secret || !key) return json({ ok: false, error: "service_non_configure" }, 503);
        const raw = await req.text();
        if (raw.length > 500000) return json({ ok: false, error: "requete_trop_grande" }, 413);
        verifySignature(raw, req.headers.get("stripe-signature"), secret, deps.nowS);
        let event;
        try { event = JSON.parse(raw); } catch { return json({ ok: false, error: "json_invalide" }, 400); }
        if (event.livemode !== true && env.STRIPE_INVOICES_ALLOW_TEST !== "true") return json({ ok: true, ignored: "mode_test" }, 200);
        const topup = topupFromEvent(event);
        if (!topup) return json({ ok: true, ignored: true }, 200);
        const stripe = deps.stripe || createStripe(key);
        const result = await invoiceTopup(stripe, topup);
        console.log("DG_FACTURE_RECHARGE_OK", result.number || result.invoiceId, topup.amount);
        return json({ ok: true, ...result }, 200);
      } catch (e) {
        const status = e instanceof WebhookError ? e.status : 500;
        console.error("DG_FACTURE_RECHARGE", e?.code || e?.message || e, e?.detail || "");
        return json({ ok: false, error: e?.code || "erreur_interne" }, status);
      }
    }
  };
}

const handler = createInvoiceHandler();
export const POST = req => handler.POST(req);
