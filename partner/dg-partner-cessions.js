/* DEALGLASS PARTNER : « Cessions de créance ».
   Reprise, au nom de chaque centre, du dossier sinistre du site INTER GLASS (Otto Parbrizz) :
   fiche client (pré-remplie depuis un DEAL payé), 5 pièces justificatives, signature du client au doigt
   (preuve horodatée), dossier PDF (cession de créance, synthèse, déclaration de sinistre, ordre de réparation,
   notification, convention, pièces), liste des assurances du centre et envoi du dossier à l'assurance. */
import {subscribeMember,getMemberState} from './wix/member-store.js';
import {accessToken} from './wix/client.js';

const API='https://dealglass-tickets.vercel.app/api/cessions';
const ENABLED=false;
const CHUNK=250000;
const DOC_TYPES=[["carte_grise","Carte grise"],["attestation","Attestation d’assurance"],["controle_technique","Contrôle technique"],["facture","Facture"],["bon_livraison","Bon de livraison du pare-brise"]];
const CENTRE_DOC_TYPES=[["kbis","Extrait Kbis"],["rc_pro","Attestation RC professionnelle"]];
const PHOTO_TYPES=[["photo_avant","Avant l’intervention"],["photo_pendant","Pendant l’intervention"],["photo_apres","Après l’intervention"]];
const photoCache=new Map();
const FIELDS=["prenom","nom","telephone","email","adresse","complementAdresse","codePostal","ville","immatriculation","vehicule","vitrage","assurance","numeroContrat","rdvDate","rdvHeure","lieuIntervention","dateSinistre","franchise","vin","anneeVehicule","assureurAdresse","assureurTel","assureurEmail","notes"];
const MAIL_RE=/^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ERRORS={trop_de_photos:"15 photos maximum par étape : supprimez-en une pour en ajouter une autre.",connexion_requise:"Connexion expirée. Reconnectez-vous.",membre_inconnu:"Connexion expirée. Reconnectez-vous.",partenaire_non_reconnu:"Votre compte n’est pas encore relié à un centre actif. Contactez DEALGLASS.",nom_requis:"Indiquez au moins le nom du client.",telephone_requis:"Indiquez le numéro de téléphone du client.",dossier_introuvable:"Ce dossier n’existe plus.",dossier_existe_deja:"Un dossier existe déjà pour ce DEAL.",deal_non_paye:"Le DEAL doit être payé pour créer la cession de créance.",deal_introuvable:"DEAL introuvable.",lu_et_approuve_requis:"Le client doit cocher « J’ai lu et j’approuve ».",signature_invalide:"Signature illisible : recommencez.",signature_requise:"Faites d’abord signer le client.",email_assurance_invalide:"Adresse e-mail de l’assurance invalide.",nom_assurance_requis:"Indiquez le nom de l’assurance.",assurance_existe_deja:"Cette assurance existe déjà dans la liste : utilisez « Modifier ».",societe_incomplete:"Indiquez l’enseigne et la raison sociale.",siren_invalide:"Le SIREN doit compter 9 chiffres (ou 14 pour un SIRET).",email_invalide:"Adresse e-mail invalide.",logo_invalide:"Logo : choisissez une image PNG ou JPEG.",logo_trop_lourd:"Logo trop lourd : choisissez une image plus petite.",format_non_accepte:"Format non accepté : photo (JPG, PNG…) ou PDF uniquement.",piece_introuvable:"Document introuvable.",requete_trop_grande:"Envoi trop lourd.",erreur_interne:"Service momentanément indisponible. Réessayez dans un instant."};
const $=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const eur=n=>(Math.round((+n||0)*100)/100).toLocaleString("fr-FR",{minimumFractionDigits:2,maximumFractionDigits:2})+" €";
const fr=s=>{if(!s)return "";const [y,m,d]=String(s).slice(0,10).split("-");return d?d+"/"+m+"/"+y:s;};
const errText=e=>{const m=String(e?.message||"");if(ERRORS[m])return ERRORS[m];if(m.startsWith("a_completer_"))return "À compléter avant signature : "+m.slice(12).split("_").join(", ")+".";return ERRORS.erreur_interne;};
let centreDocs=[],active=false,started=false,centre=null,centreComplete=false,centreMissing=[],assureurs=[],dossiers=[],current=null,docs=[],pendingDeal=null;

function allowed(){
 if(ENABLED)return true;
 try{
  const q=new URLSearchParams(window.location.search).get("cessions");
  if(q==="test")window.localStorage.setItem("dg_cessions_test","1");
  if(q==="off")window.localStorage.removeItem("dg_cessions_test");
  const v=window.localStorage.getItem("dg_cessions_test");
  return v==="1"||v==="compte";
 }catch{return false;}
}
async function api(method,query="",body){
 const token=await accessToken();
 if(!token)throw Error("connexion_requise");
 const r=await fetch(API+query,{method,cache:"no-store",credentials:"omit",
  headers:{Authorization:"Bearer "+token,"X-DG-Space":"partner",...(body?{"Content-Type":"application/json"}:{})},
  body:body?JSON.stringify(body):undefined});
 const out=await r.json().catch(()=>({}));
 if(!r.ok||out.ok!==true)throw Error(out.error||"erreur_interne");
 return out;
}
let toastT;
function toast(msg){let t=$("dgCsToast");if(!t){t=document.createElement("div");t.id="dgCsToast";t.className="dg-cs-toast";t.setAttribute("role","status");document.body.appendChild(t);}t.textContent=msg;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>t.hidden=true,4500);}

/* ---------- bibliothèques PDF (chargées à la demande) ---------- */
const libs={};
function loadScript(src){
 if(!libs[src])libs[src]=new Promise((res,rej)=>{const s=document.createElement("script");s.src=src;s.onload=res;s.onerror=()=>{delete libs[src];rej(Error("Chargement impossible : "+src));};document.head.appendChild(s);});
 return libs[src];
}
async function ensureLibs(){
 await Promise.all([
  loadScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"),
  loadScript("https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js")
 ]);
}

/* ---------- pièces jointes ---------- */
const uid=()=>(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12));
function bufToB64(buf){let s="";const b=new Uint8Array(buf);for(let i=0;i<b.length;i+=0x8000)s+=String.fromCharCode.apply(null,b.subarray(i,i+0x8000));return btoa(s);}
function b64ToBytes(b64){const s=atob(b64);const u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u;}
async function compressImage(file,max=1800,quality=0.78){
 const url=URL.createObjectURL(file);
 try{
  const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=url;});
  const r=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
  const c=document.createElement("canvas");c.width=Math.round(img.naturalWidth*r);c.height=Math.round(img.naturalHeight*r);
  const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);
  return c.toDataURL("image/jpeg",quality).split(",")[1];
 }finally{URL.revokeObjectURL(url);}
}
async function uploadDoc(dossierId,type,file,onProgress,opts={}){
 let mime=file.type||"",b64;
 if(/^image\//.test(mime)||(opts.photo&&!mime)){b64=await compressImage(file,opts.max||1800,opts.quality||0.78);mime="image/jpeg";}
 else if(opts.photo)throw Error("Choisissez une photo (image).");
 else if(mime==="application/pdf"||/\.pdf$/i.test(file.name)){
  if(file.size>12*1024*1024)throw Error("Fichier PDF trop lourd (12 Mo maximum).");
  b64=bufToB64(await file.arrayBuffer());mime="application/pdf";
 }else throw Error(ERRORS.format_non_accepte);
 const docId=uid(),total=Math.ceil(b64.length/CHUNK),name=opts.name||file.name||(type+".jpg");
 for(let part=0;part<total;part++){
  await api("POST","",{action:"upload",dossierId,docId,type,name,mime,size:Math.round(b64.length*0.75),part,total,data:b64.slice(part*CHUNK,(part+1)*CHUNK)});
  onProgress&&onProgress((part+1)/total);
 }
 if(opts.photo)photoCache.set(docId,"data:image/jpeg;base64,"+b64);
 return docId;
}
async function getDocData(doc){
 const parts=[];
 for(let part=0;part<(doc.total||1);part++){const r=await api("GET","?doc="+encodeURIComponent(doc.docId)+"&part="+part);parts.push(r.data);}
 return {name:doc.name,mime:doc.mime,type:doc.type,base64:parts.join("")};
}
function downloadBlob(blob,name){
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000);
}

