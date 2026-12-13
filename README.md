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

## Factures automatiques des recharges (`/api/stripe-factures`)

Webhook Stripe. Quand un centre recharge son solde par carte (bouton « Recharger mon solde » ou « Payer la différence par carte »),
Stripe appelle ce point d'entrée ; le service crée une facture Stripe « Achat de crédits DEAL », la marque payée
(paiement reçu par carte) et l'envoie par e-mail au centre. Les DEAL réglés ensuite avec le solde ne sont pas refacturés.

- Événements à cocher dans Stripe : `checkout.session.completed`, `checkout.session.async_payment_succeeded`.
- Adresse : `https://dealglass-tickets.vercel.app/api/stripe-factures`.
- Variables Vercel (Production) : `STRIPE_INVOICES_KEY` (clé restreinte : Factures = écriture, Clients = écriture),
  `STRIPE_INVOICES_WEBHOOK_SECRET` (secret de signature du webhook, `whsec_…`).
- Sans ces variables, le service répond 503 et ne fait rien. Les événements de test (livemode false) sont ignorés.
- Rejouable sans doublon (recherche de la facture par `metadata.dg_wallet_topup_id` + clés d'idempotence).

## Cartes enregistrées des centres (`/api/cartes`)

Appli Partner, rubrique « Mon solde » → « Mes cartes bancaires » (script `js/dg-partner-cards.js` du site Partner).
Le centre enregistre jusqu'à 3 cartes (variable `CARDS_MAX`) sur la page Stripe sécurisée (Checkout en mode « setup ») ;
au paiement par carte d'un DEAL, la page Stripe de l'ancien serveur les lui propose (même client Stripe, cartes marquées
`allow_redisplay = always`).

- Client Stripe du centre : table Wix `DGPartnerStripeCustomerLinks` (partnerKey → stripeCustomerId), la même que l'ancien
  serveur. Sans liaison, le client est créé et la liaison enregistrée.
- Même clé restreinte que les factures (`STRIPE_INVOICES_KEY`), qui doit aussi avoir **Checkout Sessions** et
  **PaymentMethods** en écriture.
- Les recharges (« Recharger mon solde », « Payer la différence ») ne proposent pas encore les cartes : l'ancien serveur
  crée ces paiements sans client Stripe (à reprendre avec la refonte du serveur de paiement).

## Véhicule et assurance avant acceptation (`/api/dossiers`)

`GET /api/dossiers?ids=…` (appli Partner) : immatriculation, modèle et assurance (véhicules 1 à 3) des DEAL attribués
au centre connecté, pour les afficher dans la proposition avant acceptation (l'ancien serveur ne les transmet pas).
Jamais le nom, le téléphone, l'e-mail ni l'adresse du client.

## Cessions de créance des centres (`/api/cessions`)

Reprise, pour chaque centre partenaire et à son nom, du dossier sinistre du site INTER GLASS (Otto Parbrizz) :
fiche (pré-remplie depuis un DEAL payé du centre, ou client du centre), 5 pièces justificatives (photo compressée ou PDF
de 12 Mo maximum, stockées en morceaux de 250 000 caractères), signature du client au doigt avec preuve
(horodatage serveur, IP, navigateur, empreinte SHA-256), liste des assurances du centre (nom + e-mail sinistres),
informations société du centre (cessionnaire : enseigne, société, adresse, téléphone, e-mail, SIREN, logo),
envoi marqué (date + e-mail de l'assurance). Le PDF (cession, synthèse, déclaration de sinistre, ordre de réparation,
notification, convention, pièces) est fabriqué dans le navigateur (`js/dg-partner-cessions.js` du site Partner).
Collections Wix privées (site France) : `DGCessionDossiers`, `DGCessionDocuments`, `DGCessionAssureurs`, `DGCessionCentres`.
Un centre ne voit jamais les dossiers, pièces, assurances ou informations d'un autre centre.
