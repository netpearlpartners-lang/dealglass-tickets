/* Règles métier des tickets : qui voit quoi, qui peut faire quoi, quand prévenir.
   Ce fichier ne fait aucun appel réseau : il est entièrement testé dans test/rules.test.js. */

export class HttpError extends Error {
  constructor(status, code, detail) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export const TYPES = Object.freeze({ client: "Client", partner: "Partenaire" });
export const CATEGORIES = Object.freeze({
  rdv: "RDV",
  sav: "SAV",
  cancellation: "Demande d'annulation",
  payment: "Paiement / solde",
  insurance: "Assurance",
  quality: "Qualité d'intervention",
  dispute: "Litige",
  account: "Application / compte",
  other: "Autre"
});
export const PRIORITIES = Object.freeze({ normal: "Normale", urgent: "Urgente" });
export const STATUSES = Object.freeze({
  new: "Nouveau",
  in_progress: "En cours",
  waiting_client: "En attente du client",
  waiting_partner: "En attente du partenaire",
  resolved: "Résolu"
});
export const OPEN_STATUSES = Object.freeze(["new", "in_progress", "waiting_client", "waiting_partner"]);
export const ROLES = Object.freeze({ admin: "Admin", operator: "Opérateur", partner: "Partenaire" });

const MAX_SUBJECT = 140;
const MAX_BODY = 4000;
const text = (v, max) => String(v ?? "").replace(/\s+$/g, "").trim().slice(0, max);

export const isStaff = user => user?.role === "admin" || user?.role === "operator";
export const formatRef = n => "T-" + String(n).padStart(4, "0");

/* Numéro de DEAL affiché aux clients et partenaires (même règle que le serveur actuel). */
export function publicDealNumber(n) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v < 20001) return null;
  return v <= 20020 ? v : 20020 + (v - 20020) * 9;
}

/* Numéros de DEAL cités dans un texte (« Deal 20013 », « DEAL n° 20029 », « 20029 »).
   Les centres voient le numéro public : on teste aussi le numéro interne correspondant. */
export function dealNumbersInText(...texts) {
  const out = [];
  for (const t of texts) for (const m of String(t || "").matchAll(/(?<!\d)(20\d{3})(?!\d)/g)) {
    const n = Number(m[1]);
    if (n >= 20001 && !out.includes(n)) out.push(n);
  }
  return out.slice(0, 5);
}
export function internalCandidates(n) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v < 20001) return [];
  const list = [];
  if (v > 20020 && (v - 20020) % 9 === 0) list.push(20020 + (v - 20020) / 9);
  if (!list.includes(v)) list.push(v);
  return list;
}

/* ---------- Visibilité ---------- */
export function canView(user, ticket) {
  if (!user || !ticket) return false;
  if (isStaff(user)) return true;
  if (user.role === "partner") return !!user.partnerKey && ticket.partnerKey === user.partnerKey;
  return false;
}

export function visibleMessages(user, messages) {
  if (isStaff(user)) return messages;
  return messages.filter(m => m.visibility === "public");
}

/* Ce qu'un partenaire voit d'un ticket : pas le responsable interne ni l'e-mail du client. */
export function presentTicket(user, ticket) {
  const base = {
    id: ticket.id,
    ref: formatRef(ticket.number),
    number: ticket.number,
    type: ticket.type,
    category: ticket.category,
    priority: ticket.priority,
    status: ticket.status,
    subject: ticket.subject,
    partnerKey: ticket.partnerKey || "",
    partnerName: ticket.partnerName || "",
    dealId: ticket.dealId || "",
    dealNumber: isStaff(user) ? ticket.dealNumber ?? null : publicDealNumber(ticket.dealNumber),
    publicDealNumber: publicDealNumber(ticket.dealNumber),
    createdByRole: ticket.createdByRole,
    createdByName: ticket.createdByName,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    lastMessageAt: ticket.lastMessageAt,
    resolvedAt: ticket.resolvedAt || null
  };
  if (isStaff(user)) {
    base.assigneeMemberId = ticket.assigneeMemberId || "";
    base.assigneeName = ticket.assigneeName || "";
    base.legacyEventId = ticket.legacyEventId || "";
  }
  return base;
}

