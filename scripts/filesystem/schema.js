/* Shared on-disk contract for AxiomFS pages and the root worker. */
(function (global) {
  'use strict';
  function upgrade(database) {
    if (!database.objectStoreNames.contains('tree')) database.createObjectStore('tree');
    if (!database.objectStoreNames.contains('files')) database.createObjectStore('files');
  }
  function hashText(text) {
    var h = 5381;
    for (var i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
    return text.length.toString(36) + ':' + h.toString(36);
  }
  global.AxiomFSSchema = Object.freeze({ DB_NAME: 'axiom-fs', DB_VERSION: 1,
    TREE_STORE: 'tree', FILE_STORE: 'files', TREE_KEY: 'root', SITE_KEY: 'site',
    CHANNEL_NAME: 'axiom-fs', upgrade: upgrade, hashText: hashText });
})(typeof self !== 'undefined' ? self : window);
