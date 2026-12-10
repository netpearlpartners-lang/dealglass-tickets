/* Identification de l'appelant à partir de son jeton de connexion Wix.
   En-tête x-dg-space : "team" (admin et opérateurs, site France) ou "partner" (appli Partner).
   Le rôle n'est JAMAIS lu dans la requête : il est déduit de l'identité du membre. */
import { HttpError } from "./rules.js";
import { COLLECTIONS } from "./config.js";

const ACTIVE_INVITATION_STATES = new Set(["accepted", "active", "verified"]);

export async function identify(req, wix, config) {
  const header = req.headers.get("authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "connexion_requise");
  const space = String(req.headers.get("x-dg-space") || "").toLowerCase();
  if (space !== "team" && space !== "partner") throw new HttpError(400, "espace_inconnu");

  const member = await wix.currentMember(token);
  if (member.status && member.status !== "APPROVED") throw new HttpError(403, "compte_non_approuve");

  if (space === "team") {
    if (config.adminMemberIds.includes(member.id)) return { role: "admin", memberId: member.id, name: member.name || "Admin", contactId: member.contactId };
    if (config.operatorMemberIds.includes(member.id)) return { role: "operator", memberId: member.id, name: member.name || "Opérateur", contactId: member.contactId };
    const invitations = await wix.query(COLLECTIONS.collaborators, { filter: { memberId: member.id }, limit: 5 });
    if (invitations.some(x => ACTIVE_INVITATION_STATES.has(String(x.state || "").toLowerCase()))) {
      const inv = invitations[0];
      const name = [inv.firstName, inv.lastName].filter(Boolean).join(" ") || member.name || "Opérateur";
      return { role: "operator", memberId: member.id, name, contactId: member.contactId };
    }
    throw new HttpError(403, "acces_equipe_refuse");
  }

  /* Partenaire : compte de l'appli Partner relié à un centre actif.
     Source principale : DGPartnerActivationRoster (celle qu'utilise l'appli Partner),
     puis DGPartnerDirectory et DGVerifiedPartnerLinks en secours. */
  const roster = await wix.query(COLLECTIONS.roster, { filter: { partnerMemberId: member.id }, limit: 5 });
  let center = roster.find(x => x.active === true && x.partnerKey);
  if (!center) {
    const directory = await wix.query(COLLECTIONS.directory, { filter: { partnerMemberId: member.id }, limit: 5 });
    center = directory.find(x => x.active === true && x.partnerKey);
  }
  if (!center) {
    const links = await wix.query(COLLECTIONS.partnerLinks, { filter: { memberId: member.id }, limit: 5 });
    const link = links.find(x => x.verificationStatus === "verified" && x.accessEnabled === true && x.isTest !== true && x.partnerKey);
    if (link) center = { partnerKey: link.partnerKey, partnerName: link.partnerName };
  }
  if (!center) throw new HttpError(403, "partenaire_non_reconnu");
  return {
    role: "partner",
    memberId: member.id,
    /* Un pseudo de connexion ne dit rien à l'équipe : sans vrai nom, on affiche le centre. */
    name: member.fullName || center.partnerName || member.name || "Partenaire",
    partnerKey: center.partnerKey,
    partnerName: center.partnerName || "",
    contactId: member.contactId
  };
}
