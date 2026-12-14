/* Orchestration : lecture, création et mise à jour des tickets, e-mails, reprise des signalements. */
import { createHash } from "node:crypto";
import { COLLECTIONS } from "./config.js";
import {
  HttpError, canView, visibleMessages, presentTicket, planCreate, planAction,
  matchesFilters, summarize, legacyToTicket, isStaff, dealNumbersInText, internalCandidates
} from "./rules.js";
import { buildEmail } from "./email.js";

export function createService({ wix, config, clock = () => new Date().toISOString() }) {
  async function nextNumber() {
    const last = await wix.query(COLLECTIONS.tickets, { sort: [{ fieldName: "number", order: "DESC" }], limit: 1 });
    const n = Number(last[0]?.number);
    return Number.isSafeInteger(n) && n > 0 ? n + 1 : 1;
  }

  /* Deux créations simultanées pourraient prendre le même numéro : on vérifie et on corrige. */
  async function insertTicketWithNumber(data) {
    let number = await nextNumber();
    let saved = await wix.insert(COLLECTIONS.tickets, { ...data, number });
    for (let attempt = 0; attempt < 3; attempt++) {
      const same = await wix.query(COLLECTIONS.tickets, { filter: { number }, sort: [{ fieldName: "_createdDate", order: "ASC" }], limit: 5 });
      if (same.length <= 1 || same[0].id === saved.id) return saved;
      number = await nextNumber();
      saved = await wix.patch(COLLECTIONS.tickets, saved.id, { number });
    }
    return saved;
  }

  async function recipientFor(ticket) {
    if (ticket.type === "client") {
      const deal = ticket.dealId ? await wix.get(COLLECTIONS.deals, ticket.dealId) : null;
      if (!deal?.contactId) return null;
      return { kind: "client", contactId: deal.contactId, siteId: config.franceSiteId, name: deal.firstName || "" };
    }
    if (!ticket.partnerContactId) return null;
    return { kind: "partner", contactId: ticket.partnerContactId, siteId: config.partnerSiteId, name: ticket.partnerName || "" };
  }

  async function notify(plan, ticket, messageBody) {
    if (!plan) return null;
    if (!config.emailEnabled) return { kind: plan.kind, status: "desactive" };
    try {
      const recipient = await recipientFor(ticket);
      if (!recipient) return { kind: plan.kind, status: "destinataire_inconnu" };
      const { subject, html } = buildEmail({ kind: plan.kind, ticket, recipient, messageBody, config });
      const idempotencyKey = toUuid(createHash("sha256").update("dg-ticket:" + ticket.id + ":" + plan.kind + ":" + ticket.updatedAt).digest("hex"));
      await wix.sendEmail({ contactId: recipient.contactId, siteId: recipient.siteId, subject, html, idempotencyKey });
      return { kind: plan.kind, status: "envoye" };
    } catch (e) {
      console.error("DG_TICKET_EMAIL", plan.kind, e?.code || e?.message);
      return { kind: plan.kind, status: "echec" };
    }
  }

  /* Retrouve le DEAL désigné par un numéro (public ou interne). Pour un centre, seulement ses propres DEAL. */
  async function findDeal(number, partnerKey) {
    const found = [];
    for (const n of internalCandidates(number)) {
      for (const d of await wix.query(COLLECTIONS.deals, { filter: { dealNumber: n }, limit: 5 })) found.push(d);
    }
    if (partnerKey) return found.find(d => d.assignedPartnerKey === partnerKey) || null;
    return found.length === 1 ? found[0] : null;
  }
  async function dealFromText(partnerKey, ...texts) {
    if (!partnerKey) return null;
    for (const n of dealNumbersInText(...texts)) { const d = await findDeal(n, partnerKey); if (d) return d; }
    return null;
  }
  const dealFields = deal => ({ dealId: deal.id, dealNumber: Number.isSafeInteger(Number(deal.dealNumber)) ? Number(deal.dealNumber) : null });

  async function loadTicket(user, id) {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(String(id || ""))) throw new HttpError(400, "identifiant_invalide");
    const ticket = await wix.get(COLLECTIONS.tickets, id);
    if (!ticket || !canView(user, ticket)) throw new HttpError(404, "ticket_introuvable");
    return ticket;
  }

  async function messagesOf(ticketId) {
    return wix.queryAll(COLLECTIONS.messages, { ticketId }, [{ fieldName: "createdAt", order: "ASC" }]);
  }

  const presentMessage = m => ({
    id: m.id, authorRole: m.authorRole, authorName: m.authorName, body: m.body,
    visibility: m.visibility, kind: m.kind, createdAt: m.createdAt
  });

  return {
    async list(user, filters = {}) {
      const base = user.role === "partner" ? { partnerKey: user.partnerKey } : {};
      const all = (await wix.queryAll(COLLECTIONS.tickets, base, [{ fieldName: "lastMessageAt", order: "DESC" }])).filter(t => canView(user, t));
      const shown = all.filter(t => matchesFilters(t, { ...filters, memberId: user.memberId }));
      return { tickets: shown.map(t => presentTicket(user, t)), summary: summarize(all) };
    },

    async get(user, id) {
      let ticket = await loadTicket(user, id);
      /* Ticket d'un centre sans DEAL relié : on retrouve le DEAL cité dans l'objet ou le 1er message. */
      if (isStaff(user) && !ticket.dealId && ticket.type === "partner" && ticket.partnerKey) {
        const first = (await messagesOf(ticket.id))[0];
        const deal = await dealFromText(ticket.partnerKey, ticket.subject, first?.body);
        if (deal) {
          const fields = dealFields(deal);
          await wix.patch(COLLECTIONS.tickets, ticket.id, fields);
          await wix.insert(COLLECTIONS.messages, { ticketId: ticket.id, authorRole: "admin", authorMemberId: "", authorName: "DEALGLASS (automatique)",
            body: "DEAL " + fields.dealNumber + " relié automatiquement (cité dans la demande du centre).", visibility: "internal", kind: "system", createdAt: clock() });
          ticket = { ...ticket, ...fields };
        }
      }
      const messages = visibleMessages(user, await messagesOf(ticket.id));
      const out = { ticket: presentTicket(user, ticket), messages: messages.map(presentMessage) };
      /* Pour l'équipe : état du DEAL relié (paiement, statut) afin de proposer le recrédit du centre. */
      if (isStaff(user) && ticket.dealId) {
        const d = await wix.get(COLLECTIONS.deals, ticket.dealId);
        if (d) out.deal = {
          id: d.id, dealNumber: Number(d.dealNumber) || null, status: String(d.status || ""),
          partnerKey: d.assignedPartnerKey || "", partnerName: d.assignedPartnerLabel || "",
          paidCents: Number.isSafeInteger(Number(d.walletPaymentCents)) ? Number(d.walletPaymentCents) : 0,
          paymentMethod: String(d.walletPaymentMethod || ""), walletPaymentStatus: String(d.walletPaymentStatus || ""),
          stripePaymentStatus: String(d.stripePaymentStatus || ""), realizedAt: d.realizedAt || "", bookingDate: d.bookingDate || "",
          bookingTime: d.bookingTime || "", automaticRealization: d.automaticRealization === true
        };
      }
      return out;
    },

    async create(user, input) {
      let deal = null;
      if (input?.dealId) {
        deal = await wix.get(COLLECTIONS.deals, String(input.dealId));
        if (!deal) throw new HttpError(404, "deal_introuvable");
      } else if (input?.dealNumber) {
        deal = await findDeal(input.dealNumber, user.role === "partner" ? user.partnerKey : null);
        if (!deal) throw new HttpError(404, "deal_introuvable");
      } else if (user.role === "partner") {
        deal = await dealFromText(user.partnerKey, input?.subject, input?.message);
      }
      const plan = planCreate(user, input, deal, clock());
      const data = { ...plan.ticket, partnerContactId: user.role === "partner" ? user.contactId || "" : "", legacyEventId: "" };
      const ticket = await insertTicketWithNumber(data);
      const message = await wix.insert(COLLECTIONS.messages, { ...plan.message, ticketId: ticket.id });
      const email = await notify(plan.notify, ticket, null);
      return { ticket: presentTicket(user, ticket), messages: [presentMessage(message)], email };
    },

    async act(user, id, input) {
      const ticket = await loadTicket(user, id);
      if (input?.action === "link_deal") {
        if (!isStaff(user)) throw new HttpError(403, "action_reservee_a_l_equipe");
        const deal = await findDeal(input.dealNumber, ticket.type === "partner" ? ticket.partnerKey : null);
        if (!deal) throw new HttpError(404, ticket.type === "partner" ? "deal_introuvable_pour_ce_centre" : "deal_introuvable");
        const fields = dealFields(deal), now = clock();
        await wix.patch(COLLECTIONS.tickets, ticket.id, { ...fields, updatedAt: now });
        await wix.insert(COLLECTIONS.messages, { ticketId: ticket.id, authorRole: user.role, authorMemberId: user.memberId, authorName: user.name || "Équipe",
          body: "DEAL " + fields.dealNumber + " relié au ticket.", visibility: "internal", kind: "system", createdAt: now });
        return { ...(await this.get(user, id)), email: null };
      }
      const plan = planAction(user, ticket, input, clock());
      if (!plan.patch) return { ...(await this.get(user, id)), email: null, unchanged: true };
      if (user.role === "partner" && user.contactId && !ticket.partnerContactId) plan.patch.partnerContactId = user.contactId;
      const updated = await wix.patch(COLLECTIONS.tickets, ticket.id, plan.patch);
      for (const m of plan.messages) await wix.insert(COLLECTIONS.messages, { ...m, ticketId: ticket.id });
      const publicBody = plan.messages.find(m => m.visibility === "public")?.body || null;
      const email = await notify(plan.notify, { ...ticket, ...updated, ...plan.patch, id: ticket.id }, publicBody);
      return { ...(await this.get(user, id)), email };
    },

    /* Reprise des anciens signalements : sans e-mail, rejouable sans doublon. */
    async migrateLegacy(user, { dryRun = true } = {}) {
      if (user.role !== "admin") throw new HttpError(403, "reserve_a_l_admin");
      const events = await wix.queryAll(COLLECTIONS.legacyEvents, { eventType: "signalement" });
      const existing = await wix.queryAll(COLLECTIONS.tickets, { legacyEventId: { $ne: "" } });
      const done = new Set(existing.map(t => t.legacyEventId).filter(Boolean));
      const todo = events.filter(e => e.id && !done.has(e.id));
      if (dryRun) return { dryRun: true, total: events.length, alreadyMigrated: events.length - todo.length, toMigrate: todo.length };
      let created = 0;
      for (const e of todo.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
        const deal = e.dealId ? await wix.get(COLLECTIONS.deals, e.dealId) : null;
        const { ticket, message } = legacyToTicket({ id: e.id, data: e }, deal);
        const saved = await insertTicketWithNumber({ ...ticket, partnerContactId: "" });
        await wix.insert(COLLECTIONS.messages, { ...message, ticketId: saved.id });
        created++;
      }
      return { dryRun: false, total: events.length, created };
    },

    isStaff
  };
}

function toUuid(hex) {
  return [hex.slice(0, 8), hex.slice(8, 12), "4" + hex.slice(13, 16), "a" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
}
