// Φύλλο επισκέψεων — εφαρμογή πεδίου (Firebase)
//
// ΑΣΦΑΛΕΙΑ ΔΕΔΟΜΕΝΩΝ — τρία επίπεδα ώστε να μη χαθεί δουλειά:
// 1. Firestore offline cache (IndexedDB): κάθε καταχώριση αποθηκεύεται αμέσως στη συσκευή
//    και στέλνεται μόνη της όταν υπάρξει σήμα, ακόμα κι αν κλείσει η εφαρμογή.
// 2. Δικό μας «ταχυδρομείο εξερχομένων» (localStorage): αντίγραφο κάθε αλλαγής μένει στη
//    συσκευή μέχρι ο server να επιβεβαιώσει. Αν ο server την απορρίψει, μένει εκεί και
//    μπορεί να εξαχθεί σε Excel.
// 3. Στον server: καμία οριστική διαγραφή + αμετάβλητο ιστορικό κάθε αλλαγής
//    (+ καθημερινά backups, βλ. ΟΔΗΓΟΣ.md).

import { initializeApp } from 'firebase/app';
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
  reauthenticateWithCredential, EmailAuthProvider, deleteUser,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  doc, setDoc, updateDoc, getDoc, getDocFromServer, collection, query, where, onSnapshot,
  serverTimestamp, getDocs,
} from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { firebaseConfig } from './config.js';

