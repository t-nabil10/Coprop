/* CoproManager — application monopage, stockage 100 % navigateur + auto-sync GitHub */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const today = new Date();
const isoToday = today.toISOString().slice(0,10);
const monthNow = isoToday.slice(0,7);
const currentYear = today.getFullYear();
const DEFAULT_TYPES = [
  {id:'electricity',name:'Électricité',color:'#e9a23b',active:true},
  {id:'cleaning',name:'Nettoyage',color:'#31b88a',active:true},
  {id:'maintenance',name:'Entretien',color:'#6d78df',active:true},
  {id:'misc',name:'Divers',color:'#a0a9b8',active:true}
];
const seed = {
  buildingInfo:{name:'Résidence Les Jardins',address:'Casablanca, Maroc',manager:'Administrateur',email:'contact@residence.ma'},
  financialSettings:{defaultFee:250,dueDay:10,currency:'MAD',autoNotifications:true,confirmDelete:true,reminders:true},
  expenseTypes:DEFAULT_TYPES,
  owners:[
    {id:'o1',name:'Amina El Mansouri',apartment:'A1',phone:'0612345678',fee:250},
    {id:'o2',name:'Youssef Bennani',apartment:'A2',phone:'0623456789',fee:250},
    {id:'o3',name:'Salma Alaoui',apartment:'B1',phone:'0634567890',fee:300}
  ],
  contributions:[
    {id:'c1',ref:'COT-'+currentYear+'-001',ownerId:'o1',month:monthNow,amount:250,status:'paid',paidDate:isoToday,createdAt:isoToday},
    {id:'c2',ref:'COT-'+currentYear+'-002',ownerId:'o2',month:monthNow,amount:250,status:'pending',paidDate:'',createdAt:isoToday},
    {id:'c3',ref:'COT-'+currentYear+'-003',ownerId:'o3',month:monthNow,amount:300,status:'overdue',paidDate:'',createdAt:isoToday}
  ],
  fibreWifi:[],
  fibreParticipants:[],
  expenses:[
    {id:'e1',description:'Facture éclairage des parties communes',category:'electricity',amount:420,date:isoToday,note:'Fournisseur ONEE'},
    {id:'e2',description:'Nettoyage des escaliers',category:'cleaning',amount:300,date:isoToday,note:'Prestation mensuelle'},
    {id:'e3',description:'Réparation de la pompe',category:'maintenance',amount:650,date:isoToday,note:'Intervention technique'}
  ]
};
let db = {};
let currentPage='dashboard', contributionFilter='all', importRows=[], importHeaders=[], charts=[];
let autoClsTimer = null;

/* ================= AUTO-SYNC GITHUB (v2) =================
   - 1 seul fichier distant : <dossier>/auto-copromanager.json
   - le "sha" est toujours fourni quand le fichier existe (mémorisé, sinon relu ; 409/422 => nouvel essai)
   - file d'attente : jamais deux envois en parallèle, aucune modification perdue
   - rien n'est envoyé si les données n'ont pas changé depuis le dernier envoi
*/
const GH_CFG_KEY = 'coproGithub';
const GH_STATE_KEY = 'coproGithubState';
const GH_AUTO_FILE = 'auto-copromanager.json';
let syncTimer = null;
let syncBusy = false;
let syncDirty = false;
let syncLastState = 'idle';
let syncLastMsg = '';

function ghCfg(){
  try { return JSON.parse(localStorage.getItem(GH_CFG_KEY) || '{}'); } catch(e){ return {}; }
}
function ghCfgSet(partial){
  const next = Object.assign({}, ghCfg(), partial || {});
  localStorage.setItem(GH_CFG_KEY, JSON.stringify(next));
  return next;
}
function ghReady(){ const c = ghCfg(); return !!(c.token && c.repo && c.owner); }
function ghBranch(){ return ghCfg().branch || 'main'; }
function ghDir(){ return String(ghCfg().dir || 'backups').replace(/^\/+|\/+$/g,''); }
function ghRemotePath(){ return ghDir() + '/' + GH_AUTO_FILE; }

function ghEncode(s){ return btoa(unescape(encodeURIComponent(s))); }
function ghDecode(s){ return decodeURIComponent(escape(atob(String(s||'').replace(/\s/g,'')))); }

/* État local de la dernière synchro réussie (hash des données + sha distant) */
function ghTarget(){ const c = ghCfg(); return [c.owner, c.repo, ghBranch(), ghDir()].join('|'); }
function ghState(){
  try { const s = JSON.parse(localStorage.getItem(GH_STATE_KEY) || '{}'); return s.target === ghTarget() ? s : {}; } catch(e){ return {}; }
}
function ghStateSet(p){
  localStorage.setItem(GH_STATE_KEY, JSON.stringify(Object.assign({}, ghState(), p, {target: ghTarget()})));
}
function ghHash(str){ let h = 5381; for(let i = 0; i < str.length; i++){ h = ((h << 5) + h + str.charCodeAt(i)) | 0; } return h + ':' + str.length; }
function ghSnapshot(){ return JSON.stringify(db, null, 2); }

function ghFriendly(status, detail){
  if(status === 401) return 'Token GitHub invalide ou expiré (401).';
  if(status === 403) return 'Accès refusé (403) : le token doit avoir la permission Contents → Read and write sur ce dépôt.' + (detail ? ' [' + detail + ']' : '');
  if(status === 404) return 'Introuvable (404) : vérifiez le propriétaire, le nom du dépôt, la branche et les accès du token.';
  if(status === 409) return 'Conflit GitHub (409) : le fichier a changé entre-temps.';
  if(status === 422) return 'Requête refusée par GitHub (422)' + (detail ? ' : ' + detail : '.');
  return 'GitHub ' + status + (detail ? ' : ' + detail : '');
}

/* Appel GitHub générique (URL complète) */
async function ghFetch(url, opts){
  const c = ghCfg();
  if(!c.token || !c.repo || !c.owner) throw new Error('Configuration GitHub incomplète.');
  let res;
  try{
    res = await fetch(url, {
      cache: 'no-store',
      method: (opts && opts.method) || 'GET',
      headers: Object.assign({
        'Accept': (opts && opts.raw) ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'Authorization': 'Bearer ' + c.token,
        'X-GitHub-Api-Version': '2022-11-28'
      }, (opts && opts.headers) || {}),
      body: opts && opts.body
    });
  }catch(e){
    const err = new Error('Pas de connexion à GitHub (réseau). Nouvel essai automatique au retour du réseau.');
    err.status = 0; err.offline = true;
    throw err;
  }
  if(!res.ok){
    let detail = ''; try { detail = (await res.json()).message || ''; } catch(e){}
    const err = new Error(ghFriendly(res.status, detail));
    err.status = res.status; err.detail = detail;
    throw err;
  }
  if(res.status === 204) return null;
  return (opts && opts.raw) ? res.text() : res.json();
}

/* Appel de l'API "contents". `path` peut contenir une query : "dossier/fichier.json?ref=main".
   IMPORTANT : seule la partie chemin est encodée (l'ancien code encodait aussi "?ref=" => 404 => sha manquant => 422). */
function ghApi(path, opts){
  const c = ghCfg();
  const qi = path.indexOf('?');
  const purePath = qi >= 0 ? path.slice(0, qi) : path;
  const query = qi >= 0 ? path.slice(qi) : '';
  const url = 'https://api.github.com/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo)
    + '/contents/' + purePath.split('/').map(encodeURIComponent).join('/') + query;
  return ghFetch(url, opts);
}

/* Lit le fichier d'auto-sync distant (null s'il n'existe pas) */
async function ghGetRemote(){
  try{
    return await ghApi(ghRemotePath() + '?ref=' + encodeURIComponent(ghBranch()) + '&_=' + Date.now());
  }catch(e){ if(e.status === 404) return null; throw e; }
}

/* Vérifie dépôt, droits d'écriture et branche */
async function ghCheck(){
  const c = ghCfg();
  const base = 'https://api.github.com/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo);
  const repo = await ghFetch(base);
  if(repo && repo.permissions && repo.permissions.push === false) throw new Error('Le token n’a pas le droit d’écrire dans ce dépôt (Contents : Read and write).');
  try{ await ghFetch(base + '/branches/' + encodeURIComponent(ghBranch())); }
  catch(e){
    if(e.status === 404) throw new Error('Branche « ' + ghBranch() + ' » introuvable. Dépôt vide ? Créez d’abord un fichier (ex. README) sur GitHub, ou changez le nom de la branche.');
    throw e;
  }
  return repo;
}

function syncPaint(state, msg, toast){
  syncLastState = state || 'idle';
  syncLastMsg = msg || '';
  const btn = document.getElementById('syn');
  if(btn){
    btn.classList.remove('ok','run','err','off');
    if(state === 'ok') btn.classList.add('ok');
    else if(state === 'run') btn.classList.add('run');
    else if(state === 'err') btn.classList.add('err');
    else btn.classList.add('off');
    const labels = {ok:'Synchronisé',run:'Synchronisation en cours…',err:'Erreur de synchronisation',idle:'Non configuré'};
    btn.title = (labels[state] || 'Synchronisation GitHub') + (msg ? ' — ' + msg : '');
  }
  const box = document.getElementById('syncStatusBox');
  if(box){
    const cls = state === 'ok' ? 'text-success' : state === 'err' ? 'text-danger' : 'text-secondary';
    box.className = 'small mb-2 ' + cls;
    box.textContent = (msg || (state === 'ok' ? 'Synchronisé.' : state === 'err' ? 'Erreur.' : state === 'run' ? 'En cours…' : 'Non configuré.'));
  }
  if(toast || state === 'err'){ try { syncToast(state, msg); } catch(e){} }
}

function syncToast(state, msg){
  if(!msg) return;
  const host = document.getElementById('syncToastHost') || (()=>{ const d=document.createElement('div'); d.id='syncToastHost'; document.body.appendChild(d); return d; })();
  const el = document.createElement('div');
  el.className = 'sync-toast show';
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(()=>{ el.classList.remove('show'); setTimeout(()=>el.remove(), 250); }, 3200);
}

/* ---- Méta locale : date de la dernière VRAIE modification faite sur CET appareil ----
   updatedAt = 0 et pristine = true  => appareil neuf (données de démonstration) : il ne doit JAMAIS écraser GitHub. */
const LM_KEY = 'coproLocalMeta';
function lmGet(){ try { return JSON.parse(localStorage.getItem(LM_KEY) || '{}'); } catch(e){ return {}; } }
function lmSet(p){ localStorage.setItem(LM_KEY, JSON.stringify(Object.assign(lmGet(), p))); }
function ghDeviceId(){
  let d = localStorage.getItem('coproDeviceId');
  if(!d){ d = 'd' + Math.random().toString(36).slice(2, 8); localStorage.setItem('coproDeviceId', d); }
  return d;
}
/* Appelé par saveDB() : si les données ont vraiment changé, on note la date */
function syncTouch(){
  const h = ghHash(ghSnapshot());
  if(lmGet().hash !== h) lmSet({hash: h, updatedAt: Date.now(), pristine: false});
}

/* Date de la version distante : _sync.updatedAt, sinon (ancien format) date du dernier commit du fichier */
async function ghRemoteTime(parsed){
  if(parsed && parsed._sync && Number(parsed._sync.updatedAt) > 0) return Number(parsed._sync.updatedAt);
  try{
    const c = ghCfg();
    const url = 'https://api.github.com/repos/' + encodeURIComponent(c.owner) + '/' + encodeURIComponent(c.repo)
      + '/commits?per_page=1&sha=' + encodeURIComponent(ghBranch()) + '&path=' + encodeURIComponent(ghRemotePath());
    const list = await ghFetch(url);
    const d = list && list[0] && list[0].commit && (list[0].commit.committer || list[0].commit.author);
    return d && d.date ? (Date.parse(d.date) || 0) : 0;
  }catch(e){ return 0; }
}
async function ghReadRemote(meta){
  let text;
  if(meta.content && meta.encoding === 'base64') text = ghDecode(meta.content);
  else text = await ghApi(ghRemotePath() + '?ref=' + encodeURIComponent(ghBranch()), {raw: true}); // fichier > 1 Mo
  return JSON.parse(text);
}
function ghApplyRemote(parsed, meta, remoteTime){
  const data = Object.assign({}, parsed); delete data._sync;
  const restored = normalizeBackupData(data);
  db = restored;
  normalizeStoredExpenses();
  Object.keys(db).forEach(k => localStorage.setItem(k, JSON.stringify(db[k])));
  const h = ghHash(ghSnapshot());
  ghStateSet({hash: h, sha: meta.sha});
  lmSet({hash: h, updatedAt: remoteTime || 1, pristine: false});
  if(typeof setPage === 'function') setPage(currentPage);
  if(typeof updateNotificationCount === 'function') updateNotificationCount();
}

/* Appelé par saveDB() à chaque modification : synchro différée de 2 s (regroupe les modifications rapprochées) */
function syncSoon(){
  if(!ghReady()) return;
  if(!ghCfg().auto) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncTimer = null; ghSyncNow({}); }, 2000);
}

/* ===== SYNCHRO DANS LES DEUX SENS : la version la plus récente gagne =====
   - rien n'a changé sur GitHub          -> on envoie nos modifications (avec le bon sha)
   - GitHub a changé, nous pas            -> on RESTAURE la version GitHub
   - les deux ont changé                  -> la plus récente (date de modification) gagne
   - appareil neuf (données de démo)      -> restaure toujours GitHub, n'écrase jamais rien */
