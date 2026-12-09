/* Built-in application metadata. Surface membership/order is a UI decision;
 * titles, routes, icons, and desktop window options belong here.
 * Loading this file does not mount UI or launch applications.
 */
(function (global) {
    'use strict';

    const definitions = {
        start: { title: 'Home', page: 'tabs.html', icon: 'explore', options: { chromeless: true },
            simple: { page: 'start.html', icon: 'home', options: {} } },
        apps: { title: 'Apps', page: 'apps.html', icon: 'apps' },
        games: { title: 'Games', page: 'play_norm.html', icon: 'sports_esports' },
        'games-web': { title: 'Web Games', page: 'play_web.html', icon: 'stadia_controller' },
        theater: { title: 'Theater', page: 'theater.html', icon: 'movie' },
        music: { title: 'Music', page: 'music.html', icon: 'library_music' },
        chat: { title: 'Chat', page: 'chat.html', icon: 'chat' },
        admin: { title: 'Admin', page: 'admin.html', icon: 'settings' },
        social: { title: 'Social', page: 'social.html', icon: 'forum' },
        files: { title: 'Files', page: 'explorer.html', icon: 'folder', internalName: 'explorer' },
        terminal: { title: 'Terminal', page: 'terminal.html', icon: 'terminal' },
        lmstudio: { title: 'LM Studio', page: 'lmstudio.html', icon: 'neurology' },
        ps2: { title: 'PS2 Emulator', page: 'ps2.html', icon: 'sports_esports' },
        settings: { title: 'Settings', page: 'settings.html', icon: 'settings' },
        'remote-desktop': { title: 'Remote Desktop', page: 'remote-desktop.html', icon: 'desktop_windows' },
        recovery: { title: 'Recovery', page: 'recovery.html', icon: 'restore' },
        index: { title: 'Welcome', page: 'index.html', icon: 'home' }
    };

    const surfaces = {
        dock: ['start', 'apps', 'games', 'theater', 'music', 'social', 'terminal', 'files', 'settings'],
        desktop: ['admin', 'chat', 'social', 'files', 'lmstudio', 'theater', 'ps2', 'settings'],
        search: ['admin', 'start', 'apps', 'games', 'games-web', 'theater', 'music', 'chat', 'social', 'files', 'terminal', 'lmstudio', 'ps2', 'settings'],
        simple: ['start', 'theater', 'music', 'apps', 'games', 'chat', 'social', 'terminal', 'files', 'settings']
    };

    const desktop = Object.create(null);
    const simple = Object.create(null);
    const internal = Object.create(null);
    for (const [key, definition] of Object.entries(definitions)) {
        const { simple: override, internalName, options = {}, ...metadata } = definition;
        desktop[key] = Object.freeze({ key, ...metadata, options: Object.freeze({ ...options }) });
        const { options: simpleOptions = options, ...simpleMetadata } = override || {};
        simple[key] = Object.freeze({ ...desktop[key], ...simpleMetadata,
            options: Object.freeze({ ...simpleOptions }) });
    }

    // Preserve the simple shell's existing internal-address allowlist.
    for (const key of [...surfaces.simple, 'terminal', 'files', 'lmstudio',
        'ps2', 'remote-desktop', 'recovery', 'index']) {
        internal[definitions[key].internalName || key] = simple[key];
    }
    // Historical address retained during organization; it is not play_web.html.
    internal.games_web = Object.freeze({ ...simple['games-web'], page: 'games_web.html' });

    function get(key, surface) {
        return (surface === 'simple' ? simple : desktop)[key] || null;
    }

    global.AxiomApps = Object.freeze({
        get,
        list(surface) {
            return (surfaces[surface] || []).map(key => get(key, surface));
        },
        internal(name) {
            return internal[name] || null;
        },
        open(key, openWindow, surface) {
            const app = get(key, surface);
            if (!app) return;
            return openWindow(app.title, app.key, app.page, { ...app.options });
        }
    });
})(window);