/* ---------- signature ---------- */
function browserName(){
 const u=navigator.userAgent;
 return /Edg\//.test(u)?"Edge":/SamsungBrowser/.test(u)?"Samsung Internet":/Firefox\//.test(u)?"Firefox":/CriOS|Chrome\//.test(u)?"Chrome":/Safari\//.test(u)?"Safari":"Navigateur";
}
function openSignaturePad({clientName,recapHtml,onValidate}){
 const ov=document.createElement("div");
 ov.className="dg-cs-ov";
 ov.innerHTML='<div class="dg-cs-box" role="dialog" aria-modal="true" aria-labelledby="dgCsSigTitle">'+
  '<h2 id="dgCsSigTitle">Signature du client</h2>'+
  '<div class="dg-cs-recap">'+recapHtml+'</div>'+
  '<label class="dg-cs-check"><input type="checkbox" id="dgCsSigRead"> <span>Je, <b>'+esc(clientName)+'</b>, ai lu et j’approuve la cession de créance, la déclaration de sinistre, l’ordre de réparation et la convention.</span></label>'+
  '<p class="dg-cs-muted">Signez avec le doigt dans le cadre ci-dessous :</p>'+
  '<canvas class="dg-cs-pad" id="dgCsSigPad"></canvas>'+
  '<p class="dg-cs-err" id="dgCsSigErr" role="alert"></p>'+
  '<div class="dg-cs-actions"><button type="button" class="btn alt" id="dgCsSigClear">Effacer</button><button type="button" class="btn alt" id="dgCsSigCancel">Annuler</button><span class="dg-cs-spacer"></span><button type="button" class="btn" id="dgCsSigOk">Valider la signature</button></div>'+
  '</div>';
 document.body.appendChild(ov);
 document.body.style.overflow="hidden";
 const cv=ov.querySelector("#dgCsSigPad"),ctx=cv.getContext("2d");
 let drawing=false,empty=true,last=null;
 function size(){
  const r=cv.getBoundingClientRect(),dpr=window.devicePixelRatio||1;
  const img=empty?null:cv.toDataURL();
  cv.width=Math.round(r.width*dpr);cv.height=Math.round(r.height*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.lineWidth=2.6;ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle="#0B1726";
  if(img){const i=new Image();i.onload=()=>ctx.drawImage(i,0,0,r.width,r.height);i.src=img;}
 }
 size();
 const onResize=()=>size();window.addEventListener("resize",onResize);
 const pos=e=>{const r=cv.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
 cv.addEventListener("pointerdown",e=>{e.preventDefault();cv.setPointerCapture(e.pointerId);drawing=true;last=pos(e);ctx.beginPath();ctx.arc(last.x,last.y,1.2,0,Math.PI*2);ctx.fillStyle="#0B1726";ctx.fill();empty=false;});
 cv.addEventListener("pointermove",e=>{if(!drawing)return;e.preventDefault();const p=pos(e);ctx.beginPath();ctx.moveTo(last.x,last.y);const mx=(last.x+p.x)/2,my=(last.y+p.y)/2;ctx.quadraticCurveTo(last.x,last.y,mx,my);ctx.lineTo(p.x,p.y);ctx.stroke();last=p;});
 const end=()=>{drawing=false;};
 cv.addEventListener("pointerup",end);cv.addEventListener("pointercancel",end);cv.addEventListener("pointerleave",end);
 const close=()=>{window.removeEventListener("resize",onResize);document.body.style.overflow="";ov.remove();};
 ov.querySelector("#dgCsSigClear").onclick=()=>{ctx.clearRect(0,0,cv.width,cv.height);empty=true;};
 ov.querySelector("#dgCsSigCancel").onclick=close;
 ov.querySelector("#dgCsSigOk").onclick=async()=>{
  const err=ov.querySelector("#dgCsSigErr");
  if(!ov.querySelector("#dgCsSigRead").checked){err.textContent="Le client doit cocher « J’ai lu et j’approuve ».";return;}
  if(empty){err.textContent="Le client doit signer dans le cadre.";return;}
  const btn=ov.querySelector("#dgCsSigOk");btn.disabled=true;btn.textContent="Enregistrement…";
  try{
   const t=document.createElement("canvas");const w=cv.width,h=cv.height;t.width=w;t.height=h;t.getContext("2d").drawImage(cv,0,0);
   const px=t.getContext("2d").getImageData(0,0,w,h).data;let x0=w,y0=h,x1=0,y1=0;
   for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2)if(px[(y*w+x)*4+3]>10){if(x<x0)x0=x;if(y<y0)y0=y;if(x>x1)x1=x;if(y>y1)y1=y;}
   const pad=12;x0=Math.max(0,x0-pad);y0=Math.max(0,y0-pad);x1=Math.min(w,x1+pad);y1=Math.min(h,y1+pad);
   const s=Math.min(1,700/(x1-x0));
   const o=document.createElement("canvas");o.width=Math.max(1,Math.round((x1-x0)*s));o.height=Math.max(1,Math.round((y1-y0)*s));
   o.getContext("2d").drawImage(t,x0,y0,x1-x0,y1-y0,0,0,o.width,o.height);
   await onValidate({signature:o.toDataURL("image/png"),navigateur:browserName()});
   close();
  }catch(e){err.textContent="Enregistrement impossible : "+errText(e);btn.disabled=false;btn.textContent="Valider la signature";}
 };
}

/* ---------- dossier PDF (au nom du centre, cessionnaire) ---------- */
function company(){
 const c=centre||{};
 return {enseigne:c.enseigne||"",societe:c.societe||"",adresse:c.adresse||"",cp:c.cp||"",ville:c.ville||"",tel:c.tel||"",email:c.email||"",siren:c.siren||"",logo:c.logo||""};
}
const CSS=`
.igd-wrap{position:fixed;left:-12000px;top:0;width:794px;background:#fff;z-index:-1}
.igd-page{width:794px;height:1123px;box-sizing:border-box;padding:40px 50px 74px;display:flex;flex-direction:column;background:#fff;color:#1d2733;font:12px/1.5 Helvetica,Arial,sans-serif;position:relative;overflow:hidden}
.igd-page *{box-sizing:border-box}
.igd-head{display:flex;gap:16px;align-items:center;padding-bottom:10px;border-bottom:3px solid #7750f1}
.igd-logo{height:54px;width:auto;max-width:180px;object-fit:contain}
.igd-head b{font-size:15px;letter-spacing:.06em;color:#3b2a7a}
.igd-head small{display:block;color:#5b6b7b;font-size:10.5px;line-height:1.45}
.igd-kick{margin:12px 0 2px;font-size:9.5px;font-weight:700;letter-spacing:.2em;color:#3b2a7a;text-transform:uppercase}
.igd-title{font-size:21px;font-weight:700;margin:0;color:#0B1726}
.igd-sub{color:#6b7b8b;font-size:10.5px;margin:2px 0 8px;padding-bottom:8px;border-bottom:1px solid #d9e1e8}
.igd-row{display:flex;gap:10px;margin:8px 0}
.igd-box{border:1px solid #d5dee6;border-radius:10px;padding:9px 12px;min-width:0;flex:none}
.igd-row>.igd-box{flex:1}
.igd-box.hl{background:#f1eefc;border-color:#b9a8ef}
.igd-lbl{font-size:8.5px;font-weight:700;letter-spacing:.18em;color:#7a8a99;text-transform:uppercase;margin:6px 0 2px}
.igd-lbl:first-child{margin-top:0}
.igd-box h4{margin:0 0 2px;font-size:12.5px;color:#0B1726}
.igd-kv{display:grid;grid-template-columns:150px 1fr;gap:2px 10px;font-size:11px}
.igd-kv span{color:#6b7b8b}
.igd-p{font-size:11px;margin:5px 0;color:#2c3744}
.igd-art{font-size:10.5px;font-weight:700;letter-spacing:.12em;margin:10px 0 2px;color:#0B1726}
.igd-sign{display:flex;gap:12px;margin-top:auto;padding-top:10px}
.igd-sbox{flex:1;border:1px solid #d5dee6;border-radius:10px;padding:9px 12px}
.igd-ev{border:1px solid #d5dee6;border-radius:8px;padding:6px 10px;margin-top:5px;font-size:9.5px;line-height:1.4;color:#4b5b6b}
.igd-ev .ok{display:inline-block;background:#2f9b67;color:#fff;border-radius:99px;padding:2px 10px;font-weight:700;font-size:9.5px;margin-bottom:5px}
.igd-ev code{font:9px/1.35 Courier,monospace;word-break:break-all;color:#1d2733}
.igd-sigimg{display:flex;align-items:center;gap:12px;border:1px solid #e3e9ee;border-radius:8px;margin-top:6px;padding:5px 10px;min-height:64px}
.igd-sigimg img{max-height:62px;max-width:220px}
.igd-sigimg i{font-size:11px;color:#4b5b6b}
.igd-cachet{border:1.5px solid #3b2a7a;border-radius:6px;padding:7px 10px;color:#3b2a7a;font-size:9.5px;text-align:center;line-height:1.35;margin:8px auto 2px;width:200px}
.igd-cachet b{display:block;font-size:12px;letter-spacing:.06em}
.igd-foot{position:absolute;left:50px;right:50px;bottom:24px;border-top:1px solid #d9e1e8;padding-top:7px;font-size:9px;color:#7a8a99;display:flex;justify-content:space-between;gap:10px}
.igd-foot b{color:#3b4b5b}
.igd-annex{display:flex;align-items:center;justify-content:center;border:1px solid #e3e9ee;border-radius:10px;background:#f6f3ec;flex:1;min-height:0;margin-top:6px;overflow:hidden}
.igd-annex img{max-width:100%;max-height:100%;object-fit:contain}
.igd-pend{color:#b26b00;font-weight:700}
`;
function head(kick,title,sub){
 const c=company();
 return '<div class="igd-head">'+(c.logo?'<img class="igd-logo" src="'+esc(c.logo)+'" alt="">':'')+'<div><b>'+esc(c.enseigne)+'</b><small>'+esc(c.societe)+' · '+esc(c.adresse)+', '+esc(c.cp)+' '+esc(c.ville)+'<br>'+esc(c.tel)+' · '+esc(c.email)+'<br>SIREN '+esc(c.siren)+'</small></div></div>'+
  '<p class="igd-kick">'+esc(kick)+'</p><h1 class="igd-title">'+esc(title)+'</h1><p class="igd-sub">'+esc(sub)+'</p>';
}
const foot=(n,total)=>{const c=company();return '<div class="igd-foot"><div><b>'+esc(c.enseigne)+'</b> · '+esc(c.societe)+' · SIREN '+esc(c.siren)+'<br>'+esc(c.adresse)+' – '+esc(c.cp)+' '+esc(c.ville)+' · Tél. '+esc(c.tel)+' · '+esc(c.email)+'</div><div>'+n+' / '+total+'</div></div>';};
function ctx(d){
 const nom=[d.nom,d.prenom].filter(Boolean).join(" ").toUpperCase()||"—";
 const adr=[d.adresse,d.complementAdresse].filter(Boolean).join(", ");
 const sd=d.signatureDate?new Date(d.signatureDate):null;
 const lieu=d.signatureLieu||d.ville||company().ville||"";
 const fait=sd?"Fait à "+lieu+", le "+sd.toLocaleDateString("fr-FR")+" à "+sd.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}).replace(":","h"):"Fait à "+lieu+", le ____/____/______";
 const veh=d.vehicule||"—";
 return {nom,adr,adrFull:[adr,[d.codePostal,d.ville].filter(Boolean).join(" ")].filter(Boolean).join(", ")||"—",fait,veh,sd,d,
  marque:veh.split(" ")[0]||"—",modele:veh.split(" ").slice(1).join(" ")||"—"};
}
function evidence(x){
 const d=x.d;
 if(!d.signatureClient)return '<div class="igd-ev"><span class="igd-pend">En attente de la signature du client</span></div><div class="igd-sigimg"><i>Lu et approuvé</i></div>';
 return '<div class="igd-ev"><span class="ok">✓ SIGNATURE ÉLECTRONIQUE SIMPLE (eIDAS)</span><br>'+
  '<b>Horodatage</b> '+esc(x.sd.toLocaleDateString("fr-FR")+" à "+x.sd.toLocaleTimeString("fr-FR"))+(d.signatureIP?' · <b>Origine IP</b> '+esc(d.signatureIP):'')+'<br>'+
  '<b>Navigateur</b> '+esc(d.signatureNavigateur||"—")+' · <b>Algorithme</b> SHA-256<br>'+
  '<b>Empreinte de l’image de signature</b><br><code>'+esc(d.signatureHash||"")+'</code><br><span style="font-size:8.5px">Articles 1366 et 1367 du Code civil</span></div>'+
  '<div class="igd-sigimg"><i>Lu et<br>approuvé</i><img src="'+esc(d.signatureClient)+'" alt=""></div>';
}
const cachet=()=>{const c=company();return '<div class="igd-cachet"><b>'+esc(c.enseigne)+'</b>'+esc(c.societe)+'<br>'+esc(c.adresse)+'<br>'+esc(c.cp+" "+c.ville)+'<br>SIREN '+esc(c.siren)+'</div>';};
const kv=rows=>'<div class="igd-kv">'+rows.map(([k,v])=>'<span>'+esc(k)+'</span><div>'+esc(v||"—")+'</div>').join("")+'</div>';
function debiteur(d){
 return '<div class="igd-box"><p class="igd-lbl">Débiteur cédé'+(d.assureurTel?' · '+esc(d.assureurTel):'')+'</p><h4>'+esc(d.assurance||"—")+'</h4>'+
  '<p class="igd-lbl">Adresse</p><div>'+esc(d.assureurAdresse||"—")+'</div><p class="igd-lbl">E-mail</p><div>'+esc(d.assureurEmail||"—")+'</div>'+
  '<p class="igd-lbl">N° sinistre</p><div>'+esc(d.numeroContrat||"—")+'</div></div>';
}
function cedant(x){
 const d=x.d;
 return '<div class="igd-box"><p class="igd-lbl">Cédant'+(d.telephone?' · '+esc(d.telephone):'')+'</p><h4>'+esc(x.nom)+'</h4><p class="igd-lbl">Adresse</p><div>'+esc(x.adrFull)+'</div><p class="igd-lbl">E-mail</p><div>'+esc(d.email||"—")+'</div></div>';
}
function cessionnaire(){
 const c=company();
 return '<div class="igd-box hl"><p class="igd-lbl">Cessionnaire · '+esc(c.tel)+'</p><h4>'+esc(c.enseigne+" – "+c.societe)+'</h4><p class="igd-lbl">Adresse</p><div>'+esc(c.adresse+", "+c.cp+" "+c.ville)+'</div><p class="igd-lbl">E-mail</p><div>'+esc(c.email)+'</div><p class="igd-lbl">SIREN</p><div>'+esc(c.siren)+'</div></div>';
}
function signBlock(x,leftTitle,rightTitle,opts={}){
 const left='<div class="igd-sbox"><p class="igd-lbl">'+esc(leftTitle)+'</p><h4>'+esc(company().enseigne)+'</h4><div style="font-size:10.5px;color:#6b7b8b">'+esc(x.fait)+'</div>'+cachet()+'</div>';
 const right='<div class="igd-sbox"><p class="igd-lbl">'+esc(rightTitle)+'</p><h4>'+esc(opts.rightName||x.nom)+'</h4>'+(opts.note?'<div class="igd-p" style="font-size:10px">'+esc(opts.note)+'</div>':'')+'<div style="font-size:10.5px;color:#6b7b8b">'+esc(x.fait)+'</div>'+(opts.noClientSig?'':evidence(x))+'</div>';
 return '<div class="igd-sign">'+(opts.clientFirst?right+left:left+right)+'</div>';
}
function pages(x){
 const c=company(),d=x.d,vitr=d.vitrage||"Pare-brise",ds=fr(d.dateSinistre)||"—",fran=d.franchise!=null&&d.franchise!==""?eur(d.franchise):"—";
 const P=[];
 P.push(head("Acte juridique","Acte de cession de créance","Articles 1321 à 1326 du Code civil")+
  '<p class="igd-p">Entre les soussignés, il a été convenu et arrêté ce qui suit :</p>'+
  '<div class="igd-row">'+cedant(x)+cessionnaire()+debiteur(d)+'</div>'+
  '<div class="igd-box"><p class="igd-lbl">Créance cédée</p>'+kv([["Objet","Indemnité d’assurance au titre de la garantie bris de glace"],["Date du sinistre",ds],["Véhicule",x.veh],["Immatriculation",d.immatriculation],["Franchise",fran]])+'</div>'+
  '<div class="igd-box" style="margin-top:10px"><p class="igd-p">Le cédant déclare expressément transférer au cessionnaire, qui accepte, la créance ci-dessus désignée qu’il détient sur le débiteur cédé au titre de l’indemnisation du sinistre visé.</p><p class="igd-p">Conformément aux articles 1321 et suivants du Code civil, cette cession est notifiée au débiteur par la présente afin de la lui rendre opposable.</p><p class="igd-p">Le cessionnaire acquiert ainsi tous les droits et actions du cédant à l’encontre du débiteur cédé dans la limite du montant ci-dessus, hors franchise contractuelle éventuelle restant à la charge du cédant.</p></div>'+
  signBlock(x,"Le cessionnaire","Le cédant"));
 P.push(head("Synthèse du dossier","Informations générales","Dossier bris de glace · "+(d.numeroContrat?"Sinistre n° "+d.numeroContrat:"N° de sinistre à compléter"))+
  '<div class="igd-box"><p class="igd-lbl">Client</p>'+kv([["Identité",x.nom],["Catégorie","Particulier"],["Adresse",x.adrFull],["Téléphone",d.telephone],["E-mail",d.email]])+'</div>'+
  '<div class="igd-box" style="margin-top:10px"><p class="igd-lbl">Véhicule</p>'+kv([["Marque / Modèle",x.veh],["Immatriculation",d.immatriculation],["VIN",d.vin],["Année",d.anneeVehicule]])+'</div>'+
  '<div class="igd-box" style="margin-top:10px"><p class="igd-lbl">Compagnie d’assurance</p><h4>'+esc(d.assurance||"—")+'</h4>'+kv([["Adresse",d.assureurAdresse],["Téléphone",d.assureurTel],["E-mail",d.assureurEmail],["N° de sinistre",d.numeroContrat],["Franchise",fran]])+'</div>'+
  '<div class="igd-box" style="margin-top:10px"><p class="igd-lbl">Intervention</p>'+kv([["Vitrage(s)",vitr],["Date du sinistre",ds],["Rendez-vous",d.rdvDate?fr(d.rdvDate)+(d.rdvHeure?" à "+d.rdvHeure.replace(":","h"):""):"—"],["Lieu",d.lieuIntervention]])+'</div>');
 P.push(head("Déclaration officielle","Déclaration de sinistre","Article L. 113-2 du Code des assurances")+
  '<p class="igd-p">Je soussigné(e) <b>'+esc(x.nom)+'</b> déclare auprès de la compagnie <b>'+esc(d.assurance||"—")+'</b> le sinistre suivant :</p>'+
  '<div class="igd-row"><div class="igd-box"><p class="igd-lbl">Déclarant</p>'+kv([["Identité",x.nom],["Adresse",x.adrFull],["Téléphone",d.telephone],["E-mail",d.email]])+'</div><div class="igd-box"><p class="igd-lbl">Véhicule</p>'+kv([["Marque / Modèle",x.veh],["Immatriculation",d.immatriculation],["VIN",d.vin]])+'</div></div>'+
  '<div class="igd-box"><p class="igd-lbl">Caractéristiques du sinistre</p>'+kv([["Date",ds],["Type","Bris de glace"],["N° sinistre",d.numeroContrat],["Franchise",fran]])+'</div>'+
  '<div class="igd-box" style="margin-top:10px"><p class="igd-lbl">Vitrages endommagés</p><div>'+esc(vitr)+'</div></div>'+
  '<p class="igd-p" style="font-style:italic;margin-top:10px">Je certifie que les informations ci-dessus sont exactes et sincères, conformément à l’article L. 113-2 du Code des assurances.</p>'+
  signBlock(x,"Signature & cachet","Le déclarant"));
 P.push(head("Mandat de réparation","Ordre de réparation","Article L. 211-5-1 du Code des assurances")+
  '<div class="igd-row"><div class="igd-box"><p class="igd-lbl">Informations assuré(e)</p>'+kv([["Identité",x.nom],["Adresse",x.adrFull.toUpperCase()],["Téléphone",d.telephone]])+'</div><div class="igd-box hl"><p class="igd-lbl">Informations réparateur</p>'+kv([["Établissement",c.enseigne+" – "+c.societe],["Adresse",c.adresse+", "+c.cp+" "+c.ville],["Téléphone",c.tel],["E-mail",c.email]])+'</div></div>'+
  '<div class="igd-row"><div class="igd-box"><p class="igd-lbl">Véhicule à réparer</p>'+kv([["Marque",x.marque],["Modèle",x.modele],["Immatriculation",d.immatriculation],["VIN",d.vin]])+'</div><div class="igd-box"><p class="igd-lbl">Informations assurance</p>'+kv([["Compagnie",d.assurance],["Siège social",d.assureurAdresse],["N° de sinistre",d.numeroContrat]])+'</div></div>'+
  '<div class="igd-box"><p class="igd-lbl">Dommages à réparer et autres services liés</p>'+kv([["Type de sinistre","Bris de glace"],["Vitrage(s) endommagé(s)",vitr],["Date du sinistre",ds]])+'</div>'+
  signBlock(x,"Signature du réparateur","Signature du client",{note:"Je soussigné(e) donne l’ordre d’effectuer les travaux ci-dessus désignés et reconnais avoir pris connaissance des conditions de réparation/vente énumérées dans le document."}));
 P.push(head("Acte juridique","Notification de cession de créance","Article 1324 du Code civil")+
  '<div class="igd-row"><div class="igd-box hl"><p class="igd-lbl">Expéditeur (cessionnaire)</p><h4>'+esc(c.enseigne+" – "+c.societe)+'</h4><div>'+esc(c.adresse)+'<br>'+esc(c.cp+" "+c.ville)+'<br>'+esc(c.tel)+'<br>'+esc(c.email)+'</div></div><div class="igd-box"><p class="igd-lbl">Destinataire (débiteur)</p><h4>'+esc(d.assurance||"—")+'</h4><div>'+esc(d.assureurAdresse||"")+'<br>'+esc(d.assureurEmail||"")+'</div></div></div>'+
  '<div class="igd-box"><b>Objet :</b> Notification de cession de créance – Sinistre du '+esc(ds)+'</div>'+
  '<p class="igd-p" style="margin-top:12px">Madame, Monsieur,</p>'+
  '<p class="igd-p">Conformément aux dispositions de l’article 1324 du Code civil, nous vous notifions par la présente la cession de créance intervenue entre :</p>'+
  '<p class="igd-p">• <b>Le cédant</b> : '+esc(x.nom)+', assuré(e) auprès de votre compagnie pour le véhicule immatriculé <b>'+esc(d.immatriculation||"—")+'</b>.<br>• <b>Le cessionnaire</b> : '+esc(c.enseigne+" – "+c.societe)+'.</p>'+
  '<p class="igd-p">Cette cession porte sur l’indemnité d’assurance due au titre de la garantie bris de glace pour le sinistre survenu le <b>'+esc(ds)+'</b>'+(d.numeroContrat?' et le numéro de sinistre <b>'+esc(d.numeroContrat)+'</b>':'')+'.</p>'+
  '<p class="igd-p">À compter de la présente notification, le cessionnaire est seul habilité à recevoir paiement de l’indemnité, dans la limite du montant qui sera arbitré par vos services après expertise éventuelle, hors franchise restant à la charge du cédant.</p>'+
  '<p class="igd-p">Le règlement devra être adressé directement au cessionnaire selon les coordonnées figurant en en-tête de la présente. Nous restons à votre disposition pour tout document complémentaire nécessaire au traitement de ce dossier.</p>'+
  '<p class="igd-p">Veuillez agréer, Madame, Monsieur, l’expression de nos salutations distinguées.</p>'+
  signBlock(x,"Signature & cachet du cessionnaire","Le cédant (pour accord)"));
 const arts=[
  ["Article 1 - Objet","Le cédant transfère au cessionnaire sa créance d’indemnité d’assurance sur le débiteur cédé pour les réparations effectuées à la suite du sinistre visé dans l’acte de cession de créance annexé à la présente."],
  ["Article 2 - Droits transmis","Le cessionnaire acquiert, dans les limites du montant cédé, la créance du cédant à l’encontre de la compagnie d’assurance débitrice, avec tous les droits, actions et accessoires qui y sont attachés, conformément à l’article 1321 du Code civil."],
  ["Article 3 - Règlement direct","La compagnie d’assurance règlera directement le montant de l’indemnisation au cessionnaire sur présentation des justificatifs (acte de cession, déclaration de sinistre, facture des réparations) et après expertise éventuelle, la cession lui étant opposable dès sa notification (article 1324 du Code civil)."],
  ["Article 4 - Franchise","La franchise contractuelle prévue au contrat d’assurance du cédant reste à sa charge et est due directement au cessionnaire le jour de l’intervention, sauf accord particulier écrit entre les parties."],
  ["Article 5 - Engagement du cessionnaire","Le cessionnaire s’engage à réaliser les réparations dans les règles de l’art, avec les pièces et fournitures conformes aux spécifications constructeur, et à fournir au cédant et à son assureur l’ensemble des justificatifs de l’intervention."],
  ["Article 6 - Garantie","Les réparations sont garanties dans les conditions prévues par le bon de garantie remis au cédant à l’issue de l’intervention. La garantie ne couvre pas les dégradations ultérieures non imputables au cessionnaire."],
  ["Article 7 - Litige","En cas de différend, les parties s’efforceront de trouver une solution amiable avant tout recours juridictionnel. À défaut, le litige sera porté devant les juridictions compétentes du ressort du siège social du cessionnaire."]
 ];
 P.push(head("Cadre légal","Convention","Code civil et Code des assurances")+
  '<p class="igd-p">La présente convention a pour objet d’organiser les modalités de prise en charge et de règlement direct des réparations réalisées par le cessionnaire au bénéfice du cédant, dans le cadre de la garantie bris de glace.</p>'+
  arts.map(([t,p])=>'<p class="igd-art">'+esc(t.toUpperCase())+'</p><p class="igd-p" style="margin-top:0">'+esc(p)+'</p>').join("")+
  signBlock(x,"Le cessionnaire","Le cédant – Lu et approuvé",{clientFirst:true}));
 return P;
}
function annexPage(title,sub,imgDataUrl){
 return head("Pièce justificative",title,sub)+(imgDataUrl?'<div class="igd-annex"><img src="'+imgDataUrl+'" alt=""></div>':'<div class="igd-box" style="margin-top:20px"><p class="igd-p">'+esc(sub)+'</p></div>');
}
async function buildDossierPdf(data,attachments){
 await ensureLibs();
 const {PDFDocument}=window.PDFLib;
 const x=ctx(data);
 const htmlPages=pages(x);
 const plan=[];
 for(const [type,label] of DOC_TYPES){
  const list=attachments.filter(a=>a.type===type);
  if(!list.length){plan.push({html:annexPage(label,"Document non fourni.",null)});continue;}
  for(const a of list){
   if(a.mime==="application/pdf"){
    let pdf=null;try{pdf=await PDFDocument.load(b64ToBytes(a.base64),{ignoreEncryption:true});}catch(e){}
    plan.push({html:annexPage(label,pdf?"Document PDF joint ("+a.name+") – pages suivantes.":"Le fichier PDF « "+a.name+" » n’a pas pu être intégré : téléchargez-le séparément depuis le dossier.",null),pdf});
   }else plan.push({html:annexPage(label,a.name,"data:"+a.mime+";base64,"+a.base64)});
  }
 }
 for(const [type,label] of PHOTO_TYPES){
  const list=attachments.filter(a=>a.type===type&&a.mime!=="application/pdf");
  list.forEach((a,k)=>plan.push({html:annexPage("Photos de l’intervention – "+label,"Photo "+(k+1)+" sur "+list.length+" · "+a.name.replace(/\.jpe?g$/i,""),"data:"+a.mime+";base64,"+a.base64)}));
 }
 for(const [type,label] of CENTRE_DOC_TYPES){
  const list=attachments.filter(a=>a.type===type);
  if(!list.length){plan.push({html:annexPage(label,"Document non fourni.",null)});continue;}
  for(const a of list){
   if(a.mime==="application/pdf"){
    let pdf=null;try{pdf=await PDFDocument.load(b64ToBytes(a.base64),{ignoreEncryption:true});}catch(e){}
    plan.push({html:annexPage(label,pdf?"Document PDF joint ("+a.name+") – pages suivantes.":"Le fichier PDF « "+a.name+" » n’a pas pu être intégré : téléchargez-le séparément depuis « Ma société ».",null),pdf});
   }else plan.push({html:annexPage(label,a.name,"data:"+a.mime+";base64,"+a.base64)});
  }
 }
 const allHtml=htmlPages.concat(plan.map(p=>p.html));
 const total=allHtml.length+plan.reduce((s,p)=>s+(p.pdf?p.pdf.getPageCount():0),0);
 const wrap=document.createElement("div");wrap.className="igd-wrap";
 wrap.innerHTML="<style>"+CSS+"</style>";
 document.body.appendChild(wrap);
 const out=await PDFDocument.create();
 const c=company();
 out.setTitle("Dossier sinistre – "+x.nom);out.setAuthor(c.enseigne+" – "+c.societe);out.setCreator("DEALGLASS PARTNER");
 let n=0;
 const renderHtml=async html=>{
  n++;
  const el=document.createElement("div");el.className="igd-page";el.innerHTML=html+foot(n,total);
  wrap.appendChild(el);
  await Promise.all([...el.querySelectorAll("img")].map(i=>i.complete?null:new Promise(r=>{i.onload=i.onerror=r;})));
  const canvas=await window.html2canvas(el,{scale:2,backgroundColor:"#ffffff",useCORS:true,logging:false});
  el.remove();
  const jpg=await out.embedJpg(b64ToBytes(canvas.toDataURL("image/jpeg",0.86).split(",")[1]));
  const page=out.addPage([595.28,841.89]);
  page.drawImage(jpg,{x:0,y:0,width:595.28,height:841.89});
 };
 try{
  for(const h of htmlPages)await renderHtml(h);
  for(const p of plan){
   await renderHtml(p.html);
   if(p.pdf){const copied=await out.copyPages(p.pdf,p.pdf.getPageIndices());copied.forEach(pg=>out.addPage(pg));n+=copied.length;}
  }
 }finally{wrap.remove();}
 const bytes=await out.save();
 return new Blob([bytes],{type:"application/pdf"});
}
function recapHtml(d){
 const x=ctx(d),c=company();
 return '<p><b>Cession de créance</b> au profit de '+esc(c.enseigne)+' ('+esc(c.societe)+') de l’indemnité d’assurance bris de glace.</p>'+
  '<ul><li>Assuré : <b>'+esc(x.nom)+'</b></li><li>Assureur : <b>'+esc(d.assurance||"à compléter")+'</b>'+(d.numeroContrat?' · sinistre n° '+esc(d.numeroContrat):'')+'</li>'+
  '<li>Véhicule : <b>'+esc(x.veh)+'</b> · '+esc(d.immatriculation||"immatriculation à compléter")+'</li><li>Vitrage : '+esc(d.vitrage||"Pare-brise")+(d.franchise?' · franchise '+esc(eur(d.franchise)):'')+'</li></ul>'+
  '<p class="dg-cs-small">La signature vaut acceptation de l’acte de cession de créance, de la déclaration de sinistre, de l’ordre de réparation, de la notification à l’assureur et de la convention de règlement direct.</p>';
}

