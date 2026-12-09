(function (global) {
  'use strict';
  global.AxiomFSPresentation = function (fs, normalize, find, basename) {
  /* --------------------------------------------------------- presentation */

  var KINDS = [
    { kind: 'image', icon: 'image', ext: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'] },
    { kind: 'video', icon: 'movie', ext: ['mp4', 'webm', 'mkv', 'mov', 'avi'] },
    { kind: 'audio', icon: 'audio_file', ext: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] },
    { kind: 'code', icon: 'code', ext: ['js', 'mjs', 'ts', 'jsx', 'tsx', 'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp', 'java', 'sh', 'php', 'lua'] },
    { kind: 'markup', icon: 'html', ext: ['html', 'htm', 'xml', 'css', 'scss'] },
    { kind: 'data', icon: 'data_object', ext: ['json', 'yaml', 'yml', 'toml', 'csv'] },
    { kind: 'doc', icon: 'description', ext: ['txt', 'md', 'log', 'rst'] },
    { kind: 'pdf', icon: 'picture_as_pdf', ext: ['pdf'] },
    { kind: 'archive', icon: 'folder_zip', ext: ['zip', 'tar', 'gz', 'rar', '7z'] }
  ];

  var TEXT_KINDS = { code: 1, markup: 1, data: 1, doc: 1, plain: 1 };

  function extname(name) {
    var dot = String(name).lastIndexOf('.');
    return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : '';
  }

  fs.extname = extname;

  /** { kind, icon } describing how a name should be presented. */
  fs.kindOf = function (name, isDirectory) {
    if (isDirectory) return { kind: 'dir', icon: 'folder' };
    var ext = extname(name);
    for (var i = 0; i < KINDS.length; i++) {
      if (KINDS[i].ext.indexOf(ext) !== -1) return { kind: KINDS[i].kind, icon: KINDS[i].icon };
    }
    return { kind: 'plain', icon: 'draft' };
  };

  /** Whether a file is safe to show in the text editor. */
  fs.isTextFile = function (path, cwd) {
    var abs = normalize(path, cwd);
    var node = find(abs);
    if (!node || node.t !== 'f') return false;
    if (node.b) return false;
    return !!TEXT_KINDS[fs.kindOf(basename(abs), false).kind];
  };

  fs.formatSize = function (bytes) {
    if (bytes < 1024) return bytes + ' B';
    var units = ['KB', 'MB', 'GB'];
    var value = bytes / 1024;
    var i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    return (value < 10 ? value.toFixed(1) : Math.round(value)) + ' ' + units[i];
  };

  fs.formatDate = function (ms) {
    var d = new Date(ms);
    var date = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    var time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return date + ', ' + time;
  };

  };
})(window);
