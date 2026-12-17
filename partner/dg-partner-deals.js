
import {subscribeMember,getMemberState} from "./wix/member-store.js";
import {accessToken} from "./wix/client.js";
const BASE="https://dealglass-stripe-api.vercel.app/api";
const $=id=>document.getElementById(id);
function dgPartnerPublicNumber(deal){
 // The server supplies the public number. Never transform it a second time.
 const n=Number(deal?.publicNumber);
 if(Number.isSafeInteger(n)&&n>=20001&&(n<=20020||(n>=20029&&(n-20020)%9===0)))return n;
 const match=String(deal?.reference||'').match(/^DEAL\s+(2\d{4,8})$/i);
 const ref=match?Number(match[1]):null;
 return Number.isSafeInteger(ref)&&ref>=20001&&(ref<=20020||(ref>=20029&&(ref-20020)%9===0))?ref:null;
}

const text=v=>String(v??"").trim();
// Lien de notification : numéro public uniquement, jamais un ID client ni une donnée privée.
let dgRequestedPublicDealNumber=(()=>{
 try{
  const raw=new URLSearchParams(window.location.search).get("deal")||"";
  return /^2\d{4,8}$/.test(raw)&&Number.isSafeInteger(Number(raw))?Number(raw):null;
 }catch{return null;}
})();
if(dgRequestedPublicDealNumber!==null){
 const loginLink=document.querySelector('#locked a[href^="/login.html"]');
 if(loginLink)loginLink.href="/login.html?returnTo="+encodeURIComponent("/mon-centre.html?deal="+dgRequestedPublicDealNumber);
}
function dgOpenDealFromNotification(deals){
 if(dgRequestedPublicDealNumber===null)return;
 const requested=dgRequestedPublicDealNumber;
 const match=(Array.isArray(deals)?deals:[]).find(d=>dgPartnerPublicNumber(d)===requested);
 if(!match){
  dgRequestedPublicDealNumber=null;
  message("Ce DEAL n'est pas disponible dans votre espace partenaire. Vérifiez votre accès ou contactez DEALGLASS.");
  return;
 }
 dgRequestedPublicDealNumber=null;
 const view=match.status==="assigned"?"pending":"all";
 if(currentView!==view)document.querySelector('[data-partner-view="'+view+'"]')?.click();
 const focus=()=>{
  const card=[...document.querySelectorAll("#dealsList .dg-offer-card")].find(c=>c.dataset.dealId===String(match.id));
  if(!card)return;
  card.classList.add("dg-direct-deal-highlight");
  card.setAttribute("tabindex","-1");
  card.focus({preventScroll:true});
  card.scrollIntoView({behavior:"smooth",block:"center"});
  message("🎉 Votre DEAL n° "+requested+" est ouvert ci-dessous.");
 };
 requestAnimationFrame(()=>requestAnimationFrame(focus));
}

// Cohérence tarifaire du compte OTTO : le prix centre est remisé avant le lot.
// Le navigateur ne peut jamais valider un paiement, seul le serveur le fait.
function dgOttoProtectedPrice(deal,insurance,serverQuote){
 const memberId=String(getMemberState()?.member?.id||"");
 const key=String(deal?.partnerKey||deal?.assignedPartnerKey||"");
 if(memberId!=="3fd5029d-93f7-47b1-8550-030ee8aa205e"&&
    key!=="manual-825fe54c-6c79-4cf5-8eb4-0e9d330b7cb4")return null;
 const partnerDealNumber=dgPartnerPublicNumber(deal);if(partnerDealNumber===null||partnerDealNumber<20029)return null;
 const glass=String(deal.glazing||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 const catalog=/pare.?brise/.test(glass)?18900:/vitre.*laterale/.test(glass)?7500:
  /lunette.*arriere/.test(glass)?18900:/toit.*panoramique/.test(glass)?20000:
  /camping|poids.?lourd/.test(glass)?20000:0;
 if(!catalog)return {blocked:true,detail:"Type de vitrage à confirmer par DEALGLASS."};
 const centerDiscount=/pare.?brise/.test(glass)?3900:/vitre.*laterale/.test(glass)?1000:0;
 const centerBase=catalog-centerDiscount,lot=serverQuote?.flexibleBundle||null;
 const lotIsValid=!lot||(lot.reference==="BONUS-LOT15-OTTO-PARBRIZZ-1800EUR-20261119"&&
   Number(lot.quantity)===15&&Number(lot.discountBps)===2000&&Number(lot.remaining)>=1);
 const lotDiscount=lot?Math.round(centerBase*.20):0;
 const insuranceCents=insurance?3900:0;
 const blocked=serverQuote?(!lotIsValid||
   serverQuote.baseCents!==catalog||
   serverQuote.centerDiscountCents!==centerDiscount||
   serverQuote.centerBaseCents!==centerBase||
   serverQuote.bundleDiscountCents!==lotDiscount||
   serverQuote.insuranceCents!==insuranceCents):false;
 return {catalog,centerDiscount,centerBase,lotDiscount,insuranceCents,lotIsValid,
  blocked,remaining:lot?.remaining??0,totalCents:centerBase-lotDiscount+insuranceCents};
}
let started=false,logged=false,busy=false,currentView="pending",lastDeals=[],lastPaymentsEnabled=false,dgCenterOrigin="";

const DG_PARTNER_DOC_UNREAD=BASE+"/address-suggest?dgPartnerDocumentUnread=1";
let dgDocCounts=new Map(),dgDocsBusy=false,dgDocsEpoch=0;
function dgDocBadge(badge,count){badge.hidden=!(Number.isSafeInteger(count)&&count>0);badge.textContent=badge.hidden?"":count+" nouveau"+(count>1?"x":"");badge.setAttribute("aria-label",badge.hidden?"":count+" document"+(count>1?"s":"")+" client"+(count>1?"s":"")+" à consulter");}
function dgShowDocCounts(){
 const total=[...dgDocCounts.values()].reduce((s,n)=>s+n,0);
 document.querySelectorAll("[data-dg-doc-total]").forEach(b=>dgDocBadge(b,total));
 document.querySelectorAll("[data-dg-doc-deal]").forEach(b=>dgDocBadge(b,dgDocCounts.get(b.dataset.dgDocDeal)||0));
}
function dgDocEligible(d){return d&&d.id&&(d.paymentStatus==="paid"||d.walletPaymentStatus==="paid"||d.status==="paid"||d.status==="realized")&&!["cancelled","canceled","refused","rejected","declined"].includes(String(d.status||"").toLowerCase());}
async function dgRefreshDocCounts(rows){
 if(!logged||dgDocsBusy)return;dgDocsBusy=true;
 const epoch=++dgDocsEpoch,owner=getMemberState()?.member?.id;
 try{
  const token=await accessToken();if(!token||!owner)throw Error("Connexion requise");
  const source=Array.isArray(rows)?rows:(await api("/health?dealList=1")).deals;
  if(!Array.isArray(source))throw Error("DEAL indisponibles");
  const ids=[...new Set(source.filter(dgDocEligible).map(d=>String(d.id)))];
  const next=new Map();
  for(let i=0;i<ids.length;i+=5){
   await Promise.all(ids.slice(i,i+5).map(async id=>{
    try{const response=await fetch(DG_PARTNER_DOC_UNREAD+"&dealId="+encodeURIComponent(id),{cache:"no-store",headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(25000)});const d=await response.json();if(response.ok&&d.ok&&Number.isSafeInteger(d.unread)&&d.unread>=0)next.set(id,d.unread);}catch(e){}
   }));
  }
  if(epoch!==dgDocsEpoch||owner!==getMemberState()?.member?.id)return;
  dgDocCounts=next;dgShowDocCounts();
 }catch(e){if(epoch===dgDocsEpoch){dgDocCounts.clear();dgShowDocCounts();}}
 finally{dgDocsBusy=false;}
}
async function dgAckPartnerDocument(dealId,documentId,token){
 try{
  const r=await fetch(DG_PARTNER_DOC_UNREAD,{method:"POST",cache:"no-store",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action:"ack",dealId,documentId})});
  const d=await r.json();if(!r.ok||!d.ok||!Number.isSafeInteger(d.unread)||d.unread<0)throw Error("Consultation non confirmée");
  ++dgDocsEpoch;dgDocCounts.set(String(dealId),d.unread);dgShowDocCounts();
 }catch(e){message("Document ouvert ; décompte de consultation non confirmé.");}
}

function element(tag,value,className){
 const e=document.createElement(tag);
 if(value!==undefined)e.textContent=String(value);
 if(className)e.className=className;
 return e;
}
function message(t){$("dealsStatus").textContent=t;}

// DEAL CENTER — confirmations visuelles : uniquement après réponse positive du serveur.
const DG_CHECKOUT_PENDING="dg_partner_checkout_pending_v1";
function dgDealSuccess(kind,reference){
 if(kind==="paid"){
  try{
   const key="dg_paid_celebrated_v1_"+String(reference).replace(/[^a-zA-Z0-9_-]/g,"_");
   if(window.localStorage.getItem(key)==="1")return;
   window.localStorage.setItem(key,"1");
  }catch{}
 }
 const old=document.getElementById("dgDealSuccess");
 if(old)old.remove();
 const accepted=kind==="accepted";
 const title=accepted?"🎉 Bravo, DEAL accepté !":"✨ Félicitations, paiement confirmé !";
 const line=accepted?
   "Belle opportunité ! "+reference+" est maintenant dans « Tous mes DEAL ». Le client sera accessible après règlement.":
   reference+" est réglé. Vous pouvez consulter le dossier client et préparer l’intervention. Excellent travail !";
 const box=element("div",undefined,"dg-success-pop "+(accepted?"dg-success-accept":"dg-success-paid"));
 box.id="dgDealSuccess";box.setAttribute("role","status");box.setAttribute("aria-live","polite");
 const star=element("div",accepted?"🎉":"🏆","dg-success-emoji");
 const body=element("div",undefined,"dg-success-copy");
 body.append(element("strong",title),element("p",line));
 const close=element("button","✕","dg-success-close");
 close.type="button";close.setAttribute("aria-label","Fermer le message de félicitations");
 close.addEventListener("click",()=>box.remove());
 box.append(star,body,close);
 document.body.append(box);
 if(typeof window.dgConfetti==="function")window.dgConfetti("");
 if(typeof window.setTimeout==="function")window.setTimeout(()=>{if(box.isConnected)box.remove();},8500);
}
function dgRememberCheckout(deal){
 try{window.sessionStorage.setItem(DG_CHECKOUT_PENDING,JSON.stringify({
  id:String(deal.id),reference:String(deal.reference),at:Date.now()
 }));}catch{}
}
function dgClearCheckout(){try{window.sessionStorage.removeItem(DG_CHECKOUT_PENDING);}catch{}}
function dgReadCheckout(){
 try{
  const raw=window.sessionStorage.getItem(DG_CHECKOUT_PENDING);
  if(!raw)return null;
  const data=JSON.parse(raw);
  if(!data?.id||!data.at||Date.now()-data.at>2*60*60*1000){dgClearCheckout();return null;}
  return data;
 }catch{dgClearCheckout();return null;}
}
let dgPaymentCheckBusy=false,dgPaymentCheckAttempts=0;
async function dgCheckReturnedPayment(){
 if(dgPaymentCheckBusy||!logged)return;
 const marker=dgReadCheckout();
 if(!marker)return;
 if(!lastDeals.some(d=>String(d.id)===marker.id))return;
 dgPaymentCheckBusy=true;
 try{
  const result=await api("/payment-status?dealId="+encodeURIComponent(marker.id));
  if(result?.paid===true){
   dgClearCheckout();
   dgPaymentCheckAttempts=0;
   dgDealSuccess("paid",marker.reference||"Votre DEAL");
   if(currentView==="pending"){
    document.querySelector('[data-partner-view="all"]')?.click();
   }
   return;
  }
  // En cas de retour Stripe avant synchronisation du webhook, réessayez brièvement.
  if(dgPaymentCheckAttempts++<4){
   window.setTimeout(()=>{void dgCheckReturnedPayment();},2500);
  }
 }catch{
  // Aucune félicitation tant que la preuve de paiement n'est pas disponible.
 }finally{dgPaymentCheckBusy=false;}
}

