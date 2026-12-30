/* Mercury Atlas — Leaflet map controller and UI logic. */
(function () {
  'use strict';

  // Mars Gazetteer longitudes are often published in 0..360°E; Leaflet's
  // equirectangular world runs -180..180, so fold anything above 180° west.
  var places = (window.MARS_PLACES || []).map(function (p) {
    if (p.lng > 180) {
      var q = {};
      for (var k in p) { if (Object.prototype.hasOwnProperty.call(p, k)) q[k] = p[k]; }
      q.lng = p.lng - 360;
      return q;
    }
    return p;
  });
  var icons = window.MARS_ICONS || {};
  var byId = {};
  places.forEach(function (p) { byId[p.id] = p; });
  var sounds = window.MARS_SOUNDS || [];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Mars constants and imagery bounds (NASA Mars Trek, HiRISE SOC 006).
  var MARS_RADIUS_RATIO = 2439400 / 6371000; // Moon radius
  var JEZ_BOUNDS = [[18.3067994, 77.2229331], [18.669315, 77.583964]];
  var CONTEXT_BOUNDS = [[17.578125, 76.9921875], [19.3359375, 78.75]];
  var DETAIL_BOUNDS = [[18.3966064453125, 77.4041748046875], [18.489990234375, 77.49755859375]];
  var HOME = { lat: 30.5, lng: 161.2, zoom: 5.2, zoomPortrait: 4.6 };

  var map, routeLayer, photoLayer, baseLayer, jezContext, jezBase, jezDetail, markerLayer, markers = {}, selectedId = null;
  var searchFilter = 'all', resultList = [], activeIndex = 0, toastTimer = null, hintDismissed = false;
  var STYLE_NAMES = { natural: 'Natural', vivid: 'Vivid', mono: 'Mono scan' };

  var state = { style: 'natural', hires: true, pins: true, voice: true, highres: false, routes: true };
  try {
    var saved = JSON.parse(localStorage.getItem('mercury-atlas-prefs') || '{}');
    if (saved && STYLE_NAMES[saved.style]) state.style = saved.style;
    if (typeof saved.hires === 'boolean') state.hires = saved.hires;
    if (typeof saved.pins === 'boolean') state.pins = saved.pins;
    if (typeof saved.voice === 'boolean') state.voice = saved.voice;
    if (typeof saved.highres === 'boolean') state.highres = saved.highres;
    if (typeof saved.routes === 'boolean') state.routes = saved.routes;
  } catch (e) { /* storage unavailable — use defaults */ }

  function savePrefs() {
    try { localStorage.setItem('mercury-atlas-prefs', JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function fmtCoord(lat, lng) {
    var ns = lat >= 0 ? 'N' : 'S';
    var ew = lng >= 0 ? 'E' : 'W';
    return Math.abs(lat).toFixed(2) + '°' + ns + ' · ' + Math.abs(lng).toFixed(2) + '°' + ew;
  }

  function toast(msg, ms) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 1900);
  }

  function dismissHint() {
    if (hintDismissed) return;
    hintDismissed = true;
    $('hint').classList.add('hide');
  }

  // ---------- AI voice descriptions ----------
  var voiceDuckedAudio = false, voiceEl = null;
  function speakDescription(p) {
    if (!state.voice || !p) return;
    var text = p.desc;
    // Duck the background composer music while the voice reads.
    if (audioIsPlaying()) { voiceDuckedAudio = true; pauseAudio(); }
    // Realistic pre-generated narration (Voicebox-style neural voice),
    // bundled offline; falls back to device TTS if a clip is missing.
    if (!voiceEl) {
      voiceEl = new Audio();
      voiceEl.addEventListener('ended', function () { window.aresVoiceDone(); });
    }
    voiceEl.onerror = function () { speakWithTts(text); };
    voiceEl.src = 'voice/' + p.id + '.mp3';
    var vp = voiceEl.play();
    if (vp && typeof vp.catch === 'function') vp.catch(function () { speakWithTts(text); });
  }
  function speakWithTts(text) {
    if (window.Android && typeof window.Android.speak === 'function') {
      window.Android.speak(text);
    } else if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.rate = 0.98; u.pitch = 0.95;
      u.onend = u.onerror = function () { window.aresVoiceDone(); };
      window.speechSynthesis.speak(u);
    } else {
      window.aresVoiceDone();
    }
  }
  function stopVoice() {
    if (voiceEl) { voiceEl.pause(); try { voiceEl.currentTime = 0; } catch (e) { /* ignore */ } }
    if (window.Android && typeof window.Android.stopSpeaking === 'function') window.Android.stopSpeaking();
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    window.aresVoiceDone();
  }
  window.aresVoiceDone = function () {
    if (voiceDuckedAudio) { voiceDuckedAudio = false; playAudio(); }
  };
  function setVoice(on, announce) {
    state.voice = !!on;
    savePrefs();
    var sw = $('toggleVoice');
    if (sw) {
      sw.classList.toggle('on', state.voice);
      sw.setAttribute('aria-checked', state.voice ? 'true' : 'false');
    }
    if (!state.voice) stopVoice();
    if (announce) toast(state.voice ? '🔊 Voice descriptions on' : '🔇 Voice descriptions off');
  }

  var HIGHRES_BASE = 'https://raw.githubusercontent.com/Superdrizzle/mercury-atlas/main/docs/highres/';
  function streamPlaceImage(p) {
    var img = $('placeImg');
    if (!img) return;
    if (!state.highres || !p) { img.hidden = true; img.removeAttribute('src'); img.parentNode.classList.remove('has-img'); return; }
    img.hidden = true;
    img.onload = function () { img.hidden = false; img.parentNode.classList.add('has-img'); };
    img.onerror = function () { img.hidden = true; img.parentNode.classList.remove('has-img'); toast('🛰 High-res image unavailable (offline?)'); };
    img.alt = p.name + ' — NASA high-resolution image';
    img.src = HIGHRES_BASE + p.id + '.jpg';
  }
  function setHighres(on, announce) {
    state.highres = !!on;
    savePrefs();
    var sw = $('toggleHighres');
    if (sw) {
      sw.classList.toggle('on', state.highres);
      sw.setAttribute('aria-checked', state.highres ? 'true' : 'false');
    }
    if (photoLayer && map) { if (state.highres) photoLayer.addTo(map); else map.removeLayer(photoLayer); }
    if (selectedId) { streamPlaceImage(byId[selectedId]); renderGallery(byId[selectedId]); }
    if (announce) toast(state.highres ? '🛰 High-res streaming on' : '🛰 High-res streaming off');
  }

  // ---------- In-app updates ----------
  var APP_VERSION = '1.0.3';
  var pendingUpdateUrl = null;
  function cmpVer(a, b) {
    var pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (var i = 0; i < 3; i++) { if ((pa[i]||0) !== (pb[i]||0)) return (pa[i]||0) - (pb[i]||0); }
    return 0;
  }
  function checkForUpdate(manual) {
    fetch('https://api.github.com/repos/Superdrizzle/mercury-atlas/releases/latest')
      .then(function (r) { return r.json(); })
      .then(function (rel) {
        var latest = (rel.tag_name || '').replace(/^v/, '');
        var asset = (rel.assets || []).filter(function (a) { return /\.apk$/i.test(a.name); })[0];
        if (latest && asset && cmpVer(latest, APP_VERSION) > 0) {
          pendingUpdateUrl = asset.browser_download_url;
          $('updateStatus').textContent = 'v' + latest + ' available · tap Update';
          $('updateBtn').textContent = 'Update';
          toast('⬆️ Mercury Atlas v' + latest + ' available — Layers → Update');
        } else if (manual) {
          $('updateStatus').textContent = 'Mercury Atlas v' + APP_VERSION + ' · up to date';
          toast('✅ Mercury Atlas is up to date (v' + APP_VERSION + ')');
        }
      })
      .catch(function () { if (manual) toast('Could not check for updates (offline?)'); });
  }

  function renderGallery(p) {
    var box = $('placeGallery');
    if (!box) return;
    var items = (window.ROVER_GALLERY || {})[p.id];
    if (!items || !items.length) { box.hidden = true; box.innerHTML = ''; return; }
    if (!state.highres) {
      box.hidden = false;
      box.innerHTML = '<figure style="width:auto"><figcaption style="font-size:11px">📷 ' + items.length +
        ' high-res rover photos — turn on 🛰 High-res images in Layers to stream them</figcaption></figure>';
      return;
    }
    box.hidden = false;
    box.innerHTML = items.map(function (it, i) {
      return '<figure data-i="' + i + '"><img loading="lazy" src="' + HIGHRES_BASE + 'gallery/' + it.file +
        '" alt="' + esc(it.title) + '"><figcaption>' + esc(it.title) + ' · ' + it.dims.replace(',', '×') + '</figcaption></figure>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('figure'), function (fig) {
      fig.addEventListener('click', function () {
        var it = items[Number(fig.getAttribute('data-i'))];
        openLightbox(HIGHRES_BASE + 'gallery/' + it.file, it.title + ' · NASA ' + it.nasa_id + ' · ' + it.dims.replace(',', '×'));
      });
    });
  }

  // Lightbox with pinch / double-tap zoom + pan
  var lb = { scale: 1, x: 0, y: 0, pointers: {}, lastDist: 0, lastTap: 0 };
  function lbApply() {
    $('lightboxImg').style.transform =
      'translate(-50%,-50%) translate(' + lb.x + 'px,' + lb.y + 'px) scale(' + lb.scale + ')';
  }
  function openLightbox(src, title) {
    lb.scale = 1; lb.x = 0; lb.y = 0;
    $('lightboxTitle').textContent = title;
    var img = $('lightboxImg');
    img.src = src; img.alt = title;
    $('lightbox').hidden = false;
    lbApply();
  }
  function closeLightbox() { $('lightbox').hidden = true; $('lightboxImg').removeAttribute('src'); }
  function initLightbox() {
    var stage = $('lightboxStage');
    $('lightboxClose').addEventListener('click', closeLightbox);
    stage.addEventListener('pointerdown', function (e) {
      stage.setPointerCapture(e.pointerId);
      lb.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var now = Date.now();
      if (Object.keys(lb.pointers).length === 1 && now - lb.lastTap < 300) {
        lb.scale = lb.scale > 1.2 ? 1 : 2.8;
        if (lb.scale === 1) { lb.x = 0; lb.y = 0; }
        lbApply();
      }
      lb.lastTap = now;
    });
    stage.addEventListener('pointermove', function (e) {
      var prev = lb.pointers[e.pointerId];
      if (!prev) return;
      var ids = Object.keys(lb.pointers);
      if (ids.length === 2) {
        lb.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
        var a = lb.pointers[ids[0]], b = lb.pointers[ids[1]];
        var dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (lb.lastDist) lb.scale = Math.min(8, Math.max(1, lb.scale * dist / lb.lastDist));
        lb.lastDist = dist;
      } else {
        lb.x += e.clientX - prev.x; lb.y += e.clientY - prev.y;
        lb.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      }
      lbApply();
    });
    function up(e) { delete lb.pointers[e.pointerId]; lb.lastDist = 0; }
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      lb.scale = Math.min(8, Math.max(1, lb.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
      lbApply();
    }, { passive: false });
  }

  var MODELS = {"caloris": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "rachmaninoff": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "raditladi": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "kuiper": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "debussy": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "hokusai": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "apollodorus": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "beethoven": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "rembrandt": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "tolstoj": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "shakespeare": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "discovery": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "nathair": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "borealis": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}, "prokofiev": {"file": "messenger.glb", "label": "MESSENGER spacecraft - NASA 3D model"}};
  var MODEL_BASE = 'https://raw.githubusercontent.com/Superdrizzle/mercury-atlas/main/docs/models/';
  function renderModelBtn(p) {
    var btn = $('modelBtn');
    var m = MODELS[p.id];
    btn.hidden = !m;
    if (m) btn.textContent = '🧊 View 3D — ' + p.name;
    btn.onclick = m ? function () {
      $('modelTitle').textContent = m.label;
      $('modelViewer').setAttribute('src', MODEL_BASE + m.file);
      $('modelViewer').setAttribute('alt', m.label);
      $('modelOverlay').hidden = false;
    } : null;
  }

  // ---------- Map setup ----------
  function makeMarker(p) {
    var side = p.labelSide || 'right';
    var html = '<div class="site-marker ' + p.cat + ' type-' + p.type + (p.live ? ' rover-live' : '') + ' label-' + side + '" data-id="' + p.id + '">' +
      (p.live ? '<span class="marker-pulse"></span>' : '') +
      '<span class="marker-pin">' + icons[p.type] + '</span>' +
      '<span class="marker-label">' + esc(p.name) + (p.live ? '<small>Live</small>' : '') + '</span>' +
      '</div>';
    var marker = L.marker([p.lat, p.lng], {
      icon: L.divIcon({ className: 'site-div-icon', html: html, iconSize: [1, 1], iconAnchor: [0, 0] }),
      keyboard: false,
      title: p.name,
      riseOnHover: true,
      zIndexOffset: p.live ? 700 : 0
    });
    marker.on('click', function (ev) {
      if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
      dismissHint();
      selectPlace(p.id, { fly: false });
    });
    return marker;
  }

  function updateZoomClasses() {
    if (!map) return;
    var z = map.getZoom();
    var c = map.getContainer();
    c.classList.toggle('low-zoom', z < 4.6);
    c.classList.toggle('very-low-zoom', z < 2.9);
  }

  function updateActiveMarker() {
    Object.keys(markers).forEach(function (id) {
      var el = markers[id].getElement();
      if (el) {
        var node = el.querySelector('.site-marker');
        if (node) node.classList.toggle('is-active', id === selectedId);
      }
    });
  }

  function initMap() {
    var portrait = window.innerWidth < 600;
    map = L.map('map', {
      crs: L.CRS.EPSG4326,
      center: [HOME.lat, HOME.lng],
      zoom: portrait ? HOME.zoomPortrait : HOME.zoom,
      minZoom: 1,
      maxZoom: 19,
      zoomSnap: 0.25,
      zoomDelta: 0.75,
      wheelPxPerZoomLevel: 100,
      wheelDebounceTime: 30,
      maxBounds: [[-90, -180], [90, 180]],
      maxBoundsViscosity: 0.8,
      attributionControl: false,
      zoomControl: false,
      inertia: true,
      inertiaDeceleration: 2600,
      easeLinearity: 0.25,
      worldCopyJump: false
    });

    // Global Viking mosaic: 512px tiles, native folder 1..5 (≈0.6 km/px at folder 5).
    baseLayer = L.tileLayer('tiles/global/{z}/{x}/{y}.webp', {
      tileSize: 512,
      minZoom: 1,
      maxZoom: 19,
      minNativeZoom: 1,
      maxNativeZoom: 5,
      bounds: [[-90, -180], [90, 180]],
      noWrap: true,
      keepBuffer: 4,
      updateWhenIdle: false,
      zIndex: 1
    });
    baseLayer.addTo(map);


    // Markers
    markerLayer = L.layerGroup();
    places.forEach(function (p) {
      var m = makeMarker(p);
      markers[p.id] = m;
      markerLayer.addLayer(m);
    });
    if (state.pins) markerLayer.addTo(map);

    // Rover traverse routes (approximate waypoints, NASA traverse maps)
    routeLayer = L.layerGroup();
    if (window.ROVER_ROUTES) {
      Object.keys(window.ROVER_ROUTES).forEach(function (id) {
        var r = window.ROVER_ROUTES[id];
        L.polyline(r.points, { color: r.color, weight: 3, opacity: 0.9, dashArray: '1 6', lineCap: 'round' })
          .bindTooltip(r.label, { sticky: true }).addTo(routeLayer);
        L.circleMarker(r.points[0], { radius: 4, color: '#fff', weight: 1.5, fillColor: r.color, fillOpacity: 1 })
          .bindTooltip('Landing site').addTo(routeLayer);
        L.circleMarker(r.points[r.points.length - 1], { radius: 5, color: '#fff', weight: 2, fillColor: r.color, fillOpacity: 1 })
          .bindTooltip('Latest / final position').addTo(routeLayer);
      });
    }
    if (state.routes !== false) routeLayer.addTo(map);

    // Small photo-link markers at image locations (streamed from repo)
    photoLayer = L.layerGroup();
    (window.PHOTO_POINTS || []).forEach(function (ph) {
      var icon = L.divIcon({ className: '', html: '<div class="photo-marker" title="' + esc(ph.title) + '">📷</div>',
        iconSize: [22, 22], iconAnchor: [11, 11] });
      L.marker([ph.lat, ph.lng], { icon: icon })
        .bindTooltip(ph.title, { direction: 'top', offset: [0, -12] })
        .on('click', function () {
          openLightbox(HIGHRES_BASE + 'more/' + ph.file,
            ph.title + ' · NASA ' + ph.nasa_id + ' · ' + String(ph.dims).replace(',', '×'));
        })
        .addTo(photoLayer);
    });
    if (state.highres) photoLayer.addTo(map);

    // Mars-calibrated scale bar (Leaflet assumes Earth's radius by default).
    var MarsScale = L.Control.Scale.extend({
      _update: function () {
        var mp = this._map;
        if (!mp) return;
        var y = mp.getSize().y / 2;
        var earthMeters = mp.distance(mp.containerPointToLatLng([0, y]), mp.containerPointToLatLng([this.options.maxWidth, y]));
        this._updateScales(earthMeters * MARS_RADIUS_RATIO);
      }
    });
    new MarsScale({ position: 'bottomright', imperial: false, maxWidth: 100 }).addTo(map);

    updateZoomClasses();
    updateCoordReadout();

    map.on('zoomend', updateZoomClasses);
    map.on('move', updateCoordReadout);
    map.on('dragstart zoomstart', dismissHint);
    map.on('click', function () {
      closeCard();
      closeLayers();
    });

    // Close loader once the first tiles are ready.
    map.whenReady(function () {
      setTimeout(function () { $('loader').classList.add('done'); }, 380);
    });
    setTimeout(function () { $('loader').classList.add('done'); }, 3600);
  }

  function updateCoordReadout() {
    if (!map) return;
    var c = map.getCenter();
    $('coordText').textContent = fmtCoord(c.lat, c.lng);
  }

  // ---------- Place card ----------
  function selectPlace(id, opts) {
    opts = opts || {};
    var p = byId[id];
    if (!p) return;
    selectedId = id;

    $('placeName').textContent = p.name;
    $('placeSub').textContent = p.sub;
    $('placeCat').textContent = p.cat === 'mission' ? 'Mission' : 'Landmark';
    $('placeTag').textContent = p.tag;
    $('placeDesc').textContent = p.desc;
    $('placeDesc').classList.remove('expanded');
    streamPlaceImage(p);
    renderGallery(p);
    renderModelBtn(p);
    $('placeGlyph').className = 'place-glyph' + (p.cat === 'landmark' ? ' landmark' : '');
    $('placeGlyph').innerHTML = icons[p.type] || '';
    $('placeFacts').innerHTML = p.facts.map(function (f) {
      return '<div class="fact"><span>' + esc(f.k) + '</span><b>' + esc(f.v) + '</b></div>';
    }).join('');

    var placeClips = sounds.filter(function (s) { return s.placeId === id; });
    var cardAudio = $('cardAudio');
    cardAudio.hidden = !placeClips.length;
    if (placeClips.length) {
      $('cardAudioTitle').textContent = 'Hear ' + p.name;
      $('cardAudioSub').textContent = placeClips[0].title;
      cardAudio.setAttribute('aria-label', 'Listen to music by the composer ' + p.name + ' is named for');
    }
    updateCardAudio();

    var card = $('placeCard');
    card.classList.add('open');
    card.setAttribute('aria-hidden', 'false');
    document.body.classList.add('card-open');
    dismissHint();
    updateActiveMarker();
    speakDescription(p);

    if (opts.fly) {
      var zoom = p.zoom;
      if (window.innerWidth < 600 && zoom > 14) zoom = 13.7;
      map.flyTo([p.lat, p.lng], zoom, { duration: 1.05, easeLinearity: 0.22 });
    }
  }

  function closeCard() {
    var card = $('placeCard');
    if (!card.classList.contains('open')) return;
    card.classList.remove('open');
    card.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('card-open');
    stopVoice();
    selectedId = null;
    updateActiveMarker();
  }

  function centerOnSelected() {
    var p = byId[selectedId];
    if (!p) return;
    var zoom = p.zoom;
    if (window.innerWidth < 600 && zoom > 14) zoom = 13.7;
    map.flyTo([p.lat, p.lng], zoom, { duration: 0.95, easeLinearity: 0.22 });
  }

  function shareSelected() {
    var p = byId[selectedId];
    if (!p) return;
    var text = p.name + ' — ' + p.sub + '\n' +
      p.desc + '\n' +
      fmtCoord(p.lat, p.lng) + ' · ' + p.facts.map(function (f) { return f.v; }).join(' · ') + '\n' +
      'Located with Mercury Atlas — real NASA imagery of the Moon.';
    if (window.Android && typeof window.Android.share === 'function') {
      window.Android.share(text);
    } else if (navigator.share) {
      navigator.share({ title: p.name + ' · Mercury Atlas', text: text }).catch(function () {});
    } else {
      toast('Sharing is not available on this device');
    }
  }

  // ---------- Search ----------
  function openSearch() {
    closeLayers();
    closeAudio();
    closeCard();
    var ov = $('searchOverlay');
    ov.classList.add('open');
    ov.setAttribute('aria-hidden', 'false');
    $('searchClear').hidden = !$('searchInput').value;
    renderResults();
    setTimeout(function () {
      var input = $('searchInput');
      input.focus();
      if (input.setSelectionRange) { try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {} }
    }, 70);
  }

  function closeSearch() {
    var ov = $('searchOverlay');
    if (!ov.classList.contains('open')) return;
    ov.classList.remove('open');
    ov.setAttribute('aria-hidden', 'true');
    $('searchInput').blur();
  }

  function resultHtml(p) {
    return '<button class="result ' + p.cat + '" data-id="' + p.id + '" tabindex="-1">' +
      '<span class="result-icon">' + (icons[p.type] || '') + '</span>' +
      '<span class="result-main">' +
        '<span class="result-name">' + esc(p.name) + (p.live ? '<span class="result-tag">Live</span>' : '') + '</span>' +
        '<span class="result-meta">' + esc(p.sub) + ' · ' + esc(fmtCoord(p.lat, p.lng)) + '</span>' +
      '</span>' +
      '<span class="result-chevron">' + icons.chevron + '</span>' +
    '</button>';
  }

  function renderResults() {
    var raw = $('searchInput').value.trim();
    var q = raw.toLowerCase();
    resultList = places.filter(function (p) {
      if (searchFilter !== 'all' && p.cat !== searchFilter) return false;
      if (!q) return true;
      var hay = (p.name + ' ' + p.sub + ' ' + p.tag + ' ' + p.desc + ' ' + p.keywords).toLowerCase();
      return q.split(/\s+/).every(function (word) { return hay.indexOf(word) !== -1; });
    });
    activeIndex = 0;
    $('resultsTitle').textContent = q ? 'Results for “' + raw + '”' : (searchFilter === 'mission' ? 'Missions on the Moon' : searchFilter === 'landmark' ? 'Landmarks on the Moon' : 'Explore Mars');
    $('resultsCount').textContent = resultList.length + (resultList.length === 1 ? ' place' : ' places');
    var box = $('searchResults');
    if (!resultList.length) {
      box.innerHTML = '<div class="empty"><b>No places found</b>Try “Caloris”, “Hokusai” or “north pole”.</div>';
      return;
    }
    box.innerHTML = resultList.map(resultHtml).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.result'), function (btn) {
      btn.addEventListener('click', function () { chooseResult(btn.getAttribute('data-id')); });
    });
    highlightResult(false);
  }

  function highlightResult(scroll) {
    var nodes = $('searchResults').querySelectorAll('.result');
    Array.prototype.forEach.call(nodes, function (n, i) { n.classList.toggle('kbd-active', i === activeIndex); });
    if (scroll && nodes[activeIndex] && nodes[activeIndex].scrollIntoView) {
      nodes[activeIndex].scrollIntoView({ block: 'nearest' });
    }
  }

  function chooseResult(id) {
    closeSearch();
    selectPlace(id, { fly: true });
  }

  // ---------- Layers ----------
  function openLayers() {
    closeSearch();
    closeAudio();
    var panel = $('layersPanel');
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    $('layersBtn').classList.add('active');
  }

  function closeLayers() {
    var panel = $('layersPanel');
    if (!panel.classList.contains('open')) return;
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    $('layersBtn').classList.remove('active');
  }

  function setHires(on, announce) {
    state.hires = !!on;
    if (on) {
    } else {
    }
    var sw = $('toggleHires');
    sw.classList.toggle('on', state.hires);
    sw.setAttribute('aria-checked', state.hires ? 'true' : 'false');
    savePrefs();
    if (announce) toast(state.hires ? 'HiRISE Jezero scans on' : 'HiRISE Jezero scans off — global mosaic only');
  }

  function setPins(on, announce) {
    state.pins = !!on;
    if (on) {
      if (map && !map.hasLayer(markerLayer)) markerLayer.addTo(map);
      setTimeout(updateActiveMarker, 0);
    } else {
      if (map && map.hasLayer(markerLayer)) map.removeLayer(markerLayer);
    }
    var sw = $('toggleMarkers');
    sw.classList.toggle('on', state.pins);
    sw.setAttribute('aria-checked', state.pins ? 'true' : 'false');
    savePrefs();
    if (announce) toast(state.pins ? 'Mission & landmark pins on' : 'Pins hidden');
  }

  function setStyle(style, announce) {
    if (!STYLE_NAMES[style]) return;
    state.style = style;
    document.body.classList.remove('style-natural', 'style-vivid', 'style-mono');
    document.body.classList.add('style-' + style);
    Array.prototype.forEach.call($('styleGrid').querySelectorAll('.style-option'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-style') === style);
    });
    savePrefs();
    if (announce) toast('Surface style: ' + STYLE_NAMES[style]);
  }

  // ---------- About ----------
  function openAbout() {
    closeLayers();
    closeAudio();
    closeSearch();
    var ov = $('aboutOverlay');
    ov.classList.add('open');
    ov.setAttribute('aria-hidden', 'false');
  }

  function closeAbout() {
    var ov = $('aboutOverlay');
    if (!ov.classList.contains('open')) return;
    ov.classList.remove('open');
    ov.setAttribute('aria-hidden', 'true');
  }

  function goHome() {
    closeSearch();
    closeLayers();
    closeAudio();
    closeCard();
    dismissHint();
    map.flyTo([HOME.lat, HOME.lng], window.innerWidth < 600 ? HOME.zoomPortrait : HOME.zoom, { duration: 1.05, easeLinearity: 0.22 });
  }

  // ---------- Composer music ----------
  var soundEl = null, audioIdx = 0, audioLoadedIdx = -1, audioBuilt = false, audioRaf = 0, audioErrorNoted = false;

  function fmtAudioTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function currentSound() { return sounds[audioIdx] || null; }
  function audioIsPlaying() { return !!(soundEl && !soundEl.paused && !soundEl.ended); }

  function ensureAudio() {
    if (soundEl) return soundEl;
    soundEl = new Audio();
    soundEl.preload = 'auto';
    soundEl.volume = 0.3; // ambient track (Debussy) loops at 30%
    soundEl.loop = true;
    soundEl.addEventListener('play', updateAudioUi);
    soundEl.addEventListener('pause', updateAudioUi);
    soundEl.addEventListener('ended', onAudioEnded);
    soundEl.addEventListener('timeupdate', updateAudioPosition);
    soundEl.addEventListener('loadedmetadata', updateAudioPosition);
    soundEl.addEventListener('seeked', updateAudioPosition);
    soundEl.addEventListener('error', function () {
      updateAudioUi();
      if (!audioErrorNoted) {
        audioErrorNoted = true;
        toast('Could not play this recording');
        setTimeout(function () { audioErrorNoted = false; }, 2500);
      }
    });
    return soundEl;
  }

  function buildSoundUi() {
    if (audioBuilt) return;
    audioBuilt = true;
    if (!sounds.length) {
      $('audioBtn').hidden = true;
      $('audioList').innerHTML = '<div class="empty"><b>No recordings found</b></div>';
      return;
    }
    $('audioCount').textContent = sounds.length + ' clips';
    $('audioList').innerHTML = sounds.map(function (s, i) {
      return '<button class="ap-item' + (s.featured ? ' featured' : '') + '" data-index="' + i + '" aria-label="Play ' + esc(s.title) + '">' +
        '<span class="ap-item-icon" aria-hidden="true"><span class="ap-mini"><i></i><i></i><i></i><i></i></span></span>' +
        '<span class="ap-item-main"><b>' + esc(s.title) + '</b><small>' + (s.featured ? 'FEATURED · ' : '') + esc(s.when) + '</small></span>' +
        '<span class="ap-item-side"><span class="ap-item-dur">' + fmtAudioTime(s.duration) + '</span>' +
        '<span class="ap-item-tag ' + esc(s.placeId) + '">' + esc(s.place) + '</span></span>' +
      '</button>';
    }).join('');
    loadAudioTrack(Math.max(0, sounds.findIndex(function (x) { return x.ambient; })), false);
  }

  function renderAudioWave(s) {
    var bars = (s.peaks || []).map(function (v) {
      return '<i style="--h:' + Math.max(6, Math.min(100, v)) + '%"></i>';
    }).join('');
    $('audioWave').innerHTML =
      '<span class="ap-bars base" aria-hidden="true">' + bars + '</span>' +
      '<span class="ap-bars live" aria-hidden="true">' + bars + '</span>' +
      '<span class="ap-wave-knob" id="audioKnob" aria-hidden="true"></span>';
  }

  function updateAudioProgress(pct, cur, dur) {
    pct = Math.max(0, Math.min(1, pct || 0));
    dur = dur || 0;
    var wave = $('audioWave');
    wave.style.setProperty('--p', pct.toFixed(4));
    wave.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
    wave.setAttribute('aria-valuetext', fmtAudioTime(cur) + ' of ' + fmtAudioTime(dur));
    var live = wave.querySelector('.ap-bars.live');
    if (live) {
      var clip = 'inset(0 ' + (100 - pct * 100).toFixed(2) + '% 0 0)';
      live.style.clipPath = clip;
      live.style.webkitClipPath = clip;
    }
    $('audioTime').textContent = fmtAudioTime(cur);
    if (dur > 0) $('audioDur').textContent = fmtAudioTime(dur);
  }

  function updateAudioPosition() {
    if (!soundEl) return;
    var s = currentSound();
    if (!s) return;
    var dur = isFinite(soundEl.duration) && soundEl.duration > 0 ? soundEl.duration : s.duration;
    var cur = Math.min(soundEl.currentTime || 0, dur);
    updateAudioProgress(dur ? cur / dur : 0, cur, dur);
  }

  function tickAudio() {
    audioRaf = 0;
    updateAudioPosition();
    if (audioIsPlaying()) audioRaf = requestAnimationFrame(tickAudio);
  }

  function stopAudioTick() {
    if (audioRaf) { cancelAnimationFrame(audioRaf); audioRaf = 0; }
  }

  function updateAudioUi() {
    var playing = audioIsPlaying();
    var btn = $('audioPlayBtn');
    btn.classList.toggle('playing', playing);
    btn.setAttribute('aria-label', playing ? 'Pause recording' : 'Play recording');
    $('audioBtn').classList.toggle('playing', playing);
    Array.prototype.forEach.call($('audioList').querySelectorAll('.ap-item'), function (n, i) {
      n.classList.toggle('playing', playing && i === audioIdx);
    });
    if (playing) {
      updateAudioPosition();
      if (!audioRaf) audioRaf = requestAnimationFrame(tickAudio);
    } else {
      stopAudioTick();
      updateAudioPosition();
    }
    updateCardAudio();
  }

  function updateCardAudio() {
    var btn = $('cardAudio');
    if (!btn || btn.hidden) return;
    var cur = currentSound();
    var playing = audioIsPlaying() && cur && cur.placeId === selectedId;
    btn.classList.toggle('playing', !!playing);
    $('cardAudioCta').textContent = playing ? 'Playing' : 'Listen';
  }

  function loadAudioTrack(idx, autoplay) {
    if (!sounds.length) return;
    idx = Math.max(0, Math.min(sounds.length - 1, idx | 0));
    var el = ensureAudio();
    var s = sounds[idx];
    stopAudioTick();
    audioIdx = idx;
    audioLoadedIdx = idx;
    // Ambient track (Debussy) loops at 30%; featured/manually chosen
    // clips (incl. BepiColombo first) play once at full volume.
    el.loop = !!s.ambient;
    el.volume = s.ambient ? 0.3 : 1;
    el.src = s.src;
    try { el.load(); } catch (e) { /* ignore */ }
    $('audioTitle').textContent = s.title;
    $('audioMeta').textContent = s.instrument + ' · ' + s.when;
    $('audioMeta').title = s.instrument + ' · ' + s.when;
    $('audioCredit').textContent = s.credit;
    $('audioCredit').title = s.credit;
    $('audioDesc').textContent = s.desc;
    $('audioDur').textContent = fmtAudioTime(s.duration);
    $('audioTime').textContent = '0:00';
    renderAudioWave(s);
    updateAudioProgress(0, 0, s.duration);
    Array.prototype.forEach.call($('audioList').querySelectorAll('.ap-item'), function (n, i) {
      n.classList.toggle('active', i === idx);
      n.setAttribute('aria-current', i === idx ? 'true' : 'false');
    });
    updateAudioUi();
    if (autoplay) playAudio();
  }

  function playAudio() {
    if (!sounds.length) return;
    ensureAudio();
    if (audioLoadedIdx !== audioIdx) loadAudioTrack(audioIdx, false);
    var el = soundEl;
    if (el.ended) { try { el.currentTime = 0; } catch (e) { /* ignore */ } }
    var p = null;
    try { p = el.play(); } catch (e) { p = null; }
    if (p && typeof p.catch === 'function') {
      p.catch(function () {
        updateAudioUi();
        toast('Tap play to start audio');
      });
    }
  }

  function pauseAudio() {
    if (soundEl && !soundEl.paused) soundEl.pause();
  }

  function toggleAudio() {
    if (audioIsPlaying()) pauseAudio(); else playAudio();
  }

  function onAudioEnded() {
    stopAudioTick();
    if (audioIdx < sounds.length - 1) {
      loadAudioTrack(audioIdx + 1, true);
    } else {
      updateAudioUi();
      var s = currentSound();
      updateAudioProgress(0, 0, s ? s.duration : 0);
    }
  }

  function seekAudioTo(pct) {
    var s = currentSound();
    if (!s) return;
    var el = ensureAudio();
    var dur = isFinite(el.duration) && el.duration > 0 ? el.duration : s.duration;
    pct = Math.max(0, Math.min(1, pct || 0));
    var t = Math.max(0, Math.min(dur - 0.03, pct * dur));
    try { el.currentTime = t; } catch (e) { /* ignore */ }
    updateAudioProgress(dur ? t / dur : 0, t, dur);
  }

  function seekFromPointer(e) {
    var wave = $('audioWave');
    var rect = wave.getBoundingClientRect();
    if (!rect.width) return;
    var x = (e.clientX || 0) - rect.left - 8;
    seekAudioTo(x / Math.max(1, rect.width - 16));
  }

  function openAudio() {
    closeLayers();
    ensureAudio();
    var panel = $('audioPanel');
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    $('audioBtn').classList.add('active');
    dismissHint();
  }

  function closeAudio() {
    var panel = $('audioPanel');
    if (panel.classList.contains('open')) {
      panel.classList.remove('open');
      panel.setAttribute('aria-hidden', 'true');
    }
    $('audioBtn').classList.remove('active');
    pauseAudio();
  }

  function openAudioForPlace(placeId) {
    openAudio();
    var first = -1;
    for (var i = 0; i < sounds.length; i++) {
      if (sounds[i].placeId === placeId) { first = i; break; }
    }
    if (first < 0) return;
    var cur = currentSound();
    if (cur && cur.placeId === placeId) {
      if (audioLoadedIdx !== audioIdx) loadAudioTrack(audioIdx, false);
      if (!audioIsPlaying()) playAudio();
    } else {
      loadAudioTrack(first, true);
    }
    var active = $('audioList').querySelector('.ap-item.active');
    if (active && active.scrollIntoView) {
      try { active.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    }
  }

  // ---------- Android back button hook ----------
  window.aresHandleBack = function () {
    if ($('aboutOverlay').classList.contains('open')) { closeAbout(); return true; }
    if ($('searchOverlay').classList.contains('open')) { closeSearch(); return true; }
    if ($('layersPanel').classList.contains('open')) { closeLayers(); return true; }
    if ($('audioPanel').classList.contains('open')) { closeAudio(); return true; }
    if ($('placeCard').classList.contains('open')) { closeCard(); return true; }
    return false;
  };
  window.aresPauseAudio = function () { pauseAudio(); };
  window.aresAudioState = function () {
    return {
      index: audioIdx, id: currentSound() && currentSound().id, playing: audioIsPlaying(),
      currentTime: soundEl ? soundEl.currentTime : 0, duration: soundEl ? soundEl.duration : 0,
      readyState: soundEl ? soundEl.readyState : 0, paused: soundEl ? soundEl.paused : null,
      error: soundEl && soundEl.error ? soundEl.error.code : null
    };
  };

  // ---------- Event wiring ----------
  function wireEvents() {
    $('brandBtn').addEventListener('click', goHome);
    $('searchTrigger').addEventListener('click', openSearch);
    $('searchClose').addEventListener('click', closeSearch);
    $('searchClear').addEventListener('click', function () {
      $('searchInput').value = '';
      $('searchClear').hidden = true;
      renderResults();
      $('searchInput').focus();
    });
    $('searchInput').addEventListener('input', function () {
      $('searchClear').hidden = !$('searchInput').value;
      renderResults();
    });
    $('searchInput').addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (resultList.length) { activeIndex = (activeIndex + 1) % resultList.length; highlightResult(true); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (resultList.length) { activeIndex = (activeIndex - 1 + resultList.length) % resultList.length; highlightResult(true); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (resultList.length) chooseResult(resultList[activeIndex].id);
      }
    });
    $('searchOverlay').addEventListener('click', function (e) { if (e.target === this) closeSearch(); });
    $('filterChips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      searchFilter = chip.getAttribute('data-filter');
      Array.prototype.forEach.call(this.querySelectorAll('.chip'), function (c) { c.classList.toggle('active', c === chip); });
      renderResults();
      $('searchInput').focus();
    });

    $('cardClose').addEventListener('click', closeCard);
    $('centerBtn').addEventListener('click', centerOnSelected);
    $('shareBtn').addEventListener('click', shareSelected);
    $('cardAudio').addEventListener('click', function () {
      if (selectedId) openAudioForPlace(selectedId);
    });

    // Composer music controls.
    $('audioBtn').addEventListener('click', function (e) {
      e.stopPropagation();
      if ($('audioPanel').classList.contains('open')) closeAudio(); else openAudio();
    });
    $('audioClose').addEventListener('click', closeAudio);
    $('audioPlayBtn').addEventListener('click', toggleAudio);
    $('audioList').addEventListener('click', function (e) {
      var item = e.target.closest ? e.target.closest('.ap-item') : null;
      if (!item) return;
      var idx = parseInt(item.getAttribute('data-index'), 10);
      if (isNaN(idx) || !sounds[idx]) return;
      if (idx === audioIdx && audioLoadedIdx === idx) {
        if (audioIsPlaying()) pauseAudio(); else playAudio();
      } else {
        loadAudioTrack(idx, true);
      }
      if (item.scrollIntoView) {
        try { item.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ }
      }
    });
    (function wireWave() {
      var wave = $('audioWave');
      var dragging = false;
      wave.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        dragging = true;
        if (wave.setPointerCapture) { try { wave.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } }
        seekFromPointer(e);
      });
      wave.addEventListener('pointermove', function (e) { if (dragging) seekFromPointer(e); });
      ['pointerup', 'pointercancel'].forEach(function (t) {
        wave.addEventListener(t, function () { dragging = false; });
      });
      wave.addEventListener('keydown', function (e) {
        var s = currentSound();
        if (!s) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          var el = ensureAudio();
          var dur = isFinite(el.duration) && el.duration > 0 ? el.duration : s.duration;
          var cur = (el.currentTime || 0) / dur;
          seekAudioTo(cur + (e.key === 'ArrowLeft' ? -5 : 5) / dur);
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          toggleAudio();
        }
      });
    })();

    $('layersBtn').addEventListener('click', function (e) {
      e.stopPropagation();
      if ($('layersPanel').classList.contains('open')) closeLayers(); else openLayers();
    });
    $('layersClose').addEventListener('click', closeLayers);
    $('styleGrid').addEventListener('click', function (e) {
      var opt = e.target.closest('.style-option');
      if (opt) setStyle(opt.getAttribute('data-style'), true);
    });
    $('toggleHires').addEventListener('click', function () { setHires(!state.hires, true); });
    $('toggleMarkers').addEventListener('click', function () { setPins(!state.pins, true); });
    $('toggleVoice').addEventListener('click', function () { setVoice(!state.voice, true); });
  $('updateBtn').addEventListener('click', function () {
    if (pendingUpdateUrl) {
      if (window.Android && window.Android.downloadUpdate) {
        window.Android.downloadUpdate(pendingUpdateUrl);
        $('updateStatus').textContent = 'Downloading… installer opens when ready';
      } else {
        window.open(pendingUpdateUrl, '_blank');
      }
    } else {
      checkForUpdate(true);
    }
  });
  $('toggleRoutes').addEventListener('click', function () {
    state.routes = state.routes === false;
    savePrefs();
    $('toggleRoutes').classList.toggle('on', state.routes);
    $('toggleRoutes').setAttribute('aria-checked', state.routes ? 'true' : 'false');
    if (routeLayer) { if (state.routes) routeLayer.addTo(map); else map.removeLayer(routeLayer); }
    toast(state.routes ? '🛣 Rover routes on' : '🛣 Rover routes off');
  });
  initLightbox();
  $('modelClose').addEventListener('click', function () {
    $('modelOverlay').hidden = true;
    $('modelViewer').removeAttribute('src');
  });
  $('toggleHighres').addEventListener('click', function () { setHighres(!state.highres, true); });
  $('placeDesc').addEventListener('click', function () { $('placeDesc').classList.toggle('expanded'); });
    $('aboutBtn').addEventListener('click', openAbout);
    $('aboutClose').addEventListener('click', closeAbout);
    $('aboutOverlay').addEventListener('click', function (e) { if (e.target === this) closeAbout(); });
    $('attribBtn').addEventListener('click', openAbout);

    $('zoomIn').addEventListener('click', function () { dismissHint(); map.zoomIn(0.75); });
    $('zoomOut').addEventListener('click', function () { dismissHint(); map.zoomOut(0.75); });
    $('roverBtn').addEventListener('click', function () {
      dismissHint();
      selectPlace('perseverance', { fly: true });
    });

    // Dismiss layers when clicking elsewhere on the page or map.
    document.addEventListener('click', function (e) {
      if (!$('layersPanel').classList.contains('open')) return;
      if ($('layersPanel').contains(e.target) || $('layersBtn').contains(e.target)) return;
      closeLayers();
    });

    // Keyboard shortcuts.
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea';
      if (e.key === 'Escape') {
        if ($('aboutOverlay').classList.contains('open')) { closeAbout(); e.preventDefault(); }
        else if ($('searchOverlay').classList.contains('open')) { closeSearch(); e.preventDefault(); }
        else if ($('layersPanel').classList.contains('open')) { closeLayers(); e.preventDefault(); }
        else if ($('audioPanel').classList.contains('open')) { closeAudio(); e.preventDefault(); }
        else if ($('placeCard').classList.contains('open')) { closeCard(); e.preventDefault(); }
      } else if (e.key === '/' && !typing && !$('searchOverlay').classList.contains('open')) {
        e.preventDefault();
        openSearch();
      }
    });

    // Pause when the page is hidden (app switched away, screen off).
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pauseAudio();
    });

    window.addEventListener('resize', function () {
      if (map) setTimeout(function () { map.invalidateSize(); updateZoomClasses(); }, 160);
    });

    // Fade the hint automatically, and on first pointer/touch activity.
    setTimeout(dismissHint, 8500);
    ['pointerdown', 'touchstart'].forEach(function (evt) {
      document.addEventListener(evt, function (e) {
        if (e.target && e.target.closest && e.target.closest('.hint')) return;
        setTimeout(dismissHint, 3500);
      }, { passive: true });
    });
  }

  function init() {
    document.body.classList.remove('style-natural', 'style-vivid', 'style-mono');
    document.body.classList.add('style-' + state.style);
    Array.prototype.forEach.call($('styleGrid').querySelectorAll('.style-option'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-style') === state.style);
    });
    $('toggleHires').classList.toggle('on', state.hires);
    $('toggleHires').setAttribute('aria-checked', state.hires ? 'true' : 'false');
    $('toggleMarkers').classList.toggle('on', state.pins);
    $('toggleMarkers').setAttribute('aria-checked', state.pins ? 'true' : 'false');
    $('toggleVoice').classList.toggle('on', state.voice);
    setTimeout(function () { checkForUpdate(false); }, 2500);
    if ($('toggleHighres')) { $('toggleHighres').classList.toggle('on', !!state.highres); $('toggleHighres').setAttribute('aria-checked', state.highres ? 'true' : 'false'); }
    if ($('toggleRoutes')) { $('toggleRoutes').classList.toggle('on', state.routes !== false); $('toggleRoutes').setAttribute('aria-checked', state.routes !== false ? 'true' : 'false'); }
    $('toggleVoice').setAttribute('aria-checked', state.voice ? 'true' : 'false');

    initMap();
    buildSoundUi();
    wireEvents();
    // Autoplay Debussy at 30% in the background at startup
    // (panel stays closed; the Sounds button shows the playing state).
    // WebView allows this via setMediaPlaybackRequiresUserGesture(false).
    if (sounds.length) loadAudioTrack(Math.max(0, sounds.findIndex(function (x) { return x.ambient; })), true);

    // Developer diagnostics for WebView logcat.
    window.addEventListener('error', function (e) {
      console.error('MercuryAtlas JS error: ' + e.message + ' @ ' + e.filename + ':' + e.lineno);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
