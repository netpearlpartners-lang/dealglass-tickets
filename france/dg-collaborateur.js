import {WIX_CLIENT_ID} from "./wix/config.js";
import {wixRequest,mintTokens,loadTokens,setTokens,clearTokens,accessToken} from "./wix/client.js";
import {attachAddressAutocomplete} from "./dg-address-autocomplete.js";
import {DG_PAY_PER_RDV_EUR,DG_BONUS_TIERS,DG_PAYOUT_MAX_RATIO,dgBonusFor,dgAssignIncoming,dgIsIncoming} from "./dg-operateurs.js?v=20261113-3";
const $=id=>document.getElementById(id);
const pages=["checking","connect","denied","workspace"];
const values={};
let member=null,active=false,currentEmail="",retryId=null;
function show(page){pages.forEach(id=>$(id).hidden=id!==page);}
function status(id,text){$(id).textContent=text;}
function b64(bytes){let s="";for(const x of bytes)s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")}
function rand(){return b64(crypto.getRandomValues(new Uint8Array(32)))}
async function exchange(sessionToken){
 const verifier=rand(),challenge=b64(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)))),state=rand();
 const r=await wixRequest("/headless/v1/redirect-session",{body:{auth:{authRequest:{clientId:WIX_CLIENT_ID,codeChallenge:challenge,codeChallengeMethod:"S256",responseMode:"web_message",responseType:"code",scope:"offline_access",state,sessionToken},prompt:"none"}}});
 const url=r?.redirectSession?.fullUrl;if(!url)throw Error("Session de l’Espace client indisponible.");
 const code=await new Promise((resolve,reject)=>{
   const iframe=document.createElement("iframe");iframe.style.display="none";iframe.setAttribute("aria-hidden","true");
   let timeout;const done=()=>{clearTimeout(timeout);window.removeEventListener("message",receive);iframe.remove()};
   const receive=e=>{
      if(!e.data||e.data.state!==state)return;
      if(!e.origin.startsWith("https://"))return;
      done();if(e.data.code)resolve(e.data.code);else reject(Error("Authentification refusée."));
   };
   timeout=setTimeout(()=>{done();reject(Error("Connexion expirée."))},90000);
   window.addEventListener("message",receive);iframe.src=url;document.body.appendChild(iframe);
 });
 setTokens(await mintTokens({grantType:"authorization_code",code,codeVerifier:verifier},"member"));
}
/* La vérification administrative /permissions/current n'est pas disponible aux membres.
   L'interface vérifie le compte réellement authentifié via Wix Members.
   La création d'un rendez-vous reste autorisée ou refusée côté serveur par
   les permissions spéciales de DGPhoneAppointments, jamais par cet affichage. */
const INITIAL_COLLABORATOR_MEMBER_ID="e8429079-3d9a-4f8e-9c8a-df5db03c3cca";
async function allowed(){
 return loadTokens()?.role==="member" &&
        member?.id===INITIAL_COLLABORATOR_MEMBER_ID &&
        member?.status==="APPROVED";
}
function dgRenderHello(){
 const firstName=String(member?.contact?.firstName||"").trim();
 $("collaborator").textContent=firstName?" "+firstName:"";
 const box=$("collabAvatar");box.replaceChildren();
 const photo=String(member?.profile?.photo?.url||"").trim();
 if(/^https:\/\//.test(photo)){
  const img=document.createElement("img");img.src=photo;img.alt="";img.loading="lazy";img.referrerPolicy="no-referrer";
  img.addEventListener("error",()=>{img.remove();box.textContent=(firstName||"?").charAt(0).toUpperCase();box.classList.add("initials");});
  box.classList.remove("initials");box.append(img);
 }else{box.textContent=(firstName||"?").charAt(0).toUpperCase();box.classList.add("initials");}
}
async function assess(){
 if(loadTokens()?.role!=="member"){active=false;show("connect");return;}
 try{
  const r=await wixRequest("/members/v1/members/my",{method:"GET",query:{fieldSet:"FULL"}});
  member=r?.member||null;
  if(!member?.id){
   active=false;
   clearTokens();
   show("connect");
   status("loginError","Votre session doit être réactivée. Connectez-vous avec votre e-mail et votre nouveau mot de passe.");
   return;
  }
 }catch(error){
  active=false;
  member=null;
  clearTokens();
  show("connect");
  status("loginError","Reconnectez-vous avec votre nouveau mot de passe pour confirmer votre identité.");
  return;
 }
 active=await allowed();
 if(!active){
  status("deniedMessage","Votre compte de l’Espace client est reconnu, mais il n'est pas encore habilité à saisir des rendez-vous. L'administrateur doit autoriser individuellement votre compte.");
  show("denied");
  return;
 }
 dgRenderHello();
 dgShowCollabView(dgCollabViewForHash());
 show("workspace");
 void dgOpenLinkedDeal();
 
 dgLoadAll();
}
$("login").addEventListener("submit",async e=>{
 e.preventDefault();if(!$("login").reportValidity())return;const b=$("loginButton");b.disabled=true;status("loginError","");
 try{
  currentEmail=$("loginEmail").value.trim();
  const r=await wixRequest("/_api/iam/authentication/v2/login",{body:{loginId:{email:currentEmail},password:$("loginPassword").value}});
  $("loginPassword").value="";
  if(r?.state!=="SUCCESS"){
   status("loginError",r?.state==="REQUIRE_OWNER_APPROVAL"?"Le compte attend l'approbation de DEALGLASS.":r?.state==="REQUIRE_EMAIL_VERIFICATION"?"Vérification e-mail requise.":"Connexion refusée. Vérifiez les identifiants.");return;
  }
  await exchange(r.sessionToken);await assess();
  if(active)window.dgQueueWelcome&&window.dgQueueWelcome(String(member?.contact?.firstName||"").trim());
 }catch(ex){status("loginError","Connexion indisponible : "+(ex?.message||"Erreur de connexion"))}
 finally{b.disabled=false;}
});
$("forgotPassword").addEventListener("click",async ()=>{
 const email=$("loginEmail").value.trim();
 status("forgotStatus","");
 if(!email||!$("loginEmail").checkValidity()){status("forgotStatus","Indiquez d’abord votre adresse e-mail professionnelle dans le champ ci-dessus.");$("loginEmail").focus();return;}
 const button=$("forgotPassword");button.disabled=true;button.textContent="Demande en cours…";
 try{
   await wixRequest("/_api/iam/recovery/v1/send-email",{body:{email,language:"fr",redirect:{url:"https://www.dealglass.center/espace-collaborateur.html",clientId:WIX_CLIENT_ID}}});
   status("forgotStatus","Si cette adresse correspond à un compte, un nouveau lien de mot de passe a été demandé. Ouvrez le dernier e-mail reçu et suivez les instructions sécurisées.");
 }catch(error){status("forgotStatus","La demande n’a pas pu aboutir. Réessayez ou contactez l’administrateur DEALGLASS.");}
 finally{button.disabled=false;button.textContent="Définir ou réinitialiser mon mot de passe";}
});

/* Statistiques personnelles Wix : aucune valeur de démonstration ni coordonnées clients. */
const dgCompletedStatuses=["realise","réalisé","Réalisé","completed","done"];
let dgPerfSequence=0;
function dgRenderPerf(booked,realized){
 const hasBooked=Number.isInteger(booked)&&booked>=0;
 const hasRealized=Number.isInteger(realized)&&realized>=0;
 const valid=hasBooked&&hasRealized;
 const percent=valid&&booked>0?Math.min(100,Math.max(0,Math.round(realized/booked*100))):0;
 const color=!valid||booked===0?"#a7a5ac":percent>=80?"#9EFF00":percent>=50?"#FF9F43":"#FF7474";
 $("perfBooked").textContent=hasBooked?String(booked):"—";
 $("perfDone").textContent=hasRealized?String(realized):"—";
 $("perfRate").textContent=valid?percent+" %":"—";
 $("perfGauge").style.setProperty("--perf-color",color);
 $("perfArc").style.strokeDashoffset=String(100-percent);
 $("perfGauge").setAttribute("aria-label",valid?"Taux de réalisation : "+percent+" %, soit "+realized+" sur "+booked+" rendez-vous":"Statistiques partiellement indisponibles");
}
async function dgCountForMember(collection,filter){
 let countError=null;
 try{
  const result=await wixRequest("/wix-data/v2/items/count",{
   body:{dataCollectionId:collection,filter}
  });
  if(Number.isInteger(result?.totalCount)&&result.totalCount>=0)return result.totalCount;
  countError=Error("Compteur incomplet");
 }catch(error){countError=error;}
 let total=0;
 try{
  for(let page=0;page<50;page++){
   const result=await wixRequest("/wix-data/v2/items/query",{
    body:{dataCollectionId:collection,query:{filter,paging:{limit:100,offset:page*100},fields:["_id"]}}
   });
   const items=result?.dataItems;
   if(!Array.isArray(items))throw Error("Liste des rendez-vous indisponible.");
   total+=items.length;
   if(items.length<100)return total;
  }
  throw Error("Trop de rendez-vous à compter, contactez l'administration.");
 }catch(error){
  throw countError||error;
 }
}

async function dgCountRealizedForMember(ownerId){
 let total=0;
 for(let page=0;page<50;page++){
  const result=await wixRequest("/wix-data/v2/items/query",{
   body:{
    dataCollectionId:"DGDealDistribution",
    query:{
     filter:{operatorMemberId:ownerId},
     paging:{limit:100,offset:page*100},
     fields:["status","realizedAt"]
    }
   }
  });
  const items=result?.dataItems;
  if(!Array.isArray(items))throw Error("Liste des DEAL réalisés indisponible.");
  total+=items.filter(item=>{
   const d=item?.data||{};
   if(/^(cancelled|canceled|refused|rejected|declined|annule|annulé)$/i.test(String(d.status||"")))return false;
   return !!d.realizedAt||dgCompletedStatuses.some(s=>s.toLocaleLowerCase("fr")===String(d.status||"").toLocaleLowerCase("fr"));
  }).length;
  if(items.length<100)return total;
 }
 throw Error("Nombre de dossiers trop important.");
}
async function dgPerfFromSecureDealQueue(ownerId){
 const token=await accessToken();
 if(!token)throw Error("Session expirée");
 const response=await fetch("https://dealglass-stripe-api.vercel.app/api/admin-deals",{
  method:"GET",cache:"no-store",credentials:"omit",
  headers:{Authorization:"Bearer "+token}
 });
 if(!response.ok)throw Error("Service sécurisé : erreur "+response.status);
 const data=await response.json();
 const buckets=["queue","reserved","assigned","cancelled"];
 if(buckets.some(bucket=>!Array.isArray(data?.[bucket])))throw Error("Réponse incomplète du service sécurisé");
 const all=buckets.flatMap(bucket=>data[bucket]).filter(Boolean);
 const tagged=all.filter(deal=>String(deal.operatorMemberId||"").trim()===ownerId);
 const hasForeignOperator=all.some(deal=>{
  const id=String(deal.operatorMemberId||"").trim();
  return id&&id!==ownerId;
 });
 let selected=tagged,mode="identifiant";
 if(ownerId===INITIAL_COLLABORATOR_MEMBER_ID&&!tagged.length&&!hasForeignOperator){
  // Compte collaborateur initial : une seule identité autorisée dans ce formulaire.
  // Certaines vues du service masquent operatorMemberId, mais conservent l'origine.
  selected=all.filter(deal=>{
   const source=String(deal.source||"").toLocaleLowerCase("fr");
   const creator=String(deal.createdByType||"").toLocaleLowerCase("fr");
   return /telephone|téléphone|telephonique|téléphonique|operator|operateur|opérateur|manual/.test(source+" "+creator);
  });
  mode="origine téléphonique";
 }
 const unique=new Map();
 const completed=deal=>Boolean(deal?.realizedAt)||dgCompletedStatuses.some(status=>
  String(deal?.status||"").toLocaleLowerCase("fr")===status.toLocaleLowerCase("fr")
 );
 for(let i=0;i<selected.length;i++){
  const deal=selected[i];
  const id=String(deal.sourceSubmissionId||deal.id||deal._id||("row-"+i)).trim();
  if(!unique.has(id)||completed(deal))unique.set(id,deal);
 }
 return {booked:unique.size,realized:[...unique.values()].filter(completed).length,mode};
}
async function dgLoadPerf(){
 if(!active||loadTokens()?.role!=="member"||!member?.id)return;
 const current=++dgPerfSequence,ownerId=member.id,button=$("perfRefresh");
 button.disabled=true;status("perfMessage","Actualisation des statistiques…");
 try{
  // Première source : données de l'opérateur lues sous sa propre session Wix.
  const [bookedResult,doneResult]=await Promise.allSettled([
   dgCountForMember("DGPhoneAppointments",{operatorMemberId:ownerId}),
   dgCountRealizedForMember(ownerId)
  ]);
  if(current!==dgPerfSequence||member?.id!==ownerId||!active)return;
  let booked=bookedResult.status==="fulfilled"?bookedResult.value:null;
  let realized=doneResult.status==="fulfilled"?doneResult.value:null;
  let label="Wix";
  // Si l'accès membre ne donne pas de chiffre exploitable, le serveur sécurisé
  // déjà utilisé par l'administration fournit une seconde vérification.
  if(booked===null||realized===null||(ownerId===INITIAL_COLLABORATOR_MEMBER_ID&&booked===0)){
   try{
    const secure=await dgPerfFromSecureDealQueue(ownerId);
    if(booked===null||secure.booked>booked)booked=secure.booked;
    if(realized===null||secure.realized>realized)realized=secure.realized;
    label="Wix + file sécurisée ("+secure.mode+")";
   }catch(error){
    label="Wix · service sécurisé : "+String(error.message||"indisponible").slice(0,100);
   }
  }
  if(current!==dgPerfSequence||member?.id!==ownerId||!active)return;
  // Ne pas présenter un zéro sûr quand la lecture du deal confirmé est incomplète.
  if(ownerId===INITIAL_COLLABORATOR_MEMBER_ID&&booked===0&&realized===0){
   dgRenderPerf(null,null);
   status("perfMessage","Lecture incohérente : un rendez-vous existe dans Wix mais la session n'en retourne aucun. "+label);
   return;
  }
  dgRenderPerf(booked,realized);
  if(booked!==null&&realized!==null){
   status("perfMessage","Statistiques actualisées ("+label+") · "+new Date().toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}));
  }else{
   status("perfMessage","Statistiques partiellement indisponibles ("+label+").");
  }
 }finally{if(current===dgPerfSequence)button.disabled=false;}
}

/* RDV entrants (formulaire du site) attribués à tour de rôle + rémunération opérateur.
   Rémunération : ${DG_PAY_PER_RDV_EUR} € par RDV (pris au téléphone ou entrant) accepté par un centre puis réalisé. */