async function ghSyncNow(o){
  o = o || {};
  if(!ghReady()) return;
  if(o.background && document.querySelector('.modal.show')) return;   // pas de changement de données pendant qu'un formulaire est ouvert
  const cfg = ghCfg();
  const canPush = o.push !== undefined ? o.push : !!cfg.auto;
  const canPull = o.pull !== undefined ? o.pull : !!(cfg.auto || cfg.pull);
  if(!canPush && !canPull) return;
  if(syncBusy){ syncDirty = true; return; }
  syncBusy = true;
  syncDirty = false;
  try{
    syncPaint('run', 'Synchronisation…');
    const known = ghState();
    const hasBase = !!(known.hash && known.sha);
    const lm = lmGet();
    const localHash = ghHash(ghSnapshot());
    const localChanged = hasBase ? known.hash !== localHash : !lm.pristine;
    const stamp = () => 'Synchronisé à ' + new Date().toLocaleTimeString('fr-FR');

    const doPush = async (sha) => {
      let t = lmGet().updatedAt;
      if(!t){ t = Date.now(); lmSet({updatedAt: t}); }
      const h = ghHash(ghSnapshot());
      const content = ghEncode(JSON.stringify(Object.assign({}, db, {_sync: {updatedAt: t, device: ghDeviceId()}}), null, 2));
      let saved = null;
      for(let attempt = 1; ; attempt++){
        try{
          if(!sha){ const r = await ghGetRemote(); if(r && r.sha) sha = r.sha; }
          saved = await ghApi(ghRemotePath(), {
            method: 'PUT',
            headers: {'Content-Type':'application/json'},
            body: JSON.stringify(Object.assign({
              message: 'Auto-save CoproManager ' + new Date().toISOString(),
              content: content,
              branch: ghBranch()
            }, sha ? {sha: sha} : {}))
          });
          break;
        }catch(e){
          if((e.status === 409 || e.status === 422) && attempt < 4){   // sha absent ou périmé : on relit puis on renvoie
            sha = null;
            await new Promise(r => setTimeout(r, 400 * attempt));
            continue;
          }
          throw e;
        }
      }
      ghStateSet({hash: h, sha: (saved && saved.content && saved.content.sha) || null});
      lmSet({hash: h, updatedAt: t, pristine: false});
    };

    const remote = await ghGetRemote();

    if(!remote){                                   // rien sur GitHub encore
      if(localChanged && canPush){ await doPush(null); syncPaint('ok', stamp(), !!o.toast); }
      else syncPaint('ok', 'Rien à synchroniser', !!o.toast);
      return;
    }

    if(hasBase && remote.sha === known.sha){       // GitHub n'a pas bougé depuis notre dernière synchro
      if(!localChanged){ syncPaint('ok', 'Déjà à jour', !!o.toast); return; }
      if(!canPush){ syncPaint('ok', 'Modifications locales non envoyées (sauvegarde auto désactivée)', !!o.toast); return; }
      await doPush(remote.sha);
      syncPaint('ok', stamp(), !!o.toast);
      return;
    }

    // GitHub contient une autre version (envoyée par un autre appareil) ou aucune base commune : on choisit la plus récente
    const parsed = await ghReadRemote(remote);
    const remoteTime = await ghRemoteTime(parsed);
    let action;
    if(!localChanged) action = 'pull';
    else if(!canPull) action = 'push';
    else{
      const lt = lm.updatedAt || 0;
      if(lt > 0 && remoteTime > 0) action = lt > remoteTime ? 'push' : 'pull';
      else if(o.background){
        syncPaint('err', 'Données différentes sur GitHub : touchez le bouton de synchronisation pour choisir la version.');
        return;
      }else{
        action = confirm('Les données de cet appareil et celles de GitHub sont différentes (date exacte inconnue).\n\nOK = garder les données de CET appareil (écrase GitHub)\nAnnuler = restaurer la version GitHub sur cet appareil') ? 'push' : 'pull';
      }
    }

    if(action === 'pull'){
      if(!canPull){ syncPaint('ok', 'GitHub contient une version plus récente (restauration désactivée)', !!o.toast); return; }
      ghApplyRemote(parsed, remote, remoteTime);
      syncPaint('ok', 'Version plus récente restaurée depuis GitHub', true);
    }else{
      if(!canPush){ syncPaint('ok', 'Modifications locales non envoyées (sauvegarde auto désactivée)', !!o.toast); return; }
      await doPush(remote.sha);
      syncPaint('ok', stamp(), !!o.toast);
    }
  }catch(e){
    console.warn('Synchro GitHub échouée :', e.message);
    syncPaint('err', e.message);
  }finally{
    syncBusy = false;
    if(syncDirty){ syncDirty = false; syncSoon(); }
  }
}
const ghPushAuto = (force) => ghSyncNow({toast: !!force});   // compatibilité

/* Bouton « Restaurer depuis GitHub » (manuel, avec confirmation) */
async function ghPull(silent){
  if(!ghReady()){ if(!silent) showAlert('Configurez d’abord GitHub (token, dépôt, propriétaire).', 'error'); return false; }
  syncPaint('run', 'Récupération…');
  try{
    const meta = await ghGetRemote();
    if(!meta){
      syncPaint('idle', 'Aucune sauvegarde distante');
      if(!silent) showAlert('Aucune sauvegarde automatique trouvée sur GitHub.', 'error');
      return false;
    }
    const parsed = await ghReadRemote(meta);
    const data = Object.assign({}, parsed); delete data._sync;
    normalizeBackupData(data);   // validation avant de demander confirmation
    if(!silent && !confirm('Remplacer les données locales par la sauvegarde GitHub ?')){ syncPaint('ok', 'Annulé'); return false; }
    ghApplyRemote(parsed, meta, await ghRemoteTime(parsed));
    syncPaint('ok', 'Données restaurées depuis GitHub.', true);
    if(!silent) showAlert('Données restaurées depuis GitHub.');
    return true;
  }catch(e){
    syncPaint('err', e.message);
    if(!silent) showAlert('Restauration GitHub impossible : ' + e.message, 'error');
    return false;
  }
}

/* Bouton rond flottant (#syn) : synchronise tout de suite ; sinon ouvre la gestion GitHub */
function syncDialog(){
  if(!ghReady()){ openGithub(); return; }
  const c = ghCfg();
  if(c.auto || c.pull){ clearTimeout(syncTimer); syncTimer = null; ghSyncNow({toast: true}); }
  else openGithub();
}
window.syncDialog = syncDialog;   // l'app est dans une IIFE : sans ça, onclick="syncDialog()" du HTML ne trouve pas la fonction

/* Re-synchroniser quand l'app revient au premier plan, quand le réseau revient, et toutes les ~90 s si elle reste ouverte */
let lastResumeSync = 0;
function ghResume(minGap){
  if(!ghReady()) return;
  const c = ghCfg();
  if(!(c.auto || c.pull)) return;
  if(Date.now() - lastResumeSync < (minGap || 15000)) return;
  lastResumeSync = Date.now();
  ghSyncNow({background: true});
}
window.addEventListener('online', () => ghResume(1000));
window.addEventListener('focus', () => ghResume());
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState === 'hidden'){
    if(syncTimer){ clearTimeout(syncTimer); syncTimer = null; ghSyncNow({background: true}); }   // envoyer avant de quitter
  }else ghResume();
});
setInterval(() => { if(document.visibilityState === 'visible') ghResume(80000); }, 90000);

/* ================= FIN AUTO-SYNC ================= */

