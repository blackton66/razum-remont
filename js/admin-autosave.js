/* ============================================================
   js/admin-autosave.js — автоперезапись JSON прямо в репозиторий
   Подключается в admin.html (defer) после inline-скрипта.

   Что делает: после сохранения/удаления/импорта отзыва, статьи или
   маркера сам перезаписывает data/reviews.json, data/articles-*.json,
   data/map.json в выбранной папке репозитория. Скачивать и подкладывать
   файлы руками больше не нужно — остаётся только коммит.

   Папка берётся из IndexedDB ('rr-admin' / 'handles' / 'repoRoot') —
   та же, что выбирается в галерее кнопкой «📂 Выбрать папку репозитория».
   Галерея пишет свои файлы сама (js/admin-gallery.js), здесь — остальное.

   Требует Chrome/Edge и защищённого контекста (localhost или https).
   Без папки/разрешения ничего не теряется: данные живут в памяти,
   а кнопки «Скачать JSON» работают как раньше.
   ============================================================ */
(function () {
    'use strict';

    const IDB_NAME = 'rr-admin', IDB_STORE = 'handles', IDB_KEY = 'repoRoot';
    const $ = id => document.getElementById(id);
    const supported = () => typeof window.showDirectoryPicker === 'function';

    let root = null;
    let enabled = true;
    let writing = false;
    const pending = new Set();
    let timer = null;
    let lastInfo = '';

    /* ---------- IndexedDB (общий ключ с галереей) ---------- */
    function idbOpen() {
        return new Promise((res, rej) => {
            const r = indexedDB.open(IDB_NAME, 1);
            r.onupgradeneeded = () => {
                const db = r.result;
                if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
            };
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
    }
    async function idbGet(key) {
        const db = await idbOpen();
        return new Promise((res, rej) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const q = tx.objectStore(IDB_STORE).get(key);
            q.onsuccess = () => res(q.result || null);
            q.onerror = () => rej(q.error);
        });
    }
    async function idbSet(key, val) {
        const db = await idbOpen();
        return new Promise((res, rej) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(val, key);
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    }
    async function idbDel(key) {
        const db = await idbOpen();
        return new Promise((res, rej) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).delete(key);
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    }

    /* ---------- доступ к папке ---------- */
    async function permission(ask) {
        if (!root) return false;
        const opts = { mode: 'readwrite' };
        try {
            if (await root.queryPermission(opts) === 'granted') return true;
            if (!ask) return false;
            return (await root.requestPermission(opts)) === 'granted';
        } catch (e) { return false; }
    }

    async function pickFolder() {
        if (!supported()) {
            alert('Этот браузер не умеет писать файлы на диск.\nОткрой админку в Chrome или Edge (localhost или https).');
            return;
        }
        try {
            const h = await window.showDirectoryPicker({ mode: 'readwrite' });
            try { await h.getFileHandle('admin.html'); }
            catch (e) {
                if (!confirm('В этой папке нет admin.html. Это точно корень репозитория razum-remont?')) return;
            }
            root = h;
            const ok = await permission(true);
            try { await idbSet(IDB_KEY, h); } catch (e) { }
            lastInfo = ok ? 'папка подключена' : 'доступ не подтверждён';
            paint();
            if (ok) toast('✅ Автосохранение включено: ' + h.name);
        } catch (e) {
            if (e && e.name === 'AbortError') return;
            alert('Не удалось получить доступ к папке: ' + (e.message || e));
        }
    }

    async function dropFolder() {
        root = null;
        try { await idbDel(IDB_KEY); } catch (e) { }
        lastInfo = 'папка отключена';
        paint();
    }

    async function writeFile(path, text) {
        const parts = String(path).split('/').filter(Boolean);
        let dir = root;
        for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: true });
        const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
        const w = await fh.createWritable();
        await w.write(text);
        await w.close();
    }

    /* ---------- сериализация из памяти админки ---------- */
    function payloadFor(kind) {
        if (kind === 'reviews') {
            if (typeof reviews === 'undefined') return null;
            if (typeof sortReviews === 'function') sortReviews(reviews);
            return { path: 'data/reviews.json', text: JSON.stringify(reviews, null, 2), count: reviews.length };
        }
        if (kind === 'articles') {
            if (typeof adata === 'undefined' || typeof ASECTIONS === 'undefined') return null;
            if (typeof sortArticles === 'function') sortArticles(adata.articles);
            const sec = (typeof artSection !== 'undefined' && artSection) ? artSection : 'electrical';
            return { path: ASECTIONS[sec].json, text: JSON.stringify(adata, null, 2), count: (adata.articles || []).length };
        }
        if (kind === 'map') {
            if (typeof mapData === 'undefined') return null;
            const arr = (typeof normalizeMapData === 'function') ? normalizeMapData(mapData) : mapData;
            return { path: 'data/map.json', text: JSON.stringify({ objects: arr }, null, 2), count: arr.length };
        }
        return null;
    }

    /* ---------- очередь записи ---------- */
    function queue() {
        for (const k of arguments) if (k) pending.add(k);
        if (!root || !enabled) { paint(); return; }
        clearTimeout(timer);
        timer = setTimeout(flush, 450);
    }

    async function flush(force) {
        if (writing || !pending.size) return;
        if (!root || (!enabled && !force)) { pending.clear(); paint(); return; }
        if (!await permission(false)) {
            lastInfo = 'нет доступа к папке — нажми «📂 Папка»';
            pending.clear();
            paint();
            return;
        }
        writing = true;
        paint();
        const done = [], skipped = [];
        for (const kind of Array.from(pending)) {
            pending.delete(kind);
            const p = payloadFor(kind);
            if (!p) continue;
            // защита от затирания файла пустым массивом, если JSON не загрузился
            if (!p.count && !force) { skipped.push(p.path + ' (пусто — не перезаписан)'); continue; }
            try {
                await writeFile(p.path, p.text);
                done.push(p.path);
            } catch (e) {
                skipped.push(p.path + ' — ' + (e.message || e));
            }
        }
        writing = false;
        lastInfo = done.length
            ? 'записано: ' + done.join(', ')
            : (skipped.length ? skipped.join('; ') : 'нечего записывать');
        paint();
        if (done.length) toast('💾 ' + done.join(', '));
        if (skipped.length) toast('⚠️ ' + skipped.join('; '), true);
    }

    async function writeAll() {
        if (!root) { pickFolder(); return; }
        if (!await permission(true)) { lastInfo = 'доступ не выдан'; paint(); return; }
        ['reviews', 'articles', 'map'].forEach(k => pending.add(k));
        await flush(true);
    }

    /* ---------- интерфейс: пилюля статуса ---------- */
    function styles() {
        if ($('rrAutosaveStyles')) return;
        const st = document.createElement('style');
        st.id = 'rrAutosaveStyles';
        st.textContent =
            '#rrAutosave{position:fixed;right:16px;bottom:16px;z-index:9999;background:#252525;border:1px solid #3a3a3a;' +
            'border-radius:12px;padding:10px 12px;font-family:Montserrat,sans-serif;font-size:12px;color:#ccc;' +
            'box-shadow:0 8px 24px rgba(0,0,0,.5);max-width:340px;}' +
            '#rrAutosave .row{display:flex;align-items:center;gap:8px;}' +
            '#rrAutosave .dot{width:9px;height:9px;border-radius:50%;background:#dc3545;flex:0 0 auto;}' +
            '#rrAutosave.on .dot{background:#28a745;}' +
            '#rrAutosave.busy .dot{background:#f5a623;animation:rrpulse 1s infinite;}' +
            '@keyframes rrpulse{0%,100%{opacity:1}50%{opacity:.3}}' +
            '#rrAutosave b{color:#fff;font-weight:600;}' +
            '#rrAutosave .info{margin-top:6px;color:#888;font-size:11px;word-break:break-word;max-height:44px;overflow-y:auto;}' +
            '#rrAutosave .btns{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;}' +
            '#rrAutosave button{background:#1a1a1a;border:1px solid #444;color:#ccc;border-radius:6px;' +
            'padding:4px 8px;font-family:inherit;font-size:11px;cursor:pointer;transition:.2s;}' +
            '#rrAutosave button:hover{border-color:#4a90e2;color:#fff;}' +
            '#rrAutosave .info::-webkit-scrollbar{width:7px;}' +
            '#rrAutosave .info::-webkit-scrollbar-track{background:#1a1a1a;border-radius:5px;}' +
            '#rrAutosave .info::-webkit-scrollbar-thumb{background:#3a3a3a;border-radius:5px;}' +
            '#rrToast{position:fixed;right:16px;bottom:120px;z-index:10000;background:#1b1b1b;border:1px solid #3a3a3a;' +
            'border-left:3px solid #28a745;color:#ddd;border-radius:8px;padding:9px 13px;font-family:Montserrat,sans-serif;' +
            'font-size:12px;max-width:340px;opacity:0;transform:translateY(8px);transition:.25s;pointer-events:none;}' +
            '#rrToast.err{border-left-color:#f5a623;}' +
            '#rrToast.show{opacity:1;transform:translateY(0);}' +
            '@media (max-width:640px){#rrAutosave{left:12px;right:12px;max-width:none;}}';
        document.head.appendChild(st);
    }

    let toastTimer = null;
    function toast(text, isErr) {
        let t = $('rrToast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'rrToast';
            document.body.appendChild(t);
        }
        t.textContent = text;
        t.classList.toggle('err', !!isErr);
        t.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
    }

    function build() {
        if ($('rrAutosave')) return;
        styles();
        const box = document.createElement('div');
        box.id = 'rrAutosave';
        box.innerHTML =
            '<div class="row"><span class="dot"></span><span id="rrAsTitle">Автосохранение</span></div>' +
            '<div class="info" id="rrAsInfo"></div>' +
            '<div class="btns">' +
            '<button type="button" id="rrAsPick">📂 Папка</button>' +
            '<button type="button" id="rrAsToggle">⏸ Пауза</button>' +
            '<button type="button" id="rrAsAll">💾 Записать всё</button>' +
            '<button type="button" id="rrAsDrop">✕ Отключить</button>' +
            '</div>';
        document.body.appendChild(box);
        $('rrAsPick').addEventListener('click', pickFolder);
        $('rrAsDrop').addEventListener('click', dropFolder);
        $('rrAsAll').addEventListener('click', writeAll);
        $('rrAsToggle').addEventListener('click', () => {
            enabled = !enabled;
            lastInfo = enabled ? 'автосохранение включено' : 'пауза — файлы не пишутся';
            paint();
            if (enabled) queue('reviews', 'articles', 'map');
        });
        paint();
    }

    function paint() {
        const box = $('rrAutosave');
        if (!box) return;
        const on = !!root && enabled;
        box.classList.toggle('on', on);
        box.classList.toggle('busy', writing);
        $('rrAsTitle').innerHTML = writing
            ? '<b>Пишу файлы…</b>'
            : (root ? 'Автосохранение: <b>' + root.name + '</b>' + (enabled ? '' : ' (пауза)')
                    : 'Автосохранение <b>не подключено</b>');
        $('rrAsInfo').textContent = lastInfo || (root
            ? 'JSON перезаписываются сами при сохранении. Осталось коммитить.'
            : (supported() ? 'Выбери корень репозитория — и файлы будут писаться сами.'
                           : 'Нужен Chrome/Edge и localhost/https. Пока — кнопки «Скачать JSON».'));
        $('rrAsToggle').textContent = enabled ? '⏸ Пауза' : '▶ Включить';
    }

    /* ---------- перехват операций админки ---------- */
    function wrap(name, after) {
        const orig = window[name];
        if (typeof orig !== 'function' || orig.__rrAutosave) return;
        const wrapped = function () {
            const r = orig.apply(this, arguments);
            try { after.apply(this, arguments); } catch (e) { }
            return r;
        };
        wrapped.__rrAutosave = true;
        window[name] = wrapped;
    }

    function hook() {
        // формы: наш слушатель вешается после inline-обработчика, данные уже обновлены
        const rf = $('reviewForm');
        if (rf) rf.addEventListener('submit', () => queue('reviews', $('fMapLink') && $('fMapLink').checked ? 'map' : null));
        const af = $('articleForm');
        if (af) af.addEventListener('submit', () => queue('articles'));
        const mf = $('mapForm');
        if (mf) mf.addEventListener('submit', () => queue('map', 'reviews'));

        wrap('delReview', () => queue('reviews', 'map'));
        wrap('delArticle', () => queue('articles'));
        wrap('delMapMarker', () => queue('map', 'reviews'));
        wrap('addArticleCategory', () => queue('articles'));
        wrap('importReviews', () => queue('reviews'));
        wrap('importArticles', () => queue('articles'));
        wrap('importMap', () => queue('map'));
        // связь отзыв↔маркер меняется и из галереи
        wrap('syncMarkerReview', () => queue('reviews', 'map'));

        // кнопки «Скачать JSON» при подключённой папке пишут на место
        wrap('exportReviews', () => { });
        if (typeof window.exportReviews === 'function') {
            const orig = window.exportReviews;
            window.exportReviews = async function () {
                if (root && enabled && await permission(false)) { queue('reviews'); await flush(true); return; }
                return orig.apply(this, arguments);
            };
        }
        if (typeof window.exportArticles === 'function') {
            const orig = window.exportArticles;
            window.exportArticles = async function () {
                if (root && enabled && await permission(false)) { queue('articles'); await flush(true); return; }
                return orig.apply(this, arguments);
            };
        }
        if (typeof window.exportMap === 'function') {
            const orig = window.exportMap;
            window.exportMap = async function () {
                if (root && enabled && await permission(false)) { queue('map'); await flush(true); return; }
                return orig.apply(this, arguments);
            };
        }

        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                writeAll();
            }
        });
    }

    async function init() {
        build();
        hook();
        if (supported()) {
            try {
                const h = await idbGet(IDB_KEY);
                if (h) { root = h; await permission(false); }
            } catch (e) { }
        }
        paint();
    }

    window.rrAutosave = { pickFolder, writeAll, queue, flush };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();