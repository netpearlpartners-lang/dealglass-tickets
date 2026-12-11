/* Factures automatiques des recharges de solde payées par carte (dont « Payer la différence »).
   Déclencheur : webhook Stripe checkout.session.completed / checkout.session.async_payment_succeeded
   d'une session de recharge (metadata.dg_wallet_topup = "1"), payée.
   Résultat : facture Stripe « Achat de crédits DEAL », marquée payée, envoyée par e-mail au centre.
   Les DEAL payés avec le solde ne sont pas refacturés (décision de Chris du 11/12/2026). */
import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://api.stripe.com/v1";
const TOLERANCE_S = 300;

export class WebhookError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

/* Vérifie l'en-tête Stripe-Signature (t=…,v1=…) : HMAC-SHA256 de "t.corps" avec le secret du webhook. */
export function verifySignature(rawBody, header, secret, nowS = Math.floor(Date.now() / 1000)) {
  if (!secret) throw new WebhookError(500, "secret_webhook_absent");
  const parts = String(header || "").split(",").map(x => x.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isSafeInteger(t) || !signatures.length) throw new WebhookError(400, "signature_absente");
  if (Math.abs(nowS - t) > TOLERANCE_S) throw new WebhookError(400, "signature_perimee");
  const expected = createHmac("sha256", secret).update(t + "." + rawBody, "utf8").digest();
  const ok = signatures.some(sig => {
    const given = Buffer.from(sig, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new WebhookError(400, "signature_invalide");
}

/* Petite couche d'appel Stripe (formulaire encodé, clé restreinte lue dans l'environnement). */
export function createStripe(key, fetchImpl = fetch) {
  if (!key) throw new WebhookError(500, "cle_stripe_absente");
  const encode = (obj, prefix = "", out = new URLSearchParams()) => {
    for (const [k, v] of Object.entries(obj || {})) {
      if (v === undefined || v === null) continue;
      const name = prefix ? prefix + "[" + k + "]" : k;
      if (typeof v === "object") encode(v, name, out); else out.append(name, String(v));
    }
    return out;
  };
  return async function stripe(method, path, params, idempotencyKey) {
    const headers = { Authorization: "Bearer " + key, "Stripe-Version": "2024-06-20" };
    let url = API + path, body;
    if (method === "GET") { const q = encode(params).toString(); if (q) url += "?" + q; }
    else { body = encode(params).toString(); headers["Content-Type"] = "application/x-www-form-urlencoded"; }
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const r = await fetchImpl(url, { method, headers, body });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new WebhookError(502, "stripe_" + (data?.error?.code || data?.error?.type || r.status));
      e.detail = data?.error?.message || "";
      throw e;
    }
    return data;
  };
}

const parisDate = s => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(s * 1000));

/* Ne retient que les sessions de recharge réellement payées, en euros. */
export function topupFromEvent(event) {
  if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event?.type)) return null;
  const s = event.data?.object || {};
  if (s.object !== "checkout.session" || s.metadata?.dg_wallet_topup !== "1") return null;
  if (s.mode !== "payment" || s.payment_status !== "paid" || s.currency !== "eur") return null;
  const amount = Number(s.amount_total);
  const topupId = String(s.metadata?.dg_wallet_topup_id || s.client_reference_id || "");
  if (!Number.isSafeInteger(amount) || amount <= 0 || !/^[A-Za-z0-9-]{8,80}$/.test(topupId)) return null;
  const email = String(s.customer_details?.email || s.customer_email || "").trim();
  return {
    topupId, amount, email,
    name: String(s.customer_details?.name || "").trim(),
    customer: typeof s.customer === "string" ? s.customer : "",
    partnerKey: String(s.metadata?.partner_key || ""),
    sessionId: String(s.id || ""),
    paymentIntent: typeof s.payment_intent === "string" ? s.payment_intent : "",
    created: Number(s.created) || Math.floor(Date.now() / 1000)
  };
}

async function findCustomer(stripe, t) {
  if (t.customer) return t.customer;
  if (!t.email) throw new WebhookError(422, "email_client_absent");
  const list = await stripe("GET", "/customers", { email: t.email, limit: 10 });
  const all = (list.data || []).filter(c => !c.deleted);
  const best = all.find(c => t.partnerKey && c.metadata?.partner_key === t.partnerKey) || all[0];
  if (best) return best.id;
  const created = await stripe("POST", "/customers", {
    email: t.email, name: t.name || t.email, preferred_locales: ["fr"],
    metadata: { partner_key: t.partnerKey }
  }, "dg-topup-customer-" + t.topupId);
  return created.id;
}

async function findInvoice(stripe, t) {
  const found = await stripe("GET", "/invoices/search", { query: "metadata['dg_wallet_topup_id']:'" + t.topupId + "'", limit: 5 });
  return (found.data || []).find(i => i.status !== "void") || null;
}

/* Crée (ou termine) la facture d'une recharge. Rejouable sans doublon : recherche préalable + clés d'idempotence. */
export async function invoiceTopup(stripe, t) {
  let invoice = await findInvoice(stripe, t);
  if (!invoice) {
    const customer = await findCustomer(stripe, t);
    invoice = await stripe("POST", "/invoices", {
      customer, currency: "eur", collection_method: "send_invoice", days_until_due: 1,
      auto_advance: false, pending_invoice_items_behavior: "exclude",
      description: "Achat de crédits DEAL — recharge par carte du " + parisDate(t.created),
      footer: "DEALGLASS PARTNER — Le réseau des pros de l'auto.\nwww.partner-dealglass.center",
      metadata: { dg_wallet_topup_id: t.topupId, partner_key: t.partnerKey, checkout_session: t.sessionId, payment_intent: t.paymentIntent }
    }, "dg-topup-invoice-" + t.topupId);
  }
  /* Brouillon sans ligne (création interrompue) : la ligne est ajoutée une seule fois grâce à la clé d'idempotence. */
  if (invoice.status === "draft" && Number(invoice.total) !== t.amount) {
    await stripe("POST", "/invoiceitems", {
      customer: invoice.customer, invoice: invoice.id, currency: "eur", amount: t.amount,
      description: "Achat de crédits DEAL (solde partenaire)"
    }, "dg-topup-item-" + t.topupId);
    invoice = await stripe("GET", "/invoices/" + invoice.id);
    if (Number(invoice.total) !== t.amount) throw new WebhookError(502, "montant_facture_incoherent");
  }
  if (invoice.status === "draft") invoice = await stripe("POST", "/invoices/" + invoice.id + "/finalize", { auto_advance: false }, "dg-topup-finalize-" + t.topupId);
  if (invoice.status === "open") invoice = await stripe("POST", "/invoices/" + invoice.id + "/pay", { paid_out_of_band: true }, "dg-topup-pay-" + t.topupId);
  if (invoice.status !== "paid") throw new WebhookError(502, "facture_non_payee_" + invoice.status);
  if (invoice.metadata?.dg_sent !== "1") {
    await stripe("POST", "/invoices/" + invoice.id + "/send", {}, "dg-topup-send-" + t.topupId);
    invoice = await stripe("POST", "/invoices/" + invoice.id, { metadata: { dg_sent: "1" } });
  }
  return { invoiceId: invoice.id, number: invoice.number, amount: t.amount };
}