async function api(path,options={}){
 const token=await accessToken();
 if(!token)throw Error("session_absente");
 const r=await fetch(BASE+path,{
  method:options.method||"GET",cache:"no-store",credentials:"omit",
  headers:{Authorization:"Bearer "+token,...(options.body?{"Content-Type":"application/json"}:{})},
  body:options.body?JSON.stringify(options.body):undefined
 });
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(data.error||"erreur_"+r.status);
 return data;
}
function formatDate(d){
 if(!d)return"";
 const v=typeof d==="object"&&d.$date?d.$date:d;
 const date=new Date(v);return Number.isFinite(date.valueOf())?date.toLocaleDateString("fr-FR"):"";
}
function openStripeURL(raw,deal){
 try{
  const url=new URL(raw);
  if(url.protocol!=="https:"||!(url.hostname==="checkout.stripe.com"||url.hostname.endsWith(".checkout.stripe.com")))throw Error();
  if(deal?.id)dgRememberCheckout(deal);window.location.assign(url.href);
 }catch{message("Adresse de paiement invalide. Contactez DEALGLASS.")}
}
let dgPrivateDetailSequence=0;
function dgHidePrivateDetails(){dgPrivateDetailSequence++;const panel=$("dealCustomerDetails");panel.hidden=true;panel.replaceChildren();}
async function showPaidDetails(dealId,method="stripe"){
 dgHidePrivateDetails();const sequence=dgPrivateDetailSequence;
 const panel=$("dealCustomerDetails");
 const result=method==="wallet"?await (async()=>{const d=await api("/health?walletPayment=details&dealId="+encodeURIComponent(dealId));return [{paid:d.paid===true},{paid:d.paid===true,customer:d.customer||{}}];})():await Promise.all([
  api("/payment-status?dealId="+encodeURIComponent(dealId)),
  api("/deal?dealId="+encodeURIComponent(dealId))
 ]);
 if(sequence!==dgPrivateDetailSequence)return false;
 const payment=result[0],details=result[1];
 if(payment.paid!==true||details.paid!==true||(method!=="wallet"&&String(details.dealId||"")!==String(dealId))){message("Paiement de ce DEAL non confirmé. Coordonnées protégées.");return false;}
 const record=lastDeals.find(x=>String(x.id)===String(dealId));
 if(!record||!["paid","accepted"].includes(String(record.status)))return false;
 const heading=element("h2","Dossier client · DEAL "+(dgPartnerPublicNumber(record)||""));panel.append(heading);
 const fields=[
  ["Nom",[details.customer?.firstName,details.customer?.lastName].filter(Boolean).join(" ")],
  ["Téléphone",details.customer?.phone],
  ["E-mail",details.customer?.email],
  ["Adresse",[details.customer?.address,details.customer?.postalCode,details.customer?.city].filter(Boolean).join(", ")],
  ["Véhicule",details.customer?.vehicle],
  ["Immatriculation",details.customer?.plate],
  ["Vitrage",details.customer?.glazing],
  ["Date du RDV",formatDate(details.customer?.bookingDate)],
  ["Heure du RDV",details.customer?.bookingTime],
  ["Assurance",details.customer?.insurance],
  ["Immatriculation 2",record.plate2],["Modèle 2",record.vehicle2],["Assurance 2",record.insurance2],
  ["Immatriculation 3",record.plate3],["Modèle 3",record.vehicle3],["Assurance 3",record.insurance3]
 ];
 for(const [label,value] of fields){
  if(!text(value))continue;
  const row=element("div",undefined,"value");
  row.append(element("small",label),element("b",text(value)));
  panel.append(row);
 }
 // Actions autorisées uniquement après confirmation du paiement sur les deux services.
 const clientActions=element("div",undefined,"dg-client-paid-actions");
 if(window.dgCessionsEnabled===true){const cession=element("button","📝 Cession de créance","dg-client-call-btn");cession.type="button";cession.title="Préparer, faire signer et envoyer la cession de créance";cession.addEventListener("click",()=>window.dispatchEvent(new CustomEvent("dg-cession-from-deal",{detail:{dealId}})));clientActions.append(cession);const photos=element("button","📸 Photos avant / pendant / après","dg-client-call-btn");photos.type="button";photos.title="Prendre les photos de l’intervention : elles sont gardées dans le dossier de cession de créance";photos.addEventListener("click",()=>window.dispatchEvent(new CustomEvent("dg-cession-photos-from-deal",{detail:{dealId}})));clientActions.append(photos);}
 const clientPhone=text(details.customer?.phone);
 const dialPhone=clientPhone.replace(/[^0-9+]/g,"");
 if(/^\+?[0-9]{8,15}$/.test(dialPhone)){
  const call=element("a","📞 Appeler le client","dg-client-call-btn");
  call.href="tel:"+dialPhone;
  call.setAttribute("aria-label","Appeler le client au "+clientPhone);
  call.title="Ouvrir le téléphone";
  clientActions.append(call);
 }else{
  clientActions.append(element("span","📞 Numéro absent ou invalide · contactez DEALGLASS","dg-client-call-unavailable"));
 }
 
 const dgDocsButton=element("button","📄 Consulter les documents du client","dg-client-call-btn");
 dgDocsButton.type="button";
 const documentBadge=element("span",undefined,"dg-partner-doc-unread");documentBadge.dataset.dgDocDeal=String(dealId);dgDocBadge(documentBadge,dgDocCounts.get(String(dealId))||0);dgDocsButton.append(documentBadge);
 dgDocsButton.addEventListener("click",async()=>{
  dgDocsButton.disabled=true;
  let list=panel.querySelector(".dg-client-documents-list");
  if(!list){list=element("div",undefined,"dg-client-documents-list");panel.append(list);}
  list.replaceChildren(element("p","Vérification de vos droits sur ce DEAL…"));
  try{
   const token=await accessToken();
   if(!token)throw Error("Connectez-vous à votre espace partenaire.");
   const endpoint="https://dealglass-stripe-api.vercel.app/api/address-suggest?dgClientDocuments=1";
   const response=await fetch(endpoint+"&role=partner&dealId="+encodeURIComponent(dealId),{cache:"no-store",headers:{Authorization:"Bearer "+token}});
   const result=await response.json().catch(()=>({}));
   if(!response.ok||!result.ok)throw Error(result.error||"Accès non autorisé.");
   list.replaceChildren();
   if(!result.documents?.length){list.append(element("p","Le client n'a pas encore transmis de justificatifs."));return;}
   const labels={carte_grise:"Carte grise",memo_assurance:"Mémo assurance",contrat_assurance:"Contrat d'assurance",ancienne_carte_verte:"Ancienne carte verte"};
   for(const doc of result.documents){
    const row=element("div",undefined,"value");
    row.append(element("strong",labels[doc.type]||doc.type),element("small",doc.fileName||"Document"));
    const get=element("button","⬇ Télécharger","btn alt");
    get.type="button";
    get.addEventListener("click",async()=>{
     get.disabled=true;
     try{
      const session=await accessToken();
      const reply=await fetch(endpoint,{method:"POST",headers:{Authorization:"Bearer "+session,"Content-Type":"application/json"},body:JSON.stringify({action:"download",role:"partner",dealId,documentId:doc.id})});
      const data=await reply.json().catch(()=>({}));
      if(!reply.ok||!data.url)throw Error(data.error||"Lien indisponible");
      window.open(data.url,"_blank","noopener,noreferrer");
      await dgAckPartnerDocument(dealId,doc.id,session);
     }catch(error){message("Document indisponible : "+error.message);}finally{get.disabled=false;}
    });
    row.append(get);
    list.append(row);
   }
  }catch(error){list.replaceChildren(element("p","Consultation indisponible : "+error.message));}
  finally{dgDocsButton.disabled=false;}
 });
 clientActions.append(dgDocsButton);
 panel.append(clientActions);
 if(payment.invoiceUrl){
  try{
   const url=new URL(payment.invoiceUrl);
   if(url.protocol==="https:"&&(url.hostname==="stripe.com"||url.hostname.endsWith(".stripe.com"))){
    const a=element("a","Voir la facture Stripe","btn alt");
    a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";panel.append(a);
   }
  }catch{}
 }
 panel.hidden=false;
 panel.scrollIntoView({behavior:"smooth",block:"nearest"});
 return true;
}

/* Affichage cohérent avec la règle métier : attribution + acceptation + RDV passé de 60 min.
   Conserve le statut technique accepted/paid pour ne pas perdre l'accès au dossier. */