const loadDB = () => {
  const fresh = Object.keys(seed).every(k => localStorage.getItem(k) === null);   // appareil neuf : données de démonstration
  Object.keys(seed).forEach(k => { try { const v=localStorage.getItem(k); db[k]=v===null?structuredClone(seed[k]):JSON.parse(v); } catch { db[k]=structuredClone(seed[k]); } });
  normalizeStoredExpenses();
  if(!Array.isArray(db.fibreWifi))db.fibreWifi=[];
  if(!Array.isArray(db.fibreParticipants))db.fibreParticipants=[];
  saveDB(true);
  if(!localStorage.getItem(LM_KEY)) lmSet({hash: ghHash(ghSnapshot()), updatedAt: 0, pristine: fresh});
  else lmSet({hash: ghHash(ghSnapshot())});
};
function saveDB(silent){
  Object.keys(db).forEach(k=>localStorage.setItem(k,JSON.stringify(db[k])));
  if(silent===true)return;   // sauvegarde interne (chargement) : ce n'est pas une modification de l'utilisateur
  try{ syncTouch(); }catch(e){}
  try{ syncSoon(); }catch(e){}
}
function normalizeCategoryText(value){return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');}
function resolveExpenseCategory(value,description=''){
 const key=normalizeCategoryText(value);
 if(!key)return null;
 const found=db.expenseTypes.find(t=>normalizeCategoryText(t.id)===key||normalizeCategoryText(t.name)===key);
 if(found)return found;
 const aliases={
  electricite:['electricite','eclairage','lumiere','electricity'],
  nettoyage:['nettoyage','menage','cleaning'],
  entretien:['entretien','maintenance','reparation'],
  divers:['divers','autre','autres','frais divers','misc']
 };
 for(const [label,values] of Object.entries(aliases)){
  if(values.includes(key)){
   const byName=db.expenseTypes.find(t=>normalizeCategoryText(t.name)===label);
   if(byName)return byName;
  }
 }
 return null;
}
function categoryValueFromExpense(e){
 const candidates=[e.category,e.categoryId,e.category_id,e.categoryName,e.category_name,e.categorie,e.categorieId,e.typeDepense,e.expenseType,e.type,e.nomCategorie,e.categorieNom];
 for(const candidate of candidates){
  if(candidate===undefined||candidate===null||candidate==='')continue;
  if(typeof candidate==='object'){
   const nested=candidate.id??candidate.name??candidate.label??candidate.value;
   if(nested!==undefined&&nested!==null&&nested!=='')return String(nested);
  }else return String(candidate);
 }
 return '';
}
function ensureExpenseCategory(rawValue, preferredName=''){
 const raw=String(rawValue??'').trim();
 const name=String(preferredName??'').trim();
 let found=resolveExpenseCategory(raw)||resolveExpenseCategory(name);
 if(found)return found;
 const label=name||raw;
 if(!label)return null;
 let id=raw&&db.expenseTypes.some(t=>String(t.id)===raw)?raw:'cat_'+normalizeCategoryText(label).replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');
 if(!id||db.expenseTypes.some(t=>String(t.id)===id&&normalizeCategoryText(t.name)!==normalizeCategoryText(label)))id=uid('cat');
 found={id,name:label,color:'#a0a9b8',active:true};
 db.expenseTypes.push(found);
 return found;
}
function normalizeStoredExpenses(){
 if(!Array.isArray(db.expenseTypes)||!db.expenseTypes.length)db.expenseTypes=structuredClone(DEFAULT_TYPES);
 if(!Array.isArray(db.expenses))db.expenses=[];
 db.expenses.forEach(e=>{
  const raw=categoryValueFromExpense(e);
  const category=ensureExpenseCategory(raw,e.categoryName??e.category_name??e.categorieNom??e.nomCategorie??'');
  if(category){e.category=category.id;e.categoryName=category.name;}
  else {e.category='';e.categoryName='Non catégorisée';}
 });
}
function normalizeBackupData(source){
 if(!source||typeof source!=='object'||Array.isArray(source))throw Error('Le fichier JSON ne contient pas un objet de sauvegarde valide.');
 const required=['buildingInfo','financialSettings','owners','contributions','expenses'];
 const missing=required.filter(k=>source[k]===undefined);
 if(missing.length)throw Error('Sauvegarde incomplète : '+missing.join(', '));
 if(!Array.isArray(source.owners)||!Array.isArray(source.contributions)||!Array.isArray(source.expenses))throw Error('Les listes de données du fichier JSON sont invalides.');
 const restored=structuredClone(source);
 if(!Array.isArray(restored.fibreWifi))restored.fibreWifi=[];
 if(!Array.isArray(restored.fibreParticipants))restored.fibreParticipants=[];
 restored.expenseTypes=Array.isArray(restored.expenseTypes)?restored.expenseTypes.map((t,i)=>({id:String(t.id??('type_'+i)),name:String(t.name??t.label??t.id??'Catégorie'),color:t.color||'#a0a9b8',active:t.active!==false})):structuredClone(DEFAULT_TYPES);
 const previousDb=db;
 db={...previousDb,expenseTypes:restored.expenseTypes,expenses:[]};
 restored.expenses=restored.expenses.map(e=>{
  const raw=categoryValueFromExpense(e);
  const preferred=e.categoryName??e.category_name??e.categorieNom??e.nomCategorie??e.categoryLabel??'';
  const category=ensureExpenseCategory(raw,preferred);
  if(category)return {...e,category:category.id,categoryName:category.name};
  return {...e,category:'',categoryName:'Non catégorisée'};
 });
 restored.expenseTypes=db.expenseTypes;
 db=previousDb;
 return restored;
}
function uid(prefix='id'){return prefix+'_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,7);}
function formatCurrency(value){return new Intl.NumberFormat('fr-FR',{style:'currency',currency:db.financialSettings.currency||'MAD',maximumFractionDigits:2}).format(Number(value)||0);}
function formatDate(value){if(!value)return '—';const d=new Date(value+'T00:00:00');return isNaN(d)?value:d.toLocaleDateString('fr-FR');}
function escapeHTML(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function showAlert(message,type='success'){const el=document.createElement('div');el.className=`alert alert-${type==='error'?'danger':type} alert-dismissible fade show`;el.innerHTML=`${escapeHTML(message)}<button type="button" class="btn-close" data-bs-dismiss="alert"></button>`;$('alertArea').append(el);setTimeout(()=>el.remove(),4500);}
function ownerName(id){return db.owners.find(o=>o.id===id)?.name||'Copropriétaire supprimé';}
function typeName(id,fallback=''){
 const value=(id&&typeof id==='object')?(id.id??id.name??''):id;
 const t=resolveExpenseCategory(value)||resolveExpenseCategory(fallback);
 if(t)return t.name;
 const key=normalizeCategoryText(fallback||value);
 const known={electricity:'Électricité',electricite:'Électricité',cleaning:'Nettoyage',nettoyage:'Nettoyage',menage:'Nettoyage',maintenance:'Entretien',entretien:'Entretien',misc:'Divers',divers:'Divers',other:'Divers',others:'Divers',autre:'Divers',autres:'Divers'};
 return known[key]||String(fallback||value||'Non catégorisée');
}
function statusBadge(s){const map={pending:['En attente','pending'],paid:['Payée','paid'],overdue:['En retard','overdue']};const v=map[s]||map.pending;return `<span class="status-badge status-${v[1]}">${v[0]}</span>`;}
function sum(arr,key){return arr.reduce((a,x)=>a+(Number(x[key])||0),0);}
function monthExpenses(m){return db.expenses.filter(e=>e.date?.slice(0,7)===m);}
function monthContributions(m){return db.contributions.filter(c=>c.month===m&&c.status==='paid');}
function getNotifications(){
  const due=db.contributions.filter(c=>c.status!=='paid');
  const late=due.filter(c=>c.status==='overdue'||(Number(c.month?.slice(0,4))<currentYear||(c.month?.slice(0,4)==currentYear&&Number(c.month?.slice(5,7))<today.getMonth()+1)));
  return [
    ...late.map(c=>({title:'Cotisation en retard',message:`${ownerName(c.ownerId)} — ${c.ref} (${c.month})`,date:c.createdAt||c.month})),
    ...due.filter(c=>!late.includes(c)).map(c=>({title:'Cotisation en attente',message:`${ownerName(c.ownerId)} — ${c.ref}`,date:c.createdAt||c.month}))
  ];
}
function timeAgo(date){if(!date)return 'Date inconnue';const d=new Date(date+'T00:00:00');const days=Math.max(0,Math.floor((today-d)/86400000));if(days===0)return "Aujourd’hui";if(days===1)return 'Il y a 1 jour';return `Il y a ${days} jours`;}
function setPage(page){currentPage=page;document.querySelectorAll('#mainNav .nav-link').forEach(a=>a.classList.toggle('active',a.dataset.page===page));const names={dashboard:'Tableau de bord',owners:'Copropriétaires',contributions:'Cotisations',expenses:'Dépenses',fibre:'Fibre Wi-Fi',reports:'Rapports',settings:'Paramètres'};$('pageTitle').textContent=names[page];renderPage();$('sidebar').classList.remove('open');syncBottomNav(page);}
function syncBottomNav(page){document.querySelectorAll('#bottomNav a[data-page], #moreSheet a[data-page]').forEach(a=>a.classList.toggle('active',a.dataset.page===page));const more=$('moreBtn');if(more)more.classList.toggle('active',['fibre','reports','settings'].includes(page));closeMore();}
function closeMore(){$('moreSheet')?.classList.remove('show');$('moreBackdrop')?.classList.remove('show');}
function toggleMore(){const o=!$('moreSheet').classList.contains('show');$('moreSheet').classList.toggle('show',o);$('moreBackdrop').classList.toggle('show',o);}
function pageHeader(title,desc,actions=''){return `<div class="page-heading"><div><h2>${title}</h2><p>${desc}</p></div><div class="toolbar">${actions}</div></div>`;}
function renderPage(){charts.forEach(c=>c.destroy());charts=[];const f={dashboard:renderDashboard,owners:renderOwners,contributions:renderContributions,expenses:renderExpenses,fibre:renderFibre,reports:renderReports,settings:renderSettings};$('pageContent').innerHTML=f[currentPage]();bindPageEvents();}
function statCard(label,value,foot,icon,cls){return `<div class="col-6 col-xl-3"><div class="stat-card"><span class="stat-icon ${cls}"><i class="${icon}"></i></span><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-foot">${foot}</div></div></div>`;}
function renderDashboard(){
 const paid=monthContributions(monthNow),exp=monthExpenses(monthNow),balance=sum(db.contributions.filter(c=>c.status==='paid'),'amount')-sum(db.expenses,'amount'),pending=db.contributions.filter(c=>c.status!=='paid').slice(0,5),recent=[...db.expenses].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
 return `${pageHeader('Vue d’ensemble','Situation financière de votre résidence.',`<button class="btn btn-soft" data-action="export-json"><i class="fa-solid fa-download me-1"></i> Sauvegarde</button><button class="btn btn-primary-gradient" data-action="add-contribution"><i class="fa-solid fa-plus me-1"></i> Ajouter une cotisation</button>`)}
 <div class="row g-3 mb-4">${statCard('Copropriétaires',db.owners.length,'Lots enregistrés','fa-solid fa-users','ic-blue')}${statCard('Cotisations du mois',formatCurrency(sum(paid,'amount')),`${paid.length} paiement(s) reçu(s)`,'fa-solid fa-wallet','ic-green')}${statCard('Dépenses du mois',formatCurrency(sum(exp,'amount')),`${exp.length} dépense(s) enregistrée(s)`,'fa-solid fa-receipt','ic-orange')}${statCard('Solde global',formatCurrency(balance),'Depuis le début du suivi','fa-solid fa-scale-balanced','ic-purple')}</div>
 <div class="row g-3"><div class="col-xl-7"><div class="panel h-100"><div class="panel-head"><div><h3 class="panel-title">Cotisations à suivre</h3><div class="panel-subtitle">Paiements en attente ou en retard</div></div><button class="btn btn-soft" data-goto="contributions">Tout voir</button></div>${pending.length?`<div class="table-responsive"><table class="table"><thead><tr><th>Copropriétaire</th><th>Mois</th><th>Montant</th><th>Statut</th></tr></thead><tbody>${pending.map(c=>`<tr><td class="person-cell">${escapeHTML(ownerName(c.ownerId))}<div class="sub-cell">${escapeHTML(c.ref)}</div></td><td>${escapeHTML(c.month)}</td><td class="fw-bold">${formatCurrency(c.amount)}</td><td>${statusBadge(c.status)}</td></tr>`).join('')}</tbody></table></div>`:empty('Aucune cotisation en attente')}</div></div>
 <div class="col-xl-5"><div class="panel h-100"><div class="panel-head"><div><h3 class="panel-title">Dépenses récentes</h3><div class="panel-subtitle">Dernières sorties enregistrées</div></div><button class="btn btn-soft" data-goto="expenses">Tout voir</button></div>${recent.length?`<div>${recent.map(e=>`<div class="d-flex align-items-center py-2 border-bottom" style="border-color:#f1f3f7!important"><span class="stat-icon ic-orange position-static me-3" style="width:34px;height:34px"><i class="fa-solid fa-receipt"></i></span><div class="flex-grow-1"><div class="person-cell">${escapeHTML(e.description)}</div><div class="sub-cell">${escapeHTML(typeName(e.category,e.categoryName))} · ${formatDate(e.date)}</div></div><strong>${formatCurrency(e.amount)}</strong></div>`).join('')}</div>`:empty('Aucune dépense')}</div></div></div>`;
}
function empty(msg){return `<div class="empty-state"><i class="fa-regular fa-folder-open"></i>${msg}</div>`;}
function renderOwners(){
 return `${pageHeader('Copropriétaires','Gérez les lots, les coordonnées et les appels de fonds.',`<div class="search-box"><i class="fa-solid fa-search"></i><input id="ownerSearch" class="form-control" placeholder="Rechercher..."></div><select id="pdfYear" class="form-select" style="width:auto"><option value="${currentYear-1}">${currentYear-1}</option><option value="${currentYear}" selected>${currentYear}</option><option value="${currentYear+1}">${currentYear+1}</option></select><select id="pdfMode" class="form-select" style="width:auto"><option value="blank">PDF vierge</option><option value="filled">PDF avec cotisations payées</option></select><button class="btn btn-light" data-action="owners-pdf"><i class="fa-solid fa-file-pdf me-1"></i> PDF pointage</button><button class="btn btn-light" data-action="import-open"><i class="fa-solid fa-file-import me-1"></i> Importer</button><button class="btn btn-primary-gradient" data-action="add-owner"><i class="fa-solid fa-plus me-1"></i> Ajouter</button>`)}
 <div class="panel"><div class="panel-head"><div><h3 class="panel-title">Répertoire des copropriétaires</h3><div class="panel-subtitle">${db.owners.length} fiche(s) enregistrée(s)</div></div><button class="btn btn-soft" data-action="template" data-type="owners"><i class="fa-solid fa-file-excel me-1"></i> Modèle</button></div><div id="ownersTable">${ownersTable(db.owners)}</div></div>`;
}
function ownersTable(rows){return rows.length?`<div class="table-responsive"><table class="table"><thead><tr><th>Nom</th><th>Appartement</th><th>Téléphone</th><th>Cotisation mensuelle</th><th class="text-end">Actions</th></tr></thead><tbody>${rows.map(o=>`<tr><td class="person-cell">${escapeHTML(o.name)}</td><td><span class="badge text-bg-light">${escapeHTML(o.apartment)}</span></td><td>${escapeHTML(o.phone||'—')}</td><td class="fw-bold">${formatCurrency(o.fee)}</td><td class="text-end"><button class="action-btn" data-action="edit-owner" data-id="${o.id}" title="Modifier"><i class="fa-solid fa-pen"></i></button><button class="action-btn text-danger" data-action="delete-owner" data-id="${o.id}" title="Supprimer"><i class="fa-solid fa-trash"></i></button></td></tr>`).join('')}</tbody></table></div>`:empty('Aucun copropriétaire trouvé');}
function renderContributions(){
 const rows=filteredContributions();
 return `${pageHeader('Cotisations','Suivez les appels de fonds et les règlements mensuels.',`<button class="btn btn-light" data-action="import-open"><i class="fa-solid fa-file-import me-1"></i> Importer</button><button class="btn btn-light" data-action="template" data-type="contributions">Modèle</button><button class="btn btn-danger-soft" data-action="delete-all-contributions">Supprimer toutes</button><button class="btn btn-primary-gradient" data-action="add-contribution"><i class="fa-solid fa-plus me-1"></i> Ajouter</button>`)}
 <div class="generation-card mb-3 d-flex flex-wrap align-items-center justify-content-between gap-3"><div><div class="fw-bold"><i class="fa-solid fa-wand-magic-sparkles me-2"></i>Génération mensuelle automatique</div><div class="small opacity-75 mt-1">Créer les cotisations du mois pour tous les copropriétaires non encore facturés.</div></div><button class="btn" data-action="generate-month"><i class="fa-solid fa-calendar-plus me-1"></i> Générer ${monthNow}</button></div>
 <div class="panel"><div class="panel-head flex-wrap"><div><h3 class="panel-title">Registre des cotisations</h3><div class="panel-subtitle">${rows.length} résultat(s)</div></div><div class="tab-pills">${[['all','Toutes'],['pending','En attente'],['paid','Payées'],['overdue','En retard']].map(([v,t])=>`<button class="${contributionFilter===v?'active':''}" data-filter="${v}">${t}</button>`).join('')}</div></div><div class="table-responsive"><table class="table"><thead><tr><th>Référence</th><th>Copropriétaire</th><th>Mois</th><th>Montant</th><th>Statut</th><th>Date paiement</th><th class="text-end">Actions</th></tr></thead><tbody>${rows.map(c=>`<tr><td class="fw-bold">${escapeHTML(c.ref)}</td><td class="person-cell">${escapeHTML(ownerName(c.ownerId))}</td><td>${escapeHTML(c.month)}</td><td class="fw-bold">${formatCurrency(c.amount)}</td><td>${statusBadge(c.status)}</td><td>${formatDate(c.paidDate)}</td><td class="text-end">${c.status!=='paid'?`<button class="action-btn text-success" data-action="mark-paid" data-id="${c.id}" title="Valider (Payée)"><i class="fa-solid fa-check"></i></button>`:`<button class="action-btn text-warning" data-action="unmark-paid" data-id="${c.id}" title="Annuler le paiement"><i class="fa-solid fa-rotate-left"></i></button>`}<button class="action-btn" data-action="edit-contribution" data-id="${c.id}"><i class="fa-solid fa-pen"></i></button><button class="action-btn text-danger" data-action="delete-contribution" data-id="${c.id}"><i class="fa-solid fa-trash"></i></button></td></tr>`).join('')||`<tr><td colspan="7">${empty('Aucune cotisation pour ce filtre')}</td></tr>`}</tbody></table></div></div>`;
}
function filteredContributions(){return db.contributions.filter(c=>contributionFilter==='all'||c.status===contributionFilter).sort((a,b)=>b.month.localeCompare(a.month));}
function renderExpenses(){
 const month=monthExpenses(monthNow);
 return `${pageHeader('Dépenses','Enregistrez et contrôlez les charges de la résidence.',`<div class="search-box"><i class="fa-solid fa-search"></i><input id="expenseSearch" class="form-control" placeholder="Rechercher..."></div><button class="btn btn-light" data-action="import-open">Importer</button><button class="btn btn-light" data-action="template" data-type="expenses">Modèle</button><button class="btn btn-primary-gradient" data-action="add-expense"><i class="fa-solid fa-plus me-1"></i> Ajouter</button>`)}
 <div class="row g-3 mb-3">${db.expenseTypes.filter(t=>t.active).map(t=>`<div class="col-6 col-xl-3"><div class="type-stat"><div class="type-name"><span class="type-dot" style="background:${t.color}"></span>${escapeHTML(t.name)}</div><div class="type-value">${formatCurrency(sum(month.filter(e=>e.category===t.id),'amount'))}</div><div class="stat-foot">Ce mois-ci</div></div></div>`).join('')}</div>
 <div class="panel"><div class="panel-head"><div><h3 class="panel-title">Journal des dépenses</h3><div class="panel-subtitle">Tri chronologique — plus récentes en premier</div></div><span class="badge text-bg-light">${db.expenses.length} dépense(s)</span></div><div id="expensesTable">${expensesTable([...db.expenses].sort((a,b)=>b.date.localeCompare(a.date)))}</div></div>`;
}
function expensesTable(rows){return rows.length?`<div class="table-responsive"><table class="table"><thead><tr><th>Date</th><th>Description</th><th>Catégorie</th><th>Note / fournisseur</th><th>Montant</th><th class="text-end">Actions</th></tr></thead><tbody>${rows.map(e=>`<tr><td>${formatDate(e.date)}</td><td class="person-cell">${escapeHTML(e.description)}</td><td>${escapeHTML(typeName(e.category,e.categoryName))}</td><td>${escapeHTML(e.note||'—')}</td><td class="fw-bold">${formatCurrency(e.amount)}</td><td class="text-end"><button class="action-btn" data-action="edit-expense" data-id="${e.id}"><i class="fa-solid fa-pen"></i></button><button class="action-btn text-danger" data-action="delete-expense" data-id="${e.id}"><i class="fa-solid fa-trash"></i></button></td></tr>`).join('')}</tbody></table></div>`:empty('Aucune dépense enregistrée');}
function renderReports(){
 const income=sum(db.contributions.filter(c=>c.status==='paid'),'amount'),out=sum(db.expenses,'amount'),balance=income-out;
 const top=[...db.expenses].sort((a,b)=>b.amount-a.amount).slice(0,5);
 return `${pageHeader('Rapports financiers','Analysez les recettes, les charges et la situation de trésorerie.',`<div class="d-flex flex-wrap gap-2"><select id="exportYear" class="form-select" style="width:auto"><option value="current">Année courante</option><option value="previous">Année précédente</option><option value="all">Toutes les années</option></select><button class="btn btn-primary-gradient" data-action="export-contributions"><i class="fa-solid fa-file-excel me-1"></i> Exporter cotisations</button><select id="expenseExportType" class="form-select" style="width:auto"><option value="detailed">Dépenses détaillées</option><option value="category">Dépenses par catégorie</option></select><button class="btn btn-light" data-action="export-expenses"><i class="fa-solid fa-file-excel me-1"></i> Exporter dépenses</button></div>`)}
 <div class="finance-banner mb-3"><div class="eyebrow">SITUATION FINANCIÈRE CUMULÉE</div><div class="row align-items-end"><div class="col-md-4"><div class="small opacity-75">Solde global</div><div class="finance-number">${formatCurrency(balance)}</div></div><div class="col-md-4 mt-3 mt-md-0"><div class="small opacity-75">Cotisations encaissées</div><div class="fs-4 fw-bold">${formatCurrency(income)}</div></div><div class="col-md-4 mt-3 mt-md-0"><div class="small opacity-75">Dépenses enregistrées</div><div class="fs-4 fw-bold">${formatCurrency(out)}</div></div></div></div>
 <div class="row g-3 mb-3"><div class="col-xl-7"><div class="panel"><div class="panel-head"><div><h3 class="panel-title">Revenus vs dépenses</h3><div class="panel-subtitle">Évolution des six derniers mois</div></div></div><div class="chart-wrap"><canvas id="incomeExpenseChart"></canvas></div></div></div><div class="col-xl-5"><div class="panel"><div class="panel-head"><div><h3 class="panel-title">Répartition des dépenses</h3><div class="panel-subtitle">Par catégorie, toutes périodes</div></div></div><div class="chart-wrap"><canvas id="expenseDonut"></canvas></div></div></div><div class="col-xl-6"><div class="panel"><div class="panel-head"><div><h3 class="panel-title">État des cotisations</h3><div class="panel-subtitle">Nombre de cotisations par statut</div></div></div><div class="chart-wrap"><canvas id="contributionChart"></canvas></div></div></div><div class="col-xl-6"><div class="panel"><div class="panel-head"><div><h3 class="panel-title">Top 5 des dépenses</h3><div class="panel-subtitle">Les montants les plus élevés</div></div></div>${top.length?top.map((e,i)=>`<div class="d-flex align-items-center py-3 border-bottom" style="border-color:#f1f3f7!important"><span class="top-five-num">${i+1}</span><div class="flex-grow-1"><div class="person-cell">${escapeHTML(e.description)}</div><div class="sub-cell">${escapeHTML(typeName(e.category,e.categoryName))} · ${formatDate(e.date)}</div></div><strong>${formatCurrency(e.amount)}</strong></div>`).join(''):empty('Aucune dépense')}</div></div></div>`;
}

function ensureFibreMonth(month){
  if(!Array.isArray(db.fibreWifi))db.fibreWifi=[];
  if(!Array.isArray(db.fibreParticipants))db.fibreParticipants=[];
  db.fibreParticipants.forEach(p=>{
    if(!db.fibreWifi.some(x=>x.participantId===p.id&&x.month===month))
      db.fibreWifi.push({id:uid('fw'),participantId:p.id,name:p.name,apartment:p.apartment,amount:Number(p.amount)||0,month,status:'pending',paidDate:''});
  });
}

function renderFibre(){
  ensureFibreMonth(monthNow);
  
  const currentRows = db.fibreWifi.filter(x=>x.month===monthNow).sort((a,b)=>a.apartment.localeCompare(b.apartment));
  const paid = currentRows.filter(x=>x.status==='paid'), pending = currentRows.filter(x=>x.status!=='paid');

  const allMonths = [...new Set([monthNow, ...db.fibreWifi.map(x => x.month)])].sort((a,b)=>b.localeCompare(a));
  const allYears = [...new Set(allMonths.map(m => m.slice(0,4)))].sort((a,b)=>b.localeCompare(a));
  
  const archiveYear = $('fibreArchiveYear')?.value || allYears[0] || monthNow.slice(0,4);
  const monthsOfYear = allMonths.filter(m => m.startsWith(archiveYear)).map(m => m.slice(5,7));
  const archiveMonthShort = $('fibreArchiveMonth')?.value || monthsOfYear[0] || monthNow.slice(5,7);
  const archiveMonth = `${archiveYear}-${archiveMonthShort}`;
  
  const archiveRows = db.fibreWifi.filter(x => x.month === archiveMonth).sort((a,b)=>a.apartment.localeCompare(b.apartment));
  const monthNamesShort = { '01':'Janvier','02':'Février','03':'Mars','04':'Avril','05':'Mai','06':'Juin','07':'Juillet','08':'Août','09':'Septembre','10':'Octobre','11':'Novembre','12':'Décembre' };

  return `${pageHeader('Fibre Wi-Fi','Les participants sont enregistrés une seule fois. Le suivi des paiements est renouvelé chaque mois.',`<button class="btn btn-light" data-action="fibre-template"><i class="fa-solid fa-file-excel me-1"></i> Modèle Excel</button><button class="btn btn-light" data-action="fibre-import"><i class="fa-solid fa-file-import me-1"></i> Importer Excel</button><button class="btn btn-soft" data-action="fibre-export"><i class="fa-solid fa-file-export me-1"></i> Exporter le mois</button><button class="btn btn-primary-gradient" data-action="fibre-add"><i class="fa-solid fa-user-plus me-1"></i> Ajouter participant</button>`)}

<div class="row g-2 g-md-3 mb-3">
  <div class="col-4">
    <div class="card border-0 shadow-sm h-100 p-2 p-md-3" style="border-radius: 12px;">
      <div class="d-flex flex-column h-100 justify-content-between">
        <div class="d-flex justify-content-between align-items-start mb-2">
          <span class="text-muted fw-semibold" style="font-size: 11px; line-height: 1.2;">Encaissé ce mois</span>
          <div class="d-flex align-items-center justify-content-center" style="background: #e6f7ee; color: #10b981; width: 28px; height: 28px; border-radius: 8px; flex-shrink: 0;">
            <i class="fa-solid fa-circle-check" style="font-size: 14px;"></i>
          </div>
        </div>
        <div>
          <div class="fw-bold mb-1" style="font-size: 15px; color: #0f172a; white-space: nowrap;">${formatCurrency(sum(paid,'amount'))}</div>
          <div class="text-muted" style="font-size: 10px;">${paid.length} paiement(s)</div>
        </div>
      </div>
    </div>
  </div>
  <div class="col-4">
    <div class="card border-0 shadow-sm h-100 p-2 p-md-3" style="border-radius: 12px;">
      <div class="d-flex flex-column h-100 justify-content-between">
        <div class="d-flex justify-content-between align-items-start mb-2">
          <span class="text-muted fw-semibold" style="font-size: 11px; line-height: 1.2;">À récupérer</span>
          <div class="d-flex align-items-center justify-content-center" style="background: #fef3c7; color: #f59e0b; width: 28px; height: 28px; border-radius: 8px; flex-shrink: 0;">
            <i class="fa-solid fa-clock" style="font-size: 14px;"></i>
          </div>
        </div>
        <div>
          <div class="fw-bold mb-1" style="font-size: 15px; color: #0f172a; white-space: nowrap;">${formatCurrency(sum(pending,'amount'))}</div>
          <div class="text-muted" style="font-size: 10px;">${pending.length} en attente</div>
        </div>
      </div>
    </div>
  </div>
  <div class="col-4">
    <div class="card border-0 shadow-sm h-100 p-2 p-md-3" style="border-radius: 12px;">
      <div class="d-flex flex-column h-100 justify-content-between">
        <div class="d-flex justify-content-between align-items-start mb-2">
          <span class="text-muted fw-semibold" style="font-size: 11px; line-height: 1.2;">Participants</span>
          <div class="d-flex align-items-center justify-content-center" style="background: #e0e7ff; color: #3b82f6; width: 28px; height: 28px; border-radius: 8px; flex-shrink: 0;">
            <i class="fa-solid fa-users" style="font-size: 14px;"></i>
          </div>
        </div>
        <div>
          <div class="fw-bold mb-1" style="font-size: 15px; color: #0f172a;">${db.fibreParticipants.length}</div>
          <div class="text-muted" style="font-size: 10px;">Inscrits 1 fois</div>
        </div>
      </div>
    </div>
  </div>
</div>

  <div class="panel mb-3">
    <div class="panel-head flex-wrap">
      <div><h3 class="panel-title">Suivi du mois actuel — ${escapeHTML(monthNow)}</h3><div class="panel-subtitle">Modifiez le statut sans toucher aux mois précédents.</div></div>
      <button class="btn btn-soft btn-sm" data-action="fibre-generate">Actualiser les échéances du mois</button>
    </div>
    <div class="table-responsive">
      <table class="table">
        <thead><tr><th>Participant</th><th>Appartement</th><th>Montant</th><th>Statut du mois</th><th>Date paiement</th><th class="text-end">Actions</th></tr></thead>
        <tbody>
          ${currentRows.map(x=>`<tr>
            <td class="person-cell">${escapeHTML(x.name)}</td>
            <td>${escapeHTML(x.apartment)}</td>
            <td class="fw-bold">${formatCurrency(x.amount)}</td>
            <td>${statusBadge(x.status)}</td>
            <td>${formatDate(x.paidDate)}</td>
            <td class="text-end">
              <button class="btn btn-sm ${x.status==='paid'?'btn-light':'btn-success'} me-1" data-action="fibre-toggle" data-id="${x.id}">${x.status==='paid'?'Annuler paiement':'Marquer payé'}</button>
              <button class="btn btn-sm btn-danger-soft" data-action="fibre-delete-participant" data-id="${x.participantId || x.ownerId || x.id}" title="Supprimer le participant"><i class="fa-solid fa-trash"></i></button>
            </td>
          </tr>`).join('')||`<tr><td colspan="6">${empty('Ajoutez des participants pour commencer.')}</td></tr>`}
        </tbody>
      </table>
    </div>
  </div>

  <div class="panel">
    <div class="panel-head flex-wrap">
      <div><h3 class="panel-title">Archives des paiements</h3><div class="panel-subtitle">Consultez les paiements conservés par mois et année.</div></div>
      <div class="d-flex gap-2 align-items-center">
        <label class="small fw-semibold">Année</label>
        <select id="fibreArchiveYear" class="form-select form-select-sm" style="width:100px">
          ${allYears.map(y => `<option value="${y}" ${y===archiveYear?'selected':''}>${y}</option>`).join('')}
        </select>
        <label class="small fw-semibold">Mois</label>
        <select id="fibreArchiveMonth" class="form-select form-select-sm" style="width:130px">
          ${monthsOfYear.map(m => `<option value="${m}" ${m===archiveMonthShort?'selected':''}>${monthNamesShort[m] || m}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="table-responsive">
      <table class="table">
        <thead><tr><th>Participant</th><th>Appartement</th><th>Mois</th><th>Montant</th><th>Statut</th><th>Date paiement</th><th class="text-end">Actions</th></tr></thead>
        <tbody>
          ${archiveRows.map(x=>`<tr>
            <td class="person-cell">${escapeHTML(x.name)}</td>
            <td>${escapeHTML(x.apartment)}</td>
            <td>${escapeHTML(x.month)}</td>
            <td class="fw-bold">${formatCurrency(x.amount)}</td>
            <td>${statusBadge(x.status)}</td>
            <td>${formatDate(x.paidDate)}</td>
            <td class="text-end">
              <button class="btn btn-sm btn-danger-soft" data-action="fibre-delete-participant" data-id="${x.participantId || x.ownerId || x.id}" title="Supprimer le participant"><i class="fa-solid fa-trash"></i></button>
            </td>
          </tr>`).join('')||`<tr><td colspan="7">${empty('Aucune archive pour ce mois.')}</td></tr>`}
        </tbody>
      </table>
    </div>
  </div>`;
}

function openFibre(item=null){
  $('fibreForm').reset();$('fibreId').value=item?.id||'';
  $('fibreOwner').innerHTML = db.owners.map(o =>
    `<option value="${o.id}" ${item?.ownerId===o.id?'selected':''}>${escapeHTML(o.name)} — ${escapeHTML(o.apartment)}</option>`
  ).join('');
  $('fibreAmount').value=item?.amount??100;
  openModal('fibreModal');
}
$('fibreForm').onsubmit=e=>{
  e.preventDefault();
  const id=$('fibreId').value;
  const ownerId=$('fibreOwner').value;
  const owner=db.owners.find(o=>o.id===ownerId);
  if(!owner){showAlert('Sélectionnez un copropriétaire.','error');return;}
  const obj={
    id:id||uid('fp'),
    ownerId: owner.id,
    name: owner.name,
    apartment: owner.apartment,
    amount: Number($('fibreAmount').value)
  };
  if(!Number.isFinite(obj.amount)||obj.amount<0){showAlert('Montant invalide.','error');return;}
  if(id){
    const p=db.fibreParticipants.find(x=>x.id===id);
    if(p)Object.assign(p,obj);
    db.fibreWifi.filter(x=>x.participantId===id).forEach(x=>{
      x.name=obj.name;x.apartment=obj.apartment;x.amount=obj.amount;
    });
  } else {
    if(db.fibreParticipants.some(p=>p.ownerId===owner.id)){
      showAlert('Ce copropriétaire est déjà participant.','error');return;
    }
    db.fibreParticipants.push(obj);
  }
  ensureFibreMonth(monthNow);
  saveDB();
  bootstrap.Modal.getInstance($('fibreModal')).hide();
  renderPage();
  showAlert('Participant enregistré.');
};
function exportFibreExcel(year){
  const archiveYear = $('fibreArchiveYear')?.value || monthNow.slice(0,4);
  const archiveMonthShort = $('fibreArchiveMonth')?.value || monthNow.slice(5,7);
  const selectedMonth = `${archiveYear}-${archiveMonthShort}`;
  const rows=db.fibreWifi.filter(x=>x.month===selectedMonth).sort((a,b)=>a.month.localeCompare(b.month)||a.apartment.localeCompare(b.apartment));
  const data=[['Nom du voisin','Appartement','Mois','Montant (MAD)','Statut','Date de paiement'],...rows.map(x=>[x.name,x.apartment,x.month,x.amount,x.status==='paid'?'Payé':'En attente',x.paidDate||''])];
  const ws=XLSX.utils.aoa_to_sheet(data);ws['!cols']=[{wch:28},{wch:16},{wch:14},{wch:18},{wch:16},{wch:20}];
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Fibre Wi-Fi');XLSX.writeFile(wb,`CoproManager-Fibre-WiFi-${selectedMonth}.xlsx`);
}
function templateFibre(){const ws=XLSX.utils.aoa_to_sheet([['nom','appartement','mois','montant','statut','date paiement'],['Exemple voisin','A1',monthNow,100,'En attente','']]);const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Fibre Wi-Fi');XLSX.writeFile(wb,'modele-fibre-wifi.xlsx');}

function importFibreFile(){
  const input=document.createElement('input');
  input.type='file';input.accept='.xlsx,.xls,.csv';
  input.onchange=async()=>{
    try{
      const file=input.files?.[0];if(!file)return;
      const wb=XLSX.read(await file.arrayBuffer(),{type:'array',cellDates:true});
      const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{defval:''});
      if(!rows.length)throw Error('Le fichier est vide.');
      
      const norm = o => Object.fromEntries(Object.entries(o).map(([k,v]) => [
        String(k).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,''),
        v
      ]));

      const cleanDate = (val) => {
        if (!val) return '';
        if (val instanceof Date) {
          const y = val.getFullYear();
          const m = String(val.getMonth() + 1).padStart(2, '0');
          const d = String(val.getDate()).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
        if (typeof val === 'number') {
          const d = XLSX.SSF.parse_date_code(val);
          if (d) return `${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;
        }
        const s = String(val).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
        const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
        return '';
      };

      const parsed=rows.map(raw=>{
        const v=norm(raw);
        const get=(...keys)=>{for(const k of keys)if(v[k]!==undefined&&v[k]!=='')return v[k];return '';};
        
        const rawStatus = String(get('statut','status')).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
        const status = ['paye','payee','payer','paid','regle','reglee'].includes(rawStatus) ? 'paid' : 'pending';
        
        const cleanPaidDate = cleanDate(get('date paiement','date de paiement','paiddate'));

        return {
          name:String(get('nom','voisin','name')).trim(),
          apartment:String(get('appartement','lot','apartment')).trim(),
          amount:Number(String(get('montant','amount')).replace(',','.')),
          month:String(get('mois','month')).slice(0,7),
          status: status,
          paidDate: cleanPaidDate
        };
      });

      const invalid=parsed.find(x=>!x.name||!x.apartment||!/^\d{4}-\d{2}$/.test(x.month)||!Number.isFinite(x.amount)||x.amount<0);
      if(invalid)throw Error('Une ligne contient un nom, appartement, mois ou montant invalide.');

      parsed.forEach(p=>{
        let participant = db.fibreParticipants.find(x =>
          x.apartment.toLowerCase() === p.apartment.toLowerCase()
        );
        if(!participant){
          const owner = db.owners.find(o => o.apartment.toLowerCase() === p.apartment.toLowerCase());
          participant = { id: uid('fp'), ownerId: owner?.id||'', name: p.name, apartment: p.apartment, amount: p.amount };
          db.fibreParticipants.push(participant);
        } else {
          participant.name = p.name;
          participant.amount = p.amount;
        }

        const exists = db.fibreWifi.find(x =>
          x.participantId === participant.id && x.month === p.month
        );
        if(!exists){
          db.fibreWifi.push({
            id: uid('fw'),
            participantId: participant.id,
            name: participant.name,
            apartment: participant.apartment,
            amount: participant.amount,
            month: p.month,
            status: p.status,
            paidDate: p.status === 'paid' ? (p.paidDate || isoToday) : ''
          });
        } else {
          exists.status = p.status;
          exists.paidDate = exists.status === 'paid' ? (p.paidDate || exists.paidDate || isoToday) : '';
        }
      });

      ensureFibreMonth(monthNow);
      saveDB();
      renderPage();
      showAlert(`${parsed.length} ligne(s) Fibre Wi-Fi importée(s). Les participants sont enregistrés une seule fois.`);
    }catch(err){
      showAlert('Import Fibre Wi-Fi impossible : '+err.message,'error');
    }
  };
  input.click();
}