/* ---------- Création ---------- */
export function planCreate(user, input, deal, now = new Date().toISOString()) {
  if (!user) throw new HttpError(401, "connexion_requise");
  const type = user.role === "partner" ? "partner" : String(input?.type || "");
  if (!TYPES[type]) throw new HttpError(400, "type_invalide");
  const category = String(input?.category || "other");
  if (!CATEGORIES[category]) throw new HttpError(400, "categorie_invalide");
  const priority = String(input?.priority || "normal");
  if (!PRIORITIES[priority]) throw new HttpError(400, "priorite_invalide");
  const subject = text(input?.subject, MAX_SUBJECT);
  const body = text(input?.message, MAX_BODY);
  if (subject.length < 3) throw new HttpError(400, "objet_trop_court");
  if (body.length < 3) throw new HttpError(400, "message_trop_court");

  let partnerKey = "", partnerName = "", dealId = "", dealNumber = null;
  if (deal) {
    dealId = deal.id;
    dealNumber = Number.isSafeInteger(Number(deal.dealNumber)) ? Number(deal.dealNumber) : null;
    partnerKey = deal.assignedPartnerKey || "";
    partnerName = deal.assignedPartnerLabel || "";
  }
  if (type === "client" && !deal) throw new HttpError(400, "deal_obligatoire_pour_un_ticket_client");

  if (user.role === "partner") {
    if (deal && deal.assignedPartnerKey !== user.partnerKey) throw new HttpError(403, "deal_d_un_autre_centre");
    partnerKey = user.partnerKey;
    partnerName = user.partnerName || partnerName;
  } else if (type === "partner") {
    const key = text(input?.partnerKey, 120) || partnerKey;
    if (!key) throw new HttpError(400, "centre_obligatoire_pour_un_ticket_partenaire");
    partnerKey = key;
    partnerName = text(input?.partnerName, 160) || partnerName;
  }

  const ticket = {
    type, category, priority, subject,
    status: "new",
    dealId, dealNumber, partnerKey, partnerName,
    createdByRole: user.role,
    createdByMemberId: user.memberId,
    createdByName: user.name || ROLES[user.role],
    assigneeMemberId: "",
    assigneeName: "",
    createdAt: now,
    updatedAt: now,
    lastMessageAt: now,
    lastPublicMessageAt: now,
    resolvedAt: ""
  };
  const message = {
    authorRole: user.role,
    authorMemberId: user.memberId,
    authorName: ticket.createdByName,
    body,
    visibility: "public",
    kind: "message",
    createdAt: now
  };
  /* E-mail « ticket ouvert » : au client pour un ticket client, au partenaire pour un ticket partenaire. */
  const notify = { kind: "opened", to: type };
  return { ticket, message, notify };
}

/* ---------- Actions sur un ticket existant ---------- */
export function planAction(user, ticket, input, now = new Date().toISOString()) {
  if (!canView(user, ticket)) throw new HttpError(404, "ticket_introuvable");
  const action = String(input?.action || "");
  const staff = isStaff(user);
  const patch = { updatedAt: now };
  const messages = [];
  let notify = null;
  const author = { authorRole: user.role, authorMemberId: user.memberId, authorName: user.name || ROLES[user.role], createdAt: now };
  const system = bodyText => messages.push({ ...author, body: bodyText, visibility: "internal", kind: "system" });

  if (action === "reply" || action === "note") {
    const body = text(input?.message, MAX_BODY);
    if (body.length < 1) throw new HttpError(400, "message_vide");
    const internal = action === "note";
    if (internal && !staff) throw new HttpError(403, "note_interne_reservee_a_l_equipe");
    messages.push({ ...author, body, visibility: internal ? "internal" : "public", kind: "message" });
    patch.lastMessageAt = now;
    if (!internal) {
      patch.lastPublicMessageAt = now;
      if (staff) {
        notify = { kind: "reply", to: ticket.type };
        if (ticket.status === "new") patch.status = "in_progress";
      } else {
        /* Un partenaire répond : le ticket repasse « En cours », y compris s'il était résolu. */
        if (ticket.status !== "in_progress") {
          patch.status = "in_progress";
          if (ticket.status === "resolved") { patch.resolvedAt = ""; system("Ticket rouvert par le partenaire."); }
        }
      }
    }
    return { patch, messages, notify };
  }

  if (!staff) throw new HttpError(403, "action_reservee_a_l_equipe");

  if (action === "status") {
    const status = String(input?.status || "");
    if (!STATUSES[status]) throw new HttpError(400, "statut_invalide");
    if (status === ticket.status) return { patch: null, messages: [], notify: null };
    if (status === "waiting_client" && ticket.type !== "client") throw new HttpError(400, "statut_incompatible_avec_le_type");
    patch.status = status;
    patch.resolvedAt = status === "resolved" ? now : "";
    system("Statut : " + STATUSES[ticket.status] + " → " + STATUSES[status] + ".");
    if (status === "resolved") notify = { kind: "resolved", to: ticket.type };
    else if (status === "waiting_client" || status === "waiting_partner") notify = { kind: "waiting", to: ticket.type };
    return { patch, messages, notify };
  }

  if (action === "assign") {
    const memberId = text(input?.assigneeMemberId, 64);
    const name = text(input?.assigneeName, 120);
    patch.assigneeMemberId = memberId;
    patch.assigneeName = memberId ? name || "Membre de l'équipe" : "";
    system(memberId ? "Assigné à " + patch.assigneeName + "." : "Ticket désassigné.");
    return { patch, messages, notify: null };
  }

  if (action === "update") {
    const changes = [];
    if (input?.priority !== undefined) {
      if (!PRIORITIES[input.priority]) throw new HttpError(400, "priorite_invalide");
      if (input.priority !== ticket.priority) { patch.priority = input.priority; changes.push("priorité " + PRIORITIES[input.priority]); }
    }
    if (input?.category !== undefined) {
      if (!CATEGORIES[input.category]) throw new HttpError(400, "categorie_invalide");
      if (input.category !== ticket.category) { patch.category = input.category; changes.push("catégorie " + CATEGORIES[input.category]); }
    }
    if (!changes.length) return { patch: null, messages: [], notify: null };
    system("Modification : " + changes.join(", ") + ".");
    return { patch, messages, notify: null };
  }

  throw new HttpError(400, "action_inconnue");
}

