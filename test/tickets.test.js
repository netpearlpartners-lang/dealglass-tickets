import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../lib/config.js";
import { createService } from "../lib/service.js";
import { createHandler } from "../api/tickets.js";
import { planAction, planCreate, canView, visibleMessages, publicDealNumber, formatRef, legacyToTicket } from "../lib/rules.js";
import { buildEmail } from "../lib/email.js";
import { identify } from "../lib/auth.js";
import { createFakeWix } from "./fake-wix.js";

const ADMIN = "e8429079-3d9a-4f8e-9c8a-df5db03c3cca";
const ORIGIN = "https://www.dealglass.center";
const PARTNER_ORIGIN = "https://www.partner-dealglass.center";

function setup({ emailEnabled = true } = {}) {
  const config = loadConfig({ OPERATOR_MEMBER_IDS: "op-1", EMAIL_ENABLED: emailEnabled ? "true" : "false", EMAIL_SENDER_ADDRESS: "contact@dealglass.center" });
  const wix = createFakeWix({
    members: {
      "tok-admin": { id: ADMIN, name: "Chris" },
      "tok-op": { id: "op-1", name: "Léa" },
      "tok-p1": { id: "pm-1", name: "Garage Lyon", contactId: "pc-1" },
      "tok-p2": { id: "pm-2", name: "Garage Paris", contactId: "pc-2" },
      "tok-nobody": { id: "x-9", name: "Inconnu" },
      "tok-pending": { id: "op-1", status: "PENDING" }
    },
    data: {
      DGPartnerDirectory: [
        { id: "d1", partnerKey: "lyon", partnerName: "Centre Lyon", partnerMemberId: "pm-1", active: true },
        { id: "d2", partnerKey: "paris", partnerName: "Centre Paris", partnerMemberId: "pm-2", active: true }
      ],
      DGDealDistribution: [
        { id: "deal-a", dealNumber: 20030, assignedPartnerKey: "lyon", assignedPartnerLabel: "Centre Lyon", contactId: "client-contact", firstName: "Marie" },
        { id: "deal-b", dealNumber: 20031, assignedPartnerKey: "paris", assignedPartnerLabel: "Centre Paris" }
      ],
      DGOperatorCaseEvents: [
        { id: "ev1", eventType: "signalement", dealId: "deal-a", dealNumber: "20030", message: "Client injoignable", operatorName: "Léa", status: "nouveau", createdAt: "2026-12-01T10:00:00Z" },
        { id: "ev2", eventType: "signalement", dealId: "deal-b", dealNumber: "20031", message: "Doublon", operatorName: "Léa", status: "traite", createdAt: "2026-12-02T10:00:00Z" },
        { id: "ev3", eventType: "modification", dealId: "deal-b", message: "x" }
      ]
    }
  });
  let t = 0;
  const service = createService({ wix, config, clock: () => new Date(Date.UTC(2026, 11, 10, 10, 0, t++)).toISOString() });
  const handler = createHandler({ config, wix, service });
  return { config, wix, service, handler };
}

