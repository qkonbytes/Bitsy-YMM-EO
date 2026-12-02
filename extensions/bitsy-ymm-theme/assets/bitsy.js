/* Bitsy Auto storefront – vehicle search, My Garage, results and collection filtering.
 * EMD Racing Edition: fitment data comes directly from Supabase (no App Proxy).
 * Make / Model / Year only (no Engine/KType level).
 * Product cards load from Shopify AJAX API (/products/<handle>.js). */
(function () {
  'use strict';
  if (window.BitsyAuto) return;

  var GARAGE_KEY = 'bitsy:garage';
  var LEVELS = ['make', 'model', 'year'];

  /* ---------- config ---------- */
  var config = (function () {
    // Every Bitsy block prints a config script; the nav bar embed's adds the garage texts. Merge them.
    var c = {};
    Array.prototype.forEach.call(document.querySelectorAll('script[data-bitsy-config]'), function (el) {
      try {
        var part = JSON.parse(el.textContent);
        Object.keys(part).forEach(function (k) { if (part[k] !== null && part[k] !== undefined && part[k] !== '') c[k] = part[k]; });
      } catch (e) { /* ignore a broken block */ }
    });
    var s = c.settings || {};
    c.settings = {
      results: Object.assign({pageHandle: 'ymm-results', perPage: 24, outOfStockLast: true,
        filters: {price: true, inStock: true, productType: true, brand: true}}, s.results || {}),
      garage: Object.assign({enabled: true, maxVehicles: 5}, s.garage || {})
    };
    c.root = (c.root || '/').replace(/\/$/, '');
    c.resultsUrl = c.root + '/pages/' + c.settings.results.pageHandle;
    c.cartAdd = c.cartAdd || '/cart/add.js';
    c.cartUrl = c.cartUrl || '/cart';
    // Supabase direct access — set in bitsy-config.liquid
    c.supabaseUrl = c.supabaseUrl || '';
    c.supabaseKey = c.supabaseKey || '';
    return c;
  })();

  /* ---------- helpers ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) { if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); }
  function qs(o) { return Object.keys(o).filter(function (k) { return o[k] !== '' && o[k] != null; }).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); }
  function fire(name, detail) { document.dispatchEvent(new CustomEvent(name, {detail: detail})); }

  var ICON_GARAGE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M7 21v-6h10v6"/><path d="M7 18h10"/></svg>';
  var ICON_CLOSE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var ICON_TRASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';
  var ICON_CHECK = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

  /* ---------- Supabase REST API (replaces App Proxy) ---------- */
  function supabase(path, params) {
    if (!config.supabaseUrl || !config.supabaseKey) {
      return Promise.reject(new Error('Supabase is not configured. Contact support.'));
    }
    var url = config.supabaseUrl + '/rest/v1/' + path + (params ? '?' + qs(params) : '');
    return fetch(url, {
      headers: {
        'Accept': 'application/json',
        'apikey': config.supabaseKey,
        'Authorization': 'Bearer ' + config.supabaseKey
      },
      cache: 'no-store'
    })
      .catch(function () { throw new Error('Vehicle search is unavailable right now. Please try again.'); })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (json) {
          if (!res.ok) throw new Error((json && json.message) || 'Something went wrong.');
          return json;
        });
      });
  }

  /* ---------- Garage (shopper's own vehicles, this browser only) ---------- */
  var garage = {
    read: function () {
      try {
        var g = JSON.parse(localStorage.getItem(GARAGE_KEY) || 'null');
        if (g && Array.isArray(g.vehicles)) return g;
      } catch (e) { /* storage blocked */ }
      return {v: 1, vehicles: [], active: null};
    },
    write: function (g) {
      try { localStorage.setItem(GARAGE_KEY, JSON.stringify(g)); } catch (e) { /* ignore */ }
      fire('bitsy:garage', g);
    },
    list: function () { return this.read().vehicles; },
    active: function () {
      var g = this.read();
      return g.vehicles.filter(function (v) { return v.id === g.active; })[0] || null;
    },
    max: function () { return Math.max(1, Math.min(5, Number(config.settings.garage.maxVehicles) || 5)); },
    enabled: function () { return config.settings.garage.enabled !== false; },
    add: function (vehicle) {
      var g = this.read();
      // Build a stable string ID from make|model|year (no ktype in EMD)
      vehicle.id = vehicle.id || [
        (vehicle.make && (vehicle.make.id || vehicle.make.name)) || '',
        (vehicle.model && (vehicle.model.id || vehicle.model.name)) || '',
        String(vehicle.year || '')
      ].join('|');
      g.vehicles = g.vehicles.filter(function (v) { return v.id !== vehicle.id; });
      g.vehicles.unshift(vehicle);
      if (!this.enabled()) g.vehicles = [vehicle];
      g.vehicles = g.vehicles.slice(0, this.enabled() ? this.max() : 1);
      g.active = vehicle.id;
      this.write(g);
      fire('bitsy:vehicle', vehicle);
      return vehicle;
    },
    select: function (id) {
      var g = this.read(); g.active = id; this.write(g); fire('bitsy:vehicle', this.active());
    },
    remove: function (id) {
      var g = this.read();
      g.vehicles = g.vehicles.filter(function (v) { return v.id !== id; });
      if (g.active === id) g.active = g.vehicles[0] ? g.vehicles[0].id : null;
      this.write(g); fire('bitsy:vehicle', this.active());
    },
    clearActive: function () { var g = this.read(); g.active = null; this.write(g); fire('bitsy:vehicle', null); }
  };
  function vehicleTitle(v) { return [v.make && v.make.name, v.model && v.model.name].filter(Boolean).join(' ') + (v.year ? ' · ' + v.year : ''); }
  function vehicleFull(v) { return vehicleTitle(v); }

  /* Wording from the Bitsy Auto design embed (labels, placeholders, garage texts). */
  function applyTexts(root) {
    var t = config.texts;
    if (!t) return;
    LEVELS.forEach(function (l) {
      $$('select[data-level="' + l + '"]', root).forEach(function (sel) {
        var label = sel.closest('label');
        var span = label && $('.bitsy__label', label);
        if (span && t.labels && t.labels[l]) span.textContent = t.labels[l];
        var ph = t.placeholders && t.placeholders[l];
        if (ph) {
          sel.setAttribute('data-ph', ph);
          if (sel.options[0] && sel.options[0].value === '') sel.options[0].textContent = ph;
        }
      });
    });
    if (t.garageLabel) {
      $$('[data-garage-label]', root).forEach(function (el) { el.textContent = t.garageLabel; });
      $$('[data-garage-open][aria-label]', root).forEach(function (el) { el.setAttribute('aria-label', t.garageLabel); });
    }
  }

  /* ---------- Vehicle form: Make → Model → Year ---------- */
  function VehicleForm(form) {
    applyTexts(form);
    this.form = form;
    this.selects = {};
    var self = this;
    LEVELS.forEach(function (l) { self.selects[l] = $('select[data-level="' + l + '"]', form); });
    this.msg = $('[data-msg]', form);
    this.loaded = {};
    this.autoAdvance = form.getAttribute('data-auto-advance') !== 'false';
    form.__bitsy = this;
    this.bind();
    if (form.getAttribute('data-prefill') !== 'false') this.prefill(garage.active());
  }
  VehicleForm.prototype.placeholder = function (level) {
    var s = this.selects[level];
    return (s && s.getAttribute('data-ph')) || 'Select ' + level;
  };
  VehicleForm.prototype.setOptions = function (level, items, selected) {
    var s = this.selects[level];
    if (!s) return;
    s.innerHTML = '';
    s.appendChild(h('option', {value: '', text: this.placeholder(level)}));
    items.forEach(function (it) { s.appendChild(h('option', {value: it.value, text: it.text, selected: String(it.value) === String(selected)})); });
    s.disabled = false;
  };
  VehicleForm.prototype.reset = function (fromLevel) {
    var i = LEVELS.indexOf(fromLevel), self = this;
    LEVELS.slice(i).forEach(function (l) {
      var s = self.selects[l];
      if (!s) return;
      s.innerHTML = '';
      s.appendChild(h('option', {value: '', text: self.placeholder(l)}));
      s.disabled = true;
      self.loaded[l] = false;
    });
  };
  VehicleForm.prototype.say = function (text, kind) {
    if (!this.msg) return;
    this.msg.textContent = text || '';
    this.msg.hidden = !text;
    this.msg.className = 'bitsy-msg' + (kind ? ' bitsy-msg--' + kind : '');
  };
  VehicleForm.prototype.loading = function (level) {
    var s = this.selects[level];
    if (!s) return;
    s.innerHTML = '';
    s.appendChild(h('option', {value: '', text: (this.form.getAttribute('data-loading') || 'Loading…')}));
    s.disabled = true;
  };
  VehicleForm.prototype.values = function () {
    var v = {}, self = this;
    LEVELS.forEach(function (l) { v[l] = self.selects[l] ? self.selects[l].value : ''; });
    return v;
  };
  /* Load dropdown options from Supabase views */
  VehicleForm.prototype.load = function (level) {
    var self = this, v = this.values(), req;
    if (level === 'make') {
      req = supabase('distinct_makes', {'select': 'make', 'order': 'make.asc'}).then(function (rows) {
        return (rows || []).map(function (r) { return {id: r.make, name: r.make}; });
      });
    } else if (level === 'model') {
      req = supabase('distinct_models', {'select': 'model', 'make': 'eq.' + v.make, 'order': 'model.asc'}).then(function (rows) {
        return (rows || []).map(function (r) { return {id: r.model, name: r.model}; });
      });
    } else if (level === 'year') {
      req = supabase('distinct_years', {'select': 'year', 'make': 'eq.' + v.make, 'model': 'eq.' + v.model, 'order': 'year.desc'}).then(function (rows) {
        return (rows || []).map(function (r) { return {id: r.year, name: String(r.year)}; });
      });
    } else {
      return Promise.resolve([]);
    }
    var keep = this.selects[level] ? this.selects[level].value : '';
    this.loading(level);
    this.say('');
    return req.then(function (items) {
      var opts = items.map(function (it) { return {value: it.id, text: it.name}; });
      self.setOptions(level, opts, keep);
      self.loaded[level] = true;
      return opts;
    }).catch(function (e) {
      self.setOptions(level, [], '');
      self.say(e.message, 'error');
    });
  };
  VehicleForm.prototype.ensureMakes = function () {
    if (!this.loaded.make && !this.loadingMakes) {
      var self = this;
      this.loadingMakes = this.load('make').then(function () { self.loadingMakes = null; });
    }
  };
  VehicleForm.prototype.prefill = function (v) {
    if (!v) return;
    var self = this;
    // Shows the saved vehicle without any lookup; the full lists load if the shopper changes it.
    [['make', v.make && v.make.id, v.make && v.make.name],
     ['model', v.model && v.model.id, v.model && v.model.name],
     ['year', v.year, String(v.year)]].forEach(function (p) {
      if (self.selects[p[0]] && p[1] != null) self.setOptions(p[0], [{value: p[1], text: p[2]}], p[1]);
    });
  };
  VehicleForm.prototype.bind = function () {
    var self = this, form = this.form;
    if (this.selects.make) {
      // Load makes only when the shopper reaches for the dropdown, so idle page views cost no API calls.
      ['pointerenter', 'focus', 'pointerdown', 'touchstart'].forEach(function (ev) {
        self.selects.make.addEventListener(ev, function () { self.ensureMakes(); }, {passive: true});
      });
    }
    LEVELS.forEach(function (level, i) {
      var s = self.selects[level];
      if (!s) return;
      s.addEventListener('change', function () {
        self.say('');
        var next = LEVELS[i + 1];
        if (!next) return;
        self.reset(next);
        if (s.value) self.load(next).then(function () { if (self.autoAdvance && self.selects[next]) self.selects[next].focus(); });
      });
      // A prefilled select only holds the saved value: load the full list when it's opened.
      if (level !== 'make') s.addEventListener('pointerdown', function () {
        if (!self.loaded[level] && !s.disabled && self.prereqs(level)) self.load(level);
      });
    });
    form.addEventListener('submit', function (e) { e.preventDefault(); self.submit(); });
    $$('[data-garage-open]', form).forEach(function (b) { b.addEventListener('click', function () { modal.open(b); }); });
  };
  VehicleForm.prototype.prereqs = function (level) {
    var v = this.values(), i = LEVELS.indexOf(level);
    return LEVELS.slice(0, i).every(function (l) { return v[l]; });
  };
  VehicleForm.prototype.submit = function () {
    var self = this, form = this.form;
    var v = this.values();
    // EMD: require make, model AND year (no engine)
    if (!v.year) {
      this.say(form.getAttribute('data-incomplete') || 'Choose Make, Model and Year.', 'error');
      return;
    }
    var opt = function (l) { var s = self.selects[l]; return s && s.options[s.selectedIndex] ? s.options[s.selectedIndex].text : ''; };
    this.done({
      make:  {id: v.make,  name: opt('make')},
      model: {id: v.model, name: opt('model')},
      year:  Number(v.year) || v.year
    });
  };
  VehicleForm.prototype.done = function (vehicle) {
    garage.add(vehicle);
    var after = this.form.getAttribute('data-after');
    if (after === 'stay') { this.say((this.form.getAttribute('data-saved') || 'Saved to My Garage.'), 'ok'); fire('bitsy:form-done', vehicle); return; }
    // On a collection page with the collection bar, filter that collection instead of leaving it.
    if (after !== 'results' && document.querySelector('[data-bitsy-results][data-mode="collection"]')) return;
    // Navigate to results page with make / model / year params
    var make  = vehicle.make  && (vehicle.make.id  || vehicle.make.name)  || '';
    var model = vehicle.model && (vehicle.model.id || vehicle.model.name) || '';
    window.location.href = config.resultsUrl + '?' + qs({make: make, model: model, year: vehicle.year});
  };

  /* ---------- My Garage popup ---------- */
  var modal = {
    el: null, host: null, mode: 'list',
    text: function (k, d) { var t = config.garageText || {}; return t[k] || d; },
    open: function (trigger) {
      this.trigger = trigger;
      this.host = document.querySelector('[data-bitsy-modal-host]') || (trigger && trigger.closest('.bitsy')) || document.body;
      this.mode = garage.list().length ? 'list' : 'add';
      this.render();
      document.addEventListener('keydown', this.onKey);
    },
    close: function () {
      if (this.el) this.el.remove();
      this.el = null;
      document.removeEventListener('keydown', modal.onKey);
      if (this.trigger) this.trigger.focus();
    },
    onKey: function (e) { if (e.key === 'Escape') modal.close(); },
    render: function () {
      var self = this, list = garage.list(), active = garage.active(), max = garage.max();
      if (this.el) this.el.remove();
      var items = list.map(function (v) {
        var isActive = active && active.id === v.id;
        return h('li', {class: 'bitsy-car' + (isActive ? ' bitsy-car--active' : '')}, [
          h('button', {type: 'button', class: 'bitsy-car__pick', 'aria-label': 'Select ' + vehicleFull(v), onclick: function () { garage.select(v.id); self.render(); }}, [
            h('span', {class: 'bitsy-car__title', text: vehicleTitle(v)})
          ]),
          isActive ? h('span', {class: 'bitsy-car__tag', text: self.text('selected', 'Selected')}) : null,
          h('button', {type: 'button', class: 'bitsy-car__remove', 'aria-label': 'Remove ' + vehicleFull(v), html: ICON_TRASH, onclick: function () { garage.remove(v.id); self.render(); }})
        ]);
      });
      var body = h('div', {class: 'bitsy-modal__body'});
      if (this.mode === 'add' && garage.enabled()) {
        var formHost = h('div');
        body.appendChild(formHost);
        formHost.innerHTML = buildFormHtml({after: 'stay', layout: 'grid'});
        var f = new VehicleForm($('form', formHost));
        document.addEventListener('bitsy:form-done', function onDone() { document.removeEventListener('bitsy:form-done', onDone); self.mode = 'list'; self.render(); });
        body.appendChild(h('button', {type: 'button', class: 'bitsy-btn bitsy-btn--secondary', text: this.text('cancel', 'Cancel'), onclick: function () { self.mode = 'list'; self.render(); }}));
        setTimeout(function () { f.ensureMakes(); }, 0);
      } else if (garage.enabled()) {
        var full = list.length >= max;
        body.appendChild(h('button', {type: 'button', class: 'bitsy-btn bitsy-btn--secondary', disabled: full,
          text: full ? this.text('full', 'Garage full: remove a vehicle to add one') : this.text('add', '+ Add a vehicle'),
          onclick: function () { self.mode = 'add'; self.render(); }}));
      }
      if (active) {
        var make  = active.make  && (active.make.id  || active.make.name)  || '';
        var model = active.model && (active.model.id || active.model.name) || '';
        body.appendChild(h('a', {class: 'bitsy-btn', href: config.resultsUrl + '?' + qs({make: make, model: model, year: active.year}), text: this.text('shop', 'Shop parts for selected vehicle')}));
      }
      var titleId = 'bitsy-garage-title';
      this.el = h('div', {class: 'bitsy-modal', onclick: function (e) { if (e.target === self.el) self.close(); }}, [
        h('div', {class: 'bitsy-modal__dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId}, [
          h('div', {class: 'bitsy-modal__head'}, [
            h('div', {style: 'display:flex;align-items:center;gap:10px'}, [
              h('h2', {id: titleId, class: 'bitsy-modal__title', text: this.text('title', 'My Garage')}),
              h('span', {class: 'bitsy-car__meta', text: list.length + ' / ' + max})
            ]),
            h('button', {type: 'button', class: 'bitsy-modal__close', 'aria-label': 'Close', html: ICON_CLOSE, onclick: function () { self.close(); }})
          ]),
          list.length ? h('ul', {class: 'bitsy-modal__list'}, items) : h('p', {class: 'bitsy-modal__empty', text: this.text('empty', 'No vehicles saved yet. Add one to see only the parts that fit.')}),
          body
        ])
      ]);
      this.host.appendChild(this.el);
      var focusable = $('select, input, button', this.el.querySelector('.bitsy-modal__body')) || $('.bitsy-modal__close', this.el);
      if (focusable) focusable.focus();
    }
  };

  /* Markup for a vehicle form created in script (inside the garage popup). */
  function buildFormHtml(o) {
    var tx = config.texts || {};
    var ph = tx.placeholders || {}, lb = tx.labels || {};
    var field = function (l, label) {
      label = lb[l] || label;
      return '<label class="bitsy-field bitsy-field--' + l + '"><span class="bitsy__label">' + esc(label) + '</span>' +
        '<select class="bitsy-select" data-level="' + l + '" data-ph="' + esc(ph[l] || 'Select ' + l) + '"' + (l === 'make' ? '' : ' disabled') + '>' +
        '<option value="">' + esc(ph[l] || 'Select ' + l) + '</option></select></label>';
    };
    return '<form class="bitsy-ymm bitsy-ymm--' + o.layout + '" data-bitsy-ymm data-mode="ymm" data-after="' + o.after + '" data-prefill="false" novalidate>' +
      '<div class="bitsy-ymm__fields" data-ymm-fields>' + field('make', 'Make') + field('model', 'Model') + field('year', 'Year') + '</div>' +
      '<div class="bitsy-ymm__actions"><button type="submit" class="bitsy-btn bitsy-btn--full" data-submit>' + esc(modal.text('save', 'Save to garage')) + '</button></div>' +
      '<p class="bitsy-msg" data-msg role="status" hidden></p></form>';
  }

  /* ---------- Money formatting ---------- */
  function money(amount) {
    var n = Number(amount || 0), fmt = config.moneyFormat || '{{amount}}';
    var withDelims = function (num, dec, thou, decSep) {
      var parts = num.toFixed(dec).split('.');
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, thou);
      return parts.join(decSep);
    };
    var val = fmt.replace(/\{\{\s*(\w+)\s*\}\}/, function (_, k) {
      if (k === 'amount_no_decimals') return withDelims(n, 0, ',', '.');
      if (k === 'amount_with_comma_separator') return withDelims(n, 2, '.', ',');
      if (k === 'amount_no_decimals_with_comma_separator') return withDelims(n, 0, '.', ',');
      if (k === 'amount_with_space_separator') return withDelims(n, 2, ' ', ',');
      if (k === 'amount_with_apostrophe_separator') return withDelims(n, 2, "'", '.');
      return withDelims(n, 2, ',', '.');
    });
    var tmp = document.createElement('div'); tmp.innerHTML = val; return tmp.textContent;
  }

  /* ---------- Results grid (results page and filtered collections) ---------- */
  function Results(root) {
    this.root = root;
    var d = root.dataset, cards = config.cards || {}, ct = cards.t || {};
    this.mode = d.mode || 'page';
    this.opts = {
      cols: Number(d.cols) || 4, colsM: Number(d.colsM) || 2, perPage: Number(d.perPage) || Number(config.settings.results.perPage) || 24,
      allowCols: d.allowCols !== 'false', allowPerPage: d.allowPerPage !== 'false', pagination: d.pagination || 'numbers',
      showSort: d.showSort !== 'false', sort: d.defaultSort || 'stock', drawer: d.filtersLayout === 'drawer', counts: d.filterCounts !== 'false',
      brand: cards.brand !== false, sku: cards.sku !== false, stock: cards.stock !== false, fit: cards.fit !== false,
      atc: cards.atc !== false, hover: cards.hover !== false, afterAdd: cards.afterAdd || 'stay',
      t: {fit: ct.fit || 'Fits your vehicle', atc: ct.atc || 'Add to cart', added: ct.added || 'Added to cart', sold: ct.sold || 'Out of stock',
        inStock: ct.inStock || 'In stock', sku: ct.sku || 'SKU', count: d.tCount || '{count} parts fit', clear: d.tClear || 'Clear all', filters: d.tFilters || 'Filters',
        more: d.tMore || 'Load more', choose: d.tChoose || 'Choose your vehicle above to see the parts that fit.'}
    };
    var f = config.settings.results.filters || {};
    this.filterOn = {price: f.price !== false && d.fPrice !== 'false', inStock: f.inStock !== false && d.fStock !== 'false',
      productType: f.productType !== false && d.fType !== 'false', brand: f.brand !== false && d.fBrand !== 'false'};
    this.state = {cols: this.opts.cols, perPage: this.opts.perPage, page: 1, sort: this.opts.sort, inStock: false, types: {}, brands: {}, min: '', max: ''};
    this.items = [];
    this.out = $('[data-results-out]', root) || root;
    this.countEl = $('[data-results-count]', root);
  }

  /* Fetch a single Shopify product by handle using AJAX API */
  function loadProductByHandle(handle) {
    return fetch('/products/' + handle + '.js', {headers: {Accept: 'application/json'}, cache: 'no-store'})
      .then(function (r) { if (!r.ok) return null; return r.json(); })
      .catch(function () { return null; });
  }

  /* EMD Results.load: calls Supabase RPC get_fitment_products + get_universal_products */
  Results.prototype.load = function (params) {
    var self = this;
    var make  = params.make  || '';
    var model = params.model || '';
    var year  = params.year  || '';
    this.out.innerHTML = '<div class="bitsy-loading" role="status">' + esc(this.root.getAttribute('data-t-loading') || 'Finding parts that fit…') + '</div>';
    // Call the two RPCs in parallel
    var fitmentReq = supabase('rpc/get_fitment_products', {
      p_make: make, p_model: model, p_year: year
    });
    var universalReq = supabase('rpc/get_universal_products', {});
    return Promise.all([fitmentReq, universalReq]).then(function (results) {
      var fitRows     = results[0] || [];
      var univRows    = results[1] || [];
      // Collect unique handles, fitment first, then universal
      var seen = {}, handles = [];
      fitRows.forEach(function (r) { if (r.handle && !seen[r.handle]) { seen[r.handle] = 1; handles.push(r.handle); } });
      univRows.forEach(function (r) { if (r.handle && !seen[r.handle]) { seen[r.handle] = 1; handles.push(r.handle); } });
      if (!handles.length) return [];
      // Load up to 100 products in parallel (batch into chunks to be safe)
      var chunks = [], chunk = 20;
      for (var i = 0; i < handles.length; i += chunk) chunks.push(handles.slice(i, i + chunk));
      return Promise.all(chunks.map(function (batch) {
        return Promise.all(batch.map(loadProductByHandle));
      })).then(function (groups) {
        var products = [];
        groups.forEach(function (g) { g.forEach(function (p) { if (p) products.push(p); }); });
        return products;
      });
    }).then(function (products) {
      var list = products.map(function (p, i) {
        // Use the first available variant
        var v = (p.variants || []).filter(function (vr) { return vr.available; })[0] || (p.variants || [])[0] || {};
        return {
          order: i,
          product: p,
          variant: v,
          price: Number(v.price) / 100 || 0,  // AJAX API returns price in cents
          available: !!(p.available),
          vendor: p.vendor || '',
          type: p.product_type || '',
          title: p.title || ''
        };
      });
      self.items = list;
      self.state.page = 1;
      self.render();
    }).catch(function (e) {
      self.out.innerHTML = '';
      self.out.appendChild(h('div', {class: 'bitsy-empty bitsy-msg--error', role: 'alert', text: e.message || 'Failed to load results.'}));
    });
  };
  Results.prototype.filtered = function () {
    var s = this.state, f = this.filterOn;
    var types = Object.keys(s.types).filter(function (k) { return s.types[k]; });
    var brands = Object.keys(s.brands).filter(function (k) { return s.brands[k]; });
    var min = s.min === '' ? -Infinity : Number(s.min), max = s.max === '' ? Infinity : Number(s.max);
    var list = this.items.filter(function (it) {
      if (f.inStock && s.inStock && !it.available) return false;
      if (f.productType && types.length && types.indexOf(it.type) < 0) return false;
      if (f.brand && brands.length && brands.indexOf(it.vendor) < 0) return false;
      if (f.price && (it.price < min || it.price > max)) return false;
      return true;
    });
    var cmp = {
      best: function (a, b) { return a.order - b.order; },
      stock: function (a, b) { return (b.available - a.available) || (a.order - b.order); },
      'price-asc': function (a, b) { return a.price - b.price; },
      'price-desc': function (a, b) { return b.price - a.price; },
      'title-asc': function (a, b) { return a.title.localeCompare(b.title); },
      'brand-asc': function (a, b) { return a.vendor.localeCompare(b.vendor) || a.title.localeCompare(b.title); }
    }[s.sort] || function (a, b) { return a.order - b.order; };
    list.sort(cmp);
    if (config.settings.results.outOfStockLast !== false) {
      list = list.filter(function (i) { return i.available; }).concat(list.filter(function (i) { return !i.available; }));
    }
    return list;
  };
  Results.prototype.facet = function (key) {
    var counts = {};
    this.items.forEach(function (it) { if (it[key]) counts[it[key]] = (counts[it[key]] || 0) + 1; });
    return Object.keys(counts).sort().map(function (k) { return {value: k, count: counts[k]}; });
  };
  Results.prototype.render = function () {
    var self = this, s = this.state, o = this.opts, t = o.t;
    var list = this.filtered();
    var pages = Math.max(1, Math.ceil(list.length / s.perPage));
    if (s.page > pages) s.page = pages;
    var shown = o.pagination === 'numbers' ? list.slice((s.page - 1) * s.perPage, s.page * s.perPage) : list.slice(0, s.page * s.perPage);
    if (this.countEl) this.countEl.textContent = t.count.replace('{count}', String(this.items.length)).replace('{total}', String(this.items.length));
    this.out.innerHTML = '';
    if (!this.items.length) {
      var tpl = $('template[data-empty]', this.root);
      var empty = h('div', {class: 'bitsy-empty'});
      if (tpl) empty.appendChild(tpl.content.cloneNode(true)); else empty.textContent = 'No parts found for this vehicle.';
      this.out.appendChild(empty);
      return;
    }
    var layout = h('div', {class: 'bitsy-results__layout'});
    var anyFilter = this.filterOn.price || this.filterOn.inStock || this.filterOn.productType || this.filterOn.brand;
    if (anyFilter) layout.appendChild(this.renderFilters());
    var main = h('div', {class: 'bitsy-results__main'});
    main.appendChild(this.renderToolbar(anyFilter));
    var grid = h('div', {class: 'bitsy-grid', style: '--b-cols:' + s.cols + ';--b-cols-m:' + o.colsM});
    shown.forEach(function (it) { grid.appendChild(self.card(it)); });
    if (!shown.length) grid.appendChild(h('div', {class: 'bitsy-empty', style: 'grid-column:1/-1', text: 'No parts match these filters.'}));
    main.appendChild(grid);
    if (pages > 1) main.appendChild(this.renderPager(pages, list.length, shown.length));
    layout.appendChild(main);
    this.out.appendChild(layout);
  };
  Results.prototype.renderToolbar = function (anyFilter) {
    var self = this, s = this.state, o = this.opts;
    var bar = h('div', {class: 'bitsy-toolbar'});
    var left = h('div', {style: 'display:flex;gap:12px;flex-wrap:wrap;align-items:center'});
    if (anyFilter && o.drawer) left.appendChild(h('button', {type: 'button', class: 'bitsy-btn bitsy-btn--secondary bitsy-drawer-btn', text: o.t.filters,
      onclick: function () { self.root.classList.toggle('bitsy-results--drawer-open'); }}));
    if (o.showSort) {
      var sel = h('select', {class: 'bitsy-select', onchange: function (e) { s.sort = e.target.value; s.page = 1; self.render(); }});
      [['stock', 'In stock first'], ['best', 'Best match'], ['price-asc', 'Price, low to high'], ['price-desc', 'Price, high to low'], ['title-asc', 'Name, A–Z'], ['brand-asc', 'Brand, A–Z']]
        .forEach(function (p) { sel.appendChild(h('option', {value: p[0], text: p[1], selected: s.sort === p[0]})); });
      left.appendChild(h('label', {}, [h('span', {text: 'Sort by'}), sel]));
    }
    bar.appendChild(left);
    var right = h('div', {style: 'display:flex;gap:16px;flex-wrap:wrap;align-items:center'});
    if (o.allowPerPage) {
      var pp = h('select', {class: 'bitsy-select', onchange: function (e) { s.perPage = Number(e.target.value); s.page = 1; self.render(); }});
      [12, 24, 36, 48].forEach(function (n) { pp.appendChild(h('option', {value: n, text: n + ' per page', selected: s.perPage === n})); });
      right.appendChild(h('label', {}, [h('span', {text: 'Show'}), pp]));
    }
    if (o.allowCols) {
      var cols = h('div', {class: 'bitsy-cols', role: 'group', 'aria-label': 'Columns'});
      [2, 3, 4, 5].forEach(function (n) {
        cols.appendChild(h('button', {type: 'button', 'aria-pressed': String(s.cols === n), 'aria-label': n + ' columns', text: String(n),
          onclick: function () { s.cols = n; self.render(); }}));
      });
      right.appendChild(cols);
    }
    bar.appendChild(right);
    return bar;
  };
  Results.prototype.renderFilters = function () {
    var self = this, s = this.state, o = this.opts, f = this.filterOn;
    var box = h('aside', {class: 'bitsy-filters', 'aria-label': o.t.filters});
    box.appendChild(h('div', {class: 'bitsy-filters__head'}, [h('span', {text: o.t.filters}),
      h('button', {type: 'button', class: 'bitsy-link', text: o.t.clear, onclick: function () {
        s.inStock = false; s.types = {}; s.brands = {}; s.min = ''; s.max = ''; s.page = 1; self.render(); }})]));
    var change = function () { s.page = 1; self.render(); };
    if (f.inStock) {
      var avail = this.items.filter(function (i) { return i.available; }).length;
      box.appendChild(h('fieldset', {class: 'bitsy-filter'}, [h('legend', {text: 'Availability'}),
        h('label', {}, [h('input', {type: 'checkbox', checked: s.inStock, onchange: function (e) { s.inStock = e.target.checked; change(); }}),
          h('span', {text: 'In stock only'}), o.counts ? h('span', {class: 'bitsy-filter__count', text: String(avail)}) : null])]));
    }
    if (f.price) {
      var prices = this.items.map(function (i) { return i.price; });
      var lo = Math.floor(Math.min.apply(null, prices)), hi = Math.ceil(Math.max.apply(null, prices));
      var inp = function (key, label, ph) {
        return h('label', {}, [h('span', {class: 'bitsy__label', text: label}),
          h('input', {class: 'bitsy-input', type: 'number', min: 0, inputmode: 'numeric', value: s[key], placeholder: ph,
            onchange: function (e) { s[key] = e.target.value; change(); }})]);
      };
      box.appendChild(h('fieldset', {class: 'bitsy-filter'}, [h('legend', {text: 'Price'}),
        h('div', {class: 'bitsy-filter__price'}, [inp('min', 'From', String(lo)), inp('max', 'To', String(hi))])]));
    }
    var multi = function (title, key, stateKey) {
      var opts = self.facet(key);
      if (!opts.length) return;
      var fs = h('fieldset', {class: 'bitsy-filter'}, [h('legend', {text: title})]);
      opts.forEach(function (op) {
        fs.appendChild(h('label', {}, [h('input', {type: 'checkbox', checked: !!s[stateKey][op.value],
          onchange: function (e) { s[stateKey][op.value] = e.target.checked; change(); }}),
          h('span', {text: op.value}), o.counts ? h('span', {class: 'bitsy-filter__count', text: String(op.count)}) : null]));
      });
      box.appendChild(fs);
    };
    if (f.productType) multi('Product type', 'type', 'types');
    if (f.brand) multi('Brand', 'vendor', 'brands');
    if (o.drawer) box.appendChild(h('button', {type: 'button', class: 'bitsy-btn', text: 'Show results', onclick: function () { self.root.classList.remove('bitsy-results--drawer-open'); }}));
    return box;
  };
  Results.prototype.renderPager = function (pages, total, shown) {
    var self = this, s = this.state, o = this.opts;
    var nav = h('nav', {class: 'bitsy-pages', 'aria-label': 'Pagination'});
    if (o.pagination === 'numbers') {
      for (var p = 1; p <= pages; p++) (function (p) {
        nav.appendChild(h('button', {type: 'button', 'aria-current': p === s.page ? 'page' : null, text: String(p),
          onclick: function () { s.page = p; self.render(); self.root.scrollIntoView({behavior: 'smooth', block: 'start'}); }}));
      })(p);
    } else if (shown < total) {
      var more = h('button', {type: 'button', class: 'bitsy-btn bitsy-btn--secondary', text: o.t.more, onclick: function () { s.page += 1; self.render(); }});
      nav.appendChild(more);
      if (o.pagination === 'infinite' && 'IntersectionObserver' in window) {
        var io = new IntersectionObserver(function (en) { if (en[0].isIntersecting) { io.disconnect(); s.page += 1; self.render(); } });
        setTimeout(function () { io.observe(more); }, 50);
      }
    }
    return nav;
  };
  Results.prototype.card = function (it) {
    var o = this.opts, t = o.t, p = it.product, v = it.variant;
    var url = config.root + '/products/' + p.handle + (v.id ? '?variant=' + v.id : '');
    // AJAX API images
    var imgs = [];
    if (p.featured_image) imgs.push({url: p.featured_image, altText: p.title});
    if (o.hover && p.images && p.images.length > 1) {
      p.images.slice(0, 2).forEach(function (img) {
        var src = typeof img === 'string' ? img : (img.src || img.url || '');
        if (src && imgs.length < 2 && src !== imgs[0].url) imgs.push({url: src, altText: p.title});
      });
    }
    var media = h('a', {class: 'bitsy-card__media', href: url, tabindex: '-1', 'aria-hidden': 'true'},
      imgs.map(function (im) {
        var src = im.url + (im.url.indexOf('?') < 0 ? '?' : '&') + 'width=600';
        return h('img', {src: src, alt: '', loading: 'lazy'});
      }));
    var priceStr = money(v.price / 100); // AJAX API: price in cents
    var comparePriceStr = v.compare_at_price && Number(v.compare_at_price) > Number(v.price) ? money(v.compare_at_price / 100) : null;
    var priceRow = h('div', {class: 'bitsy-card__row'}, [
      h('span', {class: 'bitsy-card__price'}, [priceStr,
        comparePriceStr ? h('span', {class: 'bitsy-card__compare', text: comparePriceStr}) : null]),
      o.stock ? h('span', {class: 'bitsy-card__stock' + (it.available ? '' : ' bitsy-card__stock--out'), text: it.available ? t.inStock : t.sold}) : null
    ]);
    var card = h('article', {class: 'bitsy-card'}, [
      media,
      o.brand && p.vendor ? h('span', {class: 'bitsy-card__brand', text: p.vendor}) : null,
      h('a', {class: 'bitsy-card__title', href: url, text: p.title}),
      o.sku && v.sku ? h('span', {class: 'bitsy-card__sku', text: (t.sku ? t.sku + ' ' : '') + v.sku}) : null,
      priceRow,
      o.fit ? h('span', {class: 'bitsy-card__fit', text: t.fit}) : null
    ]);
    if (o.atc) {
      var btn = h('button', {type: 'button', class: 'bitsy-btn', disabled: !it.available, text: it.available ? t.atc : t.sold});
      btn.addEventListener('click', function () {
        btn.disabled = true;
        fetch(config.cartAdd, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json'},
          body: JSON.stringify({items: [{id: v.id, quantity: 1}]})})
          .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
          .then(function (res) {
            fire('bitsy:cart-added', res); fire('cart:refresh', res);
            if (o.afterAdd === 'cart') { window.location.href = config.cartUrl; return; }
            btn.textContent = t.added;
            setTimeout(function () { btn.textContent = t.atc; btn.disabled = false; }, 2000);
          })
          .catch(function () { btn.textContent = t.atc; btn.disabled = false; });
      });
      card.appendChild(btn);
    }
    return card;
  };

  /* ---------- Results page ---------- */
  function initResultsPage(root) {
    var r = new Results(root);
    var sp = new URLSearchParams(window.location.search);
    var make  = sp.get('make')  || '';
    var model = sp.get('model') || '';
    var year  = sp.get('year')  || '';
    // Fall back to active garage vehicle if no URL params
    if (!make && !model && !year) {
      var active = garage.active();
      if (active) {
        make  = (active.make  && (active.make.id  || active.make.name))  || '';
        model = (active.model && (active.model.id || active.model.name)) || '';
        year  = String(active.year || '');
      }
    }
    var label = $('[data-results-vehicle]', root);
    if (!make && !model) {
      r.out.innerHTML = '';
      r.out.appendChild(h('div', {class: 'bitsy-empty', text: r.opts.t.choose}));
      return;
    }
    if (label) {
      var v = garage.list().filter(function (x) {
        var xm = x.make && (x.make.id || x.make.name);
        var xo = x.model && (x.model.id || x.model.name);
        return xm === make && xo === model && String(x.year) === String(year);
      })[0];
      if (v) label.textContent = vehicleFull(v);
      else label.textContent = [make, model, year].filter(Boolean).join(' · ');
    }
    r.load({make: make, model: model, year: year});
  }

  /* ---------- Collection bar ---------- */
  function initCollection(root) {
    var r = new Results(root);
    var grids = (root.getAttribute('data-theme-grid') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var stateEl = $('[data-coll-state]', root), pickEl = $('[data-coll-picker]', root), nameEl = $('[data-coll-vehicle]', root);
    var auto = root.getAttribute('data-auto') !== 'false';
    var setTheme = function (show) {
      grids.forEach(function (sel) { try { $$(sel).forEach(function (el) { if (!el.contains(root) && !root.contains(el)) el.style.display = show ? '' : 'none'; }); } catch (e) { /* bad selector */ } });
    };
    var apply = function (v) {
      if (!v) { stateEl.hidden = true; pickEl.hidden = false; r.out.innerHTML = ''; setTheme(true); return; }
      stateEl.hidden = false; pickEl.hidden = true;
      if (nameEl) nameEl.textContent = vehicleFull(v);
      setTheme(false);
      var make  = v.make  && (v.make.id  || v.make.name)  || '';
      var model = v.model && (v.model.id || v.model.name) || '';
      r.load({make: make, model: model, year: String(v.year || '')});
    };
    var change = $('[data-coll-change]', root), clear = $('[data-coll-clear]', root);
    if (change) change.addEventListener('click', function () { pickEl.hidden = !pickEl.hidden; });
    if (clear) clear.addEventListener('click', function () { garage.clearActive(); });
    document.addEventListener('bitsy:vehicle', function (e) { apply(e.detail); });
    var active = garage.active();
    if (active && auto) apply(active); else { stateEl.hidden = true; pickEl.hidden = false; }
  }

  /* ---------- Garage count badges and nav bar behaviour ---------- */
  function refreshBadges() {
    var n = garage.list().length;
    $$('[data-garage-count]').forEach(function (b) { b.textContent = String(n); b.hidden = !n; });
    $$('[data-active-vehicle]').forEach(function (el) { var a = garage.active(); el.textContent = a ? vehicleFull(a) : ''; });
  }
  function initBar(bar) {
    var toggle = $('.bitsy-bar__toggle', bar);
    if (toggle) toggle.addEventListener('click', function () {
      var open = bar.classList.toggle('bitsy-bar--open'); toggle.setAttribute('aria-expanded', String(open));
    });
    if (bar.classList.contains('bitsy-bar--sticky') && bar.hasAttribute('data-stuck-shadow') && 'IntersectionObserver' in window) {
      var s = h('div', {style: 'height:1px;margin-top:-1px', 'aria-hidden': 'true'});
      bar.parentNode.insertBefore(s, bar);
      new IntersectionObserver(function (en) { bar.classList.toggle('bitsy-bar--stuck', !en[0].isIntersecting); }).observe(s);
    }
    if (bar.getAttribute('data-position') === 'above') {
      var header = document.querySelector('header, .header-wrapper, #shopify-section-header, .shopify-section-group-header-group');
      var root = bar.closest('.bitsy');
      if (header && root && header.parentNode) header.parentNode.insertBefore(root, header);
    } else {
      var groups = $$('.shopify-section-group-header-group');
      var hdr = groups.length ? groups[groups.length - 1] : document.querySelector('#shopify-section-header, header');
      var r2 = bar.closest('.bitsy');
      if (hdr && r2 && hdr.parentNode && !r2.closest('header')) hdr.parentNode.insertBefore(r2, hdr.nextSibling);
    }
  }

  /* ---------- boot ---------- */
  function boot() {
    $$('[data-bitsy-bar]').forEach(initBar);
    $$('form[data-bitsy-ymm]').forEach(function (f) { if (!f.__bitsy) f.__bitsy = new VehicleForm(f); });
    $$('[data-garage-open]').forEach(function (b) {
      if (b.closest('form[data-bitsy-ymm]') || b.__bitsy) return;
      b.__bitsy = true; b.addEventListener('click', function () { modal.open(b); });
    });
    $$('[data-bitsy-results][data-mode="page"]').forEach(initResultsPage);
    $$('[data-bitsy-results][data-mode="collection"]').forEach(initCollection);
    refreshBadges();
  }
  document.addEventListener('bitsy:garage', refreshBadges);
  // Re-run after a section is added or changed in the theme editor.
  document.addEventListener('shopify:section:load', boot);
  document.addEventListener('shopify:block:select', function () { refreshBadges(); });

  /* ---------- Cart attribute: sync active vehicle to order notes ---------- */
  function syncVehicleToCart(vehicle) {
    var label = vehicle
      ? [vehicle.make && vehicle.make.name, vehicle.model && vehicle.model.name, vehicle.year].filter(Boolean).join(' ')
      : '';
    fetch('/cart/update.js', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      body: JSON.stringify({attributes: {'Vehicle': label}})
    }).catch(function () { /* silent fail – cart may not exist yet */ });
  }
  document.addEventListener('bitsy:vehicle', function (e) { syncVehicleToCart(e.detail); });

  window.BitsyAuto = {config: config, garage: garage, openGarage: function () { modal.open(null); }, refresh: boot};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
