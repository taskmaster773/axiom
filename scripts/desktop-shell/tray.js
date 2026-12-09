(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.tray = function () {
        // How the menu-bar clock is written is up to the user: 12- or 24-hour,
        // with or without seconds, with or without the date beside it.
        function trayPrefs() {
            const desk = window.AxiomDesk;
            return desk ? desk.all() : { bar24h: false, barSeconds: false, barDate: true, barBattPct: false };
        }

        function updateTray() {
            const clockEl = document.getElementById('tray-clock');
            const dateEl = document.getElementById('tray-date');
            const now = new Date();
            const p = trayPrefs();

            if (clockEl) {
                const opts = { hour: p.bar24h ? '2-digit' : 'numeric', minute: '2-digit', hour12: !p.bar24h };
                if (p.barSeconds) opts.second = '2-digit';
                clockEl.textContent = now.toLocaleTimeString(undefined, opts);
            }
            if (dateEl) {
                // The macOS menu bar writes the date as 'Thu Sep 4', with no
                // comma - which toLocaleDateString puts in for most locales.
                dateEl.textContent = now.toLocaleDateString(undefined, {
                    weekday: 'short', month: 'short', day: 'numeric'
                }).replace(/,/g, '');
                dateEl.hidden = !p.barDate;
            }
            updateBatteryIcon();
        }

        function updateBatteryIcon(level) {
            const icon = document.getElementById('battery-icon');
            if (!icon) return;
            if (navigator.getBattery) {
                navigator.getBattery().then(function (battery) {
                    const pct = Math.round(battery.level * 100);
                    const charging = battery.charging;
                    icon.textContent = charging ? 'battery_charging_full' : batteryIconFor(pct);
                    const btn = document.getElementById('btn-battery');
                    if (btn) btn.title = 'Battery: ' + pct + '%' + (charging ? ' (charging)' : '');

                    // The percentage is opt-in, and rides next to the glyph.
                    let label = document.getElementById('battery-pct');
                    if (trayPrefs().barBattPct) {
                        if (!label && btn) {
                            label = document.createElement('span');
                            label.id = 'battery-pct';
                            label.className = 'mb-batt-pct';
                            btn.appendChild(label);
                        }
                        if (label) label.textContent = pct + '%';
                    } else if (label) {
                        label.remove();
                    }
                });
            }
        }

        function batteryIconFor(pct) {
            if (pct >= 97) return 'battery_full';
            if (pct >= 85) return 'battery_6_bar';
            if (pct >= 70) return 'battery_5_bar';
            if (pct >= 55) return 'battery_4_bar';
            if (pct >= 40) return 'battery_3_bar';
            if (pct >= 25) return 'battery_2_bar';
            if (pct >= 10) return 'battery_1_bar';
            if (pct >= 5) return 'battery_low';
            return 'battery_0_bar';
        }

        if (document.getElementById('tray-time')) {
            updateTray();
            setInterval(updateTray, 1000);
            // A change to the clock format should land now, not on the next tick.
            if (window.AxiomDesk) window.AxiomDesk.on(updateTray);
        }

    };
})();