function dgPartnerRealized(deal){
 const status=text(deal?.status).toLowerCase();
 if(["cancelled","canceled","refused","rejected","declined","lost"].includes(status)||text(deal?.walletPaymentStatus).toLowerCase()==="refunded")return false;
 // Une réalisation datée et validée manuellement reste prioritaire.
 if(deal?.realizedAt)return true;
 // Pour la réalisation automatique : acceptation ET paiement confirmé, jamais une simple acceptation.
 if(status!=="paid"||(deal?.walletPaymentStatus&&text(deal.walletPaymentStatus).toLowerCase()!=="paid")||
    deal?.appointmentConfirmed===false||deal?.realizationHold===true||
    text(deal?.reportStatus).toLowerCase()==="reported"||!!deal?.rescheduledAt)return false;
 const raw=deal?.bookingDate;
 const day=(typeof raw==="object"&&raw?.$date?raw.$date:text(raw)).slice(0,10);
 const clock=text(deal?.bookingTime);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^\d{2}:\d{2}$/.test(clock))return false;
 const [year,month,date]=day.split("-").map(Number);
 const [hour,minute]=clock.split(":").map(Number);
 if(month<1||month>12||date<1||date>31||hour>23||minute>59)return false;
 const wall=Date.UTC(year,month-1,date,hour,minute);
 const fmt=new Intl.DateTimeFormat("en-GB",{
  timeZone:"Europe/Paris",hourCycle:"h23",year:"numeric",month:"2-digit",
  day:"2-digit",hour:"2-digit",minute:"2-digit"
 });
 const parts=instant=>Object.fromEntries(fmt.formatToParts(new Date(instant)).map(p=>[p.type,p.value]));
 const offset=instant=>{
  const p=parts(instant);
  return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute)-instant;
 };
 let instant=wall-offset(wall);
 instant=wall-offset(instant);
 const check=parts(instant);
 if(+check.year!==year||+check.month!==month||+check.day!==date||
  +check.hour!==hour||+check.minute!==minute)return false;
 return Date.now()>=instant+120*60000;
}
// Volumes affichés uniquement : ne modifie ni l'attribution, ni le paiement, ni l'identifiant du RDV.
function dgPartnerGlazingVolume(raw){
 const glazing=String(raw??"").trim();
 if(!glazing||/renseigner|préciser|preciser|à confirmer|a confirmer|non connu/i.test(glazing))return {units:1,unknown:true};
 const parts=glazing.split(/\s*\+\s*|\s*;\s*/).map(s=>s.trim()).filter(Boolean);
 return {units:Math.max(1,parts.length),unknown:false};
}
function dgPartnerVolumeLabel(items){
 const units=items.reduce((sum,d)=>sum+dgPartnerGlazingVolume(d.glazing).units,0);
 return (items.some(d=>dgPartnerGlazingVolume(d.glazing).unknown)?"≥ ":"")+new Intl.NumberFormat("fr-FR").format(units);
}
function dgRenderPartnerVolumes(deals){
 const rows=Array.isArray(deals)?deals:[];
 const accepted=rows.filter(d=>["accepted","paid"].includes(text(d.status).toLowerCase())||!!d.realizedAt||dgPartnerRealized(d));
 const realized=rows.filter(d=>dgPartnerRealized(d));
 $("dgPartnerTotalVolumes").textContent=dgPartnerVolumeLabel(rows);
 $("dgPartnerAcceptedVolumes").textContent=dgPartnerVolumeLabel(accepted);
 $("dgPartnerRealizedVolumes").textContent=dgPartnerVolumeLabel(realized);
 $("dgPartnerAppointments").textContent=String(rows.length);
 const pending=rows.filter(d=>dgPartnerGlazingVolume(d.glazing).unknown).length;
 $("dgPartnerVolumeHelp").textContent="Un vitrage compte pour un DEAL. "+
   rows.length+" RDV représentent "+dgPartnerVolumeLabel(rows)+" DEAL."+
   (pending?" "+pending+" dossier(s) sans vitrage précisé : affichage d'un minimum (≥), à compléter.":"")+
   " Aucun montant de paiement n'est modifié.";
}

/* Prix standard de présentation uniquement : les remises et la facturation finale restent côté serveur. */
function dgBaseAmount(raw){
 const value=text(raw).toLowerCase();
 if(!value||/renseigner|préciser|preciser|confirmer|inconnu/.test(value)||/[+;]/.test(value))return null;
 if(/pare.brise/.test(value))return 189;
 if(/lunette arrière|lunette arriere/.test(value))return 189;
 if(/vitre latérale|vitre laterale|custode/.test(value))return 75; /* tarifs serveur (17/12/2026) : lunette 189 €, latérale/custode 75 € */
 if(/toit panoramique|camping.car|poids lourd/.test(value))return 200;
 return null;
}
function dgOfferLabel(raw){
 const v=text(raw).toLowerCase();
 const labels={franchise:"Franchise offerte",carburant:"Bon carburant",essuie_glaces:"Essuie-glaces",bonus150:"Bonus 150 €",bonus200:"Bonus 200 €"};
 return labels[v]||text(raw);
}
function dgVehicleLabel(value){
 const raw=text(value);
 if(!raw||/à préciser|a preciser|renseigner|non renseign|après réception|apres reception|inconnu/i.test(raw))return "";
 return raw;
}
function dgPlateLabel(value){
 const plate=text(value).toUpperCase().replace(/\s+/g,"").replace(/-/g,"");
 return /^[A-Z]{2}[0-9]{3}[A-Z]{2}$/.test(plate)?plate.replace(/^([A-Z]{2})([0-9]{3})([A-Z]{2})$/,"$1-$2-$3"):text(value).toUpperCase();
}
function dgTimeLabel(value){
 const raw=text(value);
 const m=raw.match(/^([0-2]?\d):([0-5]\d)$/);
 return m?(Number(m[1])+" h"+(m[2]==="00"?"":m[2])):raw;
}
function dgOfferField(label,value,modifier=""){
 const field=element("div",undefined,"dg-offer-field"+(modifier?" "+modifier:""));
 field.append(element("dt",label),element("dd",value));
 return field;
}
function dgOfferBlock(title,fields,modifier=""){
 const section=element("section",undefined,"dg-offer-block"+(modifier?" "+modifier:""));
 section.append(element("h4",title));
 const definition=document.createElement("dl");
 for(const field of fields){if(field)definition.append(field);}
 section.append(definition);
 return section;
}
function dgNoContactDetails(d){
 const wrap=element("div",undefined,"dg-deal-proposal");
 const city=text(d.city),postal=text(d.postalCode),country=text(d.country);
 const area=[postal,city].filter(Boolean).join(" ")||"Secteur à confirmer";
 const glazing=text(d.glazing);
 const glazingState=dgPartnerGlazingVolume(glazing);
 const missingGlazing=glazingState.unknown;
 const glazingLabel=missingGlazing?"Type de vitrage à préciser":glazing;
 const vehicle=dgVehicleLabel(d.vehicle);
 const plate=dgPlateLabel(d.plate);
 const insurer=text(d.insurance);
 const genericInsurance=/^(direct assurance|assurance directe|assurance|non renseigné|à préciser)$/i.test(insurer);
 const date=formatDate(d.bookingDate);
 const time=dgTimeLabel(d.bookingTime);
 const weekday=text(d.requestedWeekday);
 const dateSummary=date?(date+(time?" · "+time:"")):(weekday||time)?[weekday,time].filter(Boolean).join(" · "):"À confirmer";
 const standard=dgBaseAmount(glazing);
 const singleKnown=!missingGlazing&&glazingState.units===1;
 const hero=element("div",undefined,"dg-proposal-head");
 const icon=element("div","✦","dg-proposal-mark");
 const copy=element("div",undefined,"dg-proposal-head-copy");
 copy.append(element("div","PROPOSITION ATTRIBUÉE À VOTRE CENTRE","dg-proposal-overline"));
 copy.append(element("h3",city?"Intervention vitrage à "+city:"Intervention vitrage automobile"));
 copy.append(element("p","Les informations disponibles pour décider de la prise en charge.","dg-proposal-subtitle"));
 hero.append(icon,copy);wrap.append(hero);
 const highlights=element("div",undefined,"dg-proposal-highlights");
 function highlight(label,value,detail,style=""){
  const item=element("div",undefined,"dg-proposal-highlight"+(style?" "+style:""));
  item.append(element("span",label),element("strong",value));
  if(detail)item.append(element("small",detail));
  return item;
 }
 highlights.append(
  highlight("SECTEUR",area,country||"Zone d’intervention"),
  highlight("VITRAGE",missingGlazing?"À préciser":glazing,missingGlazing?"Type exact non transmis":glazingState.units+" vitrage"+(glazingState.units>1?"s":"")+" annoncé"+(glazingState.units>1?"s":""),missingGlazing?"dg-highlight-pending":""),
  highlight(date?"RENDEZ-VOUS":"CRÉNEAU SOUHAITÉ",dateSummary,date?"Date fournie":"Date exacte non communiquée",date?"":"dg-highlight-pending")
 );
 wrap.append(highlights);
 const sections=element("div",undefined,"dg-offer-sections");
 const vehicleFields=[
  dgOfferField("Immatriculation",plate||"Non transmise",plate?"dg-offer-emphasis":"dg-offer-muted"),
  dgOfferField("Modèle",vehicle||"À identifier",vehicle?"":"dg-offer-muted")
 ];
 for(const n of [2,3])if(d["plate"+n]||d["vehicle"+n]){vehicleFields.push(dgOfferField("Immatriculation · véhicule "+n,dgPlateLabel(d["plate"+n])||"Non renseignée"));vehicleFields.push(dgOfferField("Modèle · véhicule "+n,dgVehicleLabel(d["vehicle"+n])||"Non renseigné"));}
 sections.append(dgOfferBlock("Les véhicules",vehicleFields));
 const insuranceFields=[
  dgOfferField(genericInsurance?"Modalité déclarée":"Assureur",insurer||"À préciser",genericInsurance?"dg-offer-muted":""),
  dgOfferField("Vitrage demandé",glazingLabel,missingGlazing?"dg-offer-muted":"")
 ];
 for(const n of [2,3])if(d["insurance"+n])insuranceFields.push(dgOfferField("Assurance · véhicule "+n,text(d["insurance"+n])));
 sections.append(dgOfferBlock("La demande",insuranceFields));
 const appointmentFields=[
  dgOfferField(date?"Date du rendez-vous":"Jour souhaité",date||weekday||"À confirmer",date||weekday?"":"dg-offer-muted"),
  dgOfferField("Heure souhaitée",time||"À confirmer",time?"":"dg-offer-muted"),
  dgOfferField("Confirmation",d.appointmentConfirmed===true?"Confirmé":d.appointmentConfirmed===false?"Non confirmé":"À confirmer",d.appointmentConfirmed===true?"dg-offer-confirmed":"dg-offer-muted")
 ];
 sections.append(dgOfferBlock("Le rendez-vous",appointmentFields));
 wrap.append(sections);
 const routing=element("div",undefined,"dg-deal-routing");
 const destination=[postal,city,country].filter(Boolean).join(" ");
 if(destination){
  const icon=element("span","🚗","dg-route-icon");
  const desc=element("div",undefined,"dg-route-description");
  desc.append(element("strong","Trajet vers le secteur du rendez-vous"));
  desc.append(element("span","Consultez la distance, la durée du trajet et le trafic sur Google Maps."));
  const link=element("a","Voir le trajet et le temps de route ↗","dg-route-button");
  const params=new URLSearchParams({api:"1",destination,travelmode:"driving"});
  if(dgCenterOrigin)params.set("origin",dgCenterOrigin);
  link.href="https://www.google.com/maps/dir/?"+params.toString();
  link.target="_blank";link.rel="noopener noreferrer";
  link.setAttribute("aria-label","Ouvrir Google Maps pour calculer le trajet vers "+[postal,city].filter(Boolean).join(" "));
  routing.append(icon,desc,link);
  routing.append(element("small",dgCenterOrigin?"Départ : adresse professionnelle de votre centre · Arrivée : secteur du client (adresse précise après paiement).":"Départ : position à renseigner dans Maps · Arrivée : secteur du client (adresse précise après paiement).","dg-route-disclaimer"));
  wrap.append(routing);
 }
 const notes=element("section",undefined,"dg-offer-notes");
 notes.append(element("h4","📝 Précisions du dossier"));
 const noteText=text(d.notes);
 notes.append(element("p",noteText||"Aucune note complémentaire transmise."));
 wrap.append(notes);
 const bottom=element("div",undefined,"dg-proposal-bottom");
 const payment=element("div",undefined,"dg-proposal-price");
 payment.append(element("span","TARIF STANDARD DU DEAL"));
 payment.append(element("strong",singleKnown&&standard!==null?standard.toLocaleString("fr-FR")+" €":"À déterminer"));
 payment.append(element("small",singleKnown&&standard!==null?"Avant remise éventuelle · montant définitif établi au paiement":"Le vitrage exact doit être confirmé pour déterminer le tarif."));
 bottom.append(payment);
 if(!date||missingGlazing){
  const note=element("div",undefined,"dg-proposal-clarify");
  note.append(element("strong","À compléter avant l’intervention"));
  note.append(element("span",
   [
    missingGlazing?"Type exact de vitrage":"",
    !date?"Date définitive du rendez-vous":""
   ].filter(Boolean).join(" · ")));
  bottom.append(note);
 }else if(d.appointmentConfirmed===true){
  const note=element("div",undefined,"dg-proposal-positive");
  note.append(element("strong","Rendez-vous confirmé"));
  note.append(element("span","Les informations principales sont renseignées."));
  bottom.append(note);
 }
 wrap.append(bottom);
 return wrap;
}


