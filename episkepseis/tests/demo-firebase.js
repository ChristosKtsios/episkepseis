try { if (localStorage.getItem('demo_ver') !== '3') { localStorage.removeItem('demo_db'); localStorage.removeItem('demo_user'); localStorage.setItem('demo_ver', '3'); } } catch {}
// Ψεύτικο Firebase στη μνήμη, ΜΟΝΟ για έλεγχο/επίδειξη στον browser.
const store = new Map(); // path -> data
const subs = new Set();
const authSubs = new Set();
let currentUser = null;
try { currentUser = JSON.parse(localStorage.getItem('demo_user')); } catch {}
const M = (window.__mock = { store, offline: false, reject: false, queue: [], users: {} });
const LS0 = 0;
const LS = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
{ const saved = LS.get('demo_db'); if (saved) { for (const [k, v] of saved.store) store.set(k, v); M.users = saved.users || {}; } }
if (!store.has('companies/demo')) {
  store.set('companies/demo', { name: 'Δοκιμαστική ΑΕ', active: true, code: 'DEMO-2026', created: Date.now() });
  store.set('codes/DEMO-2026', { cid: 'demo' });
  store.set('companies/demo2', { name: 'Άλλη Εταιρεία (δείγμα)', active: true, code: 'BETA-4821', created: Date.now() });
  store.set('codes/BETA-4821', { cid: 'demo2' });
}
const save = () => LS.set('demo_db', { store: [...store.entries()], users: M.users });
const p2 = (n) => String(n).padStart(2, '0');
const dstr = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
function seed(uid, name) {
  const streets = ['Εγνατίας', 'Τσιμισκή', 'Μητροπόλεως', 'Αγίας Σοφίας', 'Ερμού'];
  const units = ['Ισόγειο', '1ος', '2ος', '3ος', '4ος', 'Μονοκατοικία'];
  const res = ['cl', 'no', 'sale', 'int', 'cl', 'cust', 'oth', 'ag', 'no', 'na', 'cl', 'sale'];
  const notes = ['', 'Vodafone', '', 'Δεν ενδιαφέρεται', 'Ξαναπέρασε απόγευμα', '', 'Cosmote', '', 'Nova', ''];
  let n = 0;
  const mk = (owner, wname, back, count) => {
    const day = new Date(); day.setDate(day.getDate() - back);
    for (let i = 0; i < count; i++) {
      const t = new Date(day); t.setHours(10, 5 + i * 11, 0, 0);
      const r = res[(i + back * 3 + owner.length) % res.length];
      const visits = [{ r, t: p2(t.getHours()) + ':' + p2(t.getMinutes()), ms: t.getTime(), uid: owner, w: wname }];
      if (r === 'cl' && i % 2 === 0 && back > 0) { const t2 = new Date(t); t2.setHours(18, 10 + i); visits.push({ r: i % 4 ? 'int' : 'sale', t: '18:' + p2(10 + i), ms: t2.getTime(), uid: owner, w: wname }); }
      store.set('visits/demo' + (n++), { uid: owner, company: 'demo', worker: wname, date: dstr(day), area: 'Κέντρο Θεσσαλονίκης', street: streets[(i >> 2) % streets.length], num: String(10 + 2 * (i % 4)), unit: units[i % units.length], visits, notes: notes[i % notes.length], again: ['int', 'cl', 'ag'].includes(visits[visits.length - 1].r) && visits.length < 4 ? ['Απόγευμα', '18:30', '', 'Βράδυ'][i % 4] : '', deleted: false, rev: 1, clientCreated: t.getTime(), created: t.getTime(), updated: t.getTime() });
    }
  };
  mk(uid, name, 0, 7); mk(uid, name, 1, 14); mk(uid, name, 2, 11); mk(uid, name, 5, 16);
  store.set('users/demo-nikos', { name: 'Νίκος Κ. (δείγμα)', email: 'nikos@demo.gr', role: 'worker', status: 'active', company: 'demo', created: Date.now() });
  store.set('users/demo-eleni', { name: 'Ελένη Μ. (δείγμα)', email: 'eleni@demo.gr', role: 'worker', status: 'active', company: 'demo', created: Date.now() });
  mk('demo-nikos', 'Νίκος Κ. (δείγμα)', 0, 9); mk('demo-nikos', 'Νίκος Κ. (δείγμα)', 1, 12);
  mk('demo-eleni', 'Ελένη Μ. (δείγμα)', 0, 5); mk('demo-eleni', 'Ελένη Μ. (δείγμα)', 2, 15);
}