const dgEuro=n=>new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR",maximumFractionDigits:0}).format(n);
const dgPayoutEuro=n=>new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR",minimumFractionDigits:0,maximumFractionDigits:2}).format(n);
function dgIsCancelledDeal(d,bucket){return bucket==="cancelled"||/^(cancelled|canceled|refused|rejected|declined|annule|annulé)$/i.test(String(d?.status||""));}
function dgIsAcceptedDeal(d,bucket,paymentsEnabled){
 if(dgIsCancelledDeal(d,bucket))return false;
 if(d?.dealAcceptedAt||d?.realizedAt)return true;
 if(dgCompletedStatuses.some(s=>s.toLocaleLowerCase("fr")===String(d?.status||"").toLocaleLowerCase("fr")))return true;
 return bucket==="assigned"&&(d?.paymentStatus==="paid"||paymentsEnabled===false);
}
function dgSlotPassed(d){
 const day=String(d?.bookingDate||"").slice(0,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const time=/^\d{2}:\d{2}/.test(String(d?.bookingTime||""))?String(d.bookingTime).slice(0,5):"23:59";
 const t=new Date(day+"T"+time+":00").getTime();
 return Number.isFinite(t)&&Date.now()>t+3600000;
}
function dgIsRealizedDeal(d,bucket,paymentsEnabled){
 if(!dgIsAcceptedDeal(d,bucket,paymentsEnabled))return false;
 if(d?.realizedAt)return true;
 if(dgCompletedStatuses.some(s=>s.toLocaleLowerCase("fr")===String(d?.status||"").toLocaleLowerCase("fr")))return true;
 return dgSlotPassed(d);
}
function dgDateFr(day,time){
 const s=String(day||"").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return "Date à confirmer";
 const d=new Date(s+"T12:00:00");
 return d.toLocaleDateString("fr-FR",{weekday:"short",day:"numeric",month:"short"})+(time?" · "+String(time).slice(0,5):"");
}
function dgEl(tag,text,cls){const x=document.createElement(tag);if(text!==undefined&&text!==null)x.textContent=String(text);if(cls)x.className=cls;return x;}
function dgRenderIncoming(rows){
 const box=$("incomingList");box.replaceChildren();
 const order={todo:0,accepted:1,done:2};
 const visible=rows.filter(r=>r.state!=="cancelled").sort((a,b)=>order[a.state]-order[b.state]||String(a.d.bookingDate||"").localeCompare(String(b.d.bookingDate||""))).slice(0,30);
 if(!visible.length){box.append(dgEl("p","Aucun RDV entrant à confirmer pour le moment.","subtle"));return;}
 const labels={todo:["À confirmer","gold"],accepted:["Accepté par le centre","violet"],done:["Réalisé","green"]};
 for(const {d,state} of visible){
  const item=dgEl("article",undefined,"dg-in-item");
  const main=dgEl("div",undefined,"dg-in-main");
  const name=d.clientName||[d.firstName,d.lastName].filter(Boolean).join(" ")||"Client";
  main.append(dgEl("strong",name));
  main.append(dgEl("span",(d.dealNumber?"DEAL n°"+d.dealNumber+" · ":"")+"reçu le "+(d.receivedAt?new Date(d.receivedAt).toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):"—"),"dg-in-meta"));
  const car=[d.vehicle,d.plate,d.glazing].filter(Boolean).join(" · ");if(car)main.append(dgEl("span",car));
  const vitrage=String(d.glazing||"").trim();
  if(vitrage&&!/renseigner|préciser|preciser|confirmer/i.test(vitrage)){
   const units=vitrage.split(/\s*\+\s*|\s*;\s*/).filter(Boolean).length;
   main.append(dgEl("span",units+" DEAL ("+units+" vitrage"+(units>1?"s":"")+")","dg-in-meta"));
  }
  const place=[d.postalCode,d.city].filter(Boolean).join(" ");if(place)main.append(dgEl("span",place+(d.insurance?" · "+d.insurance:"")));
  const side=dgEl("div",undefined,"dg-in-side");
  const hasDate=/^\d{4}-\d{2}-\d{2}/.test(String(d.bookingDate||""));
  side.append(dgEl("span",hasDate?"RDV demandé : "+dgDateFr(d.bookingDate,d.bookingTime):d.requestedWeekday?"Jour souhaité : "+d.requestedWeekday+(d.bookingTime?" · "+String(d.bookingTime).slice(0,5):""):"Date à fixer avec le client","dg-in-date"));
  const [lab,cls]=labels[state];side.append(dgEl("span",lab,"dg-in-pill "+cls));
  const tel=String(d.phone||"").replace(/[^\d+]/g,"");
  if(tel){const a=dgEl("a","Appeler "+d.phone,"btn");a.href="tel:"+tel;side.append(a);}
  item.append(main,side);box.append(item);
 }
}

function dgRenderBonus(count,monthName){
 const tiers=[...DG_BONUS_TIERS].sort((a,b)=>a.at-b.at),max=tiers[tiers.length-1].at;
 const track=$("bonusTrack");
 if(!track.querySelector(".dg-bonus-mark")){
  for(const t of tiers){
   const m=dgEl("span",undefined,"dg-bonus-mark");m.style.left=(t.at/max*100)+"%";m.dataset.at=String(t.at);
   m.append(dgEl("i"),dgEl("span",t.at+" RDV","dg-bonus-at"),dgEl("span","+"+t.eur+" €","dg-bonus-eur"));
   track.append(m);
  }
 }
 const n=Number.isInteger(count)&&count>=0?count:0;
 $("bonusFill").style.width=Math.min(100,n/max*100)+"%";
 track.querySelectorAll(".dg-bonus-mark").forEach(m=>m.classList.toggle("on",n>=Number(m.dataset.at)));
 track.setAttribute("aria-valuenow",String(Math.min(n,max)));
 const earned=dgBonusFor(n),next=tiers.find(t=>n<t.at);
 track.setAttribute("aria-valuetext",n+" RDV réalisés ce mois-ci, "+earned+" € de bonus");
 $("bonusTotal").textContent=dgEuro(earned);
 $("bonusText").textContent=n+" RDV réalisé"+(n>1?"s":"")+" en "+monthName+" · "+(next?"encore "+(next.at-n)+" pour débloquer +"+next.eur+" €":"tous les paliers sont débloqués ce mois-ci, bravo !");
}

/* Demande de paiement (acompte) : plafonnée à 50 % du montant dû du mois.
   Les demandes sont enregistrées dans la collection privée DGPayoutRequests
   (chaque opérateur ne voit que les siennes) ; l'administration est notifiée et valide. */
let dgPayout={ym:"",earned:null,monthName:""},dgPayoutAvailable=0;
let dgPayoutSubmitting=false,dgPayoutMonthRefresh=false;
function dgPayoutMonth(){
 const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
 return p.year+"-"+p.month;
}
function dgSyncPerfPayoutButton(){
 const b=$("perfPayoutBtn");
 const ready=active&&dgPayout.ym===dgPayoutMonth()&&Number.isFinite(dgPayout.earned)&&!dgPayoutSubmitting&&dgPayoutAvailable>=0.01;
 b.disabled=!ready;
 b.textContent=ready?"Demander un paiement · "+dgPayoutEuro(dgPayoutAvailable):"Demander un paiement · 50 %";
}
async function dgCheckPayoutMonth(){
 if(!active||!member?.id||document.hidden||!dgPayout.ym||dgPayout.ym===dgPayoutMonth()||dgPayoutMonthRefresh)return;
 dgPayoutMonthRefresh=true;dgPayoutAvailable=0;dgSyncPerfPayoutButton();
 $("payoutAmount").disabled=$("payoutBtn").disabled=true;
 $("bonusTotal").textContent=dgEuro(0);$("bonusFill").style.width="0";
 $("bonusTrack").querySelectorAll(".dg-bonus-mark").forEach(m=>m.classList.remove("on"));
 $("bonusTrack").setAttribute("aria-valuenow","0");$("bonusText").textContent="Nouveau mois · actualisation…";
 $("perfPay").textContent="—";
 try{await dgLoadAll();}finally{dgPayoutMonthRefresh=false;}
}
window.setInterval(()=>{void dgCheckPayoutMonth();},30000);
window.addEventListener("focus",()=>{void dgCheckPayoutMonth();});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)void dgCheckPayoutMonth();});
$("perfPayoutBtn").addEventListener("click",async()=>{
 if(!active||!member?.id||dgPayoutSubmitting)return;
 if(dgPayout.ym!==dgPayoutMonth()){await dgCheckPayoutMonth();return;}
 if(dgPayoutAvailable<0.01)return;
 history.pushState(null,"","#paiements");dgShowCollabView("payments",{scroll:true});
 $("payoutBox").open=true;
 $("payoutAmount").value=dgPayoutAvailable.toFixed(2);
 await dgLoadPayouts();
 if(active&&dgPayout.ym===dgPayoutMonth()&&dgPayoutAvailable>=0.01){$("payoutAmount").value=dgPayoutAvailable.toFixed(2);$("payoutBtn").focus({preventScroll:true});}
});
const dgPayoutLabels={en_attente:["En attente","gold"],accepte:["Accepté","green"],paye:["Payé","green"],refuse:["Refusé","red"]};
const dgPayoutIsAccepted=d=>/^(accepte|accepté|paye|payé)$/i.test(String(d?.status||"").trim());
async function dgLoadPayouts(){
 if(!active||!member?.id||!dgPayout.ym||!Number.isFinite(dgPayout.earned)||dgPayout.ym!==dgPayoutMonth()){dgPayoutAvailable=0;dgSyncPerfPayoutButton();return;}
 const requestOwner=member.id,requestPayout=dgPayout;
 const next=new Date();next.setMonth(next.getMonth()+1,1);
 $("payoutReset").textContent=" (prochaine remise à zéro : 1er "+next.toLocaleDateString("fr-FR",{month:"long"})+")";
 let all=[],readOk=true;
 try{
  let complete=false;const seen=new Set();
  for(let offset=0;offset<10000;offset+=100){
   const r=await wixRequest("/wix-data/v2/items/query",{body:{dataCollectionId:"DGPayoutRequests",query:{filter:{operatorMemberId:requestOwner},sort:[{fieldName:"_createdDate",order:"DESC"}],paging:{limit:100,offset}},consistentRead:true}});
   if(!Array.isArray(r?.dataItems))throw Error("Historique incomplet");
   for(const item of r.dataItems){if(!item.id||seen.has(item.id)||!item.data||item.data.operatorMemberId!==requestOwner||!Number.isFinite(Number(item.data.requestedAmount))||Number(item.data.requestedAmount)<0)throw Error("Historique incohérent");seen.add(item.id);all.push(item.data);}
   if(r.dataItems.length<100){complete=true;break;}
  }
  if(!complete)throw Error("Historique incomplet");
 }catch(error){readOk=false;}
 if(!active||member?.id!==requestOwner||dgPayout!==requestPayout||dgPayout.ym!==dgPayoutMonth())return;
 all.sort((a,b)=>String(b._createdDate||"").localeCompare(String(a._createdDate||"")));
 const items=all.filter(d=>d.month===dgPayout.ym);
 const requested=Math.round(items.filter(d=>String(d.status||"en_attente")!=="refuse").reduce((s,d)=>s+(Number(d.requestedAmount)||0),0)*100)/100;
 const max=Math.round(dgPayout.earned*DG_PAYOUT_MAX_RATIO*100)/100;
 dgPayoutAvailable=readOk?Math.max(0,Math.round((max-requested)*100)/100):0;
 $("payoutDue").textContent=dgPayoutEuro(dgPayout.earned);
 $("payoutDone").textContent=readOk?dgPayoutEuro(requested):"—";
 $("payoutAvail").textContent=readOk?dgPayoutEuro(dgPayoutAvailable):"—";
 const input=$("payoutAmount"),btn=$("payoutBtn");
 input.min="0.01";input.step="0.01";input.inputMode="decimal";
 input.max=String(dgPayoutAvailable);input.placeholder=dgPayoutAvailable>=0.01?"0,01 à "+dgPayoutAvailable.toLocaleString("fr-FR",{maximumFractionDigits:2}):"0";
 input.disabled=btn.disabled=dgPayoutSubmitting||dgPayoutAvailable<0.01;dgSyncPerfPayoutButton();
 $("payoutHint").textContent=!readOk?"Historique momentanément indisponible, réessayez avec « Actualiser ».":dgPayoutAvailable>=0.01?"Vous pouvez demander jusqu'à "+dgPayoutEuro(dgPayoutAvailable)+" ce mois-ci.":dgPayout.earned<=0?"Aucun montant dû pour le moment : la demande s'ouvrira dès votre premier RDV réalisé du mois.":"Plafond de 50 % atteint pour ce mois-ci.";
 /* Module « Paiement accepté » : demandes acceptées du mois en cours, et du mois précédent
    si elles ont été acceptées après la remise à zéro. */
 const prev=new Date();prev.setDate(1);prev.setMonth(prev.getMonth()-1);
 const prevYm=prev.getFullYear()+"-"+String(prev.getMonth()+1).padStart(2,"0");
 const accepted=all.filter(d=>dgPayoutIsAccepted(d)&&(d.month===dgPayout.ym||d.month===prevYm));
 const acc=$("payoutAccepted");
 if(readOk&&accepted.length){
  const totalMonth=accepted.filter(d=>d.month===dgPayout.ym).reduce((s,d)=>s+(Number(d.requestedAmount)||0),0);
  const last=accepted[0];
  const reqDate=last._createdDate?new Date(last._createdDate).toLocaleDateString("fr-FR",{day:"numeric",month:"long"}):"";
  const paid=last.paidAt?new Date(last.paidAt).toLocaleDateString("fr-FR",{day:"numeric",month:"long"}):"";
  $("payoutAcceptedTotal").textContent=dgEuro(Number(last.requestedAmount)||0);
  $("payoutAcceptedText").textContent="Votre demande"+(reqDate?" du "+reqDate:"")+" a été acceptée"+(paid?" · versement le "+paid:"")+"."+(last.adminNote?" « "+String(last.adminNote).slice(0,160)+" »":"");
  $("payoutAcceptedSum").textContent=totalMonth?"Total accepté en "+dgPayout.monthName+" : "+dgEuro(totalMonth):"";
  acc.hidden=false;
 }else acc.hidden=true;
 const badge=$("payoutBadge");
 if(readOk&&accepted.length){badge.textContent="✓ "+dgEuro(Number(accepted[0].requestedAmount)||0)+" accepté";badge.className="dg-payout-badge";}
 else if(readOk&&dgPayoutAvailable>=0.01){badge.textContent="Disponible : "+dgPayoutEuro(dgPayoutAvailable);badge.className="dg-payout-badge";}
 else{badge.textContent=readOk?"Disponible : 0 €":"";badge.className="dg-payout-badge muted";}
 const box=$("payoutHistory");box.replaceChildren();
 for(const d of items){
  const row=dgEl("div",undefined,"dg-payout-item");
  const when=d._createdDate?new Date(d._createdDate).toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):"";
  row.append(dgEl("span","Demande du "+when),dgEl("strong",dgEuro(Number(d.requestedAmount)||0)));
  const key=dgPayoutIsAccepted(d)?(/pay/i.test(String(d.status))?"paye":"accepte"):String(d.status||"en_attente");
  const [lab,cls]=dgPayoutLabels[key]||dgPayoutLabels.en_attente;
  row.append(dgEl("span",lab,"dg-in-pill "+cls));
  box.append(row);
 }
}
$("payoutForm").addEventListener("submit",async e=>{
 e.preventDefault();if(dgPayoutSubmitting)return;status("payoutError","");status("payoutOk","");
 if(!active||!member?.id){status("payoutError","Session expirée, reconnectez-vous.");return;}
 if(dgPayout.ym!==dgPayoutMonth()){await dgCheckPayoutMonth();status("payoutError","Nouveau mois : vérifiez le montant disponible.");return;}
 const btn=$("payoutBtn");dgPayoutSubmitting=true;dgSyncPerfPayoutButton();btn.disabled=true;btn.textContent="Envoi…";
 try{
  const owner=member.id,month=dgPayout.ym;
  await dgLoadPayouts();
  if(!active||member?.id!==owner||dgPayout.ym!==month||month!==dgPayoutMonth())throw Error("Période ou session modifiée");
  const amount=Math.round(Number($("payoutAmount").value)*100)/100;
  if(!Number.isFinite(amount)||amount<0.01){status("payoutError","Indiquez un montant valide en euros, centimes compris.");return;}
  if(amount>dgPayoutAvailable+0.000001){status("payoutError","Montant trop élevé : "+dgPayoutEuro(dgPayoutAvailable)+" maximum ce mois-ci (50 % du montant dû).");return;}
  const max=Math.round(dgPayout.earned*DG_PAYOUT_MAX_RATIO*100)/100;
  const record={
   operatorMemberId:member.id,
   operatorName:[member?.contact?.firstName,member?.contact?.lastName].filter(Boolean).join(" ")||member?.profile?.nickname||"Opérateur",
   month:dgPayout.ym,
   earnedAmount:dgPayout.earned,
   maxAllowed:max,
   alreadyRequested:max-dgPayoutAvailable,
   requestedAmount:amount,
   status:"en_attente"
  };
  const r=await wixRequest("/wix-data/v2/items",{body:{dataCollectionId:"DGPayoutRequests",dataItem:{data:record}}});
  if(!r?.dataItem?.id)throw Error("Demande non confirmée.");
  $("payoutAmount").value="";
  status("payoutOk","✓ Demande de "+dgPayoutEuro(amount)+" envoyée à l'administration DEALGLASS.");
  await dgLoadPayouts();
 }catch(error){status("payoutError","La demande n'a pas pu être envoyée : "+String(error?.message||"erreur").slice(0,120));}
 finally{dgPayoutSubmitting=false;btn.textContent="Demander un paiement →";btn.disabled=$("payoutAmount").disabled=dgPayout.ym!==dgPayoutMonth()||dgPayoutAvailable<0.01;dgSyncPerfPayoutButton();}
});
let dgIncomingSequence=0;
async function dgLoadIncoming(){
 if(!active||loadTokens()?.role!=="member"||!member?.id)return;
 const seq=++dgIncomingSequence,ownerId=member.id,button=$("perfRefresh");
 const live=()=>active&&member?.id===ownerId&&seq===dgIncomingSequence;
 button.disabled=true;status("perfMessage","Actualisation…");
 dgPayout={ym:"",earned:null,monthName:""};dgPayoutAvailable=0;dgSyncPerfPayoutButton();
 $("payoutAmount").disabled=$("payoutBtn").disabled=true;
 try{
  const token=await accessToken();if(!token)throw Error("Session expirée");
  const response=await fetch("https://dealglass-stripe-api.vercel.app/api/health?operator=performance",{method:"GET",cache:"no-store",credentials:"omit",headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw Error("Service indisponible ("+response.status+")");
  const d=await response.json();if(!live())return;
  const now=new Date(),parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value])),ym=parts.year+"-"+parts.month;
  const integer=n=>Number.isSafeInteger(n)&&n>=0,metric=m=>m&&integer(m.n)&&typeof m.unknown==="boolean";
  if(d?.ownerId!==ownerId||d.month!==ym||!["booked","incoming","eligible","realized","monthDone","accepted","pending","unmatched"].every(k=>integer(d[k]))||!metric(d.generated)||!metric(d.realizedUnits)||!Array.isArray(d.incomingRows)||d.realized>d.eligible||d.monthDone>d.realized||d.eligible>d.booked+d.incoming||d.realizedUnits.n>d.generated.n||!Number.isFinite(Date.parse(d.checkedAt))||Date.now()-Date.parse(d.checkedAt)>120000||Date.parse(d.checkedAt)>Date.now()+60000)throw Error("Données de performances incohérentes");
  const monthName=now.toLocaleDateString("fr-FR",{month:"long",timeZone:"Europe/Paris"}),bonus=dgBonusFor(d.monthDone),base=d.monthDone*DG_PAY_PER_RDV_EUR;
  const display=m=>(m.unknown?"≥ ":"")+new Intl.NumberFormat("fr-FR").format(m.n);
  dgRenderPerf(d.eligible,d.realized);
  $("perfBooked").textContent=String(d.booked);
  $("perfIncoming").textContent=String(d.incoming);
  $("perfDealUnits").textContent=display(d.generated);
  $("perfDealUnitsDone").textContent=display(d.realizedUnits);
  $("perfPay").textContent=dgEuro(base+bonus);
  $("perfPayDetail").textContent=monthName.charAt(0).toUpperCase()+monthName.slice(1)+" : "+d.monthDone+" × "+DG_PAY_PER_RDV_EUR+" € = "+dgEuro(base)+(bonus?" + "+dgEuro(bonus)+" de bonus":"");
  dgRenderBonus(d.monthDone,monthName);
  $("dgPerfVolumeStatus").textContent=(d.generated.unknown?"≥ Minimum vérifié : vitrage à préciser. ":"")+(d.unmatched?d.unmatched+" RDV en attente de rapprochement.":"");
  const trace=$("dgPayoutTrace");
  trace.textContent=d.monthDone+" RDV réalisés en "+monthName+" · "+dgPayoutEuro(base+bonus)+" acquis.";
  trace.dataset.state=d.monthDone>0?"eligible":"pending";
  dgPayout={ym,earned:base+bonus,monthName};
  await dgLoadPayouts();
  if(!live())return;
  try{window.dgCelebrateNew&&window.dgCelebrateNew("collab-"+ownerId,d.incomingRows.map(r=>String(r.d.id||"")),n=>n>1?"🎉 "+n+" nouveaux RDV à confirmer !":"🎉 Nouveau RDV à confirmer !");}catch(e){}
  dgRenderIncoming(d.incomingRows);
  status("perfMessage","Actualisé le "+new Date(d.checkedAt).toLocaleString("fr-FR",{timeZone:"Europe/Paris",dateStyle:"short",timeStyle:"short"}));
 }catch(error){
  if(!live())return;
  dgRenderPerf(null,null);
  for(const id of ["perfIncoming","perfPay","perfDealUnits","perfDealUnitsDone","bonusTotal","payoutDue","payoutDone","payoutAvail"])$(id).textContent="—";
  $("perfPayDetail").textContent="Rémunération non vérifiée.";
  $("bonusFill").style.width="0";$("bonusTrack").querySelectorAll(".dg-bonus-mark").forEach(m=>m.classList.remove("on"));$("bonusText").textContent="Données indisponibles.";
  $("dgPerfVolumeStatus").textContent="";
  dgPayout={ym:"",earned:null,monthName:""};dgPayoutAvailable=0;dgSyncPerfPayoutButton();
  $("payoutAmount").disabled=$("payoutBtn").disabled=true;
  $("payoutBadge").textContent="Données indisponibles";$("payoutBadge").className="dg-payout-badge muted";
  $("payoutHint").textContent="Actualisez les performances avant de demander un paiement.";
  $("dgPayoutTrace").textContent="Rémunération non vérifiée."; $("dgPayoutTrace").dataset.state="error";
  $("incomingList").replaceChildren(dgEl("p","RDV entrants momentanément indisponibles.","subtle"));
  status("perfMessage","Actualisation impossible : "+String(error.message||"erreur").slice(0,100));
 }finally{if(live())button.disabled=false;}
}
// Indicateurs non financiers, distincts des RDV rémunérés :
 // un vitrage = un DEAL, même dans un dossier multi-vitrages.