// Choix de gestion assurance lié au DEAL, confirmé et recalculé côté serveur.
// Pour un lot prépayé, le suivi déjà payé doit être explicitement sélectionné.
const dgInsuranceDraft=new Map();
function dgInsuranceDraftKey(id){return "dg_center_insurance_option_v1_"+String(id||"");}
function dgInsuranceSelection(id){
 if(dgInsuranceDraft.has(String(id)))return dgInsuranceDraft.get(String(id))===true;
 try{return window.localStorage.getItem(dgInsuranceDraftKey(id))==="1";}catch{return false;}
}
function dgSaveInsuranceSelection(id,value){
 dgInsuranceDraft.set(String(id),value===true);
 try{window.localStorage.setItem(dgInsuranceDraftKey(id),value===true?"1":"0");}catch{}
}
function dgInsuranceChoiceCard(deal,enabled,onSelect){
 const box=element("section",undefined,"dg-insurance-choice");
 box.setAttribute("aria-label","Choix de contrôle bris de glace et gestion assurance");
 const head=element("div",undefined,"dg-insurance-heading");
 const label=element("div",undefined,"dg-insurance-intro");
 label.append(element("span","OPTION DU DEAL · FACULTATIVE","dg-insurance-eyebrow"));
 label.append(element("h3","Contrôle bris de glace & gestion assurance"));
 label.append(element("p","Choisissez qui prend en charge les formalités d’assurance.","dg-insurance-subtitle"));
 const price=element("span","+39 €","dg-insurance-price");
 head.append(label,price);box.append(head);
 const choices=element("fieldset",undefined,"dg-insurance-choices");
 const legend=element("legend","Choisissez votre formule");choices.append(legend);
 const current=dgInsuranceSelection(deal.id);
 const items=[];
 const options=[
  {id:"basic",value:false,title:"Sans accompagnement",detail:"Je gère moi-même les démarches d’assurance.",tag:"0 €"},
  {id:"assisted",value:true,title:"Avec contrôle bris de glace et gestion assurance",detail:"Vérification des garanties, déclaration du sinistre, cession de créance, envoi du dossier et relances.",tag:"+39 €"}
 ];
 for(const option of options){
  const tile=element("label",undefined,"dg-insurance-tile");
  const radio=document.createElement("input");
  radio.type="radio";radio.name="dg-insurance-"+String(deal.id);
  radio.value=option.id;radio.checked=current===option.value;
  radio.setAttribute("aria-label",option.title+" ("+option.tag+")");
  const content=element("span",undefined,"dg-insurance-tile-content");
  content.append(element("strong",option.title),element("small",option.detail));
  const cost=element("span",option.tag,"dg-insurance-tile-tag");
  tile.append(radio,content,cost);
  choices.append(tile);items.push({radio,tile,option});
  radio.addEventListener("change",()=>{
   if(!radio.checked)return;
   dgSaveInsuranceSelection(deal.id,option.value);
   update();
   if(typeof onSelect==="function")onSelect(option.value);
  });
 }
 box.append(choices);
 const summary=element("div",undefined,"dg-insurance-summary");
 const summaryLabel=element("span","Montant estimé avant remise","dg-insurance-summary-label");
 const total=element("strong",undefined,"dg-insurance-summary-amount");
 const summaryNote=element("small",undefined,"dg-insurance-summary-note");
 summary.append(summaryLabel,total,summaryNote);box.append(summary);
 const notice=element("p",enabled?
  "Votre choix sera confirmé avec le montant final au paiement sécurisé.": 
  "Option sélectionnable dès maintenant. Le règlement sera disponible après activation des paiements.","dg-insurance-notice");
 box.append(notice);
 function update(){
  const isAssisted=dgInsuranceSelection(deal.id);
  for(const item of items){
   item.radio.checked=item.option.value===isAssisted;
   item.tile.classList.toggle("dg-insurance-tile-selected",item.radio.checked);
  }
  const known=dgPartnerGlazingVolume(deal.glazing);
  const base=dgBaseAmount(deal.glazing);
  const exact=base!==null&&!known.unknown&&known.units===1;
  const supplement=isAssisted?39:0;
  total.textContent=exact?(base+supplement).toLocaleString("fr-FR",{style:"currency",currency:"EUR"}):"À confirmer";
  summaryNote.textContent=exact?
   "DEAL : "+base.toLocaleString("fr-FR")+" € + option : "+supplement.toLocaleString("fr-FR")+" € · hors remises éventuelles":
   "Le tarif final dépend du vitrage et des remises applicables.";
 }
 update();
 return box;
}