function renderSettings(){
 return `${pageHeader('Paramètres','Personnalisez les informations de la résidence et les règles de gestion.',`<button class="btn btn-soft" data-action="export-json"><i class="fa-solid fa-download me-1"></i> Export JSON</button><button class="btn btn-light" data-action="import-json"><i class="fa-solid fa-upload me-1"></i> Restaurer JSON</button>`)}
 <div class="row g-3"><div class="col-xl-6"><div class="panel"><div class="panel-head"><h3 class="panel-title">Informations de l’immeuble</h3></div><form id="buildingForm"><div class="mb-3"><label class="form-label">Nom de la résidence</label><input class="form-control" name="name" value="${escapeHTML(db.buildingInfo.name)}" required></div><div class="mb-3"><label class="form-label">Adresse</label><input class="form-control" name="address" value="${escapeHTML(db.buildingInfo.address)}"></div><div class="row"><div class="col-6 mb-3"><label class="form-label">Gestionnaire</label><input class="form-control" name="manager" value="${escapeHTML(db.buildingInfo.manager)}"></div><div class="col-6 mb-3"><label class="form-label">E-mail</label><input type="email" class="form-control" name="email" value="${escapeHTML(db.buildingInfo.email)}"></div></div><button class="btn btn-primary-gradient">Enregistrer les informations</button></form></div>
 <div class="panel"><div class="panel-head"><h3 class="panel-title">Paramètres financiers</h3></div><form id="financialForm"><div class="row"><div class="col-6 mb-3"><label class="form-label">Cotisation par défaut</label><input type="number" min="0" step=".01" class="form-control" name="defaultFee" value="${db.financialSettings.defaultFee}"></div><div class="col-6 mb-3"><label class="form-label">Jour d’échéance</label><input type="number" min="1" max="28" class="form-control" name="dueDay" value="${db.financialSettings.dueDay}"></div></div><div class="mb-3"><label class="form-label">Devise</label><select class="form-select" name="currency">${['MAD','EUR','USD','GBP'].map(x=>`<option ${db.financialSettings.currency===x?'selected':''}>${x}</option>`).join('')}</select></div>${[['autoNotifications','Notifications automatiques'],['reminders','Rappels d’échéance'],['confirmDelete','Confirmer les suppressions']].map(([k,l])=>`<div class="form-check form-switch mb-2"><input class="form-check-input" type="checkbox" name="${k}" ${db.financialSettings[k]?'checked':''}><label class="form-check-label small">${l}</label></div>`).join('')}<button class="btn btn-primary-gradient mt-3">Enregistrer les paramètres</button></form></div></div>
 <div class="col-xl-6"><div class="panel"><div class="panel-head"><h3 class="panel-title">Types de dépenses</h3><span class="badge text-bg-light">4 catégories</span></div><p class="panel-subtitle mb-3">Activez ou désactivez les catégories proposées dans le formulaire.</p>${db.expenseTypes.map(t=>`<div class="d-flex align-items-center justify-content-between py-3 border-bottom" style="border-color:#f1f3f7!important"><div><span class="type-dot" style="background:${t.color}"></span><strong>${escapeHTML(t.name)}</strong></div><div class="form-check form-switch"><input class="form-check-input type-toggle" type="checkbox" data-id="${t.id}" ${t.active?'checked':''}></div></div>`).join('')}</div>
 <div class="panel"><div class="panel-head"><h3 class="panel-title">Section 5 — Sauvegarde locale</h3></div><p class="panel-subtitle mb-3">Téléchargez une copie complète des données ou restaurez un fichier JSON précédent.</p><div class="d-flex flex-wrap gap-2 align-items-center"><button class="btn btn-primary-gradient" data-action="export-json"><i class="fa-solid fa-download me-1"></i> Sauvegarder</button><input type="file" id="localBackupFile" class="form-control" accept=".json,application/json" style="max-width:280px"><button class="btn btn-light" id="restoreLocalBackup"><i class="fa-solid fa-rotate-left me-1"></i> Restaurer</button></div><div class="small text-secondary mt-3">La restauration remplace toutes les données actuellement enregistrées dans ce navigateur.</div></div>
 <div class="panel"><div class="panel-head"><h3 class="panel-title">Section 6 — Sauvegarde GitHub & Auto-sync</h3></div><p class="panel-subtitle mb-3">Stockez vos sauvegardes dans un dépôt GitHub, de préférence privé. Activez l'auto-sync pour sauvegarder à chaque modification.</p><button class="btn btn-soft" data-action="github-open"><i class="fa-brands fa-github me-1"></i> Ouvrir la gestion GitHub</button><div class="small text-secondary mt-3">Le token GitHub est enregistré localement dans ce navigateur. Ne partagez jamais ce token.</div></div><div class="panel" style="border:1px solid #f5c9cd"><div class="panel-head"><h3 class="panel-title text-danger">Section 7 — Zone de danger</h3></div><p class="panel-subtitle mb-3">Supprimez définitivement des données. Pensez à faire une sauvegarde (Section 5) avant, car cette action est irréversible.</p><div class="d-flex flex-wrap gap-2"><button class="btn btn-danger-soft" data-action="delete-all-contributions"><i class="fa-solid fa-trash me-1"></i> Supprimer toutes les cotisations</button><button class="btn btn-danger-soft" data-action="delete-all-expenses"><i class="fa-solid fa-trash me-1"></i> Supprimer toutes les dépenses</button><button class="btn btn-danger-soft" data-action="delete-all-fibre"><i class="fa-solid fa-trash me-1"></i> Supprimer tout le Fibre Wi-Fi</button></div></div></div></div>`;
}