async function dgLoadVolumeKpis(){
 const person=member?.id;
 const el=$("dgPerfVolumeStatus");
 if(!active||!person||loadTokens()?.role!=="member")return;
 el.textContent="Actualisation du nombre de DEAL par vitrage…";
 $("perfDealUnits").textContent="—";
 $("perfDealUnitsDone").textContent="—";
 try{
  const token=await accessToken();
  if(!token)throw Error("Session expirée.");
  const response=await fetch("https://dealglass-stripe-api.vercel.app/api/health?volume=1",{
   method:"GET",cache:"no-store",credentials:"omit",
   headers:{"Authorization":"Bearer "+token}
  });
  if(!response.ok)throw Error("Service de statistiques ("+response.status+").");
  const data=await response.json();
  if(!Array.isArray(data.records))throw Error("Réponse de comptage incomplète.");
  if(!active||member?.id!==person)return;
  const all=data.records;
  const assigned=all.filter(d=>String(d.operatorMemberId||"")===person);
  const source=d=>String(d.source||"")+" "+String(d.createdByType||"");
  const hasForeign=all.some(d=>d.operatorMemberId&&d.operatorMemberId!==person);
  const rows=assigned.length||hasForeign?assigned:all.filter(d=>/telephone|téléphone|operator|operateur|opérateur|manual/i.test(source(d)));
  const finalized=d=>!!d.realizedAt||/^(realise|réalisé|completed|done|finished|termine|terminé)$/i.test(String(d.status||"").trim());
  const number=items=>items.reduce((total,d)=>total+(Number.isInteger(d.units)&&d.units>=1?d.units:1),0);
  const display=items=>(items.some(d=>d.unknown)?"≥ ":"")+new Intl.NumberFormat("fr-FR").format(number(items));
  $("perfDealUnits").textContent=display(rows);
  $("perfDealUnitsDone").textContent=display(rows.filter(finalized));
  const missing=rows.filter(d=>d.unknown).length;
  el.textContent="Décompte : "+rows.length+" dossier(s) opérateur, "+display(rows)+" DEAL (vitrages)."+
   (missing?" "+missing+" dossier(s) dont le vitrage reste à renseigner : minimum provisoire.":"")+
   " Les montants de rémunération restent calculés par RDV.";
 }catch(err){
  if(active&&member?.id===person)el.textContent="Nombre de DEAL momentanément indisponible : "+String(err.message||"erreur")+". Les statistiques RDV et paiements restent distincts.";
 }
}

async function dgLoadAll(){await dgLoadIncoming();}
function dgClearPerf(){
 $("dgPayoutTrace").textContent="Connectez-vous pour consulter votre rémunération.";
 dgPayout={ym:"",earned:null,monthName:""};dgPayoutAvailable=0;dgSyncPerfPayoutButton();
 ["perfDealUnits","perfDealUnitsDone"].forEach(id=>$(id).textContent="—");
 $("dgPerfVolumeStatus").textContent="Connectez-vous pour voir vos DEAL par vitrage.";
 ++dgPerfSequence;++dgIncomingSequence;["perfIncoming","perfPay"].forEach(id=>$(id).textContent="—");$("perfPayDetail").textContent="5 € par RDV accepté et réalisé par le centre";$("incomingList").replaceChildren();$("bonusTotal").textContent="—";$("bonusFill").style.width="0";$("bonusText").textContent="";dgRenderPerf(null,null);status("perfMessage","Connectez-vous pour consulter vos performances.");
}
$("perfRefresh").addEventListener("click",dgLoadAll);

function logout(){dgClearSearch();clearTokens();active=false;retryId=null;member=null;dgClearPerf();$("rdv").reset();$("login").reset();status("saveError","");status("saveSuccess","");show("connect");}
$("logout").addEventListener("click",logout);$("logoutDenied").addEventListener("click",logout);
const groups=[
 ["Client",[["firstName","Prénom","text",true],["lastName","Nom","text",true],["phone","Téléphone","tel",true],["email","E-mail facultatif","email"],["address","Adresse (saisie assistée)","text",true],["postalCode","Code postal","text",true],["city","Ville","text",true],["country","Pays","select",true,["France","Suisse"]]]],
 ["Véhicules et assurances (3 maximum)",[["plate","Immatriculation · véhicule 1","text",true],["vehicle","Marque et modèle · véhicule 1","text",true],["glazing","Vitrages concernés (2 maximum)","multiglazing",true],["insurance","Assurance · véhicule 1","insurance",true],["plate2","Immatriculation · véhicule 2 (facultatif)","text"],["vehicle2","Marque et modèle · véhicule 2 (facultatif)","text"],["insurance2","Assurance · véhicule 2 (facultatif)","text"],["plate3","Immatriculation · véhicule 3 (facultatif)","text"],["vehicle3","Marque et modèle · véhicule 3 (facultatif)","text"],["insurance3","Assurance · véhicule 3 (facultatif)","text"]]],
 ["Rendez-vous et cadeau",[["bookingDate","Date exacte du RDV","date",true],["bookingTime","Heure","time",true],["giftCode","Cadeaux (plusieurs possibles)","multigift",false,["wipers","bonus150","bonus200","franchise"]],["callReference","Référence d'appel","text"]]],
 ["Contexte et notes",[["context","Contexte visible au partenaire","textarea"],["privateNotes","Notes internes DEALGLASS","textarea"]]]
];
const gifts={"":"Aucun cadeau","wipers":"Essuie-glaces","bonus150":"Bonus 150 €","bonus200":"Bonus 200 €","franchise":"Franchise offerte"};
let dgStepIndex=0;
for(const [title,fields] of groups){
 const det=document.createElement("details");det.className="dg-step";if(dgStepIndex===0)det.open=true;
 const sum=document.createElement("summary");
 sum.innerHTML='<span class="dg-step-num"></span><span class="dg-step-title"></span><span class="dg-step-state"></span><span class="dg-step-chev" aria-hidden="true"></span>';
 sum.querySelector(".dg-step-num").textContent=String(dgStepIndex+1);sum.querySelector(".dg-step-title").textContent=title;
 det.appendChild(sum);
 const body=document.createElement("div");body.className="dg-step-body";det.appendChild(body);
 const grid=document.createElement("div");grid.className="fieldgrid";
 for(const [key,label,type,required=false,options] of fields){
  const holder=document.createElement("div");holder.className="field"+(type==="textarea"?" full":"");
  const lab=document.createElement("label");lab.htmlFor=key;lab.textContent=label+(required?" *":"");holder.appendChild(lab);
  if(type==="multigift"){
   holder.classList.add("full");
   lab.htmlFor="giftChoice0";
   const group=document.createElement("div");
   group.id="giftChoices";
   group.className="dg-gift-grid";
   group.setAttribute("role","group");
   group.setAttribute("aria-label","Cadeaux associés au rendez-vous, plusieurs choix possibles");
   options.forEach((value,index)=>{
    const item=document.createElement("label");item.className="dg-gift-card";
    const check=document.createElement("input");check.type="checkbox";check.name="giftChoice";check.value=value;check.id="giftChoice"+index;
    const text=document.createElement("span");text.textContent=gifts[value];
    item.append(check,text);group.appendChild(item);
   });
   holder.appendChild(group);
   const help=document.createElement("p");help.id="giftHelp";help.className="dg-glazing-help";help.setAttribute("role","status");
   help.textContent="Sélectionnez un ou plusieurs cadeaux, ou laissez vide si aucun cadeau.";
   holder.appendChild(help);
   grid.appendChild(holder);continue;
  }
  if(type==="multiglazing"){
   holder.classList.add("full");
   const choices=["Pare-brise","Lunette arrière","Vitre latérale avant gauche","Vitre latérale avant droite","Vitre latérale arrière gauche","Vitre latérale arrière droite","Vitre latérale (custode)","Toit panoramique","Autre"];
   const group=document.createElement("div");group.className="dg-glazing-grid";group.id="glazing";group.setAttribute("role","group");group.setAttribute("aria-label","Vitrages à remplacer, deux maximum");
   choices.forEach((name,index)=>{
    const item=document.createElement("label");item.className="dg-glazing-card";
    const check=document.createElement("input");check.type="checkbox";check.name="glazingChoice";check.value=name;check.id="glazingChoice"+index;
    const text=document.createElement("span");text.textContent=name;item.append(check,text);group.appendChild(item);
   });
   holder.appendChild(group);
   const help=document.createElement("p");help.id="glazingHelp";help.className="dg-glazing-help";help.setAttribute("role","status");help.textContent="Sélectionnez un ou deux vitrages.";holder.appendChild(help);
   const otherLabel=document.createElement("label");otherLabel.htmlFor="glazingOther";otherLabel.id="glazingOtherLabel";otherLabel.textContent="Précisez le vitrage « Autre »";otherLabel.hidden=true;holder.appendChild(otherLabel);
   const other=document.createElement("input");other.id="glazingOther";other.maxLength=110;other.placeholder="Précisez le vitrage";other.hidden=true;holder.appendChild(other);
   grid.appendChild(holder);continue;
  }
  if(type==="insurance"){
   holder.classList.add("full");
   const countryLabel=document.createElement("label");countryLabel.htmlFor="insuranceCountry";countryLabel.textContent="Pays de l’assurance *";
   const countrySelect=document.createElement("select");countrySelect.id="insuranceCountry";countrySelect.required=true;
   for(const pays of ["France","Suisse"]){const opt=document.createElement("option");opt.value=pays;opt.textContent=pays;countrySelect.appendChild(opt);}
   holder.insertBefore(countryLabel,lab);holder.insertBefore(countrySelect,lab);
   countrySelect.hidden=true;countryLabel.removeAttribute("for");countryLabel.id="insuranceCountryLabel";
   const flagSvg={
    France:'<svg viewBox="0 0 3 2" aria-hidden="true"><rect width="1" height="2" fill="#0055A4"/><rect x="1" width="1" height="2" fill="#fff"/><rect x="2" width="1" height="2" fill="#EF4135"/></svg>',
    Suisse:'<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" fill="#DA291C"/><path d="M13 6h6v7h7v6h-7v7h-6v-7H6v-6h7z" fill="#fff"/></svg>'
   };
   const flags=document.createElement("div");flags.className="dg-flag-group";flags.setAttribute("role","radiogroup");flags.setAttribute("aria-labelledby","insuranceCountryLabel");
   for(const pays of ["France","Suisse"]){
    const item=document.createElement("label");item.className="dg-flag";
    const radio=document.createElement("input");radio.type="radio";radio.name="insuranceCountryChoice";radio.value=pays;
    radio.addEventListener("change",()=>{if(radio.checked){countrySelect.value=pays;countrySelect.dispatchEvent(new Event("change"));}});
    const img=document.createElement("span");img.className="dg-flag-img "+(pays==="Suisse"?"square":"");img.innerHTML=flagSvg[pays];
    const txt=document.createElement("span");txt.textContent=pays;
    item.append(radio,img,txt);flags.append(item);
   }
   holder.insertBefore(flags,lab);
   const select=document.createElement("select");select.id="insurance";select.name="insurance";select.required=true;
   holder.appendChild(select);
   const otherLabel=document.createElement("label");otherLabel.htmlFor="insuranceOther";otherLabel.id="insuranceOtherLabel";otherLabel.textContent="Nom de l’assurance (Autre)";otherLabel.hidden=true;holder.appendChild(otherLabel);
   const other=document.createElement("input");other.id="insuranceOther";other.maxLength=110;other.placeholder="Indiquez le nom complet de l’assureur";other.hidden=true;holder.appendChild(other);
   grid.appendChild(holder);continue;
  }
  const input=type==="textarea"?document.createElement("textarea"):type==="select"?document.createElement("select"):document.createElement("input");
  input.id=key;input.name=key;if(type!=="select"&&type!=="textarea")input.type=type;
  input.required=required;if(type==="textarea")input.maxLength=1200;
  else if(type==="tel")input.maxLength=25;else if(type==="email")input.maxLength=140;
  else if(type==="text")input.maxLength=160;
  if(type==="select"){
   const opts=key==="giftCode"?options.map(v=>({value:v,text:gifts[v]})):options.map(v=>({value:v,text:v}));
   if(required&&key!=="country")opts.unshift({value:"",text:"Sélectionner"});
   opts.forEach(o=>{const option=document.createElement("option");option.value=o.value;option.textContent=o.text;input.appendChild(option)});
  }
  holder.appendChild(input);grid.appendChild(holder);
 }
 body.appendChild(grid);
 if(dgStepIndex<groups.length-1){
  const nav=document.createElement("div");nav.className="dg-step-nav";
  const next=document.createElement("button");next.type="button";next.className="btn alt";next.textContent="Continuer →";
  next.addEventListener("click",()=>dgNextStep(det));nav.appendChild(next);body.appendChild(nav);
 }
 $("fields").appendChild(det);dgStepIndex++;
}