// Paiement depuis le solde : prix et droit d'accès validés uniquement côté serveur.
const dgEuros=cents=>new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"}).format(cents/100);
const dgWalletError=code=>({
 insufficient_wallet_funds:"Solde insuffisant pour ce règlement.",
 bundle_configuration_pending:"Un lot prépayé attend sa configuration par l’administration. Aucun débit n’est autorisé pour le moment.",
 bundle_funds_reserved_use_matched_package:"Les crédits du lot sont réservés aux DEAL compatibles : vitrage et suivi assurance prépayés.",
 bundle_reserved_balance_inconsistent:"Le solde réservé ne correspond pas au montant du forfait. Contactez DEALGLASS.",
 bundle_no_longer_available:"La dernière unité du forfait vient d’être utilisée. Actualisez le solde.",
 bundle_source_credit_mismatch:"Ce lot nécessite un contrôle administratif.",
 wallet_payment_in_progress:"Un règlement est déjà en cours. Contactez l'administration si ce message persiste.",
 wallet_deal_already_charged:"Ce DEAL a déjà été comptabilisé. Vérifiez son état et votre historique avant un nouvel essai.",
 wallet_deal_state_changed:"Le statut du DEAL a changé. Actualisez la page.",
 deal_not_payable_with_wallet:"Le DEAL n'est plus disponible pour le règlement par solde.",
 wallet_deal_state_changed:"Le DEAL vient d'être modifié. Actualisez.",
 wallet_write_unavailable:"Enregistrement actuellement impossible. Le paiement n'a pas été confirmé.",
 wallet_payment_confirmation_required:"Veuillez confirmer explicitement ce paiement.",
 wallet_integrity_error:"Solde indisponible : vérification administrative nécessaire.",
 wallet_lock_release_failed:"Le règlement nécessite un contrôle administratif.",
 wallet_confirmation_unavailable:"Confirmation comptable non disponible. Vérifiez l'historique du centre.",
 deal_number_missing:"Le numéro du DEAL n'est pas disponible.",
 wallet_payment_not_confirmed:"Le règlement n'a pas été confirmé par le serveur.",
 center_not_verified:"Votre centre partenaire doit être identifié.",
 deal_not_accepted_by_member:"Ce DEAL n'a pas été accepté par votre compte.",
 wallet_deal_state_changed:"Le DEAL a changé de statut.",
 wallet_reference_already_used:"Ce règlement a déjà été enregistré.",
 origin_not_allowed:"Cette session n'est pas reconnue pour le règlement. Réouvrez votre espace partenaire.",
 session_absente:"Session expirée. Reconnectez-vous à DEAL CENTER.",
 internal_error:"Erreur du serveur de paiement. Aucun règlement confirmé. Vérifiez votre solde et contactez DEALGLASS avant de réessayer."
}[code]||code||"Service momentanément indisponible.");
function dgHighlightPrepaidInsurance(deal,quote){
 const card=document.querySelectorAll(".dg-offer-card");
 const current=[...card].find(x=>x.dataset.dealId===String(deal.id));
 const section=current?.querySelector(".dg-insurance-choice");
 if(!section)return;
 section.dataset.dgBundleInsurance="included";
 const eyebrow=section.querySelector(".dg-insurance-eyebrow");
 if(eyebrow)eyebrow.textContent="SUIVI ASSURANCE DÉJÀ PRÉPAYÉ";
 const price=section.querySelector(".dg-insurance-price");
 if(price)price.textContent="✓ Inclus dans votre lot";
 const assisted=section.querySelector('input[value="assisted"]');
 const badge=assisted?.closest("label")?.querySelector(".dg-insurance-tile-tag");
 if(badge)badge.textContent="Déjà payé";
 const note=section.querySelector(".dg-insurance-notice");
 if(note)note.textContent="Ce suivi assurance a été payé avec votre lot. Sélectionnez « Avec contrôle bris de glace et gestion assurance » pour le rattacher à ce DEAL. Le paiement par solde restera soumis à votre confirmation.";
 const summaryLabel=section.querySelector(".dg-insurance-summary-label");
 const sum=section.querySelector(".dg-insurance-summary-amount");
 const details=section.querySelector(".dg-insurance-summary-note");
 if(summaryLabel)summaryLabel.textContent=quote.bundle?"Montant du lot pour ce DEAL":"Tarif exact après remise confirmé plus bas";
 if(quote.bundle&&sum)sum.textContent=dgEuros(quote.totalCents);
 if(details)details.textContent=quote.bundle?
  "Tarif remisé et suivi assurance déjà inclus dans votre crédit. Aucun second paiement assurance.":
  "Sélectionnez l’assurance incluse pour voir le montant remisé du lot ci-dessous.";
}
/* Payer la différence : recharge par carte du montant manquant (recharge existante), puis règlement du DEAL avec le solde. */
const DG_PAYDIFF_ENABLED=true;
const DG_PAYDIFF="dg_partner_paydiff_v1";
function dgPayDiffAllowed(){
 if(DG_PAYDIFF_ENABLED)return true;
 try{
  const q=new URLSearchParams(window.location.search).get("paydiff");
  if(q==="test")window.localStorage.setItem("dg_paydiff_test","1");
  if(q==="off")window.localStorage.removeItem("dg_paydiff_test");
  return window.localStorage.getItem("dg_paydiff_test")==="1";
 }catch{return false;}
}
function dgRememberPayDiff(deal,official,extra={}){try{window.localStorage.setItem(DG_PAYDIFF,JSON.stringify({id:String(deal.id),official:String(official||""),totalCents:Number(extra.totalCents)||0,insured:extra.insured===true,at:Date.now()}));}catch{}}
/* Le paiement direct par carte (Stripe Checkout) n'est reconnu par le serveur que pour un pare-brise seul.
   Pour les autres vitrages, la carte passe par une recharge du solde suivie du règlement automatique du DEAL. */
function dgCardDirectOk(d){
 const g=String(d?.glazing||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z+]/g,"");
 return g==="parebrise";
}
function dgForgetPayDiff(){try{window.localStorage.removeItem(DG_PAYDIFF);}catch{}}
function dgReadPayDiff(){
 try{
  const v=JSON.parse(window.localStorage.getItem(DG_PAYDIFF)||"null");
  if(v&&v.id&&Date.now()-Number(v.at)<6*3600*1000)return v;
 }catch{}
 dgForgetPayDiff();return null;
}
/* Retour de Stripe après « Payer par carte » : la recharge est créditée, le DEAL est réglé aussitôt avec le solde,
   au montant et avec l'option déjà acceptés par le centre ; sinon le centre termine lui-même. */