const req = (method, path, { token, space = "team", origin = ORIGIN, body } = {}) => new Request("https://tickets.example" + path, {
  method,
  headers: { ...(token ? { authorization: "Bearer " + token } : {}), "x-dg-space": space, origin, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const call = async (h, method, path, opts) => { const r = await h[method](req(method, path, opts)); return { status: r.status, body: r.status === 204 ? null : await r.json() }; };

/* ---------- Règles ---------- */
test("numéros : référence et numéro de DEAL public", () => {
  assert.equal(formatRef(7), "T-0007");
  assert.equal(publicDealNumber(20010), 20010);
  assert.equal(publicDealNumber(20022), 20038);
  assert.equal(publicDealNumber("abc"), null);
});

test("un partenaire ne voit que les tickets de son centre, sans notes internes", () => {
  const p = { role: "partner", partnerKey: "lyon" };
  assert.equal(canView(p, { partnerKey: "lyon", type: "client" }), true);
  assert.equal(canView(p, { partnerKey: "paris", type: "client" }), false);
  assert.equal(canView(p, { partnerKey: "", type: "client" }), false);
  assert.equal(canView({ role: "operator" }, { partnerKey: "paris" }), true);
  const msgs = [{ visibility: "public" }, { visibility: "internal" }];
  assert.equal(visibleMessages(p, msgs).length, 1);
  assert.equal(visibleMessages({ role: "admin" }, msgs).length, 2);
});

test("un partenaire ne peut ni changer le statut, ni assigner, ni écrire de note interne", () => {
  const p = { role: "partner", partnerKey: "lyon", memberId: "pm-1" };
  const t = { partnerKey: "lyon", type: "client", status: "in_progress" };
  for (const action of [{ action: "status", status: "resolved" }, { action: "assign", assigneeMemberId: "x" }, { action: "note", message: "x" }, { action: "update", priority: "urgent" }]) {
    assert.throws(() => planAction(p, t, action), e => e.status === 403);
  }
});

test("une réponse du partenaire rouvre un ticket résolu", () => {
  const p = { role: "partner", partnerKey: "lyon", memberId: "pm-1" };
  const plan = planAction(p, { partnerKey: "lyon", type: "partner", status: "resolved" }, { action: "reply", message: "Toujours pas payé" });
  assert.equal(plan.patch.status, "in_progress");
  assert.equal(plan.patch.resolvedAt, "");
  assert.equal(plan.notify, null);
});

test("création : validations", () => {
  const op = { role: "operator", memberId: "op-1" };
  assert.throws(() => planCreate(op, { type: "client", subject: "Retard", message: "Le client attend" }, null), e => e.code === "deal_obligatoire_pour_un_ticket_client");
  assert.throws(() => planCreate(op, { type: "x", subject: "abc", message: "abc" }, null), e => e.code === "type_invalide");
  assert.throws(() => planCreate(op, { type: "partner", subject: "ab", message: "abc" }, null), e => e.code === "objet_trop_court");
  const p = { role: "partner", partnerKey: "lyon", memberId: "pm-1" };
  assert.throws(() => planCreate(p, { subject: "Mauvais centre", message: "abc" }, { id: "deal-b", assignedPartnerKey: "paris" }), e => e.status === 403);
  const forced = planCreate(p, { type: "client", subject: "Question solde", message: "Bonjour" }, null);
  assert.equal(forced.ticket.type, "partner");
  assert.equal(forced.ticket.partnerKey, "lyon");
});

test("statut « en attente du client » refusé sur un ticket partenaire", () => {
  assert.throws(() => planAction({ role: "admin" }, { type: "partner", status: "new" }, { action: "status", status: "waiting_client" }), e => e.code === "statut_incompatible_avec_le_type");
});

test("reprise : un signalement devient un ticket interne non visible du partenaire", () => {
  const { ticket, message } = legacyToTicket({ id: "ev2", data: { dealNumber: "20031", message: "Doublon", status: "traite", createdAt: "2026-12-02T10:00:00Z" } }, { assignedPartnerKey: "paris", assignedPartnerLabel: "Centre Paris" });
  assert.equal(ticket.status, "resolved");
  assert.equal(ticket.partnerKey, "");
  assert.equal(message.visibility, "internal");
});

test("e-mail : contenu échappé, référence et DEAL public", () => {
  const { subject, html } = buildEmail({
    kind: "reply",
    ticket: { number: 3, dealNumber: 20022, subject: "<script>", status: "in_progress" },
    recipient: { kind: "client", name: "Marie" },
    messageBody: "Bonjour <b>",
    config: { senderEmail: "contact@dealglass.center", partnerAppUrl: "https://p" }
  });
  assert.match(subject, /T-0003/);
  assert.match(subject, /DEAL 20038/);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;b&gt;"));
});

/* ---------- Parcours complet via l'API ---------- */
test("parcours : opérateur crée un ticket client, partenaire le voit et répond, admin le résout", async () => {
  const { handler, wix } = setup();
  const created = await call(handler, "POST", "/api/tickets", { token: "tok-op", body: { type: "client", dealId: "deal-a", category: "rdv", priority: "urgent", subject: "Client en retard", message: "Le client demande un report." } });
  assert.equal(created.status, 201);
  assert.equal(created.body.ticket.ref, "T-0001");
  assert.equal(created.body.ticket.partnerKey, "lyon");
  assert.equal(created.body.email.status, "envoye");
  assert.equal(wix.sent[0].contactId, "client-contact");
  const id = created.body.ticket.id;

  await call(handler, "POST", "/api/tickets?id=" + id, { token: "tok-op", body: { action: "note", message: "Ne pas rappeler avant 14 h" } });

  const p1 = await call(handler, "GET", "/api/tickets?id=" + id, { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN });
  assert.equal(p1.status, 200);
  assert.equal(p1.body.ticket.dealNumber, 20110, "le partenaire voit le numéro de DEAL public");
  assert.ok(p1.body.messages.every(m => m.visibility === "public"), "pas de note interne côté partenaire");
  assert.equal(p1.body.ticket.assigneeName, undefined);

  const p2 = await call(handler, "GET", "/api/tickets?id=" + id, { token: "tok-p2", space: "partner", origin: PARTNER_ORIGIN });
  assert.equal(p2.status, 404, "un autre centre ne voit pas le ticket");

  const reply = await call(handler, "POST", "/api/tickets?id=" + id, { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN, body: { action: "reply", message: "OK pour jeudi" } });
  assert.equal(reply.status, 200);
  assert.equal(reply.body.ticket.status, "in_progress");

  const sentBefore = wix.sent.length;
  const resolved = await call(handler, "POST", "/api/tickets?id=" + id, { token: "tok-admin", body: { action: "status", status: "resolved" } });
  assert.equal(resolved.body.ticket.status, "resolved");
  assert.equal(resolved.body.email.status, "envoye");
  assert.equal(wix.sent.length, sentBefore + 1);

  const full = await call(handler, "GET", "/api/tickets?id=" + id, { token: "tok-admin" });
  assert.equal(full.body.messages.length, 4, "message initial, note, réponse partenaire, changement de statut");
});

test("parcours : partenaire ouvre un ticket, e-mail de confirmation sur son compte Partner", async () => {
  const { handler, wix, config } = setup();
  const r = await call(handler, "POST", "/api/tickets", { token: "tok-p2", space: "partner", origin: PARTNER_ORIGIN, body: { category: "payment", subject: "Solde incorrect", message: "Mon solde affiche 0 €" } });
  assert.equal(r.status, 201);
  assert.equal(r.body.ticket.type, "partner");
  assert.equal(r.body.ticket.partnerKey, "paris");
  assert.equal(wix.sent.at(-1).contactId, "pc-2");
  assert.equal(wix.sent.at(-1).siteId, config.partnerSiteId);
  const list = await call(handler, "GET", "/api/tickets?status=open", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN });
  assert.equal(list.body.tickets.length, 0, "Lyon ne voit pas le ticket de Paris");
});

test("accès refusés : sans jeton, mauvais compte, mauvaise origine, compte non approuvé", async () => {
  const { handler } = setup();
  assert.equal((await call(handler, "GET", "/api/tickets", {})).status, 401);
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-nobody" })).status, 403);
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-nobody", space: "partner" })).status, 403);
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-admin", origin: "https://evil.example" })).status, 403);
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-pending" })).status, 403);
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-admin", space: "admin" })).status, 400, "le rôle ne se choisit pas dans la requête");
  assert.equal((await call(handler, "GET", "/api/tickets", { token: "tok-p1", space: "team" })).status, 403, "un partenaire ne devient pas membre de l'équipe");
});

test("liste et compteurs : filtres et résumé", async () => {
  const { handler } = setup();
  for (const [deal, priority] of [["deal-a", "urgent"], ["deal-b", "normal"], ["deal-b", "normal"]]) {
    await call(handler, "POST", "/api/tickets", { token: "tok-admin", body: { type: "client", dealId: deal, priority, subject: "Sujet " + deal, message: "Texte" } });
  }
  const all = await call(handler, "GET", "/api/tickets", { token: "tok-op" });
  assert.equal(all.body.tickets.length, 3);
  assert.equal(all.body.summary.open, 3);
  assert.equal(all.body.summary.urgentOpen, 1);
  const urgent = await call(handler, "GET", "/api/tickets?priority=urgent", { token: "tok-op" });
  assert.equal(urgent.body.tickets.length, 1);
  const search = await call(handler, "GET", "/api/tickets?q=T-0002", { token: "tok-op" });
  assert.equal(search.body.tickets.length, 1);
});

test("e-mails désactivés : aucun envoi, statut « desactive »", async () => {
  const { handler, wix } = setup({ emailEnabled: false });
  const r = await call(handler, "POST", "/api/tickets", { token: "tok-op", body: { type: "client", dealId: "deal-a", subject: "Test", message: "Texte" } });
  assert.equal(r.body.email.status, "desactive");
  assert.equal(wix.sent.length, 0);
});

test("reprise des signalements : simulation, exécution, puis aucun doublon", async () => {
  const { handler, wix } = setup();
  const dry = await call(handler, "POST", "/api/tickets?migrate=1", { token: "tok-admin", body: { dryRun: true } });
  assert.deepEqual([dry.body.total, dry.body.toMigrate], [2, 2]);
  const run = await call(handler, "POST", "/api/tickets?migrate=1", { token: "tok-admin", body: { dryRun: false } });
  assert.equal(run.body.created, 2);
  assert.equal(wix.sent.length, 0, "la reprise n'envoie aucun e-mail");
  const again = await call(handler, "POST", "/api/tickets?migrate=1", { token: "tok-admin", body: { dryRun: true } });
  assert.equal(again.body.toMigrate, 0);
  const opRun = await call(handler, "POST", "/api/tickets?migrate=1", { token: "tok-op", body: { dryRun: false } });
  assert.equal(opRun.status, 403, "réservé à l'admin");
});

test("préflight CORS : origine autorisée seulement", async () => {
  const { handler } = setup();
  const ok = await handler.OPTIONS(req("OPTIONS", "/api/tickets", { origin: PARTNER_ORIGIN }));
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), PARTNER_ORIGIN);
  const ko = await handler.OPTIONS(req("OPTIONS", "/api/tickets", { origin: "https://evil.example" }));
  assert.equal(ko.status, 403);
});