/* ---------- Filtres de liste ---------- */
export function matchesFilters(ticket, f = {}) {
  if (f.status === "open" && !OPEN_STATUSES.includes(ticket.status)) return false;
  if (f.status && f.status !== "open" && f.status !== "all" && ticket.status !== f.status) return false;
  if (f.type && ticket.type !== f.type) return false;
  if (f.priority && ticket.priority !== f.priority) return false;
  if (f.partnerKey && ticket.partnerKey !== f.partnerKey) return false;
  if (f.dealId && ticket.dealId !== f.dealId) return false;
  if (f.assignee === "me" && ticket.assigneeMemberId !== f.memberId) return false;
  if (f.assignee === "none" && ticket.assigneeMemberId) return false;
  if (f.q) {
    const q = String(f.q).toLowerCase();
    const hay = [formatRef(ticket.number), ticket.subject, ticket.partnerName, ticket.dealNumber, publicDealNumber(ticket.dealNumber)].join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function summarize(tickets) {
  const s = { open: 0, urgentOpen: 0, new: 0, byStatus: {} };
  for (const t of tickets) {
    s.byStatus[t.status] = (s.byStatus[t.status] || 0) + 1;
    if (OPEN_STATUSES.includes(t.status)) {
      s.open++;
      if (t.priority === "urgent") s.urgentOpen++;
    }
    if (t.status === "new") s.new++;
  }
  return s;
}

/* Reprise des anciens signalements (DGOperatorCaseEvents, eventType « signalement »). */
export function legacyToTicket(event, deal) {
  const d = event.data || event;
  const created = d.createdAt || d._createdDate || new Date().toISOString();
  const createdAt = typeof created === "object" && created.$date ? created.$date : String(created);
  const resolved = d.status === "traite";
  const num = Number(d.dealNumber);
  const dealNumber = Number.isSafeInteger(num) && num > 0 ? num : null;
  return {
    ticket: {
      type: "client",
      category: "other",
      priority: "normal",
      subject: dealNumber ? "Signalement opérateur — DEAL " + dealNumber : "Signalement opérateur",
      status: resolved ? "resolved" : "new",
      dealId: d.dealId || "",
      dealNumber,
      /* Pas de centre rattaché : un ancien signalement interne n'est pas montré au partenaire. */
      partnerKey: "",
      partnerName: deal?.assignedPartnerLabel || "",
      createdByRole: "operator",
      createdByMemberId: d.operatorMemberId || "",
      createdByName: d.operatorName || "Opérateur",
      assigneeMemberId: "",
      assigneeName: d.targetRole === "superviseur" ? "Superviseur" : "",
      createdAt, updatedAt: createdAt, lastMessageAt: createdAt, lastPublicMessageAt: createdAt,
      resolvedAt: resolved ? createdAt : "",
      legacyEventId: event.id || d._id || ""
    },
    message: {
      authorRole: "operator",
      authorMemberId: d.operatorMemberId || "",
      authorName: d.operatorName || "Opérateur",
      /* Un signalement était un message interne à l'équipe : il reste interne. */
      body: String(d.message || "").slice(0, MAX_BODY) || "(signalement sans texte)",
      visibility: "internal",
      kind: "message",
      createdAt
    }
  };
}
