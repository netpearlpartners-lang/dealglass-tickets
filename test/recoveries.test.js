import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../lib/config.js";
import { createRecoveries, parseAudit, DEALS, RECOVERY_AUDIT } from "../lib/recoveries.js";
import { createRecoveriesHandler } from "../api/recuperations.js";
import { createFakeWix } from "./fake-wix.js";

const ADMIN = { role: "admin", memberId: "admin-1", name: "Chris" };
const OP = { role: "operator", memberId: "op-1" };
const KEY = "crm-791e29ff-f45c-41b9-915a-248654d18bd2";
const D_UNPAID = "0312cfac-b8d7-4b7b-bd94-b406c6b6ed0c";
const D_PAID = "9ae0f249-579e-4e8b-a3d7-6c2197b6dc94";
const NOW = "2026-12-14T16:00:00.000Z";
const REF = "rec-aaaaaaaa";

function setup() {
  const wix = createFakeWix({
    members: { "tok-a": { id: "e8429079-3d9a-4f8e-9c8a-df5db03c3cca", name: "Chris" }, "tok-o": { id: "op-x" } },
    data: {
      [DEALS]: [
        { id: D_UNPAID, dealNumber: 20212, status: "waiting", assignedPartnerKey: "", auditJson: "" },
        { id: D_PAID, dealNumber: 20206, status: "waiting", assignedPartnerKey: "", auditJson: JSON.stringify([
          { type: "partner_rejection", at: "2026-12-14T15:58:00.000Z", partnerKey: KEY, dealNumber: 20206, afterAcceptance: true, inZone: true },
          { type: "partner_rejection", at: "2026-11-01T10:00:00.000Z", partnerKey: KEY, dealNumber: 20206, afterAcceptance: true, inZone: true }
        ]) }
      ],
      [RECOVERY_AUDIT]: [{ dealId: D_UNPAID, previousPartnerKey: KEY, action: "undo_wrong_assignment" }]
    }
  });
  const svc = createRecoveries({ wix, clock: () => NOW });
  return { wix, svc };
}
const audit = async (wix, id) => parseAudit((await wix.get(DEALS, id)).auditJson);
const base = { dealId: D_UNPAID, partnerKey: KEY, partnerName: "CLEMENT MEBROUK", recoveryRef: REF };

test("motifs : chaque motif a un impact par défaut ; « autre » oblige à choisir", () => {
  const { svc } = setup();
  const r = svc.reasons();
  assert.equal(r.find(x => x.code === "erreur_attribution").impact, false);
  assert.equal(r.find(x => x.code === "sans_reponse").impact, true);
  assert.equal(r.find(x => x.code === "autre").impact, null);
});

test("DEAL non accepté, avec impact : un refus compté dans le score est ajouté, une seule fois", async () => {
  const { wix, svc } = setup();
  const out = await svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse", impact: true });
  assert.equal(out.decision.penaltyAdded, 1);
  let a = await audit(wix, D_UNPAID);
  const rej = a.filter(e => e.type === "partner_rejection");
  assert.equal(rej.length, 1);
  assert.deepEqual([rej[0].afterAcceptance, rej[0].inZone, rej[0].partnerKey, rej[0].dealNumber, rej[0].adminPenalty, rej[0].acceptedByCentre], [true, true, KEY, 20212, true, false]);
  const again = await svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse", impact: true });
  assert.equal(again.already, true);
  a = await audit(wix, D_UNPAID);
  assert.equal(a.filter(e => e.type === "partner_rejection").length, 1);
  assert.equal(a.filter(e => e.type === "admin_recovery_score_decision").length, 1);
});

test("DEAL non accepté, sans impact : aucun refus, décision tracée", async () => {
  const { wix, svc } = setup();
  await svc.decide(ADMIN, { ...base, reasonCode: "erreur_attribution", impact: false });
  const a = await audit(wix, D_UNPAID);
  assert.equal(a.filter(e => e.type === "partner_rejection").length, 0);
  assert.equal(a.find(e => e.type === "admin_recovery_score_decision").impact, false);
});

