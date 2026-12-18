// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
const cfg = window.FIREBASE_CONFIG || {};
const owner = String(window.OWNER_EMAIL || '').trim().toLowerCase();
const owners = [owner, 'cargogtp@queue.local'];
const DIRECTOR = 'ruckspog@queue.local';
// В ключах Firebase нельзя использовать точку, а номера карточек дробные.
const safe = id => String(id).replace(/[.#$\[\]\/]/g, '_');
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
        const tasks = JSON.parse(localStorage.getItem('crewTasks_local') || '{}');
        const flat = {};
        Object.values(tasks).forEach(group => Object.assign(flat, group || {}));
        cb('tasks', Object.assign(flat, JSON.parse(localStorage.getItem('photoTasks') || '{}')));
        cb('accepted', JSON.parse(localStorage.getItem('photoAccepted') || '{}'));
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
    addTask(id, task) { return this.put('photoTasks', id, task); },
    addTasks(items) {
      const all = JSON.parse(localStorage.getItem('crewTasks_local') || '{}');
      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) throw new Error('Некорректное задание');
        all[item.task.crewId] = all[item.task.crewId] || {};
        all[item.task.crewId][item.id] = item.task;
      }
      localStorage.setItem('crewTasks_local', JSON.stringify(all));
      if (this.emit) this.emit();
      return Promise.resolve();
    },
    removeTaskPhoto(id, crewId) {
      const all = JSON.parse(localStorage.getItem('crewTasks_local') || '{}');
      const task = all[String(crewId)] && all[String(crewId)][String(id)];
      if (task) { task.url = null; task.photoDeletedAt = Date.now(); localStorage.setItem('crewTasks_local', JSON.stringify(all)); }
      if (this.emit) this.emit();
      return Promise.resolve();
    },
    acceptTask(id) { return this.put('photoAccepted', id, { at: Date.now() }); },
    async getActiveCode(crewId) {
      const all = JSON.parse(localStorage.getItem('crewCodes_local') || '{}');
      const now = Date.now();
      const found = Object.entries(all).find(([, v]) => v && String(v.crewId) === String(crewId) && Number(v.expires) > now);
      return found ? { code: found[0], expires: Number(found[1].expires) } : null;
    },
    async generateCode(crewId) {
      const all = JSON.parse(localStorage.getItem('crewCodes_local') || '{}');
      const now = Date.now();
      for (const [code, v] of Object.entries(all)) if (!v || String(v.crewId) === String(crewId) || Number(v.expires) <= now) delete all[code];
      let code;
      do { code = String(Math.floor(Math.random() * 100000)).padStart(5, '0'); } while (all[code]);
      all[code] = { crewId: String(crewId), expires: now + 13 * 3600000 };
      localStorage.setItem('crewCodes_local', JSON.stringify(all));
      return code;
    },
    async revokeCode(crewId) {
      const all = JSON.parse(localStorage.getItem('crewCodes_local') || '{}');
      for (const [code, v] of Object.entries(all)) if (!v || String(v.crewId) === String(crewId) || Number(v.expires) <= Date.now()) delete all[code];
      localStorage.setItem('crewCodes_local', JSON.stringify(all));
    },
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
  let authCb, photoCb, session = null, offs = [], photoOffs = [], timer;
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
    onPhotoData(cb) { photoCb = cb; watchPhotos(); },
    addTask(id, task) { const crewId = safe(task.crewId); return db.set(at('crewTasks/' + crewId + '/' + id), { ...task, crewId }); },
    addTasks(items) {
      const updates = {};
      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) throw new Error('Некорректное задание');
        const crewId = safe(item.task.crewId);
        updates['crewTasks/' + crewId + '/' + String(item.id)] = { ...item.task, crewId };
      }
      return Object.keys(updates).length ? db.update(db.ref(database), updates) : Promise.resolve();
    },
    removeTaskPhoto(id, crewId) {
      return db.update(at('crewTasks/' + safe(crewId) + '/' + String(id)), { url: null, photoDeletedAt: Date.now() });
    },
    acceptTask(id, crewId) {
      return db.runTransaction(at('crewAccepted/' + safe(crewId) + '/' + id),
        cur => cur === null ? { at: db.serverTimestamp() } : undefined,
        { applyLocally: false });
    },
    async getActiveCode(crewId) {
      crewId = safe(crewId);
      const all = (await db.get(at('crewCodes'))).val() || {};
      const found = Object.entries(all)
        .filter(([, data]) => data && safe(data.crewId) === crewId && Number(data.expires) > Date.now())
        .sort((a, b) => Number(b[1].expires) - Number(a[1].expires))[0];
      return found ? { code: found[0], expires: Number(found[1].expires) } : null;
    },
    async generateCode(crewId) {
      crewId = safe(crewId);
      await this.revokeCode(crewId);
      const all = (await db.get(at('crewCodes'))).val() || {};
      let code;
      do { code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000).padStart(5, '0'); } while (all[code]);
      await db.set(at('crewCodes/' + code), { crewId, expires: Date.now() + 13 * 3600000 });
      return code;
    },
    async revokeCode(crewId) {
      crewId = safe(crewId);
      const all = (await db.get(at('crewCodes'))).val() || {};
      await Promise.all(Object.keys(all)
        .filter(c => safe(all[c].crewId) === crewId || all[c].expires < Date.now())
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
  function stop() { offs.forEach(f => f()); offs = []; clearTimeout(timer); }
  function emit(u) { session = u; authCb(u); watchPhotos(); }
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
        if (own) {
          photoCb(kind, v);
        } else {
          const flat = {};
          for (const [crewId, records] of Object.entries(v)) {
            for (const [id, record] of Object.entries(records || {})) {
              flat[id] = Object.assign({ crewId: String(crewId), id: String(id) }, record || {});
            }
          }
          photoCb(kind, flat);
        }
      }, () => photoCb(kind, null)));
    }
  }
  // Перенос записей из предыдущей версии; существующие правила не дают перезаписать.
  async function copyOld() {
    try {
      const tasks = (await db.get(at('photoTasks'))).val() || {};
      const done = (await db.get(at('photoAccepted'))).val() || {};
      for (const [id, t] of Object.entries(tasks)) {
        const crewId = safe(t.crewId);
        await db.set(at('crewTasks/' + crewId + '/' + id), { ...t, crewId }).catch(() => {});
        if (done[id]) await db.set(at('crewAccepted/' + crewId + '/' + id), done[id]).catch(() => {});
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
