import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadConfig } from "../lib/config.js";
import { createCessions, cleanDossier, C } from "../lib/cessions.js";
import { createCessionsHandler } from "../api/cessions.js";
import { createFakeWix } from "./fake-wix.js";

const ORIGIN = "https://www.partner-dealglass.center";
const DEAL_PAID = "6fa68c66-c49a-4672-a0bc-3880328ad0f1";
const DEAL_OTHER = "6ca20bbc-c338-4954-b31a-d0df70453d53";
const DEAL_UNPAID = "3d96339f-1515-4528-889f-e74cf1eb739c";
const P1 = { role: "partner", partnerKey: "crm-0acd", partnerName: "RAPID", memberId: "m-1" };
const P2 = { role: "partner", partnerKey: "crm-autre", partnerName: "AUTRE", memberId: "m-9" };
const SIG = "data:image/png;base64," + "A".repeat(400);

function setup() {
  const wix = createFakeWix({
    members: { "tok-p": { id: "m-1", name: "Christian" }, "tok-x": { id: "m-9", name: "Autre" } },
    data: {
      DGPartnerActivationRoster: [
        { partnerKey: "crm-0acd", partnerName: "RAPID PAREBRISE", partnerMemberId: "m-1", active: true, address: "1 rue A", postalCode: "93420", city: "Villepinte", partnerPhone: "0600000001", partnerEmail: "rpb@x.fr" },
        { partnerKey: "crm-autre", partnerName: "AUTRE", partnerMemberId: "m-9", active: true }
      ],
      DGDealDistribution: [
        { id: DEAL_PAID, assignedPartnerKey: "crm-0acd", status: "paid", dealNumber: 20206, firstName: "Jean", lastName: "Durand", phone: "0611111111", email: "j@d.fr", address: "5 rue B", postalCode: "95130", city: "Franconville", plate: "fr-123-ab", vehicle: "KIA XCEED", glazing: "Lunette arrière", insurance: "MAIF", bookingDate: "2026-12-14", bookingTime: "11:00" },
        { id: DEAL_OTHER, assignedPartnerKey: "crm-autre", status: "paid", firstName: "X" },
        { id: DEAL_UNPAID, assignedPartnerKey: "crm-0acd", status: "assigned", firstName: "Y" }
      ]
    }
  });
  let t = 0;
  const svc = createCessions({ wix, clock: () => new Date(Date.UTC(2026, 11, 13, 12, 0, t++)).toISOString() });
  return { wix, svc };
}

test("nettoyage de la fiche (mêmes règles qu'INTER GLASS)", () => {
  const d = cleanDossier({ nom: " Durand ", immatriculation: "fr-123-ab", vin: "vf1 abc 123", franchise: "75,50", rdvDate: "13/12/2026", assureurEmail: "SINISTRES@MAIF.FR" });
  assert.equal(d.nom, "Durand");
  assert.equal(d.immatriculation, "FR-123-AB");
  assert.equal(d.vin, "VF1ABC123");
  assert.equal(d.franchise, 75.5);
  assert.equal(d.rdvDate, "", "date mal formée ignorée");
  assert.equal(d.assureurEmail, "sinistres@maif.fr");
  assert.equal(cleanDossier({ franchise: "" }).franchise, null);
});

test("pré-remplissage depuis un DEAL payé du centre seulement", async () => {
  const { svc } = setup();
  const { prefill } = await svc.fromDeal(P1, DEAL_PAID);
  assert.equal(prefill.nom, "Durand");
  assert.equal(prefill.immatriculation, "FR-123-AB");
  assert.equal(prefill.assurance, "MAIF");
  assert.equal(prefill.dealNumber, 20206);
  await assert.rejects(() => svc.fromDeal(P1, DEAL_OTHER), e => e.code === "deal_introuvable");
  await assert.rejects(() => svc.fromDeal(P1, DEAL_UNPAID), e => e.code === "deal_non_paye");
});

