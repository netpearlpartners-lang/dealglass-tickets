/* DEALGLASS — tableau de bord admin, version 2 (page de test).
   Lecture seule : mêmes services que l'ancien tableau de bord, aucune écriture.
   Le contrôle d'accès réel est fait par le serveur ; le test ci-dessous ne sert qu'à l'affichage. */
import { wixRequest, loadTokens, accessToken } from "/js/wix/client.js";

const ADMIN_ID = "e8429079-3d9a-4f8e-9c8a-df5db03c3cca";
const API = "https://dealglass-stripe-api.vercel.app/api";
const URLS = {
  deals: API + "/admin-deals",
  volume: API + "/health?volume=1",
  optimization: API + "/health?optimization=admin",
  finance: API + "/health?finance=receipts-periods&comparison=1",
  alerts: API + "/health?alerts=1",
  insurance: API + "/address-suggest?dgInsurance=1&role=admin",
  documents: API + "/address-suggest?dgAdminDocumentUnread=1"
};
const REFRESH_MS = 5 * 60 * 1000;
const COUNTERS_MS = 2 * 60 * 1000;

/* Cas particuliers repris de l'ancien tableau de bord pour que les chiffres concordent.
   À corriger dans les fiches Wix, puis à supprimer d'ici. */
const KNOWN_FIXES = {
  oneGlazingDealNumber: 20026,
  oneGlazingSubmissionId: "6845a2c1-edff-4c21-bb30-a84f857cbcdc",
  notRealizedWithoutWalletDealNumber: 20022
};

/* ---------- Outils ---------- */
const $ = id => document.getElementById(id);
const clean = v => String(v ?? "").trim();
const norm = v => clean(v).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[\s_-]+/g, "");
const nf = new Intl.NumberFormat("fr-FR");
const euro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const pct = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const clock = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });
const dayLabel = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const setText = (id, value) => { const el = $(id); if (el) el.textContent = String(value); };
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = String(text); if (cls) n.className = cls; return n; };
const isSafeCount = n => Number.isSafeInteger(n) && n >= 0;

const parisParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function parisDateKey(value) {
  let raw = value && typeof value === "object" && value.$date ? value.$date : value;
  if (raw === null || raw === undefined || raw === "") return "";
  const d = new Date(raw);
  if (!Number.isFinite(d.valueOf())) return "";
  const p = Object.fromEntries(parisParts.formatToParts(d).map(x => [x.type, x.value]));
  return p.year + "-" + p.month + "-" + p.day;
}
function parisNow() {
  const p = Object.fromEntries(parisParts.formatToParts(new Date()).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}
function addDays(key, n) {
  const d = new Date(key + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const todayKey = () => parisDateKey(new Date());

/* ---------- Statuts : une seule définition ---------- */
const DONE = new Set(["realized", "realised", "realise", "realisee", "realises", "realisees", "completed", "done", "termine", "terminee", "terminees", "finished"]);
const ACCEPTED = new Set(["accepted", "accepte", "acceptee", "acceptees", "acceptes", "confirmed", "confirme", "confirmee", "encours", "paid", "paye", "payee", "inprogress"]);
const DECLINED = new Set(["refused", "refuse", "refusee", "rejected", "declined", "cancelled", "canceled", "annule", "annulee"]);

const partnerKey = r => clean(r.assignedPartnerKey) || clean(r.assignedPartnerLabel);
const isAssigned = r => !!partnerKey(r);
const isCancelled = r => r.bucket === "cancelled" || DECLINED.has(norm(r.status)) || !!r.cancelledAt;

function bookingKey(r) {
  const raw = r.bookingDate && typeof r.bookingDate === "object" ? (r.bookingDate.$date || r.bookingDate.date) : r.bookingDate;
  const s = clean(raw);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : parisDateKey(raw);
}
/* Heure de fin présumée : RDV + 2 h, heure de Paris. */
function dueAt(r) {
  const day = bookingKey(r).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const hour = clean(r.bookingTime).match(/^(\d{2}):(\d{2})/);
  if (!day || !hour) return null;
  return Date.UTC(+day[1], +day[2] - 1, +day[3], +hour[1], +hour[2]) + 120 * 60000;
}

/* Règle de réalisation identique à l'ancien tableau de bord (sans l'exception expirée du DEAL 20027). */
function isDone(r, now) {
  const status = norm(r.status);
  if (!isAssigned(r) || r.cancelledAt || DECLINED.has(status) || r.bucket === "cancelled") return false;
  if (norm(r.walletPaymentStatus) === "refunded" || norm(r.stripePaymentStatus) === "refunded") return false;
  if (Number(r.dealNumber) === KNOWN_FIXES.notRealizedWithoutWalletDealNumber && status === "accepted" && !r.walletPaidAt) return false;
  const held = r.realizationHold === true || norm(r.reportStatus) === "reported" || !!r.rescheduledAt;
  if (norm(r.source) === "historique" && DONE.has(status) && r.realizedAt && r.automaticRealization !== true && !r.walletRefundStatus && !held) {
    const raw = typeof r.realizedAt === "object" ? r.realizedAt.$date : r.realizedAt;
    if (Number.isFinite(Date.parse(raw))) return true;
  }
  const accepted = !!r.dealAcceptedAt || ACCEPTED.has(status) || DONE.has(status);
  const paid = norm(r.walletPaymentStatus) === "paid" || norm(r.stripePaymentStatus) === "paid" || (DONE.has(status) && !!r.walletPaymentReference);
  if (!accepted || !paid || r.walletRefundStatus) return false;
  if (r.realizedAt) return !(r.automaticRealization === true && held);
  if (held) return false;
  const due = dueAt(r);
  return due !== null && now >= due;
}
const isAccepted = (r, now) => !!r.dealAcceptedAt || isDone(r, now) || ACCEPTED.has(norm(r.status));
/* Pour le taux : seuls comptent les DEAL dont le RDV est passé (ou déjà réalisés). */
const isDueForRate = (r, now) => isAssigned(r) && !isCancelled(r) && (isDone(r, now) || (dueAt(r) !== null && now >= dueAt(r)));

/* ---------- Volumes : 1 vitrage = 1 DEAL ---------- */
function explicitUnits(r) {
  const parts = String(r.glazing || "").split(/\s*\+\s*|\s*;\s*|\s*,\s*/).map(x => x.trim()).filter(Boolean);
  return parts.reduce((sum, part) => {
    const m = part.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().match(/^(\d+)\s*(?:x\s*)?(?:vitre|vitrage|pare|lunette|toit|custode)/);
    return sum + (m ? Number(m[1]) : 1);
  }, 0);
}
function withUnits(r, index) {
  const explicit = explicitUnits(r);
  const knownOne = (Number(r.dealNumber) === KNOWN_FIXES.oneGlazingDealNumber || r.id === KNOWN_FIXES.oneGlazingSubmissionId || r.sourceSubmissionId === KNOWN_FIXES.oneGlazingSubmissionId) && explicit <= 1;
  if (knownOne) return { ...r, units: 1, unknown: false };
  const known = explicit > 0 && !/arenseigner|apreciser|nonrenseigne|indetermine|inconnu/.test(norm(r.glazing));
  const v = index && (index.get(r.id) || index.get(r.sourceSubmissionId));
  if (v) {
    const indexed = Number.isInteger(v.units) && v.units >= 1 ? v.units : 1;
    return { ...r, units: Math.max(explicit || 1, indexed), unknown: !known || indexed > explicit };
  }
  return { ...r, units: Math.max(1, explicit), unknown: !known };
}
const units = rows => rows.reduce((n, r) => n + r.units, 0);
const unitsLabel = rows => nf.format(units(rows)) + (rows.some(r => r.unknown) ? "*" : "");

/* ---------- État ---------- */
const state = { records: [], centers: [], optimization: new Map(), lastOk: null, busy: false, sort: { key: "assigned", dir: -1 } };

function mapDeal(d, bucket) {
  d = d || {};
  return {
    bucket,
    id: clean(d.id || d._id),
    dealNumber: d.dealNumber || null,
    status: clean(d.status) || (bucket === "queue" ? "received" : bucket === "reserved" ? "preassigned" : bucket === "cancelled" ? "cancelled" : "assigned"),
    assignedPartnerKey: clean(d.assignedPartnerKey || (bucket === "assigned" ? d.partnerKey : "")),
    assignedPartnerLabel: clean(d.assignedPartnerLabel || (bucket === "assigned" ? d.partnerName : "")),
    receivedAt: d.receivedAt || null,
    createdAt: d._createdDate || d.createdDate || d.createdAt || null,
    realizedAt: d.realizedAt || null,
    cancelledAt: d.cancelledAt || null,
    dealAcceptedAt: d.dealAcceptedAt || null,
    assignedAt: d.assignedAt || null,
    realizationHold: d.realizationHold === true,
    automaticRealization: d.automaticRealization === true,
    reportStatus: clean(d.reportStatus),
    rescheduledAt: d.rescheduledAt || null,
    walletPaymentStatus: clean(d.walletPaymentStatus),
    stripePaymentStatus: clean(d.stripePaymentStatus),
    walletPaidAt: d.walletPaidAt || null,
    walletPaymentReference: clean(d.walletPaymentReference),
    walletRefundStatus: clean(d.walletRefundStatus),
    source: clean(d.source),
    sourceSubmissionId: clean(d.sourceSubmissionId),
    bookingDate: d.bookingDate || null,
    bookingTime: clean(d.bookingTime),
    vehicle: clean(d.vehicle),
    glazing: clean(d.glazing),
    city: clean(d.city)
  };
}
/* Date de prise du RDV. Les DEAL historiques importés le 02/12/2026 n'ont pas de date de prise :
   on retient la date de leur RDV (sinon ils compteraient tous comme pris le 2 décembre). */
const receivedKey = r => r.receivedAt ? parisDateKey(r.receivedAt) : (norm(r.source) === "historique" ? (bookingKey(r) || parisDateKey(r.realizedAt) || parisDateKey(r.createdAt)) : parisDateKey(r.createdAt));

/* ---------- Appels serveur ---------- */
async function getJson(url, { raw = false, timeout = 30000 } = {}) {
  const token = await accessToken();
  if (!token) { const e = Error("Session absente"); e.status = 401; throw e; }
  const res = await fetch(url, {
    method: "GET", cache: "no-store", credentials: "omit",
    headers: { Authorization: raw ? token : "Bearer " + token },
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) { const e = Error("HTTP " + res.status); e.status = res.status; throw e; }
  return res.json();
}

/* Même méthode que l'ancien tableau de bord : si le service principal tarde,
   deux accès de secours du même serveur (même contrôle administrateur) prennent le relais. */
const DEAL_SOURCES = [
  [URLS.deals, 0],
  [URLS.deals + "?view=dashboard-fallback", 1200],
  ["https://dealglass-stripe-api-oopenbardigital-8481.vercel.app/api/admin-deals?view=dashboard-fallback", 3500]
];
async function getDeals() {
  let done = false;
  try {
    return await Promise.any(DEAL_SOURCES.map(async ([url, delay]) => {
      if (delay) await new Promise(r => setTimeout(r, delay));
      if (done) throw Error("Déjà chargé");
      const d = await getJson(url, { timeout: 45000 });
      const buckets = ["queue", "reserved", "assigned", "cancelled", "realized"];
      if (buckets.some(b => !Array.isArray(d?.[b])) || !Array.isArray(d?.allCenters)) throw Error("Format de données inattendu");
      return d;
    }));
  } catch (e) {
    if (Array.isArray(e?.errors)) {
      const denied = e.errors.find(x => x?.status === 401 || x?.status === 403);
      throw denied || e.errors.find(x => x?.message !== "Déjà chargé") || e;
    }
    throw e;
  } finally { done = true; }
}
/* Échecs imputables aux centres (refus comptés, négligence, annulation pénalisée) : décision de Chris du 14/12/2026.
   Le taux de réalisation = réalisés / (RDV passés non annulés + échecs imputables aux centres). */
const FAILURES_URL = "https://dealglass-tickets.vercel.app/api/recuperations?view=echecs";
async function loadFailures() {
  try {
    const token = await accessToken();
    if (!token) return;
    const res = await fetch(FAILURES_URL, { cache: "no-store", credentials: "omit", headers: { Authorization: "Bearer " + token, "X-DG-Space": "team" }, signal: AbortSignal.timeout(30000) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.ok && Array.isArray(j.failures)) { state.failures = j.failures; state.failuresOk = true; render(); }
  } catch { /* le taux reste calculé sans les échecs : signalé par un astérisque */ }
}
/* Prix réels des DEAL (montant réglé : remises centre et lot déduites, suivi assurance 39 € inclus) — décision de Chris du 15/12/2026. */
const AMOUNTS_URL = "https://dealglass-tickets.vercel.app/api/recuperations?view=montants";
async function loadAmounts() {
  try {
    const token = await accessToken();
    if (!token) return;
    const res = await fetch(AMOUNTS_URL, { cache: "no-store", credentials: "omit", headers: { Authorization: "Bearer " + token, "X-DG-Space": "team" }, signal: AbortSignal.timeout(30000) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.ok && Array.isArray(j.amounts)) { state.amounts = new Map(j.amounts.filter(a => a && a.dealId).map(a => [String(a.dealId), a])); state.amountsOk = true; render(); }
  } catch { /* le CA reste estimé au tarif catalogue : signalé sous la tuile */ }
}
function failuresFor(range, key) {
  if (!state.failuresOk || !range) return [];
  const byId = new Map(state.records.map(r => [r.id, r]));
  return (state.failures || []).filter(f => {
    const r = byId.get(f.dealId);
    if (!r) return false;
    const day = receivedKey(r);
    if (day < range[0] || day > range[1]) return false;
    return key ? f.partnerKey === key : (!centerFilter() || f.partnerKey === centerFilter());
  });
}

async function loadData() {
  const [deals, volume, optim] = await Promise.allSettled([
    getDeals(),
    getJson(URLS.volume),
    getJson(URLS.optimization)
  ]);
  if (deals.status !== "fulfilled") throw deals.reason;
  const data = deals.value;
  const buckets = ["queue", "reserved", "assigned", "cancelled", "realized"];
  if (buckets.some(b => !Array.isArray(data?.[b])) || !Array.isArray(data?.allCenters)) throw Error("Format de données inattendu");

  let index = null;
  if (volume.status === "fulfilled" && Array.isArray(volume.value?.records)) {
    index = new Map();
    for (const v of volume.value.records) {
      const item = { units: Number.isInteger(v.units) && v.units >= 1 ? v.units : 1 };
      if (v.id) index.set(String(v.id), item);
      if (v.sourceSubmissionId) index.set(String(v.sourceSubmissionId), item);
    }
  }
  state.records = buckets.flatMap(b => data[b].map(d => withUnits(mapDeal(d, b), index)));
  void loadFailures();
  void loadAmounts();
  state.centers = data.allCenters
    .filter(c => c && c.active === true && clean(c.partnerKey))
    .map(c => ({ key: clean(c.partnerKey), name: clean(c.partnerName) || clean(c.partnerKey), city: clean(c.city) }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  state.optimization = optim.status === "fulfilled" && Array.isArray(optim.value?.centers)
    ? new Map(optim.value.centers.filter(x => x?.partnerKey).map(x => [String(x.partnerKey), x.optimization || null]))
    : new Map();
  return { volumeOk: !!index, optimOk: optim.status === "fulfilled" };
}

/* ---------- Filtres ---------- */
function periodRange() {
  const t = todayKey();
  const mode = $("fPeriod").value;
  if (mode === "today") return [t, t];
  if (mode === "yesterday") { const y = addDays(t, -1); return [y, y]; }
  if (mode === "week" || mode === "prevweek") {
    const monday = addDays(t, -((new Date(t + "T12:00:00Z").getUTCDay() + 6) % 7));
    return mode === "week" ? [monday, t] : [addDays(monday, -7), addDays(monday, -1)];
  }
  if (mode === "7d") return [addDays(t, -6), t];
  if (mode === "month") return [t.slice(0, 7) + "-01", t];
  if (mode === "prevmonth") {
    const first = t.slice(0, 7) + "-01";
    const last = addDays(first, -1);
    return [last.slice(0, 7) + "-01", last];
  }
  if (mode === "year") return [t.slice(0, 4) + "-01-01", t];
  if (mode === "custom") {
    const a = $("fStart").value, b = $("fEnd").value;
    return a && b && a <= b ? [a, b] : null;
  }
  return ["0000-01-01", "9999-12-31"];
}
const centerFilter = () => $("fCenter").value;
const inCenter = r => !centerFilter() || partnerKey(r) === centerFilter();

/* ---------- Rendu ---------- */
function renderCenterSelect() {
  const sel = $("fCenter"), current = sel.value;
  sel.replaceChildren(new Option("Tous les centres", ""));
  for (const c of state.centers) sel.add(new Option(c.name + (c.city ? " — " + c.city : ""), c.key));
  sel.value = state.centers.some(c => c.key === current) ? current : "";
}

function rateText(done, base, approx) {
  if (!base) return { text: "—", cls: "" };
  const r = Math.round(done / base * 100);
  const cls = r >= 80 ? "rate-ok" : r >= 50 ? "rate-mid" : "rate-low";
  const word = r >= 80 ? "bon" : r >= 50 ? "à surveiller" : "faible";
  return { text: (approx ? "≈ " : "") + r + " %", cls, word };
}

/* ---------- Production de la période (décision de Chris du 15/12/2026) ----------
   Chaque indicateur suit SA propre date : pris = date de prise du RDV, placés = date d'acceptation par un centre,
   réalisés = date de réalisation, annulés = date d'annulation. Un même DEAL peut donc être pris un mois et réalisé le suivant.
   CA généré = tarif catalogue des vitrages des RDV réalisés (pas l'encaissé), hors option assurance. */
const PRICE = { pareBrise: 189, lunette: 189, laterale: 75, toit: 200, lourd: 200 };
function glazingPrice(r) {
  const heavy = /camping|poidslourd|camion|autocar|minibus/.test(norm(r.vehicle + " " + r.glazing));
  const parts = String(r.glazing || "").split(/\s*\+\s*|\s*;\s*|\s*,\s*|\s+et\s+/i).map(x => x.trim()).filter(Boolean);
  let euros = 0, unknown = parts.length === 0;
  for (const part of parts) {
    const k = norm(part);
    const m = k.match(/^(\d+)x?/);
    const qty = m ? Number(m[1]) : 1;
    let unit = null;
    if (/parebrise/.test(k)) unit = heavy ? PRICE.lourd : PRICE.pareBrise;
    else if (/lunette/.test(k)) unit = PRICE.lunette;
    else if (/toit/.test(k)) unit = PRICE.toit;
    else if (/custode|lateral|vitre/.test(k)) unit = PRICE.laterale;
    if (unit === null) { unknown = true; continue; }
    euros += unit * qty;
  }
  return { euros, unknown };
}
const INSURANCE_EUROS = 39;
function dealPrice(r) {
  const a = state.amounts && state.amounts.get(r.id);
  if (a && Number.isSafeInteger(a.cents) && a.cents > 0) return { euros: a.cents / 100, unknown: false, estimated: false };
  const p = glazingPrice(r);
  return { euros: p.euros + (a && a.insurance ? INSURANCE_EUROS : 0), unknown: p.unknown, estimated: true };
}
const placedKey = (r, now) => isAccepted(r, now) ? (parisDateKey(r.dealAcceptedAt || r.assignedAt || r.realizedAt) || bookingKey(r) || receivedKey(r)) : "";
const doneKey = (r, now) => isDone(r, now) ? (parisDateKey(r.realizedAt) || bookingKey(r)) : "";
const cancelKey = r => isCancelled(r) ? (parisDateKey(r.cancelledAt) || receivedKey(r)) : "";
function production(range, now) {
  const inR = k => !!k && k >= range[0] && k <= range[1];
  const rows = state.records.filter(inCenter);
  const done = rows.filter(r => inR(doneKey(r, now)));
  const placed = rows.filter(r => inR(placedKey(r, now)));
  const money = list => list.reduce((a, r) => { const p = dealPrice(r); a.euros += p.euros; if (p.unknown) a.unknown++; if (p.estimated) { a.estimated++; a.estimatedEuros += p.euros; } return a; }, { euros: 0, unknown: 0, estimated: 0, estimatedEuros: 0 });
  return {
    taken: rows.filter(r => inR(receivedKey(r))),
    placed, done,
    cancelled: rows.filter(r => inR(cancelKey(r))),
    revenue: money(done), placedRevenue: money(placed)
  };
}
function addMonthsFirst(key, n) { const d = new Date(key.slice(0, 7) + "-01T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); }
const dayCount = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5) + 1;
function previousRange(mode, range) {
  if (!range || mode === "all") return null;
  const [a, b] = range;
  if (mode === "week" || mode === "prevweek") return [addDays(a, -7), addDays(b, -7)];
  if (mode === "month") { const f = addMonthsFirst(a, -1), last = addDays(addMonthsFirst(a, 0), -1), e = addDays(f, dayCount(a, b) - 1); return [f, e < last ? e : last]; }
  if (mode === "prevmonth") return [addMonthsFirst(a, -1), addDays(a, -1)];
  if (mode === "year") { const y = String(+a.slice(0, 4) - 1); return [y + a.slice(4), y + (b.slice(4) === "-02-29" ? "-02-28" : b.slice(4))]; }
  const n = dayCount(a, b);
  return [addDays(a, -n), addDays(a, -1)];
}
const PREV_LABEL = { today: "hier", yesterday: "avant-hier", week: "même jours sem. préc.", prevweek: "semaine d’avant", month: "même période mois préc.", prevmonth: "mois d’avant", year: "même période l’an dernier", "7d": "7 jours précédents", custom: "période précédente" };
function compareText(cur, prev, fmt) {
  if (prev === null || prev === undefined) return "";
  const mode = $("fPeriod").value;
  const delta = prev === 0 ? (cur > 0 ? "nouveau" : "=") : pct.format((cur - prev) / prev);
  return "vs " + (PREV_LABEL[mode] || "période précédente") + " : " + fmt(prev) + " (" + delta + ")";
}
function setCompare(id, cur, prev, fmt, lowerIsBetter = false) {
  const node = $(id);
  if (!node) return;
  node.textContent = compareText(cur, prev, fmt);
  const better = lowerIsBetter ? cur < prev : cur > prev;
  node.style.color = prev === null || prev === undefined || cur === prev ? "" : better ? "var(--ok)" : "var(--bad)";
}
function renderProduction(now, range) {
  const cur = production(range, now);
  const prevR = previousRange($("fPeriod").value, range);
  const prev = prevR ? production(prevR, now) : null;
  const eur = v => euro.format(v);
  setText("kTaken", unitsLabel(cur.taken));
  setText("kPlaced", unitsLabel(cur.placed));
  setText("kDone", unitsLabel(cur.done));
  setText("kCancelled", unitsLabel(cur.cancelled));
  setText("kRevenue", eur(cur.revenue.euros) + (cur.revenue.unknown ? "*" : ""));
  setCompare("kTakenSub", units(cur.taken), prev && units(prev.taken), nf.format);
  setCompare("kPlacedSub", units(cur.placed), prev && units(prev.placed), nf.format);
  setCompare("kDoneSub", units(cur.done), prev && units(prev.done), nf.format);
  setCompare("kCancelledSub", units(cur.cancelled), prev && units(prev.cancelled), nf.format, true);
  setCompare("kRevenueCmp", cur.revenue.euros, prev && prev.revenue.euros, eur);
  const est = cur.revenue.estimated;
  setText("kRevenueSub", "RDV placés : " + eur(cur.placedRevenue.euros) + (cur.placedRevenue.unknown ? "*" : "") +
    (!state.amountsOk ? " · prix réels en cours de chargement (tarif catalogue)" :
      est ? " · dont " + eur(cur.revenue.estimatedEuros) + " estimés au tarif catalogue (" + est + " DEAL sans montant réglé)" : " · prix réels réglés") +
    (cur.revenue.unknown ? " · * " + cur.revenue.unknown + " sans vitrage précis, non chiffré" + (cur.revenue.unknown > 1 ? "s" : "") : ""));
  setText("kPeriodLabel", "Du " + dayLabel.format(new Date(range[0] + "T12:00:00Z")) + " au " + dayLabel.format(new Date(range[1] + "T12:00:00Z")) + (prevR ? " · comparé au " + dayLabel.format(new Date(prevR[0] + "T12:00:00Z")) + " – " + dayLabel.format(new Date(prevR[1] + "T12:00:00Z")) : ""));
}

function renderKpis(scoped, now) {
  const assigned = scoped.filter(isAssigned);
  const done = assigned.filter(r => isDone(r, now));
  const due = assigned.filter(r => isDueForRate(r, now));
  const failed = failuresFor(periodRange(), "");
  const rate = rateText(units(done), units(due) + failed.length, due.some(r => r.unknown) || !state.failuresOk);
  const k = $("kRate");
  k.textContent = rate.text;
  k.className = rate.cls;
  setText("kRateSub", (rate.word ? "Niveau " + rate.word + " · " : "") + (state.failuresOk ? failed.length + " échec" + (failed.length > 1 ? "s" : "") + " imputable" + (failed.length > 1 ? "s" : "") + " aux centres" : "échecs des centres en cours de chargement"));
}

const stillToDispatch = r => !r.realizedAt && !["paid", "accepted", "assigned", "realized"].includes(norm(r.status)) && !isCancelled(r);
function renderTodo(now, counters) {
  const all = state.records;
  const overdue = all.filter(r => isAssigned(r) && !isCancelled(r) && !isDone(r, now) && dueAt(r) !== null && now >= dueAt(r) + 22 * 3600000);
  const items = [
    /* Mêmes règles que la page Répartition : un DEAL déjà réalisé, payé, accepté ou attribué n’est plus « à attribuer ». */
    ["DEAL en attente d’attribution", all.filter(r => r.bucket === "queue" && stillToDispatch(r)).length, "/repartition-manuelle.html"],
    ["DEAL pré-attribués non transmis", all.filter(r => r.bucket === "reserved" && stillToDispatch(r)).length, "/repartition-manuelle.html"],
    ["RDV passés depuis plus d’un jour, non réalisés", overdue.length, "/realisation-deals.html"],
    ["Signalements d’opérateurs à traiter", counters.alerts, "/alertes-operateurs.html"],
    ["Justificatifs assurance à consulter", counters.insurance, "/assurance-documents-admin.html"],
    ["Documents clients à consulter", counters.documents, "/documents-clients-admin.html"]
  ];
  const list = $("todoList");
  list.replaceChildren();
  for (const [label, count, href] of items) {
    const li = el("li");
    const a = el("a");
    a.href = href;
    const known = isSafeCount(count);
    if (known && count > 0) a.className = "hot";
    a.append(el("span", label), el("b", known ? nf.format(count) : "—"));
    a.setAttribute("aria-label", label + " : " + (known ? count : "indisponible"));
    li.append(a);
    list.append(li);
  }
}

function renderPlanning(now) {
  const t = todayKey(), end = addDays(t, 7);
  const rows = state.records
    .filter(r => inCenter(r) && !isCancelled(r) && !isDone(r, now))
    .map(r => ({ r, day: bookingKey(r), time: clean(r.bookingTime).slice(0, 5) || "—" }))
    .filter(x => x.day && x.day >= t && x.day <= end && (x.day > t || x.time === "—" || dueAt(x.r) === null || now < dueAt(x.r)))
    .sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  const list = $("planList");
  list.replaceChildren();
  if (!rows.length) { list.append(el("li", "Aucun rendez-vous prévu sur les 7 prochains jours.", "empty")); return; }
  for (const { r, day, time } of rows.slice(0, 12)) {
    const li = el("li");
    const when = el("time", dayLabel.format(new Date(day + "T12:00:00Z")) + " · " + time);
    when.dateTime = day;
    const what = el("div");
    const link = el("a", "DEAL " + (r.dealNumber || "—"));
    if (/^[A-Za-z0-9_-]{1,128}$/.test(r.id)) link.href = "/espace-collaborateur.html?dealId=" + encodeURIComponent(r.id) + "#recherche";
    what.append(link, document.createTextNode(" · " + ([r.glazing, r.vehicle, r.city].filter(Boolean).join(" · ") || "Dossier à préciser")));
    what.append(el("small", r.assignedPartnerLabel || (isAssigned(r) ? r.assignedPartnerKey : "Centre non attribué")));
    li.append(when, what);
    list.append(li);
  }
  if (rows.length > 12) list.append(el("li", "+ " + (rows.length - 12) + " autres rendez-vous", "empty"));
}

function renderChart(now) {
  const t = todayKey(), year = t.slice(0, 4), lastMonth = Number(t.slice(5, 7));
  const months = Array.from({ length: lastMonth }, () => ({ taken: 0, placed: 0, done: 0 }));
  for (const r of state.records.filter(inCenter)) {
    const rk = receivedKey(r);
    const received = rk.slice(0, 4) === year ? months[Number(rk.slice(5, 7)) - 1] : null;
    if (received) received.taken += r.units;
    const pk = placedKey(r, now), dk = doneKey(r, now);
    if (pk.slice(0, 4) === year && Number(pk.slice(5, 7)) <= lastMonth) months[Number(pk.slice(5, 7)) - 1].placed += r.units;
    if (dk.slice(0, 4) === year && Number(dk.slice(5, 7)) <= lastMonth) months[Number(dk.slice(5, 7)) - 1].done += r.units;
  }
  const max = Math.max(1, ...months.map(m => Math.max(m.taken, m.placed, m.done)));
  const chart = $("chart");
  chart.replaceChildren();
  months.forEach((m, i) => {
    const name = new Date(Date.UTC(+year, i, 15)).toLocaleString("fr-FR", { month: "long", timeZone: "UTC" });
    const msg = name + " " + year + " : " + nf.format(m.taken) + " pris, " + nf.format(m.placed) + " placés, " + nf.format(m.done) + " réalisés";
    const b = el("button", undefined, "m");
    b.type = "button";
    b.style.cssText = "all:unset;cursor:pointer;flex:1;min-width:46px;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:12px;color:var(--muted)";
    b.setAttribute("aria-label", msg);
    const bars = el("span", undefined, "bars");
    for (const k of ["taken", "placed", "done"]) {
      const i2 = el("i", undefined, "k-" + k);
      i2.style.height = (m[k] / max * 100) + "%";
      if (m[k]) i2.style.minHeight = "2px";
      bars.append(i2);
    }
    b.append(bars, el("span", new Date(Date.UTC(+year, i, 15)).toLocaleString("fr-FR", { month: "short", timeZone: "UTC" })));
    for (const ev of ["pointerenter", "focus", "click"]) b.addEventListener(ev, () => setText("chartDetail", msg + "."));
    chart.append(b);
  });
}

function renderCenters(scoped, now) {
  const q = norm($("centerSearch").value);
  const list = state.centers.filter(c => (!centerFilter() || c.key === centerFilter()) && (!q || norm(c.name + " " + c.city).includes(q)));
  const rows = list.map(c => {
    const mine = scoped.filter(r => partnerKey(r) === c.key);
    const assigned = mine.filter(isAssigned);
    const done = assigned.filter(r => isDone(r, now));
    const due = assigned.filter(r => isDueForRate(r, now));
    const o = state.optimization.get(c.key);
    return {
      c, assignedRows: assigned, doneRows: done, dueRows: due,
      assigned: units(assigned),
      accepted: units(assigned.filter(r => isAccepted(r, now))),
      acceptedRows: assigned.filter(r => isAccepted(r, now)),
      done: units(done),
      cancelledRows: mine.filter(isCancelled),
      cancelled: units(mine.filter(isCancelled)),
      failures: failuresFor(periodRange(), c.key).length,
      rate: (units(due) + failuresFor(periodRange(), c.key).length) ? units(done) / (units(due) + failuresFor(periodRange(), c.key).length) : -1,
      refused: o && Number.isFinite(Number(o.refusedInZone)) ? Number(o.refusedInZone) : -1,
      score: o && Number.isFinite(o.score) ? o.score : -1,
      name: c.name
    };
  });
  const { key, dir } = state.sort;
  rows.sort((a, b) => key === "name" ? a.name.localeCompare(b.name, "fr") * dir : ((a[key] - b[key]) * dir) || a.name.localeCompare(b.name, "fr"));
  const body = $("centerRows");
  body.replaceChildren();
  if (!rows.length) {
    const tr = el("tr"), td = el("td", "Aucun centre activé ne correspond.", "empty");
    td.colSpan = 8; tr.append(td); body.append(tr);
    return;
  }
  for (const x of rows) {
    const tr = el("tr");
    const name = el("td");
    const btn = el("button", x.c.name);
    btn.type = "button";
    btn.style.cssText = "all:unset;cursor:pointer;font-weight:800;text-decoration:underline";
    btn.title = "Filtrer la page sur ce centre";
    btn.addEventListener("click", () => { $("fCenter").value = x.c.key; render(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    name.append(btn);
    if (x.c.city) name.append(el("div", x.c.city, "note"));
    const rate = rateText(x.done, units(x.dueRows) + x.failures, x.dueRows.some(r => r.unknown) || !state.failuresOk);
    const rateCell = el("td", rate.word ? rate.text + " (" + rate.word + ")" : rate.text, "num " + rate.cls);
    tr.append(
      name,
      el("td", unitsLabel(x.assignedRows), "num"),
      el("td", unitsLabel(x.acceptedRows), "num"),
      el("td", unitsLabel(x.doneRows), "num"),
      el("td", unitsLabel(x.cancelledRows), "num"),
      rateCell,
      el("td", x.refused >= 0 ? nf.format(x.refused) : "—", "num"),
      el("td", x.score >= 0 ? x.score + " %" : "—", "num")
    );
    body.append(tr);
  }
}

function render() {
  if (!state.lastOk) return;
  const now = parisNow();
  const range = periodRange();
  $("fStartWrap").hidden = $("fEndWrap").hidden = $("fPeriod").value !== "custom";
  const scoped = range ? state.records.filter(r => inCenter(r) && receivedKey(r) >= range[0] && receivedKey(r) <= range[1]) : [];
  if (!range) {
    for (const id of ["kTaken", "kPlaced", "kDone", "kRevenue", "kRate", "kCancelled"]) setText(id, "—");
    for (const id of ["kTakenSub", "kPlacedSub", "kDoneSub", "kRevenueSub", "kRevenueCmp", "kCancelledSub", "kPeriodLabel"]) setText(id, "");
    setText("kRateSub", "Indiquez une date de début et une date de fin valides.");
  } else {
    renderKpis(scoped, now);
    renderProduction(now, range[0] === "0000-01-01" ? [state.records.map(receivedKey).filter(Boolean).sort()[0] || todayKey(), todayKey()] : range);
  }
  renderTodo(now, counters);
  renderPlanning(now);
  renderChart(now);
  renderCenters(scoped, now);
}

/* ---------- Encaissements ---------- */
async function loadFinance() {
  try {
    const d = await getJson(URLS.finance);
    const ok = ["dayCents", "weekCents", "monthCents", "totalCents"].every(k => isSafeCount(d?.[k]));
    if (!ok) throw Error("format");
    for (const [id, field, label] of [["Day", "dayCents", "hier"], ["Week", "weekCents", "sem. préc."], ["Month", "monthCents", "mois préc."]]) {
      setText("fin" + id, euro.format(d[field] / 100));
      const v = d.comparison?.mode === "same_local_elapsed" ? d.comparison.values?.[field] : null;
      const cmp = $("fin" + id + "Cmp");
      if (v && isSafeCount(v.currentCents) && isSafeCount(v.previousCents) && v.currentCents === d[field]) {
        const delta = v.currentCents - v.previousCents;
        cmp.textContent = (v.previousCents === 0 ? (delta > 0 ? "Nouveau" : "=") : pct.format(delta / v.previousCents)) + " vs " + label + " (à durée égale)";
        cmp.style.color = delta > 0 ? "var(--ok)" : delta < 0 ? "var(--bad)" : "";
      } else {
        cmp.textContent = "";
        cmp.style.color = "";
      }
    }
    const year = todayKey().slice(0, 4);
    setText("finYearLabel", "Chiffre d’affaires " + year + " (cumul)");
    setText("finYear", euro.format(d.totalCents / 100));
    const checked = Date.parse(d.checkedAt);
    setText("finTotal", (isSafeCount(d.baseCents) ? "Le cumul inclut l’historique vcita (" + euro.format(d.baseCents / 100) + ")" : "Cumul des encaissements suivis") +
      (Number.isFinite(checked) ? " · relevé du " + clock.format(new Date(checked)) : "") +
      (d.source === "stripe_snapshot" ? " · relevé de secours" : ""));
  } catch (e) {
    if (e.status === 401 || e.status === 403) return;
    setText("finTotal", "Encaissements momentanément indisponibles.");
  }
}

/* ---------- Compteurs « À faire » ---------- */
const counters = { alerts: null, insurance: null, documents: null };
async function loadCounters() {
  const [alerts, insurance, documents] = await Promise.allSettled([
    getJson(URLS.alerts, { raw: true }),
    getJson(URLS.insurance),
    getJson(URLS.documents)
  ]);
  counters.alerts = alerts.status === "fulfilled" && Array.isArray(alerts.value?.alerts)
    ? alerts.value.alerts.filter(a => a?.status !== "traite").length : null;
  counters.insurance = insurance.status === "fulfilled" ? Math.max(0, Number(insurance.value?.unread) || 0) : null;
  counters.documents = documents.status === "fulfilled" && isSafeCount(documents.value?.unread) ? documents.value.unread : null;
  const badge = $("dgInsuranceSidebarBadge");
  if (badge && isSafeCount(counters.insurance)) {
    badge.hidden = counters.insurance === 0;
    badge.textContent = counters.insurance + " nouveau" + (counters.insurance > 1 ? "x" : "");
  }
  if (state.lastOk) renderTodo(parisNow(), counters);
}

/* ---------- Cycle de chargement ---------- */
async function refresh() {
  if (state.busy) return;
  state.busy = true;
  $("v2Refresh").disabled = true;
  setText("v2Status", "Actualisation…");
  try {
    const info = await loadData();
    state.lastOk = new Date();
    renderCenterSelect();
    render();
    setText("v2Status", "Actualisé le " + clock.format(state.lastOk));
  } catch (e) {
    if (e.status === 401 || e.status === 403) { lock("Session expirée ou accès refusé. Reconnectez-vous."); return; }
    setText("v2Status", state.lastOk
      ? "Actualisation impossible (" + clean(e.message) + ") · données du " + clock.format(state.lastOk)
      : "Chargement impossible (" + clean(e.message) + "). Réessayez avec le bouton Actualiser.");
  } finally {
    state.busy = false;
    $("v2Refresh").disabled = false;
  }
}

function lock(reason) {
  $("v2Checking").hidden = true;
  $("v2Workspace").hidden = true;
  $("v2Locked").hidden = false;
  setText("v2LockedReason", reason);
}

async function start() {
  if (loadTokens()?.role !== "member") { lock("Connectez-vous d’abord à votre espace collaborateur."); return; }
  try {
    const r = await wixRequest("/members/v1/members/my", { method: "GET", query: { fieldSet: "FULL" } });
    if (r?.member?.id !== ADMIN_ID || r?.member?.status !== "APPROVED") throw Error("non habilité");
  } catch {
    lock("Accès réservé au compte administrateur DEALGLASS.");
    return;
  }
  $("v2Checking").hidden = true;
  $("v2Workspace").hidden = false;
  const t = todayKey();
  $("fStart").value = t.slice(0, 7) + "-01";
  $("fEnd").value = t;
  await Promise.all([refresh(), loadFinance(), loadCounters()]);
  setInterval(() => { if (!document.hidden) { void refresh(); void loadFinance(); } }, REFRESH_MS);
  setInterval(() => { if (!document.hidden) void loadCounters(); }, COUNTERS_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.lastOk && Date.now() - state.lastOk.getTime() > REFRESH_MS) { void refresh(); void loadFinance(); void loadCounters(); }
  });
}

/* ---------- Événements ---------- */
for (const id of ["fPeriod", "fStart", "fEnd", "fCenter"]) $(id).addEventListener("change", render);
$("centerSearch").addEventListener("input", () => { if (state.lastOk) renderCenters(currentScope(), parisNow()); });
$("v2Refresh").addEventListener("click", () => { void refresh(); void loadFinance(); void loadCounters(); });
document.querySelectorAll("th button[data-sort]").forEach(b => b.addEventListener("click", () => {
  const key = b.dataset.sort;
  state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : (key === "name" ? 1 : -1) };
  document.querySelectorAll("th").forEach(th => th.removeAttribute("aria-sort"));
  b.closest("th").setAttribute("aria-sort", state.sort.dir > 0 ? "ascending" : "descending");
  if (state.lastOk) renderCenters(currentScope(), parisNow());
}));
function currentScope() {
  const range = periodRange();
  return range ? state.records.filter(r => inCenter(r) && receivedKey(r) >= range[0] && receivedKey(r) <= range[1]) : [];
}

void start();