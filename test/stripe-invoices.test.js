import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createInvoiceHandler } from "../api/stripe-factures.js";
import { verifySignature, topupFromEvent, invoiceTopup } from "../lib/stripe-invoices.js";

const SECRET = "whsec_test_secret";
const NOW = 1797000000;

function sign(body, t = NOW, secret = SECRET) {
  return "t=" + t + ",v1=" + createHmac("sha256", secret).update(t + "." + body).digest("hex");
}
function sessionEvent(over = {}, meta = {}) {
  return {
    id: "evt_1", type: "checkout.session.completed", livemode: true,
    data: { object: {
      object: "checkout.session", id: "cs_live_1", mode: "payment", payment_status: "paid", currency: "eur",
      amount_total: 15400, created: NOW, customer: null, payment_intent: "pi_1", client_reference_id: "b3248016-cd8c-4035-b876-58a121b23424",
      customer_details: { email: "christiandx@hotmail.fr", name: "Christian Da Costa" },
      metadata: { dg_wallet_topup: "1", dg_wallet_topup_id: "b3248016-cd8c-4035-b876-58a121b23424", partner_key: "crm-0acd", amount_cents: "15400", ...meta },
      ...over
    } }
  };
}

/* Faux Stripe : garde les factures en mémoire et respecte les clés d'idempotence. */
function fakeStripe({ customers = [], failOnce = null } = {}) {
  const invoices = [], calls = [], seen = new Map();
  let n = 0, failed = false;
  const stripe = async (method, path, params = {}, key) => {
    calls.push({ method, path, params, key });
    if (key && seen.has(key)) return seen.get(key);
    if (failOnce && !failed && path.endsWith(failOnce)) { failed = true; throw Object.assign(new Error("panne"), { status: 502, code: "stripe_panne" }); }
    let out;
    if (method === "GET" && path === "/customers") out = { data: customers.filter(c => c.email === params.email) };
    else if (method === "POST" && path === "/customers") { out = { id: "cus_new", ...params }; customers.push(out); }
    else if (method === "GET" && path === "/invoices/search") {
      const id = /'([^']+)'$/.exec(params.query)[1];
      out = { data: invoices.filter(i => i.metadata.dg_wallet_topup_id === id) };
    } else if (method === "POST" && path === "/invoices") {
      out = { id: "in_" + (++n), status: "draft", total: 0, number: null, customer: params.customer, metadata: { ...params.metadata }, params };
      invoices.push(out);
    } else if (method === "POST" && path === "/invoiceitems") {
      const inv = invoices.find(i => i.id === params.invoice); inv.total += Number(params.amount); out = { id: "ii_" + n };
    } else if (method === "GET" && path.startsWith("/invoices/")) out = invoices.find(i => i.id === path.split("/")[2]);
    else if (method === "POST" && path.endsWith("/finalize")) { const inv = invoices.find(i => i.id === path.split("/")[2]); inv.status = "open"; inv.number = "DG-000" + n; out = inv; }
    else if (method === "POST" && path.endsWith("/pay")) { const inv = invoices.find(i => i.id === path.split("/")[2]); inv.status = "paid"; out = inv; }
    else if (method === "POST" && path.endsWith("/send")) { const inv = invoices.find(i => i.id === path.split("/")[2]); inv.sentCount = (inv.sentCount || 0) + 1; out = inv; }
    else if (method === "POST" && /^\/invoices\/[^/]+$/.test(path)) { const inv = invoices.find(i => i.id === path.split("/")[2]); Object.assign(inv.metadata, params.metadata); out = inv; }
    else throw new Error("appel inattendu " + method + " " + path);
    const snapshot = JSON.parse(JSON.stringify(out));
    if (key) seen.set(key, snapshot);
    return snapshot;
  };
  return { stripe, invoices, calls, customers };
}

test("signature : valide, falsifiée, périmée, absente", () => {
  const body = JSON.stringify({ a: 1 });
  assert.doesNotThrow(() => verifySignature(body, sign(body), SECRET, NOW));
  assert.throws(() => verifySignature(body + " ", sign(body), SECRET, NOW), /signature_invalide/);
  assert.throws(() => verifySignature(body, sign(body, NOW, "autre"), SECRET, NOW), /signature_invalide/);
  assert.throws(() => verifySignature(body, sign(body, NOW - 1000), SECRET, NOW), /signature_perimee/);
  assert.throws(() => verifySignature(body, "", SECRET, NOW), /signature_absente/);
});

test("seules les recharges payées en euros sont retenues", () => {
  assert.equal(topupFromEvent(sessionEvent()).amount, 15400);
  assert.equal(topupFromEvent(sessionEvent({}, { dg_wallet_topup: undefined })), null, "paiement de DEAL ignoré");
  assert.equal(topupFromEvent(sessionEvent({ payment_status: "unpaid" })), null);
  assert.equal(topupFromEvent(sessionEvent({ currency: "usd" })), null);
  assert.equal(topupFromEvent({ ...sessionEvent(), type: "invoice.paid" }), null);
  const async = { ...sessionEvent(), type: "checkout.session.async_payment_succeeded" };
  assert.equal(topupFromEvent(async).topupId, "b3248016-cd8c-4035-b876-58a121b23424");
});

