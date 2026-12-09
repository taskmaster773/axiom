(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.messages = function (openWindows, openWindow, findWindowBySource, handleLmMessage) {
        let activeDrag = null;

        function endDrag() {
            if (!activeDrag) return;
            activeDrag.wb.removeClass('no-animation');
            activeDrag = null;
        }

        function osBridgeReply(source, id, result, error) {
            source.postMessage({ type: 'axiom:reply', id, result, error: error || null }, '*');
        }

        window.addEventListener('message', event => {
            const data = event.data;
            if (!data || typeof data !== 'object') return;

            // Window management and eval are desktop authority. Only accept them
            // from this origin AND from a window the desktop itself opened -
            // never from a framing page, a popup opener, or a proxied site
            // nested inside an app window.
            const PRIVILEGED = data.type === 'axiom:open-window' || data.type === 'axiom:eval' ||
                data.type === 'axiom:list-windows' || data.type === 'axiom:window-control';
            if (PRIVILEGED && (event.origin !== location.origin || !findWindowBySource(event.source))) return;

            if (typeof data.type === 'string' && data.type.indexOf('axiom:lm-') === 0) {
                if (handleLmMessage(data, event.source)) return;
            }

            if (data.type === 'axiom:open-window') {
                // A window asking for another app - the terminal's `open`/`edit`
                // commands use this to bring up Files.
                openWindow(data.title, data.key, data.page, data.opts || {});
            } else if (data.type === 'axiom:eval') {
                let result, error;
                try { result = String(eval(data.code) ?? ''); } catch (e) { error = e.message; }
                osBridgeReply(event.source, data.id, result, error);
            } else if (data.type === 'axiom:list-windows') {
                const list = Object.entries(openWindows).map(([key, wb]) => ({
                    key,
                    title: wb.title || key,
                    closed: !!wb.closed
                }));
                osBridgeReply(event.source, data.id, list);
            } else if (data.type === 'axiom:window-control') {
                const wb = openWindows[data.key];
                if (wb && !wb.closed) {
                    if (data.action === 'focus') wb.focus();
                    else if (data.action === 'close') wb.close();
                    else if (data.action === 'minimize') wb.minimize();
                    else if (data.action === 'maximize') wb.max ? wb.restore() : wb.maximize();
                }
            } else if (data.type === 'axiom:drag-start') {
                const wb = findWindowBySource(event.source);
                if (!wb) return;
                wb.focus();
                wb.addClass('no-animation');
                activeDrag = { wb, anchorX: data.x, anchorY: data.y, origX: wb.x, origY: wb.y };
            } else if (data.type === 'axiom:drag-move') {
                if (!activeDrag || findWindowBySource(event.source) !== activeDrag.wb) return;
                const dx = data.x - activeDrag.anchorX;
                const dy = data.y - activeDrag.anchorY;
                activeDrag.wb.move(activeDrag.origX + dx, activeDrag.origY + dy);
            } else if (data.type === 'axiom:drag-end') {
                endDrag();
            } else if (data.type === 'axiom:drag-maximize-toggle') {
                const wb = findWindowBySource(event.source);
                if (!wb) return;
                wb.max ? wb.restore() : wb.maximize();
            }
        });

        window.addEventListener('mouseup', endDrag);
        window.addEventListener('blur', endDrag);

    };
})();
