/* DEALGLASS — page « Clients » de l'équipe (admin et collaborateurs), 15/12/2026.
   Recherche parmi les contacts Wix France (téléphone, nom, e-mail) ; fiche : coordonnées, véhicules et assurances connus,
   historique des DEAL. Les droits sont vérifiés par le service clients ; le texte n'est écrit qu'avec textContent. */
import { accessToken, loadTokens } from "/js/wix/client.js";

const API = "https://dealglass-tickets.vercel.app/api/clients";
const ERRORS = {
  connexion_requise: "Votre session a expiré. Reconnectez-vous.",
  membre_inconnu: "Votre session a expiré. Reconnectez-vous.",
  acces_equipe_refuse: "Votre compte ne fait pas partie de l’équipe DEALGLASS.",
  reserve_equipe: "Page réservée à l’équipe DEALGLASS.",
  recherche_trop_courte: "Tapez au moins 2 lettres, ou 6 chiffres du téléphone.",
  client_introuvable: "Ce client n’existe plus.",
  wix_403: "La clé Wix du service n’a pas l’accès aux contacts (réglage Vercel WIX_FRANCE_API_KEY).",
  wix_401: "La clé Wix du service est refusée.",
  origine_non_autorisee: "Cette page n’est pas autorisée à joindre le service clients."
};
const STATUS = { waiting: "À attribuer", assigned: "Attribué", accepted: "Accepté", realized: "Réalisé", completed: "Réalisé", cancelled: "Annulé", canceled: "Annulé", refused: "Refusé" };
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = String(text); if (cls) n.className = cls; return n; };
const fmtDate = v => { const d = new Date(String(v || "").length === 10 ? v + "T12:00:00" : v); return Number.isFinite(d.valueOf()) ? d.toLocaleDateString("fr-FR") : "—"; };
const errText = e => ERRORS[e?.message] || "Service momentanément indisponible (" + (e?.message || "erreur") + ").";