async function dgSettleAfterTopup(pending){
 if(!pending?.id||!(pending.totalCents>0))return false;
 try{
  const q=await api("/health?walletPayment=quote&dealId="+encodeURIComponent(pending.id)+"&insuranceOption="+(pending.insured===true));
  if(q.alreadyPaid===true)return true;
  if(q.canPay!==true||q.totalCents!==pending.totalCents||q.insuranceOption!==(pending.insured===true))return false;
  message("✅ Solde rechargé. Règlement du DEAL "+(pending.official||"")+" en cours… Ne fermez pas la page.");
  const r=await api("/health?walletPayment=pay",{method:"POST",body:{action:"wallet.pay",dealId:pending.id,insuranceOption:pending.insured===true,confirmed:true}});
  if(r.paid!==true)return false;
  window.dispatchEvent(new CustomEvent("dg-wallet-paid",{detail:{dealId:pending.id,amountCents:r.amountCents}}));
  try{await refresh();}catch(e){}
  message("✅ Paiement par carte confirmé : DEAL "+(pending.official||"")+" réglé ("+dgEuros(q.totalCents)+"). Les coordonnées du client sont accessibles.");
  try{const ok=await showPaidDetails(pending.id,"wallet");if(ok)dgDealSuccess("paid",pending.official||"");}catch(e){}
  return true;
 }catch(e){return false;}
}
window.addEventListener("dg-wallet-paid",async event=>{
 if(event?.detail?.dealId)return;
 const pending=dgReadPayDiff();
 if(!pending)return;
 dgForgetPayDiff();
 try{await refresh();}catch(e){}
 if(await dgSettleAfterTopup(pending))return;
 document.querySelector('[data-partner-view="all"]')?.click();
 setTimeout(()=>{
  message("✅ Solde rechargé. Dernière étape : réglez le DEAL "+(pending.official||"")+" avec votre solde (bouton « Confirmer et payer … avec mon solde »).");
  const card=[...document.querySelectorAll("#dealsList .dg-offer-card")].find(c=>c.dataset.dealId===pending.id);
  if(card){card.classList.add("dg-direct-deal-highlight");card.scrollIntoView({behavior:"smooth",block:"center"});}
 },700);
});
function dgWalletCheckoutWidget(deal,official){
 const box=element("section",undefined,"dg-wallet-pay-box");
 box.append(element("div","💶 PAIEMENT PAR MON SOLDE","dg-wallet-pay-kicker"));
 box.append(element("h3","Régler ce DEAL avec mon solde partenaire"));
 const amounts=element("div","Vérification de votre solde…","dg-wallet-pay-amounts");
 const info=element("p","DEALGLASS vérifie le montant et le solde avant tout débit.","dg-wallet-pay-explanation");
 const bundleAction=element("button","✓ Utiliser mon lot avec le suivi assurance inclus","btn dg-wallet-bundle-activate");
 bundleAction.type="button";bundleAction.hidden=true;
 bundleAction.setAttribute("aria-label","Sélectionner le suivi assurance déjà payé dans mon lot pour ce DEAL");
 bundleAction.addEventListener("click",()=>{
  const card=[...document.querySelectorAll(".dg-offer-card")].find(x=>x.dataset.dealId===String(deal.id));
  const assisted=card?.querySelector('input[name="dg-insurance-'+String(deal.id)+'"][value="assisted"]');
  if(assisted&&!assisted.checked){assisted.click();return;}
  dgSaveInsuranceSelection(deal.id,true);void refreshQuote();
 });
 const pay=element("button","Vérification du solde…","btn dg-wallet-pay-button");
 pay.type="button";pay.disabled=true;
 const diff=element("button","💳 Payer la différence par carte","btn alt dg-wallet-paydiff");
 diff.type="button";diff.hidden=true;
 diff.addEventListener("click",async()=>{
  const missing=Number(diff.dataset.cents);
  if(!Number.isSafeInteger(missing)||missing<=0)return;
  const cents=Math.max(1000,missing);
  if(cents>500000)return;
  const extra=cents>missing?"\n\nLe minimum de recharge est de 10 € : le surplus restera sur votre solde.":"";
  const total=Number(diff.dataset.total)||0,insured=diff.dataset.insured==="1";
  if(!window.confirm("Payer le DEAL "+official+" par carte ?\n\n1. Paiement sécurisé Stripe de "+dgEuros(cents)+" (rechargement de votre solde)."+extra+"\n2. À votre retour, le DEAL est réglé automatiquement avec votre solde : "+dgEuros(total)+(insured?" (avec gestion assurance)":"")+".\n\nContinuer ?"))return;
  diff.disabled=true;
  status.textContent="Ouverture du paiement sécurisé Stripe…";status.dataset.state="";
  try{
   dgRememberPayDiff(deal,official,{totalCents:total,insured});
   const data=await api("/health?walletTopup=1",{method:"POST",body:{method:"card",amountCents:cents}});
   const link=new URL(data.checkoutUrl||"");
   if(link.protocol!=="https:"||link.hostname!=="checkout.stripe.com")throw Error("lien_non_verifie");
   window.location.assign(link.href);
  }catch(error){
   dgForgetPayDiff();diff.disabled=false;
   status.textContent="Recharge impossible : "+dgWalletError(error?.message);status.dataset.state="error";
  }
 });
 const status=element("p","","dg-wallet-pay-local-status");
 status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const confirmation=element("div",undefined,"dg-wallet-confirm-panel");
 confirmation.hidden=true;
 const confirmTitle=element("strong","Confirmer le règlement sur votre solde");
 const confirmDetails=element("p","","dg-wallet-confirm-details");
 const confirmNote=element("small","Aucun débit ne sera effectué avant votre confirmation ci-dessous.");
 const confirmActions=element("div",undefined,"dg-wallet-confirm-actions");
 const approve=element("button","Valider le paiement","btn dg-wallet-confirm-approve");
 const cancel=element("button","Annuler","btn alt dg-wallet-confirm-cancel");
 approve.type="button";cancel.type="button";
 confirmActions.append(approve,cancel);
 confirmation.append(confirmTitle,confirmDetails,confirmNote,confirmActions);
 box.append(amounts,info,bundleAction,pay,diff,confirmation,status);
 let quote=null,requestIndex=0,paying=false,awaitingConfirmation=false;
 function endConfirmation(){
  awaitingConfirmation=false;confirmation.hidden=true;
 }
 function explainError(error){
  const msg=dgWalletError(error?.message);
  status.textContent="Paiement non validé : "+msg;
  status.dataset.state="error";
  message("DEAL "+official+" · paiement non confirmé : "+msg);
 }
 async function refreshQuote(){
  if(!box.isConnected||paying)return;
  const index=++requestIndex;
  endConfirmation();
  quote=null;
  bundleAction.hidden=true;
  diff.hidden=true;
  pay.disabled=true;pay.textContent="Vérification du solde…";
  try{
   const insured=dgInsuranceSelection(deal.id);
   const result=await api("/health?walletPayment=quote&dealId="+encodeURIComponent(deal.id)+"&insuranceOption="+insured);
   if(index!==requestIndex||!box.isConnected||dgInsuranceSelection(deal.id)!==insured)return;
   if(result.alreadyPaid===true){
    amounts.textContent="DEAL déjà réglé.";
    info.textContent="Actualisez la liste pour afficher le dossier client.";
    pay.textContent="Paiement confirmé";pay.disabled=true;return;
   }
   if(result.currency!=="EUR"||!Number.isSafeInteger(result.totalCents)||
      !Number.isSafeInteger(result.balanceCents)||result.insuranceOption!==insured)
    throw Error("réponse_invalide");
   box.dispatchEvent(new CustomEvent("dg-wallet-quote",{detail:{balanceCents:result.balanceCents,centerDiscountCents:Number(result.centerDiscountCents)||0}}));
   const protectedPrice=dgOttoProtectedPrice(deal,insured,result);
   if(protectedPrice&&(protectedPrice.blocked||result.totalCents!==protectedPrice.totalCents)){
    const explanation=protectedPrice.blocked?protectedPrice.detail:
     "Catalogue "+dgEuros(protectedPrice.catalog)+" − remise centre "+dgEuros(protectedPrice.centerDiscount)+
     " = prix de base "+dgEuros(protectedPrice.centerBase)+" ; − remise du lot de 15 DEAL (20 %) "+
     dgEuros(protectedPrice.lotDiscount)+" ; assurance sans remise "+dgEuros(protectedPrice.insuranceCents)+
     " ; total correct "+dgEuros(protectedPrice.totalCents)+".";
    amounts.replaceChildren(element("strong","⚠ Tarif de règlement incorrect : paiement suspendu."),
     element("p",explanation),element("p","Le serveur propose "+dgEuros(result.totalCents)+
     " : ce montant ne respecte pas le tarif du centre."));
    info.textContent="Aucun débit ne sera proposé au tarif erroné. DEALGLASS doit corriger le calcul du moteur de paiement avant toute nouvelle confirmation.";
    pay.textContent="Paiement suspendu · tarif à corriger";pay.disabled=true;
    status.textContent="⚠ Problème du serveur identifié. Ne réglez pas le montant catalogue.";
    status.dataset.state="error";
    quote=null;return;
   }
   quote=result;
   bundleAction.hidden=!(result.bundleRequiresInsurance===true&&!insured);
   if(result.bundleRequiresInsurance===true||result.bundle)dgHighlightPrepaidInsurance(deal,result);
   amounts.replaceChildren();
   const line=element("div",undefined,"dg-wallet-pay-row");
   line.append(element("span",result.bundleRequiresInsurance?"Tarif hors lot (non applicable)":"Total à régler"),element("strong",dgEuros(result.totalCents)));
   const available=element("div",undefined,"dg-wallet-pay-row");
   available.append(element("span","Votre solde actuel"),element("strong",dgEuros(result.balanceCents)));
   amounts.append(line,available);
   if(result.flexibleBundle){
    const promo=element("div",undefined,"dg-wallet-pay-bundle");
    promo.append(element("strong","🎁 LOT DE 15 DEAL · –"+result.flexibleBundle.discountPercent+" %"),
     element("p","Prix catalogue "+dgEuros(result.baseCents)+" − remise centre "+dgEuros(result.centerDiscountCents)+" = "+dgEuros(result.centerBaseCents)+" ; remise du lot "+dgEuros(result.bundleDiscountCents)+" ; suivi assurance "+dgEuros(result.insuranceCents)+" sans remise. "+result.flexibleBundle.remaining+" utilisation(s) restantes avant ce règlement."));
    amounts.append(promo);
   }
   if(result.bundle){
    const pack=element("div",undefined,"dg-wallet-pay-bundle");
    pack.append(element("strong","🎁 LOT PRÉPAYÉ · "+result.bundle.reference));
    pack.append(element("p","Pare-brise remisé de "+result.bundle.discountPercent+" % · Suivi assurance inclus à 39 € · DEAL "+result.bundle.unitIndex+"/"+result.bundle.quantity+" · "+result.bundle.remaining+" restant(s) avant paiement."));
    if(result.bundle.lastAdjustmentCents)
     pack.append(element("small","Ajustement commercial exceptionnel sur le dernier DEAL : "+dgEuros(result.bundle.lastAdjustmentCents)+"."));
    amounts.append(pack);
   }
   if(result.canPay===true){
    pay.disabled=false;
    pay.textContent="Confirmer et payer "+dgEuros(result.totalCents)+" avec mon solde";
    info.textContent=result.bundle?
     "Cette opération utilisera une unité du lot prépayé, avec assurance incluse. Aucun prélèvement bancaire supplémentaire.":
     "Le solde ne sera débité qu'après votre confirmation explicite.";
   }else{
    pay.disabled=true;pay.textContent=result.bundleRequiresInsurance?"Sélectionner le suivi inclus pour utiliser le lot":result.reservedCents>0?"Crédit réservé à un autre forfait":"Solde disponible insuffisant";
    info.textContent=result.bundleRequiresInsurance?
      "Votre solde est suffisant, mais affecté à un lot pare-brise avec assurance déjà réglée. Cliquez sur le bouton ci-dessous pour activer le suivi inclus et obtenir le prix remisé. Aucun débit sans votre confirmation.":
      result.reservedCents>0?
      "Une partie du solde est réservée à votre lot de DEAL. Crédit libre disponible : "+dgEuros(result.availableCents||0)+
        ". Vous pouvez payer cet autre DEAL avec Stripe.":
      "Il manque "+dgEuros(result.remainingCents)+" pour ce DEAL. Vous pouvez payer par carte avec Stripe.";
    if(dgPayDiffAllowed()&&!result.bundleRequiresInsurance&&!(result.reservedCents>0)&&
       Number.isSafeInteger(result.remainingCents)&&result.remainingCents>0&&result.balanceCents>=0&&(result.balanceCents>0||!dgCardDirectOk(deal)||Number(result.centerDiscountCents)>0)){ /* remise centre : la carte directe ne l'applique pas (17/12/2026, HO MY GLASS) */
     const diffCents=Math.max(1000,result.remainingCents);
     diff.dataset.cents=String(result.remainingCents);
     diff.dataset.total=String(result.totalCents);diff.dataset.insured=insured?"1":"0";
     diff.textContent=result.balanceCents>0?"💳 Payer la différence par carte ("+dgEuros(diffCents)+")":"💳 Payer par carte ("+dgEuros(diffCents)+")";
     diff.disabled=false;diff.hidden=false;
     info.textContent=result.balanceCents>0?
      "Il manque "+dgEuros(result.remainingCents)+" pour ce DEAL. Payez la différence par carte : votre solde de "+dgEuros(result.balanceCents)+" est complété, puis le DEAL est réglé automatiquement.":
      "Payez "+dgEuros(result.totalCents)+" par carte : votre solde est rechargé du montant exact, puis le DEAL est réglé automatiquement.";
    }
    /* Solde réservé à un lot (ex. lot de pare-brise) et DEAL hors lot : la carte directe ne connaît que le pare-brise,
       donc recharge du montant manquant en crédit libre, puis règlement automatique du DEAL (15/12/2026, DEAL 20213). */
    const need=Number(result.totalCents)-Math.max(0,Number(result.availableCents)||0);
    if(dgPayDiffAllowed()&&!result.bundleRequiresInsurance&&result.reservedCents>0&&!dgCardDirectOk(deal)&&
       Number.isSafeInteger(need)&&need>0&&Number.isSafeInteger(result.totalCents)){
     const diffCents=Math.max(1000,need);
     diff.dataset.cents=String(need);
     diff.dataset.total=String(result.totalCents);diff.dataset.insured=insured?"1":"0";
     diff.textContent="💳 Payer par carte ("+dgEuros(diffCents)+")";
     diff.disabled=false;diff.hidden=false;
     info.textContent="Votre solde est réservé à votre lot de DEAL. Payez "+dgEuros(need)+" par carte : ce montant est ajouté à votre solde, puis le DEAL est réglé automatiquement. Votre lot reste intact.";
    }
   }
  }catch(error){
   if(index!==requestIndex)return;
   box.dispatchEvent(new CustomEvent("dg-wallet-quote",{detail:{balanceCents:0,error:true}}));
   amounts.textContent="Solde momentanément indisponible.";
   info.textContent=dgWalletError(error.message);
   pay.disabled=true;pay.textContent="Règlement indisponible";
  }
 }
 pay.addEventListener("click",()=>{
  if(paying||pay.disabled||quote?.canPay!==true)return;
  const insured=dgInsuranceSelection(deal.id);
  if(quote.insuranceOption!==insured)return;
  awaitingConfirmation=true;
  const after=quote.balanceCents-quote.totalCents;
  confirmDetails.textContent=official+" · Montant débité : "+dgEuros(quote.totalCents)+
   " · Solde avant : "+dgEuros(quote.balanceCents)+
   " · Solde après : "+dgEuros(after)+
   (insured?" · Avec gestion assurance à 39 €":" · Sans gestion assurance");
  confirmation.hidden=false;
  status.textContent="Vérifiez le montant, puis cliquez sur « Valider le paiement ».";
  status.dataset.state="pending";
  pay.disabled=true;
  approve.focus();
 });
 cancel.addEventListener("click",()=>{
  if(paying)return;
  endConfirmation();status.textContent="Paiement annulé, aucun débit effectué.";
  status.dataset.state="pending";
  if(quote?.canPay===true)pay.disabled=false;
 });
 approve.addEventListener("click",async()=>{
  if(paying||!awaitingConfirmation||quote?.canPay!==true)return;
  const insured=dgInsuranceSelection(deal.id);
  if(quote.insuranceOption!==insured){endConfirmation();void refreshQuote();return;}
  paying=true;approve.disabled=true;cancel.disabled=true;pay.disabled=true;
  status.textContent="Paiement en cours de vérification… Ne cliquez pas à nouveau.";
  status.dataset.state="pending";
  try{
   const response=await api("/health?walletPayment=pay",{method:"POST",body:{
    action:"wallet.pay",dealId:deal.id,insuranceOption:insured,confirmed:true
   }});
   if(response.paid!==true)throw Error("confirmation_absente");
   status.textContent="✅ Paiement de "+dgEuros(quote.totalCents)+" confirmé par DEALGLASS. Nouveau solde : "+
    dgEuros(response.balanceCents);
   status.dataset.state="success";
   info.textContent="DEAL réglé. Les coordonnées client sont maintenant accessibles.";
   endConfirmation();
   window.dispatchEvent(new CustomEvent("dg-wallet-paid",{detail:{dealId:deal.id,amountCents:response.amountCents}}));
   message("Paiement par solde confirmé pour "+official+".");
   try{
    await refresh();
   }catch(e){
    message("Paiement confirmé, actualisation de la liste momentanément indisponible.");
   }
   try{
    const verified=await showPaidDetails(deal.id,"wallet");
    if(verified)dgDealSuccess("paid",official);
   }catch(e){
    message("Paiement confirmé. Réessayez d'ouvrir le dossier depuis « Tous mes DEAL ».");
   }
  }catch(error){
   explainError(error);
   endConfirmation();
   info.textContent="Aucun nouveau paiement confirmé à l'écran. Vérifiez le journal avant de réessayer.";
  }finally{
   paying=false;approve.disabled=false;cancel.disabled=false;
   if(box.isConnected)void refreshQuote();
  }
 });
 return {box,refreshQuote};
}