const NATIVE = Capacitor.isNativePlatform();

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const R = {
  sale: 'Πώληση', int: 'Ενδιαφέρον / ραντεβού', cust: 'Ήδη πελάτης', oth: 'Σε άλλο πάροχο',
  no: 'Άρνηση', cl: 'Κλειστό / δεν άνοιξε', ag: 'Άλλη ώρα', na: 'Άδειο / Δ.Υ.',
};
const CONTACT = ['sale', 'int', 'cust', 'oth', 'no'];
const OPEN = ['int', 'cl', 'ag'];
const UNITS = ['Ισόγειο', '1ος', '2ος', '3ος', '4ος', '5ος', 'Μονοκατοικία', 'Κατάστημα'];
const NOTES = ['Cosmote', 'Vodafone', 'Nova', 'ΔΕΗ', 'Δεν ενδιαφέρεται', 'Ξαναπέρασε απόγευμα', 'Νοικιάζεται'];

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtDay = (d) => { const [y, m, dd] = String(d).split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString('el-GR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };
const fmtDT = (ms) => { if (!ms) return ''; const d = new Date(ms); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${hm(d)}`; };
const ls = {
  get(k, d) { try { const v = localStorage.getItem('fe_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fe_' + k, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- Firebase ----------
const app = initializeApp(firebaseConfig);
// Η σύνδεση μένει αποθηκευμένη στη συσκευή: ο υπάλληλος δεν χρειάζεται να ξαναμπαίνει.
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
let db;
let cacheOk = true;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  // π.χ. ιδιωτική περιήγηση: χωρίς offline cache. Το outbox (επίπεδο 2) εξακολουθεί να προστατεύει.
  cacheOk = false;
  db = initializeFirestore(app, { localCache: memoryLocalCache() });
}
try { navigator.storage?.persist?.(); } catch {}

// ---------- Κατάσταση ----------
let user = null, profile = null;
let rows = [], unsubRows = null, unsubMe = null, unsubUsers = null;
let pendingIds = new Set();
let filter = 'all', form = { mode: 'one', unit: '', res: '', again: '' }, cur = null, curRes = '';
let adminRows = [], users = [], adminOn = false, pickW = '';
let online = navigator.onLine;

const show = (v) => { for (const id of ['boot', 'authView', 'pendingView', 'joinView', 'appView']) $(id).hidden = id !== v; };

// ---------- Outbox (επίπεδο 2) ----------
const obKey = () => 'outbox_' + (user?.uid || 'anon');
const obAll = () => ls.get(obKey(), {});
// Στο κινητό το outbox γράφεται ΚΑΙ στη μόνιμη αποθήκη της συσκευής (Preferences), ως δεύτερο αντίγραφο.
const obSave = (all) => { ls.set(obKey(), all); Preferences.set({ key: 'fe_' + obKey(), value: JSON.stringify(all) }).catch(() => {}); };
const obPut = (id, entry) => { const all = obAll(); all[id] = entry; obSave(all); };
const obDrop = (id, rev) => { const all = obAll(); if (all[id] && all[id].row.rev <= rev) { delete all[id]; obSave(all); } };
const obFail = (id, rev, err) => { const all = obAll(); if (all[id] && all[id].row.rev === rev) { all[id].err = String(err?.code || err?.message || err); obSave(all); } };
async function obRestore() {
  try {
    const { value } = await Preferences.get({ key: 'fe_' + obKey() });
    const saved = value ? JSON.parse(value) : {};
    const all = obAll(); let added = false;
    for (const [id, e] of Object.entries(saved)) if (!all[id] || all[id].row.rev < e.row.rev) { all[id] = e; added = true; }
    if (added) { obSave(all); refreshSync(); replay(); }
  } catch {}
}

function plain(r) {
  return {
    uid: r.uid, company: r.company || '', worker: r.worker || '', date: r.date, area: r.area || '', street: r.street, num: r.num,
    unit: r.unit || '', visits: r.visits.map((v) => ({ r: v.r, t: v.t, ms: v.ms || 0, uid: v.uid || '', w: v.w || '', ...(v.e ? { e: v.e } : {}) })),
    notes: r.notes || '', again: r.again || '', deleted: !!r.deleted, rev: r.rev | 0, clientCreated: r.clientCreated || 0,
  };
}

// Αποθήκευση: ΔΕΝ περιμένουμε τον server (offline θα κρεμούσε). Η αλλαγή είναι ήδη στη συσκευή.
function persist(id, row, action) {
  const data = plain(row);
  obPut(id, { row: data, action, at: Date.now() });
  const ref = doc(db, 'visits', id);
  const main = action === 'create'
    ? setDoc(ref, { ...data, created: serverTimestamp(), updated: serverTimestamp() })
    : updateDoc(ref, { ...strip(data), updated: serverTimestamp() });
  main.then(() => { obDrop(id, data.rev); refreshSync(); })
    .catch((e) => { obFail(id, data.rev, e); refreshSync(); });
  // Αμετάβλητο ιστορικό — ξεχωριστή εγγραφή ώστε να μένει ίχνος ακόμα κι αν η κύρια απορριφθεί.
  setDoc(doc(collection(db, 'visits', id, 'history')), { by: user.uid, at: serverTimestamp(), action, data }).catch(() => {});
  refreshSync();
}
const strip = (d) => { const { uid, clientCreated, ...rest } = d; return rest; };

// Επανάληψη όσων δεν επιβεβαιώθηκαν (π.χ. αν χάθηκε η cache της συσκευής).
let replaying = false;
async function replay() {
  if (replaying || !user || profile?.status !== 'active' || !navigator.onLine) return;
  replaying = true;
  try {
    const all = obAll();
    for (const [id, e] of Object.entries(all)) {
      if (e.err || Date.now() - e.at < 20000) continue; // δώσε χρόνο στην κανονική αποστολή
      try {
        const snap = await getDocFromServer(doc(db, 'visits', id));
        if (!snap.exists()) {
          if (e.action === 'create') await setDoc(doc(db, 'visits', id), { ...e.row, created: serverTimestamp(), updated: serverTimestamp() });
          else continue;
        } else if ((snap.data().rev | 0) < e.row.rev) {
          await updateDoc(doc(db, 'visits', id), { ...strip(e.row), updated: serverTimestamp() });
        }
        obDrop(id, e.row.rev);
      } catch (err) {
        if (err?.code === 'permission-denied' || err?.code === 'invalid-argument') obFail(id, e.row.rev, err);
      }
    }
  } finally { replaying = false; refreshSync(); }
}
addEventListener('online', () => { online = true; refreshSync(); replay(); });
addEventListener('offline', () => { online = false; refreshSync(); });
setInterval(replay, 60000);
addEventListener('beforeunload', (e) => { if (Object.keys(obAll()).length) { e.preventDefault(); e.returnValue = ''; } });

function refreshSync() {
  if (!user) return;
  const all = obAll();
  const failed = Object.values(all).filter((e) => e.err);
  const waiting = Object.keys(all).length - failed.length;
  let t;
  if (waiting > 0) t = `⟳ ${waiting} ${waiting === 1 ? 'αλλαγή περιμένει' : 'αλλαγές περιμένουν'} σήμα — φυλαγμένες στη συσκευή`;
  else if (!online) t = 'Χωρίς σήμα — οι καταχωρίσεις φυλάγονται στη συσκευή';
  else t = '✓ Όλα αποθηκευμένα στον server';
  $('syncTxt').textContent = t;
  const fb = $('failBox');
  if (failed.length) {
    fb.hidden = false;
    fb.innerHTML = `${failed.length} ${failed.length === 1 ? 'καταχώριση δεν έγινε δεκτή' : 'καταχωρίσεις δεν έγιναν δεκτές'} από τον server (π.χ. ο λογαριασμός άλλαξε κατάσταση). Είναι φυλαγμένες εδώ. <button class="ghost" id="csvFail" style="min-height:36px;margin-inline-start:6px">Εξαγωγή</button> <button class="ghost" id="retryFail" style="min-height:36px">Ξαναδοκίμασε</button>`;
    $('csvFail').onclick = () => download('ekkremeis_' + ymd() + '.csv', csv(failed.map((e) => e.row)));
    $('retryFail').onclick = () => { const a = obAll(); for (const k in a) { delete a[k].err; a[k].at = 0; } obSave(a); replay(); };
  } else fb.hidden = true;
}

// ---------- Σύνδεση / Εγγραφή ----------
let mode = 'login';
function setMode(m) {
  mode = m;
  $('authTitle').textContent = { login: 'Σύνδεση', signup: 'Νέος λογαριασμός', reset: 'Επαναφορά κωδικού' }[m];
  $('authBtn').textContent = { login: 'Σύνδεση', signup: 'Δημιουργία λογαριασμού', reset: 'Στείλε μου email' }[m];
  $('nameWrap').hidden = m !== 'signup';
  $('codeWrap').hidden = m !== 'signup';
  $('passWrap').hidden = m === 'reset';
  $('aPass').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('toSignup').hidden = m === 'signup';
  $('toLogin').hidden = m === 'login';
  $('toReset').hidden = m === 'reset';
  msg('');
}
const msg = (t, good) => { $('authMsg').textContent = t; $('authMsg').className = 'msg ' + (good ? 'good' : 'bad'); };
$('toSignup').onclick = () => setMode('signup');
$('toLogin').onclick = () => setMode('login');
$('toReset').onclick = () => setMode('reset');

const ERR = {
  'auth/invalid-email': 'Το email δεν είναι σωστό.',
  'auth/invalid-credential': 'Λάθος email ή κωδικός.',
  'auth/wrong-password': 'Λάθος email ή κωδικός.',
  'auth/user-not-found': 'Λάθος email ή κωδικός.',
  'auth/email-already-in-use': 'Υπάρχει ήδη λογαριασμός με αυτό το email.',
  'auth/weak-password': 'Ο κωδικός θέλει τουλάχιστον 6 χαρακτήρες.',
  'auth/network-request-failed': 'Δεν υπάρχει σύνδεση στο internet.',
  'auth/too-many-requests': 'Πολλές προσπάθειες. Δοκίμασε σε λίγο.',
};
const normCode = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, '');
async function lookupCode(code) {
  const s = await getDoc(doc(db, 'codes', code));
  return s.exists() ? s.data().cid : '';
}
$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  const email = $('aEmail').value.trim(), pass = $('aPass').value, name = $('aName').value.trim();
  if (mode === 'signup' && name.length < 2) return msg('Γράψε το ονοματεπώνυμό σου.');
  $('authBtn').disabled = true;
  try {
    if (mode === 'login') await signInWithEmailAndPassword(auth, email, pass);
    else if (mode === 'reset') { await sendPasswordResetEmail(auth, email); msg('Σου στείλαμε email για νέο κωδικό.', true); }
    else {
      const code = normCode($('aCode').value);
      let cid = '';
      if (code) {
        cid = await lookupCode(code);
        if (!cid) { $('authBtn').disabled = false; return msg('Αυτός ο κωδικός εταιρείας δεν υπάρχει. Έλεγξέ τον με τον υπεύθυνό σου.'); }
      }
      ls.set('pendingName', name); ls.set('pendingCode', code ? { code, cid } : null);
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await ensureProfile(cred.user, name);
    }
  } catch (err) { msg(ERR[err.code] || 'Κάτι πήγε στραβά: ' + (err.code || err.message)); }
  $('authBtn').disabled = false;
};

async function ensureProfile(u, name) {
  const ref = doc(db, 'users', u.uid);
  try {
    const s = await getDocFromServer(ref);
    if (s.exists()) return;
  } catch (e) { if (e.code !== 'permission-denied') throw e; }
  const base = { name: (name || ls.get('pendingName', '') || u.email.split('@')[0]).slice(0, 80), email: u.email, role: 'worker', status: 'active', created: serverTimestamp() };
  const pc = ls.get('pendingCode', null);
  try {
    await setDoc(ref, { ...base, company: pc?.cid || '', code: pc?.code || '' });
  } catch (e) {
    if (!pc) throw e;
    await setDoc(ref, { ...base, company: '', code: '' }); // π.χ. η εταιρεία κλειδώθηκε στο μεταξύ → θα ζητηθεί κωδικός
  }
  ls.set('pendingCode', null);
}

// Μπαίνω σε εταιρεία με κωδικό (αν δεν έβαλα στην εγγραφή)
$('jBtn').onclick = async () => {
  const code = normCode($('jCode').value), m = $('jMsg');
  if (!code) { m.textContent = 'Γράψε τον κωδικό που σου έδωσε ο υπεύθυνός σου.'; return; }
  $('jBtn').disabled = true; m.textContent = '';
  try {
    const cid = await lookupCode(code);
    if (!cid) m.textContent = 'Αυτός ο κωδικός δεν υπάρχει.';
    else await updateDoc(doc(db, 'users', user.uid), { company: cid, code });
  } catch (e) { m.textContent = e.code === 'permission-denied' ? 'Η εταιρεία αυτή δεν είναι ενεργή.' : 'Δεν έγινε: ' + (e.code || e.message); }
  $('jBtn').disabled = false;
};
$('jOut').onclick = () => signOut(auth);
$('pendOut').onclick = () => signOut(auth);
$('outBtn').onclick = async () => {
  const n = Object.keys(obAll()).length;
  if (n) { $('syncTxt').textContent = `Μην αποσυνδεθείς: ${n} αλλαγές δεν έχουν φτάσει ακόμα στον server.`; return; }
  await signOut(auth);
};

// ---------- Ποιος είμαι, σε ποια εταιρεία, και τι βλέπω ----------
let company = null, unsubCo = null, coId = null, started = null, ownerOn = false;
const isAdminRole = () => ['admin', 'owner'].includes(profile?.role);
const isOwnerRole = () => profile?.role === 'owner';
const hasCo = () => !!(profile?.company && company?.active);

function watchCompany(cid) {
  if (cid === coId) return;
  coId = cid; company = null;
  if (unsubCo) try { unsubCo(); } catch {}
  unsubCo = null;
  if (!cid) return;
  unsubCo = onSnapshot(doc(db, 'companies', cid), (s) => {
    company = s.exists() ? { id: cid, ...s.data() } : { id: cid, name: '', active: false };
    route();
  }, () => { company = { id: cid, name: '', active: false }; route(); });
}
function message(title, text) {
  stopApp(); show('pendingView');
  $('pendTitle').textContent = title; $('pendText').textContent = text;
}
function route() {
  if (!profile) return;
  if (profile.status !== 'active') return message(profile.status === 'deleted' ? 'Ο λογαριασμός έχει διαγραφεί' : 'Ο λογαριασμός είναι ανενεργός', 'Επικοινώνησε με τον υπεύθυνό σου.');
  const cid = profile.company || '';
  watchCompany(cid);
  if (!cid) { if (isOwnerRole()) return startApp(); stopApp(); show('joinView'); return; }
  if (!company) return; // περιμένω την εταιρεία
  if (!company.active && !isOwnerRole()) return message(`Η πρόσβαση της εταιρείας «${company.name || ''}» είναι κλειδωμένη`, 'Τα δεδομένα σας είναι ασφαλή και δεν έχει χαθεί τίποτα. Επικοινώνησε με τον υπεύθυνό σου.');
  startApp();
}

onAuthStateChanged(auth, (u) => {
  user = u; profile = null;
  stopApp(); watchCompany('');
  if (unsubMe) try { unsubMe(); } catch {}
  unsubMe = null;
  if (!u) { show('authView'); setMode('login'); return; }
  show('boot');
  let created = false;
  unsubMe = onSnapshot(doc(db, 'users', u.uid), async (s) => {
    if (!s.exists()) {
      if (s.metadata.fromCache) return; // περίμενε απάντηση server
      if (!created) { created = true; try { await ensureProfile(u); } catch {} }
      return;
    }
    profile = s.data();
    route();
  }, () => message('Δεν φορτώθηκε ο λογαριασμός', 'Δοκίμασε ξανά σε λίγο.'));
});

// ---------- Εφαρμογή ----------
function renderWho() {
  const role = profile.role === 'owner' ? ' (ιδιοκτήτης)' : profile.role === 'admin' ? ' (διαχειριστής)' : '';
  $('who').textContent = profile.name + role + (company?.name ? ' · ' + company.name : '');
  $('navAdmin').hidden = !(isAdminRole() && hasCo());
  $('navOwner').hidden = !isOwnerRole();
  $('navWork').hidden = $('navHist').hidden = !hasCo();
  $('accName').textContent = profile.name; $('accEmail').textContent = user.email || '';
}
function startApp() {
  show('appView');
  renderWho();
  const key = (profile.company || '') + '|' + hasCo();
  if (started !== key) {
    started = key;
    if (hasCo()) {
      if (!cacheOk) $('formHint').textContent = 'Προσοχή: αυτός ο browser δεν κρατά offline αντίγραφο. Μην κλείνεις την εφαρμογή χωρίς σήμα.';
      $('day').value = ymd(); $('area').value = ls.get('area', ''); $('st').value = ls.get('st', '');
      $('month').value = ymd().slice(0, 7);
      form.mode = ls.get('mode', 'one') === 'bld' ? 'bld' : 'one';
      drawForm(); listen();
    } else if (unsubRows) { try { unsubRows(); } catch {} unsubRows = null; }
    refreshSync(); obRestore(); replay();
    nav(hasCo() ? 'work' : 'owner');
  }
  if (isAdminRole() && hasCo()) { if (!adminOn || adminCo !== profile.company) { if (adminOn) stopAdmin(true); startAdmin(); } }
  else if (adminOn) stopAdmin();
  if (isOwnerRole() && !ownerOn) startOwner();
  if (!isOwnerRole() && ownerOn) stopOwner();
}
function stopApp() {
  started = null;
  if (unsubRows) try { unsubRows(); } catch {}
  unsubRows = null; rows = [];
  if (adminOn) stopAdmin();
  if (ownerOn) stopOwner();
}

$('day').onchange = () => { if (filter === 'pend') setFilter('all'); else listen(); };
$('area').oninput = (e) => ls.set('area', e.target.value);

function listen() {
  if (unsubRows) try { unsubRows(); } catch {}
  if (!$('day').value) $('day').value = ymd();
  let q;
  if (filter === 'pend') {
    const from = new Date(); from.setDate(from.getDate() - 6);
    $('dayLabel').textContent = `Ό,τι μένει από ${fmtDay(ymd(from))} έως σήμερα, με σειρά ώρας`;
    q = query(collection(db, 'visits'), where('company', '==', profile.company), where('uid', '==', user.uid), where('date', '>=', ymd(from)), where('date', '<=', ymd()));
  } else {
    $('dayLabel').textContent = fmtDay($('day').value) + ($('day').value === ymd() ? ' (σήμερα)' : '');
    q = query(collection(db, 'visits'), where('company', '==', profile.company), where('uid', '==', user.uid), where('date', '==', $('day').value));
  }
  unsubRows = onSnapshot(q, { includeMetadataChanges: true }, (s) => {
    rows = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => Array.isArray(r.visits));
    pendingIds = new Set(s.docs.filter((d) => d.metadata.hasPendingWrites).map((d) => d.id));
    render(); refreshSync();
  }, (e) => { $('syncTxt').textContent = 'Σφάλμα ανάγνωσης: ' + (e.code || e.message); });
}

const resHTML = (sel) => Object.entries(R).map(([k, l]) => `<button type="button" class="rb" data-r="${k}" aria-pressed="${sel === k}"><i class="c-${k}"></i>${l}</button>`).join('');

// ---------- Πότε να ξαναπεράσω ----------
const AGAIN = ['Πρωί', 'Μεσημέρι', 'Απόγευμα', 'Βράδυ'];
const AGAIN_T = { 'Πρωί': '09:00', 'Μεσημέρι': '12:00', 'Απόγευμα': '17:00', 'Βράδυ': '20:00' };
const isTime = (s) => /^\d\d:\d\d$/.test(s || '');
const againSort = (a) => (isTime(a) ? a : AGAIN_T[a] || '99:99');
const againHTML = (sel) => AGAIN.map((a) => `<button type="button" class="chip" data-a="${a}" aria-pressed="${sel === a}">${a}</button>`).join('')
  + `<input class="in" type="time" data-at value="${isTime(sel) ? sel : ''}" aria-label="Συγκεκριμένη ώρα" style="width:auto;min-height:40px;padding:6px 10px">`;
function bindAgain(box, get, set) {
  box.onclick = (e) => { const b = e.target.closest('[data-a]'); if (!b) return; set(get() === b.dataset.a ? '' : b.dataset.a); box.innerHTML = againHTML(get()); };
  box.onchange = (e) => { if (e.target.matches('[data-at]')) { set(e.target.value || ''); box.innerHTML = againHTML(get()); } };
}

// ---------- Φόρμα: ένα σπίτι ή πολυκατοικία ----------
const LET = 'ΑΒΓΔΕΖΗΘΙΚ';
function buildingUnits() {
  const F = +$('bF').value, flats = +$('bA').value, units = [];
  for (let f = $('bG').checked ? 0 : 1; f <= F; f++) {
    const base = f === 0 ? 'Ισόγειο' : f + 'ος';
    if (flats === 1) units.push(base); else for (let k = 0; k < flats; k++) units.push(base + ' ' + LET[k]);
  }
  return units;
}
function drawForm() {
  [...$('modeTabs').children].forEach((t) => t.setAttribute('aria-pressed', t.dataset.m === form.mode));
  $('oneOnly').hidden = form.mode !== 'one'; $('bldOnly').hidden = form.mode !== 'bld';
  $('unChips').innerHTML = UNITS.map((u) => `<button type="button" class="chip" data-u="${u}" aria-pressed="${form.unit === u}">${u}</button>`).join('');
  $('resBtns').innerHTML = resHTML(form.res);
  $('againWrap').hidden = !OPEN.includes(form.res);
  $('againF').innerHTML = againHTML(form.again);
  $('noteChips').innerHTML = NOTES.map((n) => `<button type="button" class="chip" data-n="${n}">${n}</button>`).join('');
  check();
}
function check() {
  const addr = $('st').value.trim() && $('no').value.trim();
  if (form.mode === 'bld') {
    const u = buildingUnits();
    $('bPrev').textContent = u.length ? `${u.length} γραμμές: ${u.join(', ')}` : 'Διάλεξε τουλάχιστον έναν όροφο.';
    $('saveBtn').textContent = `Φτιάξε ${u.length} γραμμές`;
    $('saveBtn').disabled = !addr || !u.length;
  } else {
    $('saveBtn').textContent = 'Καταχώριση';
    $('saveBtn').disabled = !(addr && form.res);
  }
}
$('modeTabs').onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; form.mode = b.dataset.m; ls.set('mode', form.mode); drawForm(); };
['bF', 'bA', 'bG'].forEach((id) => { $(id).onchange = check; });
$('unChips').onclick = (e) => { const b = e.target.closest('[data-u]'); if (!b) return; form.unit = form.unit === b.dataset.u ? '' : b.dataset.u; $('un').value = ''; drawForm(); };
$('un').oninput = () => { if (form.unit) { form.unit = ''; drawForm(); } };
$('resBtns').onclick = (e) => { const b = e.target.closest('[data-r]'); if (!b) return; form.res = b.dataset.r; if (!OPEN.includes(form.res)) form.again = ''; drawForm(); };
bindAgain($('againF'), () => form.again, (v) => { form.again = v; });
$('noteChips').onclick = (e) => { const b = e.target.closest('[data-n]'); if (!b) return; const t = $('nt'); t.value = (t.value.trim() ? t.value.trim() + ', ' : '') + b.dataset.n; };
$('st').oninput = check; $('no').oninput = check;

const newId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
const recent = new Map(); // γραμμές αυτής της συνεδρίας, μέχρι να έρθουν από τη βάση
const pool = () => { const m = new Map(recent); for (const r of rows) m.set(r.id, r); return [...m.values()]; };
const baseRow = (now, unit) => ({
  uid: user.uid, company: profile.company, worker: profile.name, date: $('day').value || ymd(), area: $('area').value.trim(),
  street: $('st').value.trim(), num: $('no').value.trim(), unit, visits: [], notes: '', again: '',
  deleted: false, rev: 1, clientCreated: now.getTime(),
});
$('saveBtn').onclick = () => {
  const now = new Date();
  if (form.mode === 'bld') {
    const made = buildingUnits().map((u, i) => { const r = baseRow(new Date(now.getTime() + i), u); r.id = newId(); return r; });
    for (const r of made) { const { id, ...row } = r; persist(id, row, 'create'); recent.set(id, r); }
    ls.set('st', made[0].street);
    $('no').value = ''; check();
    $('formHint').textContent = `✓ ${made[0].street} ${made[0].num}: ${made.length} γραμμές. Πάτα «Αποθήκευση & επόμενο» για να πας όροφο-όροφο.`;
    if (filter === 'pend') setFilter('all');
    openSheet(made[0].id);
    return;
  }
  const row = baseRow(now, form.unit || $('un').value.trim());
  row.visits = [{ r: form.res, t: hm(now), ms: now.getTime(), uid: user.uid, w: profile.name }];
  row.notes = $('nt').value.trim();
  row.again = OPEN.includes(form.res) ? form.again : '';
  const id = newId();
  persist(id, row, 'create'); recent.set(id, { id, ...row });
  ls.set('st', row.street);
  $('no').value = ''; $('un').value = ''; $('nt').value = ''; form = { ...form, unit: '', res: '', again: '' }; drawForm();
  $('formHint').textContent = `✓ ${row.street} ${row.num} καταχωρίστηκε (${row.visits[0].t})`;
  $('no').focus();
};

const last = (r) => r.visits[r.visits.length - 1]?.r;
const isOpen = (r) => r.visits.length === 0 || (OPEN.includes(last(r)) && r.visits.length < 4);
const byTime = (a, b) => (a.clientCreated || 0) - (b.clientCreated || 0);
const visited = (r) => r.visits.length > 0;
const shortDay = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;

function render() {
  const live = pool().filter((r) => !r.deleted && (filter === 'pend' || r.date === ($('day').value || ymd()))).sort(byTime);
  const num = new Map(live.map((r, i) => [r.id, i + 1]));
  const q = $('q').value.trim().toLowerCase();
  let v = live.filter((r) => filter === 'all' || (filter === 'pend' && isOpen(r)) || (filter === 'done' && !isOpen(r)));
  if (q) v = v.filter((r) => [r.street, r.num, r.unit, r.notes, r.area].join(' ').toLowerCase().includes(q));
  if (filter === 'pend') v.sort((a, b) => againSort(a.again).localeCompare(againSort(b.again)) || (a.date < b.date ? -1 : a.date > b.date ? 1 : byTime(a, b)));
  const vis = live.filter(visited), cnt = (k) => vis.filter((r) => last(r) === k).length, todo = live.length - vis.length;
  $('tally').innerHTML = filter === 'pend'
    ? `<span>Να ξαναπεράσω <b>${v.length}</b> (τελευταίες 7 μέρες)</span><span>Με ώρα <b>${v.filter((r) => r.again).length}</b></span>`
    : `<span>Σπίτια <b>${vis.length}</b></span><span>Επαφές <b>${vis.filter((r) => r.visits.some((x) => CONTACT.includes(x.r))).length}</b></span><span class="t-sale">Πωλήσεις <b>${cnt('sale')}</b></span><span class="t-int">Ενδιαφέρον <b>${cnt('int')}</b></span><span>Να ξαναπεράσω <b>${vis.filter(isOpen).length}</b></span>${todo ? `<span>Χωρίς επίσκεψη <b>${todo}</b></span>` : ''}`;
  $('list').innerHTML = v.length ? v.map((r) => `<li class="it" data-id="${esc(r.id)}" tabindex="0">
    <span class="n">${filter === 'pend' ? shortDay(r.date) : num.get(r.id)}</span>
    <span class="ad">${esc(r.street)} ${esc(r.num)}${r.unit ? `<small>${esc(r.unit)}</small>` : ''}</span>
    <span class="dots">${[0, 1, 2, 3].map((i) => { const x = r.visits[i]; return x && R[x.r] ? `<span class="dot f c-${x.r}" title="${i + 1}η: ${esc(R[x.r])} ${esc(x.t)}">${i + 1}</span>` : '<span class="dot"></span>'; }).join('')}</span>
    <span class="sub">${visited(r) ? esc(r.visits[0].t) : 'χωρίς επίσκεψη ακόμα'}${R[last(r)] ? ` · <span class="t-${last(r)}">${R[last(r)]}</span>` : ''}${isOpen(r) && r.again ? ` · <span class="when">⏰ ${esc(r.again)}</span>` : ''}${r.notes ? ' · ' + esc(r.notes) : ''}${pendingIds.has(r.id) ? ' · <span class="pend">στη συσκευή, περιμένει σήμα</span>' : ''}</span>
  </li>`).join('') : `<li class="empty">${filter === 'pend' ? 'Τίποτα για ξαναπέρασμα. 👍' : live.length ? 'Τίποτα με αυτό το φίλτρο.' : 'Καμία καταγραφή για αυτή τη μέρα ακόμα.'}</li>`;
  $('streets').innerHTML = [...new Set(live.map((r) => r.street))].map((s) => `<option value="${esc(s)}">`).join('');
}
$('q').oninput = render;
function setFilter(f) {
  const was = filter; filter = f;
  [...$('tabs').children].forEach((t) => t.setAttribute('aria-pressed', t.dataset.f === f));
  if ((was === 'pend') !== (f === 'pend')) listen(); else render();
}
$('tabs').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) setFilter(b.dataset.f); };

// ---------- Καρτέλα σπιτιού: νέα επίσκεψη, διορθώσεις, επόμενο ----------
let curList = null, curAgain = '';
function nextOf(r) {
  const same = curList.filter((x) => !x.deleted && x.id !== r.id && x.street === r.street && x.num === r.num && x.date === r.date && !visited(x)).sort(byTime);
  return same.find((x) => (x.clientCreated || 0) > (r.clientCreated || 0)) || same[0] || null;
}
function openSheet(id, list) {
  curList = list || pool();
  cur = curList.find((r) => r.id === id); if (!cur) return; curRes = ''; curAgain = cur.again || '';
  $('shT').textContent = `${cur.street} ${cur.num}${cur.unit ? ' · ' + cur.unit : ''}`;
  const opts = (sel) => Object.entries(R).map(([k, l]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${l}</option>`).join('');
  $('shV').innerHTML = `<p class="hint" style="margin:0 0 6px">${esc(fmtDay(cur.date))}${cur.area ? ' · ' + esc(cur.area) : ''}${cur.worker && cur.uid !== user.uid ? ' · ' + esc(cur.worker) : ''}</p>`
    + cur.visits.map((x, i) => `<div class="vrow"><b>${i + 1}η</b><select class="in vsel" data-i="${i}" aria-label="Αποτέλεσμα ${i + 1}ης επίσκεψης">${opts(x.r)}</select><span class="hint" style="margin:0;white-space:nowrap">${esc(x.ms ? fmtDT(x.ms) : x.t)}${x.e ? ' · διορθ.' : ''}</span></div>`).join('');
  $('eSt').value = cur.street; $('eNo').value = cur.num; $('eUn').value = cur.unit || '';
  $('shEdit').open = false;
  const n = cur.visits.length;
  $('nextL').textContent = n < 4 ? `Αποτέλεσμα ${n + 1}ης επίσκεψης (τώρα, ${hm()})` : 'Έγιναν και οι 4 επισκέψεις';
  $('shRes').innerHTML = n < 4 ? resHTML('') : '';
  drawSheetAgain();
  $('shN').value = cur.notes || '';
  $('shMsg').textContent = '';
  $('shDel').textContent = 'Διαγραφή';
  const nx = nextOf(cur);
  $('shNext').hidden = !nx; if (nx) $('shNext').textContent = `Αποθήκευση & επόμενο (${nx.unit || nx.num})`;
  $('ov').classList.add('on'); $('ov').querySelector('.sh').scrollTop = 0;
}
function drawSheetAgain() {
  const show = OPEN.includes(curRes || (cur.visits.length ? last(cur) : ''));
  $('shAgainWrap').hidden = !show;
  $('shAgain').innerHTML = againHTML(curAgain);
}
const closeSheet = () => { $('ov').classList.remove('on'); cur = null; };
const listOpen = (e) => { const li = e.target.closest('[data-id]'); if (li) openSheet(li.dataset.id); };
$('list').onclick = listOpen;
$('list').onkeydown = (e) => { if (e.key === 'Enter') listOpen(e); };
$('shRes').onclick = (e) => { const b = e.target.closest('[data-r]'); if (!b) return; curRes = curRes === b.dataset.r ? '' : b.dataset.r; $('shRes').innerHTML = resHTML(curRes); drawSheetAgain(); };
bindAgain($('shAgain'), () => curAgain, (v) => { curAgain = v; });
$('shClose').onclick = closeSheet;
$('ov').onclick = (e) => { if (e.target === $('ov')) closeSheet(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) closeSheet(); });