test("création, une seule fiche par DEAL, cloisonnement entre centres", async () => {
  const { svc } = setup();
  const { prefill } = await svc.fromDeal(P1, DEAL_PAID);
  const r = await svc.save(P1, prefill);
  assert.equal(r.dossier.dealNumber, 20206);
  assert.equal(r.dossier.partnerKey, undefined, "la clé du centre n'est pas renvoyée");
  assert.deepEqual(await svc.fromDeal(P1, DEAL_PAID), { existingId: r.dossier.id });
  await assert.rejects(() => svc.save(P1, prefill), e => e.code === "dossier_existe_deja");
  await assert.rejects(() => svc.get(P2, r.dossier.id), e => e.code === "dossier_introuvable");
  assert.equal((await svc.list(P2)).length, 0);
  assert.equal((await svc.list(P1)).length, 1);
});

test("fiche : nom et téléphone obligatoires ; client hors DEAL possible", async () => {
  const { svc } = setup();
  await assert.rejects(() => svc.save(P1, { telephone: "06" }), e => e.code === "nom_requis");
  await assert.rejects(() => svc.save(P1, { nom: "A" }), e => e.code === "telephone_requis");
  const r = await svc.save(P1, { nom: "Martin", telephone: "0622222222" });
  assert.equal(r.dossier.dealId, "");
  const u = await svc.save(P1, { id: r.dossier.id, nom: "Martin", prenom: "Paul", telephone: "0622222222" });
  assert.equal(u.dossier.prenom, "Paul");
});

test("signature : champs requis, lu et approuvé, preuve horodatée (IP, empreinte)", async () => {
  const { svc } = setup();
  const r = await svc.save(P1, { nom: "Martin", telephone: "06", ville: "Sevran" });
  const id = r.dossier.id;
  await assert.rejects(() => svc.sign(P1, id, { dossier: { nom: "Martin" }, lu: true, signature: SIG }), e => e.code === "a_completer_assurance_immatriculation");
  const full = { nom: "Martin", telephone: "06", assurance: "MAIF", immatriculation: "ab-123-cd", ville: "Sevran" };
  await assert.rejects(() => svc.sign(P1, id, { dossier: full, lu: false, signature: SIG }), e => e.code === "lu_et_approuve_requis");
  await assert.rejects(() => svc.sign(P1, id, { dossier: full, lu: true, signature: "data:image/png;base64,xx" }), e => e.code === "signature_invalide");
  const s = await svc.sign(P1, id, { dossier: full, lu: true, signature: SIG, navigateur: "Chrome" }, { ip: "1.2.3.4" });
  assert.equal(s.dossier.signatureHash, createHash("sha256").update(SIG).digest("hex"));
  assert.equal(s.dossier.signatureIP, "1.2.3.4");
  assert.equal(s.dossier.signatureNavigateur, "Chrome");
  assert.equal(s.dossier.signatureLieu, "Sevran");
  assert.equal(s.dossier.immatriculation, "AB-123-CD");
  assert.match(s.dossier.signatureDate, /^2026-12-13T/);
});

test("envoi : signature obligatoire et e-mail valide", async () => {
  const { svc } = setup();
  const r = await svc.save(P1, { nom: "Martin", telephone: "06" });
  await assert.rejects(() => svc.markSent(P1, r.dossier.id, "s@maif.fr"), e => e.code === "signature_requise");
  await svc.sign(P1, r.dossier.id, { dossier: { nom: "Martin", telephone: "06", assurance: "MAIF", immatriculation: "AB-123-CD" }, lu: true, signature: SIG });
  await assert.rejects(() => svc.markSent(P1, r.dossier.id, "pas-un-email"), e => e.code === "email_assurance_invalide");
  const s = await svc.markSent(P1, r.dossier.id, "Sinistres@MAIF.fr");
  assert.equal(s.dossier.envoiAssuranceEmail, "sinistres@maif.fr");
  assert.ok(s.dossier.envoiAssuranceDate);
});

