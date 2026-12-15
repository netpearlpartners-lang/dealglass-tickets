/* Fiches clients (saisie intelligente des DEAL, décision de Chris du 15/12/2026).
   - Recherche d'un client connu parmi les contacts Wix du site France (≈ 20 000) par téléphone, nom ou e-mail.
   - Fiche client : coordonnées du contact + historique de ses DEAL (DGDealDistribution) + véhicules et assurances connus.
   - Mise à jour de la fiche Wix quand l'opérateur reprend un client connu et change une information :
     nouvelle adresse, nouvel e-mail, nouveau téléphone, nom corrigé. Les véhicules et assurances restent
     dans l'historique des DEAL (les contacts Wix n'ont pas de champ véhicule).
   Réservé à l'équipe (administrateur et opérateurs). */
import { HttpError } from "./rules.js";

export const DEALS = "DGDealDistribution";
const DEAL_FIELDS = ["dealNumber", "status", "firstName", "lastName", "phone", "email", "address", "postalCode", "city", "country",
  "plate", "vehicle", "insurance", "plate2", "vehicle2", "insurance2", "plate3", "vehicle3", "insurance3", "glazing",
  "bookingDate", "bookingTime", "receivedAt", "assignedPartnerLabel", "contactId"];
const CACHE_MS = 60 * 1000;

const txt = (v, max = 300) => (v === null || v === undefined ? "" : String(v)).trim().slice(0, max);
const low = v => txt(v, 320).toLowerCase();

/* Téléphone français ramené à ses 9 derniers chiffres utiles : 06 26 68 42 58, +33 6 26…, 0033 6…, « 6 26 68 » → 626684258. */
export function phoneKey(v) {
  let d = String(v || "").replace(/\D/g, "");
  if (d.startsWith("0033")) d = d.slice(4);
  else if (d.startsWith("33") && d.length >= 11) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return d;
}

/* Variantes envoyées à la recherche Wix, qui compare le texte tel qu'il est enregistré (formats mélangés). */
export function phoneVariants(v) {
  const k = phoneKey(v);
  if (k.length < 5) return [];
  const spaced = k.replace(/^(\d)(\d{0,2})(\d{0,2})(\d{0,2})(\d{0,2})$/, (m, a, b, c, d, e) => [a, b, c, d, e].filter(Boolean).join(" "));
  return [...new Set(["0" + k, k, spaced])];
}

function contactSummary(c) {
  const i = c?.info || {};
  const phones = (i.phones?.items || []).map(p => txt(p.phone, 50)).filter(Boolean);
  const emails = (i.emails?.items || []).map(e => low(e.email)).filter(Boolean);
  const a = (i.addresses?.items || [])[0]?.address || {};
  return {
    contactId: c.id,
    firstName: txt(i.name?.first, 100),
    lastName: txt(i.name?.last, 100),
    phone: txt(c.primaryInfo?.phone, 50) || phones[0] || "",
    email: low(c.primaryInfo?.email) || emails[0] || "",
    phones, emails,
    address: txt(a.addressLine || a.formatted || [a.streetAddress?.number, a.streetAddress?.name].filter(Boolean).join(" "), 300),
    postalCode: txt(a.postalCode, 20),
    city: txt(a.city, 120),
    country: txt(a.country, 10)
  };
}

const dealDate = d => txt(d.bookingDate, 30) || txt(d.receivedAt, 30) || txt(d._createdDate, 30);

function dealSummary(d) {
  return {
    dealId: d.id, dealNumber: Number(d.dealNumber) || null, status: txt(d.status, 40),
    date: dealDate(d), bookingTime: txt(d.bookingTime, 10),
    glazing: txt(d.glazing, 200), plate: txt(d.plate, 20), vehicle: txt(d.vehicle, 120), insurance: txt(d.insurance, 120),
    partner: txt(d.assignedPartnerLabel, 120),
    address: txt(d.address, 300), postalCode: txt(d.postalCode, 20), city: txt(d.city, 120)
  };
}

/* Véhicules connus : un par immatriculation, le plus récent d'abord (véhicules 1 à 3 de chaque DEAL). */
export function vehiclesFromDeals(deals) {
  const out = new Map();
  for (const d of [...deals].sort((a, b) => dealDate(b).localeCompare(dealDate(a)))) {
    for (const s of ["", "2", "3"]) {
      const plate = txt(d["plate" + s], 20).toUpperCase().replace(/\s+/g, "");
      const vehicle = txt(d["vehicle" + s], 120), insurance = txt(d["insurance" + s], 120);
      if (!plate && !vehicle) continue;
      const k = plate || "v:" + low(vehicle);
      if (out.has(k)) continue;
      out.set(k, { plate: txt(d["plate" + s], 20), vehicle, insurance, lastDealNumber: Number(d.dealNumber) || null, lastDate: dealDate(d) });
    }
  }
  return [...out.values()];
}

export function createClients({ wix, now = () => Date.now() }) {
  let cache = null;
  async function deals() {
    if (cache && now() - cache.at < CACHE_MS) return cache.rows;
    const rows = [];
    for (let offset = 0; offset < 20000; offset += 100) {
      const page = await wix.query(DEALS, { limit: 100, offset, fields: DEAL_FIELDS });
      rows.push(...page);
      if (page.length < 100) break;
    }
    cache = { at: now(), rows };
    return rows;
  }
  const team = user => { if (user?.role !== "admin" && user?.role !== "operator") throw new HttpError(403, "reserve_equipe"); };
  /* DEAL d'un client : relié au contact, ou même téléphone, ou même e-mail. */
  const dealsOf = (rows, s) => {
    const keys = new Set([...(s.phones || []), s.phone].map(phoneKey).filter(k => k.length >= 9));
    const mails = new Set([...(s.emails || []), s.email].map(low).filter(Boolean));
    return rows.filter(d => (s.contactId && d.contactId === s.contactId) ||
      (keys.size && keys.has(phoneKey(d.phone))) || (mails.size && mails.has(low(d.email))));
  };

  return {
    phoneKey,
    /* GET ?q= : 8 clients au plus. Téléphone dès 6 chiffres, nom ou e-mail dès 2 caractères. */
    async search(user, q) {
      team(user);
      const query = txt(q, 100);
      const digits = query.replace(/\D/g, "");
      const isPhone = digits.length >= 6 && digits.length / query.replace(/[\s.+()-]/g, "").length > 0.8;
      if (!isPhone && query.length < 2) throw new HttpError(400, "recherche_trop_courte");
      const terms = isPhone ? phoneVariants(query) : [query];
      const found = new Map();
      for (const t of terms) {
        for (const c of await wix.contactsSearch(t, 20)) if (!found.has(c.id)) found.set(c.id, contactSummary(c));
        if (found.size >= 20) break;
      }
      let list = [...found.values()];
      if (isPhone) {
        const key = phoneKey(query);
        list = list.filter(s => [s.phone, ...s.phones].some(p => phoneKey(p).startsWith(key)));
      }
      const rows = await deals();
      return list.slice(0, 8).map(s => {
        const own = dealsOf(rows, s).sort((a, b) => dealDate(b).localeCompare(dealDate(a)));
        const last = own[0];
        return {
          contactId: s.contactId, firstName: s.firstName, lastName: s.lastName, phone: s.phone, email: s.email,
          city: s.city || txt(last?.city, 120), postalCode: s.postalCode || txt(last?.postalCode, 20),
          dealsCount: own.length, lastDealNumber: last ? Number(last.dealNumber) || null : null, lastDealDate: last ? dealDate(last) : ""
        };
      });
    },

    /* GET ?id= : fiche complète. prefill = ce qu'on reprend dans un nouveau DEAL (adresse la plus récente, dernier véhicule). */
    async get(user, contactId) {
      team(user);
      const id = txt(contactId, 64);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new HttpError(400, "client_invalide");
      const c = await wix.contactGet(id);
      if (!c) throw new HttpError(404, "client_introuvable");
      const s = contactSummary(c);
      const own = dealsOf(await deals(), s).sort((a, b) => dealDate(b).localeCompare(dealDate(a)));
      const vehicles = vehiclesFromDeals(own);
      const last = own[0] || {};
      const prefill = {
        firstName: s.firstName || txt(last.firstName, 100), lastName: s.lastName || txt(last.lastName, 100),
        phone: s.phone || txt(last.phone, 50), email: s.email || low(last.email),
        address: s.address || txt(last.address, 300), postalCode: s.postalCode || txt(last.postalCode, 20),
        city: s.city || txt(last.city, 120), country: txt(last.country, 40) || (s.country === "CH" ? "Suisse" : "France"),
        plate: vehicles[0]?.plate || "", vehicle: vehicles[0]?.vehicle || "", insurance: vehicles[0]?.insurance || ""
      };
      return {
        client: { ...s, createdDate: txt(c.createdDate, 30) },
        deals: own.map(dealSummary),
        vehicles, prefill
      };
    },

    /* POST {action:"update", contactId, firstName, lastName, phone, email, address, postalCode, city, country}
       Met à jour le contact Wix avec ce qui a changé. Les anciennes coordonnées sont gardées en second. */
    async update(user, b) {
      team(user);
      const id = txt(b?.contactId, 64);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new HttpError(400, "client_invalide");
      const c = await wix.contactGet(id);
      if (!c) throw new HttpError(404, "client_introuvable");
      const i = c.info || {};
      const info = {}, changed = [];

      const first = txt(b.firstName, 100), last = txt(b.lastName, 100);
      if ((first && first !== txt(i.name?.first, 100)) || (last && last !== txt(i.name?.last, 100))) {
        info.name = { first: first || txt(i.name?.first, 100), last: last || txt(i.name?.last, 100) };
        changed.push("nom");
      }

      const email = low(b.email);
      if (email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "email_invalide");
        const items = (i.emails?.items || []).map(e => ({ tag: e.tag || "MAIN", email: e.email, primary: false }));
        const known = items.find(e => low(e.email) === email);
        const primaryNow = low(c.primaryInfo?.email);
        if (primaryNow !== email) {
          if (known) known.primary = true; else items.unshift({ tag: "MAIN", email, primary: true });
          if (known) { items.splice(items.indexOf(known), 1); items.unshift(known); }
          info.emails = { items: items.slice(0, 50) };
          changed.push("e-mail");
        }
      }

      const phone = txt(b.phone, 50), key = phoneKey(phone);
      if (key.length >= 9) {
        const items = (i.phones?.items || []).map(p => ({ tag: p.tag || "MOBILE", countryCode: p.countryCode, phone: p.phone, primary: false }));
        const idx = items.findIndex(p => phoneKey(p.phone) === key);
        if (phoneKey(c.primaryInfo?.phone) !== key) {
          let item = idx >= 0 ? items.splice(idx, 1)[0] : { tag: "MOBILE", countryCode: "FR", phone: "0" + key };
          item.primary = true;
          items.unshift(item);
          for (const p of items) if (!p.countryCode) delete p.countryCode;
          info.phones = { items: items.slice(0, 50) };
          changed.push("téléphone");
        }
      }

      const line = txt(b.address, 300), postalCode = txt(b.postalCode, 20), city = txt(b.city, 120);
      if (line || postalCode || city) {
        const items = (i.addresses?.items || []).map(a => ({ tag: a.tag || "HOME", address: a.address }));
        const cur = items[0]?.address || {};
        const same = low(cur.addressLine || cur.formatted) === low(line) && low(cur.postalCode) === low(postalCode) && low(cur.city) === low(city);
        if (!same) {
          const country = /suisse/i.test(txt(b.country, 40)) ? "CH" : "FR";
          const address = { country, city, postalCode, addressLine: line };
          for (const k of Object.keys(address)) if (!address[k]) delete address[k];
          info.addresses = { items: [{ tag: "HOME", address }, ...items].slice(0, 50) };
          changed.push("adresse");
        }
      }

      if (!changed.length) return { updated: [] };
      await wix.contactUpdate(id, c.revision, info);
      cache = null;
      return { updated: changed };
    }
  };
}