function changed(base, mut, action) {
  const r = JSON.parse(JSON.stringify(plain(base)));
  mut(r);
  r.rev = (base.rev | 0) + 1;
  persist(base.id, r, action);
  Object.assign(base, r); // η οθόνη ενημερώνεται αμέσως, και στις λίστες διαχειριστή/ιστορικού
  if (recent.has(base.id)) recent.set(base.id, base);
  return r;
}
// Επιστρέφει true αν αποθηκεύτηκε (ή δεν υπήρχε αλλαγή), false αν υπάρχει λάθος στη φόρμα.
function saveSheet() {
  if (!cur) return true;
  const st = $('eSt').value.trim(), no = $('eNo').value.trim(), un = $('eUn').value.trim();
  if (!st || !no) { $('shEdit').open = true; $('shMsg').textContent = 'Η οδός και ο αριθμός δεν μπορούν να μείνουν κενά.'; return false; }
  const fixes = [...$('shV').querySelectorAll('select[data-i]')].map((s) => [+s.dataset.i, s.value]).filter(([i, v]) => cur.visits[i] && cur.visits[i].r !== v);
  const notes = $('shN').value.trim();
  const addrChanged = st !== cur.street || no !== cur.num || un !== (cur.unit || '');
  const finalRes = curRes || (fixes.length ? fixes[fixes.length - 1][1] : last(cur));
  const again = OPEN.includes(finalRes) ? curAgain : '';
  if (!curRes && !fixes.length && !addrChanged && notes === (cur.notes || '') && again === (cur.again || '')) return true;
  const now = new Date();
  changed(cur, (r) => {
    r.street = st; r.num = no; r.unit = un;
    for (const [i, v] of fixes) { r.visits[i].r = v; r.visits[i].e = now.getTime(); }
    if (curRes && r.visits.length < 4) r.visits.push({ r: curRes, t: hm(now), ms: now.getTime(), uid: user.uid, w: profile.name });
    r.notes = notes; r.again = again;
  }, 'update');
  render(); if (adminOn && !$('admin').hidden) renderPerf();
  return true;
}
$('shSave').onclick = () => { if (saveSheet()) closeSheet(); };
$('shNext').onclick = () => {
  if (!cur) return; const nx = nextOf(cur);
  if (!saveSheet()) return;
  if (nx) openSheet(nx.id, curList); else closeSheet();
};
$('shDel').onclick = () => {
  if (!cur) return;
  if ($('shDel').textContent !== 'Σίγουρα;') { $('shDel').textContent = 'Σίγουρα;'; return; }
  changed(cur, (r) => { r.deleted = true; }, 'delete');
  closeSheet(); render(); if (adminOn && !$('admin').hidden) renderPerf();
};

