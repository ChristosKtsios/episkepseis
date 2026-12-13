// Έλεγχος κανόνων ασφαλείας στον τοπικό εξομοιωτή Firebase.
// Τρέξιμο:  npm test   (χρειάζεται Java εγκατεστημένη)
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, setDoc, updateDoc, deleteDoc, getDoc, collection, serverTimestamp, query, where, getDocs, Timestamp,
} from 'firebase/firestore';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-episkepseis',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env?.cleanup(); });

const t = Timestamp.now();
const user = (name, company, extra = {}) => ({ name, email: name + '@x.gr', role: 'worker', status: 'active', company, code: '', created: t, ...extra });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'companies/A'), { name: 'Alfa', active: true, code: 'ALFA-1111', created: t });
    await setDoc(doc(db, 'companies/B'), { name: 'Beta', active: true, code: 'BETA-2222', created: t });
    await setDoc(doc(db, 'companies/X'), { name: 'Off', active: false, code: 'OFFF-3333', created: t });
    await setDoc(doc(db, 'codes/ALFA-1111'), { cid: 'A' });
    await setDoc(doc(db, 'codes/BETA-2222'), { cid: 'B' });
    await setDoc(doc(db, 'codes/OFFF-3333'), { cid: 'X' });
    await setDoc(doc(db, 'users/owner'), user('Owner', '', { role: 'owner' }));
    await setDoc(doc(db, 'users/admin'), user('Admin', 'A', { role: 'admin' }));
    await setDoc(doc(db, 'users/maria'), user('Maria', 'A'));
    await setDoc(doc(db, 'users/nikos'), user('Nikos', 'A'));
    await setDoc(doc(db, 'users/bob'), user('Bob', 'B'));
    await setDoc(doc(db, 'users/xavier'), user('Xavier', 'X'));
    await setDoc(doc(db, 'users/nocomp'), user('Nobody', ''));
    await setDoc(doc(db, 'users/blocked'), user('Blocked', 'A', { status: 'blocked' }));
    await setDoc(doc(db, 'visits/v1'), row('maria', 'A', { created: t, updated: t }));
    await setDoc(doc(db, 'visits/vb'), row('bob', 'B', { created: t, updated: t }));
  });
});

function row(uid, company, extra = {}) {
  return {
    uid, company, worker: uid, date: '2026-12-08', area: '', street: 'Εγνατίας', num: '12', unit: '1ος',
    visits: [{ r: 'cl', t: '10:15' }], notes: '', again: '', deleted: false, rev: 1,
    clientCreated: 1, created: serverTimestamp(), updated: serverTimestamp(), ...extra,
  };
}
const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const signup = (company, code, extra = {}) => ({ name: 'Γιώργος', email: 'g@x.gr', role: 'worker', status: 'active', company, code, created: serverTimestamp(), ...extra });
const upd = (o) => ({ ...o, updated: serverTimestamp() });

test('κωδικός: ελέγχεται πριν την εγγραφή, αλλά δεν απαριθμείται', async () => {
  await assertSucceeds(getDoc(doc(anon(), 'codes/ALFA-1111')));
  await assertFails(getDocs(collection(anon(), 'codes')));
  await assertFails(getDocs(collection(as('maria'), 'codes')));
});
test('εγγραφή με σωστό κωδικό: ενεργός αμέσως', async () => {
  await assertSucceeds(setDoc(doc(as('g'), 'users/g'), signup('A', 'ALFA-1111')));
  await assertSucceeds(setDoc(doc(as('g'), 'visits/g1'), row('g', 'A')));
});
test('εγγραφή με λάθος/ξένο/ανενεργό κωδικό απορρίπτεται', async () => {
  await assertFails(setDoc(doc(as('g'), 'users/g'), signup('A', 'BETA-2222')));
  await assertFails(setDoc(doc(as('g'), 'users/g'), signup('A', 'NOPE-0000')));
  await assertFails(setDoc(doc(as('g'), 'users/g'), signup('X', 'OFFF-3333')));
  await assertFails(setDoc(doc(as('g'), 'users/g'), signup('A', 'ALFA-1111', { role: 'admin' })));
});
test('εγγραφή χωρίς εταιρεία: δεν βλέπει τίποτα, μπαίνει μετά με κωδικό', async () => {
  await assertSucceeds(setDoc(doc(as('g'), 'users/g'), signup('', '')));
  await assertFails(setDoc(doc(as('g'), 'visits/g1'), row('g', '')));
  await assertFails(updateDoc(doc(as('g'), 'users/g'), { company: 'A', code: 'BETA-2222' }));
  await assertSucceeds(updateDoc(doc(as('g'), 'users/g'), { company: 'A', code: 'ALFA-1111' }));
  await assertFails(updateDoc(doc(as('g'), 'users/g'), { company: 'B', code: 'BETA-2222' }));
});
test('ΔΙΑΧΩΡΙΣΜΟΣ: η εταιρεία Α δεν βλέπει/γράφει της Β', async () => {
  await assertSucceeds(getDoc(doc(as('maria'), 'visits/v1')));
  await assertFails(getDoc(doc(as('maria'), 'visits/vb')));
  await assertFails(getDoc(doc(as('admin'), 'visits/vb')));
  await assertFails(updateDoc(doc(as('admin'), 'visits/vb'), upd({ notes: 'x', rev: 2 })));
  await assertFails(setDoc(doc(as('maria'), 'visits/m2'), row('maria', 'B')));
  await assertFails(getDocs(query(collection(as('maria'), 'visits'), where('date', '==', '2026-12-08'))));
  await assertFails(getDoc(doc(as('admin'), 'users/bob')));
});
test('ανενεργή εταιρεία: κλειδωμένη, αλλά τίποτα δεν σβήνεται', async () => {
  await assertFails(setDoc(doc(as('xavier'), 'visits/x1'), row('xavier', 'X')));
  await assertFails(getDocs(query(collection(as('xavier'), 'visits'), where('company', '==', 'X'))));
  await assertSucceeds(getDoc(doc(as('xavier'), 'companies/X'))); // για να του πει η εφαρμογή «κλειδώθηκε»
});
test('ιδιοκτήτης: φτιάχνει εταιρεία & κωδικό, κλειδώνει, βλέπει όλα', async () => {
  const db = as('owner');
  await assertSucceeds(setDoc(doc(db, 'companies/C'), { name: 'Gamma', active: true, code: 'GAMA-4444', created: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(db, 'codes/GAMA-4444'), { cid: 'C' }));
  await assertSucceeds(updateDoc(doc(db, 'companies/B'), { active: false }));
  await assertSucceeds(getDocs(collection(db, 'users')));
  await assertSucceeds(getDocs(query(collection(db, 'visits'), where('date', '>=', '2026-12-01'))));
  await assertSucceeds(updateDoc(doc(db, 'users/owner'), { company: 'A', code: '' }));
  await assertFails(deleteDoc(doc(db, 'companies/B')));
  await assertFails(updateDoc(doc(db, 'codes/ALFA-1111'), { cid: 'B' }));
});
test('κανείς άλλος δεν φτιάχνει εταιρείες ή κωδικούς', async () => {
  await assertFails(setDoc(doc(as('admin'), 'companies/Z'), { name: 'Z', active: true, code: 'ZZZZ-1', created: serverTimestamp() }));
  await assertFails(setDoc(doc(as('admin'), 'codes/ZZZZ-9999'), { cid: 'A' }));
  await assertFails(updateDoc(doc(as('admin'), 'companies/A'), { active: false }));
});
test('διαχειριστής: ρόλους/κατάσταση μόνο στη δική του εταιρεία, ποτέ ιδιοκτήτη', async () => {
  await assertSucceeds(updateDoc(doc(as('admin'), 'users/nikos'), { status: 'blocked' }));
  await assertSucceeds(updateDoc(doc(as('admin'), 'users/maria'), { role: 'admin' }));
  await assertFails(updateDoc(doc(as('admin'), 'users/maria'), { role: 'owner' }));
  await assertFails(updateDoc(doc(as('admin'), 'users/bob'), { status: 'blocked' }));
  await assertFails(updateDoc(doc(as('maria'), 'users/nikos'), { status: 'blocked' }));
  await assertSucceeds(getDocs(query(collection(as('admin'), 'users'), where('company', '==', 'A'))));
  await assertFails(getDocs(collection(as('admin'), 'users')));
});
test('απενεργοποιημένος χρήστης δεν βλέπει ούτε γράφει', async () => {
  await assertFails(getDoc(doc(as('blocked'), 'visits/v1')));
  await assertFails(setDoc(doc(as('blocked'), 'visits/b1'), row('blocked', 'A')));
});
test('πολυκατοικία: γραμμή χωρίς επίσκεψη, με ώρα ξαναπεράσματος', async () => {
  await assertSucceeds(setDoc(doc(as('nikos'), 'visits/b1'), row('nikos', 'A', { visits: [] })));
  await assertSucceeds(updateDoc(doc(as('nikos'), 'visits/b1'), upd({ visits: [{ r: 'ag', t: '10:00' }], again: 'Απόγευμα', rev: 2 })));
  await assertFails(setDoc(doc(as('nikos'), 'visits/b2'), row('nikos', 'A', { visits: [1, 2, 3, 4, 5] })));
  await assertFails(setDoc(doc(as('nikos'), 'visits/b3'), row('nikos', 'A', { again: 'x'.repeat(30) })));
});
test('διορθώσεις: ο δημιουργός ή διαχειριστής, όχι άλλος υπάλληλος', async () => {
  await assertSucceeds(updateDoc(doc(as('maria'), 'visits/v1'), upd({ street: 'Τσιμισκή', num: '14', rev: 2 })));
  await assertFails(updateDoc(doc(as('nikos'), 'visits/v1'), upd({ notes: 'x', rev: 3 })));
  await assertSucceeds(updateDoc(doc(as('admin'), 'visits/v1'), upd({ notes: 'x', rev: 3 })));
  await assertFails(updateDoc(doc(as('maria'), 'visits/v1'), upd({ company: 'B', rev: 4 })));
  await assertFails(updateDoc(doc(as('maria'), 'visits/v1'), upd({ uid: 'nikos', rev: 4 })));
});
test('ΚΑΝΕΝΑΣ δεν διαγράφει οριστικά, ούτε ο ιδιοκτήτης', async () => {
  for (const u of ['maria', 'admin', 'owner']) {
    await assertFails(deleteDoc(doc(as(u), 'visits/v1')));
    await assertFails(deleteDoc(doc(as(u), 'users/maria')));
  }
});
test('«διαγραφή» = σημάδι που αναιρείται', async () => {
  await assertSucceeds(updateDoc(doc(as('maria'), 'visits/v1'), upd({ deleted: true, rev: 2 })));
  await assertSucceeds(updateDoc(doc(as('admin'), 'visits/v1'), upd({ deleted: false, rev: 3 })));
});
test('ιστορικό: γράφεται, δεν αλλάζει ούτε σβήνεται', async () => {
  const h = doc(collection(as('maria'), 'visits/v1/history'));
  await assertSucceeds(setDoc(h, { by: 'maria', at: serverTimestamp(), action: 'update', data: { a: 1 } }));
  await assertFails(updateDoc(h, { action: 'create' }));
  await assertFails(deleteDoc(h));
});
test('διαγραφή λογαριασμού: ανωνυμοποίηση, οι καταγραφές μένουν', async () => {
  await assertSucceeds(updateDoc(doc(as('maria'), 'users/maria'), { name: 'Διαγραμμένος χρήστης', email: '', status: 'deleted' }));
});
test('ερωτήματα της εφαρμογής επιτρέπονται', async () => {
  const m = as('maria'), a = as('admin');
  await assertSucceeds(getDocs(query(collection(m, 'visits'), where('company', '==', 'A'), where('uid', '==', 'maria'), where('date', '==', '2026-12-08'))));
  await assertSucceeds(getDocs(query(collection(m, 'visits'), where('company', '==', 'A'), where('uid', '==', 'maria'), where('date', '>=', '2026-12-01'), where('date', '<=', '2026-12-31'))));
  await assertSucceeds(getDocs(query(collection(a, 'visits'), where('company', '==', 'A'), where('date', '>=', '2026-12-01'), where('date', '<=', '2026-12-31'))));
  await assertSucceeds(getDoc(doc(m, 'companies/A')));
  await assertFails(getDoc(doc(m, 'companies/B')));
});
