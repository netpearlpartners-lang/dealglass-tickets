/* Contenu des e-mails de suivi. Les notes internes ne sont jamais incluses. */
import { formatRef, publicDealNumber, STATUSES } from "./rules.js";

const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const para = s => esc(s).split(/\n{2,}/).map(p => "<p>" + p.replace(/\n/g, "<br>") + "</p>").join("");

export function buildEmail({ kind, ticket, recipient, messageBody, config }) {
  const ref = formatRef(ticket.number);
  const deal = publicDealNumber(ticket.dealNumber);
  const about = deal ? " (DEAL " + deal + ")" : "";
  const hello = recipient.name ? "Bonjour " + esc(recipient.name) + "," : "Bonjour,";
  const subjects = {
    opened: "Votre demande " + ref + " est enregistrée" + about,
    reply: "Nouvelle réponse à votre demande " + ref + about,
    waiting: "Votre demande " + ref + " attend votre retour" + about,
    resolved: "Votre demande " + ref + " est résolue" + about
  };
  const intros = {
    opened: "Nous avons bien enregistré votre demande « " + esc(ticket.subject) + " ». Son numéro de suivi est <strong>" + ref + "</strong>.",
    reply: "L’équipe DEALGLASS a répondu à votre demande « " + esc(ticket.subject) + " » :",
    waiting: "Nous avons besoin d’un retour de votre part pour avancer sur votre demande « " + esc(ticket.subject) + " ».",
    resolved: "Votre demande « " + esc(ticket.subject) + " » est maintenant résolue. Si ce n’est pas le cas, répondez simplement à ce message."
  };
  if (!subjects[kind]) throw Error("type_email_inconnu");
  const quote = messageBody ? '<blockquote style="margin:16px 0;padding:12px 16px;border-left:3px solid #7750f1;background:#f6f3ff">' + para(messageBody) + "</blockquote>" : "";
  const action = recipient.kind === "partner"
    ? '<p><a href="' + esc(config.partnerAppUrl + "?ticket=" + encodeURIComponent(ref)) + '">Voir la demande dans l’appli DEALGLASS PARTNER</a></p>'
    : config.senderEmail ? "<p>Pour nous répondre, répondez simplement à cet e-mail.</p>" : "";
  const html = [
    '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d1b22">',
    "<p>" + hello + "</p>",
    "<p>" + intros[kind] + "</p>",
    quote,
    kind !== "resolved" && kind !== "opened" ? "<p>Statut actuel : " + esc(STATUSES[ticket.status] || ticket.status) + ".</p>" : "",
    action,
    "<p>L’équipe DEALGLASS</p>",
    "</div>"
  ].join("");
  return { subject: subjects[kind], html };
}
