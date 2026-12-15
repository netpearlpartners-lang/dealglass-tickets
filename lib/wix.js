/* Accès Wix : données CMS du site France (clé API), identité du membre connecté (son jeton),
   envoi d'e-mails. Le paramètre fetchImpl permet de tester sans réseau. */
import { HttpError } from "./rules.js";

const BASE = "https://www.wixapis.com";

export function createWix(config, fetchImpl = fetch) {
  async function call(path, { method = "GET", body, siteId = config.franceSiteId, token, timeout = 15000 } = {}) {
    const apiKey = siteId === config.partnerSiteId ? config.wixPartnerApiKey : config.wixApiKey;
    if (!token && !apiKey) throw new HttpError(503, "cle_api_wix_absente");
    const headers = { "content-type": "application/json", authorization: token || apiKey };
    if (!token) headers["wix-site-id"] = siteId;
    const res = await fetchImpl(BASE + path, {
      method, headers, cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout)
    });
    if (!res.ok) {
      const err = new HttpError(res.status === 401 || res.status === 403 ? res.status : 502, "wix_" + res.status);
      err.wixStatus = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  const toRecord = item => item ? { id: item.id || item.data?._id, ...(item.data || {}) } : null;

  return {
    /* Membre connecté, d'après son propre jeton (site France ou site Partner). */
    async currentMember(token) {
      const out = await call("/members/v1/members/my?fieldSet=FULL", { token });
      const m = out?.member;
      if (!m?.id) throw new HttpError(401, "membre_inconnu");
      const c = m.contact || {};
      const fullName = [c.firstName, c.lastName].filter(Boolean).join(" ");
      const name = fullName || m.profile?.nickname || "";
      return { id: m.id, status: m.status, name, fullName, email: m.loginEmail || "", contactId: m.contactId || "" };
    },

    async query(collection, { filter = {}, sort, limit = 100, offset = 0, fields } = {}) {
      const query = { filter, paging: { limit, offset } };
      if (sort) query.sort = sort;
      if (fields) query.fields = fields;
      const out = await call("/wix-data/v2/items/query", { method: "POST", body: { dataCollectionId: collection, query } });
      return (out?.dataItems || []).map(toRecord);
    },

    async queryAll(collection, filter = {}, sort, max = 5000) {
      const rows = [];
      for (let offset = 0; offset < max; offset += 100) {
        const page = await this.query(collection, { filter, sort, limit: 100, offset });
        rows.push(...page);
        if (page.length < 100) return rows;
      }
      throw new HttpError(503, "trop_de_resultats");
    },

    async get(collection, id) {
      try {
        const out = await call("/wix-data/v2/items/" + encodeURIComponent(id) + "?dataCollectionId=" + encodeURIComponent(collection));
        return toRecord(out?.dataItem);
      } catch (e) {
        if (e.wixStatus === 404) return null;
        throw e;
      }
    },

    async insert(collection, data) {
      const out = await call("/wix-data/v2/items", { method: "POST", body: { dataCollectionId: collection, dataItem: { data } } });
      return toRecord(out?.dataItem);
    },

    /* Remplace entièrement un élément (toutes ses données). */
    async replace(collection, id, data) {
      const out = await call("/wix-data/v2/items/" + encodeURIComponent(id), { method: "PUT", body: { dataCollectionId: collection, dataItem: { id, data } } });
      return toRecord(out?.dataItem);
    },

    async remove(collection, id) {
      try {
        await call("/wix-data/v2/items/" + encodeURIComponent(id) + "?dataCollectionId=" + encodeURIComponent(collection), { method: "DELETE" });
      } catch (e) {
        if (e.wixStatus !== 404) throw e;
      }
    },

    async patch(collection, id, fields) {
      const fieldModifications = Object.entries(fields).map(([fieldPath, value]) => ({ fieldPath, action: "SET_FIELD", setFieldOptions: { value } }));
      const out = await call("/wix-data/v2/items/" + encodeURIComponent(id), {
        method: "PATCH",
        body: { dataCollectionId: collection, patch: { dataItemId: id, fieldModifications } }
      });
      return toRecord(out?.dataItem);
    },

    /* Contacts Wix du site France (fiches clients). Recherche plein texte (nom, e-mail, chiffres du téléphone). */
    async contactsSearch(search, limit = 20) {
      const out = await call("/contacts/v4/contacts/query", {
        method: "POST",
        body: { search, query: { paging: { limit }, fieldsets: ["COMMUNICATION_DETAILS"] } }
      });
      return out?.contacts || [];
    },

    async contactGet(contactId) {
      try {
        const out = await call("/contacts/v4/contacts/" + encodeURIComponent(contactId) + "?fieldsets=FULL");
        return out?.contact || null;
      } catch (e) {
        if (e.wixStatus === 404) return null;
        throw e;
      }
    },

    /* Mise à jour partielle : seuls les champs de info envoyés sont remplacés ; revision obligatoire. */
    async contactUpdate(contactId, revision, info) {
      const out = await call("/contacts/v4/contacts/" + encodeURIComponent(contactId), {
        method: "PATCH",
        body: { revision, info, allowDuplicates: true }
      });
      return out?.contact || null;
    },

    /* E-mail transactionnel via l'API Wix déjà utilisée par le serveur actuel.
       Destinataire : contactId (format confirmé dans la documentation Wix). */
    async sendEmail({ contactId, subject, html, idempotencyKey, siteId = config.franceSiteId }) {
      const emailTransmission = {
        emailSubject: subject,
        emailHtmlContent: html,
        senderName: config.senderName,
        toRecipients: [{ contactId }],
        type: "TRANSACTIONAL"
      };
      if (config.senderEmail) {
        emailTransmission.senderEmailAddress = config.senderEmail;
        emailTransmission.replyTo = { emailAddress: config.senderEmail };
      }
      return call("/email-transmissions/v1/email-transmissions/send", { method: "POST", siteId, body: { emailTransmission, idempotencyKey } });
    }
  };
}
