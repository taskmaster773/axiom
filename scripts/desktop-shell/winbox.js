(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.winbox = function (openWindows) {
        /*
         * Fold the dock and the menu bar away while a window is maximized,
         * and let the window take the strips of height they normally reserve.
         *
         * WinBox sizes a maximized window as viewport minus its top/bottom
         * margins, and we open windows with bottom: 86 to clear the floating
         * dock. On maximize we drop that margin to the screen inset so the
         * window runs to the bottom edge, and flag <body> so the dock folds
         * down (revealable on hover, same as auto-hide). Every path back —
         * restore, minimize, close — puts the margin and the dock back.
         */
        (function patchWinBoxMaximize() {
            const proto = window.WinBox && window.WinBox.prototype;
            if (!proto || proto._axiomDesktopPatched) return;
            Object.defineProperty(proto, '_axiomDesktopPatched', { value: true });

            const MAX_BOTTOM = 8; // matches #taskbar's own bottom inset
            const origMaximize = proto.maximize;
            const origRestore = proto.restore;
            const origMinimize = proto.minimize;
            const origClose = proto.close;

            // The menu bar folds up the same way, so a maximized window also
            // runs to the top edge (the bar returns over it on hover).
            function restoreBottom(wb) {
                if (wb._axSavedBottom != null) {
                    wb.bottom = wb._axSavedBottom;
                    wb._axSavedBottom = null;
                }
                if (wb._axSavedTop != null) {
                    wb.top = wb._axSavedTop;
                    wb._axSavedTop = null;
                }
            }

            function anyMaximized() {
                for (const key in openWindows) {
                    const wb = openWindows[key];
                    if (wb && !wb.closed && wb.max && !wb.min) return true;
                }
                return false;
            }

            function syncDock() {
                document.body.classList.toggle('windows-maximized', anyMaximized());
            }

            proto.maximize = function (state) {
                // Maximizing a window that sits in the dock has to bring it
                // out properly first, or it stays stowed and invisible.
                if (state !== false && this.min && this.window) {
                    this.restore();
                    if (this.max) return this;
                }
                // maximize(false) is WinBox's own restore path.
                if (state === false) {
                    restoreBottom(this);
                } else if (!this.max) {
                    this._axSavedBottom = this.bottom;
                    this.bottom = MAX_BOTTOM;
                    this._axSavedTop = this.top;
                    this.top = 0;
                }
                const r = origMaximize.call(this, state);
                syncDock();
                return r;
            };

            /*
             * WinBox lines every minimized window up as a title-bar stub along
             * the foot of the screen, and re-lays that whole row out whenever
             * any window joins or leaves it. Our minimized windows live in the
             * dock instead, so put each one back at the geometry it had when
             * it went - otherwise a window still pouring into the dock gets
             * snapped into a stub the moment a second window minimizes.
             */
            function pinMinimized() {
                for (const key in openWindows) {
                    const wb = openWindows[key];
                    if (wb && wb.min && wb.window && wb._axMinGeom) {
                        Object.assign(wb.window.style, wb._axMinGeom);
                    }
                }
            }

            // A genie still running has the window scaled, which would make
            // any measurement of it wrong; stop it where it is first.
            function stopGenie(wb) {
                if (wb._genie) { wb._genie.cancel(); wb._genie = null; }
                if (wb.window) wb.window.style.transformOrigin = '';
            }

            proto.minimize = function (state) {
                if (state === false || this.min || !this.window) {
                    const r = origMinimize.call(this, state);
                    syncDock();
                    return r;
                }
                stopGenie(this);

                // WinBox drops the maximized state on the way down; remember
                // it so the window comes back the way it left.
                this._axWasMax = !!this.max;
                if (this.max) restoreBottom(this);

                // Keep the window where and how big it was, so the genie can
                // start from the window the user was looking at.
                const st = this.window.style;
                const was = { left: st.left, top: st.top, width: st.width, height: st.height };
                const from = this.window.getBoundingClientRect();
                this.addClass('no-animation');
                const r = origMinimize.call(this, state);
                this._axMinGeom = was;
                pinMinimized();
                void this.window.offsetWidth;
                this.removeClass('no-animation');
                syncDock();
                genie(this, from, false);
                return r;
            };

            proto.restore = function () {
                if (!this.min || !this.window) {
                    restoreBottom(this);
                    const r = origRestore.call(this);
                    syncDock();
                    return r;
                }
                stopGenie(this);
                const wasMax = this._axWasMax;
                this._axWasMax = false;
                this._axMinGeom = null;

                // Jump straight back to the saved geometry (or to maximized)
                // and let the genie, not a left/top transition, do the moving.
                this.addClass('no-animation');
                restoreBottom(this);
                const r = origRestore.call(this);
                pinMinimized();
                if (wasMax) this.maximize();
                void this.window.offsetWidth;
                this.removeClass('no-animation');
                syncDock();
                genie(this, this.window.getBoundingClientRect(), true);
                return r;
            };

            // Bringing a minimized window forward - from its dock icon, the
            // Window menu, or another app - means taking it out of the dock.
            const origFocus = proto.focus;
            proto.focus = function (state) {
                if (state !== false && this.min && this.window) this.restore();
                return origFocus.call(this, state);
            };

            // A short fade on the way out, as macOS gives a closing window.
            proto.close = function (force) {
                // Already on its way out: a second close (Close All, say)
                // would otherwise tear the window down twice.
                if (this.closing) return;
                // A minimized window has nothing on screen to fade out.
                if (this.min && this.window) stopGenie(this);
                if (!this.window || this.min || reduceMotion()) {
                    const r = origClose.apply(this, arguments);
                    pinMinimized();
                    if (!r) this.closed = true;
                    syncDock();
                    return r;
                }
                this.closing = true;
                const fade = this.window.animate(
                    [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }],
                    { duration: 150, easing: 'ease-in', fill: 'forwards' }
                );
                fade.onfinish = () => {
                    if (!this.window) return;
                    const r = origClose.call(this, force);
                    pinMinimized();
                    if (r) {
                        // Something vetoed the close: bring the window back.
                        this.closing = false;
                        fade.cancel();
                    } else {
                        this.closed = true;
                    }
                    syncDock();
                };
            };
        })();

        function reduceMotion() {
            return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        }

        /*
         * The genie, approximately: the window is scaled about the centre of
         * its dock icon, so it pours down into the icon rather than fading
         * where it stood. It narrows faster than it shortens on the way, which
         * is most of what makes the real effect read as a funnel.
         */
        function genie(wb, rect, reverse) {
            const dom = wb.window;
            if (!dom) return;
            if (wb._genie) { wb._genie.cancel(); wb._genie = null; }

            const tile = wb._axKey && document.getElementById('btn-' + wb._axKey);
            const target = tile && tile.getBoundingClientRect();
            const hasTile = !!(target && target.width);
            const tx = hasTile ? target.left + target.width / 2 : innerWidth / 2;
            const ty = hasTile ? target.top + target.height / 2 : innerHeight;

            const done = () => {
                wb._genie = null;
                dom.style.transformOrigin = '';
                if (!reverse && wb.min) wb.addClass('stowed');
            };

            if (reverse) wb.removeClass('stowed');
            if (reduceMotion() || !rect.width) { done(); return; }

            dom.style.transformOrigin = (tx - rect.left) + 'px ' + (ty - rect.top) + 'px';
            const end = Math.max(0.02, (hasTile ? target.width : 48) / rect.width);
            const frames = [
                { transform: 'scale(1, 1)', opacity: 1, offset: 0 },
                { transform: 'scale(0.42, 0.72)', opacity: 0.92, offset: 0.45 },
                { transform: 'scale(' + end + ', ' + end + ')', opacity: 0, offset: 1 }
            ];
            if (reverse) frames.reverse().forEach(f => { f.offset = 1 - f.offset; });

            wb._genie = dom.animate(frames, {
                duration: reverse ? 360 : 420,
                easing: reverse ? 'cubic-bezier(0.2, 0.8, 0.3, 1)' : 'cubic-bezier(0.5, 0, 0.75, 0.4)'
            });
            wb._genie.onfinish = done;
        }

    };
})();