test("DEAL payé, sans impact : le refus récent enregistré par le serveur est neutralisé (l'ancien reste)", async () => {
  const { wix, svc } = setup();
  const out = await svc.decide(ADMIN, { ...base, dealId: D_PAID, reasonCode: "demande_client", impact: false, wasAccepted: true });
  assert.equal(out.decision.penaltiesExcused, 1);
  const a = await audit(wix, D_PAID);
  assert.equal(a.filter(e => e.type === "partner_rejection").length, 1, "le refus de novembre n'est pas touché");
  const ex = a.find(e => e.type === "partner_rejection_excused");
  assert.equal(ex.excusedReasonCode, "demande_client");
  assert.equal(ex.at, "2026-12-14T15:58:00.000Z");
});

test("DEAL payé, avec impact : le refus du serveur suffit, pas de doublon", async () => {
  const { wix, svc } = setup();
  const out = await svc.decide(ADMIN, { ...base, dealId: D_PAID, reasonCode: "refus_centre", impact: true, wasAccepted: true });
  assert.equal(out.decision.penaltyAdded, 0);
  assert.equal((await audit(wix, D_PAID)).filter(e => e.type === "partner_rejection").length, 2);
});

test("contrôles : administrateur seul, motif, choix d'impact, hors zone, récupération faite, bon centre", async () => {
  const { wix, svc } = setup();
  await assert.rejects(() => svc.decide(OP, { ...base, reasonCode: "sans_reponse", impact: true }), e => e.code === "reserve_administrateur");
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "x", impact: true }), e => e.code === "motif_inconnu");
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "autre", impact: true, reason: "court" }), e => e.code === "motif_a_preciser");
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse" }), e => e.code === "impact_a_choisir");
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse", impact: true, outOfZone: true }), e => e.code === "hors_zone_sans_penalite");
  await assert.rejects(() => svc.decide(ADMIN, { ...base, partnerKey: "crm-autre-centre", reasonCode: "sans_reponse", impact: true }), e => e.code === "centre_non_lie_au_deal");
  await wix.patch(DEALS, D_UNPAID, { assignmentZoneStatus: "outside" });
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse", impact: true }), e => e.code === "hors_zone_sans_penalite");
  await wix.patch(DEALS, D_UNPAID, { assignmentZoneStatus: "covered", assignedPartnerKey: KEY, status: "assigned" });
  await assert.rejects(() => svc.decide(ADMIN, { ...base, reasonCode: "sans_reponse", impact: true }), e => e.code === "recuperation_non_faite");
});

