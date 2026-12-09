(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.dock = function (openWindows) {
        function reduceMotion() {
            return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        }
        /*
         * An app that is running but not pinned gets a dock icon for as long
         * as it is open, to the right of a separator - which is also where
         * its window minimizes to.
         */
        function addTransientTile(title, key, opts) {
            const items = document.querySelector('#taskbar .dock-items');
            if (!items) return null;

            if (!items.querySelector('.dock-sep')) {
                const sep = document.createElement('div');
                sep.className = 'dock-sep';
                items.appendChild(sep);
            }

            const tile = document.createElement('div');
            tile.className = 'taskbar-btn transient';
            tile.id = 'btn-' + key;
            tile.dataset.label = title;
            tile.dataset.app = key;

            const art = document.createElement('span');
            art.className = 'app-squircle';
            if (opts.img) {
                const img = document.createElement('img');
                img.src = opts.img;
                img.alt = '';
                img.draggable = false;
                art.appendChild(img);
            } else {
                const glyph = document.createElement('span');
                glyph.className = 'material-symbols-outlined';
                glyph.textContent = opts.icon || window.AxiomApps.get(key)?.icon ||
                    (key.indexOf('game:') === 0 ? 'sports_esports' : 'web_asset');
                art.appendChild(glyph);
            }
            tile.appendChild(art);

            const dot = document.createElement('span');
            dot.className = 'indicator';
            tile.appendChild(dot);

            tile.addEventListener('click', () => {
                const wb = openWindows[key];
                if (wb && !wb.closed) activateWindow(wb);
            });
            items.appendChild(tile);
            return tile;
        }

        function removeTransientTile(tile) {
            tile.classList.add('leaving');
            tile.removeAttribute('id');
            setTimeout(() => {
                tile.remove();
                const items = document.querySelector('#taskbar .dock-items');
                const sep = items && items.querySelector('.dock-sep');
                if (sep && !items.querySelector('.taskbar-btn.transient:not(.leaving)')) sep.remove();
            }, 240);
        }

        function bounce(tile) {
            if (!tile || reduceMotion()) return;
            tile.classList.remove('bounce');
            void tile.offsetWidth;
            tile.classList.add('bounce');
            tile.addEventListener('animationend', function done(e) {
                if (e.animationName !== 'dock-bounce') return;
                tile.classList.remove('bounce');
                tile.removeEventListener('animationend', done);
            });
        }

        /*
         * Clicking the dock icon of the window already in front minimizes it,
         * as a taskbar does. The press itself blurs that window (WinBox drops
         * focus on any mousedown outside a window), so note which window was
         * in front before that happens.
         */
        let dockPressWindow = null;
        document.addEventListener('pointerdown', e => {
            const tile = e.target.closest && e.target.closest('#taskbar .taskbar-btn');
            const wb = tile && openWindows[tile.dataset.app];
            dockPressWindow = (wb && !wb.closed && !wb.closing && !wb.min && wb.focused) ? wb : null;
        }, true);
        // Clear it once the click has been handled, so a later open from a
        // menu or the keyboard never mistakes itself for a dock press.
        document.addEventListener('click', () => { dockPressWindow = null; });

        function activateWindow(wb) {
            if (wb === dockPressWindow) {
                dockPressWindow = null;
                wb.minimize();
            } else {
                wb.focus();
            }
        }

        return { addTransientTile, removeTransientTile, bounce, activateWindow };
    };
})();