test("un ancien signalement sans numéro de DEAL garde un objet propre", () => {
  const { ticket } = legacyToTicket({ id: "ev9", data: { dealNumber: "", message: "x", status: "nouveau" } }, null);
  assert.equal(ticket.subject, "Signalement opérateur");
  assert.equal(ticket.dealNumber, null);
});

test("liste : filtre par DEAL", async () => {
  const { handler } = setup({ emailEnabled: false });
  const base = { type: "client", category: "rdv", subject: "Sujet test", message: "Message test" };
  await call(handler, "POST", "/api/tickets", { token: "tok-op", body: { ...base, dealId: "deal-a" } });
  await call(handler, "POST", "/api/tickets", { token: "tok-op", body: { ...base, dealId: "deal-b" } });
  const onlyA = await call(handler, "GET", "/api/tickets?status=all&dealId=deal-a", { token: "tok-op" });
  assert.equal(onlyA.status, 200);
  assert.equal(onlyA.body.tickets.length, 1);
  assert.equal(onlyA.body.tickets[0].dealId, "deal-a");
});

test("partenaire reconnu par la liste d'activation de l'appli Partner", async () => {
  const { config } = setup({ emailEnabled: false });
  const wix = createFakeWix({
    members: { "tok-roster": { id: "pm-roster", name: "Marc" } },
    data: { DGPartnerActivationRoster: [{ id: "r1", partnerKey: "marc", partnerName: "Centre Marc", partnerMemberId: "pm-roster", active: true }] }
  });
  const user = await identify(new Request("https://tickets.example/api/tickets", { headers: { authorization: "Bearer tok-roster", "x-dg-space": "partner" } }), wix, config);
  assert.equal(user.role, "partner");
  assert.equal(user.partnerKey, "marc");
});

