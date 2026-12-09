/* Reveal usable UI at DOM readiness; images, analytics and optional data must not gate controls. */
(function () {
  var loader = document.getElementById('axiom-loader');
  var hidden = false;
  function hide() {
    if (hidden) return;
    hidden = true;
    if (loader) {
      loader.classList.add('hide');
      setTimeout(function () { loader.remove(); }, 180);
    }
    if (window.parent !== window) window.parent.postMessage({type: 'axiom:page-ready'}, location.origin);
  }
  window.AxiomPageReady = hide;
  window.__axiomHideLoader = hide;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hide, {once:true});
  else hide();
})();