export const initializeApp = (c) => ({ c });
export const getAuth = () => ({});
export const onAuthStateChanged = (_a, cb) => { authSubs.add(cb); setTimeout(() => cb(currentUser), 0); return () => authSubs.delete(cb); };
const setUser = (u) => { currentUser = u; LS.set('demo_user', u); authSubs.forEach((cb) => cb(u)); };
export const signInWithEmailAndPassword = async (_a, email, pass) => {
  const u = M.users[email]; if (!u || u.pass !== pass) throw { code: 'auth/invalid-credential' };
  setUser({ uid: u.uid, email }); return { user: currentUser };
};
export const createUserWithEmailAndPassword = async (_a, email, pass) => {
  if (M.users[email]) throw { code: 'auth/email-already-in-use' };
  if (pass.length < 6) throw { code: 'auth/weak-password' };
  M.users[email] = { uid: 'u' + Object.keys(M.users).length, pass };
  setUser({ uid: M.users[email].uid, email }); return { user: currentUser };
};
export const sendPasswordResetEmail = async () => {};
export const signOut = async () => setUser(null);

export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const serverTimestamp = () => ({ __ts: true });
export const doc = (_db, ...parts) => {
  if (_db && _db.__col) return { path: _db.path + '/' + Math.random().toString(36).slice(2) };
  if (parts[0] && parts[0].__col) return { path: parts[0].path + '/' + Math.random().toString(36).slice(2) };
  return { path: parts.join('/'), id: parts[parts.length - 1] };
};
export const collection = (_db, ...parts) => ({ __col: true, path: parts.join('/') });
export const where = (f, op, v) => ({ f, op, v });
export const query = (col, ...w) => ({ ...col, w });
const resolveTs = (d) => { const o = {}; for (const k in d) o[k] = d[k] && d[k].__ts ? Date.now() : d[k]; return o; };
const pending = new Set();
function notify() { save(); subs.forEach((s) => s()); }
M.set = (p, d) => { store.set(p, { ...(store.get(p) || {}), ...d }); notify(); };
function commit(path, fn) {
  pending.add(path); fn(); notify();
  return new Promise((res, rej) => {
    const go = () => { pending.delete(path); if (M.reject) rej({ code: 'permission-denied' }); else res(); notify(); };
    if (M.offline) M.queue.push(go); else setTimeout(go, 30);
  });
}
M.goOnline = () => { M.offline = false; const q = M.queue.splice(0); q.forEach((f) => f()); };
export const setDoc = (ref, data) => commit(ref.path, () => {
  const v = resolveTs(data);
  // Επίδειξη: ο πρώτος λογαριασμός γίνεται διαχειριστής και παίρνει δείγματα καταγραφών.
  if (/^users\/u\d+$/.test(ref.path) && !store.has(ref.path)) {
    const first = ![...store.keys()].some((k) => /^users\/u\d+$/.test(k));
    if (first) { v.role = 'owner'; v.company = 'demo'; v.code = 'DEMO-2026'; seed(ref.path.split('/')[1], v.name); }
  }
  store.set(ref.path, v);
});
export const updateDoc = (ref, data) => commit(ref.path, () => {
  if (!store.has(ref.path)) throw { code: 'not-found' };
  store.set(ref.path, { ...store.get(ref.path), ...resolveTs(data) });
});
const snapDoc = (path) => ({ id: path.split('/').pop(), exists: () => store.has(path), data: () => store.get(path), metadata: { hasPendingWrites: pending.has(path), fromCache: false } });
export const getDoc = async (ref) => snapDoc(ref.path);
export const getDocFromServer = async (ref) => { if (M.offline) throw { code: 'unavailable' }; return snapDoc(ref.path); };
function run(q) {
  const pre = q.path + '/';
  const docs = [...store.keys()].filter((k) => k.startsWith(pre) && !k.slice(pre.length).includes('/'))
    .filter((k) => (q.w || []).every(({ f, op, v }) => { const x = store.get(k)[f]; return op === '==' ? x === v : op === '>=' ? x >= v : op === '<=' ? x <= v : true; }))
    .map(snapDoc);
  return { docs, metadata: { fromCache: false } };
}
export const getDocs = async (q) => run(q);
export const onSnapshot = (ref, a, b, c) => {
  const opts = typeof a === 'object' && !a.call ? a : null;
  const cb = opts ? b : a;
  const s = ref.__col ? () => cb(run(ref)) : () => cb(snapDoc(ref.path));
  subs.add(s); setTimeout(s, 0);
  return () => subs.delete(s);
};
export const initializeAuth = () => ({});
export const indexedDBLocalPersistence = {};
export const browserLocalPersistence = {};
export const EmailAuthProvider = { credential: (e, p) => ({ e, p }) };
export const reauthenticateWithCredential = async (u, c) => { if (M.users[c.e]?.pass !== c.p) throw { code: 'auth/invalid-credential' }; };
export const deleteUser = async (u) => { for (const k in M.users) if (M.users[k].uid === u.uid) delete M.users[k]; setUser(null); };
