// Compose desktop services after their scripts have loaded. Compatibility globals
// are used by desktop menus and other existing shell scripts.
const openWindows = {};
window.openWindows = openWindows;
const desktop = window.AxiomDesktop;
desktop.winbox(openWindows);
const wallpaper = desktop.wallpaper();
window.applyWallpaper = wallpaper.apply;
const dock = desktop.dock(openWindows);
let broker;
const manager = desktop.windows(openWindows, dock, () => broker.providerGone());
const openWindow = manager.openWindow;
window.openWindow = openWindow;
broker = desktop.model_broker(openWindows, openWindow);
desktop.messages(openWindows, openWindow, manager.findWindowBySource, broker.handle);
desktop.tray();
// Only pinned launchers are bound here; transient dock tiles own their handlers.
for (const button of document.querySelectorAll('[data-launch-app]')) {
    const app = window.AxiomApps.get(button.dataset.launchApp);
    if (!app) continue;
    button.setAttribute('aria-label', app.title);
    button.dataset.label = app.title;
    button.querySelector('.material-symbols-outlined').textContent = app.icon;
    button.addEventListener('click', () => window.AxiomApps.open(app.key, openWindow));
}
