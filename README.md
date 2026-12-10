# dealglass-tickets

Service de tickets DEALGLASS (clients finaux et centres partenaires). Séparé du serveur `dealglass-stripe-api` : il ne touche ni aux paiements, ni à la distribution des DEAL.

Cahier des charges : projet claude.ai DEALGALSS, `claude/tickets-cahier-des-charges.md`.

## Fonctionnement
- Un seul point d'entrée : `api/tickets.js` (voir l'en-tête du fichier pour les routes).
- Les règles (qui voit quoi, qui peut faire quoi, quand envoyer un e-mail) sont dans `lib/rules.js`, sans aucun appel réseau.
- L'appelant s'identifie avec son jeton de connexion Wix et l'en-tête `X-DG-Space` :
  - `team` : admin (`ADMIN_MEMBER_IDS`) et opérateurs (`OPERATOR_MEMBER_IDS` ou invitation collaborateur acceptée) du site DEALGLASS FRANCE ;
  - `partner` : compte de l'appli Partner relié à un centre actif (`DGPartnerDirectory.partnerMemberId`, sinon `DGVerifiedPartnerLinks` vérifié).
- Le rôle n'est jamais lu dans la requête.

## Variables d'environnement (Vercel)
| Nom | Rôle |
| --- | --- |
| `WIX_FRANCE_API_KEY` | Clé API Wix du site France (CMS, e-mails). Même valeur que dans le projet `dealglass-stripe-api`. **Secrète, saisie dans Vercel uniquement.** |
| `WIX_PARTNER_API_KEY` | Clé API Wix du site Partner (e-mails aux partenaires). Même valeur que dans `dealglass-stripe-api`. **Secrète.** |
| `ADMIN_MEMBER_IDS` | Identifiants membres admin, séparés par des virgules |
| `OPERATOR_MEMBER_IDS` | Identifiants membres opérateurs (facultatif) |
| `EMAIL_ENABLED` | `true` pour envoyer les e-mails (désactivé par défaut) |
| `EMAIL_SENDER_ADDRESS` | Adresse d'expéditeur vérifiée dans Wix (facultatif) |
| `ALLOWED_ORIGINS` | Origines autorisées (par défaut : dealglass.center et partner-dealglass.center) |

## Collections Wix à créer (site DEALGLASS FRANCE, droits « Admin » partout)
- `DGTickets` : number (NUMBER), type, category, priority, status, subject, dealId, dealNumber (NUMBER), partnerKey, partnerName, partnerContactId, createdByRole, createdByMemberId, createdByName, assigneeMemberId, assigneeName, createdAt, updatedAt, lastMessageAt, lastPublicMessageAt, resolvedAt, legacyEventId (TEXT sauf indication).
- `DGTicketMessages` : ticketId, authorRole, authorMemberId, authorName, body, visibility (`public` ou `internal`), kind (`message` ou `system`), createdAt (TEXT).

## Tests
```
npm test
```
Les tests utilisent une base Wix simulée en mémoire (`test/fake-wix.js`).

## À vérifier au premier essai réel
- Envoi d'e-mail à un partenaire depuis le site Partner avec son contactId.
- Identification d'un vrai compte partenaire (3 centres actifs ont aujourd'hui un compte relié).