// ---------- Εξαγωγή ----------
function table(list) {
  const H = ['Α/Α', 'Ημερομηνία', 'Περιοχή', 'Υπάλληλος', 'Οδός', 'Αριθμός', 'Σπίτι', '1η ώρα', '1η', '2η ώρα', '2η', '3η ώρα', '3η', '4η ώρα', '4η', 'Τελικό', 'Ξαναπέρασμα', 'Σημειώσεις'];
  const s = [...list].sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : byTime(a, b)));
  return [H, ...s.map((r, i) => [i + 1, r.date, r.area, r.worker, r.street, r.num, r.unit,
    ...[0, 1, 2, 3].flatMap((k) => { const x = r.visits[k]; return x ? [x.t, R[x.r] || x.r] : ['', '']; }),
    R[last(r)] || (r.visits.length ? '' : 'Χωρίς επίσκεψη'), isOpen(r) ? r.again || '' : '', r.notes])];
}
const csv = (list) => '﻿' + table(list).map((r) => r.map((c) => { c = String(c ?? ''); return /[;"\n\r]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(';')).join('\r\n');
async function download(name, text) {
  if (NATIVE) {
    try {
      const f = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: name, url: f.uri });
    } catch (e) { if (!/cancel/i.test(String(e?.message))) alert('Η εξαγωγή απέτυχε: ' + (e?.message || e)); }
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
$('csvDay').onclick = () => download(`episkepseis_${$('day').value}.csv`, csv(pool().filter((r) => !r.deleted && r.date === $('day').value)));

// ---------- Διαχείριση ----------
$('navWork').onclick = () => nav('work');
$('navHist').onclick = () => { nav('hist'); loadMonth(); };
$('navAdmin').onclick = () => nav('admin');
function nav(v) {
  const map = { work: ['worker', 'navWork'], hist: ['history', 'navHist'], admin: ['admin', 'navAdmin'], owner: ['ownerView', 'navOwner'] };
  for (const [k, [view, btn]] of Object.entries(map)) { $(view).hidden = k !== v; $(btn).setAttribute('aria-pressed', k === v); }
  scrollTo(0, 0);
}

// ---------- Ιστορικό: όλη η δουλειά του υπαλλήλου, ανά μήνα και μέρα ----------
let monthRows = [];
async function loadMonth() {
  const m = $('month').value || ymd().slice(0, 7);
  $('hTally').textContent = 'Φόρτωση…';
  try {
    const s = await getDocs(query(collection(db, 'visits'), where('company', '==', profile.company), where('uid', '==', user.uid), where('date', '>=', m + '-01'), where('date', '<=', m + '-31')));
    monthRows = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => Array.isArray(r.visits) && !r.deleted);
    renderMonth(s.metadata.fromCache);
  } catch (e) { $('hTally').textContent = 'Σφάλμα: ' + (e.code || e.message); }
}
function renderMonth(fromCache) {
  const days = new Map();
  for (const r of monthRows) { if (!days.has(r.date)) days.set(r.date, []); days.get(r.date).push(r); }
  const sales = monthRows.filter((r) => last(r) === 'sale').length;
  $('hTally').innerHTML = `<span>Μέρες <b>${days.size}</b></span><span>Σπίτια <b>${monthRows.filter(visited).length}</b></span><span class="t-sale">Πωλήσεις <b>${sales}</b></span><span>Να ξαναπεράσω <b>${monthRows.filter(isOpen).length}</b></span>${fromCache ? '<span>(χωρίς σήμα: δείχνω ό,τι έχει η συσκευή)</span>' : ''}`;
  $('days').innerHTML = days.size ? [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([d, list]) => {
    const first = Math.min(...list.map((r) => r.clientCreated || Infinity)), lastT = Math.max(...list.map((r) => r.clientCreated || 0));
    return `<li class="it" data-day="${esc(d)}" tabindex="0"><span class="n">${Number(d.slice(8))}</span><span class="ad">${esc(fmtDay(d))}</span><span class="hint" style="margin:0">›</span>
      <span class="sub">${list.filter(visited).length} σπίτια · <span class="t-sale">${list.filter((r) => last(r) === 'sale').length} πωλήσεις</span> · ${list.filter(isOpen).length} να ξαναπεράσω${isFinite(first) ? ` · ${hm(new Date(first))}–${hm(new Date(lastT))}` : ''}</span></li>`;
  }).join('') : '<li class="empty">Καμία καταγραφή αυτόν τον μήνα.</li>';
}
$('month').onchange = loadMonth;
const openDay = (e) => { const li = e.target.closest('[data-day]'); if (!li) return; $('day').value = li.dataset.day; listen(); nav('work'); };
$('days').onclick = openDay;
$('days').onkeydown = (e) => { if (e.key === 'Enter') openDay(e); };
$('csvMonth').onclick = () => download(`episkepseis_${$('month').value}.csv`, csv(monthRows));

// ---------- Διαγραφή λογαριασμού (απαίτηση App Store / Google Play) ----------
$('delAcc').onclick = async () => {
  const m = $('delMsg'); m.textContent = '';
  if (Object.keys(obAll()).length) { m.textContent = 'Υπάρχουν αλλαγές που δεν έχουν σταλεί. Περίμενε να βρεις σήμα.'; return; }
  if (!navigator.onLine) { m.textContent = 'Χρειάζεται σύνδεση στο internet.'; return; }
  if ($('delAcc').dataset.sure !== '1') { $('delAcc').dataset.sure = '1'; $('delAcc').textContent = 'Σίγουρα; Πάτα ξανά για διαγραφή'; return; }
  $('delAcc').disabled = true;
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, $('delPass').value));
    await updateDoc(doc(db, 'users', user.uid), { name: 'Διαγραμμένος χρήστης', email: '', status: 'deleted' });
    await deleteUser(user);
  } catch (e) {
    m.textContent = ERR[e.code] || 'Δεν έγινε: ' + (e.code || e.message);
    $('delAcc').disabled = false; $('delAcc').dataset.sure = ''; $('delAcc').textContent = 'Οριστική διαγραφή λογαριασμού';
  }
};
let adminCo = '';
function stopAdmin(keepView) {
  adminOn = false; try { unsubUsers && unsubUsers(); } catch {} unsubUsers = null; pickW = '';
  if (!keepView && !$('admin').hidden) nav(hasCo() ? 'work' : 'owner');
}
function startAdmin() {
  adminOn = true; adminCo = profile.company;
  const d = new Date(); const mon = new Date(d); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  $('from').value = ymd(mon); $('to').value = ymd(d);
  unsubUsers = onSnapshot(query(collection(db, 'users'), where('company', '==', profile.company)), (s) => { users = s.docs.map((x) => ({ id: x.id, ...x.data() })); renderUsers(); });
  loadRange();
}
async function loadRange() {
  $('aTally').textContent = 'Φόρτωση…';
  try {
    const s = await getDocs(query(collection(db, 'visits'), where('company', '==', profile.company), where('date', '>=', $('from').value), where('date', '<=', $('to').value)));
    adminRows = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => Array.isArray(r.visits));
    renderPerf();
  } catch (e) { $('aTally').textContent = 'Σφάλμα: ' + (e.code || e.message); }
}
$('loadRange').onclick = loadRange;
$('csvRange').onclick = () => download(`episkepseis_${$('from').value}_${$('to').value}.csv`, csv(adminRows.filter((r) => !r.deleted)));

