// Ψεύτικο Firebase στη μνήμη, ΜΟΝΟ για έλεγχο/επίδειξη στον browser.
const store = new Map(); // path -> data
const subs = new Set();
const authSubs = new Set();
let currentUser = null;
const M = (window.__mock = { store, offline: false, reject: false, queue: [], users: {} });

export const initializeApp = (c) => ({ c });
export const getAuth = () => ({});
export const onAuthStateChanged = (_a, cb) => { authSubs.add(cb); setTimeout(() => cb(currentUser), 0); return () => authSubs.delete(cb); };
const setUser = (u) => { currentUser = u; authSubs.forEach((cb) => cb(u)); };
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
function notify() { subs.forEach((s) => s()); }
M.set = (p, d) => { store.set(p, { ...(store.get(p) || {}), ...d }); notify(); };
function commit(path, fn) {
  pending.add(path); fn(); notify();
  return new Promise((res, rej) => {
    const go = () => { pending.delete(path); if (M.reject) rej({ code: 'permission-denied' }); else res(); notify(); };
    if (M.offline) M.queue.push(go); else setTimeout(go, 30);
  });
}
M.goOnline = () => { M.offline = false; const q = M.queue.splice(0); q.forEach((f) => f()); };
export const setDoc = (ref, data) => commit(ref.path, () => store.set(ref.path, resolveTs(data)));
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
