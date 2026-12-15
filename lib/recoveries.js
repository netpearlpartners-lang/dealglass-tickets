/* Récupération d'un DEAL attribué à un centre : impact (ou non) sur son score de performance.
   Décision de Chris du 14/12/2026 : quand l'administration récupère un DEAL pour l'attribuer à un autre centre,
   elle choisit un motif ; selon le motif, le score du centre est pénalisé ou non.

   La récupération elle-même (retrait du centre, recrédit éventuel) reste faite par le serveur de paiement
   (undo_wrong_assignment pour un DEAL non accepté, refuse_after_acceptance pour un DEAL payé).
   Ce module intervient ensuite, sur l'historique du DEAL (champ auditJson), que lit le calcul du score :
   le serveur de paiement compte comme refus les événements { type: "partner_rejection", afterAcceptance: true,
   inZone: true } du centre sur 90 jours.
   - Avec impact : on ajoute ce refus s'il n'existe pas déjà (DEAL non accepté).
   - Sans impact : on neutralise le refus que le serveur a pu enregistrer (DEAL payé) en le renommant
     « partner_rejection_excused » ; l'événement d'origine reste lisible dans l'historique.
   Chaque décision est tracée par un événement « admin_recovery_score_decision ». */
import { HttpError } from "./rules.js";

export const DEALS = "DGDealDistribution";
export const LEDGER = "DGPartnerWalletLedger";
export const RECOVERY_AUDIT = "DGDealAssignmentRecoveryAudit";

export const REASONS = Object.freeze({
  erreur_attribution: { label: "Erreur d’attribution (mauvais centre ou mauvaise zone)", impact: false },
  demande_client: { label: "Demande ou changement du client (date, lieu, préférence)", impact: false },
  decision_dealglass: { label: "Décision DEALGLASS (rééquilibrage, urgence, centre plus proche)", impact: false },
  indisponible_prevenu: { label: "Centre indisponible mais prévenu à temps / force majeure", impact: false },
  sans_reponse: { label: "Centre injoignable ou sans réponse dans les délais", impact: true },
  refus_centre: { label: "Refus du centre sans motif valable", impact: true },
  rdv_non_honore: { label: "Rendez-vous non honoré ou retard important", impact: true },
  qualite: { label: "Qualité de service / plainte du client", impact: true },
  autre: { label: "Autre motif (à préciser)", impact: null },
  /* Recrédit depuis un ticket (DEAL annulé et centre recrédité). */
  annulation_client: { label: "Annulation demandée par le client", impact: false },
  prestation_non_realisee_client: { label: "Prestation non réalisée : RDV non confirmé / impossibilité client", impact: false },
  assurance_refus: { label: "Assurance : absence ou refus de garantie bris de glace", impact: false },
  doublon: { label: "Doublon de dossier", impact: false },
  force_majeure: { label: "Force majeure / motif indépendant du centre", impact: false },
  autre_client: { label: "Autre motif lié au client", impact: false },
  prestation_non_realisee_centre: { label: "Prestation non réalisée par le centre (absence, retard, refus)", impact: true }
});

const WINDOW_MS = 24 * 3600 * 1000;
const txt = (v, max = 300) => (v === null || v === undefined ? "" : String(v)).trim().slice(0, max);
const isCountedRejection = (e, key, num) => e?.type === "partner_rejection" && e.afterAcceptance === true &&
  e.partnerKey === key && Number(e.dealNumber) === num;

export function parseAudit(value) {
  if (Array.isArray(value)) return value;
  if (!txt(value, 10)) return [];
  try { const a = JSON.parse(String(value)); if (Array.isArray(a)) return a; } catch { /* plus bas */ }
  throw new HttpError(409, "historique_deal_illisible");
}

