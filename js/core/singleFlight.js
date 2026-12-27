var singleFlightPromises = {};

function runSingleFlight(key, worker, options) {
    var safeOptions = options || {};
    var safeKey = String(key || 'default');
    // Keys may contain a session owner or page cursor. Log only the operation.
    var label = safeKey.split(':')[0];

    if (singleFlightPromises[safeKey] && safeOptions.force !== true) {
        console.info('[SINGLE_FLIGHT] reused key=' + label);
        return singleFlightPromises[safeKey];
    }

    console.info('[SINGLE_FLIGHT] started key=' + label);
    singleFlightPromises[safeKey] = Promise.resolve()
        .then(worker)
        .then(function(result) {
            console.info('[SINGLE_FLIGHT] completed key=' + label);
            return result;
        })
        .catch(function(error) {
            console.info('[SINGLE_FLIGHT] completed key=' + label + ' status=error');
            throw error;
        })
        .finally(function() {
            delete singleFlightPromises[safeKey];
        });

    return singleFlightPromises[safeKey];
}

function hasSingleFlight(key) {
    return !!singleFlightPromises[String(key || 'default')];
}

export {
    runSingleFlight,
    hasSingleFlight
};