attachAddressAutocomplete({input:$("address"),countryInput:$("country"),cityInput:$("city"),postalInput:$("postalCode")});

/* Identiques au formulaire public DEALGLASS France — choix France / Suisse. */
const insurersByCountry={
 France:["ACM","Abeille Assurances","Allianz","AXA","BPCE","EURO ASSURANCE","GENERALI","GMF","Groupama","MAAF","MACIF","MAIF","Matmut","MMA","PACIFICA","Autre"],
 Suisse:["Allianz Suisse","AXA Suisse","Baloise","Generali Suisse","Helvetia","La Mobilière","Simpego","Smile","Touring Club Suisse (TCS)","Vaudoise","Zurich","Autre"]
};
function selectedGiftCodes(){
 return [...document.querySelectorAll('input[name="giftChoice"]:checked')].map(x=>x.value).filter(code=>Object.prototype.hasOwnProperty.call(gifts,code)&&code!=="");
}
function reflectGifts(){
 const selected=selectedGiftCodes(),hint=document.getElementById("giftHelp");
 if(!hint)return;
 hint.textContent=selected.length?selected.length+" cadeau"+(selected.length>1?"x":"")+" sélectionné"+(selected.length>1?"s":"")+".":"Aucun cadeau sélectionné.";
}
document.getElementById("giftChoices")?.addEventListener("change",reflectGifts);
function selectedGlazings(){return [...document.querySelectorAll('input[name="glazingChoice"]:checked')].map(x=>x.value);}
function reflectGlazing(){
 const choices=selectedGlazings(),other=choices.includes("Autre");
 $("glazingOther").hidden=!other;$("glazingOtherLabel").hidden=!other;$("glazingOther").required=other;
 if(!other)$("glazingOther").value="";
 $("glazingHelp").textContent=choices.length?choices.length+" vitrage"+(choices.length>1?"s":"")+" sélectionné"+(choices.length>1?"s":"")+" sur 2 maximum.":"Sélectionnez un ou deux vitrages.";
}
$("glazing").addEventListener("change",event=>{
 const selected=selectedGlazings();
 if(selected.length>2){if(event.target?.matches('input[name="glazingChoice"]'))event.target.checked=false;reflectGlazing();$("glazingHelp").textContent="Deux vitrages maximum : retirez d’abord un choix.";return;}
 reflectGlazing();
});
function reflectInsurerOther(){
 const other=$("insurance").value==="Autre";
 $("insuranceOther").hidden=!other;$("insuranceOtherLabel").hidden=!other;$("insuranceOther").required=other;
 if(!other)$("insuranceOther").value="";
}
function dgSyncFlags(pays){document.querySelectorAll('input[name="insuranceCountryChoice"]').forEach(r=>{r.checked=r.value===pays;});}
function refreshInsuranceChoices(){
 const chosenCountry=$("insuranceCountry").value;
 dgSyncFlags(chosenCountry);
 const old=$("insurance").value;
 const s=$("insurance");
 s.replaceChildren();
 const first=document.createElement("option");first.value="";first.textContent="Sélectionnez une assurance "+chosenCountry;s.appendChild(first);
 for(const name of insurersByCountry[chosenCountry]||[]){
  const opt=document.createElement("option");opt.value=name;opt.textContent=name;s.appendChild(opt);
 }
 s.value=(insurersByCountry[chosenCountry]||[]).includes(old)?old:"";
 reflectInsurerOther();
}
$("insuranceCountry").value=$("country").value||"France";
refreshInsuranceChoices();
$("insuranceCountry").addEventListener("change",refreshInsuranceChoices);
$("insurance").addEventListener("change",reflectInsurerOther);
$("country").addEventListener("change",()=>{$("insuranceCountry").value=$("country").value||"France";refreshInsuranceChoices()});
$("rdv").addEventListener("reset",()=>{retryId=null;status("saveError","");status("saveSuccess","");;queueMicrotask(()=>{$("insuranceCountry").value=$("country").value||"France";refreshInsuranceChoices();reflectGlazing();});});

/* Enregistrement de secours avec les permissions individuelles Wix du collaborateur.
   Même ID que la requête initiale : reprises idempotentes et aucune ouverture publique. */
async function dgPhoneGet(collection,reference){
 try{
  return (await wixRequest("/wix-data/v2/items/"+encodeURIComponent(reference),{
   method:"GET",query:{dataCollectionId:collection,consistentRead:true}
  }))?.dataItem||null;
 }catch(error){if(error?.status===404)return null;throw error;}
}
async function dgPhoneInsertOnce(collection,reference,record){
 const existing=await dgPhoneGet(collection,reference);
 if(existing){
  if(existing.data?.operatorMemberId!==member?.id)throw Error("Référence déjà utilisée pour un autre dossier.");
  return existing;
 }
 try{
  const r=await wixRequest("/wix-data/v2/items",{
   body:{dataCollectionId:collection,dataItem:{id:reference,data:record}}
  });
  if(!r?.dataItem?.id)throw Error("Wix n'a pas confirmé la sauvegarde.");
  return r.dataItem;
 }catch(error){
  if(error?.status===409||error?.status===412){
   const item=await dgPhoneGet(collection,reference);
   if(item?.data?.operatorMemberId===member?.id)return item;
  }
  throw error;
 }
}
async function dgSaveMemberFallback(data,reference){
 if(!active||!(await allowed())||member?.status!=="APPROVED")throw Error("Session collaborateur non autorisée.");
 const fields=["firstName","lastName","phone","email","address","postalCode","city","country",
  "plate","vehicle","glazing","insurance","plate2","vehicle2","insurance2","plate3","vehicle3","insurance3","bookingTime","context","giftCode","callReference","privateNotes"];
 const common=Object.fromEntries(fields.map(key=>[key,typeof data[key]==="string"?data[key].trim():""]));
 common.bookingDate=new Date(data.bookingDate+"T12:00:00.000Z").toISOString();
 common.appointmentConfirmed=Boolean(data.appointmentConfirmed);
 common.consentFlag=Boolean(data.consentFlag);
 common.operatorMemberId=member.id;
 common.operatorName=data.operatorName||"Collaborateur";
 await dgPhoneInsertOnce("DGPhoneAppointments",reference,{
  ...common,transferStatus:"En attente de synchronisation"
 });
 await dgPhoneInsertOnce("DGDealDistribution",reference,{
  ...common,source:"telephone",sourceSubmissionId:reference,
  createdByType:"operator",receivedAt:new Date().toISOString(),status:"pending"
 });
 return {dataItem:{id:reference},directFallback:true};
}

$("rdv").addEventListener("submit",async e=>{
 e.preventDefault();status("saveError","");status("saveSuccess","");
 if(!active||loadTokens()?.role!=="member"){show("denied");return;}
 const form=$("rdv");if(!form.reportValidity())return;
 const data=Object.fromEntries(new FormData(form).entries());
 delete data.glazingChoice;delete data.insuranceCountryChoice;delete data.giftChoice;
 // Compatible avec les DEAL historiques : un code seul reste inchangé ; plusieurs codes sont séparés par " + ".
 data.giftCode=selectedGiftCodes().join(" + ");
 const glazingChoices=selectedGlazings();
 if(glazingChoices.length===0||glazingChoices.length>2){
  status("saveError","Sélectionnez un ou deux vitrages à remplacer.");
  $("glazing").closest("details").open=true;$("glazing").scrollIntoView({behavior:"smooth",block:"center"});
  return;
 }
 if(glazingChoices.includes("Autre")&&!$("glazingOther").value.trim()){
  status("saveError","Précisez le vitrage indiqué « Autre ».");$("glazingOther").closest("details").open=true;$("glazingOther").focus();return;
 }
 data.glazing=glazingChoices.map(name=>name==="Autre"?"Autre : "+$("glazingOther").value.trim():name).join(" + ");
 if(data.insurance==="Autre"){
  const insurerName=$("insuranceOther").value.trim();
  if(!insurerName){status("saveError","Indiquez le nom de l’assurance « Autre ».");$("insuranceOther").closest("details").open=true;$("insuranceOther").focus();return;}
  data.insurance=insurerName;
 }
 if(!insurersByCountry[$("insuranceCountry").value]){
  status("saveError","Sélectionnez France ou Suisse pour l’assurance.");return;
 }

 if(String(data.phone).replace(/\D/g,"").length<9){status("saveError","Téléphone invalide.");return;}
 if(!/^\d{4}-\d{2}-\d{2}$/.test(data.bookingDate)){status("saveError","Date du RDV invalide.");return;}
 data.appointmentConfirmed=$("appointmentConfirmed").checked;data.consentFlag=$("consentFlag").checked;
 data.operatorName=[member?.contact?.firstName,member?.contact?.lastName].filter(Boolean).join(" ")||member?.loginEmail||currentEmail||"Collaborateur";
 data.operatorMemberId=member.id;
 data.transferStatus="En attente de synchronisation";
 if(!retryId)retryId=crypto.randomUUID();
 const alloSave=retryId[14]==="5"||/^cll[-_][a-z0-9_-]{6,120}$/i.test(String(data.callReference||""));
 const btn=$("save");btn.disabled=true;btn.textContent="Enregistrement…";
 try{
  if(!(await allowed())){active=false;show("denied");throw Error("Droit d'accès révoqué.");}
  const token=await accessToken();
  if(!token)throw Error("Session collaborateur expirée. Reconnectez-vous.");
  const response=await fetch("https://dealglass-stripe-api.vercel.app/api/admin-deals?view=operator",{
   method:"POST",credentials:"omit",cache:"no-store",
   headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
   body:JSON.stringify({id:retryId,data})
  });
  let r=await response.json().catch(()=>({}));
  let directFallback=false;
  const denyFallback=["compte_non_habilite","origin_not_allowed","session_absente","connexion_collaborateur_expiree","reference_deja_utilisee","reference_invalide","champs_obligatoires_manquants"];
  if(!alloSave && !response.ok && [403,500,502,503,504].includes(response.status) && !denyFallback.includes(r?.error)){
   r=await dgSaveMemberFallback(data,retryId);
   directFallback=true;
  }
  if(!response.ok && !directFallback){
   const descriptions={
    session_absente:"Votre connexion a expiré. Reconnectez-vous.",
    connexion_collaborateur_expiree:"Votre session n’est plus reconnue. Reconnectez-vous.",
    compte_non_habilite:"Ce compte n’est pas autorisé à enregistrer des rendez-vous.",
    champs_obligatoires_manquants:"Des informations obligatoires sont manquantes. Vérifiez le formulaire.",
    reference_invalide:"La référence temporaire du dossier est invalide. Contactez le support.",
    reference_deja_utilisee:"Cette référence est déjà utilisée pour un autre dossier.",
    verification_non_disponible:"La vérification des doublons est momentanément indisponible.",
    configuration_serveur_indisponible:"Le service sécurisé est momentanément indisponible.",
    enregistrement_non_confirme:"Le serveur n’a pas confirmé l’enregistrement. Conservez cette fiche et vérifiez la file avant de réessayer."
   };
   const reason=descriptions[r.error]||"Enregistrement indisponible ("+response.status+").";
   throw Object.assign(new Error(reason),{status:response.status});
  }
  if(!r?.dataItem?.id)throw Error("L’Espace client n’a pas confirmé l’enregistrement.");
  if(alloSave&&(r.distributionConfirmed!==true||!Number.isSafeInteger(r.dealNumber)))throw Error("Le DEAL n’est pas encore confirmé dans la file de distribution. Conservez la fiche.");
  const id=r.dataItem.id;
  if(data.email){try{const x=await fetch("https://dealglass-stripe-api.vercel.app/api/address-suggest?dgClientDocuments=1",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action:"notify",source:"phone",sourceId:id}),cache:"no-store"});if(!x.ok)console.warn("DEALGLASS confirmation email non envoyée");}catch(e){console.warn("DEALGLASS confirmation indisponible");}}
  document.dispatchEvent(new CustomEvent("dgRdvSaved",{detail:{id,dealNumber:r.dealNumber,data}}));
  const savedDraft=alloSave?retryId:null;
  retryId=null;form.reset();reflectGifts();if(savedDraft)document.dispatchEvent(new CustomEvent("dgAlloSaved",{detail:{id:savedDraft}}));window.dgConfetti&&window.dgConfetti("🎉 RDV enregistré : nouveau DEAL !");
  status("saveSuccess",alloSave?"✓ DEAL interne n° "+r.dealNumber+" enregistré et confirmé dans la file à attribuer.":directFallback?"✓ DEAL enregistré sous la référence "+id+" dans la file de distribution. La synchronisation CRM reste à vérifier.":"✓ Rendez-vous enregistré sous la référence "+id+". Le contact CRM et la file DEAL seront synchronisés automatiquement dans l’Espace client.");
  dgLoadAll();
 }catch(error){
  status("saveError","Enregistrement non confirmé : "+(error?.message||"Service indisponible.")+" Vérifiez la file avant de réessayer pour éviter les doublons.");
 }finally{btn.disabled=false;btn.textContent="Enregistrer le rendez-vous →";}
});

/* Fiche RDV en modules dépliants : statut par étape, bouton Continuer,
   ouverture automatique de l'étape contenant un champ à corriger. */
function dgStepRequired(det){return [...det.querySelectorAll("input[required],select[required],textarea[required]")].filter(el=>!el.hidden&&el.type!=="checkbox");}
function dgStepStatus(det){
 const req=dgStepRequired(det);
 let total=req.length,ok=req.filter(el=>String(el.value||"").trim()!==""&&el.checkValidity()).length;
 if(det.querySelector("#glazing")){total++;const n=selectedGlazings().length;if(n>=1&&n<=2)ok++;}
 const state=det.querySelector(".dg-step-state");
 det.classList.toggle("is-done",total>0&&ok===total);
 if(total===0){
  const filled=[...det.querySelectorAll("input,select,textarea")].some(el=>el.type!=="checkbox"&&String(el.value||"").trim()!=="");
  det.classList.toggle("is-done",filled);
  state.textContent=filled?"✓ Renseigné":"Facultatif";
 }else state.textContent=ok===total?"✓ Complet":ok+" / "+total+" obligatoires";
}
function dgRefreshSteps(){document.querySelectorAll("#fields .dg-step").forEach(dgStepStatus);}
function dgNextStep(det){
 for(const el of dgStepRequired(det)){if(!el.checkValidity()){el.reportValidity();return;}}
 if(det.querySelector("#glazing")){
  const n=selectedGlazings().length;
  if(n<1||n>2){$("glazingHelp").textContent="Sélectionnez un ou deux vitrages.";$("glazing").scrollIntoView({behavior:"smooth",block:"center"});return;}
  if(!$("glazingOther").hidden&&!$("glazingOther").value.trim()){$("glazingOther").reportValidity();return;}
 }
 const next=det.nextElementSibling;if(!next)return;
 det.open=false;next.open=true;dgRefreshSteps();
 next.scrollIntoView({behavior:"smooth",block:"start"});
 const first=[...next.querySelectorAll("input,select,textarea")].find(el=>!el.hidden&&!el.disabled&&el.type!=="checkbox");
 setTimeout(()=>first?.focus({preventScroll:true}),300);
}
$("rdv").addEventListener("invalid",e=>{const d=e.target?.closest?.("details.dg-step");if(d&&!d.open)d.open=true;},true);
["input","change","focusout"].forEach(type=>$("rdv").addEventListener(type,dgRefreshSteps));
$("rdv").addEventListener("reset",()=>setTimeout(()=>{document.querySelectorAll("#fields .dg-step").forEach((d,i)=>{d.open=i===0;});dgRefreshSteps();},0));
dgRefreshSteps();