/* ---------- envoi à l'assurance ---------- */
function mailTexts(d){
 const c=company();
 const nom=[d.prenom,d.nom].filter(Boolean).join(" ")||"—";
 const NOM=[String(d.nom||"").toUpperCase(),d.prenom].filter(Boolean).join(" ");
 const ds=d.dateSinistre?d.dateSinistre.split("-").reverse().join("/"):"";
 const subject="Cession de créance – "+(d.numeroContrat?"Sinistre n° "+d.numeroContrat+" – ":"")+NOM+(d.immatriculation?" – "+d.immatriculation:"");
 const pieces=["l’acte de cession de créance signé","la déclaration de sinistre","l’ordre de réparation","la notification de cession","la convention"];
 const labels={carte_grise:"la carte grise",attestation:"l’attestation d’assurance",controle_technique:"la copie du contrôle technique",facture:"la facture",bon_livraison:"le bon de livraison du pare-brise"};
 for(const [t] of DOC_TYPES)if(docs.some(x=>x.type===t))pieces.push(labels[t]);
 const stages=[["photo_avant","avant"],["photo_pendant","pendant"],["photo_apres","après"]].filter(([t])=>docs.some(x=>x.type===t)).map(([,l])=>l);
 if(stages.length)pieces.push("les photos de l’intervention ("+(stages.length>1?stages.slice(0,-1).join(", ")+" et "+stages[stages.length-1]:stages[0])+")");
 if(centreDocs.some(x=>x.type==="kbis"))pieces.push("l’extrait Kbis de notre société");
 if(centreDocs.some(x=>x.type==="rc_pro"))pieces.push("notre attestation d’assurance responsabilité civile professionnelle");
 const body="Madame, Monsieur,\n\nVeuillez trouver ci-joint le dossier de cession de créance relatif au sinistre bris de glace de votre assuré(e) "+nom+
  (d.vehicule?", véhicule "+d.vehicule:"")+(d.immatriculation?" immatriculé "+d.immatriculation:"")+
  (d.numeroContrat?", sinistre n° "+d.numeroContrat:"")+(ds?", survenu le "+ds:"")+".\n\n"+
  "Le dossier (PDF joint) comprend : "+pieces.join(", ")+".\n\n"+
  "Conformément à l’article 1324 du Code civil, nous vous remercions d’adresser le règlement directement à "+c.enseigne+" – "+c.societe+"."+
  "\n\nNous restons à votre disposition pour tout complément.\n\nCordialement,\n\n"+c.enseigne+" – "+c.societe+"\n"+c.adresse+", "+c.cp+" "+c.ville+"\n"+c.tel+" · "+c.email;
 return {subject,body};
}
function openSendModal({to,subject,body,file,missing,onSent}){
 const ov=document.createElement("div");ov.className="dg-cs-ov";
 let canShare=false;try{canShare=!!(navigator.canShare&&navigator.canShare({files:[file]}));}catch(e){}
 const mo=(file.size/1048576).toFixed(1).replace(".",",");
 ov.innerHTML='<div class="dg-cs-box dg-cs-send" role="dialog" aria-modal="true" aria-labelledby="dgCsSendTitle"><h2 id="dgCsSendTitle">📧 Envoyer le dossier à l’assurance</h2>'+
  (missing.length?'<p class="dg-cs-warn">⚠️ Pièce(s) non jointe(s) : '+esc(missing.join(", "))+'. Vous pouvez fermer et les ajouter, ou envoyer quand même.</p>':'')+
  '<label>Destinataire (assurance)<input id="dgCsSendTo" type="email" value="'+esc(to)+'"></label>'+
  '<label>Objet<input id="dgCsSendSubj" value="'+esc(subject)+'"></label>'+
  '<label>Message<textarea id="dgCsSendBody" rows="9">'+esc(body)+'</textarea></label>'+
  '<p class="dg-cs-file">📎 '+esc(file.name)+' · '+mo+' Mo'+(file.size>20*1048576?' <b class="dg-cs-wait">(lourd : certaines messageries refusent plus de 20 Mo)</b>':'')+'</p>'+
  '<div class="dg-cs-steps">'+
  (canShare?'<button type="button" class="btn" id="dgCsShare">📱 Envoyer depuis le téléphone / la tablette (PDF joint)</button>':'')+
  '<button type="button" class="btn'+(canShare?' alt':'')+'" id="dgCsGmail">✉️ Ouvrir Gmail + télécharger le PDF</button>'+
  '<button type="button" class="btn alt" id="dgCsMailto">✉️ Ouvrir ma messagerie + télécharger le PDF</button>'+
  '</div><p class="dg-cs-muted">'+(canShare?'Téléphone / tablette : choisissez Gmail ou Mail, le PDF est déjà joint ; l’adresse de l’assurance est copiée, collez-la dans « À ». ':'')+'Ordinateur : le message s’ouvre déjà rempli (destinataire, objet, texte) ; glissez le PDF téléchargé dans le message puis envoyez.</p>'+
  '<p class="dg-cs-err" id="dgCsSendErr" role="alert"></p>'+
  '<div class="dg-cs-actions"><button type="button" class="btn alt" id="dgCsSendClose">Fermer</button><span class="dg-cs-spacer"></span><button type="button" class="btn" id="dgCsSendDone">✓ Marquer comme envoyé</button></div></div>';
 document.body.appendChild(ov);document.body.style.overflow="hidden";
 const q=s=>ov.querySelector(s);
 const close=()=>{document.body.style.overflow="";ov.remove();};
 const vals=()=>{const t=q("#dgCsSendTo").value.trim();if(!MAIL_RE.test(t)){q("#dgCsSendErr").textContent="Adresse e-mail de l’assurance invalide.";q("#dgCsSendTo").focus();return null;}q("#dgCsSendErr").textContent="";return {to:t,subject:q("#dgCsSendSubj").value.trim(),body:q("#dgCsSendBody").value};};
 q("#dgCsSendClose").onclick=close;
 if(canShare)q("#dgCsShare").onclick=async()=>{
  const v=vals();if(!v)return;
  try{navigator.clipboard&&navigator.clipboard.writeText(v.to).catch(()=>{});}catch(e){}
  try{await navigator.share({files:[file],title:v.subject,text:"À : "+v.to+"\nObjet : "+v.subject+"\n\n"+v.body});toast("Adresse de l’assurance copiée : collez-la dans « À ».");}
  catch(e){if(e&&e.name!=="AbortError")q("#dgCsSendErr").textContent="Partage impossible sur cet appareil : utilisez un autre bouton.";}
 };
 q("#dgCsGmail").onclick=()=>{
  const v=vals();if(!v)return;
  window.open("https://mail.google.com/mail/?view=cm&fs=1&to="+encodeURIComponent(v.to)+"&su="+encodeURIComponent(v.subject)+"&body="+encodeURIComponent(v.body),"_blank","noopener");
  downloadBlob(file,file.name);
 };
 q("#dgCsMailto").onclick=()=>{
  const v=vals();if(!v)return;
  downloadBlob(file,file.name);
  setTimeout(()=>{location.href="mailto:"+encodeURIComponent(v.to).replace("%40","@")+"?subject="+encodeURIComponent(v.subject)+"&body="+encodeURIComponent(v.body);},400);
 };
 q("#dgCsSendDone").onclick=async()=>{
  const v=vals();if(!v)return;
  const b=q("#dgCsSendDone");b.disabled=true;b.textContent="Enregistrement…";
  try{await onSent(v.to);close();}catch(e){q("#dgCsSendErr").textContent="Enregistrement impossible : "+errText(e);b.disabled=false;b.textContent="✓ Marquer comme envoyé";}
 };
}

