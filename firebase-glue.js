// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
let cfg = window.FIREBASE_CONFIG || {};
let owner = String(window.OWNER_EMAIL || '').trim().toLowerCase();
let owners = [owner, 'cargogtp@queue.local'].filter(Boolean);
const DIRECTOR = 'ruckspog@queue.local';
const PUSH_WORKER_URL = 'https://crew-photo-upload.evgeny55komolov.workers.dev/';
const PUSH_VAPID_KEY = 'BBtvAg2lcFJunYjgZnMryf0IKo3L8-EKOqjv1I937dv-6HpEMjpfvfgzbR7QBJuoEQtX5sVKGnPv7NqDSbMvEsA';
const PUSH_DEVICE_KEY = 'ochered_push_device_id';
// В ключах Firebase нельзя использовать точку, а номера карточек дробные.
const safe = id => String(id).replace(/[.#$\[\]\/]/g, '_');
const isConfigured = c => !!(c && c.apiKey && !String(c.apiKey).startsWith('ВСТАВЬТЕ') &&
                              c.databaseURL && !String(c.databaseURL).startsWith('ВСТАВЬТЕ'));
let configured = isConfigured(cfg);
// На опубликованном сайте локальный режим запрещён: он тихо отключает общую базу.
const IS_PROD = /\.github\.io$/.test(location.hostname);

function loadConfigScript() {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'firebase-config.js?v=' + Date.now();
    el.onload = resolve;
    el.onerror = reject;
    document.head.appendChild(el);
  });
}

// Если файл настроек не успел загрузиться (плохая связь, кэш Safari), пробуем ещё раз.
async function ensureConfig() {
  for (let i = 0; i < 3 && !configured; i++) {
    try { await loadConfigScript(); } catch (e) { /* повторим */ }
    cfg = window.FIREBASE_CONFIG || {};
    owner = String(window.OWNER_EMAIL || '').trim().toLowerCase();
    owners = [owner, 'cargogtp@queue.local'].filter(Boolean);
    configured = isConfigured(cfg);
    if (!configured) await new Promise(r => setTimeout(r, 700));
  }
}

function showConfigError() {
  document.body.classList.add('viewer');
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(12px + env(safe-area-inset-top));z-index:200;display:flex;gap:10px;align-items:center;justify-content:space-between;padding:12px 14px;border-radius:14px;background:rgba(120,20,36,.96);color:#fff;font:600 14px -apple-system,BlinkMacSystemFont,sans-serif';
  const text = document.createElement('span');
  text.textContent = 'Нет связи с сервером настроек. Обновите страницу.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Обновить';
  btn.style.cssText = 'flex:none;padding:8px 12px;border-radius:10px;border:0;background:#fff;color:#7a1424;font:700 14px -apple-system,sans-serif';
  btn.onclick = () => location.reload();
  box.append(text, btn);
  document.body.appendChild(box);
}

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
    enablePush() { return Promise.reject(new Error('Для уведомлений требуется подключение к Firebase.')); },
    disablePush() { return Promise.resolve(); },
    logout() { return Promise.resolve(); }
  };
}