/* Recherche commune en lecture seule. Un DEAL n'est visible que si le service
   sécurisé admin-deals le retourne pour cette session membre autorisée. Aucun
   accès direct aux collections privées et aucune donnée client en localStorage. */
let dgSearchItems=[],dgSearchAuthorizedId="",dgSearchFetchedAt=0;
let dgSearchPending=null,dgSearchSuggestTimer=null,dgSearchSuggestEpoch=0,dgSearchSuggestionMatches=[],dgSearchSuggestionActive=-1;
function dgClearSearch(){
 dgSuggestionsHide();
 dgSearchPending=null;
 dgCaseClear();
 dgSearchItems=[];dgSearchAuthorizedId="";dgSearchFetchedAt=0;
 document.getElementById("dealSearchQuery").value="";
 document.getElementById("dealSearchResults").replaceChildren();
 document.getElementById("dealClientFileFields").replaceChildren();
 document.getElementById("dealClientFile").hidden=true;
 document.getElementById("dealSearchStatus").textContent="Saisissez au moins deux caractères pour retrouver une fiche.";
}
function dgSearchNormalize(v){
 return String(v??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("fr").trim();
}
function dgSearchRowId(d){return String(d.id||d._id||d.sourceSubmissionId||d.dealNumber||"").trim();}
function dgSearchClientName(d){
 return String(d.clientName||[d.firstName,d.lastName].filter(Boolean).join(" ")||"Client").trim();
}
function dgSearchPhoneDigits(value){
 let number=String(value??"").replace(/\D/g,"");
 if(number.startsWith("00"))number=number.slice(2);
 if((number.startsWith("33")||number.startsWith("41"))&&number.length===11)number="0"+number.slice(2);
 return number;
}
function dgSearchRecordMatches(d,term){
 const fields=[
  d.dealNumber,d.id,d._id,d.sourceSubmissionId,d.reference,
  d.clientName,d.firstName,d.lastName,[d.firstName,d.lastName].filter(Boolean).join(" "),
  d.email,d.clientEmail,d.contactEmail,d.emailAddress,
  d.phone,d.mobile,d.phoneNumber,d.telephone,d.plate,d.immatriculation
 ];
 const t=dgSearchNormalize(term),digits=t.replace(/\D/g,"");
 if(fields.some(v=>dgSearchNormalize(v).includes(t)))return true;
 if(digits.length<3)return false;
 return [d.phone,d.mobile,d.phoneNumber,d.telephone].some(value=>{
  const original=String(value??"").replace(/\D/g,"");
  return original.includes(digits)||dgSearchPhoneDigits(value).includes(dgSearchPhoneDigits(digits));
 });
}
function dgSearchLabel(d){
 const code=String(d.status||"").trim().toLocaleLowerCase("fr");
 if(d.realizedAt||["realized","completed","done","réalisé","realise"].includes(code))return "Réalisé";
 if(["cancelled","canceled","annulé","annule"].includes(code))return "Annulé";
 if(d.dealAcceptedAt||["accepted","paid"].includes(code))return "Accepté";
 if(code==="assigned")return "Attribué";
 if(code==="preassigned")return "Pré-attribué";
 return "En attente";
}
function dgSearchField(box,label,value,kind){
 const s=String(value??"").trim();if(!s)return;
 const cell=dgEl("div",undefined,"dg-deal-file-field"),dt=dgEl("dt",label),dd=dgEl("dd");
 if(kind==="phone"){
  const tel=s.replace(/[^\d+]/g,"");const a=dgEl("a",s);a.href="tel:"+tel;dd.append(a);
 }else if(kind==="email"&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)){
  const a=dgEl("a",s);a.href="mailto:"+s;dd.append(a);
 }else dd.textContent=s;
 cell.append(dt,dd);box.append(cell);
}

/* Fiches DEAL : édition limitée aux champs client / RDV, notes et signalements privés.
   Authentification membre existante + permissions Wix Data. Pas de mise à jour
   de l'attribution, de la réalisation, des commissions, ni des données Stripe. */
const DG_CASE_EVENTS="DGOperatorCaseEvents";
const DG_CASE_DEALS="DGDealDistribution";
const DG_CASE_EDITABLE=[
 ["firstName","Prénom","text"],["lastName","Nom","text"],
 ["phone","Téléphone","tel"],["email","E-mail","email"],
 ["address","Adresse","text"],["postalCode","Code postal","text"],
 ["city","Ville","text"],["country","Pays","country"],
 ["plate","Immatriculation · véhicule 1","text"],["vehicle","Marque et modèle · véhicule 1","text"],
 ["glazing","Vitrage(s) — 2 maximum","text"],["insurance","Assurance · véhicule 1","text"],
 ["plate2","Immatriculation · véhicule 2","text"],["vehicle2","Marque et modèle · véhicule 2","text"],["insurance2","Assurance · véhicule 2","text"],
 ["plate3","Immatriculation · véhicule 3","text"],["vehicle3","Marque et modèle · véhicule 3","text"],["insurance3","Assurance · véhicule 3","text"],
 ["callReference","Référence d’appel","text"],["context","Contexte visible au partenaire","textarea"]
];
const DG_CASE_GIFTS={wipers:"Essuie-glaces",bonus150:"Bonus 150 €",bonus200:"Bonus 200 €",franchise:"Franchise offerte"};
let dgCaseCurrent=null,dgCaseOriginal=null,dgCaseSeq=0,dgCaseOwnerId="",dgCaseWorking=false;
const dgCaseSafe=v=>String(v??"").trim();
const dgCaseDate=v=>dgCaseSafe(v).slice(0,10);
function dgCaseFeedback(id,message,ok){
 const target=$(id);target.textContent=message;target.classList.remove("dg-case-ok","dg-case-error");
 if(message)target.classList.add(ok?"dg-case-ok":"dg-case-error");
}
const DG_CASE_DOCUMENTS_API="https://dealglass-stripe-api.vercel.app/api/address-suggest?dgClientDocuments=1";
const DG_CASE_DOCUMENT_ACK_API="https://dealglass-stripe-api.vercel.app/api/address-suggest?dgAdminDocumentUnread=1";
const DG_CASE_DOCUMENT_LABELS={carte_grise:"Carte grise",memo_assurance:"Mémo assurance",contrat_assurance:"Contrat d’assurance",ancienne_carte_verte:"Ancienne carte verte"};
let dgCaseDocsRequest=0;
function dgCaseDocsLive(id,seq,owner){
 return active&&member?.id===owner&&owner===INITIAL_COLLABORATOR_MEMBER_ID&&member?.status==="APPROVED"&&loadTokens()?.role==="member"&&seq===dgCaseSeq&&dgCaseCurrent?.id===id&&!$("dealClientFile").hidden;
}
function dgCaseDocsClear(){
 ++dgCaseDocsRequest;
 $("dgCaseDocuments").hidden=true;
 $("dgCaseDocsList").replaceChildren();
 $("dgCaseDocsStatus").textContent="";
 $("dgCaseDocsRefresh").disabled=false;
}
async function dgCaseDocumentDownload(id,doc,button,seq,owner){
 if(!dgCaseDocsLive(id,seq,owner))return;
 const popup=window.open("about:blank","_blank");
 if(!popup){$("dgCaseDocsStatus").textContent="Autorisez les fenêtres contextuelles pour ouvrir le document.";return;}
 popup.opener=null;
 button.disabled=true;
 try{
  const token=await accessToken();if(!token||!dgCaseDocsLive(id,seq,owner))throw Error("Session ou dossier modifié.");
  const response=await fetch(DG_CASE_DOCUMENTS_API,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},cache:"no-store",body:JSON.stringify({action:"download",role:"admin",dealId:id,documentId:doc.id}),signal:AbortSignal.timeout(25000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.url)throw Error(data.error||"Lien privé indisponible.");
  if(!dgCaseDocsLive(id,seq,owner)||popup.closed)throw Error("Ouverture annulée.");
  const url=new URL(data.url);if(url.protocol!=="https:")throw Error("Lien sécurisé indisponible.");
  popup.location.replace(url.href);
  if(dgCaseDocsLive(id,seq,owner))$("dgCaseDocsStatus").textContent="Document ouvert.";
  try{
   const ack=await fetch(DG_CASE_DOCUMENT_ACK_API,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},cache:"no-store",body:JSON.stringify({action:"ack",dealId:id,documentId:doc.id}),signal:AbortSignal.timeout(15000)});
   if(!ack.ok&&dgCaseDocsLive(id,seq,owner))$("dgCaseDocsStatus").textContent="Document ouvert · consultation non confirmée ou déjà enregistrée.";
  }catch(e){if(dgCaseDocsLive(id,seq,owner))$("dgCaseDocsStatus").textContent="Document ouvert · consultation non confirmée.";}
  window.dispatchEvent(new Event("dg-client-documents-ack"));
 }catch(e){if(!popup.closed)popup.close();if(dgCaseDocsLive(id,seq,owner))$("dgCaseDocsStatus").textContent="Téléchargement indisponible : "+String(e.message||"erreur");}
 finally{button.disabled=false;}
}
async function dgCaseDocsLoad(id,seq){
 const owner=member?.id;if(!dgCaseDocsLive(id,seq,owner))return;
 const request=++dgCaseDocsRequest,live=()=>request===dgCaseDocsRequest&&dgCaseDocsLive(id,seq,owner);
 const panel=$("dgCaseDocuments"),list=$("dgCaseDocsList"),msg=$("dgCaseDocsStatus"),refresh=$("dgCaseDocsRefresh");
 panel.hidden=false;list.replaceChildren();msg.textContent="Chargement des documents…";refresh.disabled=true;
 try{
  const token=await accessToken();if(!token||!live())return;
  const r=await fetch(DG_CASE_DOCUMENTS_API+"&role=admin&dealId="+encodeURIComponent(id),{headers:{Authorization:"Bearer "+token},cache:"no-store",signal:AbortSignal.timeout(25000)});
  const data=await r.json().catch(()=>({}));if(!live())return;
  if(!r.ok||data.ok!==true||!Array.isArray(data.documents))throw Error("Accès aux documents non confirmé.");
  const docs=data.documents;
  if(docs.some(d=>typeof d.id!=="string"||!d.id))throw Error("Liste de documents invalide.");
  msg.textContent=docs.length?docs.length+" document"+(docs.length>1?"s":"")+" reçu"+(docs.length>1?"s":""):"Aucun document reçu pour ce DEAL.";
  for(const d of docs){
   const row=dgEl("div",undefined,"dg-case-doc-row"),info=dgEl("div",undefined,"dg-case-doc-info");
   info.append(dgEl("strong",DG_CASE_DOCUMENT_LABELS[d.type]||d.type||"Justificatif"),dgEl("small",d.fileName||"Document reçu"));
   const btn=dgEl("button","⬇ Télécharger","btn");btn.type="button";
   btn.addEventListener("click",()=>void dgCaseDocumentDownload(id,d,btn,seq,owner));
   row.append(info,btn);list.append(row);
  }
 }catch(e){if(live())msg.textContent="Documents momentanément indisponibles. Actualisez pour réessayer.";}
 finally{if(live())refresh.disabled=false;}
}
$("dgCaseDocsRefresh").addEventListener("click",()=>{if(dgCaseCurrent?.id)void dgCaseDocsLoad(dgCaseCurrent.id,dgCaseSeq);});

