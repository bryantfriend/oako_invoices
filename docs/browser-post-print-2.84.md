# Browser invoice printing: stay on the invoice

After the person's paper confirmation, invoice details now keeps the current invoice in view and offers **New order** and **View order**. Those explicit actions use the existing editor and linked-order detail route, not the Orders dashboard. No actions appear before a successful status update; if navigation has changed while the write completes, the old view is not rendered over the new one. The confirmation strip does not print. Native desktop navigation and the separate **Save & print invoice** editor flow do not change.

A print from a fresh browser session updates the individual order/invoice without creating a fake one-row Orders history cache. The offline queue still captures individual edits. Previously opened complete Orders data is updated in place.

The existing MarkInvoicePrintedIntent and all six stages are preserved. The browser still confirms paper before changing invoice/order status, and the existing offline queue is unchanged. There are no schema, security rules or billing changes. This removes one automatic route to the history read; it does not change how much the actual Orders dashboard loads.

Tests exercise real handler code with synthetic fixture data: success, failure, late navigation, explicit destinations, and invalid reference handling. After the update, use the normal browser invoice-detail portrait or two-up print flow; only confirm printed paper once, and check the current invoice stays visible. The two actions should open the new editor or the corresponding order. If a staff workstation explicitly needs the full dataset offline, use Offline Data to refresh before disconnecting.

Changed source: `js/views/invoiceView.js`, `js/core/i18n.js`, `js/controllers/invoiceController.js`, `js/services/sessionDataStore.js`. Tests: `tests/invoice-post-print-navigation.test.mjs`. Build/version: `scripts/build.cjs`, `index.html`, `js/config.js`, `js/service-worker/source-sw.js`, `deployment-version.json`, `sw.js`.