test("point d'entrée : origine, administrateur, action", async () => {
  const { wix } = setup();
  const h = createRecoveriesHandler({ config: loadConfig({}), wix, clock: () => NOW });
  const req = (method, body, token = "tok-a", origin = "https://www.dealglass.center") => new Request("https://x/api/recuperations", {
    method, headers: { origin, authorization: "Bearer " + token, "x-dg-space": "team", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined
  });
  assert.equal((await h.GET(req("GET", null, "tok-a", "https://evil.example"))).status, 403);
  const g = await (await h.GET(req("GET"))).json();
  assert.ok(g.reasons.length >= 8);
  assert.equal((await h.POST(req("POST", { action: "x" }))).status, 400);
  const r = await h.POST(req("POST", { action: "decide", ...base, reasonCode: "sans_reponse", impact: true }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).decision.penaltyAdded, 1);
  assert.equal((await h.POST(req("POST", { action: "decide", ...base, reasonCode: "sans_reponse", impact: true }, "tok-o"))).status, 403);
});

test("réalisation retirée avant recrédit (prestation non réalisée), puis remise si l'annulation échoue", async () => {
  const { wix, svc } = setup();
  const ID = "3bdd9526-131f-41dc-b26c-01fdfe582770";
  wix.tables.get(DEALS).push({ id: ID, dealNumber: 20021, status: "paid", walletPaymentStatus: "paid", realizedAt: "2026-11-26T15:00:00.000Z",
    automaticRealization: true, autoRealizationDueAt: "2026-11-26T15:00:00.000Z", auditJson: "" });
  await assert.rejects(() => svc.revokeRealization(OP, { dealId: ID, ref: "rev-aaaaaaaa", reason: "Prestation non réalisée" }), e => e.code === "reserve_administrateur");
  await assert.rejects(() => svc.revokeRealization(ADMIN, { dealId: ID, ref: "rev-aaaaaaaa", reason: "court" }), e => e.code === "motif_a_preciser");
  const r = await svc.revokeRealization(ADMIN, { dealId: ID, ref: "rev-aaaaaaaa", reason: "Prestation non réalisée (ticket T-0003)" });
  assert.equal(r.revoked, true);
  let d = await wix.get(DEALS, ID);
  assert.deepEqual([d.realizedAt, d.automaticRealization, d.autoRealizationDueAt, d.status], [null, false, null, "paid"]);
  const ev = parseAudit(d.auditJson).find(e => e.type === "admin_revoke_realization_for_recredit");
  assert.equal(ev.previous.realizedAt, "2026-11-26T15:00:00.000Z");
  assert.equal((await svc.revokeRealization(ADMIN, { dealId: ID, ref: "rev-aaaaaaaa", reason: "Prestation non réalisée" })).already, true);
  await svc.restoreRealization(ADMIN, { dealId: ID, ref: "rev-aaaaaaaa" });
  d = await wix.get(DEALS, ID);
  assert.deepEqual([d.realizedAt, d.automaticRealization, d.status], ["2026-11-26T15:00:00.000Z", true, "paid"]);
  await wix.patch(DEALS, ID, { status: "cancelled" });
  await assert.rejects(() => svc.revokeRealization(ADMIN, { dealId: ID, ref: "rev-bbbbbbbb", reason: "Prestation non réalisée" }), e => e.code === "deal_deja_annule");
});

test("recrédit depuis un ticket : DEAL annulé, le score est pénalisé ou non selon le choix", async () => {
  const { wix, svc } = setup();
  const ID = "3bdd9526-131f-41dc-b26c-01fdfe582771";
  wix.tables.get(DEALS).push({ id: ID, dealNumber: 20021, status: "cancelled", assignedPartnerKey: KEY, auditJson: "" });
  const no = await svc.decide(ADMIN, { dealId: ID, partnerKey: KEY, reasonCode: "prestation_non_realisee_client", impact: false, recoveryRef: "rc-aaaaaaaa", wasAccepted: true });
  assert.equal(no.decision.penaltyAdded, 0);
  const yes = await svc.decide(ADMIN, { dealId: ID, partnerKey: KEY, reasonCode: "prestation_non_realisee_centre", impact: true, recoveryRef: "rc-bbbbbbbb", wasAccepted: true });
  assert.equal(yes.decision.penaltyAdded, 1);
  const rej = parseAudit((await wix.get(DEALS, ID)).auditJson).filter(e => e.type === "partner_rejection");
  assert.deepEqual([rej.length, rej[0].afterAcceptance, rej[0].inZone, rej[0].dealNumber], [1, true, true, 20021]);
  wix.tables.get(DEALS).push({ id: "3bdd9526-131f-41dc-b26c-01fdfe582772", dealNumber: 20099, status: "paid", assignedPartnerKey: KEY, auditJson: "" });
  await assert.rejects(() => svc.decide(ADMIN, { dealId: "3bdd9526-131f-41dc-b26c-01fdfe582772", partnerKey: KEY, reasonCode: "doublon", impact: false, recoveryRef: "rc-cccccccc" }), e => e.code === "recuperation_non_faite", "le DEAL doit d'abord être annulé");
});

test("échecs imputables aux centres : refus comptés, pénalités admin, négligence, annulation pénalisée ; pas les refus excusés ni hors zone", async () => {
  const { wix, svc } = setup();
  const t = wix.tables.get(DEALS);
  t.push(
    { id: "f-1", dealNumber: 20101, status: "paid", auditJson: JSON.stringify([{ type: "partner_rejection", partnerKey: "A", afterAcceptance: true, inZone: true, at: "2026-12-01" }, { type: "partner_rejection", partnerKey: "A", afterAcceptance: true, inZone: true, at: "2026-12-02" }]) },
    { id: "f-2", dealNumber: 20102, status: "paid", auditJson: JSON.stringify([{ type: "partner_rejection", partnerKey: "B", afterAcceptance: true, inZone: false }, { type: "partner_rejection", partnerKey: "C", reason: "unavailable", inZone: true }, { type: "partner_rejection_excused", partnerKey: "D", afterAcceptance: true, inZone: true }]) },
    { id: "f-3", dealNumber: 20103, status: "realized", auditJson: JSON.stringify([{ type: "admin_recovery_center_negligence_no_refund", previousPartnerKey: "E", previousPartnerLabel: "SMART" }]) },
    { id: "f-4", dealNumber: 20104, status: "cancelled", performancePenalty: true, assignedPartnerKey: "F", auditJson: "" },
    { id: "f-5", dealNumber: 20105, status: "cancelled", performancePenalty: false, assignedPartnerKey: "G", auditJson: "pas du json" }
  );
  await assert.rejects(() => svc.failures({ role: "partner" }), e => e.code === "reserve_equipe");
  const f = await svc.failures(ADMIN);
  const keys = f.map(x => x.dealNumber + ":" + x.partnerKey + ":" + x.kind).sort();
  assert.ok(keys.includes("20101:A:refus_apres_acceptation"));
  assert.equal(keys.filter(k => k.startsWith("20101:A")).length, 1, "un échec par DEAL et par centre");
  assert.ok(keys.includes("20103:E:negligence"));
  assert.ok(keys.includes("20104:F:annulation_imputable"));
  assert.ok(!keys.some(k => /:B:|:C:|:D:|:G:/.test(k)));
});

test("montants réels des DEAL : solde, carte, journal du solde, sinon inconnu ; option assurance", async () => {
  const { wix, svc } = setup();
  const t = wix.tables.get(DEALS);
  t.push(
    { id: "m-1", dealNumber: 20201, walletPaymentStatus: "paid", walletPaymentCents: 12000 },
    { id: "m-2", dealNumber: 20202, stripePaymentStatus: "paid", stripeAmountCents: 22800, stripeInsuranceOption: true },
    { id: "m-3", dealNumber: 20203, walletPaymentStatus: "paid" },
    { id: "m-4", dealNumber: 20204, walletPaymentStatus: "refunded", walletPaymentCents: 18900 },
    { id: "m-5", dealNumber: 20205, walletInsuranceOption: true }
  );
  if (!wix.tables.get("DGPartnerWalletLedger")) await wix.insert("DGPartnerWalletLedger", { dealNumber: 0, kind: "x" });
  wix.tables.get("DGPartnerWalletLedger").push(
    { id: "l-1", dealNumber: 20203, kind: "wallet_deal_payment", state: "confirmed", paidCents: 20910, bundleInsuranceCents: 3900 },
    { id: "l-2", dealNumber: 20204, kind: "wallet_deal_payment", state: "cancelled", paidCents: 18900 }
  );
  await assert.rejects(() => svc.amounts({ role: "partner" }), e => e.code === "reserve_equipe");
  const a = new Map((await svc.amounts(ADMIN)).map(x => [x.dealId, x]));
  assert.deepEqual([a.get("m-1").cents, a.get("m-1").source], [12000, "solde"]);
  assert.deepEqual([a.get("m-2").cents, a.get("m-2").insurance, a.get("m-2").source], [22800, true, "carte"]);
  assert.deepEqual([a.get("m-3").cents, a.get("m-3").insurance, a.get("m-3").source], [20910, true, "journal"]);
  assert.equal(a.get("m-4").cents, null, "un DEAL remboursé n'a pas de montant");
  assert.deepEqual([a.get("m-5").cents, a.get("m-5").insurance], [null, true]);
});
