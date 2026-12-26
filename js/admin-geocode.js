/* ============================================================
   js/admin-geocode.js — поиск координат для админки razum-remont

   ЗАЧЕМ: ключ Яндекс.Геокодера отдаёт 403 "Invalid api key"
   (загрузчик JS API при этом грузится с 200, поэтому ошибка выглядела
   как безадресная "Ошибка геокодера"). Геокодер переведён на OSM:
     • Photon  https://photon.komoot.io/api      — без ключа, CORS *
     • Nominatim https://nominatim.openstreetmap.org/search — без ключа
   Оба опрашиваются параллельно, результаты сливаются и ранжируются.

   ГЛАВНАЯ ФИЧА: координаты из 2ГИС можно просто ВСТАВИТЬ в поле адреса
   (или в поле широты) — сеть не нужна:
       56.778761, 60.958381
       56.778761 60.958381
       56,778761; 60,958381
       56°46'43.5"N 60°57'30.2"E
       https://2gis.ru/ekaterinburg/firm/...?m=60.958381%2C56.778761/16
       https://yandex.ru/maps/?ll=60.958381%2C56.778761&z=17
       https://www.google.com/maps/@56.778761,60.958381,17z
   Порядок «долгота, широта» распознаётся и переворачивается автоматически.

   Подключение: <script src="js/admin-geocode.js"></script> в конце <body>.
   Модуль сам находит блоки .geo-row/.geo-status, вешает обработчики,
   создаёт список вариантов и стили — разметку менять не нужно.
   ============================================================ */
(function () {
    'use strict';

    /* ---------- НАСТРОЙКИ ---------- */
    // Рабочий ключ Яндекс.Геокодера (если появится) — вписать сюда, станет 3-м провайдером.
    // Пусто = Яндекс не используется (текущий ключ отдаёт 403 Invalid api key).
    const YANDEX_APIKEY = '';

    const BIAS = { lat: 56.8389, lng: 60.6057 }; // Екатеринбург — мягкий приоритет близких результатов
    const TIMEOUT = 10000;                     // таймаут на провайдера, мс
    const MAX_RESULTS = 6;                     // сколько вариантов показывать
    const SWAP_KM = 300;                       // порог эвристики переворота координат

    const $g = id => document.getElementById(id);
    const lists = new WeakMap();               // statusEl -> контейнер вариантов
    const cache = new Map();                   // запрос -> результаты (в рамках сеанса)
    let stylesDone = false;
    let ymapsPromise = null;

    /* ---------- РАСПОЗНАВАНИЕ КООРДИНАТ ---------- */
    function distKm(aLat, aLng, bLat, bLng) {
        const dx = (aLng - bLng) * Math.cos((aLat + bLat) / 2 * Math.PI / 180) * 111.32;
        const dy = (aLat - bLat) * 110.57;
        return Math.sqrt(dx * dx + dy * dy);
    }

    function makeResult(lat, lng, source) {
        if (!isFinite(lat) || !isFinite(lng)) return null;
        if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        return { lat: lat, lng: lng, swapped: false, source: source };
    }

    // автоопределение порядка «широта, долгота» / «долгота, широта»
    function autoOrder(a, b, source) {
        let lat = a, lng = b, swapped = false;
        if (Math.abs(a) > 90 && Math.abs(b) <= 90) { lat = b; lng = a; swapped = true; }
        else if (Math.abs(a) <= 90 && Math.abs(b) <= 90) {
            const direct = distKm(a, b, BIAS.lat, BIAS.lng);
            const reverse = distKm(b, a, BIAS.lat, BIAS.lng);
            if (direct > SWAP_KM && reverse < SWAP_KM) { lat = b; lng = a; swapped = true; }
        }
        const r = makeResult(lat, lng, source);
        if (r) r.swapped = swapped;
        return r;
    }

    function dmsToDeg(d, m, s, hemi) {
        let v = Math.abs(parseFloat(d)) + (parseFloat(m) || 0) / 60 + (parseFloat(s) || 0) / 3600;
        if (/[SWЮЗ]/i.test(hemi || '')) v = -v;
        return v;
    }

    function parseCoords(raw) {
        if (!raw) return null;
        const s = String(raw).replace(/\u00A0/g, ' ').trim();
        let m;

        // 1) ссылки карт
        const urlMatch = s.match(/https?:\/\/\S+/i);
        if (urlMatch) {
            const u = urlMatch[0];
            // 2ГИС m=, Яндекс ll=/center=/whatshere[point]= -> долгота, широта
            m = u.match(/[?&](?:m|ll|center|whatshere(?:%5B|\[)point(?:%5D|\]))=(-?\d+(?:\.\d+)?)(?:%2C|,)(-?\d+(?:\.\d+)?)/i);
            if (m) return autoOrder(parseFloat(m[2]), parseFloat(m[1]), 'ссылка карты');
            // Google @lat,lng и !3dlat!4dlng
            m = u.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) || u.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
            if (m) return autoOrder(parseFloat(m[1]), parseFloat(m[2]), 'ссылка карты');
            // просто /56.778761,60.958381 в пути
            m = u.match(/\/(-?\d{1,3}\.\d{3,})(?:%2C|,)(-?\d{1,3}\.\d{3,})/);
            if (m) return autoOrder(parseFloat(m[1]), parseFloat(m[2]), 'ссылка карты');
        }

        // 2) градусы-минуты-секунды: 56°46'43.5"N 60°57'30.2"E
        const dms = /(-?\d{1,3})[°:\s]\s*(\d{1,2})['′:\s]\s*(\d{1,2}(?:[.,]\d+)?)["″]?\s*([NSEWНСВЗЮЗ])?/gi;
        const found = [];
        while ((m = dms.exec(s)) !== null) found.push(dmsToDeg(m[1], m[2], m[3], m[4]));
        if (found.length >= 2) return autoOrder(found[0], found[1], 'градусы/минуты/секунды');

        // 3) два десятичных числа (у координат из 2ГИС всегда есть дробная часть)
        m = s.match(/(-?\d{1,3}\.\d{3,})\s*[,;\/\s]\s*(-?\d{1,3}\.\d{3,})/);
        if (m) {
            let lat = parseFloat(m[1]), lng = parseFloat(m[2]);
            if (/[,;]\s*-?\d/.test(s) === false && /[SW]/i.test(s)) { lat = -Math.abs(lat); lng = -Math.abs(lng); }
            return autoOrder(lat, lng, 'вставленные координаты');
        }

        // 4) десятичная запятая: 56,778761; 60,958381
        m = s.match(/(-?\d{1,3},\d{3,})\s*[;\s]\s*(-?\d{1,3},\d{3,})/);
        if (m) return autoOrder(parseFloat(m[1].replace(',', '.')), parseFloat(m[2].replace(',', '.')), 'вставленные координаты');

        return null;
    }

    const fmt = (lat, lng) => lat.toFixed(6) + ', ' + lng.toFixed(6);

    /* ---------- ПРОВАЙДЕРЫ ---------- */
    async function fetchJson(url) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
        try {
            const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return await r.json();
        } catch (e) {
            throw new Error(e.name === 'AbortError' ? 'таймаут' : (e.message || 'сеть'));
        } finally {
            clearTimeout(timer);
        }
    }

    function photonLabel(p) {
        const parts = [];
        if (p.name) parts.push(p.name);
        const street = [p.street, p.housenumber].filter(Boolean).join(', ');
        if (street && street !== p.name) parts.push(street);
        const city = p.city || p.locality || p.district || p.state;
        if (city && parts.indexOf(city) === -1) parts.push(city);
        return parts.join(' · ') || 'без названия';
    }

    async function photon(q) {
        const url = 'https://photon.komoot.io/api/?limit=6&lat=' + BIAS.lat + '&lon=' + BIAS.lon + '&q=' + encodeURIComponent(q);
        const j = await fetchJson(url);
        return (j.features || []).map(f => {
            const p = f.properties || {};
            const c = (f.geometry && f.geometry.coordinates) || [0, 0];
            return {
                lat: c[1], lng: c[0], label: photonLabel(p),
                house: p.housenumber || '', street: p.street || '',
                city: p.city || p.locality || p.district || '', source: 'OSM·Photon'
            };
        });
    }

    async function nominatim(q) {
        const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&dedupe=1&accept-language=ru&q=' + encodeURIComponent(q);
        const j = await fetchJson(url);
        return (Array.isArray(j) ? j : []).map(o => {
            const a = o.address || {};
            return {
                lat: parseFloat(o.lat), lng: parseFloat(o.lon), label: o.display_name || '',
                house: a.house_number || '', street: a.road || '',
                city: a.city || a.town || a.village || a.suburb || '', source: 'OSM·Nominatim'
            };
        });
    }

    function ensureYmaps() {
        if (!YANDEX_APIKEY) return Promise.reject(new Error('ключ не задан'));
        if (window.ymaps && window.ymaps.geocode) return Promise.resolve(window.ymaps);
        if (ymapsPromise) return ymapsPromise;
        ymapsPromise = new Promise((resolve, reject) => {
            let done = false;
            const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('таймаут')); } }, TIMEOUT);
            const s = document.createElement('script');
            s.src = 'https://api-maps.yandex.ru/2.1/?apikey=' + YANDEX_APIKEY + '&lang=ru_RU';
            s.async = true;
            s.onload = () => {
                if (window.ymaps && window.ymaps.ready) {
                    window.ymaps.ready(() => {
                        if (done) return;
                        done = true; clearTimeout(timer);
                        if (window.ymaps.geocode) resolve(window.ymaps);
                        else reject(new Error('geocode недоступен (проверь ключ)'));
                    });
                } else if (!done) { done = true; clearTimeout(timer); reject(new Error('ymaps не загрузился')); }
            };
            s.onerror = () => { if (!done) { done = true; clearTimeout(timer); reject(new Error('сеть')); } };
            document.head.appendChild(s);
        });
        return ymapsPromise;
    }

    async function yandex(q) {
        const ym = await ensureYmaps();
        const res = await ym.geocode(q, { results: 5 });
        const out = [];
        res.geoObjects.each(o => {
            const c = o.geometry.getCenter();
            const md = o.metaDataProperty && o.metaDataProperty.GeocoderMetaData;
            const comp = (md && md.Address && md.Address.Components) || [];
            const pick = kinds => {
                const c2 = comp.find(x => kinds.indexOf(x.kind) !== -1);
                return c2 ? c2.name : '';
            };
            out.push({
                lat: c[0], lng: c[1],
                label: (md && md.text) || o.getAddressLine() || '',
                house: pick(['house']), street: pick(['street']), city: pick(['locality']),
                source: 'Яндекс'
            });
        });
        return out;
    }

    /* ---------- РАНЖИРОВАНИЕ / СЛИЯНИЕ ---------- */
    const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е');

    function scoreOf(r, q) {
        const query = norm(q);
        const numbers = query.match(/\b\d{1,3}[а-яa-z]?\b/g) || [];
        let s = 0;
        if (r.house && numbers.indexOf(norm(r.house)) !== -1) s += 6;
        if (r.street && query.indexOf(norm(r.street).replace(/^улица\s+/, '')) !== -1) s += 3;
        if (r.city && query.indexOf(norm(r.city)) !== -1) s += 2;
        if (r.house) s += 1;
        s -= Math.min(2, distKm(r.lat, r.lng, BIAS.lat, BIAS.lng) / 100);
        return s;
    }

    function mergeResults(list, q) {
        const seen = new Set(), out = [];
        list.forEach(r => {
            if (!r || !isFinite(r.lat) || !isFinite(r.lng)) return;
            if (Math.abs(r.lat) > 90 || Math.abs(r.lng) > 180) return;
            const key = r.lat.toFixed(5) + ',' + r.lng.toFixed(5);
            if (seen.has(key)) return;
            seen.add(key);
            r.score = scoreOf(r, q);
            out.push(r);
        });
        out.sort((a, b) => b.score - a.score);
        return out;
    }

    async function geocodeSearch(q) {
        const key = norm(q).trim();
        if (cache.has(key)) return cache.get(key);
        const providers = [['Photon', photon], ['Nominatim', nominatim]];
        if (YANDEX_APIKEY) providers.push(['Яндекс', yandex]);
        const settled = await Promise.allSettled(providers.map(p => p[1](q)));
        let raw = [];
        const errors = [];
        settled.forEach((s, i) => {
            if (s.status === 'fulfilled') raw = raw.concat(s.value || []);
            else errors.push(providers[i][0] + ': ' + (s.reason && s.reason.message ? s.reason.message : 'ошибка'));
        });
        const merged = mergeResults(raw, q);
        const result = { list: merged, errors: errors };
        if (merged.length) cache.set(key, result);
        return result;
    }

    // совместимость со старым вызовом: вернуть лучшую точку
    async function geocodeAddress(addr) {
        const c = parseCoords(addr);
        if (c) return { lat: c.lat, lng: c.lng };
        const r = await geocodeSearch(String(addr || '').trim());
        if (!r.list.length) throw new Error(r.errors.join('; ') || 'notfound');
        return { lat: r.list[0].lat, lng: r.list[0].lng };
    }

    /* ---------- UI: статус, список вариантов, стили ---------- */
    function injectStyles() {
        if (stylesDone) return;
        stylesDone = true;
        const st = document.createElement('style');
        st.textContent =
            '.geo-results{display:flex;flex-direction:column;gap:6px;margin-top:8px;}' +
            '.geo-res{text-align:left;background:#1a1a1a;border:1px solid #3a3a3a;color:#ccc;border-radius:6px;' +
            'padding:7px 10px;font-family:inherit;font-size:12px;cursor:pointer;transition:.2s;width:100%;}' +
            '.geo-res:hover{border-color:var(--primary-color,#4a90e2);color:#fff;}' +
            '.geo-res.active{border-color:var(--primary-color,#4a90e2);background:rgba(74,144,226,.12);color:#fff;}' +
            '.geo-res b{color:var(--accent-color,#f5a623);font-weight:600;}' +
            '.geo-res span{color:#888;}';
        document.head.appendChild(st);
    }

    function setStatus(statusEl, msg, cls) {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = 'geo-status ' + (cls || '');
    }

    function listBox(statusEl) {
        if (!statusEl) return null;
        if (lists.has(statusEl)) return lists.get(statusEl);
        const box = document.createElement('div');
        box.className = 'geo-results';
        statusEl.parentNode.insertBefore(box, statusEl.nextSibling);
        lists.set(statusEl, box);
        return box;
    }

    function clearResults(statusEl) {
        const box = lists.get(statusEl);
        if (box) box.innerHTML = '';
    }

    function renderResults(statusEl, items, latEl, lngEl) {
        const box = listBox(statusEl);
        if (!box) return;
        box.innerHTML = '';
        items.forEach((r, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'geo-res' + (i === 0 ? ' active' : '');
            b.innerHTML = '<b>' + fmt(r.lat, r.lng) + '</b> — ' + escapeHtml(r.label || 'без адреса') +
                ' <span>· ' + escapeHtml(r.source) + '</span>';
            b.addEventListener('click', () => {
                applyCoords(latEl, lngEl, r.lat, r.lng);
                box.querySelectorAll('.geo-res').forEach(x => x.classList.remove('active'));
                b.classList.add('active');
                setStatus(statusEl, '✅ Выбран вариант: ' + (r.label || fmt(r.lat, r.lng)), 'ok');
            });
            box.appendChild(b);
        });
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function applyCoords(latEl, lngEl, lat, lng) {
        if (latEl) latEl.value = lat.toFixed(6);
        if (lngEl) lngEl.value = lng.toFixed(6);
    }

    /* ---------- ГЛАВНЫЙ СЦЕНАРИЙ КНОПКИ «НАЙТИ» ---------- */
    async function runGeocode(addrEl, latEl, lngEl, statusEl, btnEl) {
        const raw = (addrEl && addrEl.value || '').trim();
        clearResults(statusEl);
        if (!raw) { setStatus(statusEl, 'Введите адрес или вставьте координаты из 2ГИС: 56.778761, 60.958381', 'err'); return; }

        const c = parseCoords(raw);
        if (c) {
            applyCoords(latEl, lngEl, c.lat, c.lng);
            setStatus(statusEl, '✅ Координаты распознаны (' + c.source + '): ' + fmt(c.lat, c.lng) +
                (c.swapped ? ' — порядок был «долгота, широта», поменял местами' : ''), 'ok');
            return;
        }

        const old = btnEl ? btnEl.textContent : '';
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Ищу…'; }
        setStatus(statusEl, 'Ищу адрес в OpenStreetMap…', 'load');
        try {
            const r = await geocodeSearch(raw);
            if (!r.list.length) {
                setStatus(statusEl, 'Не нашёл' + (r.errors.length ? ' (' + r.errors.join('; ') + ')' : '') +
                    '. Уточни адрес: город, улица, дом. Или вставь координаты из 2ГИС: 56.778761, 60.958381', 'err');
                return;
            }
            const best = r.list[0];
            applyCoords(latEl, lngEl, best.lat, best.lng);
            renderResults(statusEl, r.list.slice(0, MAX_RESULTS), latEl, lngEl);
            setStatus(statusEl, '✅ ' + (best.label || fmt(best.lat, best.lng)) + ' — координаты подставлены.' +
                (r.list.length > 1 ? ' Ниже другие варианты, если это не тот дом.' : '') +
                (r.errors.length ? ' [' + r.errors.join('; ') + ']' : ''), 'ok');
        } catch (e) {
            setStatus(statusEl, 'Сбой поиска: ' + (e.message || e) + '. Вставь координаты из 2ГИС вручную.', 'err');
        } finally {
            if (btnEl) { btnEl.disabled = false; btnEl.textContent = old; }
        }
    }

    /* ---------- ПРИВЯЗКА К ПОЛЯМ ---------- */
    function bindGeocode(btnId, addrId, latId, lngId, statusId) {
        const btn = $(btnId), addr = $(addrId), lat = $(latId), lng = $(lngId), status = $(statusId);
        if (!btn || !addr || !lat || !lng) return;
        injectStyles();
        listBox(status);

        addr.placeholder = 'Екатеринбург, ул. Мира, 10 — или вставь координаты 56.778761, 60.958381';

        // клон кнопки снимает старые слушатели (в т.ч. прежний яндексовый) — двойного поиска не будет
        let button = btn;
        if (btn.dataset.geoBound !== '2') {
            button = btn.cloneNode(true);
            button.dataset.geoBound = '2';
            btn.parentNode.replaceChild(button, btn);
            button.addEventListener('click', () => runGeocode(addr, lat, lng, status, button));
        }

        if (addr.dataset.geoBound === '2') return;
        addr.dataset.geoBound = '2';

        const tryCoords = () => {
            const c = parseCoords(addr.value);
            if (!c) return false;
            applyCoords(lat, lng, c.lat, c.lng);
            clearResults(status);
            setStatus(status, '✅ Координаты из вставки: ' + fmt(c.lat, c.lng) +
                (c.swapped ? ' (порядок «долгота, широта» перевёрнут)' : ''), 'ok');
            return true;
        };

        let timer = null;
        addr.addEventListener('paste', () => setTimeout(tryCoords, 0));
        addr.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(tryCoords, 250);
        });

        // вставка пары координат прямо в поле широты/долготы
        [lat, lng].forEach(el => {
            el.addEventListener('paste', ev => {
                const text = (ev.clipboardData || window.clipboardData).getData('text');
                const c = parseCoords(text);
                if (!c) return;
                ev.preventDefault();
                applyCoords(lat, lng, c.lat, c.lng);
                setStatus(status, '✅ Координаты из вставки: ' + fmt(c.lat, c.lng), 'ok');
            });
        });
        lat.addEventListener('change', () => {
            const c = parseCoords(lat.value);
            if (c) { applyCoords(lat, lng, c.lat, c.lng); setStatus(status, '✅ Координаты распознаны: ' + fmt(c.lat, c.lng), 'ok'); }
        });
    }

    /* ---------- АВТОПОИСК БЛОКОВ И СТАРТ ---------- */
    function boot() {
        injectStyles();
        // fMapGeoStatus -> fMapGeoBtn / fMapAddr / fMapLat / fMapLng и т.д.
        document.querySelectorAll('.geo-status').forEach(st => {
            if (!st.id || !/GeoStatus$/.test(st.id)) return;
            const base = st.id.replace(/GeoStatus$/, '');
            bindGeocode(base + 'GeoBtn', base + 'Addr', base + 'Lat', base + 'Lng', st.id);
        });
        // перекрываем старые функции из inline-скрипта, если они ещё там остались
        window.bindGeocode = bindGeocode;
        window.runGeocode = runGeocode;
        window.geocodeAddress = geocodeAddress;
        window.ensureYmaps = ensureYmaps;
        window.RRGEO = { parseCoords: parseCoords, search: geocodeSearch, providers: { photon: photon, nominatim: nominatim, yandex: yandex } };
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();