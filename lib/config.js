/* Configuration lue dans les variables d'environnement Vercel.
   Aucune valeur secrète n'est écrite dans le code. */
const list = v => String(v || "").split(",").map(x => x.trim()).filter(Boolean);

export function loadConfig(env = process.env) {
  return Object.freeze({
    /* Mêmes noms de variables que le serveur actuel : les valeurs peuvent être recopiées telles quelles. */
    wixApiKey: env.WIX_FRANCE_API_KEY || env.WIX_API_KEY || "",
    wixPartnerApiKey: env.WIX_PARTNER_API_KEY || env.WIX_API_KEY || "",
    franceSiteId: env.FRANCE_SITE_ID || "e7a5f72c-5244-4b68-89c2-c64263cdad78",
    partnerSiteId: env.PARTNER_SITE_ID || "11c73c74-e3e7-427f-b9d9-f5837c39cbc6",
    adminMemberIds: list(env.ADMIN_MEMBER_IDS || "e8429079-3d9a-4f8e-9c8a-df5db03c3cca"),
    operatorMemberIds: list(env.OPERATOR_MEMBER_IDS),
    allowedOrigins: list(env.ALLOWED_ORIGINS || "https://www.dealglass.center,https://dealglass.center,https://www.partner-dealglass.center,https://partner-dealglass.center"),
    emailEnabled: env.EMAIL_ENABLED === "true",
    senderName: env.EMAIL_SENDER_NAME || "DEALGLASS",
    senderEmail: env.EMAIL_SENDER_ADDRESS || "",
    partnerAppUrl: env.PARTNER_APP_URL || "https://www.partner-dealglass.center/mon-centre.html",
    /* Cartes enregistrées des centres : même clé Stripe restreinte que les factures. */
    stripeKey: env.STRIPE_INVOICES_KEY || "",
    cardsMax: Math.min(Math.max(Number(env.CARDS_MAX) || 3, 1), 10)
  });
}

export const COLLECTIONS = Object.freeze({
  tickets: "DGTickets",
  messages: "DGTicketMessages",
  deals: "DGDealDistribution",
  roster: "DGPartnerActivationRoster",
  directory: "DGPartnerDirectory",
  roster: "DGPartnerActivationRoster",
  partnerLinks: "DGVerifiedPartnerLinks",
  collaborators: "DGCollaboratorInvitations",
  legacyEvents: "DGOperatorCaseEvents"
});