/* ---------- écran ---------- */
const STYLE=`
#partnerCessionsPanel .dg-cs-head{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;align-items:flex-start}
#partnerCessionsPanel .dg-cs-head-actions,#partnerCessionsPanel .dg-cs-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
#partnerCessionsPanel .dg-cs-tab[hidden]{display:none!important}
#partnerCessionsPanel input[type=file][hidden]{display:none!important}
#partnerCessionsPanel fieldset{border:1px solid #3c3352;border-radius:14px;margin:14px 0;padding:12px 14px}
#partnerCessionsPanel legend{font-weight:800;padding:0 6px}
#partnerCessionsPanel .dg-cs-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px 14px}
#partnerCessionsPanel .dg-cs-wide{grid-column:1/-1}
#partnerCessionsPanel label{display:block;font-size:12px;font-weight:700;color:#d9c9ed}
#partnerCessionsPanel input,#partnerCessionsPanel select,#partnerCessionsPanel textarea{display:block;width:100%;box-sizing:border-box;margin-top:4px;min-height:42px;padding:8px 12px;border-radius:10px;border:1px solid #5b4a7d;background:#1b1625;color:#f7efff;font:inherit;font-size:14px;color-scheme:dark}
#partnerCessionsPanel input::placeholder,#partnerCessionsPanel textarea::placeholder,.dg-cs-send input::placeholder,.dg-cs-send textarea::placeholder{color:#9d8cba}
#partnerCessionsPanel input:focus,#partnerCessionsPanel select:focus,#partnerCessionsPanel textarea:focus,.dg-cs-send input:focus,.dg-cs-send textarea:focus{outline:none;border-color:#a78bfa;box-shadow:0 0 0 3px rgba(167,139,250,.25)}
#partnerCessionsPanel select option{background:#1b1625;color:#f7efff}
#partnerCessionsPanel input[type=file]{padding:8px;min-height:0}
#partnerCessionsPanel #dgCsSearch{margin:6px 0 12px;padding-left:38px;background:#1b1625 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23b9a9cf' stroke-width='2'%3E%3Ccircle cx='7' cy='7' r='5'/%3E%3Cpath d='m11 11 4 4'/%3E%3C/svg%3E") no-repeat 13px center}
#partnerCessionsPanel .dg-cs-assur-card{border:1px solid #3c3352;border-radius:12px;background:#241d31;padding:10px 12px;font-size:13.5px;line-height:1.5}
#partnerCessionsPanel .dg-cs-assur-card b{color:#fff}#partnerCessionsPanel .dg-cs-assur-card .dg-cs-muted{display:block}
#partnerCessionsPanel .dg-cs-quick{border:1px dashed #8162b2;border-radius:12px;padding:12px;margin-top:8px;background:#211a2d}
#partnerCessionsPanel textarea{min-height:80px}
#partnerCessionsPanel .dg-cs-row{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:12px;border:1px solid #3c3352;border-radius:12px;margin:8px 0;background:#241d31;cursor:pointer}
#partnerCessionsPanel .dg-cs-row:hover{border-color:#9777cb}
#partnerCessionsPanel .dg-cs-row small,.dg-cs-muted{color:#b9a9cf;font-size:12.5px}
#partnerCessionsPanel .dg-cs-pill{display:inline-block;border-radius:99px;padding:3px 10px;font-size:12px;font-weight:800;margin:2px 4px 2px 0}
.dg-cs-ok{color:#5fd99a;font-weight:800}.dg-cs-wait{color:#ffcf66;font-weight:800}
#partnerCessionsPanel .dg-cs-pill.ok{background:#173b2a;color:#7ff0b2}#partnerCessionsPanel .dg-cs-pill.wait{background:#3b3016;color:#ffd98a}
#partnerCessionsPanel .dg-cs-dossier{margin-top:16px;padding:14px;border-radius:14px;border:1px solid #8162b2;background:#282135}
#partnerCessionsPanel .dg-cs-doc{padding:10px 0;border-top:1px solid #3c3352}
#partnerCessionsPanel .dg-cs-doc-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
#partnerCessionsPanel .dg-cs-file-row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px;padding:8px 10px;border-radius:10px;background:#1b1625;font-size:13px}
#partnerCessionsPanel .dg-cs-add{cursor:pointer}#partnerCessionsPanel .dg-cs-add.busy{opacity:.7;pointer-events:none}
#partnerCessionsPanel .dg-cs-alert{background:#3b3016;border:1px solid #7a5a12;color:#ffd98a;border-radius:12px;padding:10px 12px;margin:10px 0}
#partnerCessionsPanel .dg-cs-err,.dg-cs-err{color:#ffb4b4;font-weight:700;min-height:1em}
#partnerCessionsPanel .dg-cs-logo{max-height:60px;max-width:180px;background:#fff;border-radius:8px;padding:4px;margin-top:6px}
#partnerCessionsPanel .btn.danger,.dg-cs-box .btn.danger{background:transparent;color:#ffb4b4;border:1px solid #ffb4b4}
.dg-cs-ov{position:fixed;inset:0;z-index:2000;background:rgba(10,6,16,.86);display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto}
.dg-cs-box{width:min(760px,100%);background:#241d31;color:#f7efff;border:1px solid #8162b2;border-radius:18px;padding:20px;box-shadow:0 30px 70px #000a;max-height:100%;overflow:auto}
.dg-cs-box h2{margin:0 0 10px;font-size:20px}
.dg-cs-recap{font-size:13.5px;line-height:1.5;background:#1b1625;border-radius:12px;padding:10px 14px}
.dg-cs-recap ul{margin:6px 0;padding-left:18px}.dg-cs-small{font-size:12px;color:#b9a9cf}
.dg-cs-check{display:flex;gap:10px;align-items:flex-start;margin:14px 0 6px;font-size:14px;cursor:pointer}
.dg-cs-check input{width:22px;height:22px;flex:none;margin-top:1px}
.dg-cs-pad{display:block;width:100%;height:260px;background:#fff;border-radius:12px;touch-action:none;cursor:crosshair}
.dg-cs-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}.dg-cs-spacer{flex:1}
.dg-cs-send label{display:block;font-size:13px;color:#d9c9ed;margin:10px 0}
.dg-cs-send input,.dg-cs-send textarea{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:10px 12px;border-radius:10px;border:1px solid #5b4a7d;background:#1b1625;color:#f7efff;font:inherit;font-size:14px;color-scheme:dark}
.dg-cs-warn{background:#3b3016;border:1px solid #7a5a12;color:#ffd98a;border-radius:10px;padding:8px 12px;font-size:13px}
.dg-cs-steps{display:flex;flex-direction:column;gap:8px;margin-top:8px}.dg-cs-steps .btn{width:100%;text-align:center}
.dg-cs-box .btn{display:inline-flex;align-items:center;justify-content:center;min-height:42px;padding:9px 16px;border-radius:12px;border:0;background:#7750f1;color:#fff;font:inherit;font-weight:800;cursor:pointer}.dg-cs-box .btn.alt{background:transparent;border:1px solid #9777cb;color:#f7efff}.dg-cs-box .btn:disabled{opacity:.6;cursor:wait}
.dg-cs-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2100;background:#1b1625;color:#fff;border:1px solid #8162b2;border-radius:12px;padding:10px 16px;font-weight:700;box-shadow:0 10px 30px #0008}
.dg-cs-toast[hidden]{display:none}
@media (max-width:560px){.dg-cs-pad{height:220px}.dg-cs-box{padding:14px}}
.dg-demo{width:min(640px,100%)}
.dg-demo p{line-height:1.5;color:#e9ddf8}
.dg-demo-top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}
.dg-demo-badge{font-size:11px;font-weight:800;letter-spacing:.04em;color:#bbf7d0;background:rgba(22,163,74,.18);border:1px solid #16a34a;border-radius:999px;padding:4px 10px}
.dg-demo-x{background:none;border:0;color:#c9b6e6;font:inherit;font-size:13px;cursor:pointer;text-decoration:underline}
.dg-demo-steps{display:flex;align-items:center;margin:4px 0 14px}
.dg-demo-dot{flex:none;width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:800;background:#1b1625;border:1px solid #5b4a7d;color:#c9b6e6}
.dg-demo-dot.on{background:#7750f1;border-color:#a78bfa;color:#fff}
.dg-demo-dot.done{background:#16a34a;border-color:#16a34a;color:#fff}
.dg-demo-line{flex:1;height:2px;background:#3c3352;margin:0 4px}
.dg-demo-screen{background:#1b1625;border:1px solid #3c3352;border-radius:14px;padding:14px;margin:12px 0 8px}
.dg-demo-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;font-size:14px}.dg-demo-kv span{color:#b9a7d6}
.dg-demo-act{margin-top:14px}
.dg-demo-deal{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:14px;line-height:1.5}
.dg-demo-pill{font-size:12px;font-weight:800;color:#bbf7d0;background:rgba(22,163,74,.18);border:1px solid #16a34a;border-radius:999px;padding:3px 10px}
.dg-demo-label{font-size:12px;font-weight:700;color:#d9c9ed;margin-bottom:6px}
.dg-demo-menu{border:1px solid #5b4a7d;border-radius:10px;overflow:hidden}
.dg-demo-opt{display:block;width:100%;text-align:left;padding:10px 12px;border:0;border-bottom:1px solid #2e2640;background:#1b1625;color:#f7efff;font:inherit;font-size:14px}
.dg-demo-opt:last-child{border-bottom:0}.dg-demo-new{color:#c4b5fd}
button.dg-demo-opt{cursor:pointer}
.dg-demo-pad{display:block;width:100%;height:150px;background:#fff;border-radius:10px;touch-action:none;cursor:crosshair}
.dg-demo-docs{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:14px}
.dg-demo-target{position:relative;background:#16a34a!important;color:#fff!important;animation:dgDemoPulse 1.4s ease-in-out infinite}
.dg-demo-done{background:#14532d!important;color:#dcfce7!important;animation:none}
@keyframes dgDemoPulse{0%,100%{box-shadow:0 0 0 0 rgba(22,163,74,.7)}50%{box-shadow:0 0 0 10px rgba(22,163,74,0)}}
.dg-demo-ok{margin:12px 0 0;color:#86efac;font-weight:700}
.dg-demo-ok[hidden]{display:none}
.dg-demo-hint{font-size:13px;color:#b9a7d6!important;margin:6px 0 10px}
@media (prefers-reduced-motion:reduce){.dg-demo-target{animation:none}}
#partnerCessionsPanel .dg-cs-photos{border:1px solid #3c3352;border-radius:14px;padding:12px 14px;margin:14px 0;background:rgba(22,163,74,.06)}
#partnerCessionsPanel .dg-cs-photos h4{margin:0 0 6px;font-size:15px}
#partnerCessionsPanel #dgCsPhotos{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:10px}
#partnerCessionsPanel .dg-cs-stage{background:#1b1625;border:1px solid #3c3352;border-radius:12px;padding:10px}
#partnerCessionsPanel .dg-cs-stage-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px}
#partnerCessionsPanel .dg-cs-stage-head small{color:#b9a7d6}
#partnerCessionsPanel .dg-cs-stage-btns{display:flex;gap:6px;flex-wrap:wrap}
#partnerCessionsPanel .dg-cs-stage-btns .btn{display:inline-flex;align-items:center;justify-content:center;flex:1 1 auto;min-height:44px;height:auto;margin:0;padding:8px 12px;font-size:14px;line-height:1.2}
#partnerCessionsPanel .dg-cs-thumb .btn{align-self:flex-start;width:auto}
#partnerCessionsPanel .dg-cs-cam{background:#16a34a!important;color:#fff!important;border:0!important}
#partnerCessionsPanel .dg-cs-thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:8px;margin-top:10px}
#partnerCessionsPanel .dg-cs-thumb{display:flex;flex-direction:column;gap:4px;font-size:11px;color:#c9b6e6}
#partnerCessionsPanel .dg-cs-thumb .btn{min-height:30px;padding:4px 8px;font-size:12px}
#partnerCessionsPanel .dg-cs-thumb-img{display:block;width:100%;aspect-ratio:1;border:1px solid #5b4a7d;border-radius:8px;overflow:hidden;padding:0;background:#120e1a;color:#f7efff;font:inherit;font-size:12px;cursor:pointer}
#partnerCessionsPanel .dg-cs-thumb-img img{width:100%;height:100%;object-fit:cover;display:block}
.dg-cs-viewer img{display:block;max-width:100%;max-height:70vh;margin:0 auto 12px;border-radius:10px}
.dg-demo-stages{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.dg-demo-stages span{font-size:13px;background:rgba(22,163,74,.14);border:1px solid #16a34a;border-radius:999px;padding:4px 10px}.dg-demo-stages b{color:#86efac}
#partnerCessionsPanel .dg-cs-photo-cta{background:#16a34a!important;color:#fff!important}
#partnerCessionsPanel .dg-cs-photo-new{margin:6px 0 0;padding:8px 10px;border-radius:10px;background:rgba(22,163,74,.12);border:1px solid #16a34a;font-size:13px}
#partnerCessionsPanel .dg-cs-photo-new[hidden]{display:none}
#partnerCessionsPanel .dg-cs-row-photo{min-height:32px;padding:4px 10px;font-size:12px;margin-left:6px}
`;
function skeleton(panel){
 const st=document.createElement("style");st.id="dgCsStyle";st.textContent=STYLE;document.head.appendChild(st);
 panel.innerHTML=
  '<div class="dg-cs-head"><div><div class="eyebrow">DOSSIERS SINISTRE</div><h2>📝 Cessions de créance</h2><p class="dg-cs-muted">Faites signer la cession de créance à votre client, générez le dossier complet et envoyez-le à son assurance. Ouvrez un DEAL payé et touchez « 📝 Cession de créance », ou créez un dossier pour l’un de vos clients.</p></div>'+
  '<div class="dg-cs-head-actions"><button type="button" class="btn dg-cs-photo-cta" id="dgCsPhotoNewBtn">📸 Photos d’intervention</button><button type="button" class="btn" id="dgCsNew">+ Nouveau dossier</button><button type="button" class="btn alt" id="dgCsDemo">▶ Voir la démo</button><button type="button" class="btn alt" id="dgCsGoAssur">🛡️ Assurances</button><button type="button" class="btn alt" id="dgCsGoSoc">🏢 Ma société</button></div></div>'+
  '<div id="dgCsSocAlert" class="dg-cs-alert" hidden></div>'+
  '<p class="dg-cs-err" id="dgCsMsg" role="status"></p>'+
  /* liste */
  '<div class="dg-cs-tab" id="dgCsTabList"><input id="dgCsSearch" type="search" placeholder="Rechercher : nom, immatriculation, assurance…" aria-label="Rechercher un dossier"><div id="dgCsList"><p class="dg-cs-muted">Chargement…</p></div></div>'+
  /* fiche */
  '<div class="dg-cs-tab" id="dgCsTabFiche" hidden><p class="dg-cs-muted" id="dgCsFicheMeta"></p>'+
  '<div class="dg-cs-photos" id="dgCsPhotosBox"><h4>📸 Photos de l’intervention : avant, pendant, après</h4><p class="dg-cs-muted">Prenez-les directement avec l’appli pendant l’intervention (bouton « 📷 Prendre une photo ») : elles sont gardées dans ce dossier et jointes automatiquement au dossier PDF envoyé à l’assurance. Rien à chercher dans la galerie.</p><p class=\"dg-cs-photo-new\" id=\"dgCsPhotoNew\" hidden>👉 Nouveau client : indiquez d’abord son <b>nom</b> et son <b>téléphone</b> dans la fiche ci-dessous ; elle est enregistrée automatiquement à la première photo.</p><div id="dgCsPhotos"></div></div>'+
  '<form id="dgCsForm" novalidate>'+
   '<fieldset><legend>Client</legend><div class="dg-cs-grid">'+
    '<label>Prénom<input name="prenom" autocomplete="off"></label><label>Nom *<input name="nom" autocomplete="off"></label>'+
    '<label>Téléphone *<input name="telephone" type="tel" inputmode="tel" autocomplete="off"></label><label>E-mail<input name="email" type="email" autocomplete="off"></label>'+
    '<label class="dg-cs-wide">Adresse<input name="adresse" autocomplete="off"></label><label class="dg-cs-wide">Complément d’adresse<input name="complementAdresse" autocomplete="off"></label>'+
    '<label>Code postal<input name="codePostal" inputmode="numeric" autocomplete="off"></label><label>Ville<input name="ville" autocomplete="off"></label>'+
   '</div></fieldset>'+
   '<fieldset><legend>Véhicule et assurance</legend><div class="dg-cs-grid">'+
    '<label>Immatriculation<input name="immatriculation" placeholder="AB-123-CD" autocomplete="off"></label><label>Véhicule (marque, modèle)<input name="vehicule" autocomplete="off"></label>'+
    '<label>Vitrage<input name="vitrage" list="dgCsVitrages" autocomplete="off"></label>'+
    '<label>Assurance<select name="assurance" id="dgCsAssurSel"></select></label>'+
    '<div class="dg-cs-wide"><div class="dg-cs-assur-card" id="dgCsAssurCard"></div>'+
     '<div class="dg-cs-quick" id="dgCsAssurQuick" hidden><b>➕ Enregistrer une nouvelle assurance</b><p class="dg-cs-muted">Elle sera ajoutée à votre liste « Assurances » et proposée dans le menu pour vos prochains dossiers.</p><div class="dg-cs-grid">'+
      '<label>Nom de l’assurance *<input id="dgCsQNom" autocomplete="off"></label><label>E-mail sinistres *<input id="dgCsQEmail" type="email" autocomplete="off" placeholder="sinistres@assurance.fr"></label>'+
      '<label class="dg-cs-wide">Adresse postale<input id="dgCsQAdresse" autocomplete="off"></label><label>Téléphone<input id="dgCsQTel" type="tel" autocomplete="off"></label>'+
     '</div><p class="dg-cs-err" id="dgCsQErr" role="alert"></p><div class="dg-cs-actions"><button type="button" class="btn" id="dgCsQSave">Enregistrer et sélectionner</button><button type="button" class="btn alt" id="dgCsQCancel">Annuler</button></div></div></div>'+
    '<label class="dg-cs-wide">N° de sinistre (ou de contrat)<input name="numeroContrat" autocomplete="off"></label>'+
   '</div></fieldset>'+
   '<fieldset><legend>Rendez-vous</legend><div class="dg-cs-grid">'+
    '<label>Date du RDV<input name="rdvDate" type="date"></label><label>Heure du RDV<input name="rdvHeure" type="time" step="900"></label>'+
    '<label class="dg-cs-wide">Lieu d’intervention<select name="lieuIntervention"><option value="">À définir</option><option>Domicile</option><option>Lieu de travail</option><option>Au centre</option></select></label>'+
    '<label class="dg-cs-wide">Notes<textarea name="notes" rows="3"></textarea></label>'+
   '</div></fieldset>'+
   '<fieldset><legend>Sinistre et assureur (pour la cession de créance)</legend><div class="dg-cs-grid">'+
    '<label>Date du sinistre<input name="dateSinistre" type="date"></label><label>Franchise (€)<input name="franchise" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0"></label>'+
    '<label>N° VIN (châssis)<input name="vin" autocomplete="off"></label><label>Année du véhicule<input name="anneeVehicule" inputmode="numeric" maxlength="4" autocomplete="off"></label>'+
    '<input type="hidden" name="assureurAdresse"><input type="hidden" name="assureurTel"><input type="hidden" name="assureurEmail">'+
   '</div></fieldset>'+
   '<p class="dg-cs-err" id="dgCsFormErr" role="alert"></p>'+
   '<div class="dg-cs-actions"><button class="btn" type="submit" id="dgCsSave">Enregistrer</button><button class="btn alt" type="button" id="dgCsBack">← Retour à la liste</button><span class="dg-cs-spacer"></span><button class="btn danger" type="button" id="dgCsDel">Supprimer</button></div>'+
   '<div class="dg-cs-actions" id="dgCsDelConfirm" hidden><span>Supprimer définitivement ce dossier et ses pièces ?</span><button class="btn danger" type="button" id="dgCsDelYes">Oui, supprimer</button><button class="btn alt" type="button" id="dgCsDelNo">Annuler</button></div>'+
  '</form>'+
  '<div class="dg-cs-dossier"><h3>📁 Dossier sinistre · cession de créance</h3><p class="dg-cs-muted" id="dgCsDossierNew">Enregistrez d’abord la fiche pour faire signer le client et ajouter ses documents.</p>'+
   '<div id="dgCsDossierBody" hidden><p id="dgCsSigStatus"></p>'+
   '<div class="dg-cs-actions"><button type="button" class="btn" id="dgCsSign">✍️ Faire signer le client</button><button type="button" class="btn alt" id="dgCsPdf">📄 Télécharger le dossier PDF</button><button type="button" class="btn" id="dgCsSend">📧 Envoyer à l’assurance</button></div>'+
   '<p id="dgCsSendStatus"></p>'+
   '<p class="dg-cs-muted">Pièces à joindre (photo ou PDF) : carte grise, attestation d’assurance, contrôle technique, facture et bon de livraison du pare-brise. Elles sont ajoutées à la fin du dossier PDF envoyé à l’assurance.</p>'+
   '<div id="dgCsDocs"></div></div></div></div>'+
  /* assurances */
  '<div class="dg-cs-tab" id="dgCsTabAssur" hidden><h3>Ajouter ou modifier une assurance</h3><p class="dg-cs-muted">L’e-mail sinistres saisi ici est proposé automatiquement dans le dossier (menu « Assurance ») et sert à l’envoi du dossier de cession de créance.</p>'+
   '<form id="dgCsAssurForm" novalidate><input type="hidden" name="id"><div class="dg-cs-grid">'+
    '<label>Nom de l’assurance *<input name="nom" autocomplete="off"></label><label>E-mail sinistres *<input name="email" type="email" autocomplete="off" placeholder="sinistres@assurance.fr"></label>'+
    '<label class="dg-cs-wide">Adresse postale<input name="adresse" autocomplete="off"></label><label>Téléphone<input name="telephone" type="tel" autocomplete="off"></label>'+
   '</div><p class="dg-cs-err" id="dgCsAssurErr" role="alert"></p><div class="dg-cs-actions"><button class="btn" type="submit" id="dgCsAssurSave">Ajouter l’assurance</button><button class="btn alt" type="button" id="dgCsAssurCancel" hidden>Annuler la modification</button><button class="btn alt" type="button" data-cs-back>← Retour aux dossiers</button></div></form>'+
   '<h3>Liste des assurances</h3><p class="dg-cs-muted" id="dgCsAssurCount"></p><div id="dgCsAssurList"></div></div>'+
  /* société */
  '<div class="dg-cs-tab" id="dgCsTabSoc" hidden><h3>🏢 Ma société (cessionnaire)</h3><p class="dg-cs-muted">Ces informations figurent sur la cession de créance, la notification à l’assureur et l’ordre de réparation. L’assurance réglera directement votre société.</p>'+
   '<form id="dgCsSocForm" novalidate><div class="dg-cs-grid">'+
    '<label>Enseigne *<input name="enseigne" autocomplete="off"></label><label>Raison sociale *<input name="societe" autocomplete="off"></label>'+
    '<label class="dg-cs-wide">Adresse *<input name="adresse" autocomplete="off"></label><label>Code postal *<input name="cp" inputmode="numeric" autocomplete="off"></label><label>Ville *<input name="ville" autocomplete="off"></label>'+
    '<label>Téléphone *<input name="tel" type="tel" autocomplete="off"></label><label>E-mail *<input name="email" type="email" autocomplete="off"></label><label>SIREN *<input name="siren" inputmode="numeric" autocomplete="off" placeholder="123 456 789"></label>'+
    '<label>Logo (facultatif, PNG ou JPEG)<input type="file" id="dgCsLogoFile" accept="image/png,image/jpeg"></label>'+
   '</div><img id="dgCsLogoPreview" class="dg-cs-logo" alt="Logo" hidden><p><button type="button" class="btn alt" id="dgCsLogoRemove" hidden>Retirer le logo</button></p>'+
   '<fieldset><legend>Documents de la société</legend><p class="dg-cs-muted">Demandés par les assurances : ils sont joints automatiquement à la fin de chaque dossier de cession de créance. Photo ou PDF. Un nouveau document remplace l’ancien.</p><div id="dgCsCentreDocs"></div></fieldset>'+
   '<p class="dg-cs-err" id="dgCsSocErr" role="alert"></p><div class="dg-cs-actions"><button class="btn" type="submit" id="dgCsSocSave">Enregistrer</button><button class="btn alt" type="button" data-cs-back>← Retour aux dossiers</button></div></form></div>'+
  '<datalist id="dgCsVitrages"><option>Pare-brise</option><option>Réparation d’impact</option><option>Vitre latérale</option><option>Lunette arrière</option><option>Toit vitré</option></datalist>';
}
function showTab(name){
 for(const [k,id] of [["list","dgCsTabList"],["fiche","dgCsTabFiche"],["assur","dgCsTabAssur"],["soc","dgCsTabSoc"]])$(id).hidden=k!==name;
 $("dgCsMsg").textContent="";
 try{$("partnerCessionsPanel").scrollIntoView({behavior:"smooth",block:"start"});}catch(e){}
}
function renderSocAlert(){
 const a=$("dgCsSocAlert");
 if(centreComplete){
  const miss=CENTRE_DOC_TYPES.filter(([t])=>!centreDocs.some(d=>d.type===t)).map(([,l])=>l);
  if(!miss.length){a.hidden=true;return;}
  a.hidden=false;
  a.innerHTML='📎 Les assurances demandent votre <b>'+esc(miss.join(" et "))+'</b> : ajoutez-les dans Ma société, ils seront joints à chaque dossier. <button type="button" class="btn alt" id="dgCsSocFix">Ajouter</button>';
  $("dgCsSocFix").onclick=openSoc;return;
 }
 a.hidden=false;
 a.innerHTML='⚠️ Complétez d’abord <b>Ma société</b> (raison sociale, adresse, SIREN…) : ces informations figurent sur la cession de créance. <button type="button" class="btn alt" id="dgCsSocFix">Compléter</button>';
 $("dgCsSocFix").onclick=openSoc;
}