async function call(path) {
  const token = await accessToken();
  if (!token) throw Error("connexion_requise");
  const r = await fetch(API + path, { cache: "no-store", credentials: "omit", headers: { Authorization: "Bearer " + token, "X-DG-Space": "team" }, signal: AbortSignal.timeout(25000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok !== true) throw Error(d.error || "service_" + r.status);
  return d;
}

let seq = 0, timer = 0;
async function search(q) {
  const mine = ++seq;
  $("clStatus").textContent = "Recherche…";
  try {
    const d = await call("?q=" + encodeURIComponent(q));
    if (mine !== seq) return;
    const list = $("clResults");
    list.replaceChildren();
    $("clStatus").textContent = d.clients.length ? d.clients.length + " client" + (d.clients.length > 1 ? "s" : "") + (d.clients.length === 8 ? " (les 8 premiers : précisez la recherche)" : "") : "Aucun client trouvé.";
    for (const c of d.clients) {
      const b = el("button", undefined, "cl-item");
      b.type = "button";
      b.append(el("strong", [c.firstName, c.lastName].filter(Boolean).join(" ") || "Client sans nom"),
        el("small", [c.phone, c.email].filter(Boolean).join(" · ") || "—"),
        el("small", [[c.postalCode, c.city].filter(Boolean).join(" "), c.dealsCount ? c.dealsCount + " DEAL" : "aucun DEAL"].filter(Boolean).join(" · ")));
      b.addEventListener("click", () => { for (const x of list.children) x.classList.toggle("active", x === b); void open(c.contactId); });
      list.append(b);
    }
  } catch (e) { if (mine === seq) $("clStatus").textContent = errText(e); }
}

async function open(contactId) {
  const box = $("clFiche");
  box.hidden = false;
  box.replaceChildren(el("p", "Chargement de la fiche…", "muted"));
  try { const u = new URL(location.href); u.searchParams.set("id", contactId); history.replaceState(null, "", u); } catch { /* sans effet */ }
  try {
    const d = await call("?id=" + encodeURIComponent(contactId));
    const c = d.client;
    box.replaceChildren();
    box.append(el("h2", [c.firstName, c.lastName].filter(Boolean).join(" ") || "Client sans nom"));
    const coords = el("dl", undefined, "cl-coords");
    const add = (k, v) => { coords.append(el("dt", k), el("dd", v || "—")); };
    add("Téléphone", [c.phone, ...c.phones.filter(p => p !== c.phone)].join(" · "));
    add("E-mail", [c.email, ...c.emails.filter(m => m !== c.email)].join(" · "));
    add("Adresse", [c.address, [c.postalCode, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", "));
    add("Client depuis", fmtDate(c.createdDate));
    box.append(coords);

    box.append(el("h3", "🚗 Véhicules et assurances connus"));
    if (!d.vehicles.length) box.append(el("p", "Aucun véhicule : ce client n’a pas encore de DEAL.", "muted"));
    else {
      const t = el("table");
      const head = el("tr");
      for (const h of ["Immatriculation", "Véhicule", "Assurance", "Dernier DEAL"]) head.append(el("th", h));
      t.append(el("thead"), el("tbody"));
      t.tHead.append(head);
      for (const v of d.vehicles) {
        const tr = el("tr");
        tr.append(el("td", v.plate || "—"), el("td", v.vehicle || "—"), el("td", v.insurance || "—"), el("td", v.lastDealNumber ? "n° " + v.lastDealNumber + " · " + fmtDate(v.lastDate) : "—"));
        t.tBodies[0].append(tr);
      }
      box.append(t);
    }

    box.append(el("h3", "📋 Historique des DEAL (" + d.deals.length + ")"));
    if (!d.deals.length) box.append(el("p", "Aucun DEAL pour ce client.", "muted"));
    else {
      const t = el("table");
      const head = el("tr");
      for (const h of ["DEAL", "Date du RDV", "Vitrage", "Véhicule", "Assurance", "Centre", "Statut"]) head.append(el("th", h));
      t.append(el("thead"), el("tbody"));
      t.tHead.append(head);
      for (const x of d.deals) {
        const tr = el("tr");
        const link = el("a", "n° " + (x.dealNumber || "—"));
        link.href = "/espace-collaborateur.html?dealId=" + encodeURIComponent(x.dealId) + "#recherche";
        const td = el("td");
        td.append(link);
        tr.append(td, el("td", fmtDate(x.date) + (x.bookingTime ? " " + x.bookingTime : "")), el("td", x.glazing || "—"),
          el("td", [x.plate, x.vehicle].filter(Boolean).join(" · ") || "—"), el("td", x.insurance || "—"),
          el("td", x.partner || "—"), el("td", STATUS[x.status] || x.status || "—"));
        t.tBodies[0].append(tr);
      }
      box.append(t);
    }
  } catch (e) { box.replaceChildren(el("p", errText(e), "muted")); }
}

function start() {
  if (!loadTokens()) { $("clChecking").hidden = true; $("clLocked").hidden = false; return; }
  $("clChecking").hidden = true;
  $("clWorkspace").hidden = false;
  $("clQ").addEventListener("input", () => {
    clearTimeout(timer);
    const q = $("clQ").value.trim(), digits = q.replace(/\D/g, "");
    if (q.length < 2 || (/^[\d\s.+()-]+$/.test(q) && digits.length < 6)) { $("clStatus").textContent = "Tapez au moins 2 lettres, ou 6 chiffres du téléphone."; return; }
    timer = setTimeout(() => void search(q), 400);
  });
  $("clForm").addEventListener("submit", ev => { ev.preventDefault(); const q = $("clQ").value.trim(); if (q.length >= 2) void search(q); });
  const id = new URLSearchParams(location.search).get("id");
  if (id && /^[A-Za-z0-9-]{8,64}$/.test(id)) void open(id);
  $("clQ").focus();
}
start();