export function createRecoveries({ wix, clock = () => new Date().toISOString() }) {
  async function adminDeal(user, dealId) {
    if (user?.role !== "admin") throw new HttpError(403, "reserve_administrateur");
    const id = txt(dealId, 64);
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new HttpError(400, "deal_invalide");
    const deal = await wix.get(DEALS, id);
    if (!deal) throw new HttpError(404, "deal_introuvable");
    return deal;
  }
  return {
    /* Échecs imputables aux centres (taux de réalisation, décision de Chris du 14/12/2026) :
       refus comptés dans le score (après acceptation, en zone, y compris pénalités décidées par l'administration),
       récupérations pour négligence du centre, annulations avec pénalité de performance. Un échec par DEAL et par centre. */
    async failures(user) {
      if (user?.role !== "admin" && user?.role !== "operator") throw new HttpError(403, "reserve_equipe");
      const rows = [];
      for (let offset = 0; offset < 20000; offset += 100) {
        const page = await wix.query(DEALS, { limit: 100, offset, fields: ["dealNumber", "status", "assignedPartnerKey", "assignedPartnerLabel", "auditJson", "performancePenalty", "cancellationPartnerKey", "cancellationPartnerLabel", "cancelledAt"] });
        rows.push(...page);
        if (page.length < 100) break;
      }
      const out = new Map();
      const add = (d, partnerKey, partnerName, at, kind) => {
        if (!partnerKey) return;
        const k = d.id + "|" + partnerKey;
        if (!out.has(k)) out.set(k, { dealId: d.id, dealNumber: Number(d.dealNumber) || null, partnerKey, partnerName: partnerName || "", at: at || "", kind });
      };
      for (const d of rows) {
        let audit = [];
        try { audit = parseAudit(d.auditJson); } catch { audit = []; }
        for (const e of audit) {
          if (e?.type === "partner_rejection" && e.afterAcceptance === true && e.inZone === true) add(d, e.partnerKey, e.partnerName, e.at, e.adminPenalty ? "penalite_admin" : "refus_apres_acceptation");
          if (e?.type === "admin_recovery_center_negligence_no_refund") add(d, e.previousPartnerKey, e.previousPartnerLabel, e.at, "negligence");
        }
        if (["cancelled", "canceled"].includes(txt(d.status).toLowerCase()) && d.performancePenalty === true)
          add(d, d.cancellationPartnerKey || d.assignedPartnerKey, d.cancellationPartnerLabel || d.assignedPartnerLabel, d.cancelledAt, "annulation_imputable");
      }
      return [...out.values()];
    },

    /* Prix réel de chaque DEAL pour le CA généré du tableau de bord (décision de Chris du 15/12/2026) :
       montant réglé (solde ou carte), remises centre et lot déduites, suivi assurance 39 € inclus.
       À défaut de montant sur le DEAL, débit « wallet_deal_payment » confirmé du journal du solde.
       Sans montant connu : cents = null (le tableau de bord estime au tarif catalogue, + 39 € si l'option assurance est cochée). */
    async amounts(user) {
      if (user?.role !== "admin" && user?.role !== "operator") throw new HttpError(403, "reserve_equipe");
      const rows = [];
      for (let offset = 0; offset < 20000; offset += 100) {
        const page = await wix.query(DEALS, { limit: 100, offset, fields: ["dealNumber", "walletPaymentStatus", "walletPaymentCents", "walletInsuranceOption", "stripePaymentStatus", "stripeAmountCents", "stripeInsuranceOption"] });
        rows.push(...page);
        if (page.length < 100) break;
      }
      const ledger = new Map();
      for (let offset = 0; offset < 50000; offset += 100) {
        const page = await wix.query(LEDGER, { limit: 100, offset, fields: ["dealNumber", "kind", "state", "paidCents", "bundleInsuranceCents"] });
        for (const l of page) {
          const n = Number(l.dealNumber), c = Number(l.paidCents);
          if (l.kind === "wallet_deal_payment" && /^confirmed/.test(txt(l.state)) && Number.isSafeInteger(n) && Number.isSafeInteger(c) && c > 0) ledger.set(n, { cents: c, insurance: Number(l.bundleInsuranceCents) > 0 });
        }
        if (page.length < 100) break;
      }
      const pos = v => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
      return rows.map(d => {
        const wallet = txt(d.walletPaymentStatus).toLowerCase() === "paid" ? pos(d.walletPaymentCents) : null;
        const card = txt(d.stripePaymentStatus).toLowerCase() === "paid" ? pos(d.stripeAmountCents) : null;
        const fromLedger = ledger.get(Number(d.dealNumber)) || null;
        const cents = wallet ?? card ?? fromLedger?.cents ?? null;
        const insurance = d.walletInsuranceOption === true || d.stripeInsuranceOption === true || fromLedger?.insurance === true;
        return { dealId: d.id, dealNumber: Number(d.dealNumber) || null, cents, insurance, source: wallet ? "solde" : card ? "carte" : fromLedger ? "journal" : null };
      });
    },

    /* Prestation non réalisée : retire la réalisation (souvent automatique 2 h après le RDV) avant le recrédit,
       pour que le DEAL puisse être annulé et le centre recrédité. Les valeurs d'origine sont gardées dans l'historique. */
    async revokeRealization(user, input = {}) {
      const deal = await adminDeal(user, input.dealId);
      const ref = txt(input.ref, 64), reason = txt(input.reason, 320);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(ref)) throw new HttpError(400, "reference_invalide");
      if (reason.length < 8) throw new HttpError(400, "motif_a_preciser");
      const audit = parseAudit(deal.auditJson);
      if (audit.some(e => e?.type === "admin_revoke_realization_for_recredit" && e.ref === ref)) return { revoked: true, already: true };
      const status = txt(deal.status).toLowerCase();
      if (["cancelled", "canceled"].includes(status)) throw new HttpError(409, "deal_deja_annule");
      if (!deal.realizedAt && status !== "realized") throw new HttpError(409, "deal_non_realise");
      const previous = { realizedAt: deal.realizedAt ?? null, automaticRealization: deal.automaticRealization ?? null,
        autoRealizationDueAt: deal.autoRealizationDueAt ?? null, status: deal.status ?? null };
      const now = clock();
      audit.push({ type: "admin_revoke_realization_for_recredit", at: now, by: user.memberId, dealNumber: Number(deal.dealNumber) || null,
        reason, ref, previous, note: "Prestation déclarée non réalisée : réalisation retirée avant annulation et recrédit du centre." });
      const fields = { realizedAt: null, automaticRealization: false, autoRealizationDueAt: null, auditJson: JSON.stringify(audit) };
      if (status === "realized") fields.status = txt(deal.walletPaymentStatus).toLowerCase() === "paid" || deal.walletPaidAt ? "paid" : "accepted";
      await wix.patch(DEALS, deal.id, fields);
      const check = await wix.get(DEALS, deal.id);
      if (check?.realizedAt) throw new HttpError(409, "realisation_non_retiree");
      return { revoked: true, already: false, status: check.status };
    },
    /* Si l'annulation échoue juste après, on remet la réalisation telle qu'elle était. */
    async restoreRealization(user, input = {}) {
      const deal = await adminDeal(user, input.dealId);
      const ref = txt(input.ref, 64);
      const audit = parseAudit(deal.auditJson);
      const ev = audit.find(e => e?.type === "admin_revoke_realization_for_recredit" && e.ref === ref);
      if (!ev) throw new HttpError(404, "retrait_introuvable");
      if (audit.some(e => e?.type === "admin_restore_realization" && e.ref === ref)) return { restored: true, already: true };
      if (["cancelled", "canceled"].includes(txt(deal.status).toLowerCase())) throw new HttpError(409, "deal_deja_annule");
      audit.push({ type: "admin_restore_realization", at: clock(), by: user.memberId, ref, dealNumber: Number(deal.dealNumber) || null });
      const p = ev.previous || {};
      await wix.patch(DEALS, deal.id, { realizedAt: p.realizedAt ?? null, automaticRealization: p.automaticRealization ?? null,
        autoRealizationDueAt: p.autoRealizationDueAt ?? null, status: p.status ?? deal.status, auditJson: JSON.stringify(audit) });
      return { restored: true, already: false };
    },

    reasons() {
      return Object.entries(REASONS).map(([code, r]) => ({ code, label: r.label, impact: r.impact }));
    },

    /* Applique la décision de score après la récupération. Idempotent par recoveryRef. */
    async decide(user, input = {}) {
      if (user?.role !== "admin") throw new HttpError(403, "reserve_administrateur");
      const dealId = txt(input.dealId, 64), partnerKey = txt(input.partnerKey, 140), recoveryRef = txt(input.recoveryRef, 64);
      const reasonCode = txt(input.reasonCode, 40), reason = txt(input.reason, 320), partnerName = txt(input.partnerName, 160);
      if (!/^[A-Za-z0-9-]{8,64}$/.test(dealId)) throw new HttpError(400, "deal_invalide");
      if (partnerKey.length < 3) throw new HttpError(400, "centre_invalide");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(recoveryRef)) throw new HttpError(400, "reference_invalide");
      const def = REASONS[reasonCode];
      if (!def) throw new HttpError(400, "motif_inconnu");
      if (typeof input.impact !== "boolean") throw new HttpError(400, "impact_a_choisir");
      if (reasonCode === "autre" && reason.length < 8) throw new HttpError(400, "motif_a_preciser");
      const impact = input.impact;
      const deal = await wix.get(DEALS, dealId);
      if (!deal) throw new HttpError(404, "deal_introuvable");
      /* Règle hors zone : une attribution hors zone ne donne ni bonus ni pénalité. */
      if (impact && (input.outOfZone === true || txt(deal.assignmentZoneStatus).toLowerCase() === "outside"))
        throw new HttpError(409, "hors_zone_sans_penalite");
      const num = Number(deal.dealNumber);
      if (!Number.isSafeInteger(num)) throw new HttpError(409, "deal_sans_numero");
      if (deal.assignedPartnerKey === partnerKey && !["waiting", "refusal_pending", "cancelled", "canceled"].includes(txt(deal.status).toLowerCase()))
        throw new HttpError(409, "recuperation_non_faite");

      const audit = parseAudit(deal.auditJson);
      const existing = audit.find(e => e?.type === "admin_recovery_score_decision" && e.recoveryRef === recoveryRef);
      if (existing) return { already: true, decision: existing, deal: { id: deal.id, dealNumber: num } };

      /* Le centre doit être celui qui vient d'être retiré du DEAL. */
      const recoveries = await wix.query(RECOVERY_AUDIT, { filter: { dealId }, limit: 50 });
      const linked = deal.assignedPartnerKey === partnerKey || recoveries.some(r => r.previousPartnerKey === partnerKey) ||
        audit.some(e => e && (e.partnerKey === partnerKey || e.previousPartnerKey === partnerKey));
      if (!linked) throw new HttpError(409, "centre_non_lie_au_deal");

      const now = clock(), nowMs = Date.parse(now);
      const recent = e => { const t = Date.parse(e?.at || ""); return Number.isFinite(t) && nowMs - t <= WINDOW_MS && t <= nowMs + 60000; };
      let added = 0, excused = 0;
      const next = audit.map(e => {
        if (!impact && isCountedRejection(e, partnerKey, num) && recent(e)) {
          excused++;
          return { ...e, type: "partner_rejection_excused", excusedAt: now, excusedBy: user.memberId, excusedReasonCode: reasonCode, recoveryRef };
        }
        return e;
      });
      if (impact && !next.some(e => isCountedRejection(e, partnerKey, num) && recent(e))) {
        added++;
        next.push({
          type: "partner_rejection", at: now, partnerKey, partnerName, dealNumber: num,
          reason: reasonCode, afterAcceptance: true, inZone: true,
          adminPenalty: true, acceptedByCentre: input.wasAccepted === true, recoveryRef, by: user.memberId
        });
      }
      const decision = {
        type: "admin_recovery_score_decision", at: now, by: user.memberId, byName: txt(user.name, 80),
        partnerKey, partnerName, dealNumber: num, impact, reasonCode, reasonLabel: def.label, reason,
        wasAccepted: input.wasAccepted === true, penaltyAdded: added, penaltiesExcused: excused, recoveryRef
      };
      next.push(decision);
      await wix.patch(DEALS, deal.id, { auditJson: JSON.stringify(next) });
      const check = parseAudit((await wix.get(DEALS, deal.id))?.auditJson);
      if (!check.some(e => e?.type === "admin_recovery_score_decision" && e.recoveryRef === recoveryRef))
        throw new HttpError(409, "decision_non_confirmee");
      return { already: false, decision, deal: { id: deal.id, dealNumber: num } };
    }
  };
}