function render(deals,enabled){
 lastDeals=Array.isArray(deals)?deals:[];
 lastPaymentsEnabled=enabled===true;
 const list=$("dealsList");list.replaceChildren();
 const visible=currentView==="pending"?lastDeals.filter(d=>d.status==="assigned"):lastDeals;
 $("partnerDealsPanelTitle").textContent=currentView==="pending"?"DEAL en attente d’acceptation":"Tous mes DEAL";
 const count=lastDeals.filter(d=>d.status==="assigned").length;
 const badge=$("pendingDealsCount");if(badge){badge.hidden=count===0;badge.textContent=count>0?String(count):"";}

 dgRenderPartnerVolumes(deals);
 window.dgCelebrateNew&&window.dgCelebrateNew("partner",(deals||[]).map(d=>String(d.id||"")).filter(Boolean),n=>n>1?"🎉 "+n+" nouveaux RDV pour vous !":"🎉 Nouveau RDV pour vous !");
 dgHidePrivateDetails();
 if(!visible.length){list.append(element("div",currentView==="pending"?"Aucun DEAL en attente d’acceptation.":"Aucun DEAL attribué pour le moment.","small"));return}
 for(const d of visible){
  const card=element("article",undefined,"partner-deal dg-offer-card");card.dataset.dealId=String(d.id);
  const head=element("div",undefined,"dg-offer-head");
  const publicNumber=dgPartnerPublicNumber(d);
   const official=publicNumber!==null?"DEAL "+publicNumber:"Référence à compléter";
  head.append(element("strong",official));
  const paid=d.paymentStatus==="paid"||d.walletPaymentStatus==="paid"||d.status==="paid";
  const done=dgPartnerRealized(d);
  const status=element("span",done?"Réalisé":d.realizationHold?"📅 RDV reporté · non réalisé":paid?"Paiement confirmé":d.status==="assigned"?"À accepter":"À régler","deal-badge"+((done||paid)?" paid":""));
  head.append(status);
  card.append(head);
  const volume=dgPartnerGlazingVolume(d.glazing);
  card.append(element("span",volume.unknown?"Vitrage à préciser · nombre de DEAL non définitif":volume.units+" vitrage"+(volume.units>1?"s":"")+" · "+volume.units+" DEAL","dg-partner-deal-units"));
  if(d.offerOutsideZone===true)card.append(element("div","📍 PROPOSITION HORS SECTEUR · Acceptation ou refus : aucun bonus ni pénalité sur le score de performance.","dg-out-zone-card"));
  /* 17/12/2026 (Chris) : immatriculation et assurance visibles avant acceptation ; seules les notes restent protégées jusqu'au paiement. */
  const proposal=paid?d:{...d,notes:""};
  card.append(dgNoContactDetails(proposal));
  if(!paid)card.append(element("p","🔒 Coordonnées du client et documents protégés jusqu’au paiement confirmé de ce DEAL.","dg-payments-locked"));
  const actions=element("div",undefined,"buttons");
  if(paid){
   const docBadge=element("span",undefined,"dg-partner-doc-unread");docBadge.dataset.dgDocDeal=String(d.id);dgDocBadge(docBadge,dgDocCounts.get(String(d.id))||0);head.append(docBadge);
   const details=element("button","Voir le dossier client","btn");
   details.type="button";details.addEventListener("click",async()=>{
    details.disabled=true;message("Vérification du paiement…");
    try{const verified=await showPaidDetails(d.id,d.paymentMethod==="wallet"?"wallet":"stripe");if(verified===true){message("Paiement confirmé.");dgDealSuccess("paid",official);}}
    catch(e){message("Impossible de charger le dossier ("+e.message+").")}
    finally{details.disabled=false}
   });
   actions.append(details);
   // Action visible dès la carte d'un DEAL payé ; numéro obtenu uniquement après contrôle serveur.
   const callPending=element("button","📞 Appeler le client","btn alt dg-client-call-loading");
   callPending.type="button";
   callPending.disabled=true;
   callPending.title="Vérification sécurisée du numéro…";
   actions.append(callPending);
   void (async()=>{
    try{
     const isWallet=d.paymentMethod==="wallet"||d.walletPaymentMethod==="wallet";
     const response=isWallet
      ?await api("/health?walletPayment=details&dealId="+encodeURIComponent(d.id))
      :await Promise.all([
        api("/payment-status?dealId="+encodeURIComponent(d.id)),
        api("/deal?dealId="+encodeURIComponent(d.id))
       ]);
     if(!card.isConnected)return;
     const valid=isWallet?response?.paid===true:(response[0]?.paid===true&&response[1]?.paid===true&&String(response[1]?.dealId||"")===String(d.id));
     const customer=isWallet?response?.customer:response[1]?.customer;
     if(!valid){
      callPending.textContent="📞 Appel indisponible";
      callPending.title="Paiement non confirmé par le serveur. Consultez le dossier client.";
      return;
     }
     const phone=text(customer?.phone);
     const cleanPhone=phone.replace(/[^0-9+]/g,"");
     if(!/^\+?[0-9]{8,15}$/.test(cleanPhone)){
      callPending.textContent="📞 Numéro indisponible";
      callPending.title="Numéro client non renseigné ou invalide.";
      return;
     }
     const call=element("a","📞 Appeler le client","btn dg-client-call-btn dg-client-card-call");
     call.href="tel:"+cleanPhone;
     call.title="Appeler le "+phone;
     call.setAttribute("aria-label","Appeler le client au "+phone);
     callPending.replaceWith(call);
    }catch(error){
     if(!card.isConnected)return;
     callPending.textContent="📞 Appel indisponible";
     callPending.title="Contact temporairement indisponible. Réessayez depuis le dossier client.";
    }
   })();

  }else if(d.status==="assigned"){
   const accept=element("button","Accepter le DEAL","btn dg-accept-deal");
   accept.type="button";accept.disabled=false;
   if(!enabled){card.append(element("p","Accepter ne déclenche aucun paiement. Les coordonnées client restent protégées jusqu’au règlement sécurisé.","dg-payments-locked"));}
   accept.addEventListener("click",async()=>{
    if(!window.confirm("Accepter ce DEAL ? Le paiement sera obligatoire avant l'accès au dossier."+(d.offerOutsideZone===true?"\n\n📍 HORS SECTEUR : votre acceptation ou votre refus ne génère aucun bonus ni pénalité de performance.":"")))return;
    dgHidePrivateDetails();accept.disabled=true;message("Acceptation…");
    try{
     const route=enabled?"/partner-deals":"/health?partnerAccept=1";
     const body=enabled?{dealId:d.id}:{action:"partner.accept",dealId:d.id};
     const accepted=await api(route,{method:"POST",body});
     if(!enabled&&accepted.accepted!==true)throw Error("acceptation_non_confirmee");
     await refresh();
     const verified=lastDeals.some(x=>String(x.id)===String(d.id)&&["accepted","paid"].includes(String(x.status)));
     if(verified){
      if(currentView!=="all")document.querySelector('[data-partner-view="all"]')?.click();
      dgDealSuccess("accepted",official);
      const active=[...document.querySelectorAll(".dg-offer-card")].find(x=>x.dataset.dealId===String(d.id));
      if(active)window.setTimeout(()=>active.scrollIntoView({behavior:"smooth",block:"center"}),200);
     }
     message(d.offerOutsideZone===true?"📍 DEAL hors secteur accepté : aucune incidence bonus ou pénalité sur votre score. Vous pouvez maintenant régler le DEAL pour accéder au client.":"DEAL accepté. Retrouvez-le dans « Tous mes DEAL ». Le paiement sera requis avant d’accéder au client.");
    }
    catch(e){message("Acceptation impossible ("+e.message+").");accept.disabled=false}
   });
   actions.append(accept);
   const reject=element("button","Refuser le DEAL","btn alt dg-refuse-deal");
   reject.type="button";
   const rejectForm=element("div",undefined,"dg-refusal-form");rejectForm.hidden=true;
   rejectForm.append(element("label","Motif du refus"));
   const reason=document.createElement("select");
   reason.setAttribute("aria-label","Motif du refus du "+official);
   const reasons=[["unavailable","Centre indisponible"],["distance","Secteur trop éloigné"],["capacity","Planning complet"],["other","Autre motif"]];
   for(const [value,label] of reasons)reason.add(new Option(label,value));
   const buttons=element("div",undefined,"buttons");
   const cancel=element("button","Annuler","btn alt");cancel.type="button";
   const confirm=element("button","Confirmer le refus","btn dg-confirm-refusal");confirm.type="button";
   rejectForm.append(reason);
   cancel.addEventListener("click",()=>{rejectForm.hidden=true;reject.disabled=false;});
   confirm.addEventListener("click",async()=>{
    if(!window.confirm("Refuser "+official+" ? Ce DEAL quittera votre centre et retournera à l’administration pour réattribution. Cette action ne peut pas être annulée par le centre."+(d.offerOutsideZone===true?"\n\n✅ Ce DEAL est HORS ZONE : votre refus n’aura aucune incidence sur votre score de performance.":"")))return;
    confirm.disabled=true;cancel.disabled=true;accept.disabled=true;reject.disabled=true;
    message("Enregistrement du refus…");
    try{
     const result=await api("/health?partnerReject=1",{method:"POST",body:{action:"partner.reject",dealId:d.id,reason:reason.value}});
     if(result.rejected!==true||result.status!=="waiting")throw Error("refus_non_confirme");
     await refresh();
     message(official+" refusé. Le dossier a été remis à l’administration pour redistribution."+(d.offerOutsideZone===true?" Votre score n’est pas pénalisé : proposition hors zone.":""));
    }catch(error){
     message("Refus non enregistré ("+error.message+"). Réessayez ou contactez DEALGLASS.");
     confirm.disabled=false;cancel.disabled=false;accept.disabled=false;reject.disabled=false;
    }
   });
   buttons.append(confirm,cancel);rejectForm.append(buttons);
   reject.addEventListener("click",()=>{rejectForm.hidden=false;rejectForm.scrollIntoView({behavior:"smooth",block:"nearest"});reject.disabled=true;});
   actions.append(reject);
   card.append(actions,rejectForm);list.append(card);continue;
  }else if(d.status==="accepted"){
   let triggerQuote=()=>{};
   const insurance=dgInsuranceChoiceCard(d,true,()=>triggerQuote());
   const payment=dgWalletCheckoutWidget(d,official);
   triggerQuote=()=>payment.refreshQuote();
   card.append(insurance,payment.box);
   if(enabled&&dgCardDirectOk(d)){
    const stripe=element("button","💳 Payer par carte","btn alt");
    stripe.type="button";
    const stripeHelp=element("p","💳 Plusieurs cartes possibles : ajoutez une nouvelle carte à chaque achat, cochez « Enregistrer mon moyen de paiement » dans Stripe, puis choisissez parmi vos cartes enregistrées lors des DEAL suivants. Vous pourrez aussi supprimer une carte enregistrée dans Stripe. Aucun paiement automatique.","dg-stripe-save-note");
    const stripeStatus=element("p","","dg-stripe-pay-status");
    stripeStatus.setAttribute("role","status");
    stripeStatus.setAttribute("aria-live","polite");
    const ottoProtection=dgOttoProtectedPrice(d,dgInsuranceSelection(d.id));
    if(ottoProtection){
     stripe.disabled=true;stripe.textContent="💳 Carte indisponible pour ce tarif remisé";
     stripeStatus.textContent="Le règlement à votre tarif partenaire personnalisé s’effectue avec votre solde. Le paiement par carte n’est pas encore disponible pour ce forfait.";
    }
    stripe.addEventListener("click",async()=>{
     stripe.disabled=true;
     stripeStatus.textContent="Ouverture du paiement sécurisé Stripe…";
     try{
      const selected=dgInsuranceSelection(d.id);
      const checkout=await api("/checkout",{method:"POST",body:{dealId:d.id,insuranceOption:selected}});
      if(!checkout.url||checkout.saveCardAvailable!==true)throw Error("session_stripe_incomplète");
      openStripeURL(checkout.url,{id:d.id,reference:official});
     }catch(error){
      const messages={deal_already_paid:"Ce DEAL est déjà réglé.",checkout_option_already_locked:"Une session Stripe existe pour une autre option. Contactez l’administration pour modifier l’option.",stripe_live_key_required:"Le compte Stripe n’est pas encore configuré pour le paiement réel.",checkout_identity_mismatch:"Cette session ne correspond pas au DEAL.",deal_changed_before_checkout:"Le statut du DEAL a changé. Actualisez avant de réessayer.",wallet_payment_in_progress:"Un autre paiement est en cours. Réessayez plus tard.",stripe_request_refused:"Stripe a refusé l’ouverture de la session. Vérifiez votre compte.",stripe_temporarily_unavailable:"Stripe est momentanément indisponible."};
      const reason=messages[error.message]||error.message;
      stripeStatus.textContent="Paiement non lancé : "+reason;
      message("Stripe : "+reason);
      stripe.disabled=false;
     }
    });
    actions.append(stripe);
    card.append(stripeHelp,stripeStatus);
    /* Centre avec un solde : le paiement carte « prix complet » est masqué, seul le parcours
       « Payer la différence par carte » (solde déduit) reste proposé (15/12/2026, demande de Chris). */
    stripe.hidden=true;stripeHelp.hidden=true;
    payment.box.addEventListener("dg-wallet-quote",event=>{
     /* 17/12/2026 : centre avec remise (ex. HO MY GLASS 150 €) : la carte directe facture le prix catalogue, donc masquée ; la carte passe par la recharge du solde au prix remisé. */
     const withBalance=(Number(event.detail?.balanceCents)||0)>0||(Number(event.detail?.centerDiscountCents)||0)>0;
     stripe.hidden=withBalance;stripeHelp.hidden=withBalance;
     if(withBalance&&!stripe.disabled)stripeStatus.textContent="";
    });
   }
   window.setTimeout(()=>{if(payment.box.isConnected)void payment.refreshQuote();},50);
  }
  card.append(actions);list.append(card);
 }
 window.dispatchEvent(new CustomEvent("dg-partner-cases-rendered",{detail:{deals:lastDeals}}));
}
window.addEventListener("dg-partner-case-reload",event=>{void refresh().then(()=>message(event.detail?.message||"✅ Mise à jour confirmée."));});
// Indicateur de prise en charge des propositions au sein de la zone déclarée.
async function dgLoadOptimization(){
 const message=$("dgOptimizationHelp"),score=$("dgOptimizationScore");
 try{
  const result=await api("/health?optimization=partner");
  const m=result?.optimization;
  if(!m||typeof m!=="object")throw Error("Réponse incomplète");
  $("dgOptimizationAccepted").textContent=String(m.acceptedInZone??0);
  $("dgOptimizationRefused").textContent=String(m.refusedInZone??0);
  $("dgOptimizationOut").textContent=String(m.refusedOutOfZone??0);
  const hasScore=Number.isFinite(m.score);
  score.textContent=hasScore?Math.round(m.score)+" %":"—";
  const level=!hasScore?"":m.score>=80?"green":m.score>=50?"orange":"red";
  if(level)score.dataset.dgLevel=level;else delete score.dataset.dgLevel;
  $("dgOptimizationBadge").textContent=!result.zoneConfigured?"Zone non configurée":!hasScore?"Aucune décision en zone":m.provisional?"Score provisoire":"Score calculé";
  message.textContent=!result.zoneConfigured?
   "Aucune zone de couverture enregistrée : vérifiez les départements auprès de l’administration. Aucun refus n’est pénalisé sans zone vérifiable.":
   "Un refus situé dans votre zone entre dans le calcul du taux de prise en charge. Les refus hors zone sont exclus. Les acceptations ou refus hors secteur ne génèrent aucun bonus ni pénalité de performance." +
    (m.unverifiedZone?" "+m.unverifiedZone+" refus avec localisation non vérifiable : non pénalisés.":"");
 }catch(error){
  score.textContent="—";delete score.dataset.dgLevel;
  $("dgOptimizationBadge").textContent="Indisponible";
  message.textContent="Score momentanément indisponible. Les autres statistiques restent accessibles.";
 }
}