test("partenaire sans vrai nom : l'équipe voit le nom du centre", async () => {
  const { config } = setup({ emailEnabled: false });
  const wix = createFakeWix({
    members: { "tok-nick": { id: "pm-nick", name: "t.reynaud210719", fullName: "" } },
    data: { DGPartnerActivationRoster: [{ id: "r1", partnerKey: "cdg", partnerName: "CENTRE DEALGLASS", partnerMemberId: "pm-nick", active: true }] }
  });
  const user = await identify(new Request("https://tickets.example/api/tickets", { headers: { authorization: "Bearer tok-nick", "x-dg-space": "partner" } }), wix, config);
  assert.equal(user.name, "CENTRE DEALGLASS");
});

test("catégories SAV et demande d'annulation acceptées", async () => {
  const { handler } = setup({ emailEnabled: false });
  for (const category of ["sav", "cancellation"]) {
    const r = await call(handler, "POST", "/api/tickets", { token: "tok-op", body: { type: "client", dealId: "deal-a", category, subject: "Sujet " + category, message: "Message test" } });
    assert.equal(r.status, 201, category);
    assert.equal(r.body.ticket.category, category);
  }
  const meta = await call(handler, "GET", "/api/tickets?meta=1", { token: "tok-op" });
  assert.equal(meta.body.categories.sav, "SAV");
  assert.equal(meta.body.categories.cancellation, "Demande d'annulation");
});

