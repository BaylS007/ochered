
// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
// ВЕРСИЯ 3: настройки Firebase встроены (FALLBACK_CONFIG), красной полосы больше нет.
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';

// Публичные настройки Firebase.
const FALLBACK_CONFIG = {
  apiKey: 'AIzaSyBTmfY9ekMzdKB4akxVhV8oWnBQufAoY3k',
  authDomain: 'ochered-cargo.firebaseapp.com',
  databaseURL: 'https://ochered-cargo-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'ochered-cargo',
  messagingSenderId: '987486741774',
  appId: '1:987486741774:web:cc9d3170def286ff18a35f'
};

const FALLBACK_OWNER = 'evgeny55komolov@gmail.com';
const isConfigured = c => !!(
  c &&
  c.apiKey &&
  !String(c.apiKey).startsWith('ВСТАВЬТЕ') &&
  c.databaseURL &&
  !String(c.databaseURL).startsWith('ВСТАВЬТЕ')
);

const cfg = isConfigured(window.FIREBASE_CONFIG)
  ? window.FIREBASE_CONFIG
  : FALLBACK_CONFIG;

const owner = String(window.OWNER_EMAIL || FALLBACK_OWNER).trim().toLowerCase();
const owners = [owner, 'cargogtp@queue.local'].filter(Boolean);
const DIRECTOR = 'ruckspog@queue.local';

const PUSH_WORKER_URL = 'https://crew-photo-upload.evgeny55komolov.workers.dev/';
const PUSH_VAPID_KEY = 'BBtvAg2lcFJunYjgZnMryf0IKo3L8-EKOqjv1I937dv-6HpEMjpfvfgzbR7QBJuoEQtX5sVKGnPv7NqDSbMvEsA';
const PUSH_DEVICE_KEY = 'ochered_push_device_id';

// В ключах Firebase нельзя использовать точку и некоторые специальные символы.
const safe = id => String(id).replace(/[.#$\[\]\/]/g, '_');
const configured = isConfigured(cfg);

function localStore() {
  // Локальный режим: всё хранится только в этом браузере.
  const KEY = 'queueState_local';
  const viewer = location.hash === '#viewer';

  function read(key) {
    try {
      return JSON.parse(localStorage.getItem(key) || '{}') || {};
    } catch {
      return {};
    }
  }

  function write(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function emitPhotos() {
    if (store.emit) store.emit();
  }

  const store = {
    mode: 'local',

    onState(cb) {
      cb(localStorage.getItem(KEY));
      addEventListener('storage', e => {
        if (e.key === KEY) cb(e.newValue);
      });
    },

    saveState(json) {
      localStorage.setItem(KEY, json);
      return Promise.resolve();
    },

    onAuth(cb) {
      cb(viewer ? null : { email: 'local' });
    },

    isEditor() {
      return true;
    },

    onPhotoData(cb) {
      this.emit = () => {
        const tasks = read('crewTasks_local');
        const flatTasks = {};

        Object.entries(tasks).forEach(([crewId, group]) => {
          Object.entries(group || {}).forEach(([id, task]) => {
            flatTasks[id] = Object.assign(
              { id: String(id), crewId: String(crewId) },
              task || {}
            );
          });
        });

        const accepted = read('crewAccepted_local');
        const flatAccepted = {};

        Object.entries(accepted).forEach(([crewId, group]) => {
          Object.entries(group || {}).forEach(([id, value]) => {
            flatAccepted[id] = Object.assign(
              { crewId: String(crewId), id: String(id) },
              value || {}
            );
          });
        });

        // Поддержка старых записей.
        const legacyTasks = read('photoTasks');
        const legacyAccepted = read('photoAccepted');

        Object.assign(flatTasks, legacyTasks);
        Object.assign(flatAccepted, legacyAccepted);

        cb('tasks', flatTasks);
        cb('accepted', flatAccepted);
      };

      this.emit();
    },

    put(name, id, value) {
      const all = read(name);
      all[id] = all[id] || value;
      write(name, all);
      emitPhotos();
      return Promise.resolve();
    },

    addTask(id, task) {
      return this.put('photoTasks', String(id), task);
    },

    addTasks(items) {
      const all = read('crewTasks_local');

      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) {
          throw new Error('Некорректное задание');
        }

        const crewId = String(item.task.crewId);
        all[crewId] = all[crewId] || {};
        all[crewId][String(item.id)] = {
          ...item.task,
          crewId
        };
      }

      write('crewTasks_local', all);
      emitPhotos();
      return Promise.resolve();
    },

    removeTaskPhoto(id, crewId) {
      const all = read('crewTasks_local');
      const group = all[String(crewId)];
      const task = group && group[String(id)];

      if (task) {
        task.url = null;
        task.photoDeletedAt = Date.now();
        write('crewTasks_local', all);
      }

      emitPhotos();
      return Promise.resolve();
    },

    // Полное удаление задания и отметки о его принятии.
    removeTask(id, crewId) {
      id = String(id);

      const tasks = read('crewTasks_local');
      const accepted = read('crewAccepted_local');

      if (crewId !== undefined && crewId !== null) {
        const cid = String(crewId);

        if (tasks[cid]) {
          delete tasks[cid][id];
          if (!Object.keys(tasks[cid]).length) delete tasks[cid];
        }

        if (accepted[cid]) {
          delete accepted[cid][id];
          if (!Object.keys(accepted[cid]).length) delete accepted[cid];
        }
      } else {
        for (const cid of Object.keys(tasks)) {
          if (tasks[cid]) {
            delete tasks[cid][id];
            if (!Object.keys(tasks[cid]).length) delete tasks[cid];
          }
        }

        for (const cid of Object.keys(accepted)) {
          if (accepted[cid]) {
            delete accepted[cid][id];
            if (!Object.keys(accepted[cid]).length) delete accepted[cid];
          }
        }
      }

      write('crewTasks_local', tasks);
      write('crewAccepted_local', accepted);

      // Удаляем соответствующие старые записи.
      const legacyTasks = read('photoTasks');
      const legacyAccepted = read('photoAccepted');
      delete legacyTasks[id];
      delete legacyAccepted[id];

      write('photoTasks', legacyTasks);
      write('photoAccepted', legacyAccepted);

      emitPhotos();
      return Promise.resolve();
    },

    // Очистка заданий только выбранного экипажа.
    clearCrewTasks(crewId) {
      const cid = String(crewId);
      const tasks = read('crewTasks_local');
      const accepted = read('crewAccepted_local');

      delete tasks[cid];
      delete accepted[cid];

      write('crewTasks_local', tasks);
      write('crewAccepted_local', accepted);

      // Удаляем старые задания этого экипажа.
      const legacyTasks = read('photoTasks');
      const legacyAccepted = read('photoAccepted');

      for (const [id, task] of Object.entries(legacyTasks)) {
        if (task && String(task.crewId) === cid) {
          delete legacyTasks[id];
          delete legacyAccepted[id];
        }
      }

      write('photoTasks', legacyTasks);
      write('photoAccepted', legacyAccepted);

      emitPhotos();
      return Promise.resolve();
    },

    // Очистка всех заданий и отметок принятия.
    // queueState и история очереди не затрагиваются.
    clearTasks() {
      write('crewTasks_local', {});
      write('crewAccepted_local', {});
      write('photoTasks', {});
      write('photoAccepted', {});

      emitPhotos();
      return Promise.resolve();
    },

    // Принятие задания конкретным экипажем.
    acceptTask(id, crewId) {
      if (crewId === undefined || crewId === null) {
        return Promise.reject(new Error('Не указан экипаж'));
      }

      const cid = String(crewId);
      const taskId = String(id);
      const all = read('crewAccepted_local');

      all[cid] = all[cid] || {};
      all[cid][taskId] = all[cid][taskId] || { at: Date.now() };

      write('crewAccepted_local', all);
      emitPhotos();

      return Promise.resolve();
    },

    async getActiveCode(crewId) {
      const all = read('crewCodes_local');
      const now = Date.now();

      const found = Object.entries(all).find(([, v]) =>
        v &&
        String(v.crewId) === String(crewId) &&
        Number(v.expires) > now
      );

      return found
        ? { code: found[0], expires: Number(found[1].expires) }
        : null;
    },

    async generateCode(crewId) {
      const all = read('crewCodes_local');
      const now = Date.now();

      for (const [code, v] of Object.entries(all)) {
        if (
          !v ||
          String(v.crewId) === String(crewId) ||
          Number(v.expires) <= now
        ) {
          delete all[code];
        }
      }

      let code;
      do {
        code = String(Math.floor(Math.random() * 100000)).padStart(5, '0');
      } while (all[code]);

      all[code] = {
        crewId: String(crewId),
        expires: now + 13 * 3600000
      };

      write('crewCodes_local', all);
      return code;
    },

    async revokeCode(crewId) {
      const all = read('crewCodes_local');

      for (const [code, v] of Object.entries(all)) {
        if (
          !v ||
          String(v.crewId) === String(crewId) ||
          Number(v.expires) <= Date.now()
        ) {
          delete all[code];
        }
      }

      write('crewCodes_local', all);
    },

    login() {
      return Promise.reject(new Error('local'));
    },

    enablePush() {
      return Promise.reject(
        new Error('Для уведомлений требуется подключение к Firebase.')
      );
    },

    disablePush() {
      return Promise.resolve();
    },

    logout() {
      return Promise.resolve();
    }
  };

  return store;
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

  let authCb, photoCb, session = null;
  let offs = [], photoOffs = [], timer;
  let messagingModule = null;
  let messagingInstance = null;
  let foregroundListenerReady = false;
  let pendingCodeLoginUid = null;

  function at(path) {
    return db.ref(database, path);
  }

  function deviceId() {
    let id = localStorage.getItem(PUSH_DEVICE_KEY);

    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now()) + '_' + Math.random().toString(36).slice(2);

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
      throw new Error(
        'ШАГ push-fetch: ' +
        ((e && (e.name || '')) || '') +
        ' ' +
        ((e && (e.message || '')) || e)
      );
    } finally {
      clearTimeout(t);
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.error) {
      throw new Error(
        data.error || ('Сервер уведомлений: HTTP ' + response.status)
      );
    }

    return data;
  }

  async function getMessagingApi() {
    try {
      if (!messagingModule) {
        messagingModule = await import(SDK + 'firebase-messaging.js');
      }

      if (!await messagingModule.isSupported()) {
        throw new Error('Этот браузер не поддерживает push-уведомления.');
      }

      if (!messagingInstance) {
        messagingInstance = messagingModule.getMessaging(app);
      }

      if (!foregroundListenerReady) {
        messagingModule.onMessage(messagingInstance, payload => {
          window.dispatchEvent(
            new CustomEvent('crew-push-message', { detail: payload })
          );
        });

        foregroundListenerReady = true;
      }

      return messagingModule;
    } catch (e) {
      throw new Error(
        'ШАГ messaging: ' +
        ((e && (e.code || e.name)) || '') +
        ' ' +
        ((e && (e.message || '')) || e)
      );
    }
  }

  async function registerPush() {
    if (
      !session ||
      session.role !== 'crew' ||
      !auth.currentUser ||
      !auth.currentUser.isAnonymous
    ) {
      throw new Error(
        'Включить уведомления может только экипаж, вошедший по коду.'
      );
    }

    const ios =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (
        navigator.platform === 'MacIntel' &&
        navigator.maxTouchPoints > 1
      );

    const standalone =
      !!navigator.standalone ||
      (
        window.matchMedia &&
        window.matchMedia('(display-mode: standalone)').matches
      );

    if (ios && !standalone) {
      throw new Error(
        'На iPhone сначала откройте сайт в Safari, нажмите «Поделиться» → ' +
        '«На экран Домой», затем запустите приложение с иконки и включите уведомления.'
      );
    }

    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      throw new Error(
        'Браузер не поддерживает уведомления. Обновите браузер или откройте приложение в Safari/Chrome.'
      );
    }

    const api = await getMessagingApi();
    let permission = Notification.permission;

    if (permission !== 'granted') {
      permission = await Notification.requestPermission();
    }

    if (permission !== 'granted') {
      throw new Error(
        'Разрешение на уведомления не выдано. Разрешите уведомления в настройках браузера.'
      );
    }

    const swUrl = new URL('./firebase-messaging-sw.js', import.meta.url);
    const scope = new URL('./', import.meta.url).pathname;

    let registration;

    try {
      registration = await navigator.serviceWorker.register(swUrl.href, {
        scope
      });

      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error('timeout ready')), 15000)
        )
      ]);
    } catch (e) {
      throw new Error(
        'ШАГ sw: ' +
        ((e && (e.code || e.name)) || '') +
        ' ' +
        ((e && (e.message || '')) || e)
      );
    }

    let token;

    try {
      token = await api.getToken(messagingInstance, {
        vapidKey: PUSH_VAPID_KEY,
        serviceWorkerRegistration: registration
      });
    } catch (e) {
      throw new Error(
        'ШАГ getToken: ' +
        ((e && (e.code || e.name)) || '') +
        ' ' +
        ((e && (e.message || '')) || e)
      );
    }

    if (!token) {
      throw new Error('Firebase не выдал push-токен для этого устройства.');
    }

    const ua = navigator.userAgent;
    const platform = /iPhone|iPad|iPod/.test(ua)
      ? 'ios'
      : /Android/i.test(ua)
        ? 'android'
        : 'web';

    await pushWorker('push-register', {
      pushToken: token,
      deviceId: deviceId(),
      platform
    });

    localStorage.setItem('crewPushEnabled', '1');
    return { ok: true };
  }

  async function unregisterPush() {
    localStorage.setItem('crewPushEnabled', '0');

    if (!auth.currentUser || !session || session.role !== 'crew') {
      return;
    }

    const id = deviceId();

    try {
      await pushWorker('push-unregister', { deviceId: id });
    } catch (e) {
      console.warn('Не удалось удалить регистрацию push-устройства', e);
    }

    try {
      const api = await getMessagingApi();

      if (messagingInstance) {
        await api.deleteToken(messagingInstance);
      }
    } catch (e) {
      console.warn('Не удалось удалить локальный push-токен', e);
    }
  }

  // Удаляет задание и отметку о принятии в новой и старой структурах.
  async function removeTask(id, crewId) {
    const taskId = safe(id);
    const updates = {};

    if (crewId !== undefined && crewId !== null) {
      const cid = safe(crewId);

      updates['crewTasks/' + cid + '/' + taskId] = null;
      updates['crewAccepted/' + cid + '/' + taskId] = null;

      // Старый формат поддерживается для совместимости.
      updates['photoTasks/' + taskId] = null;
      updates['photoAccepted/' + taskId] = null;
    } else {
      const [tasksSnap, acceptedSnap] = await Promise.all([
        db.get(at('crewTasks')),
        db.get(at('crewAccepted'))
      ]);

      const tasks = tasksSnap.val() || {};
      const accepted = acceptedSnap.val() || {};

      for (const cid of Object.keys(tasks)) {
        if (tasks[cid] && Object.prototype.hasOwnProperty.call(tasks[cid], taskId)) {
          updates['crewTasks/' + safe(cid) + '/' + taskId] = null;
        }
      }

      for (const cid of Object.keys(accepted)) {
        if (
          accepted[cid] &&
          Object.prototype.hasOwnProperty.call(accepted[cid], taskId)
        ) {
          updates['crewAccepted/' + safe(cid) + '/' + taskId] = null;
        }
      }

      updates['photoTasks/' + taskId] = null;
      updates['photoAccepted/' + taskId] = null;
    }

    await db.update(db.ref(database), updates);
  }

  // Очищает все задания одного экипажа.
  async function clearCrewTasks(crewId) {
    const cid = safe(crewId);
    const updates = {};

    updates['crewTasks/' + cid] = null;
    updates['crewAccepted/' + cid] = null;

    // Находим старые задания экипажа в прежнем формате.
    const legacySnap = await db.get(at('photoTasks'));
    const legacyTasks = legacySnap.val() || {};

    for (const [id, task] of Object.entries(legacyTasks)) {
      if (task && safe(task.crewId) === cid) {
        updates['photoTasks/' + safe(id)] = null;
        updates['photoAccepted/' + safe(id)] = null;
      }
    }

    await db.update(db.ref(database), updates);
  }

  // Полная очистка заданий. queueState не затрагивается.
  async function clearTasks() {
    await db.update(db.ref(database), {
      crewTasks: null,
      crewAccepted: null,
      photoTasks: null,
      photoAccepted: null
    });
  }

  return {
    mode: 'firebase',

    getIdToken() {
      const user = auth.currentUser;

      if (!user) {
        return Promise.reject(new Error('Сначала войдите в аккаунт'));
      }

      return user.getIdToken();
    },

    onState(cb) {
      db.onValue(
        stateRef,
        snap => {
          const v = snap.val();
          cb(typeof v === 'string' ? v : null);
        },
        () => {}
      );
    },

    saveState(json) {
      return db.set(stateRef, json);
    },

    onPhotoData(cb) {
      photoCb = cb;
      watchPhotos();
    },

    async addTask(id, task) {
      const crewId = safe(task.crewId);
      const taskId = safe(id);

      await db.set(
        at('crewTasks/' + crewId + '/' + taskId),
        { ...task, crewId }
      );

      // Уведомление уходит в фоне.
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        pushWorker('push-send', {
          crewId,
          title: 'Новое задание',
          body: 'Вам отправлено фото задания. Откройте приложение.',
          taskId: String(id)
        }).catch(e =>
          console.warn('Задание сохранено, но push не отправлен', e)
        );
      }
    },

    async addTasks(items) {
      const updates = {};
      const notices = [];

      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) {
          throw new Error('Некорректное задание');
        }

        const crewId = safe(item.task.crewId);
        const taskId = safe(item.id);

        updates['crewTasks/' + crewId + '/' + taskId] = {
          ...item.task,
          crewId
        };

        const flights = (item.task.flights || [])
          .map(f => [f.flight, f.destination].filter(Boolean).join(' '))
          .filter(Boolean);

        notices.push({
          crewId,
          taskId: String(item.id),
          body: flights.length
            ? 'Назначено задание: ' + flights.join(', ')
            : 'Вам назначена новая работа'
        });
      }

      if (!Object.keys(updates).length) return;

      await db.update(db.ref(database), updates);

      // Ошибка push не отменяет сохранённое задание.
      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        const unique = new Map();

        for (const n of notices) {
          unique.set(n.crewId, n);
        }

        Promise.allSettled(
          [...unique.values()].map(n =>
            pushWorker('push-send', {
              crewId: n.crewId,
              title: 'Новое задание',
              body: n.body,
              taskId: n.taskId
            })
          )
        );
      }
    },

    removeTaskPhoto(id, crewId) {
      return db.update(
        at('crewTasks/' + safe(crewId) + '/' + safe(id)),
        {
          url: null,
          photoDeletedAt: Date.now()
        }
      );
    },

    // Полное удаление задания.
    removeTask,

    // Очистка заданий выбранного экипажа.
    clearCrewTasks,

    // Очистка всех заданий.
    clearTasks,

    // Принятие задания с привязкой к конкретному экипажу.
    acceptTask(id, crewId) {
      if (crewId === undefined || crewId === null) {
        return Promise.reject(new Error('Не указан экипаж'));
      }

      return db.runTransaction(
        at(
          'crewAccepted/' +
          safe(crewId) +
          '/' +
          safe(id)
        ),
        cur =>
          cur === null
            ? { at: db.serverTimestamp() }
            : undefined,
        { applyLocally: false }
      );
    },

    async getActiveCode(crewId) {
      crewId = safe(crewId);

      const all = (await db.get(at('crewCodes'))).val() || {};

      const found = Object.entries(all)
        .filter(([, data]) =>
          data &&
          safe(data.crewId) === crewId &&
          Number(data.expires) > Date.now()
        )
        .sort((a, b) =>
          Number(b[1].expires) - Number(a[1].expires)
        )[0];

      return found
        ? { code: found[0], expires: Number(found[1].expires) }
        : null;
    },

    async generateCode(crewId) {
      crewId = safe(crewId);

      await this.revokeCode(crewId);

      const all = (await db.get(at('crewCodes'))).val() || {};
      let code;

      do {
        code = String(
          crypto.getRandomValues(new Uint32Array(1))[0] % 100000
        ).padStart(5, '0');
      } while (all[code]);

      await db.set(
        at('crewCodes/' + code),
        {
          crewId,
          expires: Date.now() + 13 * 3600000
        }
      );

      return code;
    },

    async revokeCode(crewId) {
      crewId = safe(crewId);

      const all = (await db.get(at('crewCodes'))).val() || {};

      await Promise.all(
        Object.keys(all)
          .filter(c =>
            safe(all[c].crewId) === crewId ||
            all[c].expires < Date.now()
          )
          .map(c => db.remove(at('crewCodes/' + c)))
      );
    },

    onAuth(cb) {
      authCb = cb;
      au.onAuthStateChanged(auth, resolve);
    },

    enablePush() {
      return registerPush();
    },

    disablePush() {
      return unregisterPush();
    },

    isEditor(u) {
      return !!u && u.role === 'dispatcher';
    },

    login(name, pass) {
      const email = name.includes('@')
        ? name
        : name.toLowerCase() + '@queue.local';

      return au.signInWithEmailAndPassword(auth, email, pass);
    },

    async loginCode(code) {
      if (!/^\d{5}$/.test(code)) {
        throw new Error('code');
      }

      const { user } = await au.signInAnonymously(auth);
      pendingCodeLoginUid = user.uid;

      try {
        await db.set(
          at('sessions/' + user.uid),
          { code }
        );
      } catch (e) {
        pendingCodeLoginUid = null;
        await au.signOut(auth);
        throw e;
      }

      pendingCodeLoginUid = null;
      await resolve(user);
    },

    async logout() {
      // Выход не должен зависеть от связи с Worker.
      if (session && session.role === 'crew') {
        await Promise.race([
          unregisterPush(),
          new Promise(r => setTimeout(r, 2500))
        ]);
      }

      return au.signOut(auth);
    }
  };

  function stop() {
    offs.forEach(f => f());
    offs = [];
    clearTimeout(timer);
  }

  function emit(u) {
    session = u;

    if (authCb) authCb(u);

    watchPhotos();
  }

  async function resolve(user) {
    stop();

    if (!user) {
      return emit(null);
    }

    if (!user.isAnonymous) {
      const email = String(user.email || '').toLowerCase();

      const role = owners.includes(email)
        ? 'dispatcher'
        : email === DIRECTOR
          ? 'director'
          : '';

      return emit({
        email,
        role,
        name: email.split('@')[0]
      });
    }

    try {
      const code = (
        await db.get(at('sessions/' + user.uid + '/code'))
      ).val();

      if (!code) {
        if (pendingCodeLoginUid === user.uid) return;
        return;
      }

      const data = (
        await db.get(at('crewCodes/' + code))
      ).val();

      if (!data || data.expires <= Date.now()) {
        return au.signOut(auth);
      }

      const crewId = safe(data.crewId);

      stop();

      emit({
        email: '',
        role: 'crew',
        crewId,
        name: 'экипаж'
      });

      if (
        localStorage.getItem('crewPushEnabled') === '1' &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        registerPush().catch(e =>
          console.warn('Не удалось обновить push-регистрацию', e)
        );
      }

      offs.push(
        db.onValue(
          at('crewCodes/' + code),
          s => {
            if (!s.exists()) au.signOut(auth);
          },
          () => au.signOut(auth)
        )
      );

      timer = setTimeout(
        () => au.signOut(auth),
        data.expires - Date.now()
      );
    } catch (e) {
      au.signOut(auth);
    }
  }

  function watchPhotos() {
    photoOffs.forEach(f => f());
    photoOffs = [];

    if (!photoCb) return;

    const role = session && session.role;

    for (const [kind, root] of [
      ['tasks', 'crewTasks'],
      ['accepted', 'crewAccepted']
    ]) {
      photoCb(kind, {});

      if (!role) continue;

      const own = role === 'crew';
      const targetPath = own
        ? root + '/' + safe(session.crewId)
        : root;

      photoOffs.push(
        db.onValue(
          at(targetPath),
          snap => {
            const v = snap.val() || {};

            if (own) {
              photoCb(kind, v);
            } else {
              const flat = {};

              for (const [crewId, records] of Object.entries(v)) {
                for (const [id, record] of Object.entries(records || {})) {
                  flat[id] = Object.assign(
                    {
                      crewId: String(crewId),
                      id: String(id)
                    },
                    record || {}
                  );
                }
              }

              photoCb(kind, flat);
            }
          },
          () => photoCb(kind, null)
        )
      );
    }
  }
}

(async () => {
  try {
    window.Store = configured
      ? await firebaseStore()
      : localStore();
  } catch (e) {
    console.error('Не удалось подключить Firebase', e);
    window.Store = null;
  }

  if (window.Store) {
    window.dispatchEvent(new Event('store-ready'));
  }
})();

