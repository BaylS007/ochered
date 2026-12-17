// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
const cfg = window.FIREBASE_CONFIG || {};
const owner = String(window.OWNER_EMAIL || '').trim().toLowerCase();
const configured = cfg.apiKey && !String(cfg.apiKey).startsWith('ВСТАВЬТЕ') &&
                   cfg.databaseURL && !String(cfg.databaseURL).startsWith('ВСТАВЬТЕ');

function localStore() {
  // Локальный режим: всё хранится только в этом браузере (для проверки без Firebase).
  const KEY = 'queueState_local';
  const viewer = location.hash === '#viewer';   // только для проверки в локальном режиме
  return {
    mode: 'local',
    onState(cb) {
      cb(localStorage.getItem(KEY));
      addEventListener('storage', e => { if (e.key === KEY) cb(e.newValue); });
    },
    saveState(json) { localStorage.setItem(KEY, json); return Promise.resolve(); },
    onAuth(cb) { cb(viewer ? null : { email: 'local' }); },
    isEditor() { return true; },
    login() { return Promise.reject(new Error('local')); },
    logout() { return Promise.resolve(); }
  };
}

async function firebaseStore() {
  const [{ initializeApp }, db, au] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-database.js'),
    import(SDK + 'firebase-auth.js')
  ]);
  const app = initializeApp(cfg);
  const database = db.getDatabase(app);
  const auth = au.getAuth(app);
  const stateRef = db.ref(database, 'queueState');
  return {
    mode: 'firebase',
        getIdToken() {
      const user = auth.currentUser;
      if (!user) return Promise.reject(new Error('Сначала войдите в аккаунт'));
      return user.getIdToken();
    },
    onState(cb) {
      db.onValue(stateRef, snap => {
        const v = snap.val();
        cb(typeof v === 'string' ? v : null);
      }, () => {});
    },
    saveState(json) { return db.set(stateRef, json); },
    onAuth(cb) { au.onAuthStateChanged(auth, u => cb(u ? { email: u.email || '' } : null)); },
    isEditor(u) { return !!u && (!owner || String(u.email).toLowerCase() === owner); },
    login(email, pass) { return au.signInWithEmailAndPassword(auth, email, pass); },
    logout() { return au.signOut(auth); }
  };
}

(async () => {
  try {
    window.Store = configured ? await firebaseStore() : localStore();
  } catch (e) {
    console.error('Не удалось подключить Firebase', e);
    window.Store = null;
  }
  if (window.Store) window.dispatchEvent(new Event('store-ready'));
})();
