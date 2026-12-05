import { ROUTES } from '../core/constants.js';
import { isWorkingOrdersPilot, WORKING_ORDERS_RECENT_LIMIT } from '../core/workingOrders.js';
import { getMillis } from '../core/orderRecordHelpers.js';
import { formatCurrency, formatDate } from '../core/formatters.js';
import { loadWorkingOrders } from '../services/workingOrdersService.js';
import { router } from '../router.js';

var WORKING_ORDERS_PAGE_SIZE = 100;

function element(name, text, cssClass) {
    var node = document.createElement(name);
    if (text) node.textContent = text;
    if (cssClass) node.className = cssClass;
    return node;
}

function button(text, handler) {
    var control = element('button', text, 'btn btn-secondary btn-sm');
    control.type = 'button';
    control.addEventListener('click', handler);
    return control;
}

function navigateToOrder(row) {
    return router.navigate(ROUTES.ORDER_DETAIL.replace(':id', row.id));
}

function formatOrderDate(row) {
    var value = getMillis(row.orderDate) || getMillis(row.createdAt);
    return value ? formatDate(new Date(value)) : 'No date';
}

function orderRow(row) {
    var line = element('tr');
    var cell = element('td');
    if (/^[A-Za-z0-9_-]+$/.test(row.id)) {
        cell.append(button(row.customerName || 'View order', function openOrder() {
            return navigateToOrder(row);
        }));
    } else {
        cell.textContent = (row.customerName || row.id) + ' · open in full Orders';
    }
    var status = String(row.status || 'draft').replace(/_/g, ' ');
    var pending = row.syncStatus === 'pending' || row.offlineCreated === true || row.syncState === 'offline_created';
    if (pending) status += ' · queued locally';
    line.append(cell, element('td', formatOrderDate(row)), element('td', status), element('td', formatCurrency(row.totalAmount)));
    return line;
}

async function openFullOrders() {
    var url = new URL(window.location.href);
    url.searchParams.delete('workingOrders');
    // Leave the pilot in this tab only. The usual dashboard, history and
    // complete analytics load only after this explicit choice.
    window.history.replaceState(window.history.state, '', url);
    await router.handleLocationChange();
}

export async function renderWorkingOrders(container, routeIsCurrent) {
    var recentLimit = WORKING_ORDERS_RECENT_LIMIT;
    var card = element('section', '', 'card working-orders-pilot');
    var heading = element('h1', 'Orders · working list');
    var intro = element('p', 'Browser pilot: up to ' + recentLimit
        + ' recent orders plus unfinished orders, including older unpaid orders. Open the full dashboard for archive, reports, stock, or bulk actions.');
    var actions = element('div', '', 'orders-table-tools');
    var status = element('p');
    status.setAttribute('role', 'status');
    var refresh = button('Refresh working list', function refreshList() { return load(true); });
    var nextOrder = button('New order', function newOrder() { return router.navigate(ROUTES.CREATE_ORDER); });
    var fullOrders = button('Open full Orders & archive', openFullOrders);
    actions.append(refresh, nextOrder, fullOrders);

    var label = element('label', 'Search this working list ');
    var search = element('input', '', 'input');
    search.type = 'search';
    search.placeholder = 'Customer or order ID';
    label.append(search);
    var table = element('table');
    table.style.width = '100%';
    var headers = element('thead');
    var header = element('tr');
    ['Customer / order', 'Date', 'Saved status', 'Order amount'].forEach(function addHeading(title) {
        var cell = element('th', title);
        cell.scope = 'col';
        header.append(cell);
    });
    headers.append(header);
    var body = element('tbody');
    table.append(headers, body);

    var results = element('p');
    var rows = [];
    var visibleLimit = WORKING_ORDERS_PAGE_SIZE;
    var more = button('Show more from this list', function showMore() {
        visibleLimit += WORKING_ORDERS_PAGE_SIZE;
        renderRows();
    });
    more.hidden = true;
    function renderRows() {
        var term = search.value.trim().toLowerCase();
        var matches = rows.filter(function match(row) {
            return !term || String(row.customerName || '').toLowerCase().includes(term)
                || row.id.toLowerCase().includes(term);
        });
        var visible = matches.slice(0, visibleLimit);
        body.replaceChildren();
        visible.forEach(function appendRow(row) { body.append(orderRow(row)); });
        results.textContent = visible.length + ' of ' + matches.length
            + ' matching orders in this list. Return details are on the order and invoice.';
        more.hidden = visible.length >= matches.length;
    }
    search.addEventListener('input', function searchRows() {
        visibleLimit = WORKING_ORDERS_PAGE_SIZE;
        renderRows();
    });

    card.append(heading, intro, actions, status, label, results, table, more);
    container.replaceChildren(card);

    async function load(forceRefresh) {
        refresh.disabled = true;
        status.textContent = 'Loading the working list…';
        try {
            var result = await loadWorkingOrders({ forceRefresh: forceRefresh });
            if (!routeIsCurrent() || !isWorkingOrdersPilot(window)) return;
            rows = result.rows;
            var message = result.source === 'server' ? 'Working list refreshed.' : 'Showing data saved on this device.';
            if (result.source === 'device-queue-only') {
                message = 'No working list saved here; only locally queued orders are shown. Reconnect to load more.';
            }
            if (result.refreshFailed) message += ' Server refresh did not finish.';
            if (result.coverage !== 'matched') {
                message += ' Some older records may be missing. Open full Orders if you need a record you cannot find.';
            }
            status.textContent = message;
        } catch (error) {
            if (!routeIsCurrent() || !isWorkingOrdersPilot(window)) return;
            rows = [];
            status.textContent = 'Could not load the working list. Retry or open full Orders.';
        } finally {
            refresh.disabled = false;
        }
        if (routeIsCurrent() && isWorkingOrdersPilot(window)) renderRows();
    }

    await load(false);
}