function dgCaseClear(){
 dgCaseDocsClear();
 ++dgCaseSeq;dgCaseCurrent=null;dgCaseOriginal=null;dgCaseOwnerId="";dgCaseWorking=false;
 $("dgCaseActions").hidden=true;$("dgCaseHistory").replaceChildren();
 ["dgCaseEditStatus","dgCaseNoteStatus","dgCaseAlertStatus","dgCaseRescheduleStatus"].forEach(id=>dgCaseFeedback(id,"",false));
 $("dgCaseEditForm").reset();$("dgCaseNoteForm").reset();$("dgCaseAlertForm").reset();$("dgCaseRescheduleForm").reset();
 ["dgCaseEditPanel","dgCaseNotePanel","dgCaseAlertPanel","dgCaseReschedulePanel"].forEach(id=>{$(id).hidden=false;$(id).open=false;});
}
function dgCaseFormBuild(data){
 const box=$("dgCaseEditFields");box.replaceChildren();
 for(const [key,label,type] of DG_CASE_EDITABLE){
  const holder=dgEl("div",undefined,"dg-case-edit-field"+(type==="textarea"?" dg-case-wide":""));
  const lbl=dgEl("label",label);lbl.htmlFor="dgCase_"+key;
  let input;
  if(type==="textarea")input=document.createElement("textarea");
  else if(type==="country"){
   input=document.createElement("select");
   const existing=dgCaseSafe(data[key]);
   const countries=[...new Set(["","France","Suisse",existing])];
   for(const country of countries){const option=document.createElement("option");option.value=country;option.textContent=country||"À préciser";input.append(option);}
  }else{input=document.createElement("input");input.type=type;}
  input.name=key;input.id="dgCase_"+key;
  input.value=type==="date"?dgCaseDate(data[key]):dgCaseSafe(data[key]);
  if(type==="textarea")input.maxLength=1200;
  else if(key==="glazing")input.maxLength=240;
  else input.maxLength=key==="phone"?30:180;
  holder.append(lbl,input);box.append(holder);
 }
 const gifts=$("dgCaseGiftChoices");gifts.replaceChildren();
 const selected=dgCaseSafe(data.giftCode).split("+").map(x=>x.trim()).filter(Boolean);
 for(const [code,label] of Object.entries(DG_CASE_GIFTS)){
  const box=dgEl("label"),check=document.createElement("input");
  check.type="checkbox";check.name="dgCaseGiftChoice";check.value=code;check.checked=selected.includes(code);
  box.append(check,dgEl("span",label));gifts.append(box);
 }
}
function dgCaseValueFromForm(){
 const f=$("dgCaseEditForm");
 const data=Object.fromEntries(new FormData(f).entries());
 delete data.dgCaseGiftChoice;
 const existing=dgCaseSafe(dgCaseOriginal?.giftCode).split("+").map(x=>x.trim()).filter(Boolean);
 const unknown=existing.filter(code=>!Object.prototype.hasOwnProperty.call(DG_CASE_GIFTS,code));
 const chosen=[...f.querySelectorAll('input[name="dgCaseGiftChoice"]:checked')].map(x=>x.value);
 data.giftCode=[...unknown,...chosen].join(" + ");
 return data;
}
function dgCaseValidate(data){
 const digits=dgCaseSafe(data.phone).replace(/\D/g,"");
 if(digits.length<9)throw Error("Indiquez un téléphone valide (9 chiffres minimum).");
 if(data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email))throw Error("L'adresse e-mail n'est pas valide.");
 if(data.bookingDate&&!/^\d{4}-\d{2}-\d{2}$/.test(data.bookingDate))throw Error("Format de date invalide.");
 if(data.bookingTime&&!/^\d{2}:\d{2}$/.test(data.bookingTime))throw Error("Format d'heure invalide.");
 if(dgCaseSafe(data.glazing).split("+").filter(x=>x.trim()).length>2)throw Error("Deux vitrages maximum par RDV.");
}
function dgCaseDiff(original,desired){
 const diff={};
 for(const [key] of DG_CASE_EDITABLE){
  const old=key==="bookingDate"?dgCaseDate(original[key]):dgCaseSafe(original[key]);
  const now=dgCaseSafe(desired[key]);
  if(old!==now)diff[key]={before:old,after:now};
 }
 if(dgCaseSafe(original.giftCode)!==dgCaseSafe(desired.giftCode)){
  const old=dgCaseSafe(original.giftCode).split("+").map(x=>x.trim()).filter(Boolean).join(" + ");
  const now=dgCaseSafe(desired.giftCode).split("+").map(x=>x.trim()).filter(Boolean).join(" + ");
  if(old!==now)diff.giftCode={before:old,after:now};
 }
 return diff;
}
async function dgCaseAccess(){
 if(!active||!member?.id||member.id!==dgCaseOwnerId||loadTokens()?.role!=="member"||!(await allowed()))throw Error("Votre session collaborateur n'est plus autorisée.");
 if(!dgCaseCurrent?.id)throw Error("Aucun dossier sélectionné.");
}
const DG_CASE_API="https://dealglass-stripe-api.vercel.app/api/health";
async function dgCaseBridge(method,params){
 const token=await accessToken();
 if(!token||!active||loadTokens()?.role!=="member")throw Error("Votre session a expiré : reconnectez-vous.");
 const u=new URL(DG_CASE_API);
 if(method==="GET")for(const [key,value] of Object.entries(params||{}))u.searchParams.set(key,String(value));
 const response=await fetch(u.toString(),{
  method,cache:"no-store",credentials:"omit",
  headers:{"Authorization":token,"Content-Type":"application/json"},
  body:method==="GET"?undefined:JSON.stringify(params)
 });
 const json=await response.json().catch(()=>({}));
 if(!response.ok){
  const map={connexion_requise:"Reconnectez-vous pour accéder au dossier.",session_expiree:"Session expirée, reconnectez-vous.",acces_refuse:"Compte non habilité pour ce dossier.",dossier_introuvable:"Le dossier demandé n'existe plus.",erreur_wix:"Lecture Wix momentanément indisponible.",dossier_modifie_par_un_collegue:"La fiche a été modifiée par un collègue. Relancez la recherche puis réessayez.",cle_wix_absente:"La connexion aux données est indisponible."};
  throw Error(map[json.error]||"Enregistrement indisponible ("+response.status+" : "+String(json.error||"erreur")+")");
 }
 return json;
}
async function dgCaseGet(id,collection=DG_CASE_DEALS){
 if(collection!==DG_CASE_DEALS)throw Error("Accès réservé au dossier central.");
 const result=await dgCaseBridge("GET",{dealId:id});
 if(result?.deal?.id!==id)throw Error("La fiche client est introuvable.");
 return result.deal;
}
function dgCaseActorName(){
 return [member?.contact?.firstName,member?.contact?.lastName].filter(Boolean).join(" ")||member?.loginEmail||"Collaborateur";
}
async function dgCaseInsertEvent(type,message,details={}){
 await dgCaseAccess();
 if(!["note","signalement"].includes(type))throw Error("Type de suivi non autorisé.");
 const result=await dgCaseBridge("POST",{
  action:type==="signalement"?"alert":"note",dealId:dgCaseCurrent.id,
  message:dgCaseSafe(message).slice(0,1200),
  targetRole:details.targetRole||undefined
 });
 if(!result?.ok)throw Error("L'enregistrement n'a pas été confirmé.");
 return {id:result.eventId};
}
async function dgCaseHistoryLoad(id,seq){
 const box=$("dgCaseHistory");box.replaceChildren(dgEl("p","Chargement de l’historique…","subtle"));
 try{
  const response=await dgCaseBridge("GET",{dealId:id});
  if(seq!==dgCaseSeq)return;
  const events=Array.isArray(response?.history)?response.history:[];
  box.replaceChildren();
  if(!events.length){box.append(dgEl("p","Aucune intervention enregistrée pour ce DEAL.","subtle"));return;}
  for(const item of events){
   const urgent=item.eventType==="signalement";
   const panel=dgEl("article",undefined,"dg-case-history-item"+(urgent?" dg-case-urgent":""));
   const labels={note:"Note de suivi",modification:"Modification de fiche",signalement:"Signalement"};
   const title=(labels[item.eventType]||"Suivi")+(urgent?" · "+(item.targetRole==="superviseur"?"Superviseur":"Administrateur"):"");
   panel.append(dgEl("strong",title));
   const dt=item.createdAt?new Date(item.createdAt).toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):"Date inconnue";
   panel.append(dgEl("small",dt+" · "+(item.operatorName||"Collaborateur")+(urgent?" · "+(item.status==="traite"?"Traité":"À traiter"):"")));
   if(item.message)panel.append(dgEl("p",item.message));
   box.append(panel);
  }
 }catch(e){if(seq===dgCaseSeq)box.replaceChildren(dgEl("p","Historique momentanément indisponible : "+String(e.message||"erreur"),"subtle"));}
}
async function dgCaseOpen(deal){
 dgCaseClear();
 if(!deal)return;
 const seq=dgCaseSeq,id=dgSearchRowId(deal);
 if(!id)return;
 dgCaseOwnerId=member?.id||"";
 $("dgCaseActions").hidden=false;
 $("dgCaseLoadStatus").textContent="Vérification de la fiche et des droits d’édition…";
 try{
  await dgCaseAccessForOpen(seq,id);
  const result=await dgCaseGet(id);
  if(seq!==dgCaseSeq||member?.id!==dgCaseOwnerId)return;
  dgCaseCurrent={id,data:{...deal,...(result.data||{}),id}};
  dgCaseOriginal={...(result.data||{})};
  void dgCaseDocsLoad(id,seq);
  dgCaseFormBuild(dgCaseOriginal);
  ["dgCaseEditPanel","dgCaseNotePanel","dgCaseAlertPanel","dgCaseReschedulePanel"].forEach(id=>$(id).hidden=false);
   $("dgCaseRescheduleDate").value=dgCaseDate(dgCaseOriginal.bookingDate);
   $("dgCaseRescheduleTime").value=dgCaseSafe(dgCaseOriginal.bookingTime).slice(0,5);
   $("dgCaseReschedulePanel").hidden=!!dgCaseOriginal.realizedAt||["cancelled","realized"].includes(String(dgCaseOriginal.status||"").toLowerCase());
  $("dgCaseLoadStatus").textContent="Fiche vérifiée · Les modifications et notes seront enregistrées dans le journal sécurisé.";
  dgCaseHistoryLoad(id,seq);
 }catch(e){
  if(seq!==dgCaseSeq)return;
  $("dgCaseLoadStatus").textContent="Edition indisponible : "+String(e.message||"accès refusé");
  $("dgCaseEditPanel").hidden=true;$("dgCaseNotePanel").hidden=true;$("dgCaseAlertPanel").hidden=true;$("dgCaseReschedulePanel").hidden=true;
 }
}
async function dgCaseAccessForOpen(seq,id){
 if(seq!==dgCaseSeq||!id||!active||!member?.id||loadTokens()?.role!=="member"||!(await allowed()))throw Error("Session non autorisée.");
}
$("dgCaseEditForm").addEventListener("submit",async event=>{
 event.preventDefault();
 if(dgCaseWorking)return;
 dgCaseWorking=true;$("dgCaseEditSave").disabled=true;
 dgCaseFeedback("dgCaseEditStatus","",false);
 try{
  await dgCaseAccess();
  const desired=dgCaseValueFromForm();dgCaseValidate(desired);
  const diff=dgCaseDiff(dgCaseOriginal,desired);
  const keys=Object.keys(diff);
  if(!keys.length){dgCaseFeedback("dgCaseEditStatus","Aucune modification à enregistrer.",true);return;}
  const id=dgCaseCurrent.id,owner=dgCaseOwnerId;
  const before=Object.fromEntries(keys.map(key=>[key,diff[key].before]));
  const after=Object.fromEntries(keys.map(key=>[key,diff[key].after]));
  const saved=await dgCaseBridge("POST",{action:"update",dealId:id,changes:after,expected:before});
  if(!saved?.ok)throw Error("Les modifications n'ont pas été confirmées.");
  if(!active||member?.id!==owner||dgCaseCurrent?.id!==id)throw Error("La session a changé. Rechargez la fiche.");
  dgCaseOriginal={...dgCaseOriginal,...after};
  dgCaseCurrent.data={...dgCaseCurrent.data,...after};
  dgSearchItems=dgSearchItems.map(row=>dgSearchRowId(row)===id?{...row,...after}:row);
  dgCaseFeedback("dgCaseEditStatus",saved.syncWarning?
   "✓ DEAL enregistré. La synchronisation avec la fiche téléphonique reste à vérifier.":
   "✓ Modifications enregistrées sur le DEAL et journalisées.",true);
  dgCaseHistoryLoad(id,dgCaseSeq);
 }catch(e){dgCaseFeedback("dgCaseEditStatus","Enregistrement non confirmé : "+String(e.message||"erreur"),false);}
 finally{dgCaseWorking=false;$("dgCaseEditSave").disabled=false;}
});
// Report dédié : aucune modification ordinaire de date n'est acceptée par le serveur.
$("dgCaseRescheduleForm").addEventListener("submit",async e=>{
 e.preventDefault();
 if(dgCaseWorking||!dgCaseCurrent?.id)return;
 const form=$("dgCaseRescheduleForm");if(!form.reportValidity())return;
 const date=$("dgCaseRescheduleDate").value,time=$("dgCaseRescheduleTime").value;
 const from=[dgCaseDate(dgCaseOriginal?.bookingDate),dgCaseSafe(dgCaseOriginal?.bookingTime)].filter(Boolean).join(" à ");
 if(!window.confirm("Reporter ce rendez-vous de "+(from||"sa date actuelle")+" au "+date+" à "+time+" ? Le client recevra un e-mail DEALGLASS FRANCE si son adresse est valide."))return;
 dgCaseWorking=true;$("dgCaseRescheduleSave").disabled=true;
 dgCaseFeedback("dgCaseRescheduleStatus","Enregistrement du report et demande d’e-mail…",true);
 try{
  await dgCaseAccess();const id=dgCaseCurrent.id;
  const done=await dgCaseBridge("POST",{action:"reschedule",dealId:id,bookingDate:date,bookingTime:time,reason:$("dgCaseRescheduleReason").value.trim()});
  if(!done.rescheduled&&!done.unchanged)throw Error("La modification du rendez-vous n’a pas été confirmée.");
  const after={bookingDate:date,bookingTime:time,reportStatus:"reported",realizationHold:true};
  dgCaseOriginal={...dgCaseOriginal,...after};
  dgCaseCurrent.data={...dgCaseCurrent.data,...after};
  dgSearchItems=dgSearchItems.map(r=>dgSearchRowId(r)===id?{...r,...after}:r);
  const state=done.emailNotification?.status==="accepted"?"✅ E-mail client accepté par Wix (livraison en cours).":"⚠ E-mail client non confirmé : "+String(done.emailNotification?.reason||"adresse ou service indisponible")+". Prévenez le client par téléphone.";
  const recipient=done.counterpartyNotification||{};
  const crossEmail=recipient.email?.status==="accepted"?"📧 E-mail au centre accepté par Wix.":"⚠ E-mail centre non confirmé.";
  const crossWa=recipient.whatsapp?.status==="accepted"?"✅ WhatsApp accepté par Meta.":"⚠ WhatsApp automatique non envoyé ("+String(recipient.whatsapp?.reason||"non configuré")+").";
  dgCaseFeedback("dgCaseRescheduleStatus",done.unchanged?"Ce créneau est déjà enregistré.":("✅ Rendez-vous reporté au "+date+" à "+time+". Non comptabilisé comme réalisé. "+state+" "+crossEmail+" "+crossWa),done.emailNotification?.status==="accepted");
  if(recipient.manualWhatsAppUrl){const link=dgEl("a","💬 Prévenir le centre sur WhatsApp","btn alt");link.href=recipient.manualWhatsAppUrl;link.target="_blank";link.rel="noopener noreferrer";$("dgCaseRescheduleStatus").append(" ",link);}
  $("dgCaseRescheduleReason").value="";
  $( "dealClientFileFields" ).replaceChildren();
  dgSearchField($("dealClientFileFields"),"Client",dgSearchClientName(dgCaseCurrent.data));
  dgSearchField($("dealClientFileFields"),"Nouveau RDV",dgDateFr(date,time));
  dgSearchField($("dealClientFileFields"),"Statut","📅 RDV reporté · réalisation en attente");
  dgSearchField($("dealClientFileFields"),"Immatriculation",dgCaseCurrent.data.plate);
  dgSearchField($("dealClientFileFields"),"Modèle",dgCaseCurrent.data.vehicle);
 }catch(error){dgCaseFeedback("dgCaseRescheduleStatus","Report non confirmé : "+String(error.message||"erreur"),false);}
 finally{dgCaseWorking=false;$("dgCaseRescheduleSave").disabled=false;}
});

