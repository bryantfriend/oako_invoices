import { onSnapshot } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// Project-wide quota failures affect all collection listeners in this tab.
// Let cached callers fall back immediately instead of draining the read queue.
let retryAfter = 0;
let delayMs = 30000;
let pendingProbe = null;

function quotaError() {
    return Object.assign(new Error('Cloud read quota exceeded. Retry after the cooldown.'), {
        code: 'resource-exhausted', retryAfterMs: Math.max(0, retryAfter - Date.now())
    });
}

// One-shot SDK reads do not expose cancellation. A temporary listener lets us
// stop its network work when our deadline expires instead of leaving it queued.
export function readServerSnapshot(reference, timeoutMs, createTimeoutError) {
    if (Date.now() < retryAfter) return Promise.reject(quotaError());
    if (pendingProbe) {
        return pendingProbe.then(() => readServerSnapshot(reference, timeoutMs, createTimeoutError));
    }
    const probe = retryAfter !== 0;
    let release;
    if (probe) pendingProbe = new Promise(resolve => { release = resolve; });
    return new Promise(function(resolve, reject) {
        var unsubscribe = null;
        var settled = false;
        var timer = setTimeout(function() {
            finish(createTimeoutError());
        }, timeoutMs);

        function finish(error, snapshot) {
            if (settled) {
                return;
            }
            settled = true;
            if (probe) {
                pendingProbe = null;
                release();
            }
            if (error && /^(?:firestore\/)?resource-exhausted$|^429$/.test(String(error.code))) {
                if (Date.now() >= retryAfter) {
                    retryAfter = Date.now() + delayMs;
                    delayMs = Math.min(300000, delayMs * 2);
                }
            } else if (probe && !error) {
                retryAfter = 0;
                delayMs = 30000;
            }
            clearTimeout(timer);
            if (unsubscribe) {
                unsubscribe();
            }
            if (error) {
                reject(error);
            } else {
                resolve(snapshot);
            }
        }

        try {
            unsubscribe = onSnapshot(reference, { includeMetadataChanges: true }, function(snapshot) {
                // Empty memory-cache results are not proof that cloud data is empty.
                if (snapshot.metadata && snapshot.metadata.fromCache === false) {
                    finish(null, snapshot);
                }
            }, function(error) {
                finish(error);
            });
            if (settled && unsubscribe) {
                unsubscribe();
            }
        } catch (error) {
            finish(error);
        }
    });
}
