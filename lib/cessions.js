/* Cessions de créance des centres partenaires (mêmes règles que le back-office INTER GLASS / Otto Parbrizz).
   Chaque centre ne voit et ne modifie que ses propres dossiers, pièces, assurances et informations société.
   Le PDF est fabriqué dans le navigateur du centre ; ce service garde les données, les pièces et la preuve de signature. */
import { createHash } from "node:crypto";
import { HttpError } from "./rules.js";

export const C = Object.freeze({
  dossiers: "DGCessionDossiers",
  documents: "DGCessionDocuments",
  assureurs: "DGCessionAssureurs",
  centres: "DGCessionCentres",
  deals: "DGDealDistribution",
  roster: "DGPartnerActivationRoster"
});

/* Champs de la fiche (repris de la fiche client INTER GLASS, partie dossier sinistre). */
export const TEXT_FIELDS = ["prenom", "nom", "telephone", "email", "adresse", "complementAdresse", "codePostal", "ville",
  "immatriculation", "vehicule", "vitrage", "assurance", "numeroContrat", "rdvDate", "rdvHeure", "lieuIntervention",
  "dateSinistre", "vin", "anneeVehicule", "assureurAdresse", "assureurTel", "assureurEmail", "notes"];
export const DOC_TYPES = Object.freeze({
  carte_grise: "Carte grise",
  attestation: "Attestation d’assurance",
  controle_technique: "Contrôle technique",
  facture: "Facture",
  bon_livraison: "Bon de livraison du pare-brise",
  photo_avant: "Photo avant l’intervention",
  photo_pendant: "Photo pendant l’intervention",
  photo_apres: "Photo après l’intervention"
});
/* Photos de l'intervention, prises depuis l'appli : plusieurs par étape, jointes au dossier envoyé à l'assurance. */
export const PHOTO_TYPES = Object.freeze(["photo_avant", "photo_pendant", "photo_apres"]);
export const MAX_PHOTOS_PER_STAGE = 15;
/* Documents de la société du centre, joints à chaque dossier envoyé à l'assurance (un seul par type). */
export const CENTRE_DOC_TYPES = Object.freeze({
  kbis: "Extrait Kbis",
  rc_pro: "Attestation d’assurance RC professionnelle"
});
export const CENTRE_DOSSIER = "centre";
const CENTRE_FIELDS = ["enseigne", "societe", "adresse", "cp", "ville", "tel", "email", "siren"];
const PAID = new Set(["paid", "realized", "realised", "completed", "done"]);
const MAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const CHUNK = 250000;
const MAX_PARTS = 70;
const LIST_FIELDS = ["partnerKey", "dealId", "dealNumber", "prenom", "nom", "telephone", "ville", "immatriculation", "vehicule", "assurance",
  "numeroContrat", "signatureDate", "envoiAssuranceDate", "envoiAssuranceEmail", "createdAt", "updatedAt"];

const clean = (v, max = 300) => typeof v === "string" ? v.trim().slice(0, max) : (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const normName = s => clean(s).toLowerCase();
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

/* Nettoie et normalise une fiche envoyée par le navigateur (mêmes transformations que la fiche INTER GLASS). */
export function cleanDossier(input = {}) {
  const d = {};
  for (const k of TEXT_FIELDS) d[k] = clean(input[k], k === "notes" ? 3000 : 300);
  d.immatriculation = d.immatriculation.toUpperCase();
  d.vin = d.vin.toUpperCase().replace(/\s+/g, "");
  d.assureurEmail = d.assureurEmail.toLowerCase();
  for (const k of ["rdvDate", "dateSinistre"]) if (d[k] && !isDate(d[k])) d[k] = "";
  if (d.rdvHeure && !/^\d{2}:\d{2}$/.test(d.rdvHeure)) d.rdvHeure = "";
  const f = String(input.franchise ?? "").replace(",", ".").trim();
  const n = f === "" ? null : Number(f);
  d.franchise = Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  return d;
}

const summary = row => Object.fromEntries(["id", ...LIST_FIELDS].filter(k => k !== "partnerKey").map(k => [k, row[k] ?? ""]));

export function createCessions({ wix, clock = () => new Date().toISOString() }) {
  function mustBePartner(user) {
    if (user?.role !== "partner" || !user.partnerKey) throw new HttpError(403, "reserve_aux_centres");
  }
  async function own(user, id) {
    mustBePartner(user);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(String(id || ""))) throw new HttpError(404, "dossier_introuvable");
    const row = await wix.get(C.dossiers, id);
    if (!row || row.partnerKey !== user.partnerKey) throw new HttpError(404, "dossier_introuvable");
    return row;
  }
  async function allPages(collection, filter, fields) {
    const rows = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const page = await wix.query(collection, { filter, limit: 100, offset, fields });
      rows.push(...page);
      if (page.length < 100) return rows;
    }
    return rows;
  }
  async function docList(user, dossierId) {
    const parts = await allPages(C.documents, { partnerKey: user.partnerKey, dossierId, part: 0 }, ["docId", "type", "name", "mime", "size", "total", "createdAt", "dossierId", "partnerKey", "part"]);
    return parts.map(p => ({ docId: p.docId, type: p.type, name: p.name, mime: p.mime, size: p.size, total: p.total, createdAt: p.createdAt || "" }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  async function removeDocParts(user, docId, dossierId) {
    const filter = { partnerKey: user.partnerKey, docId };
    if (dossierId) filter.dossierId = dossierId;
    const parts = await allPages(C.documents, filter, ["docId", "partnerKey"]);
    for (const p of parts) await wix.remove(C.documents, p.id);
    return parts.length;
  }

  return {
    /* ---------- informations société du centre (cessionnaire) ---------- */
    async centre(user) {
      mustBePartner(user);
      const saved = (await wix.query(C.centres, { filter: { partnerKey: user.partnerKey }, limit: 1 }))[0];
      const roster = (await wix.query(C.roster, { filter: { partnerKey: user.partnerKey }, limit: 1 }))[0] || {};
      const defaults = {
        enseigne: clean(roster.partnerName || user.partnerName), societe: "", adresse: clean(roster.address),
        cp: clean(roster.postalCode), ville: clean(roster.city), tel: clean(roster.partnerPhone), email: clean(roster.partnerEmail), siren: "", logo: ""
      };
      const centre = { ...defaults };
      if (saved) for (const k of [...CENTRE_FIELDS, "logo"]) if (clean(saved[k], 400000)) centre[k] = saved[k];
      const missing = ["enseigne", "societe", "adresse", "cp", "ville", "tel", "email", "siren"].filter(k => !clean(centre[k]));
      const documents = await docList(user, CENTRE_DOSSIER);
      const docsMissing = Object.keys(CENTRE_DOC_TYPES).filter(t => !documents.some(d => d.type === t));
      return { centre, saved: !!saved, complete: missing.length === 0, missing, documents, docsMissing };
    },
    async saveCentre(user, input = {}) {
      mustBePartner(user);
      const data = { partnerKey: user.partnerKey };
      for (const k of CENTRE_FIELDS) data[k] = clean(input[k], 200);
      data.email = data.email.toLowerCase();
      data.siren = data.siren.replace(/\s+/g, "");
      if (!data.enseigne || !data.societe) throw new HttpError(400, "societe_incomplete");
      if (data.siren && !/^\d{9}(\d{5})?$/.test(data.siren)) throw new HttpError(400, "siren_invalide");
      if (data.email && !MAIL_RE.test(data.email)) throw new HttpError(400, "email_invalide");
      const logo = clean(input.logo, 400000);
      if (logo && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo)) throw new HttpError(400, "logo_invalide");
      if (logo.length > 350000) throw new HttpError(413, "logo_trop_lourd");
      data.logo = logo;
      data.updatedAt = clock();
      const saved = (await wix.query(C.centres, { filter: { partnerKey: user.partnerKey }, limit: 1 }))[0];
      if (saved) await wix.replace(C.centres, saved.id, { ...data, ...(saved.testAccess === true ? { testAccess: true } : {}), createdAt: saved.createdAt || data.updatedAt });
      else await wix.insert(C.centres, { ...data, createdAt: data.updatedAt });
      return this.centre(user);
    },

    /* ---------- mode test lié au compte du centre (et plus seulement à l'appareil) ---------- */
    async access(user) {
      mustBePartner(user);
      const row = (await wix.query(C.centres, { filter: { partnerKey: user.partnerKey }, limit: 1 }))[0];
      return { testAccess: row?.testAccess === true };
    },
    async setTestAccess(user, on) {
      mustBePartner(user);
      const row = (await wix.query(C.centres, { filter: { partnerKey: user.partnerKey }, limit: 1 }))[0];
      const now = clock();
      if (row) await wix.patch(C.centres, row.id, { testAccess: on === true, updatedAt: now });
      else if (on === true) await wix.insert(C.centres, { partnerKey: user.partnerKey, testAccess: true, createdAt: now, updatedAt: now });
      return { testAccess: on === true };
    },

    /* ---------- dossiers ---------- */
    async list(user) {
      mustBePartner(user);
      const rows = await allPages(C.dossiers, { partnerKey: user.partnerKey }, LIST_FIELDS);
      return rows.map(summary).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },
    async get(user, id) {
      const row = await own(user, id);
      const dossier = {};
      for (const [k, v] of Object.entries(row)) if (!k.startsWith("_") && k !== "partnerKey") dossier[k] = v;
      return { dossier, documents: await docList(user, row.id) };
    },
    /* Pré-remplissage depuis un DEAL payé de ce centre (coordonnées client déverrouillées par le paiement). */
    async fromDeal(user, dealId) {
      mustBePartner(user);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(String(dealId || ""))) throw new HttpError(404, "deal_introuvable");
      const existing = (await wix.query(C.dossiers, { filter: { partnerKey: user.partnerKey, dealId }, limit: 1, fields: ["dealId", "partnerKey"] }))[0];
      if (existing) return { existingId: existing.id };
      const deal = await wix.get(C.deals, dealId);
      if (!deal || deal.assignedPartnerKey !== user.partnerKey) throw new HttpError(404, "deal_introuvable");
      if (!PAID.has(String(deal.status || "").toLowerCase())) throw new HttpError(409, "deal_non_paye");
      const prefill = cleanDossier({
        prenom: deal.firstName, nom: deal.lastName, telephone: deal.phone, email: deal.email,
        adresse: deal.address, codePostal: deal.postalCode, ville: deal.city,
        immatriculation: deal.plate, vehicule: deal.vehicle, vitrage: deal.glazing, assurance: deal.insurance,
        rdvDate: deal.bookingDate, rdvHeure: deal.bookingTime
      });
      return { prefill: { ...prefill, dealId, dealNumber: Number(deal.dealNumber) || null } };
    },
    /* Photos de l'intervention depuis le DEAL : le dossier du DEAL est créé s'il n'existe pas encore (fiche pré-remplie). */
    async forDeal(user, dealId) {
      const pre = await this.fromDeal(user, dealId);
      if (pre.existingId) return this.get(user, pre.existingId);
      const now = clock();
      const { dealId: id, dealNumber, ...fields } = pre.prefill;
      const saved = await wix.insert(C.dossiers, { ...fields, partnerKey: user.partnerKey, dealId: id, dealNumber, createdByMemberId: user.memberId, createdAt: now, updatedAt: now });
      return this.get(user, saved.id);
    },
    async save(user, input = {}) {
      mustBePartner(user);
      const data = cleanDossier(input);
      if (!data.nom && !data.prenom) throw new HttpError(400, "nom_requis");
      if (!data.telephone) throw new HttpError(400, "telephone_requis");
      const now = clock();
      if (input.id) {
        const row = await own(user, input.id);
        const kept = {};
        for (const [k, v] of Object.entries(row)) if (!k.startsWith("_") && k !== "id") kept[k] = v;
        const saved = await wix.replace(C.dossiers, row.id, { ...kept, ...data, partnerKey: user.partnerKey, updatedAt: now });
        return this.get(user, saved.id);
      }
      let dealId = "", dealNumber = null;
      if (input.dealId) {
        const pre = await this.fromDeal(user, input.dealId);
        if (pre.existingId) throw new HttpError(409, "dossier_existe_deja");
        dealId = pre.prefill.dealId; dealNumber = pre.prefill.dealNumber;
      }
      const saved = await wix.insert(C.dossiers, { ...data, partnerKey: user.partnerKey, dealId, dealNumber, createdByMemberId: user.memberId, createdAt: now, updatedAt: now });
      return this.get(user, saved.id);
    },
    async remove(user, id) {
      const row = await own(user, id);
      const docs = await docList(user, row.id);
      for (const d of docs) await removeDocParts(user, d.docId, row.id);
      await wix.remove(C.dossiers, row.id);
      return { removed: row.id };
    },
    /* Signature du client : fiche à jour + preuve (horodatage serveur, IP, navigateur, empreinte SHA-256 de l'image). */
    async sign(user, id, input = {}, { ip = "" } = {}) {
      const row = await own(user, id);
      const data = cleanDossier(input.dossier || {});
      const missing = [["nom", "nom"], ["assurance", "assurance"], ["immatriculation", "immatriculation"]].filter(([k]) => !data[k]).map(([, l]) => l);
      if (missing.length) throw new HttpError(400, "a_completer_" + missing.join("_"));
      if (input.lu !== true) throw new HttpError(400, "lu_et_approuve_requis");
      const image = clean(input.signature, 400000);
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{200,}$/.test(image)) throw new HttpError(400, "signature_invalide");
      if (image.length > 350000) throw new HttpError(413, "signature_trop_lourde");
      const centre = (await this.centre(user)).centre;
      const kept = {};
      for (const [k, v] of Object.entries(row)) if (!k.startsWith("_") && k !== "id") kept[k] = v;
      const now = clock();
      const evidence = {
        signatureClient: image,
        signatureDate: now,
        signatureHash: createHash("sha256").update(image).digest("hex"),
        signatureNavigateur: clean(input.navigateur, 40) || "Navigateur",
        signatureIP: clean(ip, 64),
        signatureLieu: data.ville || centre.ville || ""
      };
      await wix.replace(C.dossiers, row.id, { ...kept, ...data, ...evidence, partnerKey: user.partnerKey, updatedAt: now });
      return this.get(user, row.id);
    },
    async markSent(user, id, email) {
      const row = await own(user, id);
      const to = clean(email).toLowerCase();
      if (!row.signatureClient) throw new HttpError(409, "signature_requise");
      if (!MAIL_RE.test(to)) throw new HttpError(400, "email_assurance_invalide");
      const now = clock();
      await wix.patch(C.dossiers, row.id, { envoiAssuranceDate: now, envoiAssuranceEmail: to, updatedAt: now });
      return this.get(user, row.id);
    },

    /* ---------- pièces justificatives (découpées en morceaux de 250 000 caractères) ---------- */
    async uploadPart(user, input = {}) {
      const forCentre = input.dossierId === CENTRE_DOSSIER;
      if (forCentre) mustBePartner(user);
      const row = forCentre ? { id: CENTRE_DOSSIER } : await own(user, input.dossierId);
      const type = clean(input.type), mime = clean(input.mime), docId = clean(input.docId, 64);
      const part = Number(input.part), total = Number(input.total), data = typeof input.data === "string" ? input.data : "";
      if (!(forCentre ? CENTRE_DOC_TYPES : DOC_TYPES)[type]) throw new HttpError(400, "type_piece_inconnu");
      if (!["image/jpeg", "application/pdf"].includes(mime)) throw new HttpError(400, "format_non_accepte");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(docId)) throw new HttpError(400, "piece_invalide");
      if (!Number.isInteger(total) || total < 1 || total > MAX_PARTS || !Number.isInteger(part) || part < 0 || part >= total) throw new HttpError(400, "morceau_invalide");
      if (!data || data.length > CHUNK || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, "morceau_invalide");
      if (PHOTO_TYPES.includes(type)) {
        if (mime !== "image/jpeg") throw new HttpError(400, "format_non_accepte");
        if (part === 0 && (await docList(user, row.id)).filter(d => d.type === type).length >= MAX_PHOTOS_PER_STAGE) throw new HttpError(409, "trop_de_photos");
      }
      if (part > 0) {
        const first = (await wix.query(C.documents, { filter: { partnerKey: user.partnerKey, dossierId: row.id, docId, part: 0 }, limit: 1, fields: ["docId", "total"] }))[0];
        if (!first || first.total !== total) throw new HttpError(409, "piece_incomplete");
      }
      await wix.insert(C.documents, {
        partnerKey: user.partnerKey, dossierId: row.id, docId, type, name: clean(input.name, 120) || type,
        mime, size: Math.round(Number(input.size) || data.length * 0.75), part, total, data, createdAt: clock()
      });
      if (forCentre && part === total - 1) {
        /* Le nouveau document remplace l'ancien du même type, une fois entièrement reçu. */
        const old = (await docList(user, CENTRE_DOSSIER)).filter(d => d.type === type && d.docId !== docId);
        for (const d of old) await removeDocParts(user, d.docId, CENTRE_DOSSIER);
      }
      return { docId, part, total };
    },
    async docPart(user, docId, part) {
      mustBePartner(user);
      const p = Number(part);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(String(docId || "")) || !Number.isInteger(p) || p < 0) throw new HttpError(404, "piece_introuvable");
      const row = (await wix.query(C.documents, { filter: { partnerKey: user.partnerKey, docId, part: p }, limit: 1 }))[0];
      if (!row) throw new HttpError(404, "piece_introuvable");
      return { docId, part: p, total: row.total, name: row.name, mime: row.mime, type: row.type, data: row.data };
    },
    async removeDoc(user, docId) {
      mustBePartner(user);
      const n = await removeDocParts(user, clean(docId, 64));
      if (!n) throw new HttpError(404, "piece_introuvable");
      return { removed: docId };
    },

    /* ---------- assurances du centre (nom + e-mail sinistres) ---------- */
    async assureurs(user) {
      mustBePartner(user);
      const rows = await allPages(C.assureurs, { partnerKey: user.partnerKey });
      return rows.map(a => ({ id: a.id, nom: a.nom || "", email: a.email || "", adresse: a.adresse || "", telephone: a.telephone || "" }))
        .sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
    },
    async saveAssureur(user, input = {}) {
      mustBePartner(user);
      const data = { nom: clean(input.nom, 120), email: clean(input.email, 160).toLowerCase(), adresse: clean(input.adresse, 300), telephone: clean(input.telephone, 40) };
      if (!data.nom) throw new HttpError(400, "nom_assurance_requis");
      if (!MAIL_RE.test(data.email)) throw new HttpError(400, "email_assurance_invalide");
      const list = await this.assureurs(user);
      if (list.some(a => a.id !== input.id && normName(a.nom) === normName(data.nom))) throw new HttpError(409, "assurance_existe_deja");
      if (input.id) {
        const row = await wix.get(C.assureurs, input.id);
        if (!row || row.partnerKey !== user.partnerKey) throw new HttpError(404, "assurance_introuvable");
        await wix.replace(C.assureurs, row.id, { ...data, partnerKey: user.partnerKey });
      } else await wix.insert(C.assureurs, { ...data, partnerKey: user.partnerKey });
      return this.assureurs(user);
    },
    async removeAssureur(user, id) {
      mustBePartner(user);
      const row = await wix.get(C.assureurs, String(id || ""));
      if (!row || row.partnerKey !== user.partnerKey) throw new HttpError(404, "assurance_introuvable");
      await wix.remove(C.assureurs, row.id);
      return this.assureurs(user);
    }
  };
}
