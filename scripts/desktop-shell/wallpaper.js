(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.wallpaper = function () {
        const WP_KEY = 'axiom_wallpaper';
        const WP_CUSTOM_KEY = 'axiom_custom_wallpaper';

        function getSavedWallpaper() {
            return localStorage.getItem(WP_KEY) || window.AxiomDesk?.DEFAULT_WALLPAPER || 'coastal-dusk';
        }

        function getCustomWallpaper() {
            return localStorage.getItem(WP_CUSTOM_KEY);
        }

        function applyWallpaper() {
            const customWp = getCustomWallpaper();
            const savedWp = getSavedWallpaper();

            if (customWp && savedWp === '_custom') {
                document.documentElement.style.setProperty('--wallpaper', `url("${customWp}")`);
            } else {
                document.documentElement.style.setProperty('--wallpaper', `url("/assets/wallpapers/${savedWp}.webp")`);
            }
        }

        applyWallpaper();
        window.addEventListener('storage', function (event) {
            if (event.key === 'axiom_theme_id' || event.key === WP_KEY || event.key === WP_CUSTOM_KEY || event.key === 'axiom_wallpaper_broadcast') {
                applyWallpaper();
            }
        });

        return { apply: applyWallpaper, getSaved: getSavedWallpaper, getCustom: getCustomWallpaper };
    };
})();
