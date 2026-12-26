/* ============================================================
   js/gallery-review.js — публичная галерея: единая шапка объекта,
   честный показ фото в модалке и отзыв клиента.
   Подключается на flooring/gallery.html и electrical/gallery.html.

   ШАПКА ОБЪЕКТА = 3 поля, единообразно на карточке и в модалке:
     1) название; 2) адрес; 3) площадь — плашки всегда в две строки.

   МОДАЛКА ФОТО:
     • снимок НЕ увеличивается выше оригинала и НЕ кадрируется:
       вписывается целиком (object-fit:contain, width/height:auto);
     • режим «100%» — оригинал в натуральную величину со скроллом;
     • двойной клик по фото переключает «вписать / 100%»;
     • индикатор показывает размер оригинала и текущий масштаб.

   ОТЗЫВ: project.reviewId, иначе маркер map.json (section+project);
   текст — из data/reviews.json.
   ============================================================ */
(function () {
    'use strict';

    const SECTION = /\/electrical\//i.test(location.pathname) ? 'electrical' : 'flooring';
    const BASE = '../data/';
    const state = { reviews: [], markers: [], projects: [], ready: null };
    let box = null;
    let lastId = null;
    let styled = false;
    let wrap = null;
    let zoomMode = 'fit';

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function getJSON(url, fallback) {
        return fetch(url, { cache: 'no-store' })
            .then(r => r.ok ? r.json() : fallback)
            .catch(() => fallback);
    }

    function loadAll() {
        if (state.ready) return state.ready;
        state.ready = Promise.all([
            getJSON(BASE + 'reviews.json', []),
            getJSON(BASE + 'map.json', { objects: [] }),
            getJSON(BASE + 'gallery-' + SECTION + '.json', { projects: [] })
        ]).then(res => {
            state.reviews = Array.isArray(res[0]) ? res[0] : [];
            state.markers = (res[1] && res[1].objects) || [];
            state.projects = (res[2] && res[2].projects) || [];
            return state;
        });
        return state.ready;
    }

    /* ---------- ЕДИНЫЙ ФОРМАТ ПЛОЩАДИ И АДРЕСА ---------- */
    function parseArea(v) {
        const n = parseFloat(String(v == null ? '' : v).replace(',', '.').replace(/[^\d.]/g, ''));
        return (isFinite(n) && n > 0) ? Math.round(n * 10) / 10 : null;
    }
    function fmtArea(v) {
        const n = parseArea(v);
        if (n == null) return '';
        return (Number.isInteger(n) ? String(n) : String(n).replace('.', ',')) + ' м²';
    }
    function deriveArea(title) {
        const m = String(title || '').match(/(\d+(?:[.,]\d+)?)\s*(?:м²|м2|мкв|кв\.?\s*м|м\.?\s*кв)/i);
        return m ? parseArea(m[1]) : null;
    }

    const STREET_RE = /(ул(?:ица)?\.?|улица|проспект|пр-т|переулок|пер\.|бульвар|шоссе|тракт)\s/i;
    const PLACE_RE = /\b(жк|кп|мкр\.?|микрорайон|пос\.?|посёлок|поселок|деревня|село|снт)\b/i;
    const STREET_KIND_SRC = 'ул(?:ица)?\\.?|улица|проспект|пр-т|переулок|пер\\.|бульвар|шоссе|тракт';

    function deriveAddress(title) {
        let t = String(title || '').replace(/\s+/g, ' ').replace(/[>»]+\s*$/, '').trim();
        t = t.replace(/\d+(?:[.,]\d+)?\s*(?:м²|м2|мкв)/gi, '');
        t = t.replace(/\b(ул|пр|пер|мкр|пос)\.\s*/gi, '$1 ');
        t = t.replace(/\s+\./g, '.').replace(/\.\s*/g, '.').replace(/\s+,/g, ',').trim();
        const parts = t.split(/[.;]/).map(s => s.trim()).filter(Boolean);
        let base = parts.find(s => STREET_RE.test(s)) || parts.find(s => PLACE_RE.test(s)) || '';
        if (!base) return '';
        const isStreet = STREET_RE.test(base);
        const cut = base.search(isStreet ? STREET_RE : PLACE_RE);
        if (cut > 0) base = base.slice(cut);
        base = base.replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim();
        if (isStreet) {
            base = base.replace(new RegExp('^(?:' + STREET_KIND_SRC + ')\\s+(.+?)\\s+(\\d+\\s*[а-яa-z]?(?:\\s*к\\d+)?(?:\\/\\d+)?)$', 'i'),
                (m, name, house) => 'улица ' + name.replace(/[,\s]+$/, '') + ', ' + house.replace(/\s+/g, ' '));
            base = base.replace(/^ул\.?\s+/i, 'улица ').replace(/^Улица\s+/, 'улица ');
            if (!/екатеринбург|бер[её]зовск|верхн\w*\s+пышм|среднеуральск|первоуральск/i.test(t)) base = 'Екатеринбург, ' + base;
        }
        return base;
    }

    function metaOf(p) {
        if (!p) return { address: '', area: '' };
        return {
            address: (p.address || '').trim() || deriveAddress(p.title),
            area: fmtArea(p.area != null ? p.area : deriveArea(p.title))
        };
    }

    function metaChips(m) {
        let html = '';
        if (m.address) html += '<span class="gr-chip addr" title="Адрес объекта">📍 ' + esc(m.address) + '</span>';
        if (m.area) html += '<span class="gr-chip area" title="Площадь помещения">📐 ' + esc(m.area) + '</span>';
        return html;
    }

    /* ---------- ОТЗЫВ ---------- */
    function reviewIdFor(projectId) {
        const p = state.projects.find(x => x.id === projectId);
        if (p && p.reviewId != null && p.reviewId !== '') return p.reviewId;
        const m = state.markers.find(o => o.gallery && o.gallery.section === SECTION && o.gallery.project === projectId);
        return (m && m.reviewId != null && m.reviewId !== '') ? m.reviewId : null;
    }

    function reviewOf(projectId) {
        const id = reviewIdFor(projectId);
        if (id == null) return null;
        return state.reviews.find(r => String(r.id) === String(id)) || null;
    }

    function catName(c) {
        return { flooring: 'Полы', electric: 'Электрика', complex: 'Комплекс' }[c] || '';
    }

    function stars(n) {
        const v = Math.max(1, Math.min(5, parseInt(n, 10) || 5));
        return '★'.repeat(v) + '☆'.repeat(5 - v);
    }

    /* ---------- СТИЛИ ---------- */
    function styles() {
        if (styled) return;
        styled = true;
        const st = document.createElement('style');
        st.textContent =
            /* --- раскладка модалки --- */
            '#projectModal .modal-content{max-height:92vh;overflow:hidden;}' +
            '#projectModal .modal-header{flex:0 0 auto;flex-wrap:wrap;align-items:flex-start;}' +
            '#projectModal .slider-container{flex:1 1 auto;min-height:0;overflow:hidden;padding:10px 0;}' +
            '#projectModal .gr-review{flex:0 0 auto;}' +
            /* --- область фото: вписываем, не растягиваем, не кропаем --- */
            '.rr-zoomwrap{flex:1 1 auto;min-width:0;min-height:0;display:flex;overflow:hidden;padding:0 70px;}' +
            '#projectModal .rr-zoomwrap .slider-img{margin:auto;max-width:100%;max-height:100%;' +
            'width:auto;height:auto;object-fit:contain;user-select:none;}' +
            '#projectModal .rr-zoomwrap.rr-zoomed{overflow:auto;}' +
            '#projectModal .rr-zoomwrap.rr-zoomed .slider-img{max-width:none;max-height:none;}' +
            /* --- панель зума и инфо --- */
            '.rr-zoombar{position:absolute;top:10px;right:78px;display:flex;gap:6px;align-items:center;z-index:6;}' +
            '.rr-zbtn{background:rgba(0,0,0,.6);border:1px solid #444;color:#ccc;border-radius:6px;' +
            'padding:4px 10px;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit;transition:.2s;}' +
            '.rr-zbtn:hover{border-color:var(--primary-color);color:#fff;}' +
            '.rr-zbtn.on{border-color:var(--primary-color);color:var(--primary-color);}' +
            '.rr-zinfo{background:rgba(0,0,0,.6);border:1px solid #333;border-radius:6px;padding:4px 9px;' +
            'font-size:11px;color:#999;font-variant-numeric:tabular-nums;}' +
            /* --- единая шапка: плашки адреса и площади всегда в две строки --- */
            '.gr-meta{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin:0 0 10px;}' +
            '#grSub{flex:1 0 100%;display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:8px;}' +
            '.gr-chip{display:inline-flex;align-items:center;max-width:100%;font-size:11px;font-weight:600;' +
            'padding:4px 11px;border-radius:20px;border:1px solid #3a3a3a;background:rgba(255,255,255,.04);' +
            'color:#bbb;line-height:1.4;white-space:normal;word-break:break-word;}' +
            '.gr-chip.addr{color:#9aa7b4;}' +
            '.gr-chip.area{color:var(--primary-color);border-color:transparent;background:rgba(127,127,127,.14);}' +
            '.project-card .gr-chip.area{background:color-mix(in srgb, var(--primary-color) 14%, transparent);}' +
            /* --- блок отзыва --- */
            '.gr-review{border-top:1px solid #333;background:#1b1b1b;padding:16px 30px 18px;' +
            'max-height:38vh;overflow-y:auto;overscroll-behavior:contain;}' +
            '.gr-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}' +
            '.gr-label{font-size:11px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;color:var(--primary-color);}' +
            '.gr-name{font-size:15px;font-weight:700;color:#fff;}' +
            '.gr-stars{color:#f5a623;letter-spacing:2px;font-size:14px;}' +
            '.gr-date{margin-left:auto;font-size:12px;color:#777;}' +
            '.gr-service{margin-top:6px;font-size:12px;color:var(--primary-color);}' +
            '.gr-text{margin-top:10px;font-size:14px;line-height:1.6;color:#c9c9c9;white-space:pre-wrap;}' +
            '.gr-foot{margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:12px;color:#666;}' +
            '.gr-link{color:var(--primary-color);text-decoration:none;font-weight:600;}' +
            '.gr-link:hover{text-decoration:underline;}' +
            '.gr-card-badge{font-size:11px;padding:4px 10px;border-radius:4px;background:rgba(245,166,35,.14);color:#f5a623;}' +
            /* --- скроллбары в палитре сайта --- */
            '.gr-review::-webkit-scrollbar,.rr-zoomwrap::-webkit-scrollbar{width:10px;height:10px;}' +
            '.gr-review::-webkit-scrollbar-track,.rr-zoomwrap::-webkit-scrollbar-track{background:#141414;border-radius:6px;}' +
            '.gr-review::-webkit-scrollbar-thumb,.rr-zoomwrap::-webkit-scrollbar-thumb{background:#3a3a3a;border-radius:6px;border:2px solid #141414;}' +
            '.gr-review::-webkit-scrollbar-thumb:hover,.rr-zoomwrap::-webkit-scrollbar-thumb:hover{background:var(--primary-color);}' +
            '@media (max-width:768px){' +
            '#projectModal .modal-content{max-height:94vh;}' +
            '.rr-zoomwrap{padding:0 46px;}' +
            '.rr-zoombar{right:52px;top:6px;}' +
            '.gr-review{padding:12px 18px 14px;max-height:42vh;}' +
            '.gr-date{margin-left:0;}' +
            '.gr-text{font-size:13px;}' +
            '.gr-meta,#grSub{gap:5px;}' +
            '}';
        document.head.appendChild(st);
    }

    /* ---------- ЗУМ: вписать / 100% ---------- */
    function ensureZoomWrap() {
        const container = document.querySelector('#projectModal .slider-container');
        const img = document.getElementById('sliderImg');
        if (!container || !img) return null;
        if (wrap && wrap.isConnected) return wrap;
        wrap = document.createElement('div');
        wrap.className = 'rr-zoomwrap';
        container.insertBefore(wrap, container.firstChild);
        wrap.appendChild(img);

        const bar = document.createElement('div');
        bar.className = 'rr-zoombar';
        bar.innerHTML =
            '<button type="button" class="rr-zbtn on" data-z="fit" title="Показать целиком, без увеличения">Вписать</button>' +
            '<button type="button" class="rr-zbtn" data-z="100" title="Оригинал 1:1, со прокруткой">100%</button>' +
            '<span class="rr-zinfo" id="rrZoomInfo"></span>';
        container.appendChild(bar);
        bar.addEventListener('click', e => {
            const b = e.target.closest ? e.target.closest('[data-z]') : null;
            if (b) setZoom(b.dataset.z === '100' ? '100' : 'fit');
        });
        img.addEventListener('dblclick', () => setZoom(zoomMode === 'fit' ? '100' : 'fit'));
        img.addEventListener('load', () => {
            if (zoomMode === '100' && img.naturalWidth) img.style.width = img.naturalWidth + 'px';
            wrap.scrollTop = 0; wrap.scrollLeft = 0;
            updateZoomInfo();
        });
        window.addEventListener('resize', updateZoomInfo);
        return wrap;
    }

    function setZoom(mode) {
        zoomMode = mode;
        const img = document.getElementById('sliderImg');
        if (!wrap || !img) return;
        wrap.classList.toggle('rr-zoomed', mode === '100');
        img.style.width = (mode === '100' && img.naturalWidth) ? img.naturalWidth + 'px' : '';
        wrap.scrollTop = 0; wrap.scrollLeft = 0;
        document.querySelectorAll('.rr-zbtn').forEach(b => b.classList.toggle('on', b.dataset.z === (mode === '100' ? '100' : 'fit')));
        updateZoomInfo();
    }

    function updateZoomInfo() {
        const img = document.getElementById('sliderImg');
        const info = document.getElementById('rrZoomInfo');
        if (!img || !info) return;
        const nw = img.naturalWidth, nh = img.naturalHeight;
        if (!nw || !nh) { info.textContent = ''; return; }
        const shown = img.clientWidth || nw;
        const pct = Math.round((shown / nw) * 100);
        info.textContent = nw + '×' + nh + ' · ' + (zoomMode === '100' ? '100%' : pct + '%');
    }

    /* ---------- ШАПКА МОДАЛКИ ---------- */
    function renderHeader(p) {
        const header = document.querySelector('#projectModal .modal-header');
        if (!header) return;
        let sub = header.querySelector('#grSub');
        if (!sub) {
            sub = document.createElement('div');
            sub.id = 'grSub';
            header.appendChild(sub);
        }
        const chips = metaChips(metaOf(p));
        sub.innerHTML = chips;
        sub.style.display = chips ? '' : 'none';
    }

    /* ---------- БЛОК ОТЗЫВА ---------- */
    function ensureBox() {
        if (box && box.isConnected) return box;
        const content = document.querySelector('#projectModal .modal-content');
        if (!content) return null;
        styles();
        box = document.createElement('div');
        box.className = 'gr-review';
        box.id = 'grReview';
        content.appendChild(box);
        return box;
    }

    function dropBox() {
        if (box && box.isConnected) box.remove();
        box = null;
    }

    function renderReview(project) {
        const r = reviewOf(project.id);
        if (!r) { dropBox(); return; }
        const target = ensureBox();
        if (!target) return;
        const cat = catName(r.category);
        target.innerHTML =
            '<div class="gr-head">' +
                '<span class="gr-label">Отзыв клиента</span>' +
                '<span class="gr-name">' + esc(r.name || '') + '</span>' +
                '<span class="gr-stars">' + stars(r.stars) + '</span>' +
                '<span class="gr-date">' + esc(r.date || '') + '</span>' +
            '</div>' +
            (r.service ? '<div class="gr-service">' + esc(r.service) + (cat ? ' · ' + esc(cat) : '') + '</div>' : '') +
            '<div class="gr-text">' + esc(r.text || '') + '</div>' +
            '<div class="gr-foot">' +
                '<a class="gr-link" href="../reviews.html?review=' + encodeURIComponent(r.id) + '">Все отзывы →</a>' +
                '<span>отзыв #' + esc(r.id) + '</span>' +
            '</div>';
        target.scrollTop = 0;
    }

    function currentProject() {
        const titleEl = document.getElementById('modalTitle');
        const t = titleEl ? titleEl.textContent : '';
        if (lastId != null) {
            const p = state.projects.find(x => x.id === lastId);
            if (p && p.title === t) return p;
        }
        const byTitle = state.projects.find(x => x.title === t);
        if (byTitle) return byTitle;
        const urlId = new URLSearchParams(location.search).get('project');
        if (urlId) return state.projects.find(x => x.id === parseInt(urlId, 10)) || null;
        return lastId != null ? (state.projects.find(x => x.id === lastId) || null) : null;
    }

    async function onOpen() {
        await loadAll();
        ensureZoomWrap();
        const p = currentProject();
        if (p) { renderHeader(p); renderReview(p); }
        else { dropBox(); }
        setZoom('fit');
    }

    /* ---------- КАРТОЧКИ В СЕТКЕ: шапка + бейдж отзыва ---------- */
    async function decorateCards() {
        await loadAll();
        styles();
        document.querySelectorAll('.project-card').forEach(card => {
            const pid = parseInt(card.dataset.projectId, 10);
            if (!isFinite(pid)) return;
            const p = state.projects.find(x => x.id === pid);
            const info = card.querySelector('.project-info');
            if (info && p) {
                let meta = info.querySelector('.gr-meta');
                if (!meta) {
                    meta = document.createElement('div');
                    meta.className = 'gr-meta';
                    const h3 = info.querySelector('h3');
                    if (h3) h3.insertAdjacentElement('afterend', meta);
                    else info.prepend(meta);
                }
                meta.innerHTML = metaChips(metaOf(p));
            }
            if (p && reviewIdFor(pid) != null) {
                const tags = card.querySelector('.project-tags');
                if (tags && !tags.querySelector('.gr-card-badge')) {
                    const b = document.createElement('span');
                    b.className = 'gr-card-badge';
                    b.textContent = '⭐ есть отзыв';
                    tags.appendChild(b);
                }
            }
        });
    }

    function init() {
        const modal = document.getElementById('projectModal');
        const grid = document.getElementById('galleryGrid');
        if (!modal || !grid) return;

        styles();
        ensureZoomWrap();

        grid.addEventListener('click', e => {
            const card = e.target.closest ? e.target.closest('.project-card') : null;
            if (card) lastId = parseInt(card.dataset.projectId, 10);
        }, true);

        new MutationObserver(() => {
            if (modal.classList.contains('active')) onOpen(); else dropBox();
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });

        new MutationObserver(() => decorateCards()).observe(grid, { childList: true });

        decorateCards();
        if (modal.classList.contains('active')) onOpen();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();