/*
 * Installs the service worker that backs the /system filesystem overlay.
 *
 * It is deliberately the same script and scope the proxy registers in
 * render.js: only one worker can own scope "/", so the two share a
 * registration rather than evicting each other. Registering it here means the
 * desktop installs it on first load instead of waiting for someone to open the
 * browser app.
 */
(function () {
  'use strict';

  if (!navigator.serviceWorker) return;
  if (location.protocol !== 'https:' &&
      ['localhost', '127.0.0.1'].indexOf(location.hostname) === -1) return;
  // Recovery loads: do not (re)install the thing that may be serving the brick.
  if (location.search.indexOf('__axiom_raw') !== -1) return;

  var oldController = navigator.serviceWorker.controller;
  var replacingLegacyIsolation = oldController && new URL(oldController.scriptURL).pathname === '/coi-serviceworker.js';

  window.AxiomServiceWorkerReady = (async function () {
    var registration = await navigator.serviceWorker.register('/educational_sl/sw.js', { scope: '/' });
    await new Promise(function (resolve, reject) {
      var watched = new Set();
      var claimRequests = new Set();
      var activationRequests = new Set();
      var settled = false;
      var timer = setTimeout(function () {
        var active = registration.active;
        finish(new Error(active && active.state === 'activated'
          ? 'The service worker is active but has not taken control of this page. Check whether service workers are bypassed in this tab, then reload.'
          : 'The service worker did not finish activating. Reload the page to retry.'));
      }, 20000);
      function isAxiom(worker) {
        return worker && new URL(worker.scriptURL).pathname === '/educational_sl/sw.js';
      }
      function watch(worker) {
        if (!worker || watched.has(worker)) return;
        watched.add(worker);
        worker.addEventListener('statechange', check);
      }
      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', check);
        registration.removeEventListener('updatefound', check);
        watched.forEach(function (worker) { worker.removeEventListener('statechange', check); });
        if (error) reject(error); else resolve();
      }
      function check() {
        if (settled) return;
        var controller = navigator.serviceWorker.controller;
        [controller, registration.active, registration.installing, registration.waiting].forEach(watch);
        // claim() can fire controllerchange while this is still "activating".
        // Watch that worker's statechange too; no second controllerchange is required.
        if (isAxiom(controller) && controller.state === 'activated') { finish(); return; }
        var active = registration.active;
        if (isAxiom(active) && active.state === 'activated' && !claimRequests.has(active)) {
          claimRequests.add(active);
          active.postMessage({ type: 'axiom:claim' });
        }
        var waiting = registration.waiting;
        if (isAxiom(waiting) && !activationRequests.has(waiting)) {
          activationRequests.add(waiting);
          waiting.postMessage({ type: 'axiom:activate' });
        }
      }
      navigator.serviceWorker.addEventListener('controllerchange', check);
      registration.addEventListener('updatefound', check);
      check();
    });
    return registration;
  })();

  var checkingIsolation = false;
  async function ensureIsolation() {
    if (checkingIsolation || (window.crossOriginIsolated && !replacingLegacyIsolation) || window.top !== window) return;
    // Headers added by a worker only affect a document's next navigation.
    // Confirm the updated worker is serving them before reloading, and bound
    // retries when a browser/host refuses isolation for another reason.
    var key = 'axiom.isolationReload:' + location.pathname;
    var last = Number(sessionStorage.getItem(key) || 0);
    if (Date.now() - last < 60000) return;
    checkingIsolation = true;
    try {
      var response = await fetch(location.href, { method: 'HEAD', cache: 'no-store' });
      if (response.headers.get('X-Axiom-Isolation') !== '1') return;
      sessionStorage.setItem(key, String(Date.now()));
      location.reload();
    } finally {
      checkingIsolation = false;
    }
  }
  function reportFailure(err) { console.warn('Axiom: service worker setup failed.', err); }
  window.AxiomServiceWorkerReady.then(ensureIsolation).catch(reportFailure);
  // An existing controller may be usable before its background update finishes.
  // Recheck the isolation headers when that update takes over as well.
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    window.AxiomServiceWorkerReady.then(ensureIsolation).catch(reportFailure);
  });
})();