$("dgCaseNoteForm").addEventListener("submit",async event=>{
 event.preventDefault();
 const btn=$("dgCaseNoteSave");if(btn.disabled)return;btn.disabled=true;
 try{
  const text=$("dgCaseNote").value.trim();
  if(!text)throw Error("Renseignez une note avant de l'enregistrer.");
  const id=dgCaseCurrent?.id;
  await dgCaseInsertEvent("note",text);
  $("dgCaseNote").value="";
  dgCaseFeedback("dgCaseNoteStatus","✓ Note ajoutée, horodatée et signée.",true);
  if(id===dgCaseCurrent?.id)dgCaseHistoryLoad(id,dgCaseSeq);
 }catch(e){dgCaseFeedback("dgCaseNoteStatus","Note non enregistrée : "+String(e.message||"erreur"),false);}
 finally{btn.disabled=false;}
});
/* ---------- Tickets (remplace l'ancien signalement) ---------- */
const DG_TICKETS_API="https://dealglass-tickets.vercel.app/api/tickets";
const DG_TICKET_STATUS={new:"Nouveau",in_progress:"En cours",waiting_client:"En attente du client",waiting_partner:"En attente du partenaire",resolved:"Résolu"};
const DG_TICKET_ERRORS={connexion_requise:"session expirée, reconnectez-vous",acces_equipe_refuse:"votre compte ne fait pas partie de l’équipe",deal_introuvable:"DEAL introuvable",objet_trop_court:"l’objet est trop court (3 caractères minimum)",message_trop_court:"le message est trop court (3 caractères minimum)",centre_obligatoire_pour_un_ticket_partenaire:"ce DEAL n’a pas encore de centre attribué",origine_non_autorisee:"page non autorisée",erreur_interne:"erreur du service, réessayez"};
let dgTicketSeq=0;
async function dgTicketCall(path,body){
 const token=await accessToken();
 if(!token)throw Error("session expirée, reconnectez-vous");
 const r=await fetch(DG_TICKETS_API+path,{method:body?"POST":"GET",cache:"no-store",credentials:"omit",headers:{Authorization:"Bearer "+token,"X-DG-Space":"team",...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(25000)});
 const d=await r.json().catch(()=>({}));
 if(!r.ok||d.ok!==true)throw Error(DG_TICKET_ERRORS[d.error]||"erreur "+r.status);
 return d;
}
async function dgTicketListLoad(id){
 const seq=++dgTicketSeq,box=$("dgTicketList");
 box.replaceChildren(dgEl("p","Chargement des tickets du DEAL…","subtle"));
 try{
  const d=await dgTicketCall("?status=all&dealId="+encodeURIComponent(id));
  if(seq!==dgTicketSeq||id!==dgCaseCurrent?.id)return;
  const list=Array.isArray(d.tickets)?d.tickets:[];
  box.replaceChildren();
  if(!list.length){box.append(dgEl("p","Aucun ticket pour ce DEAL.","subtle"));return;}
  for(const t of list){
   const row=dgEl("div",undefined,"dg-ticket-row");
   row.append(dgEl("strong",t.ref),dgEl("span",t.subject),dgEl("small",(DG_TICKET_STATUS[t.status]||t.status)+(t.priority==="urgent"?" · Urgent":"")));
   box.append(row);
  }
 }catch(e){if(seq===dgTicketSeq)box.replaceChildren(dgEl("p","Tickets momentanément indisponibles : "+String(e.message||"erreur"),"subtle"));}
}
$("dgCaseAlertPanel").addEventListener("toggle",()=>{if($("dgCaseAlertPanel").open&&dgCaseCurrent?.id)void dgTicketListLoad(dgCaseCurrent.id);});
$("dgCaseAlertForm").addEventListener("submit",async event=>{
 event.preventDefault();
 const btn=$("dgCaseAlertSend");if(btn.disabled)return;btn.disabled=true;
 try{
  const id=dgCaseCurrent?.id;
  if(!id)throw Error("aucun DEAL ouvert");
  const subject=$("dgTicketSubject").value.trim(),message=$("dgCaseAlertText").value.trim();
  if(subject.length<3)throw Error("l’objet est trop court (3 caractères minimum)");
  if(message.length<3)throw Error("le message est trop court (3 caractères minimum)");
  const d=await dgTicketCall("",{type:$("dgTicketType").value,category:$("dgTicketCategory").value,priority:$("dgTicketPriority").value,subject,message,dealId:id});
  $("dgTicketSubject").value="";$("dgCaseAlertText").value="";$("dgTicketPriority").value="normal";
  dgCaseFeedback("dgCaseAlertStatus","✓ Ticket "+d.ticket.ref+" créé. Il apparaît dans la page Tickets de l’administration.",true);
  if(id===dgCaseCurrent?.id)void dgTicketListLoad(id);
 }catch(e){dgCaseFeedback("dgCaseAlertStatus","Ticket non créé : "+String(e.message||"erreur"),false);}
 finally{btn.disabled=false;}
});
function dgSearchOpenFile(d,verifiedOwner=""){
 if(!active||!member?.id||(dgSearchAuthorizedId!==member.id&&verifiedOwner!==member.id))return;
 const box=$("dealClientFileFields");box.replaceChildren();
 $("dealClientFileTitle").textContent="Fiche client · DEAL "+String(d.dealNumber||dgSearchRowId(d)||"");
 dgSearchField(box,"Client",dgSearchClientName(d));
 dgSearchField(box,"Téléphone",d.phone||d.mobile,"phone");
 dgSearchField(box,"E-mail",d.email,"email");
 dgSearchField(box,"Adresse",[d.address,d.postalCode,d.city,d.country].filter(Boolean).join(", "));
 dgSearchField(box,"RDV",dgDateFr(d.bookingDate,d.bookingTime));
 dgSearchField(box,"Statut",dgSearchLabel(d));
 dgSearchField(box,"Immatriculation",d.plate||d.immatriculation);
 dgSearchField(box,"Véhicule",d.vehicle);
 dgSearchField(box,"Vitrage",d.glazing);
 dgSearchField(box,"Assurance · véhicule 1",d.insurance);
  for(const n of [2,3]){dgSearchField(box,"Immatriculation · véhicule "+n,d["plate"+n]);dgSearchField(box,"Modèle · véhicule "+n,d["vehicle"+n]);dgSearchField(box,"Assurance · véhicule "+n,d["insurance"+n]);}
  if(d.rescheduledAt)dgSearchField(box,"Report du rendez-vous","📅 RDV reporté · non encore réalisé");
 const codeLabels={wipers:"Essuie-glaces",bonus150:"Bonus 150 €",bonus200:"Bonus 200 €",franchise:"Franchise offerte"};
 const gifts=String(d.giftCode||d.gifts||"").split(/\s*\+\s*/).map(code=>codeLabels[code]||code).filter(Boolean).join(" · ");
 dgSearchField(box,"Cadeaux",gifts);
 dgSearchField(box,"Centre attribué",d.assignedPartnerLabel||d.partnerName);
 dgSearchField(box,"Opérateur à l'origine",d.operatorName);
 dgSearchField(box,"Contexte client",d.context);
 dgSearchField(box,"Référence DEAL",d.sourceSubmissionId||dgSearchRowId(d));
 $("dealClientFile").hidden=false;
 dgCaseOpen(d);
 $("dealClientFile").scrollIntoView({behavior:"smooth",block:"start"});
}
// Ouverture directe depuis les cartes des véhicules récents du tableau de bord.
async function dgOpenLinkedDeal(){
 const id=new URLSearchParams(window.location.search).get("dealId")||"";
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(id)||dgCollabViewForHash()!=="search")return;
 const owner=member?.id;
 if(!active||!owner||loadTokens()?.role!=="member"||!(await allowed()))return;
 const current=()=>active&&member?.id===owner&&loadTokens()?.role==="member"&&dgCollabViewForHash()==="search"&&new URLSearchParams(window.location.search).get("dealId")===id;
 const status=$("dealSearchStatus");
 status.textContent="Ouverture de la fiche DEAL…";
 try{
  const deal=await dgCaseGet(id);
  if(!current())return;
  if(deal?.id!==id||!deal.data||typeof deal.data!=="object")throw Error("Fiche DEAL non confirmée.");
  const row={...deal.data,id:deal.id};
  dgSuggestionsHide();
  $("dealSearchQuery").value=String(row.dealNumber||id);
  $("dealSearchResults").replaceChildren();
  status.textContent="DEAL "+String(row.dealNumber||id)+" sélectionné.";
  dgSearchOpenFile(row,owner);
 }catch(error){
  if(current())status.textContent="Ouverture de la fiche impossible : "+String(error?.message||"réessayez la recherche.");
 }
}
function dgSearchRender(term){
 dgCaseClear();
 const box=$("dealSearchResults");box.replaceChildren();$("dealClientFile").hidden=true;
 const matches=dgSearchItems.filter(d=>dgSearchRecordMatches(d,term));
 matches.sort((a,b)=>String(b.receivedAt||b.createdAt||b.bookingDate||"").localeCompare(String(a.receivedAt||a.createdAt||a.bookingDate||"")));
 $("dealSearchStatus").textContent=matches.length?matches.length+" DEAL correspondant"+(matches.length>1?"s":"")+" trouvé"+(matches.length>1?"s":"")+".":"Aucun DEAL trouvé dans les dossiers accessibles à votre compte.";
 for(const d of matches.slice(0,50)){
  const row=dgEl("article",undefined,"dg-deal-search-item");
  const info=dgEl("div");
  info.append(dgEl("strong",dgSearchClientName(d)));
  info.append(dgEl("span","DEAL "+String(d.dealNumber||dgSearchRowId(d)||"—")+" · "+dgSearchLabel(d)+" · "+dgDateFr(d.bookingDate,d.bookingTime)));
  const detail=[d.plate,d.vehicle,d.plate2,d.vehicle2,d.plate3,d.vehicle3,d.operatorName].filter(Boolean).join(" · ");
  if(detail)info.append(dgEl("span",detail));
  const btn=dgEl("button","Voir la fiche","btn alt");btn.type="button";
  btn.addEventListener("click",()=>dgSearchOpenFile(d));
  row.append(info,btn);box.append(row);
 }
 if(matches.length>50)box.append(dgEl("p","50 résultats affichés : précisez votre recherche pour affiner.","subtle"));
}
/* Chargement partagé : la liste privée n'est demandée qu'une seule fois
   par session et par fenêtre de 90 secondes, et jamais sans compte autorisé. */
async function dgSearchLoadData(stateMemberId){
 if(!active||!stateMemberId||member?.id!==stateMemberId||loadTokens()?.role!=="member"||!(await allowed()))throw Error("Compte collaborateur non habilité.");
 if(dgSearchAuthorizedId===stateMemberId&&Date.now()-dgSearchFetchedAt<90000)return dgSearchItems;
 if(dgSearchPending?.memberId===stateMemberId)return dgSearchPending.promise;
 const promise=(async()=>{
  const token=await accessToken();
  if(!token)throw Error("Session expirée.");
  const response=await fetch("https://dealglass-stripe-api.vercel.app/api/admin-deals",{
   method:"GET",cache:"no-store",credentials:"omit",
   headers:{"Authorization":"Bearer "+token}
  });
  if(!response.ok)throw Error("Accès à la file refusé ("+response.status+"). Contactez l’administrateur.");
  const data=await response.json();
  const buckets=["queue","reserved","assigned","cancelled"];
  if(buckets.some(key=>!Array.isArray(data?.[key])))throw Error("Réponse incomplète du service sécurisé.");
  if(!active||member?.id!==stateMemberId||loadTokens()?.role!=="member")throw Error("Session modifiée, reconnectez-vous.");
  const found=new Map();
  for(const bucket of buckets)for(const d of data[bucket]){
   if(!d||typeof d!=="object")continue;
   const id=dgSearchRowId(d);
   if(id)found.set(id,d);
  }
  dgSearchItems=[...found.values()];
  dgSearchAuthorizedId=stateMemberId;
  dgSearchFetchedAt=Date.now();
  return dgSearchItems;
 })();
 dgSearchPending={memberId:stateMemberId,promise};
 try{return await promise;}
 finally{if(dgSearchPending?.promise===promise)dgSearchPending=null;}
}
function dgSuggestionsHide(){
 ++dgSearchSuggestEpoch;
 if(dgSearchSuggestTimer!==null)clearTimeout(dgSearchSuggestTimer);
 dgSearchSuggestTimer=null;
 dgSearchSuggestionMatches=[];
 dgSearchSuggestionActive=-1;
 const list=$("dealSearchSuggestions");
 list.hidden=true;
 list.replaceChildren();
 $("dealSearchQuery").setAttribute("aria-expanded","false");
 $("dealSearchQuery").removeAttribute("aria-activedescendant");
}
function dgSuggestionsMessage(message){
 const list=$("dealSearchSuggestions");
 list.replaceChildren(dgEl("div",message,"dg-search-suggestion-state"));
 list.hidden=false;
 $("dealSearchQuery").setAttribute("aria-expanded","true");
 $("dealSearchQuery").removeAttribute("aria-activedescendant");
 dgSearchSuggestionMatches=[];
 dgSearchSuggestionActive=-1;
}
function dgSuggestionsHighlight(index){
 if(!dgSearchSuggestionMatches.length)return;
 dgSearchSuggestionActive=(index+dgSearchSuggestionMatches.length)%dgSearchSuggestionMatches.length;
 const options=[...$("dealSearchSuggestions").querySelectorAll("[role=option]")];
 for(const [i,node] of options.entries()){
  const selected=i===dgSearchSuggestionActive;
  node.classList.toggle("dg-suggest-active",selected);
  node.setAttribute("aria-selected",String(selected));
 }
 const activeOption=options[dgSearchSuggestionActive];
 if(activeOption){
  $("dealSearchQuery").setAttribute("aria-activedescendant",activeOption.id);
  activeOption.scrollIntoView({block:"nearest"});
 }
}
function dgSuggestionsSelect(index){
 const row=dgSearchSuggestionMatches[index];
 if(!row||dgSearchAuthorizedId!==member?.id||!active)return;
 dgSuggestionsHide();
 $("dealSearchQuery").value=dgSearchClientName(row);
 $("dealSearchStatus").textContent="DEAL "+String(row.dealNumber||dgSearchRowId(row))+" sélectionné. Ouverture de la fiche…";
 $("dealSearchResults").replaceChildren();
 dgSearchOpenFile(row);
}
function dgSuggestionsRender(term){
 const results=dgSearchItems.filter(d=>dgSearchRecordMatches(d,term));
 const query=dgSearchNormalize(term);
 const score=d=>{
  const name=dgSearchNormalize(dgSearchClientName(d));
  const email=dgSearchNormalize(d.email||d.clientEmail||d.contactEmail||d.emailAddress);
  const phone=dgSearchPhoneDigits(d.phone||d.mobile||d.phoneNumber||d.telephone);
  const phoneQuery=dgSearchPhoneDigits(query);
  if(name.startsWith(query))return 0;
  if(email.startsWith(query))return 1;
  if(phoneQuery.length>=3&&phone.startsWith(phoneQuery))return 2;
  if(name.includes(query))return 3;
  if(email.includes(query))return 4;
  if(phoneQuery.length>=3&&phone.includes(phoneQuery))return 5;
  return 6;
 };
 results.sort((a,b)=>score(a)-score(b)||String(b.receivedAt||b.createdAt||b.bookingDate||"").localeCompare(String(a.receivedAt||a.createdAt||a.bookingDate||"")));
 dgSearchSuggestionMatches=results.slice(0,8);
 dgSearchSuggestionActive=-1;
 const list=$("dealSearchSuggestions");list.replaceChildren();
 if(!results.length){
  dgSuggestionsMessage("Aucun DEAL correspondant. Essayez un nom, un e-mail ou un téléphone plus complet.");
  return;
 }
 for(const [index,d] of dgSearchSuggestionMatches.entries()){
  const btn=document.createElement("button");
  btn.type="button";
  btn.id="dgSearchSuggestion"+index;
  btn.className="dg-search-suggestion";
  btn.setAttribute("role","option");
  btn.setAttribute("aria-selected","false");
  btn.tabIndex=-1;
  btn.append(dgEl("span",dgSearchClientName(d),"dg-search-suggestion-name"));
  const contact=[d.email||d.clientEmail||d.contactEmail||d.emailAddress,d.phone||d.mobile||d.phoneNumber||d.telephone].filter(Boolean).join(" · ");
  if(contact)btn.append(dgEl("span",contact,"dg-search-suggestion-info"));
  btn.append(dgEl("span","DEAL "+String(d.dealNumber||dgSearchRowId(d)||"—")+" · "+dgSearchLabel(d)+" · "+dgDateFr(d.bookingDate,d.bookingTime),"dg-search-suggestion-meta"));
  btn.addEventListener("mousedown",event=>event.preventDefault());
  btn.addEventListener("click",()=>dgSuggestionsSelect(index));
  list.append(btn);
 }
 if(results.length>8)list.append(dgEl("div",results.length+" résultats : continuez à écrire pour affiner.","dg-search-suggestion-state"));
 list.hidden=false;
 $("dealSearchQuery").setAttribute("aria-expanded","true");
 $("dealSearchQuery").removeAttribute("aria-activedescendant");
}
function dgSuggestionsQueue(){
 dgSuggestionsHide();
 const term=$("dealSearchQuery").value.trim();
 if(term.length<2||!active||$("dealSearchCard").hidden)return;
 const seq=dgSearchSuggestEpoch;
 dgSearchSuggestTimer=setTimeout(async()=>{
  if(seq!==dgSearchSuggestEpoch||$("dealSearchCard").hidden)return;
  dgSuggestionsMessage("Recherche des DEAL…");
  const owner=member?.id;
  try{
   await dgSearchLoadData(owner);
   if(seq!==dgSearchSuggestEpoch||member?.id!==owner||$("dealSearchQuery").value.trim()!==term||$("dealSearchCard").hidden)return;
   dgSuggestionsRender(term);
  }catch(e){
   if(seq!==dgSearchSuggestEpoch)return;
   dgSuggestionsMessage("Suggestions indisponibles : "+String(e.message||"réessayez."));
  }
 },250);
}
async function dgSearchRun(term){
 const stateMemberId=member?.id;
 dgSuggestionsHide();
 if(!active||!stateMemberId||loadTokens()?.role!=="member"||!(await allowed())){
  $("dealSearchStatus").textContent="Accès réservé aux collaborateurs habilités.";return;
 }
 const btn=$("dealSearchButton");btn.disabled=true;
 $("dealSearchStatus").textContent="Recherche des DEAL en cours…";
 try{
  await dgSearchLoadData(stateMemberId);
  if(!active||member?.id!==stateMemberId)return;
  dgSearchRender(term);
 }catch(e){
  dgSearchItems=[];dgSearchAuthorizedId="";dgSearchFetchedAt=0;
  $("dealSearchResults").replaceChildren();
  $("dealClientFile").hidden=true;
  $("dealSearchStatus").textContent=String(e.message||"Recherche momentanément indisponible.");
 }finally{btn.disabled=false;}
}
$("dealSearchQuery").addEventListener("input",dgSuggestionsQueue);
$("dealSearchQuery").addEventListener("focus",()=>{
 if($("dealSearchQuery").value.trim().length>=2&&$("dealSearchSuggestions").hidden)dgSuggestionsQueue();
});
$("dealSearchQuery").addEventListener("keydown",event=>{
 const list=$("dealSearchSuggestions");
 if(event.key==="Escape"&&!list.hidden){event.preventDefault();dgSuggestionsHide();return;}
 if(event.key==="ArrowDown"||event.key==="ArrowUp"){
  if(!list.hidden&&dgSearchSuggestionMatches.length){
   event.preventDefault();
   dgSuggestionsHighlight(dgSearchSuggestionActive+(event.key==="ArrowDown"?1:-1));
  }
 }else if(event.key==="Tab")dgSuggestionsHide();
});
document.addEventListener("pointerdown",event=>{
 if(!event.target.closest(".dg-deal-search-input-wrap"))dgSuggestionsHide();
});
$("dealSearchForm").addEventListener("submit",event=>{
 event.preventDefault();
 const term=$("dealSearchQuery").value.trim();
 if(!$("dealSearchSuggestions").hidden&&dgSearchSuggestionActive>=0){dgSuggestionsSelect(dgSearchSuggestionActive);return;}
 if(term.length<2){$("dealSearchStatus").textContent="Saisissez au moins deux caractères.";return;}
 dgSearchRun(term);
});
$("dealClientFileClose").addEventListener("click",()=>{
 dgCaseClear();
 $("dealClientFile").hidden=true;$("dealSearchQuery").focus();
});
/* Navigation de l’espace collaborateur : une seule rubrique visible. Le RDV est l’accueil. */
const DG_COLLAB_VIEWS={
 rdv:{hash:"#rdv",id:"operatorNewDealCard"},
 search:{hash:"#recherche",id:"dealSearchCard"},
 incoming:{hash:"#entrants",id:"incomingCard"},
 performance:{hash:"#performances",id:"operatorPerformance"},
 payments:{hash:"#paiements",id:"operatorPaymentsPage"}
};
function dgCollabViewForHash(){
 const hash=window.location.hash.toLowerCase();
 const alias={"#operatornewdealcard":"rdv","#dealsearchcard":"search","#incomingcard":"incoming","#operatorperformance":"performance","#payoutbox":"payments"};
 return alias[hash]||Object.keys(DG_COLLAB_VIEWS).find(key=>DG_COLLAB_VIEWS[key].hash===hash)||"rdv";
}
function dgShowCollabView(view,{scroll=false}={}){
 const current=Object.prototype.hasOwnProperty.call(DG_COLLAB_VIEWS,view)?view:"rdv";
 if(current!=="search")dgSuggestionsHide();
 for(const [key,config] of Object.entries(DG_COLLAB_VIEWS)){
  const pane=$(config.id);
  if(pane)pane.hidden=key!==current;
 }
 document.querySelectorAll("[data-dg-view-link]").forEach(link=>{
  if(link.dataset.dgViewLink===current)link.setAttribute("aria-current","page");
  else link.removeAttribute("aria-current");
 });
 if(scroll){
  const top=$("workspace").getBoundingClientRect().top+window.scrollY-16;
  window.scrollTo({top:Math.max(0,top),behavior:"smooth"});
 }
 if(current==="search"&&scroll){
  setTimeout(()=>$("dealSearchQuery").focus({preventScroll:true}),180);
 }
}
document.querySelectorAll("[data-dg-view-link]").forEach(link=>link.addEventListener("click",event=>{
 event.preventDefault();
 const view=link.dataset.dgViewLink;
 if(!Object.prototype.hasOwnProperty.call(DG_COLLAB_VIEWS,view))return;
 history.pushState(null,"",DG_COLLAB_VIEWS[view].hash);
 dgShowCollabView(view,{scroll:true});
}));
window.addEventListener("popstate",()=>dgShowCollabView(dgCollabViewForHash()));
window.addEventListener("hashchange",()=>dgShowCollabView(dgCollabViewForHash()));
dgShowCollabView(dgCollabViewForHash());


/* Visuel uniquement : menu gauche repliable comme l'administration, sans toucher aux données. */
const dgCollabSide=document.getElementById("dgCollabSidebar");
const dgCollabMini=document.getElementById("dgCollabSidebarMini");
const dgCollabMobile=document.getElementById("dgCollabMobileToggle");
const dgCollabOverlay=document.getElementById("dgCollabMenuOverlay");
function dgCollabSetMobileOpen(open){
 dgCollabSide.classList.toggle("dg-collab-open",open);
 dgCollabMobile.setAttribute("aria-expanded",String(open));
 dgCollabOverlay.hidden=!open;
 dgCollabOverlay.classList.toggle("dg-collab-open",open);
}
dgCollabMobile.addEventListener("click",()=>dgCollabSetMobileOpen(!dgCollabSide.classList.contains("dg-collab-open")));
dgCollabOverlay.addEventListener("click",()=>dgCollabSetMobileOpen(false));
dgCollabMini.addEventListener("click",()=>{
 const min=document.body.classList.toggle("dg-collab-sidebar-min");
 dgCollabMini.setAttribute("aria-expanded",String(!min));
 dgCollabMini.setAttribute("aria-label",min?"Déployer le menu":"Réduire le menu");
 dgCollabMini.title=min?"Déployer le menu":"Réduire le menu";
});
dgCollabSide.querySelectorAll(".dg-operator-nav a").forEach(link=>link.addEventListener("click",()=>dgCollabSetMobileOpen(false)));
window.addEventListener("keydown",event=>{if(event.key==="Escape")dgCollabSetMobileOpen(false);});
window.addEventListener("resize",()=>{if(window.innerWidth>=980&&dgCollabSide.classList.contains("dg-collab-open"))dgCollabSetMobileOpen(false);});

assess().catch(()=>show("connect"));

/* DEALGLASS — Appels Allo : brouillons privés, préremplissage uniquement. */
(function dgAlloDraftModule(){
 const form=$('rdv'),container=$('operatorNewDealCard');if(!form||!container||$('dgAlloDraftPanel'))return;
 const root=document.createElement('details');root.id='dgAlloDraftPanel';root.className='dg-step';root.open=true;
 root.innerHTML='<summary><span class="dg-step-title">☎ Appels Allo · Nouveaux rendez-vous</span><span id="dgAlloCount" class="dg-step-state"></span><span class="dg-step-chev" aria-hidden="true"></span></summary><div class="dg-step-body"><div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><p style="font-size:12px;margin:0;color:inherit">Sélectionnez un appel, contrôlez les informations puis enregistrez le DEAL comme d’habitude.</p><button id="dgAlloReload" type="button" class="btn alt">Actualiser</button></div><p id="dgAlloStatus" role="status" aria-live="polite" style="font-size:12px"></p><div id="dgAlloRows" style="display:grid;gap:8px"></div></div>';
 form.before(root);
 const API='https://dealglass-stripe-api.vercel.app/api/address-suggest?dgAlloDrafts=1',reload=$('dgAlloReload'),statusEl=$('dgAlloStatus'),rows=$('dgAlloRows'),count=$('dgAlloCount');
 let owner='',busy=false,loading=false,sequence=0,previousList='';
 const used=new Set();
 const ready=()=>active&&member?.id&&loadTokens()?.role==='member'&&!$('workspace').hidden;
 const live=(id,seq)=>ready()&&member.id===id&&sequence===seq;
 function clear(){sequence++;owner='';previousList='';used.clear();rows.replaceChildren();count.textContent='';statusEl.textContent='';}
 function element(tag,text){const e=document.createElement(tag);e.textContent=text;return e;}
 function fmt(date){if(!date)return '';const d=new Date(date);if(!Number.isFinite(d.getTime()))return '';const day=d.toLocaleDateString('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit'}),time=d.toLocaleTimeString('fr-FR',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'}).replace(':','h');return day+' à '+time;}
 function rdvText(x){const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(String(x.bookingDate||''));if(!m)return x.bookingDate?'RDV '+[x.bookingDate,x.bookingTime].filter(Boolean).join(' '):'RDV à vérifier';const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3],12));const wd=d.toLocaleDateString('fr-FR',{weekday:'short',timeZone:'UTC'});const t=String(x.bookingTime||'').replace(':','h');const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Paris'});const past=m[0]<today||(m[0]===today&&/^\d{1,2}:\d{2}/.test(x.bookingTime||'')&&String(x.bookingTime).padStart(5,'0')<new Date().toLocaleTimeString('fr-FR',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'}));return 'RDV '+wd+' '+m[3]+'/'+m[2]+(t?' à '+t:'')+(past?' (passé)':'');}
 function normalize(v){return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[‐‑–—]/g,'-').toLowerCase().trim();}
 async function api(id){const token=await accessToken();if(!token||!ready())throw Error('Session non autorisée.');const r=await fetch(API+(id?'&id='+encodeURIComponent(id):''),{headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(20000)});const d=await r.json();if(!r.ok||d.ok!==true)throw Object.assign(Error(d.error||'Appels Allo indisponibles.'),{status:r.status});return d;}
 function render(d){const list=Array.isArray(d.drafts)?d.drafts:[];const shown=list.filter(x=>!used.has(x.id));count.textContent=String(shown.length);const signature=JSON.stringify(shown);if(signature!==previousList){previousList=signature;rows.replaceChildren();for(const x of shown){const row=document.createElement('div');row.dataset.alloDraftRow=x.id;row.style.cssText='display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;border:1px solid #6a5386;border-radius:12px;padding:12px;background:#282135';const info=document.createElement('div');info.style.cssText='flex:1;min-width:170px';const name=[x.firstName,x.lastName].filter(Boolean).join(' ');const title=element('strong',name||'Client à identifier');title.style.color='#f5eaff';const sub=element('div',[x.vehicle||'Véhicule à préciser',rdvText(x),x.callDate?'Appel du '+fmt(x.callDate):''].filter(Boolean).join(' · '));sub.style.cssText='font-size:11px;color:#cbb9df;margin-top:3px';info.append(title,sub);const btn=element('button','⚡ Préremplir le DEAL');btn.type='button';btn.className='btn';btn.style.cssText='font-size:12px;padding:8px 12px';btn.addEventListener('click',()=>prefill(x.id,btn));const actions=document.createElement('div');actions.style.cssText='display:flex;flex-wrap:wrap;gap:7px;align-items:center';const dismiss=element('button','Écarter');dismiss.type='button';dismiss.className='btn alt';dismiss.style.cssText='font-size:12px;padding:8px 12px;color:#ffd2c9;border-color:#95645f';dismiss.setAttribute('aria-label','Écarter cet appel de la liste des brouillons');dismiss.addEventListener('click',()=>dismissAlloDraft(x.id,dismiss,btn));actions.append(btn,dismiss);row.append(info,actions);rows.append(row);}}
 if(!d.configured)statusEl.textContent='Connexion Allo en attente de configuration du webhook sécurisé.';
 else if(!shown.length)statusEl.textContent='Aucun nouveau brouillon reçu pour le moment.';
 else statusEl.textContent=shown.length+' appel(s) récent(s) à vérifier. Les 30 derniers appels qualifiés sont affichés.';
 }
 async function refresh(){if(!ready()){if(owner)clear();return;}if(owner&&owner!==member.id)clear();owner=member.id;if(loading||busy||document.hidden)return;loading=true;reload.disabled=true;const id=owner,seq=sequence;try{const d=await api();if(live(id,seq))render(d);}catch(e){if(live(id,seq))statusEl.textContent='Lecture non confirmée : '+String(e.message||'réessayez.');}finally{loading=false;reload.disabled=false;}}
 function value(key,v){const el=$(key);if(!el||typeof v!=='string'||!v.trim())return false;if(el.tagName==='SELECT'&&![...el.options].some(o=>o.value===v))return false;el.value=el.maxLength>0?v.slice(0,el.maxLength):v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return !!el.value;}
 async function prefill(id,btn){
  if(!ready()||busy||$('save').disabled)return;
  const populated=['firstName','lastName','phone','email','address','postalCode','city','plate','vehicle','bookingDate','bookingTime','context','privateNotes','callReference'].some(k=>String($(k)?.value||'').trim())||selectedGiftCodes().length||selectedGlazings().length;
  if(populated&&!confirm('Remplacer la saisie en cours par les données de cet appel Allo ?'))return;
  busy=true;btn.disabled=true;const user=member.id,seq=sequence;statusEl.textContent='Vérification de la référence et des doublons…';
  try{
   const result=await api(id);if(!live(user,seq)||$('save').disabled)return;
   const record=result.record;if(!record||record.id!==id||typeof record.callId!=='string'||!record.draft)throw Error('Réponse incomplète.');
   const d=record.draft;form.reset();await Promise.resolve();if(!live(user,seq))return;
   const warnings=[];
   for(const k of ['firstName','lastName','phone','email','address','postalCode','city','plate','vehicle','plate2','vehicle2','insurance2','plate3','vehicle3','insurance3','bookingDate','bookingTime','context'])value(k,d[k]);
   if(d.country)value('country',d.country);else warnings.push('Pays à confirmer.');
   if(d.insurance){const choices=[...$('insurance').options];const match=choices.find(o=>normalize(o.value)===normalize(d.insurance));if(match&&match.value!=='Autre')value('insurance',match.value);else{value('insurance','Autre');value('insuranceOther',d.insurance);}}
   const glazing=normalize(d.glazing);const available=[...document.querySelectorAll('input[name="glazingChoice"]')];const choices=available.filter(c=>c.value!=='Autre'&&glazing.includes(normalize(c.value)));
   if(/reparat|reparer|impact sans remplacement/.test(glazing)&&!glazing.includes('remplac'))warnings.push('Réparation éventuelle : vérifier avant création d’un DEAL de remplacement.');
   else if(choices.length&&choices.length<=2){for(const c of choices){c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));}}else if(d.glazing)warnings.push('Vitrage à préciser : '+d.glazing.slice(0,160));
   if(d.glazing2||d.glazing3)warnings.push('Vitrages des autres véhicules à contrôler manuellement.');
   const gift=normalize(d.giftCode);
   const mapped=[['wipers',/essuie[- ]glaces|wipers/],['bonus150',/bonus\s*150|bonus150/],['bonus200',/bonus\s*200|bonus200/],['franchise',/franchise/]];
   for(const [code,re] of mapped)if(re.test(gift)&&!/non offert|non convenu|aucun cadeau/.test(gift)){const c=document.querySelector('input[name="giftChoice"][value="'+code+'"]');if(c){c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));}}
   if(d.giftCode)warnings.push('Cadeaux annoncés à vérifier : '+d.giftCode.slice(0,160));
   const note=[d.privateNotes,d.typeIntervention?'Intervention : '+d.typeIntervention:'',d.reportedAppointmentConfirmed?'Allo indique un RDV convenu : confirmer manuellement.':'Confirmation du rendez-vous à vérifier.',...warnings].filter(Boolean).join('\n');
   value('privateNotes',note);value('callReference',record.callId);$('appointmentConfirmed').checked=false;$('consentFlag').checked=false;
   retryId=id;
   reflectGlazing();reflectGifts();for(const det of form.querySelectorAll('details')){dgStepStatus(det);}
   if(typeof dgShowCollabView==='function')dgShowCollabView('rdv');
   statusEl.textContent='✓ Fiche préremplie. Vérifiez les informations, la date, les cadeaux et le consentement avant d’enregistrer.';
   form.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){if(live(user,seq)){if(e.status===409){used.add(id);btn.textContent='Déjà associé';btn.disabled=true;previousList='';}statusEl.textContent=String(e.message||'Préremplissage non confirmé.');}}finally{busy=false;if(!used.has(id))btn.disabled=false;}
 }
 async function dismissAlloDraft(id,button,prefillButton){
 if(!ready()||busy||$('save').disabled)return;
 if(!confirm('Écarter cet appel de la liste ? Aucun DEAL existant ni appel Allo ne sera supprimé.'))return;
 busy=true;button.disabled=true;prefillButton.disabled=true;const user=member.id,seq=sequence;statusEl.textContent='Retrait du brouillon…';
 try{
 const token=await accessToken();if(!token||!live(user,seq))throw Error('Session non autorisée.');
 const response=await fetch(API,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(20000),body:JSON.stringify({action:'dismiss',id})});const result=await response.json();
 if(!response.ok||result.ok!==true||result.dismissed!==true||result.id!==id)throw Error(result.error||'Retrait non confirmé.');
 if(!live(user,seq))return;
 if(retryId===id){form.reset();retryId=null;reflectGlazing();reflectGifts();for(const det of form.querySelectorAll('details'))dgStepStatus(det);}
 used.add(id);button.closest('[data-allo-draft-row]')?.remove();previousList='';count.textContent=String(rows.children.length);statusEl.textContent='✓ Appel écarté.';
 }catch(e){if(live(user,seq))statusEl.textContent=String(e.message||'Retrait non confirmé.');}
 finally{busy=false;if(!used.has(id)){button.disabled=false;prefillButton.disabled=false;}else void refresh();}
 }
 document.addEventListener("dgAlloSaved",e=>{if(typeof e.detail?.id==="string"){used.add(e.detail.id);previousList="";void refresh();}});
 reload.addEventListener('click',refresh);
 const observer=new MutationObserver(()=>{if(!ready()){if(owner)clear();}else if(owner!==member.id)void refresh();});observer.observe($('workspace'),{attributes:true,attributeFilter:['hidden']});
 setInterval(()=>{if(ready()&&!document.hidden)void refresh();else if(!ready()&&owner)clear();},12000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});void refresh();
})();
