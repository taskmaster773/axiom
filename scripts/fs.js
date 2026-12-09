/*
 * AxiomFS - a synchronous virtual filesystem for the Axiom desktop.
 *
 * The whole tree is held in memory so reads and writes can be synchronous;
 * IndexedDB is the durable mirror behind it, written back in debounced
 * batches. Changes are announced over a BroadcastChannel so the terminal and
 * the Files app stay in step.
 *
 * Storage layout:
 *   store "tree"  - one record: the directory tree, file contents stripped out
 *   store "files" - one record per file path: { d: contents, b: 1 if data URL }
 *
 * Nothing is usable until `AxiomFS.ready` resolves; on first run that is when
 * the defaults in public/default/ finish loading.
 *
 * Nodes:
 *   directory { t: 'd', m: mtime, c: { name: node } }
 *   file      { t: 'f', m: mtime, d: contents, b: 1 if `d` is a data: URL }
 */
(function (global) {
  'use strict';

  var schema = global.AxiomFSSchema;
  var TREE_STORE = schema.TREE_STORE;
  var FILE_STORE = schema.FILE_STORE;
  var LEGACY_KEY = 'axiom_fs_v1';

  var HOME = '/home/user';

  // The site's own source, mirrored in so it can be read and edited from
  // inside Axiom; scripts/axiom-sw.js serves the edited copies back.
  var SITE_MOUNT = '/system';
  var SITE_LOCK = 'axiom_site_sync';

  function fsError(code, path, msg) {
    var err = new Error(code + ': ' + msg + " '" + path + "'");
    err.code = code;
    err.path = path;
    return err;
  }

  function now() { return Date.now(); }
  function dirNode(children) { return { t: 'd', m: now(), c: children || {} }; }
  function fileNode(data, binary) {
    var node = { t: 'f', m: now(), d: data == null ? '' : String(data) };
    if (binary) node.b = 1;
    return node;
  }

  var root = dirNode();

  /* ---------------------------------------------------------------- paths */

  function normalize(path, cwd) {
    path = path == null ? '' : String(path);
    if (path === '~') path = HOME;
    else if (path.indexOf('~/') === 0) path = HOME + path.slice(1);
    if (path.charAt(0) !== '/') path = (cwd || '/') + '/' + path;

    var parts = path.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part === '' || part === '.') continue;
      if (part === '..') { out.pop(); continue; }
      out.push(part);
    }
    return '/' + out.join('/');
  }

  function basename(path) {
    var abs = normalize(path);
    if (abs === '/') return '/';
    return abs.slice(abs.lastIndexOf('/') + 1);
  }

  function dirname(path) {
    var abs = normalize(path);
    if (abs === '/') return '/';
    var cut = abs.lastIndexOf('/');
    return cut === 0 ? '/' : abs.slice(0, cut);
  }

  function join() {
    return normalize(Array.prototype.join.call(arguments, '/'));
  }

  /* ------------------------------------------------------------- lookups */

  function find(abs) {
    if (abs === '/') return root;
    var parts = abs.split('/').slice(1);
    var node = root;
    for (var i = 0; i < parts.length; i++) {
      if (node.t !== 'd') return null;
      node = node.c[parts[i]];
      if (!node) return null;
    }
    return node;
  }

  function resolve(path, cwd) {
    var abs = normalize(path, cwd);
    var node = find(abs);
    if (!node) throw fsError('ENOENT', abs, 'no such file or directory');
    return { abs: abs, node: node };
  }

  function resolveParent(path, cwd) {
    var abs = normalize(path, cwd);
    if (abs === '/') throw fsError('EPERM', '/', 'operation not permitted on');
    var parent = find(dirname(abs));
    if (!parent) throw fsError('ENOENT', dirname(abs), 'no such file or directory');
    if (parent.t !== 'd') throw fsError('ENOTDIR', dirname(abs), 'not a directory');
    return { abs: abs, parent: parent, name: basename(abs) };
  }

  /** Every file path inside a subtree, used when persisting bulk changes. */
  function collectFiles(abs, node) {
    var out = [];
    (function visit(path, current) {
      if (!current) return;
      if (current.t === 'f') { out.push(path); return; }
      var base = path === '/' ? '' : path;
      for (var name in current.c) visit(base + '/' + name, current.c[name]);
    })(abs, node);
    return out;
  }

  function nodeSize(node) {
    if (node.t === 'd') return 0;
    if (node.b) {
      // data: URL - report the decoded byte length, not the base64 length.
      var comma = node.d.indexOf(',');
      var payload = comma === -1 ? node.d : node.d.slice(comma + 1);
      return Math.floor(payload.length * 3 / 4);
    }
    return node.d.length;
  }

  function statOf(abs, node) {
    return {
      path: abs,
      name: abs === '/' ? '/' : basename(abs),
      isDirectory: node.t === 'd',
      isFile: node.t === 'f',
      binary: !!node.b,
      size: nodeSize(node),
      mtime: node.m,
      children: node.t === 'd' ? Object.keys(node.c).length : 0
    };
  }

  var state = { db: null, listeners: [], channel: null, dirtyFiles: Object.create(null),
    deletedFiles: Object.create(null), treeDirty: false, flushTimer: null,
    reloadTimer: null, pendingBroadcast: null };
  var persistence = global.AxiomFSPersistence({ schema: schema, state: state,
    getRoot: function () { return root; }, setRoot: function (value) { root = value; },
    collectFiles: collectFiles, find: find, sync: function () { return fs.sync(); } });
  var emit = persistence.emit, markFileDirty = persistence.markFileDirty;
  var markSubtreeDirty = persistence.markSubtreeDirty, markDeleted = persistence.markDeleted;
  var changed = persistence.changed, openDb = persistence.openDb, readAll = persistence.readAll;
  var hydrate = persistence.hydrate, flush = persistence.flush;
  var metaGet = persistence.metaGet, metaPut = persistence.metaPut;

  function extname(name) {
    var dot = String(name).lastIndexOf('.');
    return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : '';
  }
  var site = global.AxiomFSSite({ HOME: HOME, SITE_MOUNT: SITE_MOUNT, schema: schema,
    getRoot: function () { return root; }, markTreeDirty: function () { state.treeDirty = true; },
    find: find, dirname: dirname, basename: basename, dirNode: dirNode, fileNode: fileNode,
    markFileDirty: markFileDirty, markDeleted: markDeleted, metaGet: metaGet, metaPut: metaPut,
    changed: changed, extname: extname });
  var seedFromDefaults = site.seedFromDefaults, readLegacyTree = site.readLegacyTree, syncSite = site.syncSite;

  /* ------------------------------------------------------------- booting */

  var storage = { usage: 0, quota: 0 };

  function refreshStorageEstimate() {
    if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve(storage);
    return navigator.storage.estimate().then(function (estimate) {
      storage.usage = estimate.usage || 0;
      storage.quota = estimate.quota || 0;
      return storage;
    }).catch(function () { return storage; });
  }

  var ready = openDb()
    .then(function (database) {
      state.db = database;
      return readAll();
    })
    .then(function (data) {
      if (data.tree) { root = hydrate(data.tree, data.files); return; }

      var legacy = readLegacyTree();
      if (legacy) {
        // Carry over a filesystem created by the previous localStorage build.
        root = legacy;
        state.treeDirty = true;
        collectFiles('/', root).forEach(markFileDirty);
        return flush().then(function () {
          try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}
        });
      }

      state.treeDirty = true;
      return seedFromDefaults().then(flush);
    })
    .catch(function (err) {
      // Private browsing, blocked storage, or a failed upgrade: keep the
      // filesystem working in memory so the apps still open.
      console.warn('AxiomFS: persistence unavailable, running in memory only.', err);
      state.db = null;
      if (Object.keys(root.c).length) return null;
      return seedFromDefaults();
    })
    .then(function () {
      return refreshStorageEstimate();
    })
    .then(function () {
      emit({ path: '/', boot: true });
      // Mirroring the site is a background job - nothing here waits on the
      // network, and /system appears once the change lands.
      setTimeout(function () { syncSite(); }, 0);
      return fs;
    });

  /* ----------------------------------------------------------------- api */

  var fs = {
    HOME: HOME,
    ready: ready,
    storage: storage,
    normalize: normalize,
    basename: basename,
    dirname: dirname,
    join: join,

    exists: function (path, cwd) {
      return !!find(normalize(path, cwd));
    },

    stat: function (path, cwd) {
      var r = resolve(path, cwd);
      return statOf(r.abs, r.node);
    },

    isDirectory: function (path, cwd) {
      var node = find(normalize(path, cwd));
      return !!node && node.t === 'd';
    },

    readdir: function (path, cwd) {
      var r = resolve(path, cwd);
      if (r.node.t !== 'd') throw fsError('ENOTDIR', r.abs, 'not a directory');
      return Object.keys(r.node.c).sort();
    },

    /** Directory entries as stat objects, directories first then A-Z. */
    list: function (path, cwd) {
      var r = resolve(path, cwd);
      if (r.node.t !== 'd') throw fsError('ENOTDIR', r.abs, 'not a directory');
      var base = r.abs === '/' ? '' : r.abs;
      var out = Object.keys(r.node.c).map(function (name) {
        return statOf(base + '/' + name, r.node.c[name]);
      });
      out.sort(function (a, b) {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true });
      });
      return out;
    },

    readFile: function (path, cwd) {
      var r = resolve(path, cwd);
      if (r.node.t === 'd') throw fsError('EISDIR', r.abs, 'is a directory');
      return r.node.d;
    },

    writeFile: function (path, data, opts, cwd) {
      opts = opts || {};
      var r = resolveParent(path, cwd);
      var existing = r.parent.c[r.name];
      if (existing && existing.t === 'd') throw fsError('EISDIR', r.abs, 'is a directory');
      r.parent.c[r.name] = fileNode(data, opts.binary);
      markFileDirty(r.abs);
      changed(r.abs);
      return r.abs;
    },

    appendFile: function (path, data, cwd) {
      var abs = normalize(path, cwd);
      var node = find(abs);
      if (node && node.t === 'd') throw fsError('EISDIR', abs, 'is a directory');
      var prev = node && !node.b ? node.d : '';
      return fs.writeFile(abs, prev + String(data == null ? '' : data), null, cwd);
    },

    /** Create `path` as an empty file if it does not exist, else bump mtime. */
    touch: function (path, cwd) {
      var abs = normalize(path, cwd);
      var node = find(abs);
      if (node) { node.m = now(); changed(abs); return abs; }
      return fs.writeFile(abs, '', null, cwd);
    },

    mkdir: function (path, opts, cwd) {
      opts = opts || {};
      var abs = normalize(path, cwd);
      if (abs === '/') {
        if (opts.recursive) return abs;
        throw fsError('EEXIST', abs, 'file exists');
      }

      if (opts.recursive) {
        var parts = abs.split('/').slice(1);
        var node = root;
        var walked = '';
        for (var i = 0; i < parts.length; i++) {
          walked += '/' + parts[i];
          var next = node.c[parts[i]];
          if (!next) { next = dirNode(); node.c[parts[i]] = next; }
          else if (next.t !== 'd') throw fsError('ENOTDIR', walked, 'not a directory');
          node = next;
        }
        changed(abs);
        return abs;
      }

      var r = resolveParent(abs, cwd);
      if (r.parent.c[r.name]) throw fsError('EEXIST', r.abs, 'file exists');
      r.parent.c[r.name] = dirNode();
      changed(r.abs);
      return r.abs;
    },

    rm: function (path, opts, cwd) {
      opts = opts || {};
      var r = resolveParent(path, cwd);
      var node = r.parent.c[r.name];
      if (!node) {
        if (opts.force) return false;
        throw fsError('ENOENT', r.abs, 'no such file or directory');
      }
      if (node.t === 'd' && !opts.recursive) throw fsError('EISDIR', r.abs, 'is a directory');

      markDeleted(collectFiles(r.abs, node));
      delete r.parent.c[r.name];
      changed(r.abs);
      return true;
    },

    rmdir: function (path, cwd) {
      var r = resolveParent(path, cwd);
      var node = r.parent.c[r.name];
      if (!node) throw fsError('ENOENT', r.abs, 'no such file or directory');
      if (node.t !== 'd') throw fsError('ENOTDIR', r.abs, 'not a directory');
      if (Object.keys(node.c).length) throw fsError('ENOTEMPTY', r.abs, 'directory not empty');
      delete r.parent.c[r.name];
      changed(r.abs);
      return true;
    },

    rename: function (from, to, cwd) {
      var src = resolveParent(from, cwd);
      var node = src.parent.c[src.name];
      if (!node) throw fsError('ENOENT', src.abs, 'no such file or directory');

      var destAbs = normalize(to, cwd);
      var destNode = find(destAbs);
      // `mv a b/` where b is a directory means "move a into b".
      if (destNode && destNode.t === 'd' && destAbs !== src.abs) {
        destAbs = destAbs === '/' ? '/' + src.name : destAbs + '/' + src.name;
      }
      if (destAbs === src.abs) return destAbs;
      if (node.t === 'd' && destAbs.indexOf(src.abs + '/') === 0) {
        throw fsError('EINVAL', destAbs, 'cannot move a directory into itself');
      }

      var dst = resolveParent(destAbs, cwd);
      markDeleted(collectFiles(src.abs, node));
      delete src.parent.c[src.name];
      dst.parent.c[dst.name] = node;
      node.m = now();
      markSubtreeDirty(destAbs);
      changed(destAbs);
      return destAbs;
    },

    copy: function (from, to, opts, cwd) {
      opts = opts || {};
      var src = resolve(from, cwd);
      if (src.node.t === 'd' && !opts.recursive) {
        throw fsError('EISDIR', src.abs, 'is a directory');
      }

      var destAbs = normalize(to, cwd);
      var destNode = find(destAbs);
      if (destNode && destNode.t === 'd') {
        destAbs = destAbs === '/' ? '/' + basename(src.abs) : destAbs + '/' + basename(src.abs);
      }
      if (src.node.t === 'd' && destAbs.indexOf(src.abs + '/') === 0) {
        throw fsError('EINVAL', destAbs, 'cannot copy a directory into itself');
      }

      var dst = resolveParent(destAbs, cwd);
      dst.parent.c[dst.name] = JSON.parse(JSON.stringify(src.node));
      dst.parent.c[dst.name].m = now();
      markSubtreeDirty(destAbs);
      changed(destAbs);
      return destAbs;
    },

    /**
     * A name that does not collide inside `dir`: "notes.md" -> "notes copy.md".
     */
    uniqueName: function (dir, name, suffix) {
      var parent = find(normalize(dir));
      if (!parent || parent.t !== 'd' || !parent.c[name]) return name;
      var dot = name.lastIndexOf('.');
      var stem = dot > 0 ? name.slice(0, dot) : name;
      var ext = dot > 0 ? name.slice(dot) : '';
      var label = suffix || 'copy';
      var candidate = stem + ' ' + label + ext;
      var n = 2;
      while (parent.c[candidate]) candidate = stem + ' ' + label + ' ' + (n++) + ext;
      return candidate;
    },

    /** Recursive byte total, for `du` and the Files properties panel. */
    size: function (path, cwd) {
      var r = resolve(path, cwd);
      var total = 0;
      (function walk(node) {
        if (node.t === 'f') { total += nodeSize(node); return; }
        for (var name in node.c) walk(node.c[name]);
      })(r.node);
      return total;
    },

    /** Depth-first walk yielding stat objects for everything under `path`. */
    walk: function (path, cwd) {
      var r = resolve(path, cwd);
      var out = [];
      (function visit(abs, node) {
        if (node.t !== 'd') return;
        var base = abs === '/' ? '' : abs;
        Object.keys(node.c).sort().forEach(function (name) {
          var childAbs = base + '/' + name;
          var child = node.c[name];
          out.push(statOf(childAbs, child));
          visit(childAbs, child);
        });
      })(r.abs, r.node);
      return out;
    },

    /** Expand a shell glob such as `*.txt` or `src/*` into absolute paths. */
    glob: function (pattern, cwd) {
      var abs = normalize(pattern, cwd);
      var dir = dirname(abs);
      var name = basename(abs);
      if (name.indexOf('*') === -1 && name.indexOf('?') === -1) {
        return find(abs) ? [abs] : [];
      }
      var parent = find(dir);
      if (!parent || parent.t !== 'd') return [];
      var re = globToRegExp(name);
      var base = dir === '/' ? '' : dir;
      return Object.keys(parent.c)
        .filter(function (entry) {
          if (entry.charAt(0) === '.' && name.charAt(0) !== '.') return false;
          return re.test(entry);
        })
        .sort()
        .map(function (entry) { return base + '/' + entry; });
    },

    SITE_MOUNT: SITE_MOUNT,

    /** Re-mirror public/ into /system, leaving edited files untouched. */
    syncSite: function () { return syncSite(true); },

    /**
     * Wipe everything: the defaults come back from public/default/ and the
     * site mirror is rebuilt, so any edit that broke the desktop is undone.
     */
    reset: function () {
      root = dirNode();
      state.dirtyFiles = Object.create(null);
      state.deletedFiles = Object.create(null);
      try { localStorage.removeItem(SITE_LOCK); } catch (e) {}

      var cleared = state.db ? new Promise(function (resolve, reject) {
        var tx = state.db.transaction([TREE_STORE, FILE_STORE], 'readwrite');
        tx.objectStore(TREE_STORE).clear();
        tx.objectStore(FILE_STORE).clear();
        tx.oncomplete = resolve;
        tx.onerror = function () { reject(tx.error); };
      }) : Promise.resolve();

      return cleared
        .then(seedFromDefaults)
        .then(function () {
          state.treeDirty = true;
          return flush();
        })
        .then(function () { return syncSite(true); })
        .then(function () { changed('/'); });
    },

    /** Force any pending writes out to IndexedDB. */
    sync: function () {
      if (state.flushTimer) { clearTimeout(state.flushTimer); state.flushTimer = null; }
      return flush();
    },

    /** Subscribe to filesystem changes; returns an unsubscribe function. */
    on: function (fn) {
      state.listeners.push(fn);
      return function () {
        var i = state.listeners.indexOf(fn);
        if (i !== -1) state.listeners.splice(i, 1);
      };
    }
  };

  function globToRegExp(pattern) {
    var out = '';
    for (var i = 0; i < pattern.length; i++) {
      var ch = pattern.charAt(i);
      if (ch === '*') out += '[^/]*';
      else if (ch === '?') out += '[^/]';
      else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + out + '$');
  }

  global.AxiomFSPresentation(fs, normalize, find, basename);

  global.AxiomFS = fs;
})(window);