function renderPerf() {
  const live = adminRows.filter((r) => !r.deleted && visited(r));
  const by = new Map();
  for (const r of live) {
    const k = r.uid; if (!by.has(k)) by.set(k, { uid: k, name: r.worker, homes: 0, visits: 0, contact: 0, sale: 0, int: 0, no: 0, open: 0, days: new Set() });
    const o = by.get(k);
    o.homes++; o.visits += r.visits.length; o.days.add(r.date);
    if (r.visits.some((x) => CONTACT.includes(x.r))) o.contact++;
    if (last(r) === 'sale') o.sale++; if (last(r) === 'int') o.int++; if (last(r) === 'no') o.no++;
    if (isOpen(r)) o.open++;
  }
  const list = [...by.values()].sort((a, b) => b.sale - a.sale || b.homes - a.homes);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
  const tot = list.reduce((t, o) => { for (const k of ['homes', 'visits', 'contact', 'sale', 'int', 'open']) t[k] += o[k]; return t; }, { homes: 0, visits: 0, contact: 0, sale: 0, int: 0, open: 0 });
  $('aTally').innerHTML = `<span>Σπίτια <b>${tot.homes}</b></span><span>Επαφές <b>${tot.contact}</b> (${pct(tot.contact, tot.homes)})</span><span class="t-sale">Πωλήσεις <b>${tot.sale}</b> (${pct(tot.sale, tot.homes)} των σπιτιών)</span><span class="t-int">Ενδιαφέρον <b>${tot.int}</b></span><span>Να ξαναπεράσουν <b>${tot.open}</b></span>`;
  const H = ['Υπάλληλος', 'Μέρες', 'Σπίτια', 'Επισκέψεις', 'Επαφές', 'Πωλήσεις', 'Ενδιαφέρον', 'Άρνηση', 'Εκκρεμή', 'Πώληση / σπίτια', 'Πώληση / επαφές'];
  $('perf').innerHTML = `<thead><tr>${H.map((h, i) => `<th class="${i ? 'num' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${list.length ? list.map((o) => {
    const c = [esc(o.name), o.days.size, o.homes, o.visits, o.contact, o.sale, o.int, o.no, o.open, pct(o.sale, o.homes), pct(o.sale, o.contact)];
    return `<tr data-w="${esc(o.uid)}" class="pick${o.uid === pickW ? ' on' : ''}" tabindex="0">${c.map((v, i) => `<td class="${i ? 'num' : ''}" data-l="${H[i]}">${v}</td>`).join('')}</tr>`;
  }).join('') : `<tr><td colspan="${H.length}" class="empty">Καμία καταγραφή σε αυτό το διάστημα.</td></tr>`}</tbody>`;
  renderWorkerList();
  const del = adminRows.filter((r) => r.deleted);
  $('trash').innerHTML = del.length ? del.map((r) => `<li class="it" data-id="${esc(r.id)}"><span class="n">↺</span><span class="ad">${esc(r.street)} ${esc(r.num)}<small>${esc(r.unit)}</small></span><button class="ghost" data-restore="${esc(r.id)}">Επαναφορά</button><span class="sub">${esc(r.date)} · ${esc(r.worker)}${r.notes ? ' · ' + esc(r.notes) : ''}</span></li>`).join('') : '<li class="empty">Καμία.</li>';
}
// Ο διαχειριστής πατά έναν υπάλληλο → τα σπίτια του, ανά μέρα. Πάτημα σε σπίτι → η καρτέλα του (με διορθώσεις).
const pickRow = (e) => { const tr = e.target.closest('[data-w]'); if (!tr) return; pickW = pickW === tr.dataset.w ? '' : tr.dataset.w; renderPerf(); if (pickW) $('wList').scrollIntoView({ block: 'nearest' }); };
$('perf').onclick = pickRow;
$('perf').onkeydown = (e) => { if (e.key === 'Enter') pickRow(e); };
function renderWorkerList() {
  const mine = adminRows.filter((r) => !r.deleted && r.uid === pickW).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : byTime(a, b)));
  $('wBox').hidden = !pickW;
  if (!pickW) return;
  $('wTitle').textContent = `Σπίτια: ${mine[0]?.worker || ''}`;
  let lastDay = '';
  $('wList').innerHTML = mine.length ? mine.map((r) => {
    const head = r.date !== lastDay ? `<li class="dayhead">${esc(fmtDay(r.date))}</li>` : ''; lastDay = r.date;
    return head + `<li class="it" data-id="${esc(r.id)}" tabindex="0"><span class="n">${visited(r) ? esc(r.visits[0].t) : '—'}</span><span class="ad">${esc(r.street)} ${esc(r.num)}${r.unit ? `<small>${esc(r.unit)}</small>` : ''}</span>
      <span class="dots">${[0, 1, 2, 3].map((i) => { const x = r.visits[i]; return x && R[x.r] ? `<span class="dot f c-${x.r}">${i + 1}</span>` : '<span class="dot"></span>'; }).join('')}</span>
      <span class="sub">${R[last(r)] ? `<span class="t-${last(r)}">${R[last(r)]}</span>` : 'χωρίς επίσκεψη'}${r.notes ? ' · ' + esc(r.notes) : ''}</span></li>`;
  }).join('') : '<li class="empty">Καμία καταγραφή.</li>';
}
const wOpen = (e) => { const li = e.target.closest('[data-id]'); if (li) openSheet(li.dataset.id, adminRows); };
$('wList').onclick = wOpen;
$('wList').onkeydown = (e) => { if (e.key === 'Enter') wOpen(e); };

$('trash').onclick = (e) => {
  const b = e.target.closest('[data-restore]'); if (!b) return;
  const r = adminRows.find((x) => x.id === b.dataset.restore); if (!r) return;
  changed(r, (x) => { x.deleted = false; }, 'restore');
  renderPerf();
};

const ST = { active: 'Ενεργός', blocked: 'Ανενεργός', deleted: 'Διέγραψε λογαριασμό' };
function renderUsers() {
  const order = { active: 0, blocked: 1, deleted: 2 };
  const list = [...users].sort((a, b) => order[a.status] - order[b.status] || String(a.name).localeCompare(String(b.name), 'el'));
  const H = ['Όνομα', 'Email', 'Κατάσταση', 'Ρόλος', ''];
  $('users').innerHTML = `<thead><tr>${H.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${list.map((u) => {
    const self = u.id === user.uid;
    const acts = self ? '<span class="hint">εσύ</span>' : (u.status === 'deleted' || u.role === 'owner') ? '' : [
      u.status === 'blocked' ? `<button class="ghost" data-u="${esc(u.id)}" data-s="active">Ενεργοποίηση</button>` : '',
      u.status === 'active' ? `<button class="ghost" data-u="${esc(u.id)}" data-s="blocked">Απενεργοποίηση</button>` : '',
      u.status === 'active' ? `<button class="ghost" data-u="${esc(u.id)}" data-role="${u.role === 'admin' ? 'worker' : 'admin'}">${u.role === 'admin' ? 'Αφαίρεση διαχειριστή' : 'Κάνε διαχειριστή'}</button>` : '',
    ].join(' ');
    return `<tr><td data-l="Όνομα"><b>${esc(u.name)}</b></td><td data-l="Email">${esc(u.email)}</td><td data-l="Κατάσταση" class="${u.status === 'blocked' ? 't-no' : ''}">${ST[u.status] || esc(u.status)}</td><td data-l="Ρόλος">${u.role === 'owner' ? 'Ιδιοκτήτης' : u.role === 'admin' ? 'Διαχειριστής' : 'Υπάλληλος'}</td><td data-l="">${acts}</td></tr>`;
  }).join('')}</tbody>`;
}
$('users').onclick = async (e) => {
  const b = e.target.closest('[data-u]'); if (!b) return;
  b.disabled = true;
  try {
    await updateDoc(doc(db, 'users', b.dataset.u), b.dataset.s ? { status: b.dataset.s } : { role: b.dataset.role });
  } catch (err) { b.textContent = 'Απέτυχε (' + (err.code || '') + ')'; }
};

// ---------- Ιδιοκτήτης: εταιρείες, κωδικοί, χρήστες για χρέωση ----------
let unsubCos = null, unsubAllUsers = null, cos = [], allUsers = [], monthActive = null;
$('navOwner').onclick = () => nav('owner');
function startOwner() {
  ownerOn = true;
  $('oMonth').value = ymd().slice(0, 7);
  unsubCos = onSnapshot(collection(db, 'companies'), (s) => { cos = s.docs.map((d) => ({ id: d.id, ...d.data() })); renderOwner(); }, (e) => { $('oMsg').textContent = 'Σφάλμα: ' + (e.code || e.message); });
  unsubAllUsers = onSnapshot(collection(db, 'users'), (s) => { allUsers = s.docs.map((d) => ({ id: d.id, ...d.data() })); renderOwner(); });
}
function stopOwner() {
  ownerOn = false;
  for (const f of [unsubCos, unsubAllUsers]) try { f && f(); } catch {}
  unsubCos = unsubAllUsers = null; cos = []; allUsers = []; monthActive = null;
  if (!$('ownerView').hidden) nav('work');
}
function genCode() {
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ', a = new Uint32Array(5); crypto.getRandomValues(a);
  let s = ''; for (let i = 0; i < 4; i++) s += L[a[i] % L.length];
  return s + '-' + String(a[4] % 10000).padStart(4, '0');
}
$('oCreate').onclick = async () => {
  const name = $('oName').value.trim(), m = $('oMsg');
  if (!name) { m.textContent = 'Γράψε το όνομα της εταιρείας.'; return; }
  if (!navigator.onLine) { m.textContent = 'Χρειάζεται σύνδεση στο internet.'; return; }
  $('oCreate').disabled = true; m.textContent = '';
  try {
    let code = genCode();
    for (let i = 0; i < 5 && (await getDoc(doc(db, 'codes', code))).exists(); i++) code = genCode();
    const cid = newId();
    await setDoc(doc(db, 'companies', cid), { name: name.slice(0, 80), active: true, code, created: serverTimestamp() });
    await setDoc(doc(db, 'codes', code), { cid });
    $('oName').value = '';
    m.className = 'msg good'; m.textContent = `✓ «${name}» — κωδικός ${code}. Δώσ' τον στους υπαλλήλους της για την εγγραφή.`;
  } catch (e) { m.className = 'msg bad'; m.textContent = 'Δεν έγινε: ' + (e.code || e.message); }
  $('oCreate').disabled = false;
};
async function countMonth() {
  const mo = $('oMonth').value || ymd().slice(0, 7);
  $('oCount').disabled = true; $('oCount').textContent = 'Μέτρηση…';
  try {
    const s = await getDocs(query(collection(db, 'visits'), where('date', '>=', mo + '-01'), where('date', '<=', mo + '-31')));
    monthActive = { mo, by: new Map() };
    for (const d of s.docs) { const r = d.data(); if (r.deleted || !Array.isArray(r.visits) || !r.visits.length) continue; if (!monthActive.by.has(r.company)) monthActive.by.set(r.company, new Set()); monthActive.by.get(r.company).add(r.uid); }
  } catch (e) { $('oMsg').textContent = 'Σφάλμα μέτρησης: ' + (e.code || e.message); }
  $('oCount').disabled = false; $('oCount').textContent = 'Μέτρηση ενεργών';
  renderOwner();
}
$('oCount').onclick = countMonth;
$('oMonth').onchange = () => { monthActive = null; renderOwner(); };
function renderOwner() {
  const H = ['Εταιρεία', 'Κωδικός', 'Κατάσταση', 'Χρήστες', `Ενεργοί ${monthActive ? monthActive.mo.slice(5) + '/' + monthActive.mo.slice(0, 4) : 'τον μήνα'}`, ''];
  const list = [...cos].sort((a, b) => (b.active - a.active) || String(a.name).localeCompare(String(b.name), 'el'));
  $('oTable').innerHTML = `<thead><tr>${H.map((h, i) => `<th class="${i === 3 || i === 4 ? 'num' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${list.length ? list.map((c) => {
    const us = allUsers.filter((u) => u.company === c.id && u.status === 'active').length;
    const act = monthActive ? (monthActive.by.get(c.id)?.size || 0) : '—';
    const mine = profile.company === c.id;
    return `<tr><td data-l="Εταιρεία"><b>${esc(c.name)}</b>${mine ? ' <span class="hint">(εσύ)</span>' : ''}</td>
      <td data-l="Κωδικός"><code>${esc(c.code)}</code> <button class="link" data-copy="${esc(c.code)}">Αντιγραφή</button></td>
      <td data-l="Κατάσταση" class="${c.active ? 't-sale' : 't-no'}">${c.active ? 'Ενεργή' : 'Κλειδωμένη'}</td>
      <td data-l="Χρήστες" class="num">${us}</td><td data-l="Ενεργοί" class="num">${act}</td>
      <td data-l="">${c.active ? `<button class="ghost" data-lock="${esc(c.id)}">Κλείδωμα</button>` : `<button class="ghost" data-unlock="${esc(c.id)}">Ενεργοποίηση</button>`}
        ${mine ? '' : `<button class="ghost" data-join="${esc(c.id)}">Μπες εδώ</button>`}</td></tr>`;
  }).join('') : `<tr><td colspan="${H.length}" class="empty">Καμία εταιρεία ακόμα. Φτιάξε την πρώτη παραπάνω.</td></tr>`}</tbody>`;
  const tot = allUsers.filter((u) => u.status === 'active' && u.company).length;
  $('oTally').innerHTML = `<span>Εταιρείες <b>${cos.length}</b></span><span>Ενεργές <b>${cos.filter((c) => c.active).length}</b></span><span>Χρήστες <b>${tot}</b></span>${monthActive ? `<span>Ενεργοί ${monthActive.mo.slice(5)}/${monthActive.mo.slice(0, 4)} <b>${[...monthActive.by.values()].reduce((n, s) => n + s.size, 0)}</b></span>` : ''}`;
}
$('oTable').onclick = async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const m = $('oMsg'); m.className = 'msg bad'; m.textContent = '';
  try {
    if (b.dataset.copy) { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = '✓ Αντιγράφηκε'; return; }
    if (b.dataset.lock) {
      if (b.textContent !== 'Σίγουρα;') { b.textContent = 'Σίγουρα;'; return; }
      await updateDoc(doc(db, 'companies', b.dataset.lock), { active: false });
    }
    if (b.dataset.unlock) await updateDoc(doc(db, 'companies', b.dataset.unlock), { active: true });
    if (b.dataset.join) await updateDoc(doc(db, 'users', user.uid), { company: b.dataset.join, code: '' });
  } catch (err) { m.textContent = 'Δεν έγινε: ' + (err.code || err.message); }
};
