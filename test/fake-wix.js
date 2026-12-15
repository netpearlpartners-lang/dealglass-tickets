/* Base Wix simulée en mémoire pour les tests (aucun appel réseau). */
import { randomUUID } from "node:crypto";
import { HttpError } from "../lib/rules.js";

export function createFakeWix({ members = {}, data = {}, contacts = [] } = {}) {
  const contactRows = contacts.map(c => ({ revision: 1, ...c }));
  const contactUpdates = [];
  const tables = new Map(Object.entries(data).map(([k, rows]) => [k, rows.map(r => ({ ...r }))]));
  const sent = [];
  const table = name => { if (!tables.has(name)) tables.set(name, []); return tables.get(name); };
  const matches = (row, filter) => Object.entries(filter).every(([k, v]) => {
    if (v && typeof v === "object" && "$ne" in v) return row[k] !== v.$ne && !(v.$ne === "" && (row[k] === undefined || row[k] === ""));
    return row[k] === v;
  });
  let seq = 0;
  return {
    sent, tables,
    async currentMember(token) {
      const m = members[token];
      if (!m) throw new HttpError(401, "membre_inconnu");
      return { status: "APPROVED", contactId: "", name: "", ...m };
    },
    async query(collection, { filter = {}, sort, limit = 100, offset = 0, fields } = {}) {
      let rows = table(collection).filter(r => matches(r, filter));
      if (sort?.length) {
        const { fieldName, order } = sort[0];
        rows = [...rows].sort((a, b) => {
          const x = a[fieldName], y = b[fieldName];
          const c = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""));
          return order === "DESC" ? -c : c;
        });
      }
      const page = rows.slice(offset, offset + limit).map(r => ({ ...r }));
      return fields ? page.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => k === "id" || fields.includes(k)))) : page;
    },
    async queryAll(collection, filter = {}, sort) { return this.query(collection, { filter, sort, limit: 100000 }); },
    async get(collection, id) { const r = table(collection).find(x => x.id === id); return r ? { ...r } : null; },
    async insert(collection, row) {
      const saved = { ...row, id: randomUUID(), _createdDate: new Date(Date.now() + seq++).toISOString() };
      table(collection).push(saved);
      return { ...saved };
    },
    async replace(collection, id, data) {
      const t = table(collection), i = t.findIndex(x => x.id === id);
      if (i < 0) throw new HttpError(404, "introuvable");
      t[i] = { ...data, id, _createdDate: t[i]._createdDate };
      return { ...t[i] };
    },
    async remove(collection, id) {
      const t = table(collection), i = t.findIndex(x => x.id === id);
      if (i >= 0) t.splice(i, 1);
    },
    async patch(collection, id, fields) {
      const r = table(collection).find(x => x.id === id);
      if (!r) throw new HttpError(404, "introuvable");
      Object.assign(r, fields);
      return { ...r };
    },
    async sendEmail(e) { sent.push(e); return { emailTransmission: { id: randomUUID(), status: "ACCEPTED" } }; },
    contactRows, contactUpdates,
    /* Recherche simulée : le texte doit apparaître tel quel dans le nom, un e-mail ou un téléphone enregistré. */
    async contactsSearch(search, limit = 20) {
      const t = String(search).toLowerCase();
      return contactRows.filter(c => {
        const i = c.info || {};
        const hay = [i.name?.first, i.name?.last, ...(i.emails?.items || []).map(e => e.email), ...(i.phones?.items || []).map(p => p.phone)]
          .filter(Boolean).map(x => String(x).toLowerCase());
        return hay.some(h => h.includes(t));
      }).slice(0, limit).map(c => structuredClone(c));
    },
    async contactGet(id) { const c = contactRows.find(x => x.id === id); return c ? structuredClone(c) : null; },
    async contactUpdate(id, revision, info) {
      const c = contactRows.find(x => x.id === id);
      if (!c) throw new HttpError(404, "introuvable");
      if (c.revision !== revision) throw new HttpError(409, "wix_409");
      contactUpdates.push({ id, revision, info: structuredClone(info) });
      c.info = { ...c.info, ...structuredClone(info) };
      c.revision++;
      const pe = (c.info.emails?.items || []).find(e => e.primary), pp = (c.info.phones?.items || []).find(p => p.primary);
      c.primaryInfo = { email: pe?.email || c.primaryInfo?.email, phone: pp?.phone || c.primaryInfo?.phone };
      return structuredClone(c);
    }
  };
}
