import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../lib/config.js";
import { createCards, LINKS } from "../lib/cards.js";
import { createCardsHandler } from "../api/cartes.js";
import { createFakeWix } from "./fake-wix.js";

const PARTNER_ORIGIN = "https://www.partner-dealglass.center";

function fakeStripe({ customers = {}, cards = [] } = {}) {
  const calls = [];
  let n = 0;
  const stripe = async (method, path, params = {}, key) => {
    calls.push({ method, path, params, key });
    let m;
    if (method === "GET" && (m = /^\/customers\/(cus_\w+)$/.exec(path))) {
      if (!customers[m[1]]) throw Object.assign(new Error("x"), { status: 502, code: "stripe_resource_missing" });
      return customers[m[1]];
    }
    if (method === "POST" && path === "/customers") { const id = "cus_new" + (++n); customers[id] = { id, ...params }; return customers[id]; }
    if (method === "GET" && (m = /^\/customers\/(cus_\w+)\/payment_methods$/.exec(path))) return { data: cards.filter(c => c.customer === m[1]) };
    if (method === "POST" && (m = /^\/payment_methods\/(pm_\w+)$/.exec(path))) { const c = cards.find(x => x.id === m[1]); Object.assign(c, params); return c; }
    if (method === "GET" && (m = /^\/payment_methods\/(pm_\w+)$/.exec(path))) {
      const c = cards.find(x => x.id === m[1]);
      if (!c) throw Object.assign(new Error("x"), { status: 502, code: "stripe_resource_missing" });
      return c;
    }
    if (method === "POST" && (m = /^\/payment_methods\/(pm_\w+)\/detach$/.exec(path))) { const c = cards.find(x => x.id === m[1]); c.customer = null; return c; }
    if (method === "POST" && path === "/checkout/sessions") return { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1", ...params };
    throw new Error("appel inattendu " + method + " " + path);
  };
  return { stripe, calls, customers, cards };
}

const card = (id, customer, last4, redisplay = "unspecified") => ({ id, customer, allow_redisplay: redisplay, card: { brand: "visa", last4, exp_month: 7, exp_year: 2030 } });
const USER = { role: "partner", partnerKey: "crm-0acd", partnerName: "RAPID PAREBRISE", memberId: "m-1", name: "Christian" };

function setup({ links = [], customers = {}, cards = [] } = {}) {
  const config = loadConfig({ STRIPE_INVOICES_KEY: "rk_live_x" });
  const wix = createFakeWix({ data: { [LINKS]: links } });
  const s = fakeStripe({ customers, cards });
  return { config, wix, s, svc: createCards({ wix, stripe: s.stripe, config }) };
}

test("liste : cartes du client lié au centre, rendues réutilisables au paiement des DEAL", async () => {
  const { svc, s } = setup({
    links: [{ partnerKey: "crm-0acd", stripeCustomerId: "cus_ViD2" }],
    customers: { cus_ViD2: { id: "cus_ViD2" } },
    cards: [card("pm_1", "cus_ViD2", "4242"), card("pm_2", "cus_autre", "1111"), card("pm_3", "cus_ViD2", "5555", "always")]
  });
  const r = await svc.list(USER);
  assert.deepEqual(r.cards.map(c => c.last4), ["4242", "5555"]);
  assert.equal(r.max, 3);
  assert.equal(s.cards[0].allow_redisplay, "always");
  assert.equal(s.calls.filter(c => c.path === "/payment_methods/pm_3").length, 0, "déjà réutilisable : pas d'appel inutile");
});

test("liste sans client Stripe : aucune carte, rien n'est créé", async () => {
  const { svc, s, wix } = setup();
  assert.deepEqual((await svc.list(USER)).cards, []);
  assert.equal(s.calls.filter(c => c.method === "POST").length, 0);
  assert.equal(wix.tables.get(LINKS).length, 0);
});

test("ajout : client existant réutilisé, page Stripe en mode setup", async () => {
  const { svc, s, wix } = setup({ links: [{ partnerKey: "crm-0acd", stripeCustomerId: "cus_ViD2" }], customers: { cus_ViD2: { id: "cus_ViD2" } } });
  const r = await svc.add(USER, "c@x.fr");
  assert.equal(r.url, "https://checkout.stripe.com/c/pay/cs_1");
  const call = s.calls.find(c => c.path === "/checkout/sessions");
  assert.equal(call.params.mode, "setup");
  assert.equal(call.params.customer, "cus_ViD2");
  assert.deepEqual(call.params.payment_method_types, ["card"]);
  assert.match(call.params.success_url, /mon-centre\.html\?vue=wallet&carte=ok$/);
  assert.equal(wix.tables.get(LINKS).length, 1, "pas de nouvelle liaison");
});

test("ajout sans client : client créé et liaison enregistrée pour l'ancien serveur", async () => {
  const { svc, s, wix } = setup();
  await svc.add(USER, "c@x.fr");
  const created = Object.values(s.customers)[0];
  assert.equal(created.email, "c@x.fr");
  assert.equal(created.metadata.partner_key, "crm-0acd");
  const link = wix.tables.get(LINKS)[0];
  assert.equal(link.partnerKey, "crm-0acd");
  assert.equal(link.memberId, "m-1");
  assert.equal(link.stripeCustomerId, created.id);
});

test("liaison vers un client supprimé : nouveau client créé", async () => {
  const { svc, wix } = setup({ links: [{ partnerKey: "crm-0acd", stripeCustomerId: "cus_disparu" }] });
  await svc.add(USER, "c@x.fr");
  assert.equal(wix.tables.get(LINKS).length, 2);
});

test("limite de 3 cartes", async () => {
  const { svc } = setup({
    links: [{ partnerKey: "crm-0acd", stripeCustomerId: "cus_ViD2" }],
    customers: { cus_ViD2: { id: "cus_ViD2" } },
    cards: [card("pm_1", "cus_ViD2", "1"), card("pm_2", "cus_ViD2", "2"), card("pm_3", "cus_ViD2", "3")]
  });
  await assert.rejects(() => svc.add(USER, "c@x.fr"), e => e.code === "limite_cartes_atteinte" && e.status === 409);
});

test("suppression : seulement une carte du centre", async () => {
  const { svc, s } = setup({
    links: [{ partnerKey: "crm-0acd", stripeCustomerId: "cus_ViD2" }],
    customers: { cus_ViD2: { id: "cus_ViD2" } },
    cards: [card("pm_1", "cus_ViD2", "4242"), card("pm_2", "cus_autre", "1111")]
  });
  await assert.rejects(() => svc.remove(USER, "pm_2"), e => e.code === "carte_inconnue");
  await assert.rejects(() => svc.remove(USER, "pas-un-id"), e => e.code === "carte_inconnue");
  assert.equal(s.cards[1].customer, "cus_autre", "carte d'un autre centre intacte");
  await svc.remove(USER, "pm_1");
  assert.equal(s.cards[0].customer, null);
});

test("réservé aux centres", async () => {
  const { svc } = setup();
  await assert.rejects(() => svc.list({ role: "admin" }), e => e.code === "reserve_aux_centres");
});

test("point d'entrée : origine, configuration, actions", async () => {
  const req = (method, body, origin = PARTNER_ORIGIN) => new Request("https://x/api/cartes", {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { origin, authorization: "Bearer tok", "x-dg-space": "partner", "content-type": "application/json" }
  });
  const unconfigured = createCardsHandler({ config: loadConfig({}), wix: createFakeWix() });
  assert.equal((await unconfigured.GET(req("GET"))).status, 503);
  const config = loadConfig({ STRIPE_INVOICES_KEY: "rk_live_x" });
  const wix = createFakeWix({
    members: { tok: { id: "m-1", name: "Christian", email: "c@x.fr" } },
    data: { DGPartnerActivationRoster: [{ partnerKey: "crm-0acd", partnerName: "RAPID", partnerMemberId: "m-1", active: true }] }
  });
  const s = fakeStripe();
  const h = createCardsHandler({ config, wix, stripe: s.stripe });
  assert.equal((await h.GET(req("GET", null, "https://evil.example"))).status, 403);
  const list = await (await h.GET(req("GET"))).json();
  assert.deepEqual(list, { ok: true, cards: [], max: 3 });
  const add = await h.POST(req("POST", { action: "add" }));
  assert.equal(add.status, 200);
  assert.equal(add.headers.get("access-control-allow-origin"), PARTNER_ORIGIN);
  assert.match((await add.json()).url, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal(Object.values(s.customers)[0].email, "c@x.fr");
  assert.equal((await h.POST(req("POST", { action: "autre" }))).status, 400);
});
