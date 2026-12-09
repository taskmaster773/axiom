(function () {
    window.AxiomDesktop = window.AxiomDesktop || {};
    window.AxiomDesktop.model_broker = function (openWindows, openWindow) {
        /*
         * The LM Studio window owns the only copy of the model, so every other
         * window has to reach it through here. This end keeps the registration,
         * renumbers request ids so two windows cannot collide, and fans the
         * reply events back to whoever asked.
         *
         * A request that arrives with no LM Studio window open starts one and
         * waits: the point of the endpoint is that `claude` can pick a local
         * model without the user having to set the engine up first.
         */
        const lm = {
            provider: null,     // the LM Studio window
            state: null,        // its last published state
            calls: new Map(),   // rid -> { source, id }
            queued: [],         // requests waiting on the window to come up
            seq: 0,
            opening: false
        };

        const LM_READY_TIMEOUT = 45000;

        function lmProviderAlive() {
            const wb = openWindows['lmstudio'];
            if (!wb || wb.closed) return false;
            const iframe = wb.body && wb.body.querySelector('iframe');
            return !!(iframe && lm.provider && iframe.contentWindow === lm.provider);
        }

        function lmFail(source, id, message) {
            source.postMessage({
                type: 'axiom:lm-event', id,
                event: { kind: 'error', message }
            }, '*');
        }

        function lmDispatch(entry) {
            const rid = ++lm.seq;
            lm.calls.set(rid, { source: entry.source, id: entry.id });
            lm.provider.postMessage({
                type: 'axiom:lm-invoke', rid, kind: entry.kind, payload: entry.payload
            }, '*');
            entry.rid = rid;
        }

        function lmEnqueue(entry) {
            lm.queued.push(entry);
            if (lm.opening) return;

            lm.opening = true;
            window.AxiomApps.open('lmstudio', openWindow);

            setTimeout(() => {
                if (!lm.opening) return;
                lm.opening = false;
                const waiting = lm.queued.splice(0);
                waiting.forEach(item => lmFail(item.source, item.id,
                    'LM Studio did not come up. Open it from the dock and try again.'));
            }, LM_READY_TIMEOUT);
        }

        function lmFlush() {
            lm.opening = false;
            lm.queued.splice(0).forEach(lmDispatch);
        }

        function lmCancel(source, id) {
            // Not dispatched yet: drop it before it ever reaches the engine.
            const pending = lm.queued.findIndex(e => e.source === source && e.id === id);
            if (pending !== -1) {
                const [entry] = lm.queued.splice(pending, 1);
                lmFail(entry.source, entry.id, 'Cancelled.');
                return;
            }
            for (const [rid, call] of lm.calls) {
                if (call.source !== source || call.id !== id) continue;
                if (lm.provider) lm.provider.postMessage({ type: 'axiom:lm-cancel', rid }, '*');
                return;
            }
        }

        /** The window went away mid-call; nothing is going to answer those. */
        function lmProviderGone() {
            lm.provider = null;
            lm.state = null;
            for (const [, call] of lm.calls) {
                lmFail(call.source, call.id, 'LM Studio was closed while the request was running.');
            }
            lm.calls.clear();
        }

        function handleLmMessage(data, source) {
            if (data.type === 'axiom:lm-ready') {
                lm.provider = source;
                lm.state = data.state || null;
                lmFlush();
                return true;
            }

            if (data.type === 'axiom:lm-state') {
                if (source !== lm.provider) return true;
                lm.state = data.state || null;
                return true;
            }

            if (data.type === 'axiom:lm-event') {
                if (source !== lm.provider) return true;
                const call = lm.calls.get(data.rid);
                if (!call) return true;
                const event = data.event || {};
                if (event.kind === 'done' || event.kind === 'error') lm.calls.delete(data.rid);
                call.source.postMessage({ type: 'axiom:lm-event', id: call.id, event }, '*');
                return true;
            }

            if (data.type === 'axiom:lm-request') {
                const entry = { source, id: data.id, kind: data.kind, payload: data.payload };
                if (lmProviderAlive()) lmDispatch(entry);
                else { lm.provider = null; lmEnqueue(entry); }
                return true;
            }

            if (data.type === 'axiom:lm-cancel') {
                lmCancel(source, data.id);
                return true;
            }

            return false;
        }

        return { handle: handleLmMessage, providerGone: lmProviderGone };
    };
})();
