/* Cartes bancaires enregistrées d'un centre partenaire (Stripe).
   - Le client Stripe du centre est celui que l'ancien serveur de paiement utilise déjà
     (table Wix DGPartnerStripeCustomerLinks : partnerKey → stripeCustomerId).
     S'il n'existe pas encore, il est créé et la liaison est enregistrée dans cette même table,
     pour que le paiement par carte des DEAL retrouve les cartes.
   - Ajout d'une carte : page Stripe sécurisée (Checkout en mode « setup ») : le numéro de carte
     ne passe jamais par DEALGLASS.
   - Les cartes sont marquées allow_redisplay = "always" pour réapparaître au paiement des DEAL. */
import { HttpError } from "./rules.js";

export const LINKS = "DGPartnerStripeCustomerLinks";

const presentCard = pm => ({
  id: pm.id,
  brand: String(pm.card?.brand || "carte"),
  last4: String(pm.card?.last4 || ""),
  expMonth: Number(pm.card?.exp_month) || null,
  expYear: Number(pm.card?.exp_year) || null
});

export function createCards({ wix, stripe, config }) {
  const max = config.cardsMax;

  async function linkedCustomer(user) {
    const links = await wix.query(LINKS, { filter: { partnerKey: user.partnerKey }, limit: 5 });
    for (const link of links) {
      const id = String(link.stripeCustomerId || "");
      if (!/^cus_[A-Za-z0-9]+$/.test(id)) continue;
      try {
        const c = await stripe("GET", "/customers/" + id);
        if (!c.deleted) return id;
      } catch (e) {
        if (!String(e.code || "").includes("resource_missing")) throw e;
      }
    }
    return "";
  }

  async function ensureCustomer(user, email) {
    const existing = await linkedCustomer(user);
    if (existing) return existing;
    const c = await stripe("POST", "/customers", {
      email: email || undefined,
      name: user.partnerName || user.name || "Centre partenaire",
      preferred_locales: ["fr"],
      metadata: { partner_key: user.partnerKey, member_id: user.memberId }
    }, "dg-cards-customer-" + user.partnerKey);
    await wix.insert(LINKS, {
      partnerKey: user.partnerKey,
      partnerName: user.partnerName || "",
      memberId: user.memberId,
      stripeCustomerId: c.id,
      createdAt: new Date().toISOString()
    });
    return c.id;
  }

  async function listCards(customer) {
    const out = await stripe("GET", "/customers/" + customer + "/payment_methods", { type: "card", limit: 20 });
    const cards = out.data || [];
    /* Une carte enregistrée par le centre doit lui être reproposée au paiement des DEAL. */
    for (const pm of cards) {
      if (pm.allow_redisplay !== "always") await stripe("POST", "/payment_methods/" + pm.id, { allow_redisplay: "always" });
    }
    return cards;
  }

  return {
    async list(user) {
      if (user.role !== "partner") throw new HttpError(403, "reserve_aux_centres");
      const customer = await linkedCustomer(user);
      const cards = customer ? await listCards(customer) : [];
      return { cards: cards.map(presentCard), max };
    },

    async add(user, email) {
      if (user.role !== "partner") throw new HttpError(403, "reserve_aux_centres");
      const customer = await ensureCustomer(user, email);
      const cards = await listCards(customer);
      if (cards.length >= max) throw new HttpError(409, "limite_cartes_atteinte");
      const back = config.partnerAppUrl + "?vue=wallet&carte=";
      const session = await stripe("POST", "/checkout/sessions", {
        mode: "setup",
        customer,
        currency: "eur",
        payment_method_types: ["card"],
        locale: "fr",
        success_url: back + "ok",
        cancel_url: back + "annule",
        metadata: { dg_partner_card: "1", partner_key: user.partnerKey },
        setup_intent_data: { metadata: { dg_partner_card: "1", partner_key: user.partnerKey } }
      });
      const url = new URL(session.url || "");
      if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com") throw new HttpError(502, "lien_stripe_non_verifie");
      return { url: url.href };
    },

    async remove(user, id) {
      if (user.role !== "partner") throw new HttpError(403, "reserve_aux_centres");
      if (!/^pm_[A-Za-z0-9]+$/.test(String(id || ""))) throw new HttpError(400, "carte_inconnue");
      const customer = await linkedCustomer(user);
      if (!customer) throw new HttpError(404, "carte_inconnue");
      const pm = await stripe("GET", "/payment_methods/" + id);
      if (pm.customer !== customer) throw new HttpError(404, "carte_inconnue");
      await stripe("POST", "/payment_methods/" + id + "/detach", {});
      return { removed: id };
    }
  };
}
