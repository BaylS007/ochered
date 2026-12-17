// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
const cfg = window.FIREBASE_CONFIG || {};
const owner = String(window.OWNER_EMAIL || '').trim().toLowerCase();
const owners = [owner, 'cargogtp@queue.local'];
const DIRECTOR = 'ruckspog@queue.local';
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
    onPhotoData(cb) {
      this.emit = () => {
        cb('tasks', JSON.parse(localStorage.getItem('crewTasks_local') || '{}'));
        cb('accepted', JSON.parse(localStorage.getItem('crewAccepted_local') || '{}'));
      };
      this.emit();
    },
    put(name, id, value) {
      const all = JSON.parse(localStorage.getItem(name) || '{}');
      all[id] = all[id] || value;
      localStorage.setItem(name, JSON.stringify(all));
      if (this.emit) this.emit();
      return Promise.resolve();
    },
    addTask(id, task) { return this.put('crewTasks_local', id, task); },
    addTasks(tasks) {
      const all = JSON.parse(localStorage.getItem('crewTasks_local') || '{}');
      tasks.forEach(task => { all[task.id] = task; });
      localStorage.setItem('crewTasks_local', JSON.stringify(all));
      if (this.emit) this.emit();
      return Promise.resolve();
    },
    acceptTask(id) { return this.put('crewAccepted_local', id, { at: Date.now() }); },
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
  let authCb, photoCb, stateCb, stateOff = null, session = null, offs = [], photoOffs = [], timer;
  return {
    mode: 'firebase',
        getIdToken() {
      const user = auth.currentUser;
      if (!user) return Promise.reject(new Error('Сначала войдите в аккаунт'));
      return user.getIdToken();
    },
    onState(cb) {
      stateCb = cb;
      watchState();
    },
    saveState(json) { return db.set(stateRef, json); },
    onPhotoData(cb) { photoCb = cb; watchPhotos(); },
    addTask(id, task) { return db.set(at('crewTasks/' + task.crewId + '/' + id), task); },
    addTasks(tasks) {
      const updates = {};
      tasks.forEach(task => {
        updates['crewTasks/' + task.crewId + '/' + task.id] = task;
      });
      return db.update(db.ref(database), updates);
    },
    acceptTask(id, crewId) {
      return db.runTransaction(at('crewAccepted/' + crewId + '/' + id),
        cur => cur === null ? { at: db.serverTimestamp() } : undefined,
        { applyLocally: false });
    },
    async generateCode(crewId) {
      await this.revokeCode(crewId);
      const all = (await db.get(at('crewCodes'))).val() || {};
      let code;
      do { code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000).padStart(5, '0'); } while (all[code]);
      await db.set(at('crewCodes/' + code), { crewId, expires: Date.now() + 13 * 3600000 });
      return code;
    },
    async revokeCode(crewId) {
      const all = (await db.get(at('crewCodes'))).val() || {};
      await Promise.all(Object.keys(all)
        .filter(c => all[c].crewId === crewId || all[c].expires < Date.now())
        .map(c => db.remove(at('crewCodes/' + c))));
    },
    onAuth(cb) { authCb = cb; au.onAuthStateChanged(auth, resolve); },
    isEditor(u) { return !!u && u.role === 'dispatcher'; },
    login(name, pass) {
      const email = name.includes('@') ? name : name.toLowerCase() + '@queue.local';
      return au.signInWithEmailAndPassword(auth, email, pass);
    },
    async loginCode(code) {
      if (!/^\d{5}$/.test(code)) throw new Error('code');
      const { user } = await au.signInAnonymously(auth);
      try { await db.set(at('sessions/' + user.uid), { code }); }
      catch (e) { await au.signOut(auth); throw e; }
      await resolve(user);
    },
    logout() { return au.signOut(auth); }
  };

  function at(path) { return db.ref(database, path); }
  function stop() {
    offs.forEach(f => f()); offs = [];
    if (stateOff) stateOff();
    stateOff = null;
    clearTimeout(timer);
  }
  function watchState() {
    if (stateOff) stateOff();
    stateOff = null;
    if (!stateCb || !session || !['dispatcher', 'director'].includes(session.role)) return;
    stateOff = db.onValue(stateRef, snap => {
      const v = snap.val();
      stateCb(typeof v === 'string' ? v : null);
    }, error => console.warn('Не удалось прочитать очередь', error));
  }
  function emit(u) { session = u; authCb(u); watchState(); watchPhotos(); }
  async function resolve(user) {
    stop();
    if (!user) return emit(null);
    if (!user.isAnonymous) {
      const email = String(user.email).toLowerCase();
      const role = owners.includes(email) ? 'dispatcher' : email === DIRECTOR ? 'director' : '';
      if (role === 'dispatcher') copyOld();
      return emit({ email, role, name: email.split('@')[0] });
    }
    try {
      const code = (await db.get(at('sessions/' + user.uid + '/code'))).val();
      if (!code) return;   // код ещё записывается
      const data = (await db.get(at('crewCodes/' + code))).val();
      if (!data || data.expires <= Date.now()) return au.signOut(auth);
      stop();
      emit({ email: '', role: 'crew', crewId: data.crewId, name: 'экипаж' });
      offs.push(db.onValue(at('crewCodes/' + code), s => { if (!s.exists()) au.signOut(auth); }, () => au.signOut(auth)));
      timer = setTimeout(() => au.signOut(auth), data.expires - Date.now());
    } catch (e) { au.signOut(auth); }
  }
  // Диспетчер и руководитель видят все задания, экипаж только свои.
  function watchPhotos() {
    photoOffs.forEach(f => f()); photoOffs = [];
    if (!photoCb) return;
    const role = session && session.role;
    for (const [kind, root] of [['tasks', 'crewTasks'], ['accepted', 'crewAccepted']]) {
      photoCb(kind, {});
      if (!role) continue;
      const own = role === 'crew';
      photoOffs.push(db.onValue(at(own ? root + '/' + session.crewId : root), snap => {
        const v = snap.val() || {};
        photoCb(kind, own ? v : Object.assign({}, ...Object.values(v)));
      }, () => photoCb(kind, null)));
    }
  }
  // Перенос записей из предыдущей версии; существующие правила не дают перезаписать.
  async function copyOld() {
    try {
      const tasks = (await db.get(at('photoTasks'))).val() || {};
      const done = (await db.get(at('photoAccepted'))).val() || {};
      for (const [id, t] of Object.entries(tasks)) {
        await db.set(at('crewTasks/' + t.crewId + '/' + id), t).catch(() => {});
        if (done[id]) await db.set(at('crewAccepted/' + t.crewId + '/' + id), done[id]).catch(() => {});
      }
    } catch (e) { console.warn(e); }
  }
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