async function firebaseStore() {
  const [{ initializeApp }, db, au] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-database.js'),
    import(SDK + 'firebase-auth.js')
  ]);
  const app = initializeApp(cfg, 'ochered-main');
  const database = db.getDatabase(app);
  const auth = au.getAuth(app);
  const stateRef = db.ref(database, 'queueState');
  let authCb, photoCb, session = null, offs = [], photoOffs = [], timer;
  let messagingModule = null, messagingInstance = null, foregroundListenerReady = false;
  let pendingCodeLoginUid = null;

  function deviceId() {
    let id = localStorage.getItem(PUSH_DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '_' + Math.random().toString(36).slice(2);
      localStorage.setItem(PUSH_DEVICE_KEY, id);
    }
    return id;
  }

  async function pushWorker(action, payload = {}) {
    const user = auth.currentUser;
    if (!user) throw new Error('Сначала войдите в аккаунт.');
    const idToken = await user.getIdToken();
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    let response;
    try {
      response = await fetch(PUSH_WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, idToken, ...payload }),
        signal: ctrl.signal
      });
    } catch (e) {
      throw new Error('ШАГ push-fetch: ' + ((e && (e.name || '')) || '') + ' ' + ((e && (e.message || '')) || e));
    } finally {
      clearTimeout(t);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error || ('Сервер уведомлений: HTTP ' + response.status));
    return data;
  }

  async function getMessagingApi() {
    try {
      if (!messagingModule) messagingModule = await import(SDK + 'firebase-messaging.js');
      if (!await messagingModule.isSupported()) throw new Error('Этот браузер не поддерживает push-уведомления.');
      if (!messagingInstance) messagingInstance = messagingModule.getMessaging(app);
      if (!foregroundListenerReady) {
        messagingModule.onMessage(messagingInstance, payload => {
          window.dispatchEvent(new CustomEvent('crew-push-message', { detail: payload }));
        });
        foregroundListenerReady = true;
      }
      return messagingModule;
    } catch (e) {
      throw new Error('ШАГ messaging: ' + ((e && (e.code || e.name)) || '') + ' ' + ((e && (e.message || '')) || e));
    }
  }

  async function registerPush() {
    if (!session || session.role !== 'crew' || !auth.currentUser || !auth.currentUser.isAnonymous) {
      throw new Error('Включить уведомления может только экипаж, вошедший по коду.');
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = !!navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (ios && !standalone) {
      throw new Error('На iPhone сначала откройте сайт в Safari, нажмите «Поделиться» → «На экран Домой», затем запустите приложение с иконки и включите уведомления.');
    }
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      throw new Error('Браузер не поддерживает уведомления. Обновите браузер или откройте приложение в Safari/Chrome.');
    }
    const api = await getMessagingApi();
    let permission = Notification.permission;
    if (permission !== 'granted') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      throw new Error('Разрешение на уведомления не выдано. Разрешите уведомления в настройках браузера.');
    }
    const swUrl = new URL('./firebase-messaging-sw.js', import.meta.url);
    const scope = new URL('./', import.meta.url).pathname;
    let registration;
    try {
      registration = await navigator.serviceWorker.register(swUrl.href, { scope });
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ready')), 15000))
      ]);
    } catch (e) {
      throw new Error('ШАГ sw: ' + ((e && (e.code || e.name)) || '') + ' ' + ((e && (e.message || '')) || e));
    }
    let token;
    try {
      token = await api.getToken(messagingInstance, { vapidKey: PUSH_VAPID_KEY, serviceWorkerRegistration: registration });
    } catch (e) {
      throw new Error('ШАГ getToken: ' + ((e && (e.code || e.name)) || '') + ' ' + ((e && (e.message || '')) || e));
    }
    if (!token) throw new Error('Firebase не выдал push-токен для этого устройства.');
    const ua = navigator.userAgent;
    const platform = /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Android/i.test(ua) ? 'android' : 'web';
    await pushWorker('push-register', { pushToken: token, deviceId: deviceId(), platform });
    localStorage.setItem('crewPushEnabled', '1');
    return { ok: true };
  }

  async function unregisterPush() {
    localStorage.setItem('crewPushEnabled', '0');
    if (!auth.currentUser || !session || session.role !== 'crew') return;
    const id = deviceId();
    try { await pushWorker('push-unregister', { deviceId: id }); }
    catch (e) { console.warn('Не удалось удалить регистрацию push-устройства', e); }
    try {
      const api = await getMessagingApi();
      if (messagingInstance) await api.deleteToken(messagingInstance);
    } catch (e) { console.warn('Не удалось удалить локальный push-токен', e); }
  }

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
    async addTask(id, task) {
      const crewId = safe(task.crewId);
      await db.set(at('crewTasks/' + crewId + '/' + id), { ...task, crewId });
      // Уведомление уходит в фоне: медленный Worker не должен задерживать сохранение задания.
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        pushWorker('push-send', {
          crewId,
          title: 'Новое задание',
          body: 'Вам отправлено фото задания. Откройте приложение.',
          taskId: String(id)
        }).catch(e => console.warn('Задание сохранено, но push не отправлен', e));
      }
    },
    async addTasks(items) {
      const updates = {};
      const notices = [];
      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) throw new Error('Некорректное задание');
        const crewId = safe(item.task.crewId);
        updates['crewTasks/' + crewId + '/' + String(item.id)] = { ...item.task, crewId };
        const flights = (item.task.flights || []).map(f => [f.flight, f.destination].filter(Boolean).join(' ')).filter(Boolean);
        notices.push({
          crewId,
          taskId: String(item.id),
          body: flights.length ? 'Назначено задание: ' + flights.join(', ') : 'Вам назначена новая работа'
        });
      }
      if (!Object.keys(updates).length) return;
      await db.update(db.ref(database), updates);
      // Уведомления уходят в фоне: ошибка или задержка push не отменяет сохранённое задание.
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        const unique = new Map();
        for (const n of notices) unique.set(n.crewId, n);
        Promise.allSettled([...unique.values()].map(n => pushWorker('push-send', {
          crewId: n.crewId,
          title: 'Новое задание',
          body: n.body,
          taskId: n.taskId
        })));
      }
    },
    removeTaskPhoto(id, crewId) {
      return db.update(at('crewTasks/' + safe(crewId) + '/' + String(id)), { url: null, photoDeletedAt: Date.now() });
    },
    acceptTask(id, crewId) {
      return db.runTransaction(
        at('crewAccepted/' + safe(crewId) + '/' + id),
        cur => cur === null ? { at: db.serverTimestamp() } : undefined,
        { applyLocally: false }
      );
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
    enablePush() { return registerPush(); },
    disablePush() { return unregisterPush(); },
    isEditor(u) { return !!u && u.role === 'dispatcher'; },
    login(name, pass) {
      const email = name.includes('@') ? name : name.toLowerCase() + '@queue.local';
      return au.signInWithEmailAndPassword(auth, email, pass);
    },
    async loginCode(code) {
      if (!/^\d{5}$/.test(code)) throw new Error('code');
      const { user } = await au.signInAnonymously(auth);
      pendingCodeLoginUid = user.uid;
      try {
        await db.set(at('sessions/' + user.uid), { code });
      } catch (e) {
        pendingCodeLoginUid = null;
        await au.signOut(auth);
        throw e;
      }
      pendingCodeLoginUid = null;
      await resolve(user);
    },
    async logout() {
      // Выход не должен зависеть от связи с Worker: ждём удаление push не дольше 2,5 секунды.
      if (session && session.role === 'crew') {
        await Promise.race([unregisterPush(), new Promise(r => setTimeout(r, 2500))]);
      }
      return au.signOut(auth);
    }
  };

  function at(path) { return db.ref(database, path); }
  function stop() { offs.forEach(f => f()); offs = []; clearTimeout(timer); }
  function emit(u) { session = u; if (authCb) authCb(u); watchPhotos(); }

  async function resolve(user) {
    stop();
    if (!user) return emit(null);
    if (!user.isAnonymous) {
      const email = String(user.email || '').toLowerCase();
      const role = owners.includes(email) ? 'dispatcher' : email === DIRECTOR ? 'director' : '';
      return emit({ email, role, name: email.split('@')[0] });
    }
    try {
      const code = (await db.get(at('sessions/' + user.uid + '/code'))).val();
      if (!code) {
        if (pendingCodeLoginUid === user.uid) return;
        return;
      }
      const data = (await db.get(at('crewCodes/' + code))).val();
      if (!data || data.expires <= Date.now()) return au.signOut(auth);
      const crewId = safe(data.crewId);
      stop();
      emit({ email: '', role: 'crew', crewId, name: 'экипаж' });
      if (localStorage.getItem('crewPushEnabled') === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        registerPush().catch(e => console.warn('Не удалось обновить push-регистрацию', e));
      }
      offs.push(db.onValue(at('crewCodes/' + code), s => { if (!s.exists()) au.signOut(auth); }, () => au.signOut(auth)));
      timer = setTimeout(() => au.signOut(auth), data.expires - Date.now());
    } catch (e) { au.signOut(auth); }
  }

  function watchPhotos() {
    photoOffs.forEach(f => f()); photoOffs = [];
    if (!photoCb) return;
    const role = session && session.role;
    for (const [kind, root] of [['tasks', 'crewTasks'], ['accepted', 'crewAccepted']]) {
      photoCb(kind, {});
      if (!role) continue;
      const own = role === 'crew';
      const targetPath = own ? root + '/' + safe(session.crewId) : root;
      photoOffs.push(db.onValue(at(targetPath), snap => {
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
}

(async () => {
  try {
    if (!configured) await ensureConfig();
    if (!configured && IS_PROD) {
      console.error('firebase-config.js не загружен: локальный режим на опубликованном сайте отключён');
      showConfigError();
      return;
    }
    window.Store = configured ? await firebaseStore() : localStore();
  } catch (e) {
    console.error('Не удалось подключить Firebase', e);
    window.Store = null;
  }
  if (window.Store) window.dispatchEvent(new Event('store-ready'));
})();
