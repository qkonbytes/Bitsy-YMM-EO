/*
 * EMD – write the shopper's active vehicle (YMM) onto the cart so it shows
 * under "Additional details" on the order in Shopify admin.
 *
 * Reads the shared garage in localStorage ('bitsy:garage'), so it works no
 * matter which block (ymm_search, ymm_results, bitsy_*) changed the vehicle.
 * Safe to load more than once.
 */
(function () {
  'use strict';
  if (window.__emdVehicleSync) return;
  window.__emdVehicleSync = true;

  var GARAGE_KEY = 'bitsy:garage';
  var ATTR = 'Vehicle';
  var lastSent = null;
  var timer = null;

  function nm(x) { return x && (typeof x === 'object' ? (x.name || x.id) : x); }

  function activeLabel() {
    try {
      var g = JSON.parse(localStorage.getItem(GARAGE_KEY) || 'null');
      if (!g || !Array.isArray(g.vehicles)) return '';
      var v = g.vehicles.filter(function (x) { return x.id === g.active; })[0];
      if (!v) return '';
      return [nm(v.make), nm(v.model), v.year].filter(Boolean).join(' ');
    } catch (e) { return ''; }
  }

  function push(label) {
    lastSent = label;
    return fetch('/cart/update.js', {
      method: 'POST',
      keepalive: true, // survives the page navigating away right after selection
      headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      body: JSON.stringify({attributes: (function () { var a = {}; a[ATTR] = label; return a; })()})
    }).catch(function () { lastSent = null; });
  }

  // Compare with what the cart already holds, so a fresh cart (after an order,
  // or on a new device session) still gets the vehicle without extra writes.
  function sync() {
    var label = activeLabel();
    if (label === lastSent) return;
    fetch('/cart.js', {headers: {'Accept': 'application/json'}, credentials: 'same-origin'})
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        var current = (cart && cart.attributes && cart.attributes[ATTR]) || '';
        if (current === label) { lastSent = label; return; }
        if (!label && !current) { lastSent = label; return; }
        return push(label);
      })
      .catch(function () { /* offline / cart unavailable – retried on next event */ });
  }

  function soon() { clearTimeout(timer); timer = setTimeout(sync, 150); }

  document.addEventListener('bitsy:vehicle', function () { sync(); });   // fires immediately, before any redirect
  document.addEventListener('bitsy:garage', soon);
  window.addEventListener('storage', function (e) { if (e.key === GARAGE_KEY) soon(); });
  window.addEventListener('pageshow', soon);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) soon(); });
  // Re-assert right before anything goes into the cart or to checkout.
  document.addEventListener('submit', function (e) {
    var a = e.target && e.target.getAttribute && (e.target.getAttribute('action') || '');
    if (/\/cart/.test(a)) { lastSent = null; sync(); }
  }, true);
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[name="checkout"], [href*="/checkout"]');
    if (t) { lastSent = null; sync(); }
  }, true);
  document.addEventListener('cart:refresh', soon);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', soon); else soon();
})();