/* Immatriculation, modèle et assurance visibles avant acceptation (décision de Chris du 11/12/2026) :
   l'ancien serveur ne les transmet pas, le service DEALGLASS les complète pour les seuls DEAL du centre. */
async function dgFillVehicleInfo(deals){
 const missing=(deals||[]).filter(d=>d&&d.id&&(!text(d.plate)||!text(d.insurance)||!text(d.vehicle)));
 if(!missing.length)return;
 try{
  const token=await accessToken();
  if(!token)return;
  const ids=missing.slice(0,60).map(d=>encodeURIComponent(String(d.id))).join(",");
  const r=await fetch("https://dealglass-tickets.vercel.app/api/dossiers?ids="+ids,{cache:"no-store",credentials:"omit",
   headers:{Authorization:"Bearer "+token,"X-DG-Space":"partner"},signal:AbortSignal.timeout(5000)});
  const out=await r.json().catch(()=>({}));
  if(!r.ok||out.ok!==true||!out.deals||typeof out.deals!=="object")return;
  for(const d of missing){
   const info=out.deals[d.id];
   if(!info||typeof info!=="object")continue;
   for(const [k,v] of Object.entries(info))if(typeof v==="string"&&!text(d[k]))d[k]=v;
  }
 }catch(e){}
}
async function refresh(){
 if(!logged||busy)return;
 busy=true;$("dealsRefresh").disabled=true;
 message("Actualisation des DEAL…");
 try{
  const result=await api("/health?dealList=1");
  if(!Array.isArray(result.deals))throw Error("réponse_incomplète");
  dgCenterOrigin=typeof result.centerOrigin==="string"?result.centerOrigin.trim():"";
  await dgFillVehicleInfo(result.deals);
  render(result.deals,result.paymentsEnabled===true);
  void dgRefreshDocCounts(result.deals);
  void dgLoadOptimization();
  void dgCheckReturnedPayment();
  message("");
  dgOpenDealFromNotification(result.deals);
 }catch(e){
  lastDeals=[];lastPaymentsEnabled=false;dgCenterOrigin="";
  $("dealsList").replaceChildren();
  dgHidePrivateDetails();
  if(e.message==="manual_distribution_not_activated")message("Attributions manuelles en préparation.");
  else if(["center_not_activated","center_link_invalid","center_not_active"].includes(e.message))message("Compte centre en attente de validation.");
  else message("DEAL momentanément indisponibles ("+e.message+").");
 }finally{busy=false;$("dealsRefresh").disabled=false}
}
function start(state){
 if(state.loading||started)return;
 started=true;
 if(!state.loggedIn){$("dealsPanel").hidden=true;return}
 logged=true;refresh();
}
window.addEventListener("dg-partner-view-changed",event=>{
 const view=String(event.detail?.view||"pending");
 if(view==="stats"&&logged){void dgLoadOptimization();return;}
 if(view!=="pending"&&view!=="all")return;
 currentView=view;
 if(logged)render(lastDeals,lastPaymentsEnabled);
});
$("dealsRefresh").addEventListener("click",refresh);
window.addEventListener("dealglass-center-activated",()=>{ if(logged)refresh(); });
subscribeMember(start);start(getMemberState());
setInterval(()=>{if(logged&&!document.hidden)void dgRefreshDocCounts();},60000);
document.addEventListener("visibilitychange",()=>{if(logged&&!document.hidden)void dgRefreshDocCounts();});