test("pièces : envoi en morceaux, relecture, suppression, contrôles", async () => {
  const { svc, wix } = setup();
  const r = await svc.save(P1, { nom: "Martin", telephone: "06" });
  const base = { dossierId: r.dossier.id, docId: "doc-12345678", type: "carte_grise", mime: "image/jpeg", name: "cg.jpg", total: 2 };
  await assert.rejects(() => svc.uploadPart(P1, { ...base, type: "autre", part: 0, data: "QUJD" }), e => e.code === "type_piece_inconnu");
  await assert.rejects(() => svc.uploadPart(P1, { ...base, mime: "image/gif", part: 0, data: "QUJD" }), e => e.code === "format_non_accepte");
  await assert.rejects(() => svc.uploadPart(P1, { ...base, part: 1, data: "QUJD" }), e => e.code === "piece_incomplete", "le 1er morceau doit exister");
  await svc.uploadPart(P1, { ...base, part: 0, data: "QUJD" });
  await svc.uploadPart(P1, { ...base, part: 1, data: "REVG" });
  await assert.rejects(() => svc.uploadPart(P2, { ...base, part: 0, data: "QUJD" }), e => e.code === "dossier_introuvable");
  const docs = (await svc.get(P1, r.dossier.id)).documents;
  assert.equal(docs.length, 1);
  assert.equal(docs[0].total, 2);
  assert.equal(docs[0].data, undefined, "la liste ne transporte pas le contenu");
  assert.equal((await svc.docPart(P1, "doc-12345678", 1)).data, "REVG");
  await assert.rejects(() => svc.docPart(P2, "doc-12345678", 0), e => e.code === "piece_introuvable");
  await svc.removeDoc(P1, "doc-12345678");
  assert.equal(wix.tables.get(C.documents).length, 0);
});

test("suppression d'un dossier : ses pièces partent avec lui", async () => {
  const { svc, wix } = setup();
  const r = await svc.save(P1, { nom: "Martin", telephone: "06" });
  await svc.uploadPart(P1, { dossierId: r.dossier.id, docId: "doc-abcdefgh", type: "facture", mime: "application/pdf", part: 0, total: 1, data: "QUJD" });
  await assert.rejects(() => svc.remove(P2, r.dossier.id), e => e.code === "dossier_introuvable");
  await svc.remove(P1, r.dossier.id);
  assert.equal(wix.tables.get(C.dossiers).length, 0);
  assert.equal(wix.tables.get(C.documents).length, 0);
});

test("assurances du centre : e-mail obligatoire, pas de doublon, cloisonnées", async () => {
  const { svc } = setup();
  await assert.rejects(() => svc.saveAssureur(P1, { nom: "MAIF", email: "x" }), e => e.code === "email_assurance_invalide");
  let list = await svc.saveAssureur(P1, { nom: "MAIF", email: "Sinistres@maif.fr" });
  assert.equal(list[0].email, "sinistres@maif.fr");
  await assert.rejects(() => svc.saveAssureur(P1, { nom: "maif ", email: "a@b.fr" }), e => e.code === "assurance_existe_deja");
  list = await svc.saveAssureur(P1, { id: list[0].id, nom: "MAIF", email: "bdg@maif.fr" });
  assert.equal(list[0].email, "bdg@maif.fr");
  assert.equal((await svc.assureurs(P2)).length, 0);
  await assert.rejects(() => svc.removeAssureur(P2, list[0].id), e => e.code === "assurance_introuvable");
  assert.equal((await svc.removeAssureur(P1, list[0].id)).length, 0);
});

test("société du centre : valeurs par défaut de sa fiche, enregistrement, contrôles", async () => {
  const { svc } = setup();
  const d = await svc.centre(P1);
  assert.equal(d.centre.enseigne, "RAPID PAREBRISE");
  assert.equal(d.centre.ville, "Villepinte");
  assert.equal(d.complete, false);
  assert.ok(d.missing.includes("siren"));
  await assert.rejects(() => svc.saveCentre(P1, { enseigne: "RAPID" }), e => e.code === "societe_incomplete");
  await assert.rejects(() => svc.saveCentre(P1, { enseigne: "RAPID", societe: "RPB SAS", siren: "123" }), e => e.code === "siren_invalide");
  await assert.rejects(() => svc.saveCentre(P1, { enseigne: "RAPID", societe: "RPB SAS", logo: "data:image/svg+xml;base64,AA" }), e => e.code === "logo_invalide");
  const s = await svc.saveCentre(P1, { enseigne: "RAPID", societe: "RPB SAS", adresse: "1 rue A", cp: "93420", ville: "Villepinte", tel: "06", email: "RPB@x.fr", siren: "850 683 772" });
  assert.equal(s.centre.siren, "850683772");
  assert.equal(s.complete, true);
  await svc.saveCentre(P1, { enseigne: "RAPID 2", societe: "RPB SAS" });
  assert.equal((await svc.centre(P1)).centre.enseigne, "RAPID 2");
  assert.equal((await svc.centre(P2)).saved, false, "le centre voisin n'est pas touché");
});

