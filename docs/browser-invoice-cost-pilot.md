# Browser invoice startup cost pilot

## Scope

This describes the browser change built against commit `10185a19`. No Firebase schema, rules, invoice write intents or sync behavior change. The scoped invoice read joins working invoices to their linked order IDs; the startup change only defers the automatic background Orders preload in a tab opened directly at `#/invoices`. It is disabled by `?deferOrderHistory=0`, on desktop, and with the independent live-stream test. Opening Orders or choosing Offline Data → Refresh Offline Data can still download the full dataset. Existing offline data stays on the device. A new device still needs to prepare for offline work while online; the startup change does not certify readiness.

## Verified locally

The admin startup harness with 6,236 synthetic current orders and 200 archived orders returns two linked order documents in both conditions. After the 1.5-second callback, the control additionally returns all 6,436 historical documents; the pilot does not. Explicit Orders navigation in the pilot still returns the 6,436 historical documents and exposes a queued draft. These are read-path fixture counts, not billed Firestore reads.

An Invoices snapshot reopens with its print status from simulated storage. The real IndexedDB-backed queue and sync processor (with fake IndexedDB and the network boundary mocked) keep a draft pending through a simulated reopen and acknowledge one write after simulated reconnection, without loading Orders. Explicit offline refresh still calls Orders, Invoices and the supporting data services. The local build passed. These tests do not verify a real browser's service worker or workstation-specific connectivity.

## Workstation acceptance

1. Use an approved isolated test deployment and synthetic data first. Keep the browser in a separate profile with no production credentials and do not clear staff storage. Test the control and pilot from signed-in Invoices in equally cold profiles. Wait for startup to settle; record returned Firestore documents and transferred bytes, not a fixed "queries" log. Then explicitly use Orders and repeat with normal warm navigation. Measure a normal sign-in too: a workflow that opens Orders first still downloads history.
2. While connected, verify current and archived invoice lookup, print flags and searching saved invoices. Use Offline Data → Refresh Offline Data and verify Offline readiness for the same user on the same device.
3. Disconnect, close and reopen that profile with the direct Invoices URL, check the cached invoice and order, edit and queue one synthetic draft. Reopen again while offline and verify the draft is still present. Reconnect and check that it appears on the test server once and the pending queue clears. Do not use production dummy orders, invoices, returns or print actions.
4. Only after the offline and user workflow checks pass, consider a scoped live rollout. Compare equivalent work periods for gross Firestore reads and transfer separately, excluding the effect of credits. Stop if an invoice disappears, the draft does not sync once, or controls stop showing offline status. Restore eager startup by reopening with `?deferOrderHistory=0#/invoices`; no storage clearing is needed.

## Changed files

- `js/config.js`, `js/main.js`: opt-in browser startup behavior.
- `js/core/invoiceLinkedOrders.js`, `js/services/orderService.js`, `js/services/sessionDataStore.js`: scoped read path from the original invoice patch.
- `tests/invoice-linked-orders.test.mjs`, `tests/live-order-integration.test.mjs`, `tests/startup-offline-pilot.test.mjs`: read, startup and offline regressions.

No Intent definitions were altered; their registered ICF stages remain in place.
