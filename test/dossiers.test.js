import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../lib/config.js";
import { createDossiersHandler } from "../api/dossiers.js";
import { createFakeWix } from "./fake-wix.js";

const ORIGIN = "https://www.partner-dealglass.center";
const ID_A = "6fa68c66-c49a-4672-a0bc-3880328ad0f1";
const ID_B = "6ca20bbc-c338-4954-b31a-d0df70453d53";
const ID_C = "3d96339f-1515-4528-889f-e74cf1eb739c";
const ID_D = "11111111-2222-3333-4444-555555555555";

function setup() {
  const wix = createFakeWix({
    members: { "tok-p": { id: "m-1", name: "Christian" }, "tok-x": { id: "m-9", name: "Autre" } },
    data: {
      DGPartnerActivationRoster: [
        { partnerKey: "crm-0acd", partnerName: "RAPID", partnerMemberId: "m-1", active: true },
        { partnerKey: "crm-autre", partnerName: "AUTRE", partnerMemberId: "m-9", active: true }
      ],
      DGDealDistribution: [
        { id: ID_A, assignedPartnerKey: "crm-0acd", status: "assigned", plate: "CW-123-AB", vehicle: "HONDA", insurance: "AXA", plate2: "", firstName: "Jean", lastName: "Client", phone: "0600000000", email: "j@c.fr", address: "1 rue X" },
        { id: ID_B, assignedPartnerKey: "crm-autre", status: "assigned", plate: "XX-999-XX", insurance: "MAIF" },
        { id: ID_C, assignedPartnerKey: "crm-0acd", status: "cancelled", plate: "ZZ-000-ZZ", insurance: "MAAF" },
        { id: ID_D, assignedPartnerKey: "crm-0acd", status: "paid", plate: "FR-111-AA", vehicle: "KIA", insurance: "Néant", plate2: "AB-222-CD", insurance2: "GMF" }
      ]
    }
  });
  return createDossiersHandler({ config: loadConfig({}), wix });
}
const req = (ids, token = "tok-p", origin = ORIGIN, space = "partner") => new Request("https://x/api/dossiers?ids=" + ids.join(","), {
  headers: { origin, authorization: "Bearer " + token, "x-dg-space": space }
});

test("le centre voit immatriculation, modèle et assurance de SES DEAL, sans données personnelles", async () => {
  const h = setup();
  const r = await h.GET(req([ID_A, ID_B, ID_C, ID_D]));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  const { deals } = await r.json();
  assert.deepEqual(Object.keys(deals).sort(), [ID_A, ID_D].sort(), "pas le DEAL d'un autre centre ni un DEAL annulé");
  assert.deepEqual(deals[ID_A], { plate: "CW-123-AB", vehicle: "HONDA", insurance: "AXA" });
  assert.equal(deals[ID_D].plate2, "AB-222-CD");
  assert.equal(deals[ID_D].insurance2, "GMF");
  const all = JSON.stringify(deals);
  for (const secret of ["Jean", "0600000000", "j@c.fr", "1 rue X"]) assert.ok(!all.includes(secret), "jamais de donnée personnelle : " + secret);
});

test("un autre centre ne voit pas ces DEAL", async () => {
  const { deals } = await (await setup().GET(req([ID_A, ID_D], "tok-x"))).json();
  assert.deepEqual(deals, {});
});

test("contrôles : origine, espace, connexion, identifiants invalides", async () => {
  const h = setup();
  assert.equal((await h.GET(req([ID_A], "tok-p", "https://evil.example"))).status, 403);
  assert.equal((await h.GET(req([ID_A], "tok-p", ORIGIN, "team"))).status, 403);
  assert.equal((await h.GET(req([ID_A], "inconnu"))).status, 401);
  assert.deepEqual((await (await h.GET(req(["../x", "a b"]))).json()).deals, {});
});
