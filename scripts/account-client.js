/*
 * AxiomAccount — browser client for Axiom accounts and the encrypted vault.
 *
 * The vault is a snapshot of this browser's Axiom data (localStorage, this
 * origin's script-visible cookies, and every IndexedDB database: files,
 * bookmarks, settings, proxy cookie jars). It is gzip-compressed and encrypted
 * here with AES-256-GCM under a random data key (DEK). The server stores only
 * ciphertext plus the DEK wrapped twice:
 *   - under a key derived from the account password (PBKDF2-SHA256, 600k), and
 *   - under a key derived from the recovery code (HKDF-SHA256).
 * The password and the plaintext DEK never leave the browser. The unwrapped
 * DEK is kept in a separate IndexedDB database ("axiom-account") as a
 * non-extractable CryptoKey and is deleted on sign-out.
 *
 * No session token is ever visible to JavaScript: the session is an HttpOnly
 * cookie scoped to /api. This script exposes no authenticated-fetch helper.
 */
(function (global) {
  'use strict';
  if (global.AxiomAccount) return;

  var STATE_DB = 'axiom-account';
  var STATE_STORE = 'state';
  var STATE_KEY = 'current';
  var CHANNEL = 'axiom-account';
  var ITERATIONS = 600000;
  var FORMAT = 1;
  var AUTO_INTERVAL_MS = 5 * 60 * 1000;
  var subtle = global.crypto && global.crypto.subtle;
  var listeners = [];
  var channel = null;
  try { channel = new BroadcastChannel(CHANNEL); } catch (e) { channel = null; }

  /* ------------------------------------------------------------ helpers */

  function fail(code, message) {
    var error = new Error(message || code);
    error.code = code;
    return error;
  }

  function b64url(bytes) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function unb64url(text) {
    var s = String(text).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var raw = atob(s);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function random(n) {
    var bytes = new Uint8Array(n);
    global.crypto.getRandomValues(bytes);
    return bytes;
  }

  function newRecoveryCode() { return b64url(random(32)); }

  // Display form: groups of four separated by spaces ('-' is part of the
  // base64url alphabet, so it cannot be a separator). Input ignores whitespace.
  function formatCode(code) { return code.match(/.{1,4}/g).join(' '); }
  function parseCode(text) { return String(text || '').replace(/\s/g, ''); }

  // One avatar for every surface (browser toolbar, profile panel, Settings).
  // Self-contained SVG: no icon-font ligature, and the initial carries the
  // `axiom-avatar` skip token so font-scramble.js leaves it literal while it
  // renders in the un-scrambled face. Colour is derived from the username so
  // every page shows the same picture for the same account.
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PERSON_PATH = 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Zm0 14a8 8 0 0 1-6.1-2.83C7.2 15.6 9.5 14.75 12 14.75s4.8.85 6.1 2.42A8 8 0 0 1 12 20Z';
  function avatarHue(name) {
    var hash = 0;
    for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    return hash % 360;
  }
  function avatar(user, options) {
    var size = (options && options.size) || 22;
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'axiom-avatar');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.style.display = 'block';
    svg.style.flex = 'none';
    var name = user && typeof user.username === 'string' ? user.username : '';
    if (!name) {
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('fill', 'currentColor');
      path.setAttribute('d', PERSON_PATH);
      svg.appendChild(path);
      return svg;
    }
    var circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '12');
    circle.setAttribute('fill', 'hsl(' + avatarHue(name.toLowerCase()) + ' 45% 42%)');
    var text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', '12'); text.setAttribute('y', '12');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('font-size', '12');
    text.setAttribute('font-weight', '600');
    text.setAttribute('fill', '#fff');
    text.setAttribute('font-family', "'Roboto Plain', 'Roboto', system-ui, sans-serif");
    text.textContent = Array.from(name)[0].toUpperCase();
    svg.appendChild(circle);
    svg.appendChild(text);
    return svg;
  }

  function emit(detail) {
    listeners.slice().forEach(function (fn) { try { fn(detail || {}); } catch (e) { /* listener bug */ } });
  }

  function announce(type) {
    emit({ type: type });
    if (channel) { try { channel.postMessage({ type: type }); } catch (e) { /* closed */ } }
  }
  if (channel) channel.onmessage = function (event) { if (event.data && event.data.type) emit({ type: event.data.type, remote: true }); };

  /* ---------------------------------------------------------------- API */

  function api(method, path, options) {
    options = options || {};
    var headers = { 'X-Axiom-Account': '1' };
    var body;
    if (options.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(options.json); }
    if (options.body !== undefined) { body = options.body; }
    Object.keys(options.headers || {}).forEach(function (k) { headers[k] = options.headers[k]; });
    return fetch(path, { method: method, headers: headers, body: body, credentials: 'same-origin', cache: 'no-store' })
      .then(function (response) {
        if (options.raw) return response;
        if (response.status === 204) return null;
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok) {
            var error = fail(data && data.error || 'HTTP_' + response.status);
            error.status = response.status;
            if (data && data.revision !== undefined) error.revision = data.revision;
            throw error;
          }
          return data;
        });
      }, function () { throw fail('NETWORK', 'Could not reach the server'); });
  }

  /* ------------------------------------------------------------- crypto */

  function passwordKek(password, salt, iterations) {
    return subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64url(salt), iterations: iterations },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }

  function recoveryKek(code) {
    return subtle.importKey('raw', unb64url(code), 'HKDF', false, ['deriveKey']).then(function (base) {
      return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0),
        info: new TextEncoder().encode('axiom-vault-recovery-v1') }, base, { name: 'AES-GCM', length: 256 }, false,
        ['encrypt', 'decrypt']);
    });
  }

  function wrap(kek, rawDek) {
    var iv = random(12);
    return subtle.encrypt({ name: 'AES-GCM', iv: iv }, kek, rawDek).then(function (ct) {
      var out = new Uint8Array(12 + ct.byteLength);
      out.set(iv, 0);
      out.set(new Uint8Array(ct), 12);
      return b64url(out);
    });
  }

  function unwrap(kek, wrapped) {
    var bytes = unb64url(wrapped);
    return subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, kek, bytes.subarray(12))
      .then(function (raw) { return new Uint8Array(raw); }, function () { throw fail('VAULT_KEY_MISMATCH'); });
  }

  function importDek(raw) {
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  function passwordWrap(password, rawDek) {
    var salt = b64url(random(16));
    return passwordKek(password, salt, ITERATIONS).then(function (kek) { return wrap(kek, rawDek); })
      .then(function (wrapped) { return { salt: salt, iterations: ITERATIONS, passwordWrap: wrapped }; });
  }

  function recoveryWrap(code, rawDek) {
    return recoveryKek(code).then(function (kek) { return wrap(kek, rawDek); });
  }

  function rawDekFromPassword(password, keys) {
    if (!keys || !keys.passwordWrap) return Promise.reject(fail('VAULT_KEY_MISSING'));
    return passwordKek(password, keys.salt, keys.iterations).then(function (kek) { return unwrap(kek, keys.passwordWrap); });
  }

  function sha256(bytes) {
    return subtle.digest('SHA-256', bytes).then(function (d) { return b64url(d); });
  }

  function pipeThrough(bytes, stream) {
    return new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()
      .then(function (buf) { return new Uint8Array(buf); });
  }

  /* ------------------------------------------------------ local state */

  function stateDb() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(STATE_DB, 1);
      request.onupgradeneeded = function () { request.result.createObjectStore(STATE_STORE); };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  function stateOp(mode, fn) {
    return stateDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STATE_STORE, mode);
        var result = fn(tx.objectStore(STATE_STORE));
        tx.oncomplete = function () { db.close(); resolve(result && 'result' in result ? result.result : undefined); };
        tx.onerror = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function loadState() {
    return stateOp('readonly', function (store) { return store.get(STATE_KEY); }).then(function (s) { return s || null; });
  }

  function saveState(state) {
    return stateOp('readwrite', function (store) { store.put(state, STATE_KEY); });
  }

  function patchState(changes) {
    return loadState().then(function (state) {
      if (!state) return null;
      Object.keys(changes).forEach(function (k) { state[k] = changes[k]; });
      return saveState(state).then(function () { return state; });
    });
  }

  function clearState() {
    return stateOp('readwrite', function (store) { store.delete(STATE_KEY); });
  }

  function storeUnlocked(user, rawDek, extra) {
    return importDek(rawDek).then(function (dek) {
      var state = { userId: user.id, username: user.username, dek: dek, revision: 0, lastHash: null,
        lastBackupAt: null, autoBackup: true, needsDecision: false, conflict: false };
      Object.keys(extra || {}).forEach(function (k) { state[k] = extra[k]; });
      return saveState(state).then(function () { return state; });
    });
  }

  /* -------------------------------------------------- value encoding */
  // IndexedDB values are structured-clone data; JSON needs tagged encodings.

  var TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];

  function encode(value) {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return Promise.resolve(value);
    if (typeof value === 'number') {
      return Promise.resolve(Number.isFinite(value) ? value : { $n: String(value) });
    }
    if (value === undefined) return Promise.resolve({ $u: 1 });
    if (typeof value === 'bigint') return Promise.resolve({ $bi: value.toString() });
    if (value instanceof Date) return Promise.resolve({ $d: value.getTime() });
    if (value instanceof RegExp) return Promise.resolve({ $re: value.source, f: value.flags });
    if (value instanceof ArrayBuffer) return Promise.resolve({ $ab: b64url(new Uint8Array(value)) });
    if (ArrayBuffer.isView(value)) {
      return Promise.resolve({ $ta: value.constructor.name,
        b: b64url(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) });
    }
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      return value.arrayBuffer().then(function (buf) {
        var out = { $blob: b64url(new Uint8Array(buf)), type: value.type };
        if (typeof File !== 'undefined' && value instanceof File) { out.name = value.name; out.lm = value.lastModified; }
        return out;
      });
    }
    if (Array.isArray(value)) return Promise.all(value.map(encode));
    if (value instanceof Map) {
      return Promise.all(Array.from(value).map(function (pair) { return Promise.all([encode(pair[0]), encode(pair[1])]); }))
        .then(function (pairs) { return { $map: pairs }; });
    }
    if (value instanceof Set) return Promise.all(Array.from(value).map(encode)).then(function (v) { return { $set: v }; });
    if (typeof value === 'object') {
      var keys = Object.keys(value);
      return Promise.all(keys.map(function (k) { return encode(value[k]); })).then(function (vals) {
        var obj = {};
        keys.forEach(function (k, i) { obj[k] = vals[i]; });
        return keys.some(function (k) { return k.charAt(0) === '$'; }) ? { $o: obj } : obj;
      });
    }
    return Promise.resolve(null);
  }

  function decode(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(decode);
    if ('$u' in value) return undefined;
    if ('$n' in value) return Number(value.$n);
    if ('$bi' in value) return BigInt(value.$bi);
    if ('$d' in value) return new Date(value.$d);
    if ('$re' in value) return new RegExp(value.$re, value.f);
    if ('$ab' in value) return unb64url(value.$ab).buffer;
    if ('$ta' in value) {
      var Ctor = TYPED.indexOf(value.$ta) !== -1 ? global[value.$ta] : Uint8Array;
      var bytes = unb64url(value.b);
      return new Ctor(bytes.buffer, 0, bytes.byteLength / (Ctor.BYTES_PER_ELEMENT || 1));
    }
    if ('$blob' in value) {
      var data = unb64url(value.$blob);
      if (value.name !== undefined && typeof File !== 'undefined') {
        return new File([data], value.name, { type: value.type, lastModified: value.lm });
      }
      return new Blob([data], { type: value.type });
    }
    if ('$map' in value) return new Map(value.$map.map(function (p) { return [decode(p[0]), decode(p[1])]; }));
    if ('$set' in value) return new Set(value.$set.map(decode));
    var source = '$o' in value ? value.$o : value;
    var out = {};
    Object.keys(source).forEach(function (k) { out[k] = decode(source[k]); });
    return out;
  }

  /* ---------------------------------------------------- snapshot I/O */

  function listDatabases() {
    if (indexedDB.databases) {
      return indexedDB.databases().then(function (list) {
        return list.filter(function (d) { return d.name && d.name !== STATE_DB; });
      });
    }
    // Without enumeration, at least carry the Axiom filesystem.
    return Promise.resolve([{ name: 'axiom-fs' }]);
  }

  function openExisting(name) {
    return new Promise(function (resolve, reject) {
      var created = false;
      var request = indexedDB.open(name);
      request.onupgradeneeded = function () { created = true; };
      request.onsuccess = function () {
        var db = request.result;
        if (created) { db.close(); indexedDB.deleteDatabase(name); resolve(null); return; }
        resolve(db);
      };
      request.onerror = function () { reject(request.error); };
      request.onblocked = function () { reject(fail('IDB_BLOCKED')); };
    });
  }

  function dumpDatabase(name) {
    return openExisting(name).then(function (db) {
      if (!db) return null;
      var storeNames = Array.from(db.objectStoreNames);
      if (!storeNames.length) { db.close(); return { name: name, version: db.version, stores: [] }; }
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(storeNames, 'readonly');
        var stores = storeNames.map(function (storeName) {
          var store = tx.objectStore(storeName);
          var info = { name: storeName, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
            indexes: Array.from(store.indexNames).map(function (n) {
              var index = store.index(n);
              return { name: n, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
            }), records: [] };
          var cursor = store.openCursor();
          cursor.onsuccess = function () {
            var c = cursor.result;
            if (!c) return;
            info.records.push([c.primaryKey, c.value]);
            c.continue();
          };
          return info;
        });
        tx.oncomplete = function () {
          var version = db.version;
          db.close();
          Promise.all(stores.map(function (info) {
            return Promise.all(info.records.map(function (r) { return Promise.all([encode(r[0]), encode(r[1])]); }))
              .then(function (records) { info.records = records; return info; });
          })).then(function (encoded) { resolve({ name: name, version: version, stores: encoded }); }, reject);
        };
        tx.onerror = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function snapshot() {
    var local = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        local[key] = localStorage.getItem(key);
      }
    } catch (e) { /* storage unavailable */ }
    var cookies = '';
    try { cookies = document.cookie || ''; } catch (e) { cookies = ''; }
    return listDatabases().then(function (list) {
      return Promise.all(list.map(function (d) { return dumpDatabase(d.name).catch(function () { return null; }); }));
    }).then(function (dbs) {
      return { format: FORMAT, createdAt: Date.now(), origin: location.host, localStorage: local, cookies: cookies,
        indexedDB: dbs.filter(Boolean) };
    });
  }

  function restoreDatabase(dump) {
    function write(db) {
      return new Promise(function (resolve, reject) {
        var names = dump.stores.map(function (s) { return s.name; });
        if (!names.length) { db.close(); resolve(); return; }
        var tx = db.transaction(names, 'readwrite');
        dump.stores.forEach(function (info) {
          var store = tx.objectStore(info.name);
          store.clear();
          info.records.forEach(function (record) {
            var key = decode(record[0]);
            var value = decode(record[1]);
            if (store.keyPath !== null) store.put(value);
            else store.put(value, key);
          });
        });
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.onabort = function () { db.close(); reject(tx.error || fail('IDB_ABORT')); };
      });
    }

    function openFor(version) {
      return new Promise(function (resolve, reject) {
        var request = version ? indexedDB.open(dump.name, version) : indexedDB.open(dump.name);
        var timer = null;
        request.onupgradeneeded = function () {
          var db = request.result;
          dump.stores.forEach(function (info) {
            var store;
            if (!db.objectStoreNames.contains(info.name)) {
              var opts = {};
              if (info.keyPath !== null && info.keyPath !== undefined) opts.keyPath = info.keyPath;
              if (info.autoIncrement) opts.autoIncrement = true;
              store = db.createObjectStore(info.name, opts);
            } else {
              store = request.transaction.objectStore(info.name);
            }
            (info.indexes || []).forEach(function (index) {
              if (!store.indexNames.contains(index.name)) {
                store.createIndex(index.name, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
              }
            });
          });
        };
        request.onsuccess = function () { clearTimeout(timer); resolve(request.result); };
        request.onerror = function () { clearTimeout(timer); reject(request.error); };
        request.onblocked = function () {
          timer = setTimeout(function () { reject(fail('IDB_BLOCKED', dump.name + ' is in use by another tab')); }, 4000);
        };
      });
    }

    return openFor(null).then(function (db) {
      var missing = dump.stores.some(function (info) {
        if (!db.objectStoreNames.contains(info.name)) return true;
        return false;
      });
      if (!missing && db.version >= dump.version) return write(db);
      var next = Math.max(db.version + 1, dump.version);
      db.close();
      return openFor(next).then(write);
    });
  }

  function applySnapshot(data) {
    if (!data || data.format !== FORMAT) return Promise.reject(fail('VAULT_FORMAT'));
    var errors = [];
    try {
      localStorage.clear();
      Object.keys(data.localStorage || {}).forEach(function (k) {
        try { localStorage.setItem(k, data.localStorage[k]); } catch (e) { errors.push('localStorage ' + k); }
      });
    } catch (e) { errors.push('localStorage'); }
    String(data.cookies || '').split(';').forEach(function (pair) {
      pair = pair.trim();
      if (!pair || pair.indexOf('=') < 1) return;
      try { document.cookie = pair + '; path=/; max-age=31536000; SameSite=Lax'; } catch (e) { /* ignore */ }
    });
    return (data.indexedDB || []).reduce(function (chain, dump) {
      return chain.then(function () {
        return restoreDatabase(dump).catch(function (e) { errors.push(dump.name + ': ' + (e && e.message || e)); });
      });
    }, Promise.resolve()).then(function () {
      // Every open AxiomFS page re-reads its tree from IndexedDB.
      try { var fsChannel = new BroadcastChannel('axiom-fs'); fsChannel.postMessage({ type: 'change', path: '/' }); fsChannel.close(); } catch (e) { /* no channel */ }
      return { errors: errors };
    });
  }

  function seal(dek, data) {
    var json = new TextEncoder().encode(JSON.stringify(data));
    return Promise.all([sha256(json), pipeThrough(json, new CompressionStream('gzip'))]).then(function (parts) {
      var iv = random(12);
      return subtle.encrypt({ name: 'AES-GCM', iv: iv }, dek, parts[1]).then(function (ct) {
        var out = new Uint8Array(13 + ct.byteLength);
        out[0] = FORMAT;
        out.set(iv, 1);
        out.set(new Uint8Array(ct), 13);
        return { bytes: out, hash: parts[0] };
      });
    });
  }

  function open(dek, bytes) {
    bytes = new Uint8Array(bytes);
    if (bytes[0] !== FORMAT) return Promise.reject(fail('VAULT_FORMAT'));
    return subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(1, 13) }, dek, bytes.subarray(13))
      .then(null, function () { throw fail('VAULT_KEY_MISMATCH'); })
      .then(function (gz) { return pipeThrough(new Uint8Array(gz), new DecompressionStream('gzip')); })
      .then(function (json) {
        return sha256(json).then(function (hash) { return { data: JSON.parse(new TextDecoder().decode(json)), hash: hash }; });
      });
  }

  /* ----------------------------------------------------- operations */

  var busy = Promise.resolve();
  function serial(fn) {
    var run = busy.then(fn, fn);
    busy = run.catch(function () {});
    return run;
  }

  function me() { return api('GET', '/api/auth/me'); }

  function status() {
    return Promise.all([me().catch(function (e) { return { error: e.code || 'NETWORK' }; }), loadState().catch(function () { return null; })])
      .then(function (parts) {
        var server = parts[0];
        var local = parts[1];
        if (server.error) return { reachable: false, signedIn: false, error: server.error };
        if (!server.signedIn) return { reachable: true, signedIn: false };
        var unlocked = !!(local && local.userId === server.user.id && local.dek);
        var entitlements = server.entitlements || [];
        return {
          reachable: true, signedIn: true, user: server.user, entitlements: entitlements,
          premium: entitlements.some(function (e) { return e.feature === 'premium'; }),
          vault: server.vault || { revision: 0, size: 0, updatedAt: null },
          local: unlocked ? { unlocked: true, revision: local.revision, lastBackupAt: local.lastBackupAt,
            autoBackup: local.autoBackup, conflict: !!local.conflict,
            needsDecision: !!local.needsDecision } : { unlocked: false }
        };
      });
  }

  function register(username, password, options) {
    options = options || {};
    var rawDek = random(32);
    var code = newRecoveryCode();
    return Promise.all([passwordWrap(password, rawDek), recoveryWrap(code, rawDek)]).then(function (parts) {
      var vault = parts[0];
      vault.recoveryWrap = parts[1];
      return api('POST', '/api/auth/register', { json: { username: username, password: password, recoveryCode: code, vault: vault } });
    }).then(function (result) {
      return storeUnlocked(result.user, rawDek, { autoBackup: options.backup !== false });
    }).then(function (state) {
      announce('signed-in');
      if (state.autoBackup) backupNow().catch(function () { /* surfaced by status */ });
      return { recoveryCode: formatCode(code) };
    });
  }

  function login(username, password) {
    return api('POST', '/api/auth/login', { json: { username: username, password: password } }).then(function (result) {
      return rawDekFromPassword(password, result.vault).then(function (rawDek) {
        return me().then(function (profile) {
          var hasData = profile.vault && profile.vault.revision > 0;
          // A vault saved elsewhere must be restored or deliberately replaced first.
          return storeUnlocked(result.user, rawDek, { needsDecision: !!hasData, revision: 0 });
        });
      });
    }).then(function (state) {
      announce('signed-in');
      return { needsDecision: state.needsDecision };
    });
  }

  function unlock(password) {
    return me().then(function (profile) {
      if (!profile.signedIn) throw fail('UNAUTHENTICATED');
      return api('POST', '/api/auth/vault-keys', { json: { password: password } }).then(function (result) {
        return rawDekFromPassword(password, result.vault);
      }).then(function (rawDek) {
        var hasData = profile.vault && profile.vault.revision > 0;
        return storeUnlocked(profile.user, rawDek, { needsDecision: !!hasData });
      });
    }).then(function () { announce('changed'); });
  }

  function logout(options) {
    options = options || {};
    stopAutoBackup();
    var serverDone = api('POST', '/api/auth/logout').then(function () { return true; }, function () { return false; });
    return serverDone.then(function (confirmed) {
      return clearState().catch(function () {}).then(function () {
        if (options.clearLocal) return wipeLocal();
      }).then(function () {
        announce('signed-out');
        return { serverConfirmed: confirmed };
      });
    });
  }

  function wipeLocal() {
    try { localStorage.clear(); } catch (e) { /* ignore */ }
    try {
      String(document.cookie || '').split(';').forEach(function (pair) {
        var name = pair.split('=')[0].trim();
        if (name) document.cookie = name + '=; path=/; max-age=0';
      });
    } catch (e) { /* ignore */ }
    return listDatabases().then(function (list) {
      return Promise.all(list.map(function (d) {
        return new Promise(function (resolve) {
          var request = indexedDB.deleteDatabase(d.name);
          request.onsuccess = request.onerror = request.onblocked = function () { resolve(); };
        });
      }));
    });
  }

  function requireUnlocked() {
    return loadState().then(function (state) {
      if (!state || !state.dek) throw fail('VAULT_LOCKED');
      return state;
    });
  }

  function backupNow(options) {
    options = options || {};
    return serial(function () {
      return requireUnlocked().then(function (state) {
        if (state.needsDecision && !options.force) throw fail('VAULT_DECISION_REQUIRED');
        return snapshot().then(function (data) { return seal(state.dek, data); }).then(function (sealed) {
          if (!options.force && !options.always && sealed.hash === state.lastHash) return { unchanged: true, revision: state.revision };
          var base = state.revision;
          var attempt = options.force ? me().then(function (p) { return p.vault ? p.vault.revision : 0; }) : Promise.resolve(base);
          return attempt.then(function (baseRevision) {
            return api('PUT', '/api/vault', { body: sealed.bytes,
              headers: { 'Content-Type': 'application/octet-stream', 'X-Vault-Base-Revision': String(baseRevision) } });
          }).then(function (result) {
            return patchState({ revision: result.revision, lastHash: sealed.hash, lastBackupAt: Date.now(),
              conflict: false, needsDecision: false }).then(function () {
              announce('backed-up');
              return result;
            });
          }, function (error) {
            if (error.code === 'VAULT_CONFLICT') {
              return patchState({ conflict: true }).then(function () { announce('changed'); throw error; });
            }
            throw error;
          });
        });
      });
    });
  }

  function restore() {
    return serial(function () {
      return requireUnlocked().then(function (state) {
        return api('GET', '/api/vault', { raw: true }).then(function (response) {
          if (response.status === 204) throw fail('VAULT_EMPTY');
          if (!response.ok) throw fail('HTTP_' + response.status);
          var revision = Number(response.headers.get('X-Vault-Revision')) || 0;
          return response.arrayBuffer().then(function (buf) { return open(state.dek, buf); }).then(function (opened) {
            return applySnapshot(opened.data).then(function (result) {
              return patchState({ revision: revision, lastHash: opened.hash, needsDecision: false, conflict: false,
                lastBackupAt: Date.now() }).then(function () { return result; });
            });
          });
        });
      });
    }).then(function (result) {
      announce('restored');
      return result;
    });
  }

  // Keep this browser's data and make it the account's saved copy.
  function keepLocal() {
    return patchState({ needsDecision: false }).then(function () { return backupNow({ force: true }); });
  }

  function changePassword(currentPassword, newPassword) {
    return requireUnlocked().then(function (state) {
      return api('POST', '/api/auth/vault-keys', { json: { password: currentPassword } }).then(function (result) {
        return rawDekFromPassword(currentPassword, result.vault);
      }).then(function (rawDek) {
        return passwordWrap(newPassword, rawDek).then(function (vault) {
          return api('POST', '/api/auth/change-password', { json: { currentPassword: currentPassword, newPassword: newPassword, vault: vault } });
        }).then(function () { return storeUnlocked({ id: state.userId, username: state.username }, rawDek, {
          revision: state.revision, lastHash: state.lastHash, lastBackupAt: state.lastBackupAt,
          autoBackup: state.autoBackup, needsDecision: state.needsDecision, conflict: state.conflict }); });
      });
    }).then(function () { announce('changed'); });
  }

  function regenerateRecoveryCode(password) {
    var code = newRecoveryCode();
    return api('POST', '/api/auth/vault-keys', { json: { password: password } }).then(function (result) {
      return rawDekFromPassword(password, result.vault);
    }).then(function (rawDek) { return recoveryWrap(code, rawDek); }).then(function (wrapped) {
      return api('POST', '/api/auth/recovery-code', { json: { password: password, recoveryCode: code, recoveryWrap: wrapped } });
    }).then(function () { return { recoveryCode: formatCode(code) }; });
  }

  function recover(username, codeText, newPassword) {
    var code = parseCode(codeText);
    var next = newRecoveryCode();
    return api('POST', '/api/auth/recover/begin', { json: { username: username, recoveryCode: code } }).then(function (begin) {
      return recoveryKek(code).then(function (kek) { return unwrap(kek, begin.recoveryWrap); });
    }).then(function (rawDek) {
      return Promise.all([passwordWrap(newPassword, rawDek), recoveryWrap(next, rawDek)]).then(function (parts) {
        var vault = parts[0];
        vault.recoveryWrap = parts[1];
        return api('POST', '/api/auth/recover', { json: { username: username, recoveryCode: code,
          newPassword: newPassword, newRecoveryCode: next, vault: vault } });
      }).then(function (result) {
        return me().then(function (profile) {
          var hasData = profile.vault && profile.vault.revision > 0;
          return storeUnlocked(result.user, rawDek, { needsDecision: !!hasData });
        });
      });
    }).then(function () {
      announce('signed-in');
      return { recoveryCode: formatCode(next) };
    });
  }

  function sessions() { return api('GET', '/api/auth/sessions').then(function (r) { return r.sessions; }); }
  function revokeSession(id) { return api('DELETE', '/api/auth/sessions/' + encodeURIComponent(id)); }
  function logoutAll() {
    return api('POST', '/api/auth/logout-all').then(function () { return clearState(); })
      .then(function () { announce('signed-out'); });
  }

  function deleteAccount(password) {
    return api('DELETE', '/api/account', { json: { password: password } }).then(function () { return clearState(); })
      .then(function () { stopAutoBackup(); announce('signed-out'); });
  }

  function setAutoBackup(on) {
    return patchState({ autoBackup: !!on }).then(function () { announce('changed'); });
  }

  /* ------------------------------------------------------ auto backup */

  var autoTimer = null;
  var leader = false;

  function autoTick() {
    loadState().then(function (state) {
      if (!state || !state.dek || !state.autoBackup || state.needsDecision || state.conflict) return;
      return backupNow();
    }).catch(function () { /* surfaced in Settings via status() */ });
  }

  // One tab per browser leads. Pages call this; only the lock holder runs.
  function startAutoBackup() {
    if (autoTimer || leader) return;
    function lead() {
      leader = true;
      autoTimer = setInterval(autoTick, AUTO_INTERVAL_MS);
      setTimeout(autoTick, 30 * 1000);
    }
    if (navigator.locks && navigator.locks.request) {
      navigator.locks.request('axiom-vault-backup', function () {
        lead();
        return new Promise(function () { /* held for the page lifetime */ });
      }).catch(function () {});
    } else {
      lead();
    }
  }

  function stopAutoBackup() {
    // The timer stays installed (the lock is page-lifetime); ticks no-op once signed out.
  }

  global.AxiomAccount = Object.freeze({
    status: status,
    register: register,
    login: login,
    unlock: unlock,
    logout: logout,
    logoutAll: logoutAll,
    backupNow: backupNow,
    restore: restore,
    keepLocal: keepLocal,
    changePassword: changePassword,
    regenerateRecoveryCode: regenerateRecoveryCode,
    recover: recover,
    sessions: sessions,
    revokeSession: revokeSession,
    deleteAccount: deleteAccount,
    setAutoBackup: setAutoBackup,
    startAutoBackup: startAutoBackup,
    formatCode: formatCode,
    avatar: avatar,
    on: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
    // Exposed for the fixture check only; not an application API.
    _internals: Object.freeze({ snapshot: snapshot, applySnapshot: applySnapshot, encode: encode, decode: decode,
      seal: seal, open: open, passwordWrap: passwordWrap, recoveryWrap: recoveryWrap, rawDekFromPassword: rawDekFromPassword,
      recoveryKek: recoveryKek, unwrap: unwrap, importDek: importDek })
  });
})(window);