/* ---------- liste ---------- */
const norm=s=>String(s||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[\s\-.]/g,"");
function renderList(){
 const q=norm($("dgCsSearch").value);
 const list=dossiers.filter(d=>!q||norm([d.prenom,d.nom,d.telephone,d.immatriculation,d.assurance,d.vehicule,d.ville,d.dealNumber].join(" ")).includes(q));
 const box=$("dgCsList");
 if(!list.length){box.innerHTML='<p class="dg-cs-muted">'+(dossiers.length?"Aucun dossier ne correspond.":"Aucun dossier pour l’instant.")+'</p>';return;}
 box.innerHTML=list.map(d=>'<div class="dg-cs-row" role="button" tabindex="0" data-cs-open="'+esc(d.id)+'"><div><b>'+esc([d.prenom,d.nom].filter(Boolean).join(" ")||"Client sans nom")+'</b><br><small>'+esc([d.immatriculation,d.vehicule,d.assurance].filter(Boolean).join(" · ")||"—")+(d.dealNumber?" · DEAL "+esc(d.dealNumber):"")+'</small></div><div>'+
  (d.signatureDate?'<span class="dg-cs-pill ok">✓ Signé</span>':'<span class="dg-cs-pill wait">À signer</span>')+
  (d.envoiAssuranceDate?'<span class="dg-cs-pill ok">📧 Envoyé</span>':'')+'<button type="button" class="btn alt dg-cs-row-photo" data-cs-photos="'+esc(d.id)+'" aria-label="Photos de l’intervention">📸 Photos</button></div></div>').join("");
}
async function loadList(){
 try{const out=await api("GET","");dossiers=out.dossiers||[];renderList();}
 catch(e){$("dgCsList").innerHTML='<p class="dg-cs-err">'+esc(errText(e))+'</p>';}
}

