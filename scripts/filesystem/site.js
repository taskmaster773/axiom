/* Defaults and site mirror, constructed with the owning filesystem's state. */
(function (global) {
  'use strict';
  global.AxiomFSSite = function (deps) {
    var HOME = deps.HOME, DEFAULTS_ROUTE = '/api/default-fs', DEFAULTS_BASE = '/default';
    var SITE_MOUNT = deps.SITE_MOUNT, SITE_ROUTE = '/api/site-fs';
    var SITE_MANIFEST = '/assets/site-manifest.json', SITE_KEY = deps.schema.SITE_KEY;
    var LEGACY_KEY = 'axiom_fs_v1', SITE_LOCK = 'axiom_site_sync', SITE_LOCK_MS = 20000;
    var FALLBACK_DIRS = ['/home', HOME, HOME + '/Desktop', HOME + '/Documents', HOME + '/Downloads', HOME + '/Pictures', '/tmp'];
    var find = deps.find, dirname = deps.dirname, basename = deps.basename;
    var dirNode = deps.dirNode, fileNode = deps.fileNode, markFileDirty = deps.markFileDirty;
    var markDeleted = deps.markDeleted, metaGet = deps.metaGet, metaPut = deps.metaPut;
    var changed = deps.changed, extname = deps.extname;
  /* ------------------------------------------------------------- seeding */

  var TEXT_EXTENSIONS = ['txt', 'md', 'json', 'js', 'mjs', 'ts', 'jsx', 'tsx', 'css', 'scss',
    'html', 'htm', 'xml', 'svg', 'csv', 'log', 'yml', 'yaml', 'toml', 'ini', 'sh', 'py', 'rb',
    'go', 'rs', 'c', 'h', 'cpp', 'java', 'php', 'lua', 'rst', 'gitignore'];

  function isTextName(name) {
    return TEXT_EXTENSIONS.indexOf(extname(name)) !== -1;
  }

  /** Create a directory without announcing it - used while seeding. */
  function mkdirRaw(abs) {
    var parts = abs.split('/').slice(1);
    var node = deps.getRoot();
    for (var i = 0; i < parts.length; i++) {
      var next = node.c[parts[i]];
      if (!next || next.t !== 'd') { next = dirNode(); node.c[parts[i]] = next; }
      node = next;
    }
    return node;
  }

  function writeRaw(abs, data, binary) {
    var parent = mkdirRaw(dirname(abs));
    parent.c[basename(abs)] = fileNode(data, binary);
    markFileDirty(abs);
  }

  function fetchDefaultsManifest() {
    return fetch(DEFAULTS_ROUTE)
      .then(function (res) { return res.ok ? res.json() : Promise.reject(); })
      .catch(function () {
        // Static hosting without the route: fall back to a checked-in manifest.
        return fetch(DEFAULTS_BASE + '/manifest.json').then(function (res) {
          return res.ok ? res.json() : Promise.reject();
        });
      })
      .then(function (data) { return (data && data.entries) || []; })
      .catch(function () { return null; });
  }

  function fetchAsDataUrl(url) {
    return fetch(url).then(function (res) { return res.blob(); }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(reader.result); };
        reader.onerror = function () { reject(reader.error); };
        reader.readAsDataURL(blob);
      });
    });
  }

  function seedFromDefaults() {
    return fetchDefaultsManifest().then(function (entries) {
      if (!entries) {
        FALLBACK_DIRS.forEach(mkdirRaw);
        return;
      }

      entries.filter(function (entry) { return entry.dir; })
        .forEach(function (entry) { mkdirRaw(entry.path); });

      var files = entries.filter(function (entry) { return !entry.dir; });
      return Promise.all(files.map(function (entry) {
        var url = DEFAULTS_BASE + entry.path.split('/').map(encodeURIComponent).join('/');
        var text = isTextName(entry.path);
        var load = text
          ? fetch(url).then(function (res) { return res.ok ? res.text() : Promise.reject(); })
          : fetchAsDataUrl(url);
        return load.then(function (data) {
          writeRaw(entry.path, data, !text);
        }).catch(function () { /* skip anything that will not load */ });
      })).then(function () {
        FALLBACK_DIRS.forEach(function (path) { if (!find(path)) mkdirRaw(path); });
      });
    });
  }

  function readLegacyTree() {
    try {
      var raw = localStorage.getItem(LEGACY_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.t === 'd' ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  /* --------------------------------------------------------- site mirror */

  /*
   * public/'s source files are mirrored under /system so they can be opened in
   * the Files app and the terminal, and the service worker serves an edited
   * copy back to the browser in place of the shipped one.
   *
   * A record of what each file looked like when it was mirrored is kept beside
   * the tree ({ path: { h: hash, s: size, m: mtime } }). It answers the two
   * questions everything else depends on: has the user edited this file (hash
   * differs), and has the site shipped a new version of it (size/mtime differ).
   * An untouched mirror is refreshed silently; an edited one is never
   * overwritten.
   */

  var hashText = deps.schema.hashText;

  /** Marks a URL as "do not serve this one from the filesystem". */
  function rawUrl(url) {
    return url + (url.indexOf('?') === -1 ? '?' : '&') + '__axiom_raw=1';
  }

  function fetchSiteManifest() {
    return fetch(rawUrl(SITE_ROUTE))
      .then(function (res) { return res.ok ? res.json() : Promise.reject(); })
      .catch(function () {
        // Static hosting without the route: fall back to the checked-in copy.
        return fetch(rawUrl(SITE_MANIFEST)).then(function (res) {
          return res.ok ? res.json() : Promise.reject();
        });
      })
      .then(function (data) { return (data && data.entries) || null; })
      .catch(function () { return null; });
  }

  /** Keeps several open windows from mirroring the same files at once. */
  function claimSiteSync() {
    try {
      var last = parseInt(localStorage.getItem(SITE_LOCK) || '0', 10);
      if (Date.now() - last < SITE_LOCK_MS) return false;
      localStorage.setItem(SITE_LOCK, String(Date.now()));
      return true;
    } catch (e) {
      return true;
    }
  }

  function syncSite(force) {
    if (!force && !claimSiteSync()) return Promise.resolve(false);

    return Promise.all([
      fetchSiteManifest(),
      metaGet(SITE_KEY).catch(function () { return null; })
    ]).then(function (results) {
      var entries = results[0];
      if (!entries) return false;

      var previous = (results[1] && results[1].f) || {};
      var next = Object.create(null);
      var live = Object.create(null);
      var pending = [];

      entries.forEach(function (entry) {
        live[entry.path] = true;
        var abs = SITE_MOUNT + entry.path;
        var node = find(abs);
        var prior = previous[entry.path];

        if (node && node.t === 'f') {
          if (!prior || hashText(node.d) !== prior.h) {
            // Edited. Leave it alone, and keep remembering what shipped.
            if (prior) next[entry.path] = prior;
            return;
          }
          if (prior.s === entry.size && prior.m === entry.mtime) {
            next[entry.path] = prior;
            return;
          }
        }

        var url = rawUrl(entry.path.split('/').map(encodeURIComponent).join('/'));
        pending.push(fetch(url).then(function (res) {
          return res.ok ? res.text() : Promise.reject();
        }).then(function (text) {
          writeRaw(abs, text, false);
          next[entry.path] = { h: hashText(text), s: entry.size, m: entry.mtime };
        }).catch(function () {
          // Unreachable file: keep whatever is already mirrored.
          if (prior) next[entry.path] = prior;
        }));
      });

      // Files that have since left the site: drop the mirror unless it holds
      // an edit, which is the user's to keep.
      Object.keys(previous).forEach(function (path) {
        if (live[path]) return;
        var abs = SITE_MOUNT + path;
        var node = find(abs);
        if (!node || node.t !== 'f') return;
        if (hashText(node.d) !== previous[path].h) { next[path] = previous[path]; return; }
        markDeleted([abs]);
        var parent = find(dirname(abs));
        if (parent && parent.t === 'd') delete parent.c[basename(abs)];
      });

      return Promise.all(pending).then(function () {
        mkdirRaw(SITE_MOUNT);
        deps.markTreeDirty();
        // Written before the files themselves, so the worker never sees a
        // mirrored file it has no shipped hash for and mistakes it for an edit.
        return metaPut(SITE_KEY, { v: Date.now(), f: next }).catch(function () {});
      }).then(function () {
        changed(SITE_MOUNT);
        return true;
      });
    }).catch(function () { return false; });
  }


    return { seedFromDefaults: seedFromDefaults, readLegacyTree: readLegacyTree, syncSite: syncSite };
  };
})(window);
