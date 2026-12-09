/* IndexedDB mirror, write scheduling, and cross-window notifications. */
(function (global) {
  'use strict';
  global.AxiomFSPersistence = function (deps) {
    var schema = deps.schema, DB_NAME = schema.DB_NAME, DB_VERSION = schema.DB_VERSION;
    var TREE_STORE = schema.TREE_STORE, FILE_STORE = schema.FILE_STORE;
    var TREE_KEY = schema.TREE_KEY, CHANNEL_NAME = schema.CHANNEL_NAME;
    var collectFiles = deps.collectFiles, find = deps.find;
  /* --------------------------------------------------------- persistence */

  var state = deps.state;
  try {
    if (global.BroadcastChannel) state.channel = new BroadcastChannel(CHANNEL_NAME);
  } catch (e) { state.channel = null; }

  function emit(detail) {
    for (var i = 0; i < state.listeners.length; i++) {
      try { state.listeners[i](detail); } catch (e) { /* a bad listener must not break writes */ }
    }
  }

  function markFileDirty(abs) {
    state.dirtyFiles[abs] = true;
    delete state.deletedFiles[abs];
  }

  function markSubtreeDirty(abs) {
    collectFiles(abs, find(abs)).forEach(markFileDirty);
  }

  /** Call with paths collected *before* the nodes are removed. */
  function markDeleted(paths) {
    paths.forEach(function (path) {
      state.deletedFiles[path] = true;
      delete state.dirtyFiles[path];
    });
  }

  function changed(path) {
    state.treeDirty = true;
    // Local state.listeners see the change straight away; other windows are only
    // told once it is committed, so they never re-read a stale tree.
    emit({ path: path, remote: false });
    scheduleFlush(path);
  }

  function broadcastPending() {
    if (!state.pendingBroadcast) return;
    var path = state.pendingBroadcast;
    state.pendingBroadcast = null;
    if (!state.channel) return;
    try { state.channel.postMessage({ type: 'change', path: path }); } catch (e) {}
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) { reject(new Error('IndexedDB is unavailable')); return; }
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        schema.upgrade(request.result);
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
      request.onblocked = function () { reject(new Error('IndexedDB is blocked')); };
    });
  }

  function readAll() {
    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction([TREE_STORE, FILE_STORE], 'readonly');
      var treeRequest = tx.objectStore(TREE_STORE).get(TREE_KEY);
      var cursorRequest = tx.objectStore(FILE_STORE).openCursor();
      var files = Object.create(null);

      cursorRequest.onsuccess = function () {
        var cursor = cursorRequest.result;
        if (!cursor) return;
        files[cursor.key] = cursor.value;
        cursor.continue();
      };
      tx.oncomplete = function () { resolve({ tree: treeRequest.result, files: files }); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  /** A copy of the tree with file contents removed - they persist separately. */
  function stripTree(node) {
    if (node.t === 'f') {
      var file = { t: 'f', m: node.m };
      if (node.b) file.b = 1;
      return file;
    }
    var children = {};
    for (var name in node.c) children[name] = stripTree(node.c[name]);
    return { t: 'd', m: node.m, c: children };
  }

  /** Rebuild the in-memory tree by pairing the structure with its contents. */
  function hydrate(tree, files) {
    (function visit(path, node) {
      if (node.t === 'f') {
        var record = files[path];
        node.d = record && record.d != null ? record.d : '';
        if (record && record.b) node.b = 1;
        return;
      }
      var base = path === '/' ? '' : path;
      for (var name in node.c) visit(base + '/' + name, node.c[name]);
    })('/', tree);
    return tree;
  }

  function scheduleFlush(path) {
    if (path) state.pendingBroadcast = path;
    if (state.flushTimer) return;
    state.flushTimer = setTimeout(function () {
      state.flushTimer = null;
      flush().then(broadcastPending, broadcastPending);
    }, 60);
  }

  function flush() {
    var files = Object.keys(state.dirtyFiles);
    var removed = Object.keys(state.deletedFiles);
    if (!state.db || (!state.treeDirty && !files.length && !removed.length)) return Promise.resolve();

    var snapshot = stripTree(deps.getRoot());
    state.dirtyFiles = Object.create(null);
    state.deletedFiles = Object.create(null);
    state.treeDirty = false;

    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction([TREE_STORE, FILE_STORE], 'readwrite');
      var fileStore = tx.objectStore(FILE_STORE);

      tx.objectStore(TREE_STORE).put(snapshot, TREE_KEY);
      files.forEach(function (path) {
        var node = find(path);
        if (!node || node.t !== 'f') return;
        fileStore.put({ d: node.d, b: node.b ? 1 : 0 }, path);
      });
      removed.forEach(function (path) { fileStore.delete(path); });

      tx.oncomplete = resolve;
      tx.onerror = function () {
        // Almost always a quota error; put the work back so a later write retries.
        files.forEach(function (path) { state.dirtyFiles[path] = true; });
        removed.forEach(function (path) { state.deletedFiles[path] = true; });
        state.treeDirty = true;
        emit({ path: '/', error: tx.error });
        reject(tx.error);
      };
    });
  }

  /** Side records kept alongside the tree, keyed separately from TREE_KEY. */
  function metaGet(key) {
    if (!state.db) return Promise.resolve(null);
    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction(TREE_STORE, 'readonly');
      var request = tx.objectStore(TREE_STORE).get(key);
      request.onsuccess = function () { resolve(request.result || null); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function metaPut(key, value) {
    if (!state.db) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var tx = state.db.transaction(TREE_STORE, 'readwrite');
      tx.objectStore(TREE_STORE).put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function reloadFromDb() {
    if (!state.db) return Promise.resolve();
    return readAll().then(function (data) {
      if (!data.tree) return;
      deps.setRoot(hydrate(data.tree, data.files));
      emit({ path: '/', remote: true });
    });
  }

  if (state.channel) {
    state.channel.onmessage = function (event) {
      if (!event.data || event.data.type !== 'change') return;
      // Coalesce bursts from the other window into a single re-read.
      if (state.reloadTimer) return;
      state.reloadTimer = setTimeout(function () {
        state.reloadTimer = null;
        // Commit anything of our own first - reloading replaces the whole
        // tree, and unwritten local changes would be lost with it.
        deps.sync().catch(function () {}).then(function () {
          return reloadFromDb();
        }).catch(function () {});
      }, 30);
    };
  }

  global.addEventListener('pagehide', function () {
    if (state.flushTimer) { clearTimeout(state.flushTimer); state.flushTimer = null; }
    flush().catch(function () {});
  });


    return { emit: emit, markFileDirty: markFileDirty, markSubtreeDirty: markSubtreeDirty,
      markDeleted: markDeleted, changed: changed, openDb: openDb, readAll: readAll,
      hydrate: hydrate, flush: flush, metaGet: metaGet, metaPut: metaPut };
  };
})(window);
