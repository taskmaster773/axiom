(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.windows = function (openWindows, dock, onProviderGone) {
        const { addTransientTile, removeTransientTile, bounce, activateWindow } = dock;
        function openWindow(title, key, page, opts = {}) {
            const existing = openWindows[key];
            if (existing && !existing.closed && !existing.closing) {
                activateWindow(existing);
                return;
            }

            let btn = document.getElementById('btn-' + key);
            if (!btn) btn = addTransientTile(title, key, opts);
            const transient = !!(btn && btn.classList.contains('transient'));

            const classes = ['no-full'];
            if (opts.chromeless) classes.push('no-header');

            const menuHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--menubar-h')) || 30;
            const catalog = /^(games|apps|theater)$/.test(key);
            const spacious = catalog || key === 'start';
            const windowWidth = Math.min(spacious ? 1100 : 760, window.innerWidth - 24);
            const windowHeight = Math.min(spacious ? 740 : 540, window.innerHeight - menuHeight - 110);
            // A small bounded cascade leaves the preceding app visible without
            // letting a new titlebar drift under the menu bar or dock.
            const offset = (Object.keys(openWindows).length % 4) * 18;
            const centeredX = (window.innerWidth - windowWidth) / 2;
            const centeredY = menuHeight + Math.max(8, (window.innerHeight - menuHeight - 86 - windowHeight) / 2);

            const wb = new WinBox({
                title: title,
                width: windowWidth,
                height: windowHeight,
                x: Math.min(centeredX + offset, window.innerWidth - windowWidth - 12),
                y: Math.min(centeredY + offset, window.innerHeight - 94 - windowHeight),
                // Keep windows clear of the menu bar and the floating dock.
                top: menuHeight,
                bottom: 86,
                class: classes,
                html: `<iframe src="./${page}" class="window-frame" allow="cross-origin-isolated; fullscreen" allowfullscreen></iframe>`,
                onclose() {
                    // The same app may already have been reopened while this
                    // window was fading out; only clear what is still ours.
                    if (openWindows[key] !== this) return false;
                    delete openWindows[key];
                    if (btn) {
                        if (transient) removeTransientTile(btn);
                        else btn.classList.remove('open');
                    }
                    if (key === 'lmstudio') onProviderGone();
                    return false;
                }
            });

            wb._axKey = key;
            if (opts.chromeless) addCustomControls(wb);

            openWindows[key] = wb;
            if (btn) {
                btn.classList.add('open');
                bounce(btn);
            }
        }

        function addCustomControls(wb) {
            const root = wb.body.parentElement;
            const controls = document.createElement('div');
            controls.className = 'wb-custom-controls';
            // Which side of the tab strip these sit on, and in what order,
            // follows the Window Controls setting (see windows.css). Their
            // glyphs are drawn by the stylesheet, matching the framed
            // windows' cluster.
            controls.innerHTML = `
                <button class="wb-cc-btn wb-cc-min" data-action="min" title="Minimize"></button>
                <button class="wb-cc-btn wb-cc-max" data-action="max" title="Maximize"></button>
                <button class="wb-cc-btn wb-cc-close" data-action="close" title="Close"></button>
            `;
            controls.addEventListener('mousedown', e => e.stopPropagation());
            controls.addEventListener('click', e => {
                const actionBtn = e.target.closest('.wb-cc-btn');
                if (!actionBtn) return;
                switch (actionBtn.dataset.action) {
                    case 'min': wb.minimize(); break;
                    case 'max': wb.max ? wb.restore() : wb.maximize(); break;
                    case 'close': wb.close(); break;
                }
            });
            root.appendChild(controls);
        }

        function findWindowBySource(source) {
            for (const key in openWindows) {
                const wb = openWindows[key];
                const iframe = wb.body && wb.body.querySelector('iframe');
                if (iframe && iframe.contentWindow === source) return wb;
            }
            return null;
        }

        return { openWindow, findWindowBySource };
    };
})();