test("point d'entrée : origine, rôle, actions, IP de signature", async () => {
  const { wix } = setup();
  const h = createCessionsHandler({ config: loadConfig({}), wix });
  const req = (method, path, body, origin = ORIGIN, token = "tok-p") => new Request("https://x/api/cessions" + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { origin, authorization: "Bearer " + token, "x-dg-space": "partner", "content-type": "application/json", "x-forwarded-for": "5.6.7.8, 10.0.0.1" }
  });
  assert.equal((await h.GET(req("GET", "", null, "https://evil.example"))).status, 403);
  const created = await h.POST(req("POST", "", { action: "save", dossier: { nom: "Martin", telephone: "06" } }));
  assert.equal(created.status, 201);
  const id = (await created.json()).dossier.id;
  const signed = await (await h.POST(req("POST", "", { action: "sign", id, lu: true, signature: SIG, dossier: { nom: "Martin", telephone: "06", assurance: "MAIF", immatriculation: "AB-123-CD" } }))).json();
  assert.equal(signed.dossier.signatureIP, "5.6.7.8");
  assert.equal((await (await h.GET(req("GET", ""))).json()).dossiers.length, 1);
  assert.equal((await (await h.GET(req("GET", "", null, ORIGIN, "tok-x"))).json()).dossiers.length, 0);
  assert.equal((await h.POST(req("POST", "", { action: "inconnue" }))).status, 400);
  assert.equal((await h.POST(req("POST", "", { action: "save", dossier: { nom: "x".repeat(10), notes: "y".repeat(430000) } }))).status, 413);
});

test("société : Kbis et RC Pro, un seul par type, remplacement, cloisonnement", async () => {
  const { svc } = setup();
  let c = await svc.centre(P1);
  assert.deepEqual(c.documents, []);
  assert.deepEqual(c.docsMissing, ["kbis", "rc_pro"]);
  const base = { dossierId: "centre", mime: "application/pdf", name: "kbis.pdf" };
  await assert.rejects(() => svc.uploadPart(P1, { ...base, docId: "kbis-aaaaaaaa", type: "carte_grise", part: 0, total: 1, data: "QUJD" }), e => e.code === "type_piece_inconnu");
  await svc.uploadPart(P1, { ...base, docId: "kbis-aaaaaaaa", type: "kbis", part: 0, total: 1, data: "QUJD" });
  c = await svc.centre(P1);
  assert.deepEqual(c.docsMissing, ["rc_pro"]);
  // un nouveau Kbis en 2 morceaux remplace l'ancien seulement une fois complet
  await svc.uploadPart(P1, { ...base, docId: "kbis-bbbbbbbb", type: "kbis", part: 0, total: 2, data: "QUJD" });
  assert.equal((await svc.centre(P1)).documents.filter(d => d.type === "kbis").length, 2);
  await svc.uploadPart(P1, { ...base, docId: "kbis-bbbbbbbb", type: "kbis", part: 1, total: 2, data: "REVG" });
  c = await svc.centre(P1);
  assert.deepEqual(c.documents.filter(d => d.type === "kbis").map(d => d.docId), ["kbis-bbbbbbbb"]);
  await svc.uploadPart(P1, { ...base, docId: "rcpro-aaaaaaaa", type: "rc_pro", name: "rc.pdf", part: 0, total: 1, data: "QUJD" });
  assert.deepEqual((await svc.centre(P1)).docsMissing, []);
  assert.equal((await svc.docPart(P1, "kbis-bbbbbbbb", 1)).data, "REVG");
  // un autre centre ne voit ni ne lit ces documents
  assert.deepEqual((await svc.centre(P2)).documents, []);
  await assert.rejects(() => svc.docPart(P2, "kbis-bbbbbbbb", 0), e => e.code === "piece_introuvable");
  await assert.rejects(() => svc.removeDoc(P2, "rcpro-aaaaaaaa"), e => e.code === "piece_introuvable");
  await svc.removeDoc(P1, "rcpro-aaaaaaaa");
  assert.deepEqual((await svc.centre(P1)).docsMissing, ["rc_pro"]);
});

test("photos de l'intervention depuis le DEAL : dossier créé une fois, plusieurs photos par étape, limites", async () => {
  const { svc } = setup();
  const a = await svc.forDeal(P1, DEAL_PAID);
  assert.equal(a.dossier.dealId, DEAL_PAID);
  assert.equal(a.dossier.dealNumber, 20206);
  assert.equal(a.dossier.nom, "Durand", "fiche pré-remplie depuis le DEAL");
  const b = await svc.forDeal(P1, DEAL_PAID);
  assert.equal(b.dossier.id, a.dossier.id, "un seul dossier par DEAL");
  assert.deepEqual(await svc.fromDeal(P1, DEAL_PAID), { existingId: a.dossier.id }, "la cession reprend le même dossier");
  await assert.rejects(() => svc.forDeal(P1, DEAL_UNPAID), e => e.code === "deal_non_paye");
  await assert.rejects(() => svc.forDeal(P2, DEAL_PAID), e => e.code === "deal_introuvable");
  const up = (n, type = "photo_avant", extra = {}) => svc.uploadPart(P1, { dossierId: a.dossier.id, docId: "photo-" + String(n).padStart(8, "0"), type, mime: "image/jpeg", name: "p.jpg", total: 1, part: 0, data: "QUJD", ...extra });
  await up(1); await up(2); await up(3, "photo_pendant"); await up(4, "photo_apres");
  const docs = (await svc.get(P1, a.dossier.id)).documents;
  assert.equal(docs.filter(d => d.type === "photo_avant").length, 2, "plusieurs photos pour la même étape");
  assert.equal(docs.length, 4);
  await assert.rejects(() => up(5, "photo_avant", { mime: "application/pdf" }), e => e.code === "format_non_accepte");
  for (let i = 10; i < 23; i++) await up(i);
  await assert.rejects(() => up(99), e => e.code === "trop_de_photos");
});

test("point d'entrée : photosForDeal", async () => {
  const { wix } = setup();
  const handler = createCessionsHandler({ config: loadConfig({}), wix });
  const res = await handler.POST(new Request("https://x/api/cessions", { method: "POST", headers: { origin: ORIGIN, authorization: "Bearer tok-p", "x-dg-space": "partner", "content-type": "application/json" }, body: JSON.stringify({ action: "photosForDeal", dealId: DEAL_PAID }) }));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.dossier.dealId, DEAL_PAID);
});

test("mode test lié au compte du centre : activé, conservé par « Ma société », désactivable, cloisonné", async () => {
  const { svc } = setup();
  assert.deepEqual(await svc.access(P1), { testAccess: false });
  await svc.setTestAccess(P1, true);
  assert.deepEqual(await svc.access(P1), { testAccess: true });
  assert.deepEqual(await svc.access(P2), { testAccess: false }, "un autre centre n'est pas concerné");
  await svc.saveCentre(P1, { enseigne: "RAPID", societe: "RAPID SAS", adresse: "1 rue A", cp: "93420", ville: "Villepinte", tel: "06", email: "a@b.fr", siren: "123456789" });
  assert.deepEqual(await svc.access(P1), { testAccess: true }, "enregistrer « Ma société » ne retire pas le mode test");
  assert.equal((await svc.centre(P1)).centre.societe, "RAPID SAS");
  await svc.setTestAccess(P1, false);
  assert.deepEqual(await svc.access(P1), { testAccess: false });
  await svc.setTestAccess(P2, false);
  assert.deepEqual(await svc.access(P2), { testAccess: false });
});