test("facture créée, marquée payée et envoyée au client existant", async () => {
  const fake = fakeStripe({ customers: [{ id: "cus_ViD2altzJhVnWM", email: "christiandx@hotmail.fr", metadata: {} }] });
  const r = await invoiceTopup(fake.stripe, topupFromEvent(sessionEvent()));
  assert.equal(fake.invoices.length, 1);
  const inv = fake.invoices[0];
  assert.equal(inv.customer, "cus_ViD2altzJhVnWM");
  assert.equal(inv.total, 15400);
  assert.equal(inv.status, "paid");
  assert.equal(inv.sentCount, 1);
  assert.equal(inv.metadata.dg_sent, "1");
  assert.match(inv.params.description, /^Achat de crédits DEAL — recharge par carte du \d\d\/\d\d\/\d{4}$/);
  assert.equal(inv.params.collection_method, "send_invoice");
  assert.equal(r.amount, 15400);
  assert.ok(fake.calls.some(c => c.path.endsWith("/pay") && c.params.paid_out_of_band === true));
});

test("rejouer le même événement ne crée ni double facture ni double envoi", async () => {
  const fake = fakeStripe({ customers: [{ id: "cus_1", email: "christiandx@hotmail.fr", metadata: {} }] });
  const t = topupFromEvent(sessionEvent());
  await invoiceTopup(fake.stripe, t);
  await invoiceTopup(fake.stripe, t);
  assert.equal(fake.invoices.length, 1);
  assert.equal(fake.invoices[0].sentCount, 1);
});

test("reprise après panne pendant la finalisation : une seule facture, montant juste", async () => {
  const fake = fakeStripe({ customers: [{ id: "cus_1", email: "christiandx@hotmail.fr", metadata: {} }], failOnce: "/finalize" });
  const t = topupFromEvent(sessionEvent());
  await assert.rejects(() => invoiceTopup(fake.stripe, t));
  await invoiceTopup(fake.stripe, t);
  assert.equal(fake.invoices.length, 1);
  assert.equal(fake.invoices[0].total, 15400);
  assert.equal(fake.invoices[0].status, "paid");
  assert.equal(fake.invoices[0].sentCount, 1);
});

test("client introuvable : créé avec l'e-mail du paiement ; préférence au client du même centre", async () => {
  const fake = fakeStripe();
  await invoiceTopup(fake.stripe, topupFromEvent(sessionEvent()));
  assert.equal(fake.invoices[0].customer, "cus_new");
  const fake2 = fakeStripe({ customers: [
    { id: "cus_a", email: "christiandx@hotmail.fr", metadata: {} },
    { id: "cus_b", email: "christiandx@hotmail.fr", metadata: { partner_key: "crm-0acd" } }
  ] });
  await invoiceTopup(fake2.stripe, topupFromEvent(sessionEvent()));
  assert.equal(fake2.invoices[0].customer, "cus_b");
});

test("point d'entrée : non configuré, signature, mode test, événement ignoré, succès", async () => {
  const body = JSON.stringify(sessionEvent());
  const req = (b = body, sig = sign(b)) => new Request("https://x/api/stripe-factures", { method: "POST", body: b, headers: { "stripe-signature": sig } });
  assert.equal((await createInvoiceHandler({ env: {} }).POST(req())).status, 503);
  const env = { STRIPE_INVOICES_KEY: "rk_test_x", STRIPE_INVOICES_WEBHOOK_SECRET: SECRET };
  const fake = fakeStripe({ customers: [{ id: "cus_1", email: "christiandx@hotmail.fr", metadata: {} }] });
  const h = createInvoiceHandler({ env, nowS: NOW, stripe: fake.stripe });
  assert.equal((await h.POST(req(body, sign(body, NOW, "faux")))).status, 400);
  const testBody = JSON.stringify({ ...sessionEvent(), livemode: false });
  assert.deepEqual(await (await h.POST(req(testBody))).json(), { ok: true, ignored: "mode_test" });
  const dealBody = JSON.stringify(sessionEvent({}, { dg_wallet_topup: undefined }));
  assert.equal((await (await h.POST(req(dealBody))).json()).ignored, true);
  const ok = await h.POST(req());
  assert.equal(ok.status, 200);
  assert.equal(fake.invoices.length, 1);
  assert.equal(fake.invoices[0].status, "paid");
});

test("appel Stripe : formulaire encodé, idempotence, erreur lisible", async () => {
  const { createStripe } = await import("../lib/stripe-invoices.js");
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes("/fail")) return new Response(JSON.stringify({ error: { code: "resource_missing", message: "x" } }), { status: 404 });
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  };
  const stripe = createStripe("rk_live_x", fetchImpl);
  await stripe("POST", "/customers", { email: "a@b.fr", preferred_locales: ["fr"], metadata: { partner_key: "k" }, skip: null }, "cle-1");
  const p = new URLSearchParams(seen[0].init.body);
  assert.equal(p.get("email"), "a@b.fr");
  assert.equal(p.get("preferred_locales[0]"), "fr");
  assert.equal(p.get("metadata[partner_key]"), "k");
  assert.equal(p.has("skip"), false);
  assert.equal(seen[0].init.headers["Idempotency-Key"], "cle-1");
  assert.equal(seen[0].init.headers.Authorization, "Bearer rk_live_x");
  await stripe("GET", "/invoices/search", { query: "metadata['x']:'y'", limit: 5 });
  assert.match(seen[1].url, /\/v1\/invoices\/search\?query=metadata%5B%27x%27%5D%3A%27y%27&limit=5$/);
  await assert.rejects(() => stripe("GET", "/fail"), e => e.code === "stripe_resource_missing");
});