function bindPageEvents(){
 $('pageContent').querySelectorAll('[data-goto]').forEach(b=>b.onclick=()=>setPage(b.dataset.goto));
 $('pageContent').querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>handleAction(b.dataset.action,b.dataset.id,b.dataset.type));
 
 const fibreArchiveYear = $('fibreArchiveYear');
 if (fibreArchiveYear) {
   fibreArchiveYear.onchange = () => {
     const y = fibreArchiveYear.value;
     const months = [...new Set(db.fibreWifi.filter(x=>x.month.startsWith(y)).map(x => x.month))].sort((a,b)=>b.localeCompare(a));
     if (months.length) {
       const monthSelect = $('fibreArchiveMonth');
       const monthNamesShort = { '01':'Janvier','02':'Février','03':'Mars','04':'Avril','05':'Mai','06':'Juin','07':'Juillet','08':'Août','09':'Septembre','10':'Octobre','11':'Novembre','12':'Décembre' };
       monthSelect.innerHTML = months.map(m => m.slice(5,7)).map(m => `<option value="${m}" ${m===months[0].slice(5,7)?'selected':''}>${monthNamesShort[m]}</option>`).join('');
     }
     renderPage();
   };
 }

 const fibreArchive=$('fibreArchiveMonth');
 if(fibreArchive) fibreArchive.onchange=()=>renderPage();

 $('pageContent').querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{contributionFilter=b.dataset.filter;renderPage();});
 const os=$('ownerSearch');if(os)os.oninput=()=>{$('ownersTable').innerHTML=ownersTable(db.owners.filter(o=>(o.name+' '+o.apartment+' '+o.phone).toLowerCase().includes(os.value.toLowerCase())));bindActionButtons($('ownersTable'));};
 const es=$('expenseSearch');if(es)es.oninput=()=>{$('expensesTable').innerHTML=expensesTable([...db.expenses].filter(e=>(e.description+' '+typeName(e.category,e.categoryName)).toLowerCase().includes(es.value.toLowerCase())).sort((a,b)=>b.date.localeCompare(a.date)));bindActionButtons($('expensesTable'));};
 bindActionButtons($('pageContent'));
 if($('buildingForm'))$('buildingForm').onsubmit=e=>{e.preventDefault();db.buildingInfo=Object.fromEntries(new FormData(e.target));saveDB();showAlert('Informations de la résidence enregistrées.');};
 if($('financialForm'))$('financialForm').onsubmit=e=>{e.preventDefault();const f=e.target;db.financialSettings={...db.financialSettings,defaultFee:Number(f.defaultFee.value),dueDay:Number(f.dueDay.value),currency:f.currency.value,autoNotifications:f.autoNotifications.checked,reminders:f.reminders.checked,confirmDelete:f.confirmDelete.checked};saveDB();showAlert('Paramètres financiers enregistrés.');renderPage();};
 $('pageContent').querySelectorAll('.type-toggle').forEach(c=>c.onchange=()=>{db.expenseTypes.find(t=>t.id===c.dataset.id).active=c.checked;saveDB();renderPage();});
 const restoreBtn=$('restoreLocalBackup');if(restoreBtn)restoreBtn.onclick=async()=>{try{const file=$('localBackupFile')?.files?.[0];if(await restoreBackupFile(file)){if($('localBackupFile'))$('localBackupFile').value='';showAlert('Sauvegarde locale restaurée avec succès.');}}catch(err){showAlert('Restauration impossible : '+err.message,'error');}};
 if($('incomeExpenseChart'))drawCharts();
}

