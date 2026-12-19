
// Связь приложения с общей базой данных (Firebase Realtime Database + вход по почте).
// ВЕРСИЯ 4: исправлена очистка заданий и истории, синхронизация принятия заданий.
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';

// Публичные настройки Firebase.
const FALLBACK_CONFIG = {
  apiKey: 'AIzaSyBTmfY9ekMzdKB4akxVh8VxWnBQufAoY3k',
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

const owner = String(window.OWNER_EMAIL || FALLBACK_OWNER)
  .trim()
  .toLowerCase();

const owners = [owner, 'cargogtp@queue.local'].filter(Boolean);
const DIRECTOR = 'ruckspog@queue.local';

const PUSH_WORKER_URL = 'https://crew-photo-upload.evgeny55komolov.workers.dev/';
const PUSH_VAPID_KEY = 'BBtvAg2lcFJunYjgZnMryf0IKo3L8-EKOqjv1I937dv-6HpEMjpfvfgzbR7QBJuoEQtX5sVKGnPv7NqDSbMvEsA';

const PUSH_DEVICE_KEY = 'ochered_push_device_id';

// В Firebase нельзя использовать некоторые символы в ключах.
const safe = id => String(id).replace(/[.#$\[\]\/]/g, '_');

const configured = isConfigured(cfg);


// ======================================================
// ЛОКАЛЬНОЕ ХРАНИЛИЩЕ
// ======================================================

function localStore() {
  const KEY = 'queueState_local';
  const viewer = location.hash === '#viewer';

  return {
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
        const tasks = JSON.parse(
          localStorage.getItem('crewTasks_local') || '{}'
        );

        const flatTasks = {};

        Object.values(tasks).forEach(group => {
          Object.assign(flatTasks, group || {});
        });

        const accepted = JSON.parse(
          localStorage.getItem('crewAccepted_local') || '{}'
        );

        const flatAccepted = {};

        Object.values(accepted).forEach(group => {
          Object.assign(flatAccepted, group || {});
        });

        Object.assign(
          flatTasks,
          JSON.parse(localStorage.getItem('photoTasks') || '{}')
        );

        Object.assign(
          flatAccepted,
          JSON.parse(localStorage.getItem('photoAccepted') || '{}')
        );

        cb('tasks', flatTasks);
        cb('accepted', flatAccepted);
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

    addTask(id, task) {
      return this.put('photoTasks', id, task);
    },

    addTasks(items) {
      const all = JSON.parse(
        localStorage.getItem('crewTasks_local') || '{}'
      );

      for (const item of items || []) {
        if (!item || !item.id || !item.task || !item.task.crewId) {
          throw new Error('Некорректное задание');
        }

        const crewId = String(item.task.crewId);

        all[crewId] = all[crewId] || {};
        all[crewId][String(item.id)] = item.task;
      }

      localStorage.setItem('crewTasks_local', JSON.stringify(all));

      if (this.emit) this.emit();

      return Promise.resolve();
    },

    removeTaskPhoto(id, crewId) {
      const all = JSON.parse(
        localStorage.getItem('crewTasks_local') || '{}'
      );

      const task =
        all[String(crewId)] &&
        all[String(crewId)][String(id)];

      if (task) {
        task.url = null;
        task.photoDeletedAt = Date.now();

        localStorage.setItem(
          'crewTasks_local',
          JSON.stringify(all)
        );
      }

      if (this.emit) this.emit();

      return Promise.resolve();
    },

    async removeTask(id, crewId) {
      id = String(id);

      const tasks = JSON.parse(
        localStorage.getItem('crewTasks_local') || '{}'
      );

      const accepted = JSON.parse(
        localStorage.getItem('crewAccepted_local') || '{}'
      );

      if (crewId != null) {
        const cid = String(crewId);

        if (tasks[cid]) delete tasks[cid][id];
        if (accepted[cid]) delete accepted[cid][id];
      } else {
        for (const [cid, group] of Object.entries(tasks)) {
          if (
            group &&
            Object.prototype.hasOwnProperty.call(group, id)
          ) {
            delete group[id];

            if (accepted[cid]) {
              delete accepted[cid][id];
            }
          }
        }
      }

      // Удаляем также старые записи прежней версии.
      const oldTasks = JSON.parse(
        localStorage.getItem('photoTasks') || '{}'
      );

      const oldAccepted = JSON.parse(
        localStorage.getItem('photoAccepted') || '{}'
      );

      delete oldTasks[id];
      delete oldAccepted[id];

      localStorage.setItem(
        'crewTasks_local',
        JSON.stringify(tasks)
      );

      localStorage.setItem(
        'crewAccepted_local',
        JSON.stringify(accepted)
      );

      localStorage.setItem(
        'photoTasks',
        JSON.stringify(oldTasks)
      );

      localStorage.setItem(
        'photoAccepted',
        JSON.stringify(oldAccepted)
      );

      if (this.emit) this.emit();
    },

    async clearCrewTasks(crewId) {
      const cid = String(crewId);

      const tasks = JSON.parse(
        localStorage.getItem('crewTasks_local') || '{}'
      );

      const accepted = JSON.parse(
        localStorage.getItem('crewAccepted_local') || '{}'
      );

      const oldTasks = JSON.parse(
        localStorage.getItem('photoTasks') || '{}'
      );

      const oldAccepted = JSON.parse(
        localStorage.getItem('photoAccepted') || '{}'
      );

      const removedIds = new Set();

      if (tasks[cid]) {
        Object.keys(tasks[cid]).forEach(id => removedIds.add(id));
      }

      delete tasks[cid];
      delete accepted[cid];

      for (const [id, task] of Object.entries(oldTasks)) {
        if (task && String(task.crewId) === cid) {
          removedIds.add(id);
          delete oldTasks[id];
        }
      }

      for (const id of removedIds) {
        delete oldAccepted[id];
      }

      localStorage.setItem(
        'crewTasks_local',
        JSON.stringify(tasks)
      );

      localStorage.setItem(
        'crewAccepted_local',
        JSON.stringify(accepted)
      );

      localStorage.setItem(
        'photoTasks',
        JSON.stringify(oldTasks)
      );

      localStorage.setItem(
        'photoAccepted',
        JSON.stringify(oldAccepted)
      );

      if (this.emit) this.emit();
    },

    async clearTasks() {
      localStorage.setItem('crewTasks_local', '{}');
      localStorage.setItem('crewAccepted_local', '{}');
      localStorage.setItem('photoTasks', '{}');
      localStorage.setItem('photoAccepted', '{}');

      if (this.emit) this.emit();
    },

    acceptTask(id, crewId) {
      if (crewId == null) {
        return this.put('photoAccepted', String(id), {
          at: Date.now()
        });
      }

      const all = JSON.parse(
        localStorage.getItem('crewAccepted_local') || '{}'
      );

      const cid = String(crewId);

      all[cid] = all[cid] || {};
      all[cid][String(id)] = { at: Date.now() };

      localStorage.setItem(
        'crewAccepted_local',
        JSON.stringify(all)
      );

      if (this.emit) this.emit();

      return Promise.resolve();
    },

    async getActiveCode(crewId) {
      const all = JSON.parse(
        localStorage.getItem('crewCodes_local') || '{}'
      );

      const now = Date.now();

      const found = Object.entries(all).find(([, v]) =>
        v &&
        String(v.crewId) === String(crewId) &&
        Number(v.expires) > now
      );

      return found
        ? {
            code: found[0],
            expires: Number(found[1].expires)
          }
        : null;
    },

    async generateCode(crewId) {
      const all = JSON.parse(
        localStorage.getItem('crewCodes_local') || '{}'
      );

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
        code = String(
          Math.floor(Math.random() * 100000)
        ).padStart(5, '0');
      } while (all[code]);

      all[code] = {
        crewId: String(crewId),
        expires: now + 13 * 3600000
      };

      localStorage.setItem(
        'crewCodes_local',
        JSON.stringify(all)
      );

      return code;
    },

    async revokeCode(crewId) {
      const all = JSON.parse(
        localStorage.getItem('crewCodes_local') || '{}'
      );

      for (const [code, v] of Object.entries(all)) {
        if (
          !v ||
          String(v.crewId) === String(crewId) ||
          Number(v.expires) <= Date.now()
        ) {
          delete all[code];
        }
      }

      localStorage.setItem(
        'crewCodes_local',
        JSON.stringify(all)
      );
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
}


// ======================================================
// FIREBASE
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

  let authCb;
  let photoCb;
  let session = null;

  let offs = [];
  let photoOffs = [];
  let timer;

  let messagingModule = null;
  let messagingInstance = null;
  let foregroundListenerReady = false;

  let pendingCodeLoginUid = null;


  // ----------------------------------------------------
  // PUSH
  // ----------------------------------------------------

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

    if (!user) {
      throw new Error('Сначала войдите в аккаунт.');
    }

    const idToken = await user.getIdToken();

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);

    let response;

    try {
      response = await fetch(PUSH_WORKER_URL, {
        method: 'POST',

        headers: {
          'Content-Type': 'application/json'
        },

        body: JSON.stringify({
          action,
          idToken,
          ...payload
        }),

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
        data.error ||
        ('Сервер уведомлений: HTTP ' + response.status)
      );
    }

    return data;
  }


  async function getMessagingApi() {
    try {
      if (!messagingModule) {
        messagingModule = await import(
          SDK + 'firebase-messaging.js'
        );
      }

      if (!await messagingModule.isSupported()) {
        throw new Error(
          'Этот браузер не поддерживает push-уведомления.'
        );
      }

      if (!messagingInstance) {
        messagingInstance = messagingModule.getMessaging(app);
      }

      if (!foregroundListenerReady) {
        messagingModule.onMessage(
          messagingInstance,
          payload => {
            window.dispatchEvent(
              new CustomEvent('crew-push-message', {
                detail: payload
              })
            );
          }
        );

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
        'На iPhone сначала откройте сайт в Safari, нажмите «Поделиться» → «На экран Домой», затем запустите приложение с иконки и включите уведомления.'
      );
    }

    if (
      !('Notification' in window) ||
      !('serviceWorker' in navigator)
    ) {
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

    const swUrl = new URL(
      './firebase-messaging-sw.js',
      import.meta.url
    );

    const scope = new URL(
      './',
      import.meta.url
    ).pathname;

    let registration;

    try {
      registration = await navigator.serviceWorker.register(
        swUrl.href,
        { scope }
      );

      await Promise.race([
        navigator.serviceWorker.ready,

        new Promise((_, rej) =>
          setTimeout(
            () => rej(new Error('timeout ready')),
            15000
          )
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
      throw new Error(
        'Firebase не выдал push-токен для этого устройства.'
      );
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


  async function unregisterPush() {
    localStorage.setItem('crewPushEnabled', '0');

    if (
      !auth.currentUser ||
      !session ||
      session.role !== 'crew'
    ) {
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


  // ----------------------------------------------------
  // ВОЗВРАЩАЕМЫЕ МЕТОДЫ STORE
  // ----------------------------------------------------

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
        {
          ...task,
          crewId,
          id: taskId
        }
      );

      // Уведомление отправляется отдельно от сохранения задания.
      if (
        auth.currentUser &&
        !auth.currentUser.isAnonymous
      ) {
        pushWorker('push-send', {
          crewId,
          title: 'Новое задание',
          body: 'Вам отправлено фото задания. Откройте приложение.',
          taskId
        }).catch(e =>
          console.warn(
            'Задание сохранено, но push не отправлен',
            e
          )
        );
      }
    },


    async addTasks(items) {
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

        updates[
          'crewTasks/' + crewId + '/' + taskId
        ] = {
          ...item.task,
          crewId,
          id: taskId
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
          taskId,

          body: flights.length
            ? 'Назначено задание: ' + flights.join(', ')
            : 'Вам назначена новая работа'
        });
      }

      if (!Object.keys(updates).length) return;

      await db.update(
        db.ref(database),
        updates
      );

      // Ошибка push не отменяет сохранение заданий.
      if (
        auth.currentUser &&
        !auth.currentUser.isAnonymous
      ) {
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
        at(
          'crewTasks/' +
          safe(crewId) +
          '/' +
          safe(id)
        ),
        {
          url: null,
          photoDeletedAt: Date.now()
        }
      );
    },


    // Удаление одного задания.
    // Если crewId не передан — ищем задание у всех экипажей.
    async removeTask(id, crewId) {
      const taskId = safe(id);
      const jobs = [];

      if (crewId != null) {
        const cid = safe(crewId);

        jobs.push(
          db.remove(
            at('crewTasks/' + cid + '/' + taskId)
          )
        );

        jobs.push(
          db.remove(
            at('crewAccepted/' + cid + '/' + taskId)
          )
        );
      } else {
        const all = (
          await db.get(at('crewTasks'))
        ).val() || {};

        for (const [cid, records] of Object.entries(all)) {
          if (
            records &&
            Object.prototype.hasOwnProperty.call(
              records,
              taskId
            )
          ) {
            jobs.push(
              db.remove(
                at('crewTasks/' + cid + '/' + taskId)
              )
            );

            jobs.push(
              db.remove(
                at('crewAccepted/' + cid + '/' + taskId)
              )
            );
          }
        }
      }

      // Удаляем возможные старые записи прежней структуры.
      jobs.push(
        db.remove(at('photoTasks/' + taskId))
      );

      jobs.push(
        db.remove(at('photoAccepted/' + taskId))
      );

      await Promise.all(jobs);
    },


    // Очистка заданий только одного экипажа.
    async clearCrewTasks(crewId) {
      const cid = safe(crewId);

      const jobs = [
        db.remove(at('crewTasks/' + cid)),
        db.remove(at('crewAccepted/' + cid))
      ];

      // Проверяем старые задания прежней версии.
      const oldTasks = (
        await db.get(at('photoTasks'))
      ).val() || {};

      const oldAccepted = (
        await db.get(at('photoAccepted'))
      ).val() || {};

      for (const [id, task] of Object.entries(oldTasks)) {
        if (
          task &&
          safe(task.crewId) === cid
        ) {
          jobs.push(
            db.remove(at('photoTasks/' + safe(id)))
          );

          jobs.push(
            db.remove(at('photoAccepted/' + safe(id)))
          );
        }
      }

      // Не оставляем старые отметки о принятии без задания.
      for (const [id, accepted] of Object.entries(oldAccepted)) {
        if (
          accepted &&
          accepted.crewId &&
          safe(accepted.crewId) === cid
        ) {
          jobs.push(
            db.remove(at('photoAccepted/' + safe(id)))
          );
        }
      }

      await Promise.all(jobs);
    },


    // Полная очистка заданий всех экипажей.
    // queueState намеренно не трогаем.
    async clearTasks() {
      await Promise.all([
        db.remove(at('crewTasks')),
        db.remove(at('crewAccepted')),
        db.remove(at('photoTasks')),
        db.remove(at('photoAccepted'))
      ]);
    },


    // Экипаж подтверждает принятие задания.
    acceptTask(id, crewId) {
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

      const all = (
        await db.get(at('crewCodes'))
      ).val() || {};

      const found = Object.entries(all)
        .filter(([, data]) =>
          data &&
          safe(data.crewId) === crewId &&
          Number(data.expires) > Date.now()
        )
        .sort(
          (a, b) =>
            Number(b[1].expires) -
            Number(a[1].expires)
        )[0];

      return found
        ? {
            code: found[0],
            expires: Number(found[1].expires)
          }
        : null;
    },


    async generateCode(crewId) {
      crewId = safe(crewId);

      await this.revokeCode(crewId);

      const all = (
        await db.get(at('crewCodes'))
      ).val() || {};

      let code;

      do {
        code = String(
          crypto.getRandomValues(
            new Uint32Array(1)
          )[0] % 100000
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

      return au.signInWithEmailAndPassword(
        auth,
        email,
        pass
      );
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
      // Выход не должен зависеть от Worker.
      if (
        session &&
        session.role === 'crew'
      ) {
        await Promise.race([
          unregisterPush(),

          new Promise(r =>
            setTimeout(r, 2500)
          )
        ]);
      }

      return au.signOut(auth);
    }
  };


  // ----------------------------------------------------
  // ВНУТРЕННИЕ ФУНКЦИИ FIREBASE
  // ----------------------------------------------------

  function at(path) {
    return db.ref(database, path);
  }


  function stop() {
    offs.forEach(f => f());
    offs = [];

    clearTimeout(timer);
  }


  function emit(u) {
    session = u;

    if (authCb) {
      authCb(u);
    }

    watchPhotos();
  }


  async function resolve(user) {
    stop();

    if (!user) {
      return emit(null);
    }

    if (!user.isAnonymous) {
      const email = String(
        user.email || ''
      ).toLowerCase();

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
        await db.get(
          at('sessions/' + user.uid + '/code')
        )
      ).val();

      if (!code) {
        if (pendingCodeLoginUid === user.uid) {
          return;
        }

        return;
      }

      const data = (
        await db.get(
          at('crewCodes/' + code)
        )
      ).val();

      if (
        !data ||
        data.expires <= Date.now()
      ) {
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
            if (!s.exists()) {
              au.signOut(auth);
            }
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


  // ----------------------------------------------------
  // СИНХРОНИЗАЦИЯ ЗАДАНИЙ И ПРИНЯТИЯ
  // ----------------------------------------------------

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
