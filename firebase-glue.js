
// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
// ВЕРСИЯ 7: POST BACKEND через Google Apps Script.
// Сохранены авторизация, роли, очередь, фотографии и push.

// ======================================================
// FIREBASE CONFIG
// ======================================================

const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';

const FALLBACK_CONFIG = {
  apiKey: 'AIzaSyBTmfY9ekMzdKB4akvXhV8oWnBQufAoY3k',
  authDomain: 'ochered-cargo.firebaseapp.com',
  databaseURL: 'https://ochered-cargo-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'ochered-cargo',
  messagingSenderId: '987486741774',
  appId: '1:987486741774:web:cc9d3170def286ff18a35f6'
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

const owner = String(window.OWNER_EMAIL || FALLBACK_OWNER)
  .trim()
  .toLowerCase();

const owners = [owner, 'cargogtp@queue.local'].filter(Boolean);
const DIRECTOR = 'ruckspog@queue.local';

// Google Apps Script POST endpoint.
const BACKEND_POST_URL =
  'https://script.google.com/macros/s/AKfycbwFfnwBhpA3w9gHgVEH7t7-etkLqNxoEAGm0EKFpccYTFTAPxejgjyyigrCrkzabpjU-g/exec';

const PUSH_VAPID_KEY =
  'BBtvAg2lcFJunYjgZnMryf0IKo3L8-EKOqjv1I937dv-6HpEMjpfvfgzbR7QBJuoEQtX5sVKGnPv7NqDSbMvEsA';

const PUSH_DEVICE_KEY = 'ochered_push_device_id';

const safe = id => String(id).replace(/[.#$\[\]\/]/g, '_');
const configured = isConfigured(cfg);


// ======================================================
// ЛОКАЛЬНОЕ ХРАНИЛИЩЕ
// ======================================================

function localStore() {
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
      cb(viewer ? null : {
        email: 'local',
        role: 'dispatcher',
        name: 'local'
      });
    },

    isEditor(u) {
      return !!u && (
        u.role === 'dispatcher' || u.email === 'local'
      );
    },

    onTrackingCurrent(cb) {
      try { if (typeof cb === 'function') cb({}); } catch (e) {}
      return function unsubscribeTracking() {};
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

        const legacyTasks = read('photoTasks');
        const legacyAccepted = read('photoAccepted');

        Object.entries(legacyTasks).forEach(([id, task]) => {
          if (!flatTasks[id]) flatTasks[id] = task;
        });

        Object.entries(legacyAccepted).forEach(([id, val]) => {
          if (!flatAccepted[id]) flatAccepted[id] = val;
        });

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

    setTaskMates(changes) {
      const all = read('crewTasks_local');

      for (const c of changes) {
        const task = (all[String(c.crewId)] || {})[String(c.id)];
        if (task) task.mates = c.mates;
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

      const legacyTasks = read('photoTasks');
      const legacyAccepted = read('photoAccepted');

      delete legacyTasks[id];
      delete legacyAccepted[id];

      write('photoTasks', legacyTasks);
      write('photoAccepted', legacyAccepted);

      emitPhotos();
      return Promise.resolve();
    },

    clearCrewTasks(crewId) {
      const cid = String(crewId);

      const tasks = read('crewTasks_local');
      const accepted = read('crewAccepted_local');

      delete tasks[cid];
      delete accepted[cid];

      write('crewTasks_local', tasks);
      write('crewAccepted_local', accepted);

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

    clearTasks() {
      write('crewTasks_local', {});
      write('crewAccepted_local', {});
      write('photoTasks', {});
      write('photoAccepted', {});
      emitPhotos();
      return Promise.resolve();
    },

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
        code = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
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


// ======================================================
// FIREBASE STORE
// ======================================================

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

  let authCb = null;
  let stateCb = null;
  let photoCb = null;
  let session = null;

  let stateOff = null;
  let offs = [];
  let photoOffs = [];
  let timer = null;

  let messagingModule = null;
  let messagingInstance = null;
  let foregroundListenerReady = false;
  let pendingCodeLoginUid = null;

  // GPS tracking state (separate from Push)
  let gpsWatchId = null;
  let gpsWatchdogTimer = null;
  let gpsCrewId = null;
  let gpsShiftId = null;
  let gpsStarting = false;
  let gpsLastWriteAt = 0;
  let gpsLastFixAt = 0;
  const GPS_STALE_MS = 120000;
  const GPS_MIN_WRITE_MS = 25000;
  const GPS_FIX_TIMEOUT_MS = 90000;


  // ====================================================
  // GOOGLE APPS SCRIPT POST BACKEND
  // ====================================================

  let backendRequests = new Map();
  let backendListenerInstalled = false;

  function backendMessageListener(event) {
    const data = event.data;

    if (!data || typeof data !== 'object') return;

    if (data.type !== 'OCHERED_RESPONSE') return;

    const requestId = data.requestId;

    if (!requestId || !backendRequests.has(requestId)) return;

    const request = backendRequests.get(requestId);

    backendRequests.delete(requestId);
    clearTimeout(request.timeout);

    if (request.frame) {
      request.frame.remove();
    }

    if (data.error) {
      request.reject(new Error(String(data.error)));
      return;
    }

    const result = data.result || {};

    if (result.error) {
      request.reject(
        new Error(String(result.code || result.error))
      );
      return;
    }

    request.resolve(result);
  }

  function installBackendListener() {
    if (backendListenerInstalled) return;

    window.addEventListener('message', backendMessageListener);
    backendListenerInstalled = true;
  }

  async function pushWorker(action, payload = {}) {
    const user = auth.currentUser;

    if (!user) {
      throw new Error('Сначала войдите в аккаунт.');
    }

    const idToken = await user.getIdToken();

    installBackendListener();

    const requestId =
      'req_' +
      Date.now() +
      '_' +
      Math.random().toString(36).slice(2);

    const result = await new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');

      frame.name = requestId;
      frame.src = 'about:blank';
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;

      frame.style.position = 'fixed';
      frame.style.width = '1px';
      frame.style.height = '1px';
      frame.style.opacity = '0';
      frame.style.pointerEvents = 'none';
      frame.style.left = '-10px';
      frame.style.bottom = '-10px';
      frame.style.border = '0';

      document.body.appendChild(frame);

      const timeout = setTimeout(() => {
        backendRequests.delete(requestId);

        if (frame.parentNode) {
          frame.remove();
        }

        reject(
          new Error(
            'Google Apps Script не ответил на POST-запрос: ' + action
          )
        );
      }, 30000);

      backendRequests.set(requestId, {
        resolve,
        reject,
        timeout,
        frame
      });

      try {
        const form = document.createElement('form');

        form.method = 'POST';
        form.action = BACKEND_POST_URL;
        form.target = requestId;
        form.acceptCharset = 'UTF-8';
        form.style.display = 'none';

        const fields = {
          requestId: requestId,
          payload: JSON.stringify({
            ...payload,
            action: action,
            idToken: idToken
          })
        };

        Object.keys(fields).forEach(function(key) {
          const input = document.createElement('input');

          input.type = 'hidden';
          input.name = key;
          input.value = fields[key];

          form.appendChild(input);
        });

        document.body.appendChild(form);

        form.submit();

        form.remove();

      } catch (error) {
        clearTimeout(timeout);
        backendRequests.delete(requestId);

        if (frame.parentNode) {
          frame.remove();
        }

        reject(
          new Error(
            'Не удалось отправить POST-запрос: ' +
            ((error && error.message) || error)
          )
        );
      }
    });

    return result;
  }


  // ====================================================
  // FIREBASE DATABASE
  // ====================================================

  function at(path) {
    return db.ref(database, path);
  }

  function requireEditor() {
    if (!session || session.role !== 'dispatcher') {
      throw new Error('PERMISSION_DENIED');
    }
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


  // ====================================================
  // FIREBASE MESSAGING
  // ====================================================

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


  // ====================================================
  // РЕГИСТРАЦИЯ PUSH
  // ====================================================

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

    const platform =
      /iPhone|iPad|iPod/.test(ua)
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


  // ====================================================
  // ОТКЛЮЧЕНИЕ PUSH
  // ====================================================

  async function unregisterPush() {
    localStorage.setItem('crewPushEnabled', '0');

    if (!auth.currentUser || !session || session.role !== 'crew') {
      return;
    }

    const id = deviceId();

    try {
      await pushWorker('push-unregister', {
        deviceId: id
      });
    } catch (e) {
      console.warn(
        'Не удалось удалить регистрацию push-устройства',
        e
      );
    }

    try {
      const api = await getMessagingApi();

      if (messagingInstance) {
        await api.deleteToken(messagingInstance);
      }
    } catch (e) {
      console.warn(
        'Не удалось удалить локальный push-токен',
        e
      );
    }
  }


  // ====================================================
  // УДАЛЕНИЕ ЗАДАНИЯ
  // ====================================================

  async function removeTask(id, crewId) {
    requireEditor();

    const taskId = safe(id);
    const updates = {};

    if (crewId !== undefined && crewId !== null) {
      const cid = safe(crewId);

      updates['crewTasks/' + cid + '/' + taskId] = null;
      updates['crewAccepted/' + cid + '/' + taskId] = null;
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
        if (
          tasks[cid] &&
          Object.prototype.hasOwnProperty.call(tasks[cid], taskId)
        ) {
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


  // ====================================================
  // ОЧИСТКА ЗАДАНИЙ ЭКИПАЖА
  // ====================================================

  async function clearCrewTasks(crewId) {
    requireEditor();

    const cid = safe(crewId);
    const updates = {};

    updates['crewTasks/' + cid] = null;
    updates['crewAccepted/' + cid] = null;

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


  // ====================================================
  // ОЧИСТКА ВСЕХ ЗАДАНИЙ
  // ====================================================

  async function clearTasks() {
    requireEditor();

    await db.update(db.ref(database), {
      crewTasks: null,
      crewAccepted: null,
      photoTasks: null,
      photoAccepted: null
    });
  }


  // ====================================================
  // ОСТАНОВКА ПОДПИСОК
  // ====================================================

  function stop() {
    if (stateOff) {
      stateOff();
      stateOff = null;
    }

    offs.forEach(f => f());
    offs = [];

    photoOffs.forEach(f => f());
    photoOffs = [];

    clearTimeout(timer);
    timer = null;

    // Локальные GPS-таймеры гасим; active-запись освобождаем только при смене роли/logout
    clearGpsTimers();
  }


  // ====================================================
  // НАБЛЮДЕНИЕ ЗА СОСТОЯНИЕМ ОЧЕРЕДИ
  // ====================================================

  function watchState() {
    if (stateOff) {
      stateOff();
      stateOff = null;
    }

    if (!stateCb) return;

    if (!session || !session.role) {
      stateCb(null);
      return;
    }

    stateOff = db.onValue(
      stateRef,
      snap => {
        const v = snap.val();
        stateCb(typeof v === 'string' ? v : null);
      },
      () => stateCb(null)
    );
  }


  // ====================================================
  // НАБЛЮДЕНИЕ ЗА ФОТОЗАДАНИЯМИ
  // ====================================================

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
          () => photoCb(kind, {})
        )
      );
    }
  }


  // ====================================================
  // ОБНОВЛЕНИЕ СЕССИИ
  // ====================================================

  function emit(u) {
    const prev = session;
    session = u;

    // При выходе из роли экипажа останавливаем GPS и освобождаем active
    if (
      prev &&
      prev.role === 'crew' &&
      (!u || u.role !== 'crew' || safe(u.crewId) !== safe(prev.crewId))
    ) {
      stopGpsTracking(true).catch(e =>
        console.warn('GPS stop on role change', e)
      );
    }

    if (authCb) {
      authCb(u);
    }

    watchState();
    watchPhotos();
  }


  // ====================================================
  // ПРОВЕРКА АВТОРИЗАЦИИ
  // ====================================================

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

      if (!role) {
        await au.signOut(auth);
        return emit(null);
      }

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

        await au.signOut(auth);
        return emit(null);
      }

      const data = (
        await db.get(at('crewCodes/' + code))
      ).val();

      if (
        !data ||
        !data.crewId ||
        Number(data.expires) <= Date.now()
      ) {
        await au.signOut(auth);
        return emit(null);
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
          console.warn(
            'Не удалось обновить push-регистрацию',
            e
          )
        );
      }

      offs.push(
        db.onValue(
          at('crewCodes/' + code),
          s => {
            const val = s.val();

            if (
              !s.exists() ||
              !val ||
              Number(val.expires) <= Date.now()
            ) {
              au.signOut(auth);
            }
          },
          () => au.signOut(auth)
        )
      );

      timer = setTimeout(
        () => au.signOut(auth),
        Math.max(0, Number(data.expires) - Date.now())
      );
    } catch (e) {
      await au.signOut(auth);
      emit(null);
    }
  }


  // ====================================================
  // GPS-ОТСЛЕЖИВАНИЕ ЭКИПАЖЕЙ
  // ====================================================
  // Совместимо с Rules:
  // tracking/active — write если пусто / свой uid / heartbeat старше 120с
  // tracking/current — write только если active.uid==auth.uid и shiftId совпадает;
  //   lat/lng/accuracy/capturedAt/shiftId обязательны, accuracy число >= 0

  function clearGpsTimers() {
    if (gpsWatchId !== null) {
      try {
        navigator.geolocation.clearWatch(gpsWatchId);
      } catch (e) {}
      gpsWatchId = null;
    }
    if (gpsWatchdogTimer) {
      clearInterval(gpsWatchdogTimer);
      gpsWatchdogTimer = null;
    }
  }

  async function isStillGpsOwner(crewId, shiftId) {
    const user = auth.currentUser;
    if (!user || !crewId || !shiftId) return false;
    try {
      const snap = await db.get(at('tracking/active/' + safe(crewId)));
      const val = snap.val();
      return !!(
        val &&
        val.uid === user.uid &&
        val.shiftId === shiftId
      );
    } catch (e) {
      return false;
    }
  }

  async function releaseGpsActive(crewId, shiftId) {
    const user = auth.currentUser;
    if (!user || !crewId || !shiftId) return;
    try {
      await db.runTransaction(
        at('tracking/active/' + safe(crewId)),
        cur => {
          if (
            cur &&
            cur.uid === user.uid &&
            cur.shiftId === shiftId
          ) {
            return null;
          }
          return;
        }
      );
    } catch (e) {
      console.warn('GPS: не удалось освободить active', e);
    }
  }

  async function stopGpsTracking(releaseActive) {
    const crewId = gpsCrewId;
    const shiftId = gpsShiftId;
    clearGpsTimers();
    gpsCrewId = null;
    gpsShiftId = null;
    gpsStarting = false;
    gpsLastWriteAt = 0;
    gpsLastFixAt = 0;
    if (releaseActive && crewId && shiftId) {
      await releaseGpsActive(crewId, shiftId);
      // tracking/current не удаляем: Rules/диспетчер — последняя точка
    }
  }

  function normalizeAccuracy(acc) {
    const n = Number(acc);
    if (Number.isFinite(n) && n >= 0) return n;
    // Rules требуют number >= 0; неизвестная точность — большое значение
    return 9999;
  }

  /**
   * Запись координат + heartbeat.
   * Heartbeat обновляется ТОЛЬКО вместе с реальной фиксацией координат,
   * чтобы не удерживать роль при «мёртвом» GPS.
   */
  async function writeGpsPosition(pos) {
    if (!gpsCrewId || !gpsShiftId || !pos || !pos.coords) return;
    const now = Date.now();
    const coords = pos.coords;
    const lat = Number(coords.latitude);
    const lng = Number(coords.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return;

    // throttle записи current
    if (now - gpsLastWriteAt < GPS_MIN_WRITE_MS) {
      // фиксация была — отмечаем свежесть для watchdog
      gpsLastFixAt = now;
      return;
    }

    // Проверка владения ролью до любой записи
    if (!(await isStillGpsOwner(gpsCrewId, gpsShiftId))) {
      await stopGpsTracking(false);
      return;
    }

    const accuracy = normalizeAccuracy(coords.accuracy);
    const crewPath = safe(gpsCrewId);
    const shiftId = gpsShiftId;

    try {
      // 1) Сначала координаты в tracking/current
      await db.set(at('tracking/current/' + crewPath), {
        lat: lat,
        lng: lng,
        accuracy: accuracy,
        capturedAt: now,
        shiftId: shiftId
      });
    } catch (e) {
      console.warn('GPS: не удалось записать координаты', e);
      // При отказе Rules (потеряли роль) — останавливаемся, heartbeat не трогаем
      if (!(await isStillGpsOwner(gpsCrewId, gpsShiftId))) {
        await stopGpsTracking(false);
      }
      return;
    }

    // 2) Heartbeat только после успешной записи координат
    // Повторная проверка: роль могла уйти между set current и update active
    if (!(await isStillGpsOwner(gpsCrewId, gpsShiftId))) {
      await stopGpsTracking(false);
      return;
    }

    try {
      await db.update(at('tracking/active/' + crewPath), {
        heartbeatAt: now - 500
      });
      gpsLastWriteAt = now;
      gpsLastFixAt = now;
    } catch (e) {
      console.warn('GPS: координаты записаны, но heartbeat не обновлён', e);
      if (!(await isStillGpsOwner(gpsCrewId, gpsShiftId))) {
        await stopGpsTracking(false);
      }
      // Координаты уже в current — фиксируем локальную свежесть,
      // чтобы watchdog не сразу освободил роль из-за сбоя update
      gpsLastWriteAt = now;
      gpsLastFixAt = now;
    }
  }

  /**
   * Watchdog: если координаты не приходят > 90с — освобождаем роль,
   * чтобы через 120с другой телефон мог захватить active.
   */
  function startGpsWatchdog() {
    if (gpsWatchdogTimer) {
      clearInterval(gpsWatchdogTimer);
    }
    gpsWatchdogTimer = setInterval(() => {
      if (!gpsCrewId || !gpsShiftId) return;
      if (!gpsLastFixAt) return;
      if (Date.now() - gpsLastFixAt < GPS_FIX_TIMEOUT_MS) return;
      console.warn('GPS: нет координат > 90с, освобождаем роль');
      stopGpsTracking(true).catch(() => {});
    }, 15000);
  }

  function startGpsWatchers() {
    if (!navigator.geolocation) return;
    clearGpsTimers();

    gpsWatchId = navigator.geolocation.watchPosition(
      pos => {
        writeGpsPosition(pos).catch(() => {});
      },
      err => {
        console.warn('GPS watchPosition', err && err.code, err && err.message);
        if (err && Number(err.code) === 1) {
          // permission revoked
          stopGpsTracking(true).then(() => {
            au.signOut(auth).catch(() => {});
          });
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 30000,
        timeout: 20000
      }
    );

    startGpsWatchdog();
  }

  /**
   * Атомарный захват роли основного телефона (runTransaction).
   * Совпадает с Rules.write: пусто / свой uid / heartbeat старше 120с.
   */
  async function claimGpsActiveRole(crewId) {
    const user = auth.currentUser;
    if (!user || !user.isAnonymous) return { claimed: false, shiftId: null };

    const uid = user.uid;
    const path = at('tracking/active/' + safe(crewId));

    try {
      const tx = await db.runTransaction(path, current => {
        const now = Date.now();
        if (
          current &&
          current.uid &&
          current.heartbeatAt &&
          now - Number(current.heartbeatAt) < GPS_STALE_MS
        ) {
          if (current.uid === uid && current.shiftId) {
            // Продолжаем свою смену
            return {
              uid: current.uid,
              shiftId: current.shiftId,
              startedAt: Number(current.startedAt) || now,
              heartbeatAt: now - 500
            };
          }
          // Чужой живой держатель — не перехватываем
          return;
        }
        // Нет записи или heartbeat устарел — новая смена
        const shiftId =
          (typeof crypto !== 'undefined' && crypto.randomUUID)
            ? crypto.randomUUID()
            : 's_' + now + '_' + Math.random().toString(36).slice(2, 10);
        return {
          uid,
          shiftId,
          startedAt: now - 500,
          heartbeatAt: now - 500
        };
      });

      if (!tx || tx.committed === false) {
        return { claimed: false, shiftId: null };
      }

      const val = tx.snapshot && typeof tx.snapshot.val === 'function'
        ? tx.snapshot.val()
        : null;

      if (!val || val.uid !== uid || !val.shiftId) {
        return { claimed: false, shiftId: null };
      }

      return { claimed: true, shiftId: String(val.shiftId) };
    } catch (e) {
      console.warn('GPS claim transaction', e);
      return { claimed: false, shiftId: null };
    }
  }

  function requestGeolocationOnce() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        const err = new Error('geolocation_unavailable');
        err.code = 2;
        reject(err);
        return;
      }
      // maximumAge:0 — всегда свежий запрос, чтобы система показала диалог разрешения
      navigator.geolocation.getCurrentPosition(
        pos => resolve(pos),
        err => reject(err),
        {
          enableHighAccuracy: true,
          timeout: 25000,
          maximumAge: 0
        }
      );
    });
  }

  /**
   * После успешного входа экипажа.
   * 1) Быстрая проверка: если другой телефон уже основной (heartbeat свежий) — выходим БЕЗ запроса геолокации.
   * 2) Иначе мы кандидат: сначала запрашиваем геолокацию (чтобы система показала диалог),
   *    затем атомарно захватываем роль, пишем координаты и запускаем watch.
   * При отказе в геолокации — вход отменяется (geolocation_denied).
   * При timeout/unavailable — вход без GPS.
   */
  async function tryStartGpsForCrew(crewId) {
    if (!crewId || gpsStarting) return;
    if (
      session &&
      session.role === 'crew' &&
      gpsCrewId === safe(crewId) &&
      gpsShiftId
    ) {
      return;
    }

    const user = auth.currentUser;
    if (!user || !user.isAnonymous) return;

    gpsStarting = true;
    try {
      const crewKey = safe(crewId);

      // --- Уже есть живой основной телефон другого устройства?
      try {
        const snap = await db.get(at('tracking/active/' + crewKey));
        const cur = snap.val();
        if (
          cur &&
          cur.uid &&
          cur.uid !== user.uid &&
          cur.heartbeatAt &&
          Date.now() - Number(cur.heartbeatAt) < GPS_STALE_MS
        ) {
          console.info('GPS: роль занята другим телефоном, вход без трекинга');
          return;
        }
      } catch (e) {
        console.warn('GPS: не удалось прочитать active', e);
      }

      if (!auth.currentUser || !session || session.role !== 'crew') return;

      // --- Кандидат: запрашиваем геолокацию ДО claim
      let pos;
      try {
        pos = await requestGeolocationOnce();
      } catch (geoErr) {
        if (geoErr && Number(geoErr.code) === 1) {
          const e = new Error('geolocation_denied');
          e.code = 'geolocation_denied';
          throw e;
        }
        console.warn('GPS: геолокация недоступна, вход без трекинга', geoErr);
        return;
      }

      if (!auth.currentUser || !session || session.role !== 'crew') return;

      // --- Захват роли
      const { claimed, shiftId } = await claimGpsActiveRole(crewId);
      if (!claimed || !shiftId) {
        console.warn('GPS: не удалось захватить роль active (claim)');
        return;
      }

      if (!(await isStillGpsOwner(crewId, shiftId))) {
        console.warn('GPS: роль потеряна сразу после claim');
        return;
      }
      if (!auth.currentUser || !session || session.role !== 'crew') {
        await releaseGpsActive(crewId, shiftId);
        return;
      }

      gpsCrewId = crewKey;
      gpsShiftId = shiftId;
      gpsLastFixAt = Date.now();
      await writeGpsPosition(pos);
      if (gpsCrewId && gpsShiftId) {
        startGpsWatchers();
      }
    } finally {
      gpsStarting = false;
    }
  }


  // ====================================================
  // ПУБЛИЧНЫЙ ИНТЕРФЕЙС STORE
  // ====================================================

  return {
    mode: 'firebase',

    getIdToken() {
      const user = auth.currentUser;

      if (!user) {
        return Promise.reject(
          new Error('Сначала войдите в аккаунт')
        );
      }

      return user.getIdToken();
    },

    onState(cb) {
      stateCb = cb;
      watchState();
    },

    saveState(json) {
      try {
        requireEditor();
      } catch (e) {
        return Promise.reject(e);
      }

      return db.set(stateRef, json);
    },

    onPhotoData(cb) {
      photoCb = cb;
      watchPhotos();
    },

    // -----------------------------------------------
    // Подписка на GPS-координаты экипажей (карта)
    // Rules: read только на tracking/current/$crew, НЕ на родителя.
    // Поэтому слушаем каждый экипаж отдельно (ids из очереди).
    // Только dispatcher / director.
    // -----------------------------------------------
    onTrackingCurrent(cb, crewIds) {
      if (typeof cb !== 'function') {
        return function () {};
      }
      const role = session && session.role;
      if (role !== 'dispatcher' && role !== 'director') {
        try { cb({}); } catch (e) {}
        return function () {};
      }

      const ids = [];
      const seen = {};
      (Array.isArray(crewIds) ? crewIds : []).forEach(id => {
        const k = safe(id);
        if (!k || seen[k]) return;
        seen[k] = true;
        ids.push(k);
      });

      if (!ids.length) {
        try { cb({}); } catch (e) {}
        return function () {};
      }

      const merged = {};
      const unsubs = [];

      function emit() {
        try {
          cb(Object.assign({}, merged));
        } catch (e) {
          console.warn('onTrackingCurrent callback', e);
        }
      }

      ids.forEach(crewId => {
        try {
          const off = db.onValue(
            at('tracking/current/' + crewId),
            snap => {
              const val = snap.val();
              if (val && typeof val === 'object') {
                merged[crewId] = val;
              } else {
                delete merged[crewId];
              }
              emit();
            },
            err => {
              console.warn('onTrackingCurrent', crewId, err);
              delete merged[crewId];
              emit();
            }
          );
          if (typeof off === 'function') unsubs.push(off);
        } catch (e) {
          console.warn('onTrackingCurrent subscribe', crewId, e);
        }
      });

      // первый emit на случай если все null
      emit();

      return function unsubscribeTracking() {
        unsubs.forEach(fn => {
          try { fn(); } catch (e) {}
        });
        unsubs.length = 0;
      };
    },

    // -----------------------------------------------
    // Добавление одного задания
    // -----------------------------------------------

    async addTask(id, task) {
      requireEditor();

      const crewId = safe(task.crewId);
      const taskId = safe(id);

      await db.set(
        at('crewTasks/' + crewId + '/' + taskId),
        { ...task, crewId }
      );

      if (auth.currentUser && !auth.currentUser.isAnonymous) {
        pushWorker('push-send', {
          crewId,
          title: 'Новое задание',
          body: 'Вам отправлено фото задания. Откройте приложение.',
          taskId: String(id)
        }).catch(e =>
          console.warn(
            'Задание сохранено, но push не отправлен',
            e
          )
        );
      }
    },

    // -----------------------------------------------
    // Добавление нескольких заданий
    // -----------------------------------------------

    async addTasks(items) {
      requireEditor();

      const updates = {};
      const notices = [];

      for (const item of items || []) {
        if (
          !item ||
          !item.id ||
          !item.task ||
          !item.task.crewId
        ) {
          throw new Error('Некорректное задание');
        }

        const crewId = safe(item.task.crewId);
        const taskId = safe(item.id);

        updates['crewTasks/' + crewId + '/' + taskId] = {
          ...item.task,
          crewId
        };

        const flights = (item.task.flights || [])
          .map(f =>
            [f.flight, f.destination]
              .filter(Boolean)
              .join(' ')
          )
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

    // -----------------------------------------------
    // Удаление фотографии задания
    // -----------------------------------------------

    setTaskMates(changes) {
      try {
        requireEditor();
      } catch (e) {
        return Promise.reject(e);
      }

      const updates = {};

      for (const c of changes) {
        updates['crewTasks/' + safe(c.crewId) + '/' + safe(c.id) + '/mates'] = c.mates;
      }

      return db.update(db.ref(database), updates);
    },

    removeTaskPhoto(id, crewId) {
      try {
        requireEditor();
      } catch (e) {
        return Promise.reject(e);
      }

      return db.update(
        at('crewTasks/' + safe(crewId) + '/' + safe(id)),
        {
          url: null,
          photoDeletedAt: Date.now()
        }
      );
    },

    removeTask,
    clearCrewTasks,
    clearTasks,

    // -----------------------------------------------
    // Принятие задания экипажем
    // -----------------------------------------------

    acceptTask(id, crewId) {
      if (crewId === undefined || crewId === null) {
        return Promise.reject(
          new Error('Не указан экипаж')
        );
      }

      const cid = safe(crewId);

      if (
        session &&
        session.role === 'crew' &&
        cid !== safe(session.crewId)
      ) {
        return Promise.reject(
          new Error('PERMISSION_DENIED')
        );
      }

      if (
        !session ||
        (
          session.role !== 'crew' &&
          session.role !== 'dispatcher'
        )
      ) {
        return Promise.reject(
          new Error('PERMISSION_DENIED')
        );
      }

      return db.runTransaction(
        at('crewAccepted/' + cid + '/' + safe(id)),
        cur => (
          cur === null
            ? { at: db.serverTimestamp() }
            : undefined
        ),
        { applyLocally: false }
      );
    },

    // -----------------------------------------------
    // Получение активного кода экипажа
    // -----------------------------------------------

    async getActiveCode(crewId) {
      requireEditor();

      crewId = safe(crewId);

      const all = (
        await db.get(at('crewCodes'))
      ).val() || {};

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
        ? {
            code: found[0],
            expires: Number(found[1].expires)
          }
        : null;
    },

    // -----------------------------------------------
    // Создание кода экипажа
    // -----------------------------------------------

    async generateCode(crewId) {
      requireEditor();

      crewId = safe(crewId);

      await this.revokeCode(crewId);

      const all = (
        await db.get(at('crewCodes'))
      ).val() || {};

      let code;

      do {
        code = String(
          crypto.getRandomValues(new Uint32Array(1))[0] % 10000
        ).padStart(4, '0');
      } while (all[code]);

      await db.set(at('crewCodes/' + code), {
        crewId,
        expires: Date.now() + 13 * 3600000
      });

      return code;
    },

    // -----------------------------------------------
    // Отзыв кода экипажа
    // -----------------------------------------------

    async revokeCode(crewId) {
      requireEditor();

      crewId = safe(crewId);

      const all = (
        await db.get(at('crewCodes'))
      ).val() || {};

      await Promise.all(
        Object.keys(all)
          .filter(c =>
            safe(all[c].crewId) === crewId ||
            all[c].expires < Date.now()
          )
          .map(c =>
            db.remove(at('crewCodes/' + c))
          )
      );
    },

    // -----------------------------------------------
    // Авторизация
    // -----------------------------------------------

    onAuth(cb) {
      authCb = cb;
      au.onAuthStateChanged(auth, resolve);
    },

    login(name, pass) {
      const email = name.includes('@')
        ? name
        : name.toLowerCase() + '@queue.local';

      return au.signInWithEmailAndPassword(
        auth,
        email,
        pass
      );
    },

    // -----------------------------------------------
    // Вход экипажа по четырёхзначному коду
    // -----------------------------------------------

    async loginCode(code) {
      if (!/^\d{4}$/.test(code)) {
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

      // GPS: только после успешного входа экипажа
      if (session && session.role === 'crew' && session.crewId) {
        try {
          await tryStartGpsForCrew(session.crewId);
        } catch (gpsErr) {
          if (
            gpsErr &&
            (gpsErr.code === 'geolocation_denied' ||
              gpsErr.message === 'geolocation_denied')
          ) {
            await stopGpsTracking(true);
            await au.signOut(auth);
            emit(null);
            const e = new Error('geolocation_denied');
            e.code = 'geolocation_denied';
            throw e;
          }
          console.warn('GPS start after login', gpsErr);
        }
      }
    },

    // -----------------------------------------------
    // Управление push
    // -----------------------------------------------
cloudinarySign() {
  return pushWorker('cloudinary-sign');
},
    enablePush() {
      return registerPush();
    },

    disablePush() {
      return unregisterPush();
    },

    // -----------------------------------------------
    // Проверка прав
    // -----------------------------------------------

    isEditor(u) {
      return !!u && u.role === 'dispatcher';
    },

    // -----------------------------------------------
    // Выход
    // -----------------------------------------------

    async logout() {
      stop();

      if (session && session.role === 'crew') {
        await Promise.race([
          Promise.all([
            unregisterPush().catch(() => {}),
            stopGpsTracking(true)
          ]),
          new Promise(r => setTimeout(r, 2500))
        ]);
      } else {
        await stopGpsTracking(true);
      }

      await au.signOut(auth);

      emit(null);
    }
  };
}


// ======================================================
// ЗАПУСК STORE
// ======================================================

(async () => {
  try {
    window.Store = configured
      ? await firebaseStore()
      : localStore();
  } catch (e) {
    console.error(
      'Не удалось подключить Firebase',
      e
    );

    window.Store = null;
  }

  if (window.Store) {
    window.dispatchEvent(
      new Event('store-ready')
    );
  }
})();