/* ---------- assurances ---------- */
const normA=s=>String(s||"").trim().toLowerCase();
function fillAssurSelect(value){
 const sel=$("dgCsAssurSel");
 const v=value!==undefined?value:sel.value;
 const opts=assureurs.map(a=>'<option value="'+esc(a.nom)+'">'+esc(a.nom)+(a.email?"":" (e-mail à compléter)")+'</option>');
 const known=assureurs.some(a=>normA(a.nom)===normA(v));
 sel.innerHTML='<option value="">— Choisir l’assurance —</option>'+opts.join("")+(v&&!known?'<option value="'+esc(v)+'">'+esc(v)+' (à enregistrer)</option>':'')+'<option value="__autre">➕ Nouvelle assurance…</option>';
 const match=assureurs.find(a=>normA(a.nom)===normA(v));
 sel.value=match?match.nom:(v||"");
}
/* Les coordonnées de l'assureur viennent de la liste « Assurances » du centre (jamais saisies dans le dossier). */
function applyAssur(){
 const f=$("dgCsForm").elements,card=$("dgCsAssurCard");
 const name=f.assurance.value==="__autre"?"":f.assurance.value;
 const a=assureurs.find(x=>normA(x.nom)===normA(name));
 if(a){f.assureurEmail.value=a.email||"";f.assureurAdresse.value=a.adresse||"";f.assureurTel.value=a.telephone||"";}
 if(!card)return;
 if(!name){card.innerHTML='<span class="dg-cs-muted">Choisissez l’assurance du client dans le menu. Si elle n’y est pas, choisissez « ➕ Nouvelle assurance… » pour l’enregistrer avec ses coordonnées.</span>';return;}
 if(!a){card.innerHTML='<span class="dg-cs-wait">⚠ « '+esc(name)+' » n’est pas encore dans votre liste.</span><span class="dg-cs-muted">Enregistrez-la avec son e-mail sinistres et son adresse : choisissez « ➕ Nouvelle assurance… » dans le menu.</span>'+(f.assureurEmail.value?'<span class="dg-cs-muted">Coordonnées enregistrées sur ce dossier : '+esc([f.assureurAdresse.value,f.assureurTel.value,f.assureurEmail.value].filter(Boolean).join(" · "))+'</span>':'');return;}
 card.innerHTML='<b>'+esc(a.nom)+'</b><span class="dg-cs-muted">'+(a.adresse?esc(a.adresse):"Adresse non renseignée")+'</span><span class="dg-cs-muted">'+(a.telephone?"Tél. "+esc(a.telephone)+" · ":"")+(a.email?esc(a.email):'<span class="dg-cs-wait">E-mail sinistres à compléter dans « Assurances »</span>')+'</span>';
}
function openQuickAssur(prefill){
 const q=$("dgCsAssurQuick");q.hidden=false;$("dgCsQErr").textContent="";
 $("dgCsQNom").value=prefill||"";$("dgCsQEmail").value="";$("dgCsQAdresse").value="";$("dgCsQTel").value="";
 (prefill?$("dgCsQEmail"):$("dgCsQNom")).focus();
}
function renderAssur(){
 const n=assureurs.length,sans=assureurs.filter(a=>!a.email).length;
 $("dgCsAssurCount").textContent=n+" assurance"+(n>1?"s":"")+(sans?" · "+sans+" sans e-mail":"");
 $("dgCsAssurList").innerHTML=n?assureurs.map(a=>'<div class="dg-cs-file-row"><div><b>'+esc(a.nom)+'</b><br><small>'+(a.email?esc(a.email):'<span class="dg-cs-wait">E-mail à compléter</span>')+(a.telephone?" · "+esc(a.telephone):"")+(a.adresse?"<br>"+esc(a.adresse):"")+'</small></div><div class="dg-cs-actions"><button type="button" class="btn alt" data-aedit="'+esc(a.id)+'">✏️ Modifier</button><button type="button" class="btn danger" data-adel="'+esc(a.id)+'" aria-label="Supprimer '+esc(a.nom)+'">🗑</button></div></div>').join(""):'<p class="dg-cs-muted">Aucune assurance enregistrée.</p>';
}
async function loadAssur(){try{const out=await api("GET","?assureurs=1");assureurs=out.assureurs||[];renderAssur();if(current){fillAssurSelect();applyAssur();}}catch(e){}}
function aReset(){const f=$("dgCsAssurForm");f.reset();f.elements.id.value="";$("dgCsAssurSave").textContent="Ajouter l’assurance";$("dgCsAssurCancel").hidden=true;$("dgCsAssurErr").textContent="";}

/* ---------- société ---------- */
async function loadCentre(){
 const out=await api("GET","?centre=1");
 centre=out.centre||{};centreComplete=out.complete===true;centreMissing=out.missing||[];centreDocs=out.documents||[];renderSocAlert();renderCentreDocs();
}
function openSoc(){
 const f=$("dgCsSocForm");
 for(const k of ["enseigne","societe","adresse","cp","ville","tel","email","siren"])f.elements[k].value=centre?.[k]||"";
 const img=$("dgCsLogoPreview");img.hidden=!centre?.logo;if(centre?.logo)img.src=centre.logo;$("dgCsLogoRemove").hidden=!centre?.logo;
 f.dataset.logo=centre?.logo||"";$("dgCsSocErr").textContent="";
 renderCentreDocs();
 showTab("soc");
}
async function logoFromFile(file){
 const url=URL.createObjectURL(file);
 try{
  const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=url;});
  const r=Math.min(1,600/Math.max(img.naturalWidth,img.naturalHeight));
  const c=document.createElement("canvas");c.width=Math.round(img.naturalWidth*r);c.height=Math.round(img.naturalHeight*r);
  c.getContext("2d").drawImage(img,0,0,c.width,c.height);
  let out=c.toDataURL("image/png");
  if(out.length>340000){const c2=document.createElement("canvas");c2.width=c.width;c2.height=c.height;const x=c2.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c2.width,c2.height);x.drawImage(c,0,0);out=c2.toDataURL("image/jpeg",0.85);}
  return out;
 }finally{URL.revokeObjectURL(url);}
}

function renderCentreDocs(){
 const box=$("dgCsCentreDocs");if(!box)return;
 box.innerHTML=CENTRE_DOC_TYPES.map(([type,label])=>{
  const d=centreDocs.find(x=>x.type===type);
  return '<div class="dg-cs-doc"><div class="dg-cs-doc-head"><b>'+(d?"✅ ":"⬜ ")+esc(label)+'</b>'+
   '<label class="btn alt dg-cs-add">📎 '+(d?"Remplacer":"Télécharger")+'<input type="file" accept="image/*,application/pdf" data-ctype="'+type+'" hidden></label></div>'+
   (d?'<div class="dg-cs-file-row"><span>'+(d.mime==="application/pdf"?"📄":"🖼️")+" "+esc(d.name)+' <small>'+Math.max(1,Math.round((d.size||0)/1024))+' Ko · ajouté le '+esc(d.createdAt?new Date(d.createdAt).toLocaleDateString("fr-FR"):"—")+'</small></span><span class="dg-cs-actions"><button type="button" class="btn alt" data-cdl="'+esc(d.docId)+'">⬇ Voir</button><button type="button" class="btn danger" data-crm="'+esc(d.docId)+'" aria-label="Supprimer">🗑</button></span></div>':'<p class="dg-cs-muted">Non fourni</p>')+
   '</div>';
 }).join("");
}
async function reloadCentreDocs(){const out=await api("GET","?centre=1");centreDocs=out.documents||[];renderCentreDocs();renderSocAlert();}

/* ---------- fiche ---------- */
function snapshot(){
 const f=$("dgCsForm").elements,data={};
 for(const k of FIELDS){const el=f[k];if(el)data[k]=String(el.value||"").trim();}
 if(data.assurance==="__autre")data.assurance="";
 data.immatriculation=String(data.immatriculation||"").toUpperCase();
 return data;
}
function fillForm(d){
 const f=$("dgCsForm");f.reset();
 for(const k of FIELDS){const el=f.elements[k];if(el&&k!=="assurance")el.value=d[k]??"";}
 fillAssurSelect(d.assurance||"");
 $("dgCsAssurQuick").hidden=true;
 applyAssur();
}
function openFiche(data,{isNew=false,dealId="",dealNumber=null}={}){
 current=isNew?{isNew:true,dealId,dealNumber,dossier:data}:{dossier:data};
 docs=[];
 fillForm(data);
 const d=data;
 $("dgCsFicheMeta").textContent=isNew?(dealNumber?"Nouveau dossier pré-rempli depuis le DEAL "+dealNumber+" : vérifiez et complétez, puis enregistrez.":"Nouveau dossier client."):((d.dealNumber?"DEAL "+d.dealNumber+" · ":"")+"Dossier créé le "+(d.createdAt?new Date(d.createdAt).toLocaleDateString("fr-FR"):"—"));
 $("dgCsDel").hidden=isNew;$("dgCsDelConfirm").hidden=true;$("dgCsFormErr").textContent="";
 $("dgCsDossierNew").hidden=!isNew;$("dgCsDossierBody").hidden=isNew;$("dgCsPhotoNew").hidden=!isNew;renderPhotos();
 if(!isNew){
  $("dgCsSigStatus").innerHTML=d.signatureClient?'<span class="dg-cs-ok">✓ Signé le '+esc(new Date(d.signatureDate).toLocaleDateString("fr-FR")+" à "+new Date(d.signatureDate).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}))+'</span>':'<span class="dg-cs-wait">⏳ Pas encore signé par le client</span>';
  $("dgCsSign").textContent=d.signatureClient?"✍️ Refaire signer le client":"✍️ Faire signer le client";
  $("dgCsSendStatus").innerHTML=d.envoiAssuranceDate?'<span class="dg-cs-ok">📧 Dossier envoyé à '+esc(d.envoiAssuranceEmail||"l’assurance")+' le '+esc(new Date(d.envoiAssuranceDate).toLocaleDateString("fr-FR"))+'</span>':'<span class="dg-cs-muted">📧 Dossier pas encore envoyé à l’assurance</span>';
 }
 showTab("fiche");
}
async function openDossier(id){
 $("dgCsMsg").textContent="Chargement du dossier…";
 try{const out=await api("GET","?id="+encodeURIComponent(id));openFiche(out.dossier);docs=out.documents||[];renderDocs();}
 catch(e){$("dgCsMsg").textContent=errText(e);}
}
function renderDocs(){
 $("dgCsDocs").innerHTML=DOC_TYPES.map(([type,label])=>{
  const list=docs.filter(d=>d.type===type);
  return '<div class="dg-cs-doc"><div class="dg-cs-doc-head"><b>'+(list.length?"✅ ":"⬜ ")+esc(label)+'</b>'+
   '<label class="btn alt dg-cs-add">📷 Ajouter<input type="file" accept="image/*,application/pdf" data-type="'+type+'" hidden></label></div>'+
   (list.length?list.map(d=>'<div class="dg-cs-file-row"><span>'+(d.mime==="application/pdf"?"📄":"🖼️")+" "+esc(d.name)+' <small>'+Math.max(1,Math.round((d.size||0)/1024))+' Ko</small></span><span class="dg-cs-actions"><button type="button" class="btn alt" data-dl="'+esc(d.docId)+'">⬇ Télécharger</button><button type="button" class="btn danger" data-rm="'+esc(d.docId)+'" aria-label="Supprimer">🗑</button></span></div>').join(""):'<p class="dg-cs-muted">Non fourni</p>')+
   '</div>';
 }).join("");
 renderPhotos();
}
function renderPhotos(){
 const box=$("dgCsPhotos");if(!box)return;
 box.innerHTML=PHOTO_TYPES.map(([type,label])=>{
  const list=docs.filter(d=>d.type===type).slice().sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  return '<div class="dg-cs-stage"><div class="dg-cs-stage-head"><b>'+(list.length?"✅ ":"⬜ ")+esc(label)+'</b><small>'+list.length+' photo'+(list.length>1?'s':'')+'</small></div>'+
   '<div class="dg-cs-stage-btns"><label class="btn dg-cs-add dg-cs-cam">📷 Prendre une photo<input type="file" accept="image/*" capture="environment" data-photo="'+type+'" hidden></label>'+
   '<label class="btn alt dg-cs-add">🖼️ Galerie<input type="file" accept="image/*" multiple data-photo="'+type+'" hidden></label></div>'+
   (list.length?'<div class="dg-cs-thumbs">'+list.map((d,k)=>{const src=photoCache.get(d.docId);
    return '<div class="dg-cs-thumb">'+(src?'<button type="button" class="dg-cs-thumb-img" data-view="'+esc(d.docId)+'" aria-label="Agrandir la photo '+(k+1)+'"><img src="'+src+'" alt=""></button>':'<button type="button" class="dg-cs-thumb-img dg-cs-thumb-load" data-view="'+esc(d.docId)+'">👁 Voir</button>')+
     '<span>Photo '+(k+1)+(d.createdAt?' · '+esc(new Date(d.createdAt).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})):'')+'</span><button type="button" class="btn danger" data-rm="'+esc(d.docId)+'" aria-label="Supprimer la photo '+(k+1)+'">🗑</button></div>';}).join('')+'</div>':'<p class="dg-cs-muted">Aucune photo</p>')+
   '</div>';
 }).join("");
 const todo=docs.filter(d=>PHOTO_TYPES.some(([t])=>t===d.type)&&!photoCache.has(d.docId)&&!photoBusy.has(d.docId));
 if(todo.length)(async()=>{let got=0;for(const d of todo){photoBusy.add(d.docId);try{await photoSrc(d.docId);got++;}catch{}}if(got&&$("dgCsPhotos")?.isConnected)renderPhotos();})();
}
const photoBusy=new Set();
function viewPhoto(src,title){
 const ov=document.createElement("div");ov.className="dg-cs-ov";
 ov.innerHTML='<div class="dg-cs-box dg-cs-viewer" role="dialog" aria-modal="true" aria-label="'+esc(title)+'"><img src="'+src+'" alt="'+esc(title)+'"><div class="dg-cs-actions"><b>'+esc(title)+'</b><span class="dg-cs-spacer"></span><button type="button" class="btn">Fermer</button></div></div>';
 ov.addEventListener("click",e=>{if(e.target===ov||e.target.closest("button"))ov.remove();});
 document.body.appendChild(ov);
}
async function photoSrc(docId){
 if(photoCache.has(docId))return photoCache.get(docId);
 const d=docs.find(x=>x.docId===docId);if(!d)return "";
 const f=await getDocData(d);const src="data:"+f.mime+";base64,"+f.base64;photoCache.set(docId,src);return src;
}
async function photosForDeal(dealId){
 document.querySelector('[data-partner-view="cessions"]')?.click();
 if(!started){pendingPhotos=dealId;return;}
 $("dgCsMsg").textContent="Ouverture des photos de l’intervention…";
 try{
  const out=await api("POST","",{action:"photosForDeal",dealId});
  openFiche(out.dossier);docs=out.documents||[];renderDocs();void loadList();
  setTimeout(()=>$("dgCsPhotosBox")?.scrollIntoView({behavior:"smooth",block:"start"}),120);
 }catch(e){$("dgCsMsg").textContent=errText(e);}
}
let pendingPhotos=null;
function scrollPhotos(){setTimeout(()=>$("dgCsPhotosBox")?.scrollIntoView({behavior:"smooth",block:"start"}),120);}
/* Nouveau dossier : la fiche est enregistrée automatiquement avant la première photo (nom et téléphone requis). */
async function ensureSaved(){
 if(current?.dossier?.id&&!current.isNew)return current.dossier.id;
 const data=snapshot(),f=$("dgCsForm").elements;
 if(!data.nom&&!data.prenom){toast("Indiquez d’abord le nom du client dans la fiche, puis reprenez la photo.");f.nom.focus();return null;}
 if(!data.telephone){toast("Indiquez d’abord le téléphone du client dans la fiche, puis reprenez la photo.");f.telephone.focus();return null;}
 const out=await api("POST","",{action:"save",dossier:{...data,dealId:current?.dealId||undefined}});
 openFiche(out.dossier);docs=out.documents||[];renderDocs();void loadList();
 return out.dossier.id;
}
window.addEventListener("dg-cession-photos-from-deal",e=>{const id=e?.detail?.dealId;if(id)void photosForDeal(String(id));});
async function reloadCurrent(){
 if(!current?.dossier?.id)return;
 const out=await api("GET","?id="+encodeURIComponent(current.dossier.id));
 openFiche(out.dossier);docs=out.documents||[];renderDocs();
}
function needCentre(){
 if(centreComplete)return false;
 toast("Complétez d’abord « Ma société » : ces informations figurent sur la cession de créance.");
 return true;
}
async function buildFile(btn){
 const snap=Object.assign({},current.dossier,snapshot());
 const atts=[];
 for(const d of docs.concat(centreDocs)){btn.textContent="⏳ Chargement : "+d.name.slice(0,22)+"…";atts.push(await getDocData(d));}
 btn.textContent="⏳ Création du PDF…";
 const blob=await buildDossierPdf(snap,atts);
 const nom=[snap.nom,snap.prenom].filter(Boolean).join("-").replace(/[^A-Za-zÀ-ÿ0-9-]+/g,"-")||"client";
 return {blob,snap,nom};
}

/* ---------- branchements ---------- */
function wire(){
 $("dgCsNew").onclick=()=>openFiche({},{isNew:true});
 $("dgCsGoAssur").onclick=()=>{aReset();renderAssur();showTab("assur");};
 $("dgCsGoSoc").onclick=openSoc;
 $("dgCsDemo").onclick=openDemo;
 document.querySelectorAll("#partnerCessionsPanel [data-cs-back]").forEach(b=>b.onclick=()=>{showTab("list");void loadList();});
 $("dgCsBack").onclick=()=>{showTab("list");void loadList();};
 $("dgCsSearch").addEventListener("input",renderList);
 $("dgCsList").addEventListener("click",e=>{const ph=e.target.closest("[data-cs-photos]");if(ph){e.stopPropagation();void openDossier(ph.dataset.csPhotos).then(scrollPhotos);return;}const r=e.target.closest("[data-cs-open]");if(r)void openDossier(r.dataset.csOpen);});
 $("dgCsPhotoNewBtn").onclick=()=>{openFiche({},{isNew:true});scrollPhotos();toast("Nouveau client : indiquez son nom et son téléphone, puis prenez les photos.");};
 $("dgCsList").addEventListener("keydown",e=>{if(e.key!=="Enter")return;const r=e.target.closest("[data-cs-open]");if(r)void openDossier(r.dataset.csOpen);});
 const sel=$("dgCsAssurSel");
 let lastAssur="";
 sel.addEventListener("focus",()=>{if(sel.value!=="__autre")lastAssur=sel.value;});
 sel.addEventListener("change",()=>{
  if(sel.value==="__autre"){const known=assureurs.some(a=>normA(a.nom)===normA(lastAssur));openQuickAssur(known?"":lastAssur);sel.value=lastAssur;applyAssur();return;}
  $("dgCsAssurQuick").hidden=true;lastAssur=sel.value;applyAssur();
 });
 $("dgCsQCancel").onclick=()=>{$("dgCsAssurQuick").hidden=true;};
 $("dgCsQSave").onclick=async()=>{
  const err=$("dgCsQErr");err.textContent="";
  const data={nom:$("dgCsQNom").value.trim(),email:$("dgCsQEmail").value.trim().toLowerCase(),adresse:$("dgCsQAdresse").value.trim(),telephone:$("dgCsQTel").value.trim()};
  if(!data.nom){err.textContent=ERRORS.nom_assurance_requis;$("dgCsQNom").focus();return;}
  if(!MAIL_RE.test(data.email)){err.textContent="Indiquez l’e-mail sinistres de l’assurance (ex. sinistres@assurance.fr).";$("dgCsQEmail").focus();return;}
  const existing=assureurs.find(a=>normA(a.nom)===normA(data.nom));
  if(existing)data.id=existing.id;
  const b=$("dgCsQSave");b.disabled=true;
  try{const out=await api("POST","",{action:"saveAssureur",assureur:data});assureurs=out.assureurs||[];renderAssur();fillAssurSelect(data.nom);lastAssur=data.nom;$("dgCsAssurQuick").hidden=true;applyAssur();toast("✓ Assurance enregistrée et sélectionnée");}
  catch(e2){err.textContent="Enregistrement impossible : "+errText(e2);}
  finally{b.disabled=false;}
 };
 $("dgCsForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const err=$("dgCsFormErr");err.textContent="";
  const data=snapshot();
  if(!data.nom&&!data.prenom){err.textContent=ERRORS.nom_requis;$("dgCsForm").elements.nom.focus();return;}
  if(!data.telephone){err.textContent=ERRORS.telephone_requis;$("dgCsForm").elements.telephone.focus();return;}
  const btn=$("dgCsSave");btn.disabled=true;btn.textContent="Enregistrement…";
  try{
   const body=current?.isNew?{...data,dealId:current.dealId||undefined}:{...data,id:current.dossier.id};
   const out=await api("POST","",{action:"save",dossier:body});
   openFiche(out.dossier);docs=out.documents||[];renderDocs();toast("✓ Dossier enregistré");void loadList();
  }catch(e2){err.textContent="Enregistrement impossible : "+errText(e2);}
  finally{btn.disabled=false;btn.textContent="Enregistrer";}
 });
 $("dgCsDel").onclick=()=>{$("dgCsDelConfirm").hidden=false;};
 $("dgCsDelNo").onclick=()=>{$("dgCsDelConfirm").hidden=true;};
 $("dgCsDelYes").onclick=async()=>{
  if(!current?.dossier?.id)return;
  try{await api("POST","",{action:"remove",id:current.dossier.id});current=null;toast("Dossier supprimé");showTab("list");void loadList();}
  catch(e){$("dgCsFormErr").textContent="Suppression impossible : "+errText(e);}
 };
 $("dgCsDocs").addEventListener("change",async e=>{
  const input=e.target.closest("input[type=file]");if(!input||!input.files.length||!current?.dossier?.id)return;
  const file=input.files[0],type=input.dataset.type,label=input.closest(".dg-cs-add");
  label.classList.add("busy");label.firstChild.textContent="⏳ Envoi… ";
  try{await uploadDoc(current.dossier.id,type,file,p=>{label.firstChild.textContent="⏳ "+Math.round(p*100)+" % ";});await reloadCurrent();toast("✓ Document ajouté");}
  catch(err){toast(err?.message&&!ERRORS[err.message]?err.message:errText(err));renderDocs();}
 });
 $("dgCsDocs").addEventListener("click",async e=>{
  const dl=e.target.closest("[data-dl]"),rm=e.target.closest("[data-rm]");
  if(dl){dl.disabled=true;try{const d=docs.find(x=>x.docId===dl.dataset.dl);const f=await getDocData(d);downloadBlob(new Blob([b64ToBytes(f.base64)],{type:f.mime}),f.name);}catch(err){toast("Téléchargement impossible.");}dl.disabled=false;return;}
  if(rm){
   if(rm.dataset.confirm!=="1"){rm.dataset.confirm="1";rm.textContent="Confirmer ?";setTimeout(()=>{if(rm.isConnected){rm.dataset.confirm="";rm.textContent="🗑";}},4000);return;}
   rm.disabled=true;try{await api("POST","",{action:"removeDoc",docId:rm.dataset.rm});docs=docs.filter(d=>d.docId!==rm.dataset.rm);renderDocs();toast("Document supprimé");}catch(err){rm.disabled=false;toast("Suppression impossible.");}
  }
 });
 $("dgCsPhotos").addEventListener("change",async e=>{
  const input=e.target.closest("input[data-photo]");if(!input||!input.files.length||!current)return;
  const type=input.dataset.photo,stage=(PHOTO_TYPES.find(([t])=>t===type)||[,""])[1],files=[...input.files];
  let label=input.closest(".dg-cs-add");
  label.classList.add("busy");let done=0;
  try{
   const wasNew=!current?.dossier?.id||current.isNew;
   const dossierId=await ensureSaved();
   if(!dossierId){label.classList.remove("busy");input.value="";return;}
   if(wasNew){label=document.querySelector('#dgCsPhotos input[data-photo="'+type+'"]')?.closest(".dg-cs-add")||label;label.classList.add("busy");toast("✓ Fiche client enregistrée");}
   for(const file of files){
    const n=new Date(),stamp=n.toLocaleDateString("fr-FR").split("/").join("-")+" "+n.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}).replace(":","h");
    label.firstChild.textContent="⏳ Envoi "+(files.length>1?(done+1)+"/"+files.length+" ":"")+"… ";
    await uploadDoc(dossierId,type,file,null,{photo:true,max:1600,quality:0.72,name:stage.split(" ")[0]+" "+stamp+".jpg"});done++;
   }
   await reloadCurrent();toast("✓ "+(done>1?done+" photos ajoutées":"Photo ajoutée")+" : "+stage.toLowerCase());
  }catch(err){toast((done?done+" photo(s) ajoutée(s). ":"")+(err?.message&&!ERRORS[err.message]?err.message:errText(err)));try{await reloadCurrent();}catch{renderDocs();}}
 });
 $("dgCsPhotos").addEventListener("click",async e=>{
  const v=e.target.closest("[data-view]"),rm=e.target.closest("[data-rm]");
  if(v){const d=docs.find(x=>x.docId===v.dataset.view);const had=photoCache.has(v.dataset.view);v.disabled=true;
   try{const src=await photoSrc(v.dataset.view);if(had)viewPhoto(src,(PHOTO_TYPES.find(([t])=>t===d?.type)||[,""])[1]+" · "+(d?.name||""));else renderPhotos();}catch(err){toast("Affichage impossible.");v.disabled=false;}return;}
  if(rm){
   if(rm.dataset.confirm!=="1"){rm.dataset.confirm="1";rm.textContent="Confirmer ?";setTimeout(()=>{if(rm.isConnected){rm.dataset.confirm="";rm.textContent="🗑";}},4000);return;}
   rm.disabled=true;try{await api("POST","",{action:"removeDoc",docId:rm.dataset.rm});photoCache.delete(rm.dataset.rm);docs=docs.filter(d=>d.docId!==rm.dataset.rm);renderDocs();toast("Photo supprimée");}catch(err){rm.disabled=false;toast("Suppression impossible.");}
  }
 });
 $("dgCsSign").onclick=()=>{
  if(!current?.dossier?.id||needCentre())return;
  const snap=snapshot();
  const missing=[["nom","nom"],["assurance","assurance"],["immatriculation","immatriculation"]].filter(([k])=>!snap[k]).map(([,l])=>l);
  if(missing.length){toast("À compléter avant signature : "+missing.join(", "));return;}
  openSignaturePad({clientName:[snap.prenom,snap.nom].filter(Boolean).join(" "),recapHtml:recapHtml(snap),onValidate:async ev=>{
   const out=await api("POST","",{action:"sign",id:current.dossier.id,dossier:snap,lu:true,signature:ev.signature,navigateur:ev.navigateur});
   openFiche(out.dossier);docs=out.documents||[];renderDocs();toast("✓ Signature enregistrée");void loadList();
  }});
 };
 $("dgCsPdf").onclick=async()=>{
  if(!current?.dossier?.id||needCentre())return;
  const btn=$("dgCsPdf");btn.disabled=true;const old=btn.textContent;btn.textContent="⏳ Préparation du PDF…";
  try{const {blob,snap,nom}=await buildFile(btn);downloadBlob(blob,"Dossier-sinistre-"+nom+"-"+new Date().toISOString().slice(0,10)+".pdf");toast(snap.signatureClient?"✓ Dossier PDF téléchargé":"✓ PDF téléchargé (non signé)");}
  catch(err){toast("Création du PDF impossible : "+(err?.message||"réessayez"));}
  finally{btn.disabled=false;btn.textContent=old;}
 };
 $("dgCsSend").onclick=async()=>{
  if(!current?.dossier?.id||needCentre())return;
  const snap=Object.assign({},current.dossier,snapshot());
  if(!current.dossier.signatureClient){toast("Faites d’abord signer le client : la cession de créance doit être signée avant l’envoi.");return;}
  if(!MAIL_RE.test(String(snap.assureurEmail||"").trim())){toast("E-mail sinistres de l’assurance manquant : choisissez l’assurance dans le menu, ou enregistrez-la avec son e-mail (« ➕ Nouvelle assurance… »).");$("dgCsAssurSel").focus();return;}
  const missing=DOC_TYPES.filter(([t])=>!docs.some(d=>d.type===t)).map(([,l])=>l).concat(PHOTO_TYPES.filter(([t])=>!docs.some(d=>d.type===t)).map(([,l])=>"Photos "+l.charAt(0).toLowerCase()+l.slice(1))).concat(CENTRE_DOC_TYPES.filter(([t])=>!centreDocs.some(d=>d.type===t)).map(([,l])=>l+" (Ma société)"));
  const btn=$("dgCsSend");btn.disabled=true;const old=btn.textContent;
  try{
   const {blob,nom}=await buildFile(btn);
   const name="Cession-de-creance-"+nom+(snap.immatriculation?"-"+snap.immatriculation.replace(/[^A-Z0-9-]/gi,""):"")+".pdf";
   const file=new File([blob],name,{type:"application/pdf"});
   const t=mailTexts(snap);
   openSendModal({to:String(snap.assureurEmail).trim(),subject:t.subject,body:t.body,file,missing,onSent:async to=>{
    const out=await api("POST","",{action:"sent",id:current.dossier.id,email:to});
    openFiche(out.dossier);docs=out.documents||[];renderDocs();toast("✓ Envoi enregistré");void loadList();
   }});
  }catch(err){toast("Préparation de l’envoi impossible : "+(err?.message||"réessayez"));}
  finally{btn.disabled=false;btn.textContent=old;}
 };
 $("dgCsAssurCancel").onclick=aReset;
 $("dgCsAssurList").addEventListener("click",async e=>{
  const ed=e.target.closest("[data-aedit]"),rm=e.target.closest("[data-adel]");
  if(ed){const a=assureurs.find(x=>x.id===ed.dataset.aedit);if(!a)return;const f=$("dgCsAssurForm").elements;f.id.value=a.id;f.nom.value=a.nom;f.email.value=a.email;f.adresse.value=a.adresse;f.telephone.value=a.telephone;$("dgCsAssurSave").textContent="Enregistrer les modifications";$("dgCsAssurCancel").hidden=false;f.email.focus();return;}
  if(rm){
   if(rm.dataset.confirm!=="1"){rm.dataset.confirm="1";rm.textContent="Confirmer ?";setTimeout(()=>{if(rm.isConnected){rm.dataset.confirm="";rm.textContent="🗑";}},4000);return;}
   rm.disabled=true;
   try{const out=await api("POST","",{action:"removeAssureur",id:rm.dataset.adel});assureurs=out.assureurs||[];renderAssur();toast("Assurance supprimée");}
   catch(err){rm.disabled=false;toast("Suppression impossible.");}
  }
 });
 $("dgCsAssurForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const f=$("dgCsAssurForm").elements,err=$("dgCsAssurErr");err.textContent="";
  const data={id:f.id.value||undefined,nom:f.nom.value.trim(),email:f.email.value.trim().toLowerCase(),adresse:f.adresse.value.trim(),telephone:f.telephone.value.trim()};
  if(!data.nom){err.textContent=ERRORS.nom_assurance_requis;f.nom.focus();return;}
  if(!MAIL_RE.test(data.email)){err.textContent="Indiquez une adresse e-mail valide (ex. sinistres@assurance.fr).";f.email.focus();return;}
  if(assureurs.some(a=>a.id!==data.id&&normA(a.nom)===normA(data.nom))){err.textContent=ERRORS.assurance_existe_deja;return;}
  const btn=$("dgCsAssurSave");btn.disabled=true;
  try{const out=await api("POST","",{action:"saveAssureur",assureur:data});assureurs=out.assureurs||[];renderAssur();aReset();toast("✓ Assurance enregistrée");}
  catch(e2){err.textContent="Enregistrement impossible : "+errText(e2);}
  finally{btn.disabled=false;}
 });
 $("dgCsLogoFile").addEventListener("change",async e=>{
  const file=e.target.files?.[0];if(!file)return;
  try{const data=await logoFromFile(file);$("dgCsSocForm").dataset.logo=data;const img=$("dgCsLogoPreview");img.src=data;img.hidden=false;$("dgCsLogoRemove").hidden=false;}
  catch(err){$("dgCsSocErr").textContent="Image illisible : choisissez un fichier PNG ou JPEG.";}
 });
 $("dgCsCentreDocs").addEventListener("change",async e=>{
  const input=e.target.closest("input[type=file]");if(!input||!input.files.length)return;
  const file=input.files[0],type=input.dataset.ctype,label=input.closest(".dg-cs-add");
  label.classList.add("busy");label.firstChild.textContent="⏳ Envoi… ";
  try{await uploadDoc("centre",type,file,p=>{label.firstChild.textContent="⏳ "+Math.round(p*100)+" % ";});await reloadCentreDocs();toast("✓ Document enregistré");}
  catch(err){toast(err?.message&&!ERRORS[err.message]?err.message:errText(err));renderCentreDocs();}
 });
 $("dgCsCentreDocs").addEventListener("click",async e=>{
  const dl=e.target.closest("[data-cdl]"),rm=e.target.closest("[data-crm]");
  if(dl){dl.disabled=true;try{const d=centreDocs.find(x=>x.docId===dl.dataset.cdl);const f=await getDocData(d);downloadBlob(new Blob([b64ToBytes(f.base64)],{type:f.mime}),f.name);}catch(err){toast("Téléchargement impossible.");}dl.disabled=false;return;}
  if(rm){
   if(rm.dataset.confirm!=="1"){rm.dataset.confirm="1";rm.textContent="Confirmer ?";setTimeout(()=>{if(rm.isConnected){rm.dataset.confirm="";rm.textContent="🗑";}},4000);return;}
   rm.disabled=true;try{await api("POST","",{action:"removeDoc",docId:rm.dataset.crm});await reloadCentreDocs();toast("Document supprimé");}catch(err){rm.disabled=false;toast("Suppression impossible.");}
  }
 });
 $("dgCsLogoRemove").onclick=()=>{$("dgCsSocForm").dataset.logo="";$("dgCsLogoPreview").hidden=true;$("dgCsLogoRemove").hidden=true;$("dgCsLogoFile").value="";};
 $("dgCsSocForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const f=$("dgCsSocForm"),el=f.elements,err=$("dgCsSocErr");err.textContent="";
  const data={};for(const k of ["enseigne","societe","adresse","cp","ville","tel","email","siren"])data[k]=el[k].value.trim();
  data.logo=f.dataset.logo||"";
  const miss=["enseigne","societe","adresse","cp","ville","tel","email","siren"].filter(k=>!data[k]);
  if(miss.length){err.textContent="Tous les champs marqués * sont nécessaires sur la cession de créance.";el[miss[0]].focus();return;}
  const btn=$("dgCsSocSave");btn.disabled=true;
  try{const out=await api("POST","",{action:"saveCentre",centre:data});centre=out.centre;centreComplete=out.complete===true;centreMissing=out.missing||[];centreDocs=out.documents||centreDocs;renderSocAlert();toast("✓ Informations de la société enregistrées");showTab("list");void loadList();}
  catch(e2){err.textContent="Enregistrement impossible : "+errText(e2);}
  finally{btn.disabled=false;}
 });
}

