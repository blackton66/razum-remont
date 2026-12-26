/* ============================================================
   js/gallery-review.js — отзыв клиента в модалке галереи
   Подключается на flooring/gallery.html и electrical/gallery.html.

   Откуда берётся отзыв:
     1) project.reviewId из data/gallery-<раздел>.json;
     2) если поля нет — маркер из data/map.json с парой
        gallery.section + gallery.project (связь, проставленная
        на карте, видна и в галерее).
   Сам отзыв — из data/reviews.json.

   Модуль также правит раскладку модалки: фото ужато в доступную
   высоту (flex + max-height:100%), иначе блок отзыва налезал на снимок.
   ============================================================ */
(function () {
    'use strict';

    const SECTION = /\/electrical\//i.test(location.pathname) ? 'electrical' : 'flooring';
    const BASE = '../data/';
    const state = { reviews: [], markers: [], projects: [], ready: null };
    let box = null;
    let lastId = null;
    let styled = false;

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

    function styles() {
        if (styled) return;
        styled = true;
        const st = document.createElement('style');
        st.textContent =
            /* --- раскладка модалки: фото занимает всё доступное место, отзыв не налезает --- */
            '#projectModal .modal-content{max-height:92vh;overflow:hidden;}' +
            '#projectModal .modal-header{flex:0 0 auto;}' +
            '#projectModal .slider-container{flex:1 1 auto;min-height:0;overflow:hidden;}' +
            '#projectModal .slider-img{max-height:100%;max-width:100%;width:auto;height:auto;object-fit:contain;}' +
            '#projectModal .gr-review{flex:0 0 auto;}' +
            /* --- сам блок отзыва --- */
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
            '.gr-review::-webkit-scrollbar{width:9px;}' +
            '.gr-review::-webkit-scrollbar-track{background:#141414;border-radius:6px;}' +
            '.gr-review::-webkit-scrollbar-thumb{background:#3a3a3a;border-radius:6px;border:2px solid #141414;}' +
            '.gr-review::-webkit-scrollbar-thumb:hover{background:var(--primary-color);}' +
            '@media (max-width:768px){' +
            '#projectModal .modal-content{max-height:94vh;}' +
            '.gr-review{padding:12px 18px 14px;max-height:42vh;}' +
            '.gr-date{margin-left:0;}' +
            '.gr-text{font-size:13px;}' +
            '}';
        document.head.appendChild(st);
    }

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
        const p = currentProject();
        if (p) renderReview(p); else dropBox();
    }

    async function decorateCards() {
        await loadAll();
        styles();
        document.querySelectorAll('.project-card').forEach(card => {
            const pid = parseInt(card.dataset.projectId, 10);
            if (!isFinite(pid) || reviewIdFor(pid) == null) return;
            const tags = card.querySelector('.project-tags');
            if (!tags || tags.querySelector('.gr-card-badge')) return;
            const b = document.createElement('span');
            b.className = 'gr-card-badge';
            b.textContent = '⭐ есть отзыв';
            tags.appendChild(b);
        });
    }

    function init() {
        const modal = document.getElementById('projectModal');
        const grid = document.getElementById('galleryGrid');
        if (!modal || !grid) return;

        styles(); // раскладку правим сразу, даже если у объекта нет отзыва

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