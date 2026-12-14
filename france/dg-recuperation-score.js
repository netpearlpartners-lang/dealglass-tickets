/* DEALGLASS ADMIN : récupération d'un DEAL attribué — motif et impact sur le score du centre.
   Décision de Chris du 14/12/2026 : selon la raison de la récupération, le score de performance du centre
   est pénalisé ou non. Utilisé par js/dg-repartition-paiement.js (retrait d'une attribution non acceptée,
   récupération d'un DEAL payé). Mode test : visible après ?recup=test (mémorisé), ?recup=off pour sortir. */
import {accessToken} from "./wix/client.js";

const API="https://dealglass-tickets.vercel.app/api/recuperations";
const ENABLED=false;
const NEW_SINCE="2026-12-14";
const REASONS=[
 ["erreur_attribution","Erreur d’attribution (mauvais centre ou mauvaise zone)",false],
 ["demande_client","Demande ou changement du client (date, lieu, préférence)",false],
 ["decision_dealglass","Décision DEALGLASS (rééquilibrage, urgence, centre plus proche)",false],
 ["indisponible_prevenu","Centre indisponible mais prévenu à temps / force majeure",false],
 ["sans_reponse","Centre injoignable ou sans réponse dans les délais",true],
 ["refus_centre","Refus du centre sans motif valable",true],
 ["rdv_non_honore","Rendez-vous non honoré ou retard important",true],
 ["qualite","Qualité de service / plainte du client",true],
 ["autre","Autre motif (à préciser)",null]
];
const ERRORS={reserve_administrateur:"action réservée à l’administrateur",recuperation_non_faite:"le DEAL est encore attribué au centre",
 centre_non_lie_au_deal:"ce centre n’apparaît pas dans l’historique du DEAL",hors_zone_sans_penalite:"DEAL hors zone : pas de pénalité possible",
 motif_a_preciser:"précisez le motif (8 caractères minimum)",impact_a_choisir:"choisissez l’impact sur le score",
 historique_deal_illisible:"historique du DEAL illisible",decision_non_confirmee:"enregistrement non confirmé",connexion_requise:"session expirée",
 erreur_interne:"service momentanément indisponible"};

function allowed(){
 if(ENABLED)return true;
 try{
  const q=new URLSearchParams(location.search).get("recup");
  if(q==="test")localStorage.setItem("dg_recup_test","1");
  if(q==="off")localStorage.removeItem("dg_recup_test");
  return localStorage.getItem("dg_recup_test")==="1";
 }catch{return false;}
}
const mk=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const uid=()=>(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12));
function newBadge(){
 const start=Date.parse(NEW_SINCE+"T00:00:00");
 if(Date.now()>=start+30*864e5)return null;
 const b=mk("span","Nouveau","dg-new-badge");b.title="Nouvelle fonctionnalité";return b;
}
function style(){
 if(document.getElementById("dgRecupScoreStyle"))return;
 const st=document.createElement("style");st.id="dgRecupScoreStyle";
 st.textContent=`
.dg-recup-score{border:1px solid rgba(167,139,250,.45)!important;border-radius:14px!important;padding:16px 18px 14px!important;margin:12px 0 14px!important;background:rgba(124,92,255,.08)!important;color:#efe9ff!important;min-width:0}
.dg-recup-score legend{display:flex;align-items:center;gap:8px;padding:0 8px;font-size:15px;font-weight:800;color:#fff}
.dg-recup-score .dg-recup-step{display:block;margin:4px 0 6px;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#c4b5fd}
.dg-recup-score select{width:100%;margin:0 0 14px;min-height:46px}
.dg-recup-score .dg-recup-impact{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.dg-recup-score .dg-recup-choice{display:flex!important;align-items:flex-start;gap:12px;margin:0!important;padding:12px 14px;border:1.5px solid rgba(255,255,255,.18);border-radius:12px;background:rgba(255,255,255,.04);cursor:pointer;transition:border-color .15s,background .15s;width:auto!important}
.dg-recup-score .dg-recup-choice:hover{border-color:rgba(255,255,255,.35)}
.dg-recup-score .dg-recup-choice input[type=radio]{appearance:auto;-webkit-appearance:radio;flex:none;width:18px!important;height:18px!important;min-height:0!important;margin:2px 0 0!important;padding:0!important;border:0!important;box-shadow:none!important;background:none!important}
.dg-recup-score .dg-recup-choice b{display:block;font-size:14.5px;line-height:1.3}
.dg-recup-score .dg-recup-choice small{display:block;margin-top:3px;font-size:12.5px;font-weight:500;color:#cfc6e8;line-height:1.35}
.dg-recup-score .dg-recup-choice.good b{color:#4ade80}.dg-recup-score .dg-recup-choice.bad b{color:#f87171}
.dg-recup-score .dg-recup-choice.good input{accent-color:#22c55e}.dg-recup-score .dg-recup-choice.bad input{accent-color:#ef4444}
.dg-recup-score .dg-recup-choice.good.is-on{border-color:#22c55e;background:rgba(34,197,94,.14)}
.dg-recup-score .dg-recup-choice.bad.is-on{border-color:#ef4444;background:rgba(239,68,68,.14)}
.dg-recup-score .dg-recup-choice.is-disabled{opacity:.45;cursor:not-allowed}
.dg-recup-score .dg-recup-hint{margin:10px 0 0;font-size:12.5px;color:#b8a9d9}
.dg-recup-form{display:flex!important;flex-direction:column!important;align-items:stretch!important;gap:10px!important}
.dg-recup-form>label{display:flex!important;flex-direction:column!important;gap:6px;width:100%!important;font-weight:700}
.dg-recup-form>label input,.dg-recup-form>label textarea{width:100%!important;box-sizing:border-box}
.dg-recup-form>button{align-self:flex-start}
.dg-new-badge{display:inline-block;padding:1px 8px;border-radius:99px;background:#ff3d7f;color:#fff;font-size:10.5px;font-weight:800;line-height:1.7;letter-spacing:.03em;text-transform:uppercase}
@media (max-width:700px){.dg-recup-score .dg-recup-impact{grid-template-columns:1fr}}
`;
 document.head.appendChild(st);
}

function fields(d,{accepted=false,reasonInput=null}={}){
 style();
 const ref="rec-"+uid();
 const outOfZone=String(d.assignmentZoneStatus||d.zoneStatus||"").toLowerCase()==="outside";
 const box=mk("fieldset",undefined,"dg-recup-score");
 const legend=mk("legend","↩ Récupération du DEAL");const nb=newBadge();if(nb)legend.append(nb);
 const select=mk("select");select.required=true;
 select.append(new Option("Choisir la raison…",""));
 for(const [code,label] of REASONS)select.append(new Option(label,code));
 const impact=mk("div",undefined,"dg-recup-impact");impact.setAttribute("role","radiogroup");
 const name="dgRecupImpact-"+ref;
 const opt=(value,title,sub,cls)=>{const l=mk("label",undefined,"dg-recup-choice "+cls);const r=mk("input");r.type="radio";r.name=name;r.value=value;const t=mk("span");t.append(mk("b",title),mk("small",sub));l.append(r,t);return {l,r};};
 const no=opt("0","✓ Ne pas pénaliser","Aucun effet sur le score du centre.","good");
 const yes=opt("1","⚠ Pénaliser le score","Compté comme un refus pendant 90 jours.","bad");
 impact.append(no.l,yes.l);
 const paint=()=>{for(const o of [no,yes]){o.l.classList.toggle("is-on",o.r.checked);o.l.classList.toggle("is-disabled",o.r.disabled);}};
 no.r.addEventListener("change",paint);yes.r.addEventListener("change",paint);
 const hint=mk("p","","dg-recup-hint");
 if(outOfZone){yes.r.disabled=true;no.r.checked=true;hint.textContent="DEAL hors zone du centre : aucune pénalité possible (règle hors zone).";}
 paint();
 box.append(legend,mk("span","1 · Raison","dg-recup-step"),select,mk("span","2 · Score de "+(d.partnerName||"ce centre"),"dg-recup-step"),impact,hint);
 queueMicrotask(()=>{const f=box.parentElement;if(f&&f.tagName==="FORM")f.classList.add("dg-recup-form");});
 let lastAuto="";
 select.addEventListener("change",()=>{
  const r=REASONS.find(x=>x[0]===select.value);
  if(r&&!outOfZone){if(r[2]===true)yes.r.checked=true;else if(r[2]===false)no.r.checked=true;else{yes.r.checked=false;no.r.checked=false;}}
  paint();
  if(!outOfZone)hint.textContent=r?(r[2]===null?"Choisissez si ce motif doit pénaliser le centre.":"Choix proposé pour ce motif : vous pouvez le modifier."):"";
  if(reasonInput&&r&&(!reasonInput.value.trim()||reasonInput.value.trim()===lastAuto)){lastAuto=r[0]==="autre"?"":r[1];reasonInput.value=lastAuto;}
 });
 const values=()=>{
  const r=REASONS.find(x=>x[0]===select.value);
  const imp=yes.r.checked?true:no.r.checked?false:null;
  return {reasonCode:select.value,label:r?r[1]:"",impact:imp,reason:reasonInput?reasonInput.value.trim():""};
 };
 const api={
  node:box,failed:false,
  check(){
   const v=values();
   if(!v.reasonCode){select.focus();return "Choisissez la raison de la récupération.";}
   if(v.impact===null)return "Choisissez si le score du centre est pénalisé ou non.";
   if(v.reasonCode==="autre"&&v.reason.length<8)return "Précisez le motif (8 caractères minimum).";
   return "";
  },
  confirmText(){return values().impact?"⚠ Le score du centre SERA pénalisé (refus compté).":"Le score du centre ne sera PAS pénalisé.";},
  async apply(){
   const v=values();
   let last;
   for(let i=0;i<3;i++){
    try{
     const token=await accessToken();if(!token)throw Error("connexion_requise");
     const r=await fetch(API,{method:"POST",credentials:"omit",cache:"no-store",
      headers:{Authorization:"Bearer "+token,"X-DG-Space":"team","Content-Type":"application/json"},
      body:JSON.stringify({action:"decide",dealId:d.id,partnerKey:d.partnerKey,partnerName:d.partnerName||"",
       reasonCode:v.reasonCode,reason:v.reason,impact:v.impact,wasAccepted:accepted,outOfZone,recoveryRef:ref})});
     const j=await r.json().catch(()=>({}));
     if(!r.ok||j.ok!==true){const e=Error(j.error||"erreur_interne");e.code=j.error;if(r.status<500&&r.status!==409)throw e;last=e;}
     else{api.failed=false;return j.decision?.impact?"Score du centre pénalisé (motif : "+v.label+").":"Score du centre non pénalisé (motif : "+v.label+").";}
    }catch(e){last=e;if(e.code&&e.code!=="recuperation_non_faite"&&e.code!=="erreur_interne")break;}
    await new Promise(res=>setTimeout(res,1200*(i+1)));
   }
   api.failed=true;
   throw Error(ERRORS[last?.message]||last?.message||"erreur");
  },
  retryInto(target){
   if(!target)return;
   const b=mk("button","↻ Réessayer d’enregistrer le choix pour le score","btn alt");b.type="button";b.style.marginLeft="8px";
   b.addEventListener("click",async()=>{b.disabled=true;try{const m=await api.apply();target.textContent="✅ "+m;}catch(e){b.disabled=false;target.append(" ⚠ "+e.message);}});
   target.append(" ",b);
  }
 };
 return api;
}

if(allowed())window.dgRecoveryScore={enabled:true,fields};
