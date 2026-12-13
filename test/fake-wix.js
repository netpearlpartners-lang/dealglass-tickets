/* Base Wix simulée en mémoire pour les tests (aucun appel réseau). */
import { randomUUID } from "node:crypto";
import { HttpError } from "../lib/rules.js";

export function createFakeWix({ members = {}, data = {} } = {}) {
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
    async sendEmail(e) { sent.push(e); return { emailTransmission: { id: randomUUID(), status: "ACCEPTED" } }; }
  };
}
