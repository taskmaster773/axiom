/*
 * The macOS-style menu bar.
 *
 * Every entry in here does something: the bar carries no decorative titles.
 * Each menu is built from a small table of commands that call straight into
 * the shell (openWindow), the filesystem UI (AxiomFilesUI.openInFiles) or the
 * Spotlight panel, and the Window menu is rebuilt from the live window list
 * each time it is opened.
 */
(function () {
    'use strict';

    const HOME = '/home/user';
    const DISCORD = 'https://discord.gg/pnGGmHqjGj';

    const bar = document.getElementById('menubar');
    if (!bar) return;

    const filesUI = window.AxiomFilesUI;

    /* ------------------------------------------------------------ commands */

    function app(key) {
        return () => window.AxiomApps.open(key, openWindow);
    }

    function browse(path) {
        return () => {
            if (filesUI) filesUI.openInFiles(path, false);
            else window.AxiomApps.open('files', openWindow);
        };
    }

    /**
     * What macOS calls the front window. WinBox marks the focused instance
     * with `.focused` and stamps its stacking order on `.index`, so the
     * focused window wins and the highest stack position is the fallback.
     */
    function frontWindow() {
        let front = null;
        let top = -Infinity;
        for (const key in openWindows) {
            const wb = openWindows[key];
            if (!wb || wb.closed) continue;
            if (wb.focused) return wb;
            const z = typeof wb.index === 'number' ? wb.index : 0;
            if (z >= top) { top = z; front = wb; }
        }
        return front;
    }

    function eachWindow(fn) {
        for (const key in openWindows) {
            const wb = openWindows[key];
            if (wb && !wb.closed) fn(wb, key);
        }
    }

    function fullscreenOn() {
        return !!document.fullscreenElement;
    }

    function toggleFullscreen() {
        if (fullscreenOn()) document.exitFullscreen();
        else document.documentElement.requestFullscreen();
    }

    // Showing and hiding the icons is a saved preference, not a scratch
    // style on the layer: it has to survive a reload and reach Settings.
    const desk = window.AxiomDesk;

    function iconsHidden() {
        return desk ? !desk.get('showIcons') : false;
    }

    function toggleIcons() {
        if (desk) desk.set('showIcons', !desk.get('showIcons'));
    }

    function zenOn() {
        return !!(desk && desk.get('zen'));
    }

    function toggleZen() {
        if (desk) desk.set('zen', !desk.get('zen'));
    }

    /* --------------------------------------------------------------- menus */

    const SEP = { separator: true };

    const MENUS = {
        system: () => [
            { label: 'About This Axiom', run: app('settings') },
            SEP,
            { label: 'System Settings…', run: app('settings') },
            { label: 'LM Studio', run: app('lmstudio') },
            SEP,
            { label: 'Restart', run: () => location.reload() },
            { label: 'Log Out…', run: () => { location.href = '/index.html'; } }
        ],
        axiom: () => [
            { label: 'Home', run: app('start') },
            { label: 'Apps', run: app('apps') },
            { label: 'Games', run: app('games') },
            { label: 'Web Games', run: app('games-web') },
            { label: 'Theater', run: app('theater') },
            { label: 'Music', run: app('music') },
            { label: 'PS2 Emulator', run: app('ps2') },
            { label: 'Chat', run: app('chat') },
            SEP,
            { label: 'Settings…', run: app('settings') }
        ],
        file: () => [
            { label: 'New Finder Window', run: browse(HOME) },
            { label: 'Open File…', run: browse(HOME + '/Desktop') },
            { label: 'New Terminal Window', run: app('terminal') },
            SEP,
            {
                label: 'Close Window',
                enabled: () => !!frontWindow(),
                run: () => { const wb = frontWindow(); if (wb) wb.close(); }
            }
        ],
        go: () => [
            { label: 'Home', run: browse(HOME) },
            { label: 'Desktop', run: browse(HOME + '/Desktop') },
            { label: 'Documents', run: browse(HOME + '/Documents') },
            { label: 'Downloads', run: browse(HOME + '/Downloads') },
            { label: 'Pictures', run: browse(HOME + '/Pictures') },
            SEP,
            { label: 'Computer', run: browse('/') }
        ],
        view: () => [
            {
                label: iconsHidden() ? 'Show Desktop Icons' : 'Hide Desktop Icons',
                shortcut: '⌃⇧D',
                run: toggleIcons
            },
            {
                label: zenOn() ? 'Leave Zen Mode' : 'Enter Zen Mode',
                shortcut: '⌃⇧Z',
                run: toggleZen
            },
            { label: 'Change Wallpaper…', run: app('settings') },
            SEP,
            {
                label: 'Spotlight Search',
                shortcut: '⌘K',
                run: () => { if (window.AxiomSpotlight) window.AxiomSpotlight.open(); }
            },
            {
                label: fullscreenOn() ? 'Exit Full Screen' : 'Enter Full Screen',
                run: toggleFullscreen
            }
        ],
        window: () => {
            const items = [
                {
                    label: 'Minimize',
                    enabled: () => !!frontWindow(),
                    run: () => { const wb = frontWindow(); if (wb) wb.minimize(); }
                },
                {
                    label: 'Zoom',
                    enabled: () => !!frontWindow(),
                    run: () => { const wb = frontWindow(); if (wb) wb.max ? wb.restore() : wb.maximize(); }
                },
                {
                    label: 'Close All',
                    enabled: () => !!frontWindow(),
                    run: () => eachWindow(wb => wb.close())
                }
            ];

            // Every open window is listed, as macOS does, and brings itself
            // to the front when picked.
            const open = [];
            eachWindow((wb, key) => open.push({ label: wb.title || key, run: () => wb.focus() }));
            if (open.length) items.push(SEP, ...open);
            return items;
        },
        // Only ever opened from the control that live wallpapers put in the
        // bar, so everything in it assumes a clip is loaded.
        wallpaper: () => {
            const wp = window.AxiomWallpaper;
            const state = wp ? wp.state() : { title: '', playing: false, shuffle: false };
            return [
                { label: state.title || 'Live Wallpaper', enabled: () => false, run() {} },
                SEP,
                { label: state.playing ? 'Pause' : 'Play', run: () => { if (wp) wp.toggle(); } },
                { label: 'Shuffle Now', run: () => { if (wp) wp.next(); } },
                {
                    label: (state.shuffle ? '✓ ' : '') + 'Shuffle Automatically',
                    run: () => { if (desk) desk.set('wpShuffle', !desk.get('wpShuffle')); }
                },
                SEP,
                { label: 'Use a Still Picture', run: () => { if (desk) desk.set('wpMode', 'still'); } },
                { label: 'Wallpaper Settings…', run: app('settings') }
            ];
        },
        wifi: () => [
            {
                label: navigator.onLine ? 'Wi-Fi: Connected' : 'Wi-Fi: Offline',
                enabled: () => false,
                run() {}
            },
            SEP,
            { label: 'Network Settings…', run: app('settings') }
        ],
        help: () => [
            { label: 'Axiom Home Page', run: app('start') },
            { label: 'Open Terminal', run: app('terminal') },
            SEP,
            { label: 'Discord Community', run: () => (window.axiomOpen || window.open)(DISCORD, '_blank', 'noopener') }
        ]
    };

    /* -------------------------------------------------------------- panel */

    const panel = document.createElement('div');
    panel.className = 'mb-menu';
    panel.id = 'axiom-menubar-menu';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-hidden', 'true');
    document.body.appendChild(panel);

    let openAnchor = null;

    function closeMenu(restoreFocus = false) {
        if (!openAnchor) return;
        const anchor = openAnchor;
        anchor.classList.remove('active');
        anchor.setAttribute('aria-expanded', 'false');
        openAnchor = null;
        if (restoreFocus === true || panel.contains(document.activeElement)) anchor.focus({ preventScroll: true });
        panel.classList.remove('open');
        panel.setAttribute('aria-hidden', 'true');
        // An auto-hidden bar may now slide away again.
        document.body.classList.remove('hold-bar');
    }

    function buildItem(spec) {
        if (spec.separator) {
            const line = document.createElement('div');
            line.className = 'mb-menu-sep';
            line.setAttribute('role', 'separator');
            return line;
        }

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'mb-menu-item';
        item.setAttribute('role', 'menuitem');
        item.tabIndex = -1;

        const label = document.createElement('span');
        label.textContent = spec.label;
        item.appendChild(label);

        if (spec.shortcut) {
            const hint = document.createElement('span');
            hint.className = 'mb-menu-key';
            hint.textContent = spec.shortcut;
            item.appendChild(hint);
        }

        // A command that cannot run right now is shown greyed rather than
        // silently doing nothing when clicked.
        if (spec.enabled && !spec.enabled()) {
            item.disabled = true;
            item.classList.add('disabled');
        } else {
            item.addEventListener('click', () => {
                closeMenu(true);
                spec.run();
            });
        }
        return item;
    }

    function openMenu(anchor, focusItem = false, last = false) {
        const build = MENUS[anchor.dataset.menu];
        if (!build) return;

        // Anything else floating (Spotlight, the calendar) gives way first.
        if (window.AxiomPanels) window.AxiomPanels.closeAll();

        closeMenu();
        panel.innerHTML = '';
        build().forEach(spec => panel.appendChild(buildItem(spec)));

        const rect = anchor.getBoundingClientRect();
        panel.style.left = Math.round(rect.left) + 'px';
        panel.classList.add('open');
        panel.setAttribute('aria-hidden', 'false');
        panel.setAttribute('aria-labelledby', anchor.id);

        // Keep the panel on screen when a menu near the right edge is opened.
        const overflow = panel.getBoundingClientRect().right - (window.innerWidth - 8);
        if (overflow > 0) panel.style.left = Math.round(rect.left - overflow) + 'px';

        anchor.classList.add('active');
        anchor.setAttribute('aria-expanded', 'true');
        openAnchor = anchor;
        // Keep an auto-hidden bar on screen for as long as a menu is down.
        document.body.classList.add('hold-bar');
        if (focusItem) {
            const items = panel.querySelectorAll('.mb-menu-item:not(:disabled)');
            const item = items[last ? items.length - 1 : 0];
            if (item) item.focus({ preventScroll: true });
        }
    }

    const anchors = Array.from(bar.querySelectorAll('.mb-item[data-menu]'));
    anchors.forEach(anchor => {
        anchor.id ||= 'axiom-menu-' + anchor.dataset.menu;
        anchor.tabIndex = 0;
        anchor.setAttribute('role', 'button');
        anchor.setAttribute('aria-haspopup', 'menu');
        anchor.setAttribute('aria-controls', panel.id);
        anchor.setAttribute('aria-expanded', 'false');
        if (anchor.classList.contains('mb-logo')) anchor.setAttribute('aria-label', 'Axiom system menu');
        anchor.addEventListener('mousedown', e => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            anchor.focus({ preventScroll: true });
            if (openAnchor === anchor) closeMenu();
            else openMenu(anchor);
        });
        anchor.addEventListener('keydown', e => {
            if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault();
                e.stopPropagation();
                openMenu(anchor, true, e.key === 'ArrowUp');
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                moveMenu(anchor, e.key === 'ArrowRight' ? 1 : -1, false);
            }
        });

        // Once a menu is down, sliding along the bar switches between them.
        anchor.addEventListener('mouseenter', () => {
            if (openAnchor && openAnchor !== anchor) openMenu(anchor);
        });
    });

    function moveMenu(anchor, step, focusItem) {
        const visible = anchors.filter(item => item.getClientRects().length);
        const next = visible[(visible.indexOf(anchor) + step + visible.length) % visible.length];
        if (!next) return;
        const wasOpen = !!openAnchor;
        next.focus({ preventScroll: true });
        if (wasOpen) openMenu(next, focusItem);
    }

    panel.addEventListener('keydown', e => {
        const items = Array.from(panel.querySelectorAll('.mb-menu-item:not(:disabled)'));
        const index = items.indexOf(document.activeElement);
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
            e.preventDefault();
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
                (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus({ preventScroll: true });
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            moveMenu(openAnchor, e.key === 'ArrowRight' ? 1 : -1, true);
        } else if (e.key === 'Tab') {
            // Return to the trigger before the browser advances focus.
            closeMenu(true);
        }
    });

    document.addEventListener('focusin', e => {
        if (openAnchor && !panel.contains(e.target) && !anchors.includes(e.target)) closeMenu();
    });

    document.addEventListener('mousedown', e => {
        if (e.target.closest('.mb-menu')) return;
        closeMenu();
    });

    window.addEventListener('keydown', e => {
        if (e.key === 'Escape' && openAnchor) {
            e.preventDefault();
            closeMenu(true);
        }
    });

    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);

    /* -------------------------------------------- the live-wallpaper item */

    const wpName = document.getElementById('mb-wp-name');
    const wpItem = document.getElementById('btn-wallpaper');

    if (wpName && window.AxiomWallpaper) {
        window.AxiomWallpaper.watch(state => {
            wpName.textContent = state.title;
            if (wpItem) {
                wpItem.title = state.title
                    ? state.title + (state.playing ? '' : ' (paused)')
                    : 'Live wallpaper';
            }
        });
    }

    // The clip's name is only worth the space when the bar is not crowded.
    function fitWallpaperItem() {
        if (wpName) wpName.hidden = window.innerWidth < 760;
    }

    window.addEventListener('resize', fitWallpaperItem);
    fitWallpaperItem();

    // Settings can take the control out of the bar altogether.
    if (desk) {
        const syncBar = p => document.body.classList.toggle('hide-bar-wallpaper', !p.barWallpaper);
        desk.on(syncBar);
        syncBar(desk.all());
    }
})();