test("DEAL cité dans l'objet : relié à la création (numéro public ou interne), seulement parmi les DEAL du centre", async () => {
  const { handler, wix } = setup();
  wix.tables.get("DGDealDistribution").push(
    { id: "deal-otto-13", dealNumber: 20013, assignedPartnerKey: "lyon" },
    { id: "deal-otto-21", dealNumber: 20021, assignedPartnerKey: "lyon" },
    { id: "deal-smart-29", dealNumber: 20029, assignedPartnerKey: "paris" });
  const a = await call(handler, "POST", "/api/tickets", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN, body: { category: "cancellation", subject: "Deal 20013", message: "Prestation non réalisée" } });
  assert.equal(a.status, 201);
  const ta = await wix.get("DGTickets", a.body.ticket.id);
  assert.equal(ta.dealId, "deal-otto-13");
  /* 20029 est la référence partenaire du DEAL interne 20021 ; le 20029 interne appartient à un autre centre. */
  const b = await call(handler, "POST", "/api/tickets", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN, body: { category: "cancellation", subject: "Deal 20029", message: "x x x" } });
  assert.equal((await wix.get("DGTickets", b.body.ticket.id)).dealId, "deal-otto-21");
  const c = await call(handler, "POST", "/api/tickets", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN, body: { subject: "Deal 20031", message: "pas à moi" } });
  assert.equal((await wix.get("DGTickets", c.body.ticket.id)).dealId, "");
});

test("ancien ticket sans DEAL : relié à l'ouverture par l'équipe ; liaison manuelle par l'équipe", async () => {
  const { handler, wix } = setup();
  wix.tables.get("DGDealDistribution").push({ id: "deal-otto-13", dealNumber: 20013, assignedPartnerKey: "lyon" });
  await wix.insert("DGTickets", {}); wix.tables.get("DGTickets").length = 0;
  wix.tables.get("DGTickets").push({ id: "old-ticket-1", number: 9, type: "partner", category: "cancellation", priority: "normal", status: "new",
    subject: "Deal 20013", dealId: "", dealNumber: null, partnerKey: "lyon", partnerName: "Centre Lyon", createdAt: "2026-12-14T10:00:00Z", lastMessageAt: "2026-12-14T10:00:00Z" });
  const g = await call(handler, "GET", "/api/tickets?id=old-ticket-1", { token: "tok-admin" });
  assert.equal(g.body.ticket.dealNumber, 20013);
  assert.equal(g.body.ticket.dealId, "deal-otto-13");
  assert.ok(g.body.messages.some(m => /relié automatiquement/.test(m.body)));
  const p = await call(handler, "GET", "/api/tickets?id=old-ticket-1", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN });
  assert.ok(!p.body.messages.some(m => /relié/.test(m.body)), "note interne invisible du centre");
  const t2 = await call(handler, "POST", "/api/tickets", { token: "tok-admin", body: { type: "partner", partnerKey: "paris", subject: "Question", message: "Sans numéro" } });
  const id2 = t2.body.ticket.id;
  assert.equal((await call(handler, "POST", "/api/tickets?id=" + id2, { token: "tok-admin", body: { action: "link_deal", dealNumber: 20030 } })).body.error, "deal_introuvable_pour_ce_centre");
  const ok = await call(handler, "POST", "/api/tickets?id=" + id2, { token: "tok-admin", body: { action: "link_deal", dealNumber: 20031 } });
  assert.equal(ok.body.ticket.dealNumber, 20031);
  assert.equal((await call(handler, "POST", "/api/tickets?id=" + id2, { token: "tok-p2", space: "partner", origin: PARTNER_ORIGIN, body: { action: "link_deal", dealNumber: 20031 } })).status, 403);
});

test("équipe : le ticket renvoie l'état du DEAL relié (pour le recrédit) ; jamais au partenaire", async () => {
  const { handler, wix } = setup();
  Object.assign(wix.tables.get("DGDealDistribution").find(d => d.id === "deal-a"), { status: "paid", walletPaymentCents: 12000, walletPaymentMethod: "wallet", walletPaymentStatus: "paid" });
  const t = await call(handler, "POST", "/api/tickets", { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN, body: { dealId: "deal-a", category: "cancellation", subject: "Annulation", message: "Prestation non réalisée" } });
  const id = t.body.ticket.id;
  const a = await call(handler, "GET", "/api/tickets?id=" + id, { token: "tok-admin" });
  assert.deepEqual([a.body.deal.status, a.body.deal.paidCents, a.body.deal.partnerKey], ["paid", 12000, "lyon"]);
  const p = await call(handler, "GET", "/api/tickets?id=" + id, { token: "tok-p1", space: "partner", origin: PARTNER_ORIGIN });
  assert.equal(p.body.deal, undefined);
});