/* ---------- depuis un DEAL payé ---------- */
async function fromDeal(dealId){
 document.querySelector('[data-partner-view="cessions"]')?.click();
 if(!started){pendingDeal=dealId;return;}
 $("dgCsMsg").textContent="Préparation du dossier depuis le DEAL…";
 try{
  const out=await api("GET","?fromDeal="+encodeURIComponent(dealId));
  if(out.existingId){await openDossier(out.existingId);return;}
  const p=out.prefill||{};
  openFiche(p,{isNew:true,dealId:p.dealId,dealNumber:p.dealNumber});
 }catch(e){$("dgCsMsg").textContent=errText(e);}
}
window.addEventListener("dg-cession-from-deal",e=>{const id=e?.detail?.dealId;if(id)void fromDeal(String(id));});

/* ---------- démo guidée (5 étapes, aucune donnée enregistrée) ---------- */
const DEMO_KEY="dg_cessions_demo_vu";
let pendingDemo=false;
const demoSeen=()=>{try{return window.localStorage.getItem(DEMO_KEY)==="1";}catch{return true;}};
const demoMark=()=>{try{window.localStorage.setItem(DEMO_KEY,"1");}catch{}};
const tgt=(label,extra="")=>'<button type="button" class="btn dg-demo-target" data-demo-go '+extra+'>'+label+'</button>';
const DEMO=[
 {t:"Votre société, une seule fois",
  p:"Dans <b>🏢 Ma société</b>, renseignez votre société, votre logo, votre <b>Kbis</b> et votre <b>RC Pro</b>. Ils figurent sur la cession de créance et sont joints automatiquement à chaque dossier.",
  s:'<div class="dg-demo-kv"><span>Raison sociale</span><b>CENTRE EXEMPLE SAS</b><span>SIREN</span><b>123 456 789</b><span>Logo</span><b>✓ ajouté</b><span>Kbis</span><b>✓ ajouté</b><span>RC Pro</span><b>✓ ajoutée</b></div><div class="dg-demo-act">'+tgt("Enregistrer")+'</div>',
  ok:"✓ Société enregistrée : vous n’aurez plus à le refaire."},
 {t:"Ouvrez le dossier depuis le DEAL",
  p:"Sur un DEAL payé, touchez <b>📝 Cession de créance</b> : la fiche client est déjà remplie (nom, véhicule, immatriculation). Vous pouvez aussi créer un dossier à la main avec <b>+ Nouveau dossier</b>.",
  s:'<div class="dg-demo-deal"><div><b>DEAL 20 512</b> · M. EXEMPLE Jean<br><span class="dg-cs-muted">Pare-brise · Peugeot 308 · AB-123-CD</span></div><span class="dg-demo-pill">Payé</span></div><div class="dg-demo-act">'+tgt("📝 Cession de créance")+'</div>',
  ok:"✓ Fiche client pré-remplie à partir du DEAL."},
 {t:"Choisissez l’assurance dans le menu",
  p:"Les assurances que vous avez enregistrées apparaissent dans le menu, avec leur adresse et leur e-mail sinistres. Une nouvelle ? Choisissez <b>➕ Nouvelle assurance…</b> : elle sera gardée pour vos prochains dossiers.",
  s:'<div class="dg-demo-label">Assurance</div><div class="dg-demo-menu"><div class="dg-demo-opt">Mutuelle Horizon</div><button type="button" class="dg-demo-opt dg-demo-target" data-demo-go>Assurance Exemple</button><div class="dg-demo-opt">Assur’Plus</div><div class="dg-demo-opt dg-demo-new">➕ Nouvelle assurance…</div></div>',
  ok:"✓ Assurance Exemple · 10 rue de l’Exemple, 75000 Paris · sinistres@exemple.fr"},
 {t:"Faites signer le client au doigt",
  p:"Le client signe sur votre téléphone ou votre tablette : la cession de créance, la déclaration de sinistre et l’ordre de réparation sont signés en une fois. <b>Essayez : signez dans le cadre.</b>",
  s:'<canvas class="dg-demo-pad" id="dgDemoPad" aria-label="Zone de signature de démonstration"></canvas><div class="dg-demo-act">'+tgt("Valider la signature")+'</div>',
  ok:"✓ Signature enregistrée, avec la date et l’heure."},
 {t:"Photos, documents et envoi",
  p:"Pendant l’intervention, prenez les <b>photos avant, pendant et après</b> directement avec l’appli (bouton <b>📸 Photos avant / pendant / après</b> du DEAL) : elles sont gardées dans le dossier, plus besoin de les chercher dans la galerie. Ajoutez la carte grise, l’attestation d’assurance et la facture : le <b>dossier PDF complet</b> est créé automatiquement, puis vous l’envoyez à l’assurance.",
  s:'<div class="dg-demo-stages"><span>📷 Avant <b>✓ 2</b></span><span>📷 Pendant <b>✓ 1</b></span><span>📷 Après <b>✓ 2</b></span></div><ul class="dg-demo-docs"><li>✓ Photos avant, pendant et après l’intervention</li><li>✓ Carte grise</li><li>✓ Attestation d’assurance</li><li>✓ Facture</li><li>✓ Kbis et RC Pro (ajoutés automatiquement)</li></ul><div class="dg-demo-act">'+tgt("📧 Envoyer à l’assurance")+'</div>',
  ok:"✓ Dossier envoyé à l’assurance : elle règle directement votre société."}
];
function openDemo(){
 demoMark();
 document.getElementById("dgDemoOv")?.remove();
 const ov=document.createElement("div");ov.className="dg-cs-ov";ov.id="dgDemoOv";
 let i=0,busy=false;
 const close=()=>{ov.remove();document.removeEventListener("keydown",onKey);};
 const onKey=e=>{if(e.key==="Escape")close();};
 document.addEventListener("keydown",onKey);
 const dots=()=>DEMO.map((_,k)=>'<span class="dg-demo-dot'+(k<i?' done':k===i?' on':'')+'">'+(k<i?'✓':k+1)+'</span>').join('<span class="dg-demo-line"></span>');
 const finish=()=>{
  ov.innerHTML='<div class="dg-cs-box dg-demo" role="dialog" aria-modal="true" aria-labelledby="dgDemoT"><div class="dg-demo-steps">'+dots()+'</div>'+
   '<h2 id="dgDemoT">🎉 C’est tout !</h2><p>Votre société une seule fois, puis pour chaque client : <b>le DEAL, l’assurance, la signature, les photos avant / pendant / après, les documents, l’envoi.</b> Le dossier complet est prêt en quelques minutes.</p>'+
   '<div class="dg-cs-actions"><button type="button" class="btn" id="dgDemoStart">Créer mon premier dossier</button><button type="button" class="btn alt" id="dgDemoAgain">↺ Revoir la démo</button><span class="dg-cs-spacer"></span><button type="button" class="btn alt" id="dgDemoClose">Fermer</button></div></div>';
  ov.querySelector("#dgDemoClose").onclick=close;
  ov.querySelector("#dgDemoAgain").onclick=()=>{i=0;show();};
  ov.querySelector("#dgDemoStart").onclick=()=>{close();if(started){if(!centreComplete)openSoc();else openFiche({},{isNew:true});}};
 };
 const show=()=>{
  if(i>=DEMO.length){finish();return;}
  const st=DEMO[i];busy=false;
  ov.innerHTML='<div class="dg-cs-box dg-demo" role="dialog" aria-modal="true" aria-labelledby="dgDemoT">'+
   '<div class="dg-demo-top"><span class="dg-demo-badge">DÉMO · rien n’est enregistré</span><button type="button" class="dg-demo-x" id="dgDemoSkip">Passer la démo ✕</button></div>'+
   '<div class="dg-demo-steps">'+dots()+'</div>'+
   '<h2 id="dgDemoT">Étape '+(i+1)+' sur '+DEMO.length+' · '+st.t+'</h2><p>'+st.p+'</p>'+
   '<div class="dg-demo-screen">'+st.s+'<p class="dg-demo-ok" id="dgDemoOk" role="status" hidden></p></div>'+
   '<p class="dg-demo-hint">👆 Cliquez sur le bouton vert pour continuer.</p>'+
   '<div class="dg-cs-actions">'+(i?'<button type="button" class="btn alt" id="dgDemoPrev">← Précédent</button>':'')+'</div></div>';
  ov.querySelector("#dgDemoSkip").onclick=close;
  if(i)ov.querySelector("#dgDemoPrev").onclick=()=>{i--;show();};
  const pad=ov.querySelector("#dgDemoPad");
  if(pad){
   const r=pad.getBoundingClientRect(),dpr=window.devicePixelRatio||1;pad.width=r.width*dpr;pad.height=r.height*dpr;
   const c=pad.getContext("2d");c.scale(dpr,dpr);c.lineWidth=2.4;c.lineCap="round";c.strokeStyle="#1b1625";let down=false;
   const pt=e=>{const b=pad.getBoundingClientRect();return[e.clientX-b.left,e.clientY-b.top];};
   pad.onpointerdown=e=>{down=true;pad.setPointerCapture(e.pointerId);const[x,y]=pt(e);c.beginPath();c.moveTo(x,y);};
   pad.onpointermove=e=>{if(!down)return;const[x,y]=pt(e);c.lineTo(x,y);c.stroke();};
   pad.onpointerup=pad.onpointercancel=()=>{down=false;};
  }
  ov.querySelectorAll("[data-demo-go]").forEach(b=>b.onclick=()=>{
   if(busy)return;busy=true;b.classList.remove("dg-demo-target");b.classList.add("dg-demo-done");
   const ok=ov.querySelector("#dgDemoOk");ok.textContent=st.ok;ok.hidden=false;
   setTimeout(()=>{if(!ov.isConnected)return;i++;show();},1300);
  });
 };
 document.body.appendChild(ov);show();
}
window.dgCessionsDemo=()=>{if(started)openDemo();else{pendingDemo=true;document.querySelector('[data-partner-view="cessions"]')?.click();}};
document.addEventListener("click",e=>{const b=e.target.closest?.("[data-cs-demo]");if(!b)return;e.preventDefault();e.stopPropagation();window.dgCessionsDemo();},true);

async function start(){
 if(started||!active)return;
 const panel=$("partnerCessionsPanel");
 if(!panel)return;
 if(!allowed()){panel.innerHTML='<p class="dg-cs-muted">Cette rubrique arrive bientôt.</p>';return;}
 started=true;
 skeleton(panel);wire();
 try{await loadCentre();}catch(e){$("dgCsMsg").textContent=errText(e);}
 await Promise.all([loadAssur(),loadList()]);
 fillAssurSelect("");
 if(pendingPhotos){const id=pendingPhotos;pendingPhotos=null;pendingDemo=false;void photosForDeal(id);}
 else if(pendingDeal){const id=pendingDeal;pendingDeal=null;pendingDemo=false;void fromDeal(id);}
 else if(pendingDemo||!demoSeen()){pendingDemo=false;openDemo();}
}
function enable(){
 if(!allowed())return;
 window.dgCessionsEnabled=true;
 /* Annonce « Nouveau » à l'accueil pendant 30 jours (date à mettre à jour lors de l'ouverture à tous les centres). */
 const ann=document.getElementById("dgCessionAnnouncement");
 if(ann&&Date.now()<Date.parse("2026-12-13T00:00:00")+30*864e5)ann.hidden=false;
 const nav=document.querySelector('[data-partner-view="cessions"]');if(nav)nav.hidden=false;
}
enable();
window.addEventListener("dg-partner-view-changed",e=>{if(e?.detail?.view==="cessions")void start();});
/* Mode test suivi par le compte : activé sur un appareil (?cessions=test), il est retenu pour le centre et s'affiche sur tous
   ses appareils (ordinateur, téléphone, appli installée) ; ?cessions=off le retire partout. */
let accessChecked=false;
async function syncAccount(){
 if(accessChecked||ENABLED)return;accessChecked=true;
 let q="";try{q=new URLSearchParams(window.location.search).get("cessions")||"";}catch{}
 try{
  if(q==="off"){await api("POST","",{action:"testAccess",on:false});return;}
  let local="";try{local=window.localStorage.getItem("dg_cessions_test")||"";}catch{}
  if(local==="1"){await api("POST","",{action:"testAccess",on:true});return;}
  const out=await api("GET","?access=1");
  if(out.testAccess!==true){if(local==="compte"){try{window.localStorage.removeItem("dg_cessions_test");}catch{}}return;}
  if(local!=="compte"){
   try{window.localStorage.setItem("dg_cessions_test","compte");}catch{}
   enable();
   if(document.querySelector('[data-partner-view="cessions"].active,[data-partner-view="cessions"][aria-current]')||new URLSearchParams(location.search).get("vue")==="cessions")void start();
  }
 }catch(e){accessChecked=false;}
}
subscribeMember(state=>{
 if(state.loading)return;
 active=state.loggedIn===true;
 if(active){void syncAccount();if(new URLSearchParams(location.search).get("vue")==="cessions")void start();}
});
const initial=getMemberState();
if(!initial.loading&&initial.loggedIn){active=true;void syncAccount();if(new URLSearchParams(location.search).get("vue")==="cessions")void start();}