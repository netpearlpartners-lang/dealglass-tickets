import { test } from "node:test";
import assert from "node:assert/strict";
import { createClients, phoneKey, phoneVariants, vehiclesFromDeals, DEALS } from "../lib/clients.js";
import { createClientsHandler } from "../api/clients.js";
import { loadConfig } from "../lib/config.js";
import { createFakeWix } from "./fake-wix.js";

const ADMIN = { role: "admin", memberId: "a" };
const OP = { role: "operator", memberId: "o" };
const PARTNER = { role: "partner", memberId: "p", partnerKey: "k" };
const C1 = "5e3325f1-2ac1-49a1-abee-bfab32aa76b6";
const C2 = "7a1b2c3d-0000-4000-8000-000000000002";

function setup() {
  const wix = createFakeWix({
    members: { "tok-a": { id: "e8429079-3d9a-4f8e-9c8a-df5db03c3cca" } },
    contacts: [
      { id: C1, primaryInfo: { phone: "0626684258", email: "jean.dupont@example.com" }, info: {
        name: { first: "Jean", last: "Dupont" },
        emails: { items: [{ tag: "MAIN", email: "jean.dupont@example.com", primary: true }] },
        phones: { items: [{ tag: "MOBILE", countryCode: "FR", phone: "0626684258", primary: true }] },
        addresses: { items: [{ tag: "HOME", address: { addressLine: "1 rue de Paris", postalCode: "75001", city: "Paris", country: "FR" } }] } } },
      { id: C2, primaryInfo: { phone: "6 26 68 03 00" }, info: {
        name: { first: "Marie", last: "Durand" }, phones: { items: [{ tag: "MOBILE", phone: "6 26 68 03 00", primary: true }] } } }
    ],
    data: {
      [DEALS]: [
        { id: "d1", dealNumber: 20100, contactId: C1, phone: "0626684258", email: "jean.dupont@example.com", firstName: "Jean", lastName: "Dupont",
          plate: "AB-123-CD", vehicle: "Peugeot 208", insurance: "MAIF", bookingDate: "2026-11-02", status: "realized", address: "1 rue de Paris", postalCode: "75001", city: "Paris" },
        { id: "d2", dealNumber: 20180, phone: "+33 6 26 68 42 58", firstName: "Jean", lastName: "Dupont",
          plate: "EF-456-GH", vehicle: "Renault Clio", insurance: "AXA", plate2: "AB-123-CD", vehicle2: "Peugeot 208", insurance2: "MAIF",
          bookingDate: "2026-12-10", status: "accepted", address: "8 avenue Foch", postalCode: "69006", city: "Lyon" },
        { id: "d3", dealNumber: 20190, phone: "0700000000", lastName: "Autre", bookingDate: "2026-12-12" }
      ]
    }
  });
  return { wix, svc: createClients({ wix }) };
}

test("téléphone : tous les formats ramenés aux 9 chiffres utiles", () => {
  assert.equal(phoneKey("06 26 68 42 58"), "626684258");
  assert.equal(phoneKey("+33 6 26 68 42 58"), "626684258");
  assert.equal(phoneKey("0033626684258"), "626684258");
  assert.equal(phoneKey("6 26 68 03 00"), "626680300");
  assert.deepEqual(phoneVariants("0626684"), ["0626684", "626684", "6 26 68 4"]);
});

test("recherche réservée à l'équipe", async () => {
  const { svc } = setup();
  await assert.rejects(svc.search(PARTNER, "Dupont"), e => e.code === "reserve_equipe");
  await assert.rejects(svc.search(OP, "D"), e => e.code === "recherche_trop_courte");
});

test("recherche par début de téléphone : client connu avec ses DEAL (même sans lien contact)", async () => {
  const { svc } = setup();
  const r = await svc.search(OP, "06 26 68 4");
  assert.equal(r.length, 1);
  assert.equal(r[0].contactId, C1);
  assert.equal(r[0].dealsCount, 2);
  assert.equal(r[0].lastDealNumber, 20180);
  const r2 = await svc.search(OP, "0626680300");
  assert.equal(r2[0].contactId, C2);
});

test("recherche par nom et par e-mail", async () => {
  const { svc } = setup();
  assert.equal((await svc.search(ADMIN, "dupont"))[0].contactId, C1);
  assert.equal((await svc.search(ADMIN, "jean.dupont@"))[0].contactId, C1);
});

test("fiche : DEAL triés, véhicules uniques, préremplissage avec le dernier véhicule", async () => {
  const { svc } = setup();
  const f = await svc.get(OP, C1);
  assert.deepEqual(f.deals.map(d => d.dealNumber), [20180, 20100]);
  assert.deepEqual(f.vehicles.map(v => v.plate), ["EF-456-GH", "AB-123-CD"]);
  assert.equal(f.prefill.plate, "EF-456-GH");
  assert.equal(f.prefill.insurance, "AXA");
  assert.equal(f.prefill.city, "Paris");
  assert.equal(f.prefill.country, "France");
  await assert.rejects(svc.get(OP, "x"), e => e.code === "client_invalide");
});

test("véhicules : une immatriculation n'apparaît qu'une fois", () => {
  const v = vehiclesFromDeals([{ dealNumber: 1, plate: "AA 111 AA", vehicle: "A", bookingDate: "2026-01-01" }, { dealNumber: 2, plate: "AA111AA", vehicle: "A", bookingDate: "2026-02-01" }]);
  assert.equal(v.length, 1);
  assert.equal(v[0].lastDealNumber, 2);
});

test("mise à jour : nouvelle adresse et nouvel e-mail en premier, anciens gardés", async () => {
  const { svc, wix } = setup();
  const out = await svc.update(OP, { contactId: C1, firstName: "Jean", lastName: "Dupont", phone: "06 26 68 42 58",
    email: "Jean.Nouveau@example.com", address: "8 avenue Foch", postalCode: "69006", city: "Lyon", country: "France" });
  assert.deepEqual(out.updated, ["e-mail", "adresse"]);
  const u = wix.contactUpdates[0];
  assert.equal(u.revision, 1);
  assert.equal(u.info.emails.items[0].email, "jean.nouveau@example.com");
  assert.equal(u.info.emails.items[0].primary, true);
  assert.equal(u.info.emails.items[1].email, "jean.dupont@example.com");
  assert.equal(u.info.addresses.items[0].address.city, "Lyon");
  assert.equal(u.info.addresses.items[1].address.city, "Paris");
  assert.equal(u.info.phones, undefined);
  /* Rien de changé : aucun appel. */
  const again = await svc.update(OP, { contactId: C1, email: "jean.nouveau@example.com", address: "8 avenue Foch", postalCode: "69006", city: "Lyon" });
  assert.deepEqual(again.updated, []);
  assert.equal(wix.contactUpdates.length, 1);
});

test("mise à jour : nouveau téléphone principal, ancien gardé", async () => {
  const { svc, wix } = setup();
  const out = await svc.update(OP, { contactId: C1, phone: "07 11 22 33 44" });
  assert.deepEqual(out.updated, ["téléphone"]);
  const p = wix.contactUpdates[0].info.phones.items;
  assert.equal(p[0].phone, "0711223344");
  assert.equal(p[0].primary, true);
  assert.equal(p[1].phone, "0626684258");
  assert.equal(p[1].primary, false);
  await assert.rejects(svc.update(OP, { contactId: C1, email: "pas-un-mail" }), e => e.code === "email_invalide");
  await assert.rejects(svc.update(PARTNER, { contactId: C1 }), e => e.code === "reserve_equipe");
});

test("API : origine contrôlée, recherche et fiche", async () => {
  const { wix, svc } = setup();
  const h = createClientsHandler({ config: loadConfig({}), wix, svc });
  const hdr = { origin: "https://www.dealglass.center", authorization: "Bearer tok-a", "x-dg-space": "team" };
  const r = await h.GET(new Request("https://x/api/clients?q=Dupont", { headers: hdr }));
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.clients[0].contactId, C1);
  const f = await (await h.GET(new Request("https://x/api/clients?id=" + C1, { headers: hdr }))).json();
  assert.equal(f.deals.length, 2);
  const bad = await h.GET(new Request("https://x/api/clients?q=Dupont", { headers: { ...hdr, origin: "https://evil.example" } }));
  assert.equal(bad.status, 403);
});
