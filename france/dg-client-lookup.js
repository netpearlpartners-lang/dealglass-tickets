/* DEALGLASS — saisie intelligente du formulaire « + Nouveau RDV téléphone » (espace collaborateur), 15/12/2026.
   En tapant le téléphone, le nom ou l'e-mail, le client déjà connu (contacts Wix France + DEAL) est proposé.
   « Reprendre ce client » préremplit ses coordonnées et son dernier véhicule ; les véhicules connus sont proposés.
   Après l'enregistrement du DEAL, la fiche du client est mise à jour si une coordonnée a changé.
   Toutes les règles (droits, recherche, mise à jour) sont appliquées par le service clients. */
import { accessToken } from "/js/wix/client.js";

const API = "https://dealglass-tickets.vercel.app/api/clients";
const $ = id => document.getElementById(id);
const form = $("rdv");

if (form && $("phone")) {
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = String(text); if (cls) n.className = cls; return n; };
  const fmtDate = v => { const d = new Date(String(v || "").length === 10 ? v + "T12:00:00" : v); return Number.isFinite(d.valueOf()) ? d.toLocaleDateString("fr-FR") : ""; };
  const css = document.createElement("style");
  css.textContent = ".dg-cl-box{margin:0 0 14px;border:1px solid #6d5a9e;border-radius:14px;background:#211b30;padding:12px 14px}.dg-cl-box h4{margin:0 0 8px;font-size:13px;color:#d9c7ff}" +
    ".dg-cl-item{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-top:1px solid #3c304a}.dg-cl-item:first-of-type{border-top:0}" +
    ".dg-cl-item small{display:block;color:#beb5cb}.dg-cl-ok{border-color:#4ade80;background:#15261c}.dg-cl-ok strong{color:#bbf7d0}" +
    ".dg-cl-veh{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.dg-cl-chip{border:1px solid #8c74d6;background:#2d2540;color:#fff;border-radius:99px;padding:6px 12px;font:700 12px Manrope,Arial,sans-serif;cursor:pointer}" +
    ".dg-cl-chip[aria-pressed=true]{background:#7750f1}.dg-cl-link{background:none;border:0;color:#c9b8ff;text-decoration:underline;cursor:pointer;font:inherit;padding:0}";
  document.head.appendChild(css);

  const box = el("div", undefined, "dg-cl-box");
  box.id = "dgClientMatch";
  box.hidden = true;
  box.setAttribute("aria-live", "polite");
  const firstStep = $("phone").closest(".dg-step-body") || $("phone").closest(".fieldgrid")?.parentElement;
  (firstStep || form).prepend(box);

  let applied = null, timer = 0, seq = 0, lastQuery = "", dismissed = new Set();

  async function call(path, body) {
    const token = await accessToken();
    if (!token) throw Error("connexion");
    const r = await fetch(API + path, {
      method: body ? "POST" : "GET", cache: "no-store", credentials: "omit",
      headers: { Authorization: "Bearer " + token, "X-DG-Space": "team", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok !== true) throw Error(d.error || "service_" + r.status);
    return d;
  }

  function setValue(id, value) {
    const input = $(id);
    if (!input || value === undefined || value === null || value === "") return;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function setInsurance(name) {
    const s = $("insurance");
    if (!s || !name) return;
    const opt = [...s.options].find(o => o.value.toLowerCase() === String(name).toLowerCase());
    if (opt) setValue("insurance", opt.value);
    else { setValue("insurance", "Autre"); setValue("insuranceOther", name); }
  }
  function setVehicle(v) {
    $("plate").value = v?.plate || ""; $("vehicle").value = v?.vehicle || "";
    $("plate").dispatchEvent(new Event("input", { bubbles: true }));
    if (v?.insurance) setInsurance(v.insurance);
    else { $("insurance").value = ""; $("insurance").dispatchEvent(new Event("change", { bubbles: true })); }
  }

  function renderApplied() {
    box.replaceChildren();
    box.className = "dg-cl-box dg-cl-ok";
    const line = el("p");
    line.style.margin = "0";
    line.append(el("strong", "✓ Client repris : " + [applied.client.firstName, applied.client.lastName].filter(Boolean).join(" ")), document.createTextNode(" — " + applied.deals.length + " DEAL précédent" + (applied.deals.length > 1 ? "s" : "") + ". Modifiez ce qui a changé : la fiche client sera mise à jour à l’enregistrement. "));
    const undo = el("button", "Ne pas reprendre ce client", "dg-cl-link");
    undo.type = "button";
    undo.addEventListener("click", () => { dismissed.add(applied.client.contactId); applied = null; box.hidden = true; });
    line.append(undo);
    box.append(line);
    if (applied.vehicles.length) {
      const wrap = el("div", undefined, "dg-cl-veh");
      wrap.append(el("small", "Véhicules connus :"));
      const chips = [];
      for (const v of applied.vehicles.slice(0, 6)) {
        const b = el("button", [v.plate, v.vehicle, v.insurance].filter(Boolean).join(" · "), "dg-cl-chip");
        b.type = "button";
        b.setAttribute("aria-pressed", String(v.plate === $("plate").value));
        b.addEventListener("click", () => { setVehicle(v); chips.forEach(c => c.setAttribute("aria-pressed", String(c === b))); });
        chips.push(b);
        wrap.append(b);
      }
      const fresh = el("button", "+ Nouveau véhicule", "dg-cl-chip");
      fresh.type = "button";
      fresh.addEventListener("click", () => { setVehicle(null); chips.forEach(c => c.setAttribute("aria-pressed", "false")); $("plate").focus(); });
      wrap.append(fresh);
      box.append(wrap);
    }
    box.hidden = false;
  }

  async function apply(contactId, button) {
    if (button) { button.disabled = true; button.textContent = "Chargement…"; }
    try {
      const d = await call("?id=" + encodeURIComponent(contactId));
      const p = d.prefill || {};
      if (p.country) setValue("country", p.country);
      for (const k of ["firstName", "lastName", "phone", "email", "address", "postalCode", "city"]) setValue(k, p[k]);
      setVehicle({ plate: p.plate, vehicle: p.vehicle, insurance: p.insurance });
      applied = { client: d.client, deals: d.deals || [], vehicles: d.vehicles || [] };
      renderApplied();
    } catch (e) {
      if (button) { button.disabled = false; button.textContent = "Reprendre ce client"; }
      box.append(el("small", "Fiche client indisponible pour le moment (" + e.message + "). Continuez la saisie normalement."));
    }
  }

  function renderMatches(list) {
    box.replaceChildren();
    box.className = "dg-cl-box";
    const shown = list.filter(c => !dismissed.has(c.contactId)).slice(0, 3);
    if (!shown.length) { box.hidden = true; return; }
    box.append(el("h4", shown.length > 1 ? "👤 Clients déjà connus" : "👤 Client déjà connu"));
    for (const c of shown) {
      const row = el("div", undefined, "dg-cl-item");
      const info = el("div");
      info.append(el("strong", [c.firstName, c.lastName].filter(Boolean).join(" ") || "Client sans nom"));
      const details = [c.phone, c.email, [c.postalCode, c.city].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
      const history = c.dealsCount ? c.dealsCount + " DEAL · dernier n° " + c.lastDealNumber + (c.lastDealDate ? " le " + fmtDate(c.lastDealDate) : "") : "Contact du site, aucun DEAL";
      info.append(el("small", details), el("small", history));
      const act = el("div");
      const take = el("button", "Reprendre ce client", "btn");
      take.type = "button";
      take.addEventListener("click", () => void apply(c.contactId, take));
      const no = el("button", "Ce n’est pas lui", "dg-cl-link");
      no.type = "button";
      no.style.marginLeft = "10px";
      no.addEventListener("click", () => { dismissed.add(c.contactId); row.remove(); if (!box.querySelector(".dg-cl-item")) box.hidden = true; });
      act.append(take, no);
      row.append(info, act);
      box.append(row);
    }
    box.hidden = false;
  }

  function currentQuery(source) {
    const phone = $("phone").value, digits = phone.replace(/\D/g, "");
    const email = $("email")?.value.trim() || "";
    const name = [$("firstName").value.trim(), $("lastName").value.trim()].filter(Boolean).join(" ");
    if (source === "phone" && digits.length >= 6) return phone;
    if (source === "email" && /@.+\./.test(email)) return email;
    if ((source === "lastName" || source === "firstName") && $("lastName").value.trim().length >= 3) return name;
    return "";
  }

  function schedule(source) {
    if (applied) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = currentQuery(source);
      if (!q || q === lastQuery) return;
      lastQuery = q;
      const mine = ++seq;
      try {
        const d = await call("?q=" + encodeURIComponent(q));
        if (mine === seq && !applied) renderMatches(d.clients || []);
      } catch { if (mine === seq) box.hidden = true; }
    }, 450);
  }
  for (const id of ["phone", "lastName", "firstName", "email"]) $(id)?.addEventListener("input", () => schedule(id));

  /* Après l'enregistrement du DEAL (événement envoyé par dg-collaborateur.js juste avant la remise à zéro du formulaire). */
  document.addEventListener("dgRdvSaved", ev => {
    const contactId = applied?.client?.contactId;
    const data = ev.detail?.data || {};
    if (!contactId) return;
    const body = { action: "update", contactId };
    for (const k of ["firstName", "lastName", "phone", "email", "address", "postalCode", "city", "country"]) body[k] = data[k] || "";
    void call("", body).then(r => {
      const msg = $("saveSuccess");
      if (msg && r.updated?.length) msg.append(document.createTextNode(" · Fiche client mise à jour (" + r.updated.join(", ") + ")."));
    }).catch(() => {
      const msg = $("saveSuccess");
      if (msg) msg.append(document.createTextNode(" · La fiche client n’a pas pu être mise à jour automatiquement."));
    });
  });
  form.addEventListener("reset", () => { applied = null; lastQuery = ""; dismissed = new Set(); box.hidden = true; box.replaceChildren(); });
}