function bindActionButtons(root){root.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>handleAction(b.dataset.action,b.dataset.id,b.dataset.type));}
function confirmDelete(msg){return !db.financialSettings.confirmDelete||confirm(msg);}
function handleAction(action,id,type){
 const found=(arr)=>arr.find(x=>x.id===id);
 switch(action){
 case 'add-owner':openOwner();break;case 'edit-owner':openOwner(found(db.owners));break;
 case 'delete-owner':if(confirmDelete('Supprimer ce copropriétaire ? Les cotisations existantes seront conservées.')){db.owners=db.owners.filter(x=>x.id!==id);saveDB();renderPage();showAlert('Copropriétaire supprimé.');}break;
 case 'add-contribution':openContribution();break;case 'edit-contribution':openContribution(found(db.contributions));break;
 case 'mark-paid':{const c=found(db.contributions);if(c){c.status='paid';c.paidDate=isoToday;saveDB();renderPage();updateNotificationCount();showAlert('Cotisation validée (Payée).');}break;}
 case 'unmark-paid':{const c=found(db.contributions);if(c){c.status='pending';c.paidDate='';saveDB();renderPage();updateNotificationCount();showAlert('Paiement annulé. La cotisation est de nouveau En attente.');}break;}
 case 'delete-contribution':if(confirmDelete('Supprimer cette cotisation ?')){db.contributions=db.contributions.filter(x=>x.id!==id);saveDB();renderPage();updateNotificationCount();}break;
 case 'delete-all-expenses':if(confirm('Supprimer définitivement TOUTES les dépenses ? Cette action est irréversible.')){db.expenses=[];saveDB();renderPage();updateNotificationCount();showAlert('Toutes les dépenses ont été supprimées.');}break;case 'delete-all-fibre':if(confirm('Supprimer définitivement TOUT le Fibre Wi-Fi (participants et paiements) ? Cette action est irréversible.')){db.fibreParticipants=[];db.fibreWifi=[];saveDB();renderPage();updateNotificationCount();showAlert('Toutes les données Fibre Wi-Fi ont été supprimées.');}break;case 'delete-all-contributions':if(confirm('Supprimer définitivement toutes les cotisations ?')){db.contributions=[];saveDB();renderPage();updateNotificationCount();showAlert('Toutes les cotisations ont été supprimées.');}break;
 case 'generate-month':generateMonth();break;case 'add-expense':openExpense();break;case 'edit-expense':openExpense(found(db.expenses));break;
 case 'fibre-add':openFibre();break;case 'fibre-edit':openFibre(db.fibreParticipants.find(p=>p.id===id));break;
 case 'fibre-generate':ensureFibreMonth(monthNow);saveDB();renderPage();showAlert('Échéances du mois actualisées.');break;
 case 'fibre-toggle':{const x=found(db.fibreWifi);if(x){x.status=x.status==='paid'?'pending':'paid';x.paidDate=x.status==='paid'?isoToday:'';saveDB();renderPage();}}break;
 case 'fibre-delete-participant':{
   let participant = db.fibreParticipants.find(p => p.id === id);
   if(!participant) participant = db.fibreParticipants.find(p => p.ownerId === id);
   const wifiRow = db.fibreWifi.find(x => x.participantId === id || x.ownerId === id || x.id === id);
   if(!participant && wifiRow){
     participant = db.fibreParticipants.find(p => p.id === wifiRow.participantId);
   }
   if(!participant){
     if(!wifiRow){ showAlert('Participant introuvable (ID: '+id+').','error'); break; }
     if(confirmDelete(`Supprimer les paiements de « ${wifiRow.name} » ?`)){
       db.fibreWifi = db.fibreWifi.filter(x => x.id !== wifiRow.id);
       db.fibreWifi = db.fibreWifi.filter(x => x.participantId !== wifiRow.participantId);
       saveDB();
       renderPage();
       showAlert('Paiements supprimés.');
     }
     break;
   }
   if(confirmDelete(`Supprimer le participant « ${participant.name} » ? Tous ses paiements Fibre Wi-Fi seront supprimés.`)){
     db.fibreParticipants = db.fibreParticipants.filter(p => p.id !== participant.id);
     db.fibreWifi = db.fibreWifi.filter(x => x.participantId !== participant.id);
     saveDB();
     renderPage();
     showAlert('Participant supprimé.');
   }
   break;
 }
 case 'fibre-export':exportFibreExcel();break;
 case 'fibre-template':templateFibre();break;
 case 'fibre-import':importFibreFile();break;
 case 'delete-expense':if(confirmDelete('Supprimer cette dépense ?')){db.expenses=db.expenses.filter(x=>x.id!==id);saveDB();renderPage();showAlert('Dépense supprimée.');}break;
 case 'export-json':exportJSON();break;case 'import-json':importJSON();break;case 'github-open':openGithub();break;
 case 'import-open':openImport();break;case 'owners-pdf':exportOwnersPDF($('pdfYear')?.value||currentYear,$('pdfMode')?.value||'blank');break;case 'template':downloadTemplate(type);break;case 'export-all-excel':exportExcel($('exportYear')?.value||'current','all');break;case 'export-contributions':exportExcel($('exportYear')?.value||'current','contributions');break;case 'export-expenses':exportExcel($('exportYear')?.value||'current',$('expenseExportType')?.value||'detailed');break;
 }
}
function openModal(id){bootstrap.Modal.getOrCreateInstance($(id)).show();}
function openOwner(o=null){$('ownerForm').reset();$('ownerId').value=o?.id||'';$('ownerModalTitle').textContent=o?'Modifier un copropriétaire':'Ajouter un copropriétaire';$('ownerName').value=o?.name||'';$('ownerApartment').value=o?.apartment||'';$('ownerPhone').value=o?.phone||'';$('ownerFee').value=o?.fee??db.financialSettings.defaultFee;openModal('ownerModal');}
function openContribution(c=null){$('contributionForm').reset();$('contributionId').value=c?.id||'';$('contributionModalTitle').textContent=c?'Modifier une cotisation':'Ajouter une cotisation';$('contributionOwner').innerHTML=db.owners.map(o=>`<option value="${o.id}" ${c?.ownerId===o.id?'selected':''}>${escapeHTML(o.name)} — ${escapeHTML(o.apartment)}</option>`).join('');$('contributionMonth').value=c?.month||monthNow;$('contributionAmount').value=c?.amount??db.owners[0]?.fee??db.financialSettings.defaultFee;$('contributionStatus').value=c?.status||'pending';$('contributionPaidDate').value=c?.paidDate||'';openModal('contributionModal');}
function openExpense(e=null){$('expenseForm').reset();$('expenseId').value=e?.id||'';$('expenseModalTitle').textContent=e?'Modifier une dépense':'Ajouter une dépense';const existingType=resolveExpenseCategory(e?.category)||resolveExpenseCategory(e?.categoryName);$('expenseCategory').innerHTML=db.expenseTypes.filter(t=>t.active||t.id===existingType?.id).map(t=>`<option value="${t.id}" ${existingType?.id===t.id?'selected':''}>${escapeHTML(t.name)}</option>`).join('');$('expenseDescription').value=e?.description||'';$('expenseAmount').value=e?.amount??'';$('expenseDate').value=e?.date||isoToday;$('expenseNote').value=e?.note||'';openModal('expenseModal');}
$('ownerForm').onsubmit=e=>{e.preventDefault();const id=$('ownerId').value,obj={id:id||uid('o'),name:$('ownerName').value.trim(),apartment:$('ownerApartment').value.trim(),phone:$('ownerPhone').value.trim(),fee:Number($('ownerFee').value)};if(id)db.owners[db.owners.findIndex(x=>x.id===id)]=obj;else db.owners.push(obj);saveDB();bootstrap.Modal.getInstance($('ownerModal')).hide();renderPage();showAlert('Fiche copropriétaire enregistrée.');};
$('contributionForm').onsubmit=e=>{e.preventDefault();const id=$('contributionId').value,old=db.contributions.find(x=>x.id===id),obj={id:id||uid('c'),ref:old?.ref||nextReference(),ownerId:$('contributionOwner').value,month:$('contributionMonth').value,amount:Number($('contributionAmount').value),status:$('contributionStatus').value,paidDate:$('contributionPaidDate').value,createdAt:old?.createdAt||isoToday};if(obj.status==='paid'&&!obj.paidDate)obj.paidDate=isoToday;if(id)db.contributions[db.contributions.findIndex(x=>x.id===id)]=obj;else db.contributions.push(obj);saveDB();bootstrap.Modal.getInstance($('contributionModal')).hide();renderPage();updateNotificationCount();showAlert('Cotisation enregistrée.');};
$('expenseForm').onsubmit=e=>{
 e.preventDefault();
 const id=$('expenseId').value,select=$('expenseCategory'),selectedId=select.value;
 const selectedLabel=select.options[select.selectedIndex]?.textContent?.trim()||'';
 const selectedType=db.expenseTypes.find(t=>String(t.id)===String(selectedId))||db.expenseTypes.find(t=>normalizeCategoryText(t.name)===normalizeCategoryText(selectedLabel));
 if(!selectedType){showAlert('Catégorie invalide. Sélectionnez une catégorie existante.','error');return;}
 const obj={id:id||uid('e'),description:$('expenseDescription').value.trim(),category:selectedType.id,categoryName:selectedLabel||selectedType.name,amount:Number($('expenseAmount').value),date:$('expenseDate').value,note:$('expenseNote').value.trim()};
 if(!obj.description||!Number.isFinite(obj.amount)||obj.amount<0||!obj.date){showAlert('Vérifiez la description, le montant et la date.','error');return;}
 if(id){const index=db.expenses.findIndex(x=>x.id===id);if(index<0){showAlert('Dépense introuvable.','error');return;}db.expenses[index]=obj;}else db.expenses.push(obj);
 saveDB();bootstrap.Modal.getInstance($('expenseModal')).hide();renderPage();showAlert(`Dépense enregistrée dans « ${selectedLabel||selectedType.name} ».`);
};
function nextReference(){const y=new Date().getFullYear(),n=db.contributions.filter(c=>c.ref?.startsWith(`COT-${y}-`)).length+1;return `COT-${y}-${String(n).padStart(3,'0')}`;}
function generateMonth(){let count=0;db.owners.forEach(o=>{if(!db.contributions.some(c=>c.ownerId===o.id&&c.month===monthNow)){db.contributions.push({id:uid('c'),ref:nextReference(),ownerId:o.id,month:monthNow,amount:Number(o.fee),status:'pending',paidDate:'',createdAt:isoToday});count++;}});saveDB();renderPage();updateNotificationCount();showAlert(count?`${count} cotisation(s) générée(s) pour ${monthNow}.`:'Toutes les cotisations de ce mois existent déjà.',count?'success':'info');}
function updateNotificationCount(){const n=getNotifications().length;$('notificationCount').textContent=n;$('notificationCount').style.display=n?'grid':'none';}
$('notificationsBtn').onclick=()=>{const list=getNotifications();$('notificationsList').innerHTML=list.length?list.map(n=>`<div class="notification-item"><strong>${escapeHTML(n.title)}</strong><p>${escapeHTML(n.message)}</p><small>${timeAgo(n.date)}</small></div>`).join(''):empty('Aucune notification');openModal('notificationsModal');};
function drawCharts(){
 const labels=[],income=[],out=[];for(let i=5;i>=0;i--){const d=new Date(today.getFullYear(),today.getMonth()-i,1),m=d.toISOString().slice(0,7);labels.push(d.toLocaleDateString('fr-FR',{month:'short',year:'2-digit'}));income.push(sum(monthContributions(m),'amount'));out.push(sum(monthExpenses(m),'amount'));}
 const totals=db.expenseTypes.map(t=>sum(db.expenses.filter(e=>e.category===t.id),'amount'));
 const statuses=['paid','pending','overdue'].map(s=>db.contributions.filter(c=>c.status===s).length);
 const common={responsive:true,maintainAspectRatio:false,plugins:{legend:{labels:{usePointStyle:true,boxWidth:7,font:{family:'DM Sans',size:10}}}}};
 charts.push(new Chart($('incomeExpenseChart'),{type:'line',data:{labels,datasets:[{label:'Cotisations encaissées',data:income,borderColor:'#4776e6',backgroundColor:'#4776e61a',fill:true,tension:.35},{label:'Dépenses',data:out,borderColor:'#ee9b52',backgroundColor:'#ee9b521a',fill:true,tension:.35}]},options:{...common,scales:{y:{beginAtZero:true,ticks:{callback:v=>v.toLocaleString('fr-FR')}},x:{grid:{display:false}}}}}));
 charts.push(new Chart($('expenseDonut'),{type:'doughnut',data:{labels:db.expenseTypes.map(t=>t.name),datasets:[{data:totals,backgroundColor:db.expenseTypes.map(t=>t.color),borderWidth:3,borderColor:'#fff'}]},options:{...common,cutout:'68%'}}));
 charts.push(new Chart($('contributionChart'),{type:'bar',data:{labels:['Payées','En attente','En retard'],datasets:[{label:'Cotisations',data:statuses,backgroundColor:['#31b88a','#e9a23b','#e45b68'],borderRadius:8,maxBarThickness:48}]},options:{...common,plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,ticks:{precision:0}},x:{grid:{display:false}}}}}));
}
function exportJSON(){const blob=new Blob([JSON.stringify(db,null,2)],{type:'application/json'});saveAs(blob,`CoproManager-backup-${isoToday}.json`);showAlert('Sauvegarde JSON téléchargée.');}
async function restoreBackupFile(file){
 if(!file)throw Error('Sélectionnez un fichier JSON.');
 const text=await file.text();
 const parsed=JSON.parse(text);
 const restored=normalizeBackupData(parsed);
 if(!confirm('Remplacer toutes les données actuelles par cette sauvegarde ?'))return false;
 db=restored;normalizeStoredExpenses();saveDB();setPage(currentPage);updateNotificationCount();
 return true;
}
function importJSON(){
 const input=document.createElement('input');input.type='file';input.accept='.json,application/json';
 input.onchange=async()=>{try{if(await restoreBackupFile(input.files?.[0]))showAlert('Sauvegarde JSON restaurée avec succès.');}catch(err){showAlert('Import impossible : '+err.message,'error');}};
 input.click();
}
function openImport(){$('importFile').value='';$('importPreview').innerHTML='';$('confirmImport').disabled=true;$('replaceImport').checked=false;importRows=[];openModal('importModal');}
$('importType').onchange=()=>{if($('importFile').files[0])$('importFile').dispatchEvent(new Event('change'));};
$('importFile').onchange=async e=>{
 try{
  const file=e.target.files[0];if(!file)return;
  const ext=file.name.toLowerCase().split('.').pop();if(!['xlsx','xls','csv'].includes(ext))throw Error('Format non pris en charge.');
  let wb;if(ext==='csv'){const txt=await file.text();wb=XLSX.read(txt,{type:'string',cellDates:true});}else{wb=XLSX.read(await file.arrayBuffer(),{type:'array',cellDates:true});}
  const sheet=wb.Sheets[wb.SheetNames[0]],rows=XLSX.utils.sheet_to_json(sheet,{defval:''});
  if(!rows.length)throw Error('Aucune ligne détectée.');
  importHeaders=Object.keys(rows[0]);importRows=rows;
  const validation=validateImportRows(rows,$('importType').value);
  $('importPreview').innerHTML=`<div class="d-flex justify-content-between flex-wrap gap-2 small mb-2"><span>${rows.length} ligne(s) détectée(s) — aperçu des 5 premières</span><span class="${validation.errors.length?'text-danger':'text-success'} fw-bold">${validation.valid.length} valide(s) · ${validation.errors.length} erreur(s)</span></div><div class="table-responsive"><table class="table table-sm"><thead><tr>${importHeaders.map(h=>`<th>${escapeHTML(h)}</th>`).join('')}<th>Contrôle</th></tr></thead><tbody>${rows.slice(0,5).map((r,i)=>`<tr>${importHeaders.map(h=>`<td>${escapeHTML(r[h])}</td>`).join('')}<td>${validation.errors.some(x=>x.index===i)?'<span class="text-danger">Erreur</span>':'<span class="text-success">OK</span>'}</td></tr>`).join('')}</tbody></table></div>${validation.errors.length?`<div class="small text-danger mt-2">${validation.errors.slice(0,8).map(x=>`Ligne ${x.index+2} : ${escapeHTML(x.message)}`).join('<br>')}</div>`:''}`;
  $('confirmImport').disabled=validation.valid.length===0;
 }catch(err){showAlert('Lecture du fichier impossible : '+err.message,'error');}
};
function importNumber(value){if(typeof value==='number')return Number.isFinite(value)?value:NaN;const n=Number(String(value??'').trim().replace(/\s/g,'').replace(',','.'));return n;}
function importDate(value){if(value instanceof Date)return value.toISOString().slice(0,10);if(typeof value==='number'){const d=XLSX.SSF.parse_date_code(value);return d?`${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`:'';}const s=String(value??'').trim();if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;const m=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);return m?`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`:'';}
function validateImportRows(rows,type){
 const valid=[],errors=[];
 rows.forEach((r,index)=>{
  const get=(...keys)=>{const k=Object.keys(r).find(x=>keys.includes(x.toLowerCase().trim()));return k===undefined?'':r[k];};
  const fail=message=>errors.push({index,message});
  if(type==='owners'){
   const name=String(get('nom','name','nom complet')||'').trim(),apt=String(get('appartement','apartment','lot')||'').trim(),feeRaw=get('cotisation mensuelle','cotisation','fee','montant');
   const fee=feeRaw===''?Number(db.financialSettings.defaultFee):importNumber(feeRaw);
   if(!name||!apt)fail('Nom et appartement obligatoires.');
   else if(!Number.isFinite(fee)||fee<0)fail('Cotisation mensuelle invalide.');
   else valid.push({row:r,name,apt,fee,get});
  }else if(type==='expenses'){
   const desc=String(get('description','libellé','libelle')||'').trim(),amount=importNumber(get('montant','amount')),date=importDate(get('date'));
   const cat=String(get('catégorie','categorie','category')||'').trim();
   const category=cat?resolveExpenseCategory(cat):null;
   if(!desc)fail('Description obligatoire.');
   else if(!Number.isFinite(amount)||amount<0)fail('Montant invalide.');
   else if(!date)fail('Date invalide (AAAA-MM-JJ ou JJ/MM/AAAA).');
   else if(!cat)fail('Catégorie obligatoire : choisissez une catégorie dans les paramètres.');
   else if(!category)fail('Catégorie inconnue : utilisez un type de dépense configuré.');
   else valid.push({row:r,desc,amount,date,category,get});
  }else{
   const month=String(get('mois','month')||'').trim(),name=String(get('copropriétaire','coproprietaire','nom','owner')||'').trim();
   const amountRaw=get('montant','amount'),amount=amountRaw===''?NaN:importNumber(amountRaw),owner=db.owners.find(o=>o.name.toLowerCase()===name.toLowerCase()||o.apartment.toLowerCase()===name.toLowerCase());
   const status=String(get('statut','status')||'En attente').toLowerCase();
   if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))fail('Mois invalide (AAAA-MM).');
   else if(!owner)fail('Copropriétaire introuvable (nom ou appartement).');
   else if(!Number.isFinite(amount)||amount<0)fail('Montant invalide.');
   else if(!['payée','payee','paid','en attente','pending','en retard','overdue'].includes(status))fail('Statut invalide.');
   else valid.push({row:r,month,name,amount,owner,status,get});
  }
 });
 return {valid,errors};
}
$('confirmImport').onclick=()=>{
 const type=$('importType').value,validation=validateImportRows(importRows,type);
 if(validation.errors.length){showAlert(`Import annulé : ${validation.errors.length} ligne(s) invalide(s). Corrigez le fichier puis réessayez.`,'error');return;}
 if($('replaceImport').checked&&!confirm(`Remplacer toutes les données existantes de type « ${type} » par ${validation.valid.length} ligne(s) importée(s) ?`))return;
 try{
  if($('replaceImport').checked){if(type==='owners')db.owners=[];if(type==='contributions')db.contributions=[];if(type==='expenses')db.expenses=[];}
  validation.valid.forEach(v=>{
   if(type==='owners')db.owners.push({id:uid('o'),name:v.name,apartment:v.apt,phone:String(v.get('téléphone','telephone','phone')||''),fee:v.fee});
   else if(type==='expenses')db.expenses.push({id:uid('e'),description:v.desc,category:v.category.id,categoryName:v.category.name,amount:v.amount,date:v.date,note:String(v.get('note','fournisseur')||'')});
   else{const st=v.status;const status=['payée','payee','paid'].includes(st)?'paid':['en retard','overdue'].includes(st)?'overdue':'pending';const paidDate=importDate(v.get('date paiement','paiddate'));db.contributions.push({id:uid('c'),ref:nextReference(),ownerId:v.owner.id,month:v.month,amount:v.amount,status,paidDate:status==='paid'?(paidDate||isoToday):'',createdAt:isoToday});}
  });
  saveDB();bootstrap.Modal.getInstance($('importModal')).hide();renderPage();updateNotificationCount();showAlert(`${validation.valid.length} ligne(s) importée(s) avec succès.`);
 }catch(err){showAlert('Import interrompu : '+err.message,'error');}
};
function normalizeDate(v){if(!v)return isoToday;if(typeof v==='number'){const d=XLSX.SSF.parse_date_code(v);return `${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;}const s=String(v);if(/^\d{4}-\d{2}-\d{2}/.test(s))return s.slice(0,10);const m=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);return m?`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`:isoToday;}
function downloadTemplate(type){const ownerExample=db.owners[0]?.name||'Nom exact du copropriétaire';const categoryExample=db.expenseTypes.find(t=>t.active)?.name||db.expenseTypes[0]?.name||'Catégorie';const templates={owners:[['nom','appartement','téléphone','cotisation mensuelle'],['Exemple Nom','A1','0612345678',250]],contributions:[['copropriétaire','mois','montant','statut','date paiement'],[ownerExample,monthNow,db.owners[0]?.fee??db.financialSettings.defaultFee,'En attente','']],expenses:[['description','catégorie','montant','date','note'],['Facture eau',categoryExample,150,isoToday,'Fournisseur']]};const ws=XLSX.utils.aoa_to_sheet(templates[type]);ws['!cols']=(templates[type][0]||[]).map(()=>({wch:22}));const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Données');XLSX.writeFile(wb,`modele-${type}.xlsx`);}
function yearFilter(mode){return mode==='all'?null:mode==='previous'?currentYear-1:currentYear;}
function exportOwnersPDF(year,mode='blank'){
 if(!window.jspdf||!window.jspdf.jsPDF){showAlert('jsPDF indisponible. Vérifiez votre connexion Internet.','error');return;}
 if(!db.owners.length){showAlert('Aucun copropriétaire à imprimer.','error');return;}
 const {jsPDF}=window.jspdf;
 const doc=new jsPDF({orientation:'landscape',unit:'mm',format:'a4'});
 const mois=['Janv','Févr','Mars','Avr','Mai','Juin','Juil','Août','Sept','Oct','Nov','Déc'];
 const owners=[...db.owners];
 const paidSet=new Set(db.contributions.filter(c=>c.status==='paid').map(c=>c.ownerId+'|'+c.month));
 const title=`${db.buildingInfo?.name||'Copropriété'} - Pointage des cotisations ${year}`;
 doc.setFont('helvetica','bold');doc.setFontSize(14);doc.text(title,148.5,11,{align:'center'});
 const startY=16,headH=8,tableMaxBottom=172;
 const rowH=Math.min(13,Math.max(5.5,(tableMaxBottom-startY-headH)/owners.length));
 const fs=rowH>=9?10:rowH>=7?9:8,pad=rowH>=9?2:1,box=Math.min(6,rowH-2.5);
 doc.autoTable({
  startY,
  head:[['N°','Copropriétaire','Appt',...mois]],
  body:owners.map((o,i)=>[i+1,o.name,o.apartment,...mois.map(()=>'')]),
  theme:'grid',
  margin:{left:10,right:10,bottom:38},
  styles:{font:'helvetica',fontSize:fs,cellPadding:pad,minCellHeight:rowH,valign:'middle',lineColor:[60,60,60],lineWidth:.2,textColor:20},
  headStyles:{fillColor:[44,62,80],textColor:255,halign:'center',fontStyle:'bold',minCellHeight:headH},
  columnStyles:{0:{cellWidth:9,halign:'center'},1:{cellWidth:62},2:{cellWidth:16,halign:'center'}},
  didDrawCell:d=>{
   if(d.section==='body'&&d.column.index>=3){
    const x=d.cell.x+(d.cell.width-box)/2,y=d.cell.y+(d.cell.height-box)/2;
    doc.setDrawColor(40);doc.setLineWidth(.3);doc.rect(x,y,box,box);
    const o=owners[d.row.index],m=String(d.column.index-2).padStart(2,'0'),k=box/6;
    if(mode==='filled'&&o&&paidSet.has(o.id+'|'+year+'-'+m)){doc.setDrawColor(22,134,91);doc.setLineWidth(.7);doc.line(x+1*k,y+3.3*k,x+2.5*k,y+4.9*k);doc.line(x+2.5*k,y+4.9*k,x+5.1*k,y+1.1*k);}
   }
  }
 });
 const cur=db.financialSettings?.currency||'MAD';
 const money=n=>(Number(n)||0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g,' ')+' '+cur;
 const yearOf=s=>Number(String(s||'').slice(0,4));
 const sumAmt=arr=>arr.reduce((t,x)=>t+(Number(x.amount)||0),0);
 const cotY=sumAmt(db.contributions.filter(c=>c.status==='paid'&&yearOf(c.month)===Number(year)));
 const depY=sumAmt(db.expenses.filter(e=>yearOf(e.date)===Number(year)));
 const impayes=sumAmt(db.contributions.filter(c=>c.status!=='paid'&&yearOf(c.month)===Number(year)));
 const cotCum=sumAmt(db.contributions.filter(c=>c.status==='paid'&&yearOf(c.month)<=Number(year)));
 const depCum=sumAmt(db.expenses.filter(e=>yearOf(e.date)<=Number(year)));
 const soldeY=cotY-depY,soldeCum=cotCum-depCum;
 const col=n=>n<0?[200,40,50]:[22,134,91];
 const cell=(t,extra={})=>({content:t,styles:{halign:'center',fontStyle:'bold',...extra}});
 doc.autoTable({
  startY:Math.min(doc.lastAutoTable.finalY+7,176),
  head:[['Cotisations encaissées','Dépenses',"Solde de l'année",'Cotisations non réglées','Cotisations globales (cumul)','Dépenses globales (cumul)','Solde global cumulé']],
  body:[[cell(money(cotY)),cell(money(depY)),cell(money(soldeY),{textColor:col(soldeY)}),cell(money(impayes)),cell(money(cotCum)),cell(money(depCum)),cell(money(soldeCum),{textColor:col(soldeCum)})]],
  theme:'grid',tableWidth:277,margin:{left:10,right:10,bottom:10},
  styles:{font:'helvetica',fontSize:10,cellPadding:2.5,lineColor:[60,60,60],lineWidth:.2,textColor:20,valign:'middle'},
  headStyles:{fillColor:[44,62,80],textColor:255,fontSize:8,halign:'center',fontStyle:'bold'}
 });
 doc.setFont('helvetica','bolditalic');doc.setFontSize(12);doc.text('Nabil',287,Math.min(doc.lastAutoTable.finalY+9,205),{align:'right'});
 doc.save(`pointage-cotisations-${year}.pdf`);
 showAlert('PDF de pointage généré.');
}
async function exportExcel(mode='current',report='all'){
 if(!window.ExcelJS){showAlert('ExcelJS indisponible. Vérifiez votre connexion Internet.','error');return;}
 const selectedYear=yearFilter(mode),yearLabel=selectedYear===null?'Toutes années':selectedYear;
 const wb=new ExcelJS.Workbook();wb.creator='CoproManager';wb.created=new Date();
 const months=Array.from({length:12},(_,i)=>i);
 const monthNames=['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre'];
 const inSelectedYear=ym=>selectedYear===null||Number(ym.slice(0,4))===selectedYear;
 const cons=db.contributions.filter(c=>inSelectedYear(c.month));
 const exps=db.expenses.filter(e=>inSelectedYear(e.date));
 const paid=cons.filter(c=>c.status==='paid');
 const unpaid=cons.filter(c=>c.status!=='paid');
 const annualIncome=paid.reduce((s,c)=>s+Number(c.amount||0),0);
 const annualExpense=exps.reduce((s,e)=>s+Number(e.amount||0),0);
 const annualDebt=unpaid.reduce((s,c)=>s+Number(c.amount||0),0);
 const cumulativeLimit=selectedYear===null?Infinity:selectedYear;
 const cumulativeIncome=db.contributions.filter(c=>c.status==='paid'&&Number(c.month.slice(0,4))<=cumulativeLimit).reduce((s,c)=>s+Number(c.amount||0),0);
 const cumulativeExpense=db.expenses.filter(e=>Number(e.date.slice(0,4))<=cumulativeLimit).reduce((s,e)=>s+Number(e.amount||0),0);
 const cumulativeBalance=cumulativeIncome-cumulativeExpense;
 const fmt='#,##0.00';
 const border={top:{style:'thin',color:{argb:'FFD5DCE5'}},left:{style:'thin',color:{argb:'FFD5DCE5'}},bottom:{style:'thin',color:{argb:'FFD5DCE5'}},right:{style:'thin',color:{argb:'FFD5DCE5'}}};
 const dark='FF2C3E50';
 function styleTitle(ws,title,lastCol){ws.mergeCells(1,1,1,lastCol);const c=ws.getCell(1,1);c.value=title;c.font={name:'Arial',size:15,bold:true,color:{argb:'FFFFFFFF'}};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:dark}};c.alignment={horizontal:'center',vertical:'middle'};ws.getRow(1).height=30;}
 function styleHeader(row){row.height=25;row.eachCell(c=>{c.font={name:'Arial',bold:true,color:{argb:'FFFFFFFF'},size:10};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:dark}};c.alignment={horizontal:'center',vertical:'middle',wrapText:true};c.border=border;});}
 function applyBorders(ws){ws.eachRow((row,r)=>row.eachCell((cell)=>{cell.border=border;if(r>1&&cell.value!==null&&cell.value!==undefined)cell.alignment={vertical:'middle',horizontal:typeof cell.value==='number'?'right':'left',wrapText:true};}));}
 function styleSection(row){row.eachCell(c=>{c.font={bold:true,color:{argb:'FFFFFFFF'}};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:dark}};c.border=border;});}
 function moneyCells(row,cols){cols.forEach(n=>{row.getCell(n).numFmt=fmt;row.getCell(n).alignment={horizontal:'right'};});}
 function monthValue(items,month,fieldDate,fieldAmount){return items.filter(x=>{const d=x[fieldDate]||'';return Number(d.slice(5,7))===month;}).reduce((s,x)=>s+Number(x[fieldAmount]||0),0);}
 const wcot=wb.addWorksheet('Cotisations annuelles');
 styleTitle(wcot,`TABLEAU ANNUEL DES COTISATIONS - ${selectedYear===null?'TOUTES ANNÉES':selectedYear}`,14);
 wcot.addRow(['Copropriétaire','Appartement',...monthNames]);styleHeader(wcot.getRow(2));
 db.owners.forEach(o=>{
   const row=[o.name,o.apartment];
   months.forEach(m=>{
     const exists=cons.some(c=>c.ownerId===o.id&&Number(c.month.slice(5,7))===m+1&&(selectedYear===null||Number(c.month.slice(0,4))===selectedYear));
     const isPaid=cons.some(c=>c.ownerId===o.id&&Number(c.month.slice(5,7))===m+1&&c.status==='paid'&&(selectedYear===null||Number(c.month.slice(0,4))===selectedYear));
     row.push(isPaid?'P':'-');
   });
   wcot.addRow(row);
   const r=wcot.lastRow;r.eachCell(c=>{if(c.value==='P'){c.font={bold:true,color:{argb:'FF16865B'}};c.alignment={horizontal:'center'};}else if(c.value==='-')c.alignment={horizontal:'center'};});
 });
 const rowCot=['Total Cotisations',''];months.forEach(m=>rowCot.push(monthValue(paid.filter(c=>selectedYear===null||Number(c.month.slice(0,4))===selectedYear),m+1,'month','amount')));wcot.addRow(rowCot);
 const rowDep=['Total Dépenses',''];months.forEach(m=>rowDep.push(monthValue(exps,m+1,'date','amount')));wcot.addRow(rowDep);
 const rowSol=['Solde mensuel',''];months.forEach(m=>rowSol.push(monthValue(paid,m+1,'month','amount')-monthValue(exps,m+1,'date','amount')));wcot.addRow(rowSol);
 [wcot.lastRow,wcot.getRow(wcot.rowCount-1),wcot.getRow(wcot.rowCount-2)].forEach(r=>{r.font={bold:true};r.eachCell(c=>c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEAF0F6'}});});
 [3,4,5].forEach(r=>moneyCells(wcot.getRow(r),months.map((_,i)=>i+3)));
 wcot.addRow([]);wcot.addRow(['STATISTIQUES','Valeur']);styleSection(wcot.lastRow);
 const totalSlots=cons.length,paidSlots=paid.length,paymentRate=totalSlots?paidSlots/totalSlots:0;
 const stats=[
  ['Taux de paiement',paymentRate],['Revenus encaissés',annualIncome],['Dépenses annuelles',annualExpense],
  ['Solde annuel',annualIncome-annualExpense],['Dette (cotisations non réglées)',annualDebt]
 ];
 stats.forEach(([label,value])=>{const r=wcot.addRow([label,value]);r.getCell(2).numFmt=label==='Taux de paiement'?'0.00%':fmt;});
 wcot.addRow([]);wcot.addRow(['RÉCAPITULATIF GLOBAL CUMULÉ JUSQU’À '+(selectedYear===null?'AUJOURD’HUI':selectedYear),'Montant']);styleSection(wcot.lastRow);
 [['Total encaissé',cumulativeIncome],['Total dépensé',cumulativeExpense],['Solde global',cumulativeBalance]].forEach(([l,v])=>{const r=wcot.addRow([l,v]);r.getCell(2).numFmt=fmt;});
 wcot.addRow([]);const sig=wcot.addRow(['','','','','','','','','','','','','','Nabil']);sig.getCell(14).font={bold:true,italic:true,size:12};sig.getCell(14).alignment={horizontal:'right'};
 wcot.columns=[{width:27},{width:15},...months.map(()=>({width:14}))];wcot.views=[{state:'frozen',ySplit:2,xSplit:2}];applyBorders(wcot);
 const wdet=wb.addWorksheet('Dépenses détaillées');
 styleTitle(wdet,`TABLEAU ANNUEL DES DÉPENSES - ${selectedYear===null?'TOUTES ANNÉES':selectedYear}`,14);
 wdet.addRow(['Description','Catégorie',...monthNames]);styleHeader(wdet.getRow(2));
 const descriptions=[...new Set(exps.map(e=>e.description))].sort((a,b)=>a.localeCompare(b,'fr'));
 descriptions.forEach(desc=>{
   const items=exps.filter(e=>e.description===desc),r=[desc,typeName(items[0]?.category,items[0]?.categoryName)];
   months.forEach(m=>r.push(monthValue(items,m+1,'date','amount')));
   wdet.addRow(r);moneyCells(wdet.lastRow,months.map((_,i)=>i+3));
 });
 const monthlyExpenseTotal=['TOTAL MENSUEL',''];months.forEach(m=>monthlyExpenseTotal.push(monthValue(exps,m+1,'date','amount')));wdet.addRow(monthlyExpenseTotal);wdet.lastRow.font={bold:true};wdet.lastRow.eachCell(c=>c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEAF0F6'}});moneyCells(wdet.lastRow,months.map((_,i)=>i+3));
 wdet.addRow([]);wdet.addRow(['STATISTIQUES','Valeur']);styleSection(wdet.lastRow);
 const largest=exps.reduce((best,e)=>Math.max(best,Number(e.amount)||0),0);
 const detStats=[['Total des dépenses',annualExpense],['Moyenne mensuelle',annualExpense/12],['Plus grande dépense',largest]];
 detStats.forEach(([l,v])=>{const r=wdet.addRow([l,v]);r.getCell(2).numFmt=fmt;});
 wdet.columns=[{width:42},{width:20},...months.map(()=>({width:15}))];wdet.views=[{state:'frozen',ySplit:2,xSplit:2}];applyBorders(wdet);
 const wcat=wb.addWorksheet('Dépenses par catégorie');
 styleTitle(wcat,`DÉPENSES PAR CATÉGORIE - ${selectedYear===null?'TOUTES ANNÉES':selectedYear}`,13);
 wcat.addRow(['Catégorie',...monthNames]);styleHeader(wcat.getRow(2));
 const categoryRows=[];
 db.expenseTypes.slice(0,4).forEach(t=>{
   const row=[t.name];months.forEach(m=>row.push(monthValue(exps.filter(e=>e.category===t.id),m+1,'date','amount')));
   wcat.addRow(row);categoryRows.push(wcat.lastRow);moneyCells(wcat.lastRow,months.map((_,i)=>i+2));
 });
 const general=['TOTAL GÉNÉRAL'];months.forEach(m=>general.push(monthValue(exps,m+1,'date','amount')));wcat.addRow(general);wcat.lastRow.font={bold:true};wcat.lastRow.eachCell(c=>c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEAF0F6'}});moneyCells(wcat.lastRow,months.map((_,i)=>i+2));
 wcat.columns=[{width:27},...months.map(()=>({width:15}))];wcat.views=[{state:'frozen',ySplit:2}];applyBorders(wcat);
 if(report==='contributions'){wb.removeWorksheet(wb.getWorksheet('Dépenses détaillées').id);wb.removeWorksheet(wb.getWorksheet('Dépenses par catégorie').id);}
 else if(report==='detailed'){wb.removeWorksheet(wb.getWorksheet('Cotisations annuelles').id);wb.removeWorksheet(wb.getWorksheet('Dépenses par catégorie').id);}
 else if(report==='category'){wb.removeWorksheet(wb.getWorksheet('Cotisations annuelles').id);wb.removeWorksheet(wb.getWorksheet('Dépenses détaillées').id);}
 const buffer=await wb.xlsx.writeBuffer();
 const reportName=report==='contributions'?'cotisations':report==='category'?'depenses-par-categorie':report==='detailed'?'depenses-detaillees':'rapports';
 saveAs(new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),`CoproManager-${reportName}-${mode==='all'?'toutes-annees':selectedYear}.xlsx`);
 showAlert('Export Excel généré avec succès.');
}

/* ================= GITHUB BACKUP UI (existant + auto-sync) ================= */
const gh=()=>({owner:$('ghOwner').value.trim(),repo:$('ghRepo').value.trim(),token:$('ghToken').value.trim(),branch:($('ghBranch')?.value.trim()||'main'),dir:($('ghDir')?.value.trim()||'backups'),auto:$('ghAuto')?.checked||false,pull:$('ghSync')?.checked||false});
function openGithub(){
 const s=JSON.parse(localStorage.getItem(GH_CFG_KEY)||'{}');
 $('ghOwner').value=s.owner||'';
 $('ghRepo').value=s.repo||'';
 $('ghToken').value=s.token||'';
 if($('ghBranch'))$('ghBranch').value=s.branch||'main';
 if($('ghDir'))$('ghDir').value=s.dir||'backups';
 if($('ghAuto'))$('ghAuto').checked=!!s.auto;
 if($('ghSync'))$('ghSync').checked=!!s.pull;
 $('githubFiles').innerHTML='';
 syncPaint(ghReady()? (syncLastState==='err'?'err':(syncLastState==='run'?'run':'ok')) : 'idle', syncLastMsg);
 openModal('githubModal');
}
function ghSave(){const s=gh();if(!s.owner||!s.repo||!s.token)throw Error('Renseignez le propriétaire, le nom du dépôt et le token.');ghCfgSet(s);return s;}
async function ghRequest(path,opts={}){ghSave();return ghApi(path,opts);}
$('ghConfigSave').onclick=async()=>{
 let s;
 try{s=ghSave();}catch(e){showAlert(e.message,'error');return;}
 try{
  syncPaint('run','Vérification de la connexion…');
  await ghCheck();
  syncPaint('ok',s.auto?'Connexion OK — auto-sync activé':'Connexion OK — auto-sync désactivé');
  showAlert('Configuration enregistrée et connexion GitHub vérifiée.');
  if(s.auto||s.pull)await ghSyncNow({toast:true});
 }catch(e){
  syncPaint('err',e.message);
  showAlert('Configuration enregistrée, mais : '+e.message,'error');
 }
};
$('ghBackup').onclick=async()=>{
 try{
  const s=ghSave();
  const dir=(s.dir||'backups').replace(/^\/+|\/+$/g,'');
  const name=`${dir}/copromanager-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
  const content=ghEncode(JSON.stringify(db,null,2));
  await ghRequest(name,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Sauvegarde CoproManager',content,branch:s.branch||'main'})});
  showAlert('Sauvegarde envoyée sur GitHub.');
  await ghList();
 }catch(e){
  showAlert(e.status===409?'Conflit GitHub (409) : actualisez la liste puis réessayez.':e.message,'error');
 }
};
$('ghPull').onclick=async()=>{
 try{
  ghSave();
  await ghPull(false);
  await ghList();
 }catch(e){showAlert(e.message,'error');}
};
async function ghList(){
 try{
  ghSave();
  const dir=(ghCfg().dir||'backups').replace(/^\/+|\/+$/g,'');
  const files=await ghRequest(dir+'?ref='+encodeURIComponent(ghBranch()));
  const list=Array.isArray(files)?files.filter(f=>f.type==='file'&&f.name.endsWith('.json')):[];
  $('githubFiles').innerHTML=list.length?list.sort((a,b)=>b.name.localeCompare(a.name)).map(f=>`<div class="list-group-item gh-file"><div><strong>${escapeHTML(f.name)}</strong><small>${escapeHTML(f.path)}</small></div><div class="d-flex gap-1"><button class="btn btn-sm btn-soft" data-gh="restore" data-path="${escapeHTML(f.path)}" data-sha="${f.sha}">Restaurer</button><button class="btn btn-sm btn-danger-soft" data-gh="delete" data-path="${escapeHTML(f.path)}" data-sha="${f.sha}"><i class="fa-solid fa-trash"></i> Supprimer</button></div></div>`).join(''):empty('Aucune sauvegarde JSON dans /' + dir);
  $('githubFiles').querySelectorAll('[data-gh]').forEach(b=>b.onclick=()=>ghFileAction(b.dataset.gh,b.dataset.path,b.dataset.sha));
 }catch(e){
  $('githubFiles').innerHTML=`<div class="text-danger small">${escapeHTML(e.message)}</div>`;
 }
}
$('ghRefresh').onclick=ghList;
$('ghDeleteAll').onclick=async()=>{
 try{
  if(!confirm('Supprimer définitivement toutes les sauvegardes JSON du dossier distant ?'))return;
  const dir=(ghCfg().dir||'backups').replace(/^\/+|\/+$/g,'');
  const files=await ghRequest(dir+'?ref='+encodeURIComponent(ghBranch()));
  const list=Array.isArray(files)?files.filter(f=>f.type==='file'&&f.name.endsWith('.json')):[];
  if(!list.length){showAlert('Aucune sauvegarde à supprimer.');return;}
  for(const f of list){await ghRequest(f.path,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Suppression sauvegarde CoproManager',sha:f.sha,branch:ghBranch()})});}
  showAlert(`${list.length} sauvegarde(s) supprimée(s).`);
  await ghList();
 }catch(e){
  showAlert('Suppression incomplète : '+e.message,'error');
  await ghList();
 }
};
async function ghFileAction(action,path,sha){
 try{
  if(action==='restore'){
   const file=await ghRequest(path+'?ref='+encodeURIComponent(ghBranch()));
   if(!file||!file.content)throw Error('Fichier introuvable.');
   const data=JSON.parse(ghDecode(file.content));
   const restored=normalizeBackupData(data);
   if(!confirm('Remplacer toutes les données actuelles par cette sauvegarde GitHub ?'))return;
   db=restored;normalizeStoredExpenses();saveDB();setPage(currentPage);updateNotificationCount();
   showAlert('Sauvegarde GitHub restaurée avec succès.');
  }else if(action==='delete'){
   if(!confirm('Supprimer définitivement cette sauvegarde GitHub ?'))return;
   await ghRequest(path,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Suppression sauvegarde CoproManager',sha,branch:ghBranch()})});
   showAlert('Sauvegarde supprimée.');
  }
  await ghList();
 }catch(e){
  showAlert(e.message,'error');
 }
}

/* ================= INITIALISATION ================= */
loadDB();
setPage('dashboard');
updateNotificationCount();

/* Démarrage de la synchro : on compare tout de suite avec GitHub (la version la plus récente gagne) */
(function initSync(){
  const c = ghCfg();
  if(!(c.owner && c.repo && c.token)){ syncPaint('idle','Non configuré'); return; }
  syncPaint('idle','Configuré');
  if(c.auto || c.pull){ lastResumeSync = Date.now(); setTimeout(()=>{ ghSyncNow({}); }, 700); }
})();

/* Barre de navigation du téléphone */
document.querySelectorAll('#bottomNav a[data-page], #moreSheet a[data-page]').forEach(a=>a.addEventListener('click', e=>{e.preventDefault();setPage(a.dataset.page);window.scrollTo(0,0);}));
$('moreBtn')?.addEventListener('click', e=>{e.preventDefault();toggleMore();});
$('moreBackdrop')?.addEventListener('click', closeMore);
syncBottomNav(currentPage);

/* Sidebar mobile + clics nav */
$('menuToggle')?.addEventListener('click', ()=>$('sidebar').classList.toggle('open'));
document.querySelectorAll('#mainNav .nav-link').forEach(a=>a.addEventListener('click', e=>{e.preventDefault();setPage(a.dataset.page);}));

})();