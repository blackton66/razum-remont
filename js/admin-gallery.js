/* ============================================================
   js/admin-gallery.js — модуль «🖼 Галерея» единой админки
   Сайт: razum-remont (чистый HTML/CSS/JS, без сборки)

   ХРАНЕНИЕ ФОТО: <раздел>/gallery/<папка-объекта>/<файл>
   В JSON: путь относительный + "folder", "address", "area", "reviewId".

   ПАПКА ОБЪЕКТА СОЗДАЁТСЯ ЯВНО кнопкой «📁 Создать папку»
   (активна при заполненных: название + адрес + площадь).
   Пока папки нет — дропзона и кнопки фото заблокированы.

   ЗАЩИТА ОТ ПОТЕРИ ДАННЫХ (ребут Live Server, обрыв сети):
     • draft формы (rr-gallery-draft) — поля и пути фото;
     • состояние галереи (rr-gallery-state) — весь gdata раздела;
     • состояние карты (rr-map-state) — весь mapData;
     • кэш JSON (rr-gallery-cache-<раздел>) — fallback при ошибке fetch.
   Всё очищается после успешной записи на диск.

   Сохранение объекта пишет сразу: JSON галереи, data/map.json и фото —
   прямо в папку репозитория (Chrome/Edge, разрешение запрашивается явно)
   либо одним ZIP-пакетом. Маркер создаётся автоматически.

   ЗАНЯТОСТЬ ОТЗЫВОВ: владелец = объект галереи + его собственный маркер.
   ============================================================ */
(function () {
    'use strict';

    /* ---------- КОНФИГ РАЗДЕЛОВ ---------- */
    const GSECTIONS = {
        flooring: {
            json: 'data/gallery-flooring.json',
            page: 'flooring/gallery.html',
            physRoot: 'flooring/',
            label: 'Полы'
        },
        electrical: {
            json: 'data/gallery-electrical.json',
            page: 'electrical/gallery.html',
            physRoot: 'electrical/',
            label: 'Электрика'
        }
    };
    const GAL = 'gallery/';
    const IMG_EXT = /\.(jpe?g|png|webp|avif|gif|bmp|svg)$/i;

    /* ---------- СОСТОЯНИЕ ---------- */
    let section = 'flooring';
    let gdata = { categories: [], projects: [] };
    let editingId = null;
    let images = [];
    const previews = new Map();
    const picked = new Map();
    const writtenViaHandle = new Set();
    let folderTouched = false;
    let migrationPlan = null;
    let zipStash = null;
    let mapToggleBound = false;
    let addrTouched = false;
    let areaTouched = false;
    const mapTouched = new Set();
    let repoRoot = null;
    let directWrite = true;
    let mapDirty = false;
    let mapSnapshot = null;
    const deletedMarkerIds = new Set();
    let reviewsCache = [];
    let linkedReviewId = null;
    let revStylesDone = false;
    const reviewUsage = new Map();
    let onlyFree = false;
    let usageTimer = null;
    let folderHandle = null;
    let folderSlug = null;

    const $g = id => document.getElementById(id);
    const cfg = () => GSECTIONS[section];

    /* ---------- УТИЛИТЫ ---------- */
    const TRANSLIT = {
        'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i',
        'й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t',
        'у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch','ъ':'','ы':'y',
        'ь':'','э':'e','ю':'yu','я':'ya','і':'i','ї':'yi','є':'ye','ґ':'g'
    };

    function slugify(s) {
        return String(s == null ? '' : s).toLowerCase()
            .replace(/²/g, '2').replace(/³/g, '3').replace(/№/g, 'no')
            .replace(/[а-яёіїєґ]/g, ch => (TRANSLIT[ch] !== undefined ? TRANSLIT[ch] : ch))
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48)
            .replace(/-+$/g, '');
    }

    function natCompare(a, b) {
        return String(a).localeCompare(String(b), 'ru', { numeric: true, sensitivity: 'base' });
    }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const isExternal = p => /^(https?:|data:|blob:|\/\/)/i.test(String(p || ''));
    const isModern = p => isExternal(p) || /^gallery\/[^/]+\/[^/]/.test(String(p || ''));
    const folderOf = p => (/^gallery\/([^/]+)\//.exec(String(p || '')) || [])[1] || '';

    function normSrc(p) {
        let s = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
        const root = cfg().physRoot;
        if (s.indexOf(root) === 0) s = s.slice(root.length);
        return s;
    }

    function innerPath(p) {
        const parts = normSrc(p).split('/');
        if (parts[0] === 'gallery' && parts.length > 2) return parts.slice(2).join('/');
        return parts[parts.length - 1];
    }

    function resolveSrc(p) {
        if (!p) return '';
        if (isExternal(p) || /^(file:|\/|[A-Za-z]:)/.test(p)) return p;
        return cfg().physRoot + p;
    }

    function download(blob, name) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    }

    function nextId() {
        return gdata.projects.length ? Math.max.apply(null, gdata.projects.map(p => p.id || 0)) + 1 : 1;
    }

    function markerFor(sec, projectId) {
        if (typeof mapData === 'undefined') return null;
        return mapData.find(m => m.gallery && m.gallery.section === sec && m.gallery.project === projectId) || null;
    }

    /* ---------- DRAFT ФОРМЫ В LOCALSTORAGE ---------- */
    const DRAFT_KEY = 'rr-gallery-draft';
    const DRAFT_TTL_MS = 30 * 60 * 1000;
    let draftTimer = null;

    function saveDraft() {
        clearTimeout(draftTimer);
        try {
            const draft = {
                v: 1,
                section: section,
                editingId: editingId,
                at: Date.now(),
                fields: {
                    title: ($g('gTitle') || {}).value || '',
                    desc: ($g('gDesc') || {}).value || '',
                    cat: ($g('gCat') || {}).value || '',
                    tags: ($g('gTags') || {}).value || '',
                    area: ($g('gArea') || {}).value || '',
                    address: ($g('gAddr') || {}).value || '',
                    folder: ($g('gFolder') || {}).value || ''
                },
                reviewId: linkedReviewId,
                images: images,
                folderTouched: folderTouched, addrTouched: addrTouched, areaTouched: areaTouched
            };
            localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
        } catch (e) { }
    }
    function clearDraft() {
        clearTimeout(draftTimer);
        try { localStorage.removeItem(DRAFT_KEY); } catch (e) { }
    }
    function loadDraft() {
        try {
            const raw = localStorage.getItem(DRAFT_KEY);
            if (!raw) return null;
            const d = JSON.parse(raw);
            if (!d || Date.now() - d.at > DRAFT_TTL_MS) { clearDraft(); return null; }
            return d;
        } catch (e) { return null; }
    }
    function scheduleDraft() {
        clearTimeout(draftTimer);
        draftTimer = setTimeout(saveDraft, 250);
    }

    /* ---------- КЭШ JSON В LOCALSTORAGE ---------- */
    function cacheKey(sec) { return 'rr-gallery-cache-' + sec; }
    function writeCache(sec, data) {
        try { localStorage.setItem(cacheKey(sec), JSON.stringify({ at: Date.now(), data: data })); } catch (e) { }
    }
    function readCache(sec) {
        try {
            const raw = localStorage.getItem(cacheKey(sec));
            if (!raw) return null;
            const obj = JSON.parse(raw);
            return obj && obj.data ? obj.data : null;
        } catch (e) { return null; }
    }

    /* ---------- ПОЛНОЕ СОСТОЯНИЕ ГАЛЕРЕИ И КАРТЫ ----------
       Переживает перезагрузку страницы (Live Server при создании каталога):
       gdata и mapData восстанавливаются, помечаются как «грязные» и
       записываются на диск при следующем сохранении. */
    const GSTATE_KEY = 'rr-gallery-state';
    const MSTATE_KEY = 'rr-map-state';

    function saveGalleryState() {
        try {
            localStorage.setItem(GSTATE_KEY, JSON.stringify({ at: Date.now(), section: section, gdata: gdata }));
        } catch (e) { }
    }
    function loadGalleryState() {
        try {
            const raw = localStorage.getItem(GSTATE_KEY);
            if (!raw) return null;
            const o = JSON.parse(raw);
            if (!o || Date.now() - o.at > DRAFT_TTL_MS) { localStorage.removeItem(GSTATE_KEY); return null; }
            return o;
        } catch (e) { return null; }
    }
    function clearGalleryState() {
        try { localStorage.removeItem(GSTATE_KEY); } catch (e) { }
    }

    function saveMapState() {
        try {
            if (typeof mapData !== 'undefined') {
                localStorage.setItem(MSTATE_KEY, JSON.stringify({ at: Date.now(), mapData: mapData }));
            }
        } catch (e) { }
    }
    function loadMapState() {
        try {
            const raw = localStorage.getItem(MSTATE_KEY);
            if (!raw) return null;
            const o = JSON.parse(raw);
            if (!o || Date.now() - o.at > DRAFT_TTL_MS) { localStorage.removeItem(MSTATE_KEY); return null; }
            return Array.isArray(o.mapData) ? o.mapData : null;
        } catch (e) { return null; }
    }
    function clearMapState() {
        try { localStorage.removeItem(MSTATE_KEY); } catch (e) { }
    }

    function mergeSavedMapState() {
        const saved = loadMapState();
        if (!saved || typeof mapData === 'undefined') return;
        const byId = new Map();
        mapData.forEach(m => byId.set(m.id, m));
        let added = 0, changed = 0;
        saved.forEach(m => {
            if (!m || m.id == null) return;
            if (!byId.has(m.id)) { byId.set(m.id, m); added++; }
            else {
                const cur = byId.get(m.id);
                if (JSON.stringify(cur) !== JSON.stringify(m)) { byId.set(m.id, m); changed++; }
            }
        });
        if (added || changed) {
            mapData = Array.from(byId.values()).sort((a, b) => (a.id || 0) - (b.id || 0));
            mapDirty = true;
            if (typeof renderMap === 'function') renderMap();
            if (typeof populateReviewSelect === 'function') populateReviewSelect();
            refreshGalleryForMap();
            const n = $g('mapNotice');
            if (n) {
                n.classList.remove('hidden');
                n.innerHTML = '♻️ Восстановлено из локального кэша: маркеров добавлено ' + added + ', обновлено ' + changed +
                    '. Они ещё не на диске — сохрани любой объект или нажми «💾 Записать всё» в пилюле автосохранения.';
            }
        }
    }

    /* ---------- ПАПКА ОБЪЕКТА НА ДИСКЕ ---------- */
    async function ensureFolderHandle(slug) {
        const hint = $g('folderStatus');
        const setHint = (text, kind) => {
            if (!hint) return;
            hint.textContent = text || '';
            hint.style.color = kind === 'ok' ? '#28a745' : kind === 'err' ? '#dc3545' : '';
        };
        if (!repoRoot || !slug || !directWrite) {
            folderHandle = null; folderSlug = null;
            setHint(repoRoot ? '' : 'Папка репозитория не выбрана — фото уйдут в ZIP-пакет.');
            return false;
        }
        if (folderSlug === slug && folderHandle) {
            setHint('📁 Папка готова на диске: ' + cfg().physRoot + GAL + slug + '/', 'ok');
            return true;
        }
        if (!(await rootPermission(true))) {
            folderHandle = null; folderSlug = null;
            setHint('Нет доступа к папке репозитория — нажми «📂 Выбрать папку».', 'err');
            return false;
        }
        try {
            const parts = (cfg().physRoot + GAL + slug + '/').split('/').filter(Boolean);
            let dir = repoRoot;
            for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
            folderHandle = dir;
            folderSlug = slug;
            setHint('📁 Папка готова на диске: ' + cfg().physRoot + GAL + slug + '/. Теперь можно кидать фото.', 'ok');
            return true;
        } catch (e) {
            folderHandle = null; folderSlug = null;
            setHint('Не удалось создать папку: ' + (e.message || e), 'err');
            return false;
        }
    }

    async function createFolderNow() {
        const slug = currentSlug();
        if (!formReadyForFolder()) {
            alert('Сначала заполни название, адрес и площадь объекта.');
            return;
        }
        saveDraft();
        saveGalleryState();
        saveMapState();
        const btn = $g('rrCreateFolderBtn');
        if (btn) { btn.disabled = true; btn.textContent = 'Создаю…'; }
        const ok = await ensureFolderHandle(slug);
        if (btn) { btn.disabled = !ok; btn.textContent = ok ? '✔ Папка создана' : '📁 Создать папку'; }
        updatePhotoZoneEnabled();
        updateFolderCreateButton();
    }

    function updateFolderCreateButton() {
        const btn = $g('rrCreateFolderBtn');
        if (!btn) return;
        if (folderHandle && folderSlug === currentSlug()) {
            btn.disabled = true;
            btn.textContent = '✔ Папка создана';
            return;
        }
        const ok = formReadyForFolder();
        btn.disabled = !ok;
        btn.textContent = '📁 Создать папку';
    }

    function formReadyForFolder() {
        const title = $g('gTitle') ? $g('gTitle').value.trim() : '';
        const addr = $g('gAddr') ? $g('gAddr').value.trim() : '';
        const areaVal = $g('gArea') ? parseArea($g('gArea').value) : null;
        return !!title && !!addr && areaVal != null;
    }

    function updatePhotoZoneEnabled() {
        const ready = !!(folderHandle && folderSlug === currentSlug()) || !directWrite || !repoRoot;
        const dz = $g('dropzone');
        if (dz) {
            dz.classList.toggle('rr-disabled', !ready);
            dz.style.pointerEvents = ready ? '' : 'none';
        }
        document.querySelectorAll('.photo-tools button').forEach(b => {
            if (b.id === 'rrCreateFolderBtn') return;
            b.disabled = !ready;
        });
        const hint = $g('dzHint');
        if (hint) {
            hint.textContent = ready
                ? 'Папка готова. Перетащи фото (или целую папку) сюда — они лягут в ' + cfg().physRoot + GAL + currentSlug() + '/'
                : 'Папка ещё не создана. Заполни название, адрес и площадь, затем нажми «📁 Создать папку» ниже.';
        }
    }

    function syncFolderRename(slug) {
        const hint = $g('folderStatus');
        const setHint = (text, kind) => {
            if (!hint) return;
            hint.textContent = text || '';
            hint.style.color = kind === 'ok' ? '#28a745' : kind === 'err' ? '#dc3545' : '';
        };
        if (folderHandle && folderSlug && folderSlug !== slug) {
            folderHandle = null; folderSlug = null;
        }
        if (folderHandle && folderSlug === slug) {
            setHint('📁 Папка готова на диске: ' + cfg().physRoot + GAL + slug + '/', 'ok');
        } else if (editingId != null) {
            setHint('📁 Подхватываю существующую папку: ' + cfg().physRoot + GAL + slug + '/…');
            ensureFolderHandle(slug).then(ok => {
                if (ok) setHint('📁 Папка готова на диске: ' + cfg().physRoot + GAL + slug + '/', 'ok');
                else setHint('Папка не найдена на диске — нажми «📁 Создать папку».', 'err');
                updatePhotoZoneEnabled();
                updateFolderCreateButton();
            });
        } else {
            setHint('📁 Папка появится после нажатия «Создать папку».');
        }
        updatePhotoZoneEnabled();
        updateFolderCreateButton();
    }

    async function writeIntoFolder(rel, file) {
        if (!folderHandle || !file) return false;
        try {
            const parts = String(rel).split('/').filter(Boolean);
            let dir = folderHandle;
            for (let i = 0; i < parts.length - 1; i++) {
                dir = await dir.getDirectoryHandle(parts[i], { create: true });
            }
            const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
            const w = await fh.createWritable();
            await w.write(file);
            await w.close();
            return true;
        } catch (e) { return false; }
    }

    function injectFolderCreateButton() {
        if ($g('rrCreateFolderBtn')) return;
        const folder = $g('gFolder');
        if (!folder) return;
        const group = folder.closest('.form-group');
        if (!group) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'rrCreateFolderBtn';
        btn.className = 'btn btn-primary';
        btn.style.marginTop = '10px';
        btn.textContent = '📁 Создать папку';
        btn.disabled = !formReadyForFolder();
        btn.addEventListener('click', createFolderNow);
        group.appendChild(btn);
    }

    /* ---------- ПЛОЩАДЬ ПОМЕЩЕНИЯ ---------- */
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
        const m = String(title || '').match(/(\d+(?:[.,]\d+)?)\s*(?:м²|м2|кв\.?\s*м|м\.?\s*кв)/i);
        return m ? parseArea(m[1]) : null;
    }
    function projectArea(p) {
        const live = $g('gArea') ? parseArea($g('gArea').value) : null;
        return live != null ? live : (p && p.area != null ? parseArea(p.area) : deriveArea(p && p.title));
    }

    function injectAreaField() {
        if ($g('gArea')) return;
        const tags = $g('gTags');
        if (!tags) return;
        const anchor = tags.closest('.form-group') || tags.parentNode;
        const box = document.createElement('div');
        box.className = 'form-group';
        box.innerHTML =
            '<label>Площадь помещения, м²</label>' +
            '<div class="geo-row">' +
            '<input type="number" id="gArea" min="0" step="0.1" inputmode="decimal" autocomplete="off" placeholder="75">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="gAreaFromTitle">↻ из названия</button>' +
            '</div>' +
            '<div class="path-preview" id="gAreaHint">Подставляется из названия («…75 м²»). На сайте выводится единообразно: 75 м² / 7,5 м².</div>';
        anchor.parentNode.insertBefore(box, anchor.nextSibling);

        $g('gAreaFromTitle').addEventListener('click', () => {
            areaTouched = false;
            const a = deriveArea($g('gTitle').value);
            $g('gArea').value = a == null ? '' : a;
            updateFolderCreateButton();
            scheduleDraft();
        });
        $g('gArea').addEventListener('input', () => { areaTouched = true; updateFolderCreateButton(); scheduleDraft(); });
    }

    /* ---------- ЗАНЯТОСТЬ ОТЗЫВОВ ---------- */
    const usageKeyGallery = (sec, pid) => 'g:' + sec + ':' + pid;
    const usageKeyMap = id => 'm:' + id;

    function ownerKeysGallery() {
        const keys = new Set([usageKeyGallery(section, editingId != null ? editingId : 'new')]);
        if (editingId != null) {
            const m = markerFor(section, editingId);
            if (m) keys.add(usageKeyMap(m.id));
        }
        return keys;
    }

    function ownerKeysMap() {
        const id = (typeof mapEditingId !== 'undefined' && mapEditingId != null) ? mapEditingId : null;
        const keys = new Set([usageKeyMap(id != null ? id : 'new')]);
        if (id != null && typeof mapData !== 'undefined') {
            const m = mapData.find(x => x.id === id);
            if (m && m.gallery && m.gallery.section && m.gallery.project != null) {
                keys.add(usageKeyGallery(m.gallery.section, m.gallery.project));
            }
        }
        return keys;
    }

    function rebuildUsageIndex() {
        reviewUsage.clear();
        const add = (rid, entry) => {
            if (rid == null || rid === '') return;
            const k = String(rid);
            if (!reviewUsage.has(k)) reviewUsage.set(k, []);
            const list = reviewUsage.get(k);
            if (!list.some(e => e.key === entry.key)) list.push(entry);
        };
        ['flooring', 'electrical'].forEach(sec => {
            projectsOf(sec).forEach(p => add(p.reviewId, {
                key: usageKeyGallery(sec, p.id), kind: 'gallery',
                label: GSECTIONS[sec].label + ' · ' + (p.title || ('#' + p.id))
            }));
        });
        if (typeof mapData !== 'undefined') {
            mapData.forEach(m => add(m.reviewId, {
                key: usageKeyMap(m.id), kind: 'map',
                label: 'Карта · ' + (m.title || ('маркер #' + m.id))
            }));
        }
    }
    const usageOf = rid => (rid == null ? [] : (reviewUsage.get(String(rid)) || []));
    const usedByOther = (rid, ownerKeys) => usageOf(rid).some(e => !ownerKeys.has(e.key));
    const usageTextOther = (rid, ownerKeys) => usageOf(rid).filter(e => !ownerKeys.has(e.key)).map(e => e.label).join('; ');
    const usageTextAll = rid => usageOf(rid).map(e => e.label).join('; ');

    function refreshUsage() {
        clearTimeout(usageTimer);
        usageTimer = setTimeout(async () => {
            await Promise.all([fetchProjects('flooring'), fetchProjects('electrical')]);
            rebuildUsageIndex();
            decorateReviewsList();
            refreshReviewUI();
        }, 200);
    }

    function decorateReviewsList() {
        const list = $g('reviewsList');
        if (!list) return;
        let used = 0, free = 0;
        list.querySelectorAll('.row-item').forEach(row => {
            const btn = row.querySelector('button[onclick^="startReviewEdit"]');
            if (!btn) return;
            const m = /startReviewEdit\((\d+)\)/.exec(btn.getAttribute('onclick') || '');
            if (!m) return;
            const rid = m[1];
            row.dataset.reviewId = rid;
            const use = usageOf(rid);
            const busy = use.length > 0;
            if (busy) used++; else free++;

            const h4 = row.querySelector('.row-info h4');
            if (h4 && !h4.querySelector('.rr-usage-badge')) {
                const b = document.createElement('span');
                b.className = 'rr-usage-badge ' + (busy ? 'busy' : 'free');
                b.textContent = busy ? '🔒 использован' : '🆓 свободен';
                h4.appendChild(b);
            } else if (h4) {
                const b = h4.querySelector('.rr-usage-badge');
                b.className = 'rr-usage-badge ' + (busy ? 'busy' : 'free');
                b.textContent = busy ? '🔒 использован' : '🆓 свободен';
            }

            const info = row.querySelector('.row-info');
            if (info) {
                let line = info.querySelector('.rr-usage-line');
                if (!line) {
                    line = document.createElement('div');
                    line.className = 'rr-usage-line';
                    info.appendChild(line);
                }
                line.textContent = busy ? 'Используется: ' + usageTextAll(rid) : 'Нигде не используется — можно привязать к объекту или маркеру.';
                line.classList.toggle('busy', busy);
            }
            row.classList.toggle('rr-hidden-by-filter', onlyFree && busy);
        });
        const stat = $g('rrUsageStat');
        if (stat) stat.textContent = 'свободных ' + free + ' · использовано ' + used;
    }

    function injectUsageFilter() {
        if ($g('rrOnlyFree')) return;
        const list = $g('reviewsList');
        if (!list) return;
        revStyles();
        const bar = document.createElement('div');
        bar.className = 'rr-usage-bar';
        bar.innerHTML =
            '<label class="map-toggle-label" style="margin:0;"><input type="checkbox" id="rrOnlyFree"> показывать только свободные отзывы</label>' +
            '<span class="rr-usage-stat" id="rrUsageStat"></span>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="rrUsageRefresh">🔄 обновить занятость</button>';
        list.parentNode.insertBefore(bar, list);
        $g('rrOnlyFree').addEventListener('change', e => { onlyFree = e.target.checked; decorateReviewsList(); });
        $g('rrUsageRefresh').addEventListener('click', refreshUsage);
        new MutationObserver(() => decorateReviewsList()).observe(list, { childList: true });
    }

    /* ---------- ОТЗЫВЫ: НАГЛЯДНЫЙ ВЫБОР ---------- */
    function allReviews() {
        return (typeof reviews !== 'undefined' && reviews && reviews.length) ? reviews : reviewsCache;
    }
    function reviewById(id) {
        if (id == null || id === '') return null;
        return allReviews().find(r => String(r.id) === String(id)) || null;
    }
    async function loadReviewsCache() {
        try {
            const r = await fetch('data/reviews.json', { cache: 'no-store' });
            reviewsCache = r.ok ? await r.json() : [];
        } catch (e) { reviewsCache = []; }
        refreshReviewUI();
        refreshUsage();
    }
    function reviewCatName(c) { return { flooring: 'Полы', electric: 'Электрика', complex: 'Комплекс' }[c] || c || ''; }
    function reviewLabel(r) {
        return '#' + r.id + ' · ' + (r.name || 'без имени') +
            (r.service ? ' · ' + r.service : '') +
            ' · ' + '★'.repeat(Math.max(1, Math.min(5, r.stars || 5))) +
            (r.date ? ' · ' + r.date : '');
    }
    function reviewCardHTML(r, ownerKeys) {
        if (!r) return '<div class="rev-empty">Отзыв не выбран. Найди по имени, услуге или тексту — здесь появится полный текст, чтобы было понятно, что за отзыв.</div>';
        const cat = r.category || '';
        const use = usageOf(r.id);
        const foreign = use.filter(e => !ownerKeys.has(e.key));
        const mine = use.filter(e => ownerKeys.has(e.key));
        return (foreign.length
                ? '<div class="rev-busy">🔒 Отзыв уже используется: ' + esc(foreign.map(e => e.label).join('; ')) +
                  '. Повторно привязать нельзя — выбери свободный или сначала освободи связь.</div>'
                : (mine.length ? '<div class="rev-mine">✔ Отзыв закреплён за этим объектом' +
                    (mine.some(e => e.kind === 'map') ? ' и его маркером на карте' : '') + '.</div>' : '')) +
            '<div class="rev-head"><b>' + esc(r.name || '') + '</b>' +
            '<span class="rev-stars">' + '★'.repeat(Math.max(1, Math.min(5, r.stars || 5))) + '</span>' +
            (cat ? '<span class="rev-badge ' + esc(cat) + '">' + esc(reviewCatName(cat)) + '</span>' : '') +
            '<span class="rev-date">' + esc(r.date || '') + '</span></div>' +
            (r.service ? '<div class="rev-service">' + esc(r.service) + '</div>' : '') +
            '<div class="rev-text">' + esc(r.text || '') + '</div>' +
            '<div class="rev-foot"><a href="reviews.html" target="_blank">Открыть страницу отзывов</a><span>отзыв #' + r.id + '</span></div>';
    }
    function fillReviewSelect(sel, filter, keepValue, ownerKeys) {
        if (!sel) return;
        const cur = String(keepValue == null ? sel.value : keepValue);
        const q = String(filter || '').trim().toLowerCase();
        sel.innerHTML = '';
        const none = document.createElement('option');
        none.value = ''; none.textContent = '— без отзыва —';
        sel.appendChild(none);
        allReviews()
            .filter(r => !q || ((r.name || '') + ' ' + (r.service || '') + ' ' + (r.text || '') + ' ' + (r.date || '')).toLowerCase().indexOf(q) !== -1)
            .forEach(r => {
                const o = document.createElement('option');
                o.value = String(r.id);
                const use = usageOf(r.id);
                const foreign = use.filter(e => !ownerKeys.has(e.key));
                o.textContent = reviewLabel(r) + (use.length
                    ? (foreign.length ? ' · 🔒 занят: ' + foreign.map(e => e.label).join('; ')
                                      : ' · ✔ используется здесь')
                    : '');
                o.disabled = foreign.length > 0;
                if (foreign.length) o.classList.add('rr-opt-busy');
                sel.appendChild(o);
            });
        if (cur && !Array.from(sel.options).some(o => o.value === cur)) {
            const r = reviewById(cur);
            const o = document.createElement('option');
            o.value = cur;
            o.textContent = r ? reviewLabel(r) : '#' + cur + ' — отзыв не найден в reviews.json';
            sel.appendChild(o);
        }
        sel.value = cur || '';
    }
    function revStyles() {
        if (revStylesDone) return;
        revStylesDone = true;
        const st = document.createElement('style');
        st.textContent =
            '.rev-card{background:#161616;border:1px solid #333;border-left:3px solid var(--accent-color);border-radius:8px;padding:12px;margin-top:10px;font-size:13px;}' +
            '.rev-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}' +
            '.rev-head b{color:#fff;font-size:14px;}' +
            '.rev-stars{color:var(--accent-color);letter-spacing:1px;}' +
            '.rev-badge{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;background:rgba(74,144,226,.2);color:var(--primary-color);}' +
            '.rev-badge.electric{background:rgba(245,166,35,.2);color:var(--accent-color);}' +
            '.rev-badge.complex{background:rgba(255,255,255,.15);color:#fff;}' +
            '.rev-date{color:#777;font-size:12px;margin-left:auto;}' +
            '.rev-service{color:var(--primary-color);font-size:12px;margin-top:6px;}' +
            '.rev-text{color:#bbb;margin-top:8px;max-height:130px;overflow-y:auto;line-height:1.55;white-space:pre-wrap;padding-right:6px;}' +
            '.rev-foot{display:flex;justify-content:space-between;gap:10px;margin-top:10px;font-size:11px;color:#666;}' +
            '.rev-foot a{color:var(--primary-color);text-decoration:none;}' +
            '.rev-foot a:hover{text-decoration:underline;}' +
            '.rev-empty{color:#777;font-size:12px;}' +
            '.rev-busy{background:rgba(220,53,69,.12);border:1px solid #dc3545;color:#ffb3ba;border-radius:6px;padding:8px 10px;margin-bottom:10px;font-size:12px;line-height:1.5;}' +
            '.rev-mine{background:rgba(40,167,69,.12);border:1px solid #28a745;color:#9be7b4;border-radius:6px;padding:6px 10px;margin-bottom:10px;font-size:12px;}' +
            '.rr-usage-badge{display:inline-block;margin-left:6px;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;vertical-align:middle;}' +
            '.rr-usage-badge.busy{background:rgba(220,53,69,.18);color:#ff9aa4;}' +
            '.rr-usage-badge.free{background:rgba(40,167,69,.16);color:#8fe0aa;}' +
            '.rr-usage-line{margin-top:6px;font-size:11px;color:#777;overflow-wrap:anywhere;}' +
            '.rr-usage-line.busy{color:#e0a3aa;}' +
            '.rr-usage-bar{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px;}' +
            '.rr-usage-stat{font-size:12px;color:var(--accent-color);}' +
            '.rr-hidden-by-filter{display:none !important;}' +
            '.rr-area-badge{background:rgba(74,144,226,.18);color:#9ecbff;}' +
            '.rr-opt-busy{color:#7a6a6c;}' +
            '.marker-report{font-size:12px;color:#999;margin-top:10px;max-height:190px;overflow-y:auto;line-height:1.7;}' +
            '.dropzone.rr-disabled{opacity:.5;cursor:not-allowed;border-style:dotted;}' +
            'select[size]{height:auto;padding:6px;}' +
            'select[size] option{padding:5px 6px;border-radius:4px;}' +
            '.rev-text::-webkit-scrollbar,.marker-report::-webkit-scrollbar,select[size]::-webkit-scrollbar{width:9px;}' +
            '.rev-text::-webkit-scrollbar-track,.marker-report::-webkit-scrollbar-track,select[size]::-webkit-scrollbar-track{background:#111;border-radius:6px;}' +
            '.rev-text::-webkit-scrollbar-thumb,.marker-report::-webkit-scrollbar-thumb,select[size]::-webkit-scrollbar-thumb{background:#3a3a3a;border-radius:6px;border:2px solid #111;}' +
            '.rev-text::-webkit-scrollbar-thumb:hover,.marker-report::-webkit-scrollbar-thumb:hover,select[size]::-webkit-scrollbar-thumb:hover{background:var(--primary-color);}';
        document.head.appendChild(st);
    }

    function injectReviewBlock() {
        if ($g('gRevPick')) return;
        const base = $g('gArea') || $g('gAddr') || $g('gTags');
        if (!base) return;
        revStyles();
        const anchor = base.closest('.form-group') || base.parentNode;
        const box = document.createElement('div');
        box.className = 'form-group';
        box.innerHTML =
            '<label>⭐ Отзыв клиента (необязательно, только свободный)</label>' +
            '<div class="geo-row">' +
            '<input type="text" id="gRevSearch" autocomplete="off" data-form-type="other" placeholder="Поиск отзыва: имя, услуга, текст, дата…">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="gRevClear">✕ отвязать</button>' +
            '</div>' +
            '<select id="gRevPick" size="5" style="margin-top:8px;"></select>' +
            '<div class="rev-card" id="gRevCard"></div>';
        anchor.parentNode.insertBefore(box, anchor.nextSibling);

        $g('gRevSearch').addEventListener('input', e => { fillReviewSelect($g('gRevPick'), e.target.value, linkedReviewId, ownerKeysGallery()); scheduleDraft(); });
        $g('gRevPick').addEventListener('change', e => {
            const val = e.target.value ? parseInt(e.target.value, 10) : null;
            if (val != null && usedByOther(val, ownerKeysGallery())) {
                alert('Отзыв #' + val + ' уже используется: ' + usageTextOther(val, ownerKeysGallery()) + '.\nПовторно привязать нельзя.');
                e.target.value = linkedReviewId != null ? String(linkedReviewId) : '';
                return;
            }
            linkedReviewId = val;
            $g('gRevCard').innerHTML = reviewCardHTML(reviewById(linkedReviewId), ownerKeysGallery());
            scheduleDraft();
        });
        $g('gRevClear').addEventListener('click', () => {
            linkedReviewId = null;
            $g('gRevPick').value = '';
            $g('gRevCard').innerHTML = reviewCardHTML(null, ownerKeysGallery());
            refreshUsage();
            scheduleDraft();
        });
        refreshReviewUI();
    }

    function refreshReviewUI() {
        const keys = ownerKeysGallery();
        const pick = $g('gRevPick');
        if (pick) {
            fillReviewSelect(pick, $g('gRevSearch') ? $g('gRevSearch').value : '', linkedReviewId, keys);
            $g('gRevCard').innerHTML = reviewCardHTML(reviewById(linkedReviewId), keys);
        }
        const mSel = $g('mReview');
        if (mSel && mSel.dataset.revEnhanced && typeof window.populateReviewSelect === 'function') window.populateReviewSelect();
        decorateReviewsList();
    }

    function upgradeMapReviewPicker() {
        const sel = $g('mReview');
        if (!sel || sel.dataset.revEnhanced) return;
        sel.dataset.revEnhanced = '1';
        revStyles();
        const group = sel.closest('.form-group') || sel.parentNode;
        const search = document.createElement('input');
        search.type = 'text';
        search.id = 'mRevSearch';
        search.autocomplete = 'off';
        search.setAttribute('data-form-type', 'other');
        search.placeholder = 'Поиск отзыва: имя, услуга, текст, дата…';
        search.style.marginBottom = '8px';
        sel.parentNode.insertBefore(search, sel);
        const card = document.createElement('div');
        card.className = 'rev-card';
        card.id = 'mRevCard';
        group.appendChild(card);

        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        const render = () => { card.innerHTML = reviewCardHTML(reviewById(desc.get.call(sel)), ownerKeysMap()); };
        Object.defineProperty(sel, 'value', {
            configurable: true,
            get() { return desc.get.call(sel); },
            set(v) { desc.set.call(sel, String(v == null ? '' : v)); render(); }
        });
        search.addEventListener('input', () => { fillReviewSelect(sel, search.value, desc.get.call(sel), ownerKeysMap()); render(); });
        sel.addEventListener('change', render);

        window.populateReviewSelect = function () {
            fillReviewSelect(sel, search.value, desc.get.call(sel), ownerKeysMap());
            render();
        };
        window.populateReviewSelect();
        render();

        const mf = $g('mapForm');
        if (mf) mf.addEventListener('submit', e => {
            const val = desc.get.call(sel);
            if (val && usedByOther(val, ownerKeysMap())) {
                e.preventDefault();
                e.stopImmediatePropagation();
                alert('Отзыв #' + val + ' уже используется: ' + usageTextOther(val, ownerKeysMap()) + '.\nВыбери свободный отзыв или сними привязку.');
                return;
            }
            setTimeout(() => { saveMapState(); saveGalleryState(); }, 0);
        }, true);
    }

    /* ---------- АДРЕС ОБЪЕКТА ---------- */
    const STREET_KIND = '(?:ул(?:ица)?\\.?|улица|проспект|пр-т|переулок|пер\\.|бульвар|шоссе|тракт)';
    const PLACE_KIND = '(?:жк|кп|мкр\\.?|микрорайон|пос\\.?|посёлок|поселок|деревня|село|снт)';
    const CITIES = [
        { re: /екатеринбург\w*/i, name: 'Екатеринбург' },
        { re: /верхн\w+\s+пышм\w*/i, name: 'Верхняя Пышма' },
        { re: /бер[её]зовск\w*/i, name: 'Березовский' },
        { re: /среднеуральск\w*/i, name: 'Среднеуральск' },
        { re: /первоуральск\w*/i, name: 'Первоуральск' },
        { re: /полевск\w*/i, name: 'Полевской' },
        { re: /сысерт\w*/i, name: 'Сысерть' },
        { re: /дегтярск\w*/i, name: 'Дегтярск' },
        { re: /ревд\w*/i, name: 'Ревда' },
        { re: /асбест\w*/i, name: 'Асбест' },
        { re: /\bарти\b/i, name: 'Арти' }
    ];
    function detectCity(t) { for (const c of CITIES) if (c.re.test(t)) return c.name; return ''; }

    function deriveAddress(title) {
        let t = String(title || '').replace(/\s+/g, ' ').replace(/[>»]+\s*$/, '').trim();
        t = t.replace(/\d+(?:[.,]\d+)?\s*м²/gi, '');
        t = t.replace(/\b(ул|пр|пер|мкр|пос)\.\s*/gi, '$1 ');
        t = t.replace(/\s+\./g, '.').replace(/\.\s*/g, '.').replace(/\s+,/g, ',').trim();
        const parts = t.split(/[.;]/).map(s => s.trim()).filter(Boolean);
        const streetRe = new RegExp(STREET_KIND + '\\s', 'i');
        const placeRe = new RegExp('\\b' + PLACE_KIND + '\\b', 'i');
        let base = parts.find(s => streetRe.test(s)) || parts.find(s => placeRe.test(s)) || '';
        if (!base) return '';
        const isStreet = streetRe.test(base);
        const kindRe = new RegExp(isStreet ? STREET_KIND : '\\b' + PLACE_KIND + '\\b', 'i');
        const cut = base.search(kindRe);
        if (cut > 0) base = base.slice(cut);
        base = base.replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim();
        if (isStreet) {
            base = base.replace(new RegExp('^' + STREET_KIND + '\\s+(.+?)\\s+(\\d+\\s*[а-яa-z]?\\s*(?:\\s*к\\d+)?(?:\\/\\d+)?)$', 'i'),
                (m, name, house) => 'улица ' + name.replace(/[,\s]+$/, '') + ', ' + house.replace(/\s+/g, ' '));
            base = base.replace(/^ул\.?\s+/i, 'улица ').replace(/^Улица\s+/, 'улица ');
            const city = detectCity(t);
            if (city) { if (base.toLowerCase().indexOf(city.toLowerCase()) === -1) base = city + ', ' + base; }
            else base = 'Екатеринбург, ' + base;
        }
        return base;
    }

    function projectAddress(p) {
        const field = $g('gAddr');
        const live = field ? field.value.trim() : '';
        return live || (p && p.address) || deriveAddress(p && p.title) || '';
    }

    function injectAddressField() {
        if ($g('gAddr')) return;
        const tags = $g('gTags');
        if (!tags) return;
        const anchor = tags.closest('.form-group') || tags.parentNode;
        const box = document.createElement('div');
        box.className = 'form-group';
        box.innerHTML =
            '<label>Адрес объекта (для карты)</label>' +
            '<div class="geo-row">' +
            '<input type="text" id="gAddr" autocomplete="off" data-form-type="other" placeholder="Екатеринбург, улица Шевченко, 26">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="gAddrFromTitle">↻ из названия</button>' +
            '</div>' +
            '<div class="path-preview" id="gAddrHint">Подставляется из названия объекта, можно поправить вручную.</div>';
        anchor.parentNode.insertBefore(box, anchor.nextSibling);

        $g('gAddrFromTitle').addEventListener('click', () => {
            addrTouched = false;
            $g('gAddr').value = deriveAddress($g('gTitle').value);
            updateFolderCreateButton();
            syncMapFromProject();
            scheduleDraft();
        });
        $g('gAddr').addEventListener('input', () => { addrTouched = true; updateFolderCreateButton(); syncMapFromProject(); scheduleDraft(); });
    }

    function killAutofill() {
        document.querySelectorAll('#reviewForm, #projectForm, #articleForm, #mapForm')
            .forEach(f => f.setAttribute('autocomplete', 'off'));
        ['fMapAddr', 'gMapAddr', 'mAddr', 'gAddr', 'gArea', 'fMapLat', 'fMapLng', 'gMapLat', 'gMapLng', 'mLat', 'mLng'].forEach(id => {
            const el = $g(id);
            if (!el || el.dataset.noAutofill) return;
            el.dataset.noAutofill = '1';
            el.setAttribute('autocomplete', 'off');
            el.setAttribute('autocorrect', 'off');
            el.setAttribute('autocapitalize', 'off');
            el.setAttribute('spellcheck', 'false');
            el.setAttribute('data-form-type', 'other');
            el.setAttribute('name', 'rr-' + id.toLowerCase());
            if (/Addr$/.test(id)) {
                el.setAttribute('readonly', 'readonly');
                el.addEventListener('focus', () => el.removeAttribute('readonly'), { once: true });
            }
        });
    }

    /* ---------- ПАПКА ОБЪЕКТА (slug) ---------- */
    function currentSlug() {
        const inp = $g('gFolder');
        const v = inp ? slugify(inp.value) : '';
        if (v) return v;
        return slugify($g('gTitle') ? $g('gTitle').value : '') || ('object-' + (editingId || nextId()));
    }

    function applyFolderFromTitle() {
        folderTouched = false;
        const inp = $g('gFolder');
        if (inp) inp.value = slugify($g('gTitle').value) || ('object-' + (editingId || nextId()));
        remapFolder();
    }

    function remapFolder() {
        const slug = currentSlug();
        const next = [];
        images.forEach(old => {
            const p = GAL + slug + '/' + innerPath(old);
            if (next.indexOf(p) !== -1) return;
            next.push(p);
            if (previews.has(old)) { const u = previews.get(old); previews.delete(old); previews.set(p, u); }
            if (picked.has(old)) { const f = picked.get(old); picked.delete(old); picked.set(p, f); }
        });
        images = next;
        renderChips();
        updateHints();
        syncFolderRename(slug);
        updateFolderCreateButton();
        scheduleDraft();
    }

    function updateHints() {
        const c = cfg(), slug = currentSlug();
        const path = $g('gFolderPath');
        if (path) path.textContent = c.physRoot + GAL + slug + '/';
        const cnt = $g('imgCount');
        if (cnt) cnt.textContent = images.length;
    }

    /* ---------- ЗАГРУЗКА / СПИСОК ---------- */
    async function loadGallery() {
        const nextSection = $g('sectionSel').value;
        const d0 = loadDraft();
        if (d0 && d0.section && d0.section !== nextSection) clearDraft();
        section = nextSection;
        cancelEdit({ skipDraftClear: true });
        migrationPlan = null;
        zipStash = null;
        folderHandle = null; folderSlug = null;
        const c = cfg();
        $g('viewLink').href = c.page;
        const rep = $g('migrateReport'); if (rep) rep.textContent = '';

        let disk = null;
        try {
            const r = await fetch(c.json, { cache: 'no-store' });
            if (r.ok) disk = await r.json();
        } catch (e) { disk = null; }

        const saved = loadGalleryState();
        const savedForSection = saved && saved.section === section && saved.gdata ? saved.gdata : null;

        if (disk) {
            writeCache(section, disk);
            gdata = disk;
            if (savedForSection && JSON.stringify(savedForSection) !== JSON.stringify(disk)) {
                gdata = savedForSection;
                mapDirty = true;
                const n = $g('sectionNotice');
                if (n) {
                    n.classList.remove('hidden');
                    n.innerHTML = '♻️ Показаны несохранённые правки из локального кэша админки (страница перезагружалась). ' +
                        'Нажми «Сохранить» у объекта или «💾 Записать всё», чтобы записать их на диск.';
                }
            }
        } else if (savedForSection) {
            gdata = savedForSection;
        } else {
            const cached = readCache(section);
            gdata = cached || { categories: [], projects: [] };
            if (cached) {
                const n = $g('sectionNotice');
                if (n) {
                    n.classList.remove('hidden');
                    n.innerHTML = '⚠️ Не удалось прочитать ' + esc(c.json) + ' с диска — показана последняя известная версия из кэша.';
                }
            }
        }

        if (!gdata.categories) gdata.categories = [];
        if (!gdata.projects) gdata.projects = [];
        buildCatSelect();
        renderList();
        renderAudit();
        updateHints();
        rebuildAllPickers();
        refreshUsage();
    }

    function buildCatSelect() {
        const sel = $g('gCat');
        sel.innerHTML = '';
        gdata.categories.forEach(c => {
            const o = document.createElement('option');
            o.value = c.key; o.textContent = c.label;
            sel.appendChild(o);
        });
        if (!gdata.categories.length) {
            const o = document.createElement('option');
            o.value = ''; o.textContent = '— нет категорий —';
            sel.appendChild(o);
        }
    }

    function renderAudit() {
        const n = $g('sectionNotice');
        if (!n) return;
        const legacy = gdata.projects.filter(p => (p.images || []).some(x => !isModern(x)));
        const noPin = gdata.projects.filter(p => !markerFor(section, p.id));
        const noArea = gdata.projects.filter(p => parseArea(p.area != null ? p.area : deriveArea(p.title)) == null);
        const seen = {}, dup = [];
        gdata.projects.forEach(p => { seen[p.id] = (seen[p.id] || 0) + 1; });
        Object.keys(seen).forEach(k => { if (seen[k] > 1) dup.push(k); });
        const msgs = [];
        if (noPin.length) msgs.push('📍 Без маркера на карте: ' + noPin.length + ' объект(ов). Нажми «📍 Маркеры для всех объектов» ниже.');
        if (noArea.length) msgs.push('📐 Без площади: ' + noArea.length + ' объект(ов). Открой объект и впиши метраж — на сайте он показывается единым бейджем.');
        if (legacy.length) msgs.push('⚠️ Старая раскладка у ' + legacy.length + ' проект(ов): фото в images/ или в gallery/ без папки объекта.');
        if (dup.length) msgs.push('⚠️ Дубли id: ' + dup.join(', ') + '. ID должен быть уникальным — карта ссылается на id проекта.');
        if (msgs.length) { n.classList.remove('hidden'); n.innerHTML = msgs.map(esc).join('<br>'); }
        else n.classList.add('hidden');
    }

    function renderList() {
        const list = $g('projectsList');
        $g('galCount').textContent = gdata.projects.length;
        list.innerHTML = '';
        if (!gdata.projects.length) {
            list.innerHTML = '<p style="color:#666">Проектов нет</p>';
            return;
        }
        gdata.projects.forEach(p => {
            const catLabel = (gdata.categories.find(c => c.key === p.cat) || {}).label || p.cat || '—';
            const imgs = p.images || [];
            const cover = resolveSrc(imgs[0] || '');
            const folder = p.folder || folderOf(imgs[0] || '') || '—';
            const legacy = imgs.some(x => !isModern(x));
            const rev = p.reviewId != null ? reviewById(p.reviewId) : null;
            const revBadge = p.reviewId != null
                ? ' <span class="badge complex" title="' + esc(rev ? reviewLabel(rev) : 'отзыв не найден') + '">⭐ ' +
                  esc(rev ? rev.name : ('#' + p.reviewId)) + '</span>'
                : '';
            const area = fmtArea(p.area != null ? p.area : deriveArea(p.title));
            const areaBadge = area ? ' <span class="badge rr-area-badge">📐 ' + esc(area) + '</span>' : '';
            const pinBadge = markerFor(section, p.id)
                ? ' <span class="badge">📍 на карте</span>'
                : ' <span class="badge electric">нет маркера</span>';
            const div = document.createElement('div');
            div.className = 'row-item';
            div.innerHTML =
                (cover ? '<img class="row-thumb" src="' + esc(cover) + '" alt="" loading="lazy" onerror="this.style.opacity=.25">' : '<div class="row-thumb"></div>') +
                '<div class="row-info">' +
                    '<h4>' + esc(p.title) + ' <span class="badge">' + esc(catLabel) + '</span>' + areaBadge + pinBadge + revBadge +
                    (legacy ? ' <span class="badge electric">старые пути</span>' : '') + '</h4>' +
                    '<div class="meta">' + imgs.length + ' фото · ' + esc(cfg().physRoot + GAL + folder + '/') + '</div>' +
                    '<p>' + esc(p.desc || '') + '</p>' +
                '</div>' +
                '<div class="row-actions">' +
                    '<button class="btn btn-secondary btn-sm" title="Скопировать путь папки объекта" onclick="copyProjectFolder(' + p.id + ')">📋</button>' +
                    '<button class="btn btn-secondary btn-sm" title="Редактировать" onclick="startGalleryEdit(' + p.id + ')">✏️</button>' +
                    '<button class="btn btn-danger btn-sm" title="Удалить" onclick="delProject(' + p.id + ')">🗑</button>' +
                '</div>';
            list.appendChild(div);
        });
    }

    /* ---------- ПРИЁМ ФОТО ---------- */
    const isImage = f => (f.type && f.type.indexOf('image/') === 0) || IMG_EXT.test(f.name || '');

    /**
     * Если папка ещё не создана, но форма заполнена и есть доступ к диску —
     * создаём папку автоматически. Нужно для случая, когда Live Server ребутнул
     * страницу после создания папки (folderHandle в памяти обнулился), а draft
     * восстановился. Иначе пользователь не сможет ни кинуть фото, ни нажать
     * «Создать папку» повторно (кнопка неактивна, т.к. форма уже заполнена).
     */
    async function ensureFolderIfNeeded() {
        if (folderHandle && folderSlug === currentSlug()) return true;
        if (!directWrite || !repoRoot) return false;
        const slug = currentSlug();
        if (!slug || !formReadyForFolder()) return false;
        return await ensureFolderHandle(slug);
    }

    async function intake(list) {
        const slug = currentSlug();
        if (!folderHandle && folderSlug !== slug) {
            if (directWrite && repoRoot) {
                // пробуем создать папку автоматически (возможно, форма восстановлена из draft после ребута)
                const ok = await ensureFolderIfNeeded();
                if (!ok) {
                    alert('Сначала создай папку объекта кнопкой «📁 Создать папку».');
                    return 0;
                }
            }
        }
        let added = 0;
        list.sort((a, b) => natCompare(a.rel, b.rel));
        const writes = [];
        list.forEach(item => {
            const file = item.file;
            if (!isImage(file)) return;
            const rel = String(item.rel || file.name).replace(/\\/g, '/').replace(/^\/+/, '');
            const p = GAL + slug + '/' + rel;
            if (images.indexOf(p) !== -1) return;
            images.push(p);
            if (previews.has(p)) URL.revokeObjectURL(previews.get(p));
            previews.set(p, URL.createObjectURL(file));
            picked.set(p, file);
            added++;
            writes.push({ path: p, rel: rel, file: file });
        });

        // КРИТИЧНО: сохранить draft ДО записи на диск — Live Server ребутнет
        // страницу, как только writeIntoFolder запишет первый файл,
        // а scheduleDraft с дебаунсом 250 мс не успеет сработать.
        if (writes.length) {
            saveDraft();
            saveGalleryState();
        }

        if (writes.length && folderHandle && folderSlug === slug) {
            const results = await Promise.all(writes.map(w => writeIntoFolder(w.rel, w.file)));
            results.forEach((ok, i) => { if (ok) writtenViaHandle.add(writes[i].path); });
            const written = results.filter(Boolean).length;
            const st = $g('folderStatus');
            if (st && written > 0) {
                st.textContent = '✅ Записано ' + written + ' из ' + writes.length + ' фото прямо в папку на диске.';
                st.style.color = '#28a745';
            }
        }
        renderChips();
        updateHints();
        scheduleDraft();
        return added;
    }

    function intakePlain(files) {
        return intake(Array.prototype.map.call(files, f => ({ file: f, rel: f.name })));
    }

    function intakeFolderInput(files) {
        const arr = Array.prototype.slice.call(files);
        if (!arr.length) return Promise.resolve(0);
        const list = arr.map(f => {
            const rel = f.webkitRelativePath || f.name;
            const parts = String(rel).split('/');
            return { file: f, rel: parts.length > 1 ? parts.slice(1).join('/') : f.name };
        });
        return intake(list);
    }

    async function readEntry(entry, prefix, out) {
        if (entry.isFile) {
            const file = await new Promise((res, rej) => entry.file(res, rej));
            out.push({ file: file, rel: prefix + file.name });
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            let batch;
            do {
                batch = await new Promise((res, rej) => reader.readEntries(res, rej));
                for (const child of batch) await readEntry(child, prefix + entry.name + '/', out);
            } while (batch && batch.length);
        }
    }

    async function intakeDataTransfer(dt) {
        const items = Array.from(dt.items || []);
        const entries = items.map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
        if (!entries.length) return intakePlain(dt.files);
        const out = [];
        for (const en of entries) await readEntry(en, '', out);
        let list = out;
        if (entries.length === 1 && entries[0].isDirectory) {
            if (!folderTouched && !$g('gTitle').value.trim()) $g('gFolder').value = slugify(entries[0].name);
            list = out.map(o => {
                const parts = o.rel.split('/');
                return { file: o.file, rel: parts.length > 1 ? parts.slice(1).join('/') : o.file.name };
            });
        }
        return intake(list);
    }

    /* ---------- ЧИПЫ ---------- */
    function renderChips() {
        const box = $g('imgChips');
        if (!box) return;
        box.innerHTML = '';
        images.forEach((p, i) => {
            const src = previews.get(p) || resolveSrc(p);
            const chip = document.createElement('div');
            chip.className = 'chip';
            chip.innerHTML =
                '<img src="' + esc(src) + '" alt="" onerror="this.style.opacity=.3">' +
                '<span class="cname" title="' + esc(p) + '">' + esc(innerPath(p)) + '</span>' +
                '<button type="button" class="cx" title="Сделать обложкой (первым фото)" onclick="makeCover(' + i + ')">★</button>' +
                '<button type="button" class="cx" title="Убрать из проекта" onclick="removeImg(' + i + ')">×</button>';
            box.appendChild(chip);
        });
        const cnt = $g('imgCount');
        if (cnt) cnt.textContent = images.length;
    }

    function dropPreview(p) {
        if (previews.has(p)) { URL.revokeObjectURL(previews.get(p)); previews.delete(p); }
        if (picked.has(p)) picked.delete(p);
    }

    function removeImg(i) { dropPreview(images[i]); images.splice(i, 1); renderChips(); updateHints(); scheduleDraft(); }

    function makeCover(i) {
        if (i <= 0 || i >= images.length) return;
        const p = images.splice(i, 1)[0];
        images.unshift(p);
        renderChips();
        scheduleDraft();
    }

    function clearImages() {
        images.forEach(dropPreview);
        images = [];
        renderChips(); updateHints();
        scheduleDraft();
    }

    function sortImagesByName() {
        images.sort((a, b) => natCompare(innerPath(a), innerPath(b)));
        renderChips();
        scheduleDraft();
    }

        function addManualPath() {
        const inp = $g('manualPath');
        let v = inp.value.trim().replace(/\\/g, '/');
        if (!v) return;
        let p;
        if (isExternal(v) || v.indexOf(GAL) === 0) p = v;
        else p = GAL + currentSlug() + '/' + innerPath(v);
        if (images.indexOf(p) === -1) images.push(p);   // ← было !== -1
        inp.value = '';
        renderChips(); updateHints();
        scheduleDraft();
    }

    function copyProjectFolder(id) {
        const p = gdata.projects.find(x => x.id === id);
        if (!p) return;
        const folder = p.folder || folderOf((p.images || [])[0] || '') || slugify(p.title) || ('object-' + p.id);
        const path = cfg().physRoot + GAL + folder + '/';
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(path).then(
                () => alert('Путь скопирован:\n' + path),
                () => prompt('Скопируй путь папки объекта:', path)
            );
        } else prompt('Скопируй путь папки объекта:', path);
    }

    /* ---------- ФОРМА ПРОЕКТА ---------- */
    async function onSubmit(e) {
        e.preventDefault();
        const cat = $g('gCat').value;
        if (!cat) { alert('Сначала создай категорию (кнопка «+ кат.»)'); return; }
        if (!images.length) { alert('Добавь хотя бы одно фото: файлы или целую папку объекта.'); return; }
        const saveBtn = $g('galSaveBtn');
        if (saveBtn) { if (saveBtn.disabled) return; saveBtn.disabled = true; }
        const keys = ownerKeysGallery();
        if (linkedReviewId != null && usedByOther(linkedReviewId, keys)) {
            alert('Отзыв #' + linkedReviewId + ' уже используется: ' + usageTextOther(linkedReviewId, keys) +
                '.\nПовторно привязать нельзя — выбери свободный отзыв или освободи связь.');
            if (saveBtn) saveBtn.disabled = false;
            return;
        }
        const slug = currentSlug();
        const busy = gdata.projects.find(p => p.id !== editingId && (p.folder || folderOf((p.images || [])[0] || '')) === slug);
        if (busy && !confirm('Папка «' + slug + '» уже занята проектом #' + busy.id + ' «' + busy.title + '». Всё равно сохранить?')) { if (saveBtn) saveBtn.disabled = false; return; }

        if (!formReadyForFolder()) {
            alert('Для сохранения объекта должны быть заполнены: название, адрес и площадь.');
            if (saveBtn) saveBtn.disabled = false;
            return;
        }
        const tags = $g('gTags').value.split(',').map(s => s.trim()).filter(Boolean);
        const obj = {
            title: $g('gTitle').value.trim(),
            desc: $g('gDesc').value.trim(),
            cat: cat,
            tags: tags,
            area: parseArea($g('gArea') ? $g('gArea').value : null),
            address: $g('gAddr') ? $g('gAddr').value.trim() : '',
            reviewId: linkedReviewId != null ? linkedReviewId : null,
            folder: slug,
            images: images.slice()
        };
        const projectId = editingId || nextId();

        if (editingId) {
            const i = gdata.projects.findIndex(p => p.id === editingId);
            if (i !== -1) gdata.projects[i] = Object.assign({}, gdata.projects[i], obj);
        } else {
            gdata.projects.unshift(Object.assign({ id: projectId }, obj));
        }

        if (picked.size) {
            const root = cfg().physRoot;
            zipStash = {
                section: section, slug: slug, root: root,
                entries: Array.from(picked.entries()).map(pair => ({ name: root + pair[0], file: pair[1] }))
            };
        }

        let mapSynced = false, mapWarn = '';
        const cb = $g('gMapLink');
        if (cb && cb.checked) {
            if (!$g('gMapLat').value.trim() || !$g('gMapLng').value.trim()) await autoGeocodeMarker();
            const lat = parseFloat($g('gMapLat').value);
            const lng = parseFloat($g('gMapLng').value);
            if (isFinite(lat) && isFinite(lng)) {
                upsertMarkerFromProject(section, projectId, obj, lat, lng);
                mapSynced = true; mapDirty = true;
                if (typeof renderMap === 'function') renderMap();
                if (typeof renderReviews === 'function') renderReviews();
                if (typeof populateReviewSelect === 'function') populateReviewSelect();
            } else {
                mapWarn = '\n\n⚠️ Маркер НЕ создан: нет координат. Вставь координаты из 2ГИС в поле адреса или нажми «📍 Найти», затем сохрани объект ещё раз.';
            }
        }

        saveGalleryState();
        saveMapState();

        let report;
        try {
            if (!folderHandle || folderSlug !== slug) await ensureFolderHandle(slug);
            report = await persistObject(mapSynced);
        } catch (err) {
            report = '⚠️ Файлы записать не удалось: ' + (err.message || err) +
                '\nДанные остались в памяти и в локальном кэше админки — повтори сохранение или жми «📦 Скачать пакет».';
        }
        if (saveBtn) saveBtn.disabled = false;
        cancelEdit();
        renderList();
        renderAudit();
        rebuildAllPickers();
        refreshUsage();
        alert('Объект сохранён.\n\n' + report +
            (obj.area != null ? '\n📐 Площадь: ' + fmtArea(obj.area) : '') +
            (mapSynced ? '\n📍 Маркер карты создан/обновлён автоматически.' : '') +
            (obj.reviewId != null ? '\n⭐ Привязан отзыв #' + obj.reviewId + '.' : '') + mapWarn);
    }

    function startEdit(id) {
        const p = gdata.projects.find(x => x.id === id);
        if (!p) return;
        editingId = id;
        $g('gTitle').value = p.title || '';
        $g('gDesc').value = p.desc || '';
        $g('gCat').value = p.cat || '';
        $g('gTags').value = (p.tags || []).join(', ');
        mapTouched.clear();
        addrTouched = !!p.address;
        if ($g('gAddr')) $g('gAddr').value = p.address || deriveAddress(p.title) || '';
        areaTouched = p.area != null;
        if ($g('gArea')) {
            const a = p.area != null ? parseArea(p.area) : deriveArea(p.title);
            $g('gArea').value = a == null ? '' : a;
        }
        images.forEach(dropPreview);
        images = (p.images || []).slice();
        folderTouched = true;
        $g('gFolder').value = p.folder || folderOf((p.images || [])[0] || '') || slugify(p.title) || ('object-' + p.id);
        renderChips(); updateHints();
        syncFolderRename($g('gFolder').value);

        const marker = markerFor(section, id);
        linkedReviewId = p.reviewId != null ? p.reviewId : (marker && marker.reviewId != null ? marker.reviewId : null);
        if ($g('gRevSearch')) $g('gRevSearch').value = '';
        rebuildUsageIndex();
        refreshReviewUI();

        const cb = $g('gMapLink');
        if (cb) {
            cb.checked = marker ? true : mapDefaultOn();
            toggleGalleryMapFields(cb.checked);
            clearGalleryMapFields();
            if (marker) fillGalleryMapFromMarker(marker, p);
            else { fillGalleryMapDefaults(p); autoGeocodeMarker(); }
        }
        $g('galSaveBtn').textContent = 'Сохранить изменения';
        $g('galCancelBtn').classList.remove('hidden');
        updateFolderCreateButton();
        scheduleDraft();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function cancelEdit(options) {
        const skipDraftClear = !!(options && options.skipDraftClear);
        editingId = null;
        const form = $g('projectForm');
        if (form) form.reset();
        images.forEach(dropPreview);
        images = [];
        folderTouched = false;
        addrTouched = false;
        areaTouched = false;
        mapTouched.clear();
        linkedReviewId = null;
        folderHandle = null; folderSlug = null;
        if ($g('gFolder')) $g('gFolder').value = '';
        if ($g('gAddr')) $g('gAddr').value = '';
        if ($g('gArea')) $g('gArea').value = '';
        if ($g('gRevSearch')) $g('gRevSearch').value = '';
        if ($g('folderStatus')) { $g('folderStatus').textContent = ''; $g('folderStatus').style.color = ''; }
        refreshReviewUI();
        renderChips(); updateHints();
        const cb = $g('gMapLink');
        if (cb) { cb.checked = mapDefaultOn(); toggleGalleryMapFields(cb.checked); }
        clearGalleryMapFields();
        if ($g('galSaveBtn')) $g('galSaveBtn').textContent = 'Добавить проект';
        if ($g('galCancelBtn')) $g('galCancelBtn').classList.add('hidden');
        if (!skipDraftClear) clearDraft();
        updateFolderCreateButton();
        updatePhotoZoneEnabled();
    }

    function delProject(id) {
        if (!confirm('Удалить проект из JSON?\nФайлы на диске останутся — папку объекта удали вручную, если она больше не нужна.')) return;
        gdata.projects = gdata.projects.filter(p => p.id !== id);
        saveGalleryState();
        renderList(); renderAudit(); rebuildAllPickers(); refreshUsage();
    }

    function addCategory() {
        const key = prompt('Ключ категории (латиница, без пробелов), напр. shield:');
        if (!key) return;
        const k = slugify(key);
        if (!k) { alert('Пустой ключ'); return; }
        if (gdata.categories.some(c => c.key === k)) { alert('Такой ключ уже есть'); return; }
        const label = prompt('Название для фильтра (напр. Щиты):') || k;
        gdata.categories.push({ key: k, label: label.trim() });
        buildCatSelect();
        $g('gCat').value = k;
        saveGalleryState();
        alert('Категория добавлена. Не забудь сохранить (JSON запишется при следующем сохранении объекта или кнопкой «Скачать JSON»).');
    }

    /* ---------- ЭКСПОРТ / ИМПОРТ JSON ---------- */
    async function exportGallery() {
        const payload = JSON.stringify(gdata, null, 2);
        if (repoRoot && directWrite && await rootPermission(true)) {
            await prepareMapSnapshot();
            await writeRepoFile(cfg().json, payload);
            await writeRepoFile('data/map.json', mapJsonText());
            mapDirty = false;
            writeCache(section, gdata);
            clearGalleryState(); clearMapState();
            updateStoreStatus();
            alert('Записано в папку «' + repoRoot.name + '»: ' + cfg().json + ' и data/map.json. Осталось закоммитить.');
            return;
        }
        download(new Blob([payload], { type: 'application/json' }), cfg().json.split('/').pop());
        alert('Файл ' + cfg().json.split('/').pop() + ' скачан. Замени в data/ и коммить.');
    }

    function importGallery(ev) {
        const f = ev.target.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = e => {
            try {
                const p = JSON.parse(e.target.result);
                gdata = { categories: p.categories || [], projects: p.projects || [] };
                migrationPlan = null;
                saveGalleryState();
                writeCache(section, gdata);
                buildCatSelect(); renderList(); renderAudit(); rebuildAllPickers(); refreshUsage();
                alert('Импортировано проектов: ' + gdata.projects.length);
            } catch (err) { alert('Неверный JSON'); }
        };
        rd.readAsText(f);
        ev.target.value = '';
    }

    /* ---------- БЛОК «МАРКЕР ИЗ ПРОЕКТА» ---------- */
    function toggleGalleryMapFields(show) {
        const f = $g('gMapLinkFields');
        if (f) f.classList.toggle('hidden', !show);
    }

    function clearGalleryMapFields() {
        ['gMapTitle', 'gMapDesc', 'gMapAddr', 'gMapLat', 'gMapLng'].forEach(id => { const el = $g(id); if (el) el.value = ''; });
        const t = $g('gMapType'); if (t) t.value = '';
        const st = $g('gMapGeoStatus'); if (st) { st.textContent = ''; st.className = 'geo-status'; }
    }

    function fillGalleryMapFromMarker(m, p) {
        if (!m) return;
        $g('gMapType').value = m.type || '';
        $g('gMapLat').value = m.coords ? m.coords[0] : '';
        $g('gMapLng').value = m.coords ? m.coords[1] : '';
        syncMapFromProject(p, m);
    }

    function syncMapFromProject(p, marker) {
        const cb = $g('gMapLink');
        if (cb && !cb.checked) return;
        const proj = p || gdata.projects.find(x => x.id === editingId) || null;
        const title = $g('gTitle').value.trim() || (proj && proj.title) || '';
        const desc = $g('gDesc').value.trim() || (proj && proj.desc) || '';
        const addr = projectAddress(proj) || (marker && marker.address) || '';
        if (!mapTouched.has('gMapTitle')) $g('gMapTitle').value = title;
        if (!mapTouched.has('gMapDesc')) $g('gMapDesc').value = desc;
        if (!mapTouched.has('gMapAddr')) $g('gMapAddr').value = addr;
    }

    function fillGalleryMapDefaults(p) { syncMapFromProject(p); }

    async function autoGeocodeMarker() {
        const cb = $g('gMapLink');
        if (!cb || !cb.checked) return;
        if ($g('gMapLat').value.trim() && $g('gMapLng').value.trim()) return;
        const addr = $g('gMapAddr').value.trim();
        const st = $g('gMapGeoStatus');
        if (!addr || !window.RRGEO) return;
        const parsed = window.RRGEO.parseCoords ? window.RRGEO.parseCoords(addr) : null;
        if (parsed) {
            $g('gMapLat').value = parsed.lat.toFixed(6);
            $g('gMapLng').value = parsed.lng.toFixed(6);
            if (st) { st.textContent = '✅ Координаты из адреса: ' + parsed.lat.toFixed(6) + ', ' + parsed.lng.toFixed(6); st.className = 'geo-status ok'; }
            return;
        }
        if (st) { st.textContent = 'Определяю координаты по адресу объекта…'; st.className = 'geo-status load'; }
        try {
            const r = await window.RRGEO.search(addr);
            if (!r.list.length) {
                if (st) { st.textContent = 'Адрес не нашёлся — нажми «📍 Найти» или вставь координаты из 2ГИС.'; st.className = 'geo-status err'; }
                return;
            }
            const best = r.list[0];
            $g('gMapLat').value = best.lat.toFixed(6);
            $g('gMapLng').value = best.lng.toFixed(6);
            if (st) { st.textContent = '✅ ' + (best.label || 'координаты подобраны') + ' — проверь точку на карте.'; st.className = 'geo-status ok'; }
        } catch (e) {
            if (st) { st.textContent = 'Поиск не удался — вставь координаты из 2ГИС.'; st.className = 'geo-status err'; }
        }
    }

    function setupGalleryMapToggle() {
        const cb = $g('gMapLink');
        if (!cb || mapToggleBound) return;
        mapToggleBound = true;
        cb.addEventListener('change', () => {
            toggleGalleryMapFields(cb.checked);
            try { localStorage.setItem('rr_gmap_default', cb.checked ? '1' : '0'); } catch (e) { }
            if (cb.checked) { syncMapFromProject(); autoGeocodeMarker(); }
        });
    }

    function upsertMarkerFromProject(galSection, projectId, projectObj, lat, lng) {
        const type = $g('gMapType').value || (galSection === 'electrical' ? 'electric' : 'flooring');
        const title = $g('gMapTitle').value.trim() || projectObj.title || 'Объект';
        const area = fmtArea(projectObj.area);
        const baseDesc = $g('gMapDesc').value.trim() || projectObj.desc || '';
        const desc = area ? (baseDesc ? baseDesc + ' · ' + area : area) : baseDesc;
        const addr = $g('gMapAddr').value.trim();
        const gallery = { section: galSection, project: projectId };
        const revId = projectObj.reviewId != null ? projectObj.reviewId : null;
        let marker = markerFor(galSection, projectId);
        if (marker) {
            marker.title = title; marker.desc = desc; marker.type = type;
            marker.coords = [lat, lng]; marker.gallery = gallery; marker.address = addr;
        } else {
            marker = { id: nextMapId(), type: type, coords: [lat, lng], title: title, desc: desc, reviewId: revId, gallery: gallery, address: addr };
            mapData.push(marker);
        }
        if (typeof syncMarkerReview === 'function') syncMarkerReview(marker, revId);
        else marker.reviewId = revId;
        return marker;
    }

    /* ---------- ZIP БЕЗ БИБЛИОТЕК (store) ---------- */
    const CRC_TABLE = (function () {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            t[n] = c >>> 0;
        }
        return t;
    })();

    function crc32(buf) {
        let c = 0xFFFFFFFF;
        for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }

    function dosDateTime(d) {
        const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2));
        const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
        return { time: time, date: date };
    }

    async function buildZip(entries) {
        const enc = new TextEncoder();
        const parts = [], central = [];
        let offset = 0;
        for (const e of entries) {
            const data = new Uint8Array(await e.file.arrayBuffer());
            const nameBytes = enc.encode(e.name);
            const crc = crc32(data);
            const dt = dosDateTime(new Date(e.file.lastModified || Date.now()));
            const lh = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(lh.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true);
            lv.setUint16(8, 0, true);
            lv.setUint16(10, dt.time, true);
            lv.setUint16(12, dt.date, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, data.length, true);
            lv.setUint32(22, data.length, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            lh.set(nameBytes, 30);
            parts.push(lh, data);

            const ch = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(ch.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, dt.time, true);
            cv.setUint16(14, dt.date, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, data.length, true);
            cv.setUint32(24, data.length, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint32(42, offset, true);
            ch.set(nameBytes, 46);
            central.push(ch);
            offset += lh.length + data.length;
        }
        const cdSize = central.reduce((s, c) => s + c.length, 0);
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(8, central.length, true);
        ev.setUint16(10, central.length, true);
        ev.setUint32(12, cdSize, true);
        ev.setUint32(16, offset, true);
        return new Blob(parts.concat(central, [eocd]), { type: 'application/zip' });
    }

    async function downloadObjectZip() {
        let entries = null, sec = section, slug = currentSlug(), root = cfg().physRoot;
        if (picked.size) {
            entries = Array.from(picked.entries()).filter(pair => !writtenViaHandle.has(pair[0]))
                .map(pair => ({ name: root + pair[0], file: pair[1] }));
        } else if (zipStash) {
            entries = zipStash.entries; sec = zipStash.section; slug = zipStash.slug; root = zipStash.root;
        }
        if (!entries || !entries.length) {
            alert('ZIP собирается из файлов, выбранных в этом сеансе.\nВыбери папку/файлы объекта (или сохрани проект) и нажми снова.');
            return;
        }
        const btn = $g('zipBtn');
        const old = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Собираю ZIP…'; }
        try {
            const blob = await buildZip(entries);
            download(blob, sec + '-gallery-' + slug + '.zip');
            alert('ZIP с фото готов: ' + entries.length + ' шт.\n\nРаспакуй в КОРЕНЬ репозитория.\nJSON галереи и карта сохраняются кнопкой «Сохранить» или «📦 Скачать пакет».');
        } catch (err) {
            alert('Не удалось собрать ZIP: ' + err.message);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = old; }
        }
    }

    /* ---------- МИГРАЦИЯ СТАРЫХ ПУТЕЙ ---------- */
    function uniqueSlug(base, used) {
        let s = base || 'object';
        let i = 2;
        while (used.has(s)) { s = base + '-' + i; i++; }
        return s;
    }

    function buildMigrationPlan() {
        const c = cfg();
        const used = new Set();
        const srcMap = new Map();
        const items = [];
        const changes = [];
        const shared = [];

        gdata.projects.forEach(p => {
            const modern = (p.images || []).find(isModern);
            if (modern) used.add(folderOf(modern));
        });

        gdata.projects.forEach(p => {
            const imgs = p.images || [];
            if (!imgs.length) return;
            const legacy = imgs.filter(x => !isModern(x));
            const modern = imgs.find(isModern);
            let slug = modern ? folderOf(modern) : (p.folder || slugify(p.title) || ('object-' + p.id));
            slug = slugify(slug) || ('object-' + p.id);
            if (!legacy.length) { p.folder = slug; return; }

            const known = legacy.map(s => srcMap.get(normSrc(s))).filter(Boolean);
            if (known.length === legacy.length) slug = folderOf(known[0]);
            else slug = uniqueSlug(slug, used);
            used.add(slug);

            p.images = imgs.map(s => {
                if (isModern(s)) return s;
                const src = normSrc(s);
                if (srcMap.has(src)) { shared.push(src); return srcMap.get(src); }
                const parts = src.split('/');
                const inner = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
                const dst = GAL + slug + '/' + inner;
                srcMap.set(src, dst);
                items.push({ src: src, dst: dst });
                return dst;
            });
            p.folder = folderOf(p.images[0]) || slug;
            changes.push({ id: p.id, title: p.title, folder: p.folder, count: legacy.length });
        });

        return { section: section, physRoot: c.physRoot, items: items, changes: changes, shared: shared };
    }

    function migrateGalleryFolders() {
        const legacyCount = gdata.projects.filter(p => (p.images || []).some(x => !isModern(x))).length;
        if (!legacyCount) { alert('Все проекты уже разложены по папкам объектов — переносить нечего.'); return; }
        if (!confirm('Переписать пути ' + legacyCount + ' проект(ов) в gallery/<папка объекта>/ ?\n\nJSON изменится в памяти админки и в локальном кэше; файлы на диске перенесёт скрипт (.bat / .sh), JSON запишется при следующем сохранении.')) return;
        cancelEdit();
        migrationPlan = buildMigrationPlan();
        saveGalleryState();
        renderList(); renderAudit(); rebuildAllPickers();
        const rep = $g('migrateReport');
        if (rep) {
            const lines = migrationPlan.changes.map(ch => '#' + ch.id + ' · ' + ch.count + ' фото → ' + migrationPlan.physRoot + GAL + ch.folder + '/');
            rep.innerHTML = 'Готово: проектов ' + migrationPlan.changes.length + ', файлов ' + migrationPlan.items.length + '.' +
                (migrationPlan.shared.length ? ' Общих фото (переносятся один раз): ' + migrationPlan.shared.length + '.' : '') +
                '<br>1) Скачай скрипт (.bat для Windows) и положи его в КОРЕНЬ репозитория, запусти. 2) Запиши JSON на диск: «Скачать JSON» или сохрани любой объект. 3) Коммить.' +
                '<br><span style="color:#888">' + lines.map(esc).join('<br>') + '</span>';
        }
        alert('Пути переписаны.\n\n1) Скачай скрипт переноса (.bat / .sh), положи в корень репозитория и запусти.\n2) Запиши JSON на диск («Скачать JSON» или сохранение объекта).\n3) Коммить.');
    }

    const winPath = p => p.replace(/\//g, '\\');
    const shq = s => "'" + String(s).replace(/'/g, "'''") + "'";

    function downloadMigrationScript(kind) {
        if (!migrationPlan || !migrationPlan.items.length) {
            alert('Сначала нажми «🚚 Разложить по папкам» — тогда появится план переноса.');
            return;
        }
        const plan = migrationPlan;
        const dirs = Array.from(new Set(plan.items.map(i => plan.physRoot + i.dst.split('/').slice(0, -1).join('/'))));
        let text, name;
        if (kind === 'sh') {
            const L = ['#!/usr/bin/env bash', '# Перенос фото галереи в папки объектов — раздел ' + plan.section,
                '# Положи файл в КОРЕНЬ репозитория и выполни: bash ' + plan.section + '-gallery-move.sh',
                'set -u', 'cd "$(dirname "$0")" || exit 1', ''];
            dirs.forEach(d => L.push('mkdir -p ' + shq(d)));
            L.push('');
            plan.items.forEach(i => {
                const s = plan.physRoot + i.src, d = plan.physRoot + i.dst;
                L.push('if [ -f ' + shq(s) + ' ] && [ ! -e ' + shq(d) + ' ]; then mv ' + shq(s) + ' ' + shq(d) + '; echo "OK   ' + s + '"; else echo "SKIP/NET ' + s + '"; fi');
            });
            L.push('', 'echo "Готово. Теперь замени ' + cfg().json + ' и коммить."');
            text = L.join('\n') + '\n';
            name = plan.section + '-gallery-move.sh';
        } else {
            const L = ['@echo off', 'chcp 65001 >nul', 'setlocal', 'cd /d "%~dp0"',
                'echo === Перенос фото галереи: раздел ' + plan.section + ' ===', ''];
            dirs.forEach(d => L.push('if not exist "' + winPath(d) + '" mkdir "' + winPath(d) + '"'));
            L.push('');
            plan.items.forEach(i => {
                const s = winPath(plan.physRoot + i.src), d = winPath(plan.physRoot + i.dst);
                L.push('if not exist "' + s + '" echo NET  "' + s + '"');
                L.push('if exist "' + s + '" if not exist "' + d + '" move "' + s + '" "' + d + '" >nul');
                L.push('if exist "' + s + '" if exist "' + d + '" echo SKIP "' + d + '"');
            });
            L.push('', 'echo.', 'echo Готово. Теперь замени ' + cfg().json + ' и коммить.', 'pause');
            text = L.join('\r\n') + '\r\n';
            name = plan.section + '-gallery-move.bat';
        }
        download(new Blob([text], { type: 'text/plain;charset=utf-8' }), name);
        alert(name + ' скачан.\n\nПоложи его в КОРЕНЬ репозитория (рядом с admin.html) и запусти.\nСкрипт создаёт папки объектов и переносит фото; существующие файлы не перезаписывает.');
    }

    /* ---------- ВЫБОР ПРОЕКТА ГАЛЕРЕИ В ФОРМАХ «КАРТА» и «ОТЗЫВЫ» ---------- */
    const pickerCache = { flooring: null, electrical: null };
    const pickers = [];
    let pickerStylesDone = false;
    const selValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

    function projectsOf(sec) {
        if (sec === section && gdata.projects && gdata.projects.length) return gdata.projects;
        return pickerCache[sec] || [];
    }

    function findProjectAny(id) {
        const want = String(id);
        for (const sec of ['flooring', 'electrical']) {
            const p = projectsOf(sec).find(x => String(x.id) === want);
            if (p) return { sec: sec, proj: p };
        }
        return null;
    }

    function optionLabel(p) {
        const t = String(p.title || 'без названия');
        const short = t.length > 58 ? t.slice(0, 58) + '…' : t;
        const area = fmtArea(p.area != null ? p.area : deriveArea(p.title));
        return '#' + p.id + ' · ' + short + (area ? ' · ' + area : '') + ' (' + (p.images || []).length + ' фото)';
    }

    function pickerStyles() {
        if (pickerStylesDone) return;
        pickerStylesDone = true;
        const st = document.createElement('style');
        st.textContent =
            '.gal-proj-meta{font-size:12px;color:#888;margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;}' +
            '.gal-proj-meta a{color:var(--primary-color);text-decoration:none;}' +
            '.gal-proj-meta a:hover{text-decoration:underline;}' +
            '.gal-proj-meta .warn{color:#f5a623;}' +
            '.gal-proj-meta button{background:none;border:1px solid #3a3a3a;color:#aaa;border-radius:5px;cursor:pointer;font-size:11px;padding:2px 7px;font-family:inherit;}' +
            '.gal-proj-meta button:hover{border-color:var(--primary-color);color:#fff;}';
        document.head.appendChild(st);
    }

    async function fetchProjects(sec) {
        try {
            const r = await fetch(GSECTIONS[sec].json, { cache: 'no-store' });
            const j = r.ok ? await r.json() : { projects: [] };
            pickerCache[sec] = j.projects || [];
        } catch (e) {
            pickerCache[sec] = pickerCache[sec] || [];
        }
        return pickerCache[sec];
    }

    function ensureOption(pk, v) {
        const val = String(v == null ? '' : v);
        if (!val) return;
        if (Array.from(pk.projSel.options).some(o => o.value === val)) return;
        const found = findProjectAny(val);
        const o = document.createElement('option');
        o.value = val;
        o.textContent = found ? optionLabel(found.proj) : '#' + val + ' — проекта нет в JSON';
        if (!found) o.dataset.missing = '1';
        pk.projSel.appendChild(o);
        if (found && !pk.secSel.value) pk.secSel.value = found.sec;
    }

    function updatePickerMeta(pk) {
        if (!pk.meta) return;
        const val = selValueDesc.get.call(pk.projSel);
        const sec = pk.secSel.value;
        if (!val) {
            pk.meta.innerHTML = '<span>Проект не выбран — кнопки «🖼 Фото» в балуне карты не будет.</span>' +
                '<button type="button" data-refresh="1">🔄 обновить список</button>';
            return;
        }
        const found = findProjectAny(val);
        if (!found || (sec && found.sec !== sec)) {
            pk.meta.innerHTML = '<span class="warn">⚠️ проекта #' + esc(val) + ' нет в ' +
                (sec ? GSECTIONS[sec].json : 'JSON галереи') + ' — ссылка с карты будет битой.</span>' +
                '<button type="button" data-refresh="1">🔄 обновить</button>';
            return;
        }
        const p = found.proj;
        const folder = p.folder || folderOf((p.images || [])[0] || '') || '—';
        const area = fmtArea(p.area != null ? p.area : deriveArea(p.title));
        pk.meta.innerHTML =
            '<a href="' + GSECTIONS[found.sec].page + '?project=' + encodeURIComponent(p.id) + '" target="_blank">🔗 открыть проект #' + p.id + '</a>' +
            '<span>' + (area ? area + ' · ' : '') + (p.images || []).length + ' фото · ' + esc(GSECTIONS[found.sec].physRoot + GAL + folder + '/') + '</span>' +
            '<button type="button" data-refresh="1">🔄</button>';
    }

    function rebuildPicker(pk) {
        const cur = selValueDesc.get.call(pk.projSel);
        const sec = pk.secSel.value;
        pk.projSel.innerHTML = '';
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '— не выбран —';
        pk.projSel.appendChild(empty);

        const addGroup = (label, secKey) => {
            const list = projectsOf(secKey).slice().sort((a, b) => (a.id || 0) - (b.id || 0));
            if (!list.length) return;
            const box = label ? document.createElement('optgroup') : pk.projSel;
            if (label) { box.label = label; pk.projSel.appendChild(box); }
            list.forEach(p => {
                const o = document.createElement('option');
                o.value = String(p.id);
                o.textContent = optionLabel(p);
                box.appendChild(o);
            });
        };

        if (sec) addGroup('', sec);
        else { addGroup('🔨 Полы', 'flooring'); addGroup('⚡ Электрика', 'electrical'); }

        pk.projSel.value = cur;
        updatePickerMeta(pk);
    }

    function rebuildAllPickers() { pickers.forEach(rebuildPicker); }

    async function refreshGalleryProjectPickers() {
        await Promise.all([fetchProjects('flooring'), fetchProjects('electrical')]);
        rebuildAllPickers();
        rebuildUsageIndex();
        decorateReviewsList();
    }

    function buildPicker(secSelId, projSelId) {
        const secSel = $g(secSelId);
        let projEl = $g(projSelId);
        if (!secSel || !projEl) return;
        pickerStyles();

        if (projEl.tagName !== 'SELECT') {
            const sel = document.createElement('select');
            sel.id = projEl.id;
            sel.title = 'Проект галереи: id из data/gallery-<раздел>.json';
            projEl.parentNode.replaceChild(sel, projEl);
            projEl = sel;
        }
        const meta = document.createElement('div');
        meta.className = 'gal-proj-meta';
        projEl.parentNode.appendChild(meta);

        const pk = { secSel: secSel, projSel: projEl, meta: meta };
        pickers.push(pk);

        Object.defineProperty(projEl, 'value', {
            configurable: true,
            get() { return selValueDesc.get.call(projEl); },
            set(v) { ensureOption(pk, v); selValueDesc.set.call(projEl, String(v == null ? '' : v)); updatePickerMeta(pk); }
        });

        secSel.addEventListener('change', () => rebuildPicker(pk));
        projEl.addEventListener('change', () => {
            const v = selValueDesc.get.call(projEl);
            const found = v ? findProjectAny(v) : null;
            if (found && !secSel.value) secSel.value = found.sec;
            updatePickerMeta(pk);
        });
        meta.addEventListener('click', e => {
            if (e.target && e.target.dataset && e.target.dataset.refresh) refreshGalleryProjectPickers();
        });

        rebuildPicker(pk);
    }

    function initProjectPickers() {
        buildPicker('fMapGalSec', 'fMapGalProj');
        buildPicker('mGalSec', 'mGalProj');
        refreshGalleryProjectPickers();
        document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
            if (t.dataset.entity === 'map' || t.dataset.entity === 'reviews') {
                rebuildAllPickers();
                refreshUsage();
            }
            if (t.dataset.entity === 'gallery') { renderList(); renderAudit(); }
        }));
    }

    /* ---------- АВТОСОХРАНЕНИЕ: НА ДИСК ИЛИ ПАКЕТОМ ---------- */
    const IDB_NAME = 'rr-admin', IDB_STORE = 'handles', IDB_KEY = 'repoRoot';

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
    async function idbSet(key, val) {
        const db = await idbOpen();
        return new Promise((res, rej) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(val, key);
            tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
        });
    }
    async function idbGet(key) {
        const db = await idbOpen();
        return new Promise((res, rej) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const q = tx.objectStore(IDB_STORE).get(key);
            q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error);
        });
    }

    const fsSupported = () => typeof window.showDirectoryPicker === 'function';

    async function rootPermission(ask) {
        if (!repoRoot) return false;
        const opts = { mode: 'readwrite' };
        try {
            if (await repoRoot.queryPermission(opts) === 'granted') return true;
            if (!ask) return false;
            return (await repoRoot.requestPermission(opts)) === 'granted';
        } catch (e) { return false; }
    }

    async function writeRepoFile(path, data) {
        const parts = String(path).split('/').filter(Boolean);
        let dir = repoRoot;
        for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: true });
        const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
        const w = await fh.createWritable();
        await w.write(data);
        await w.close();
    }

    async function diskMapObjects() {
        try {
            const r = await fetch('data/map.json', { cache: 'no-store' });
            if (!r.ok) return [];
            const j = await r.json();
            return Array.isArray(j) ? j : (j.objects || []);
        } catch (e) { return []; }
    }

    async function prepareMapSnapshot() {
        const mem = (typeof normalizeMapData === 'function' && typeof mapData !== 'undefined') ? normalizeMapData(mapData) : [];
        const disk = await diskMapObjects();
        const byId = new Map();
        disk.forEach(d => { if (!deletedMarkerIds.has(d.id)) byId.set(d.id, d); });
        mem.forEach(m => byId.set(m.id, m));
        deletedMarkerIds.forEach(id => byId.delete(id));
        mapSnapshot = Array.from(byId.values()).sort((a, b) => (a.id || 0) - (b.id || 0));
        return mapSnapshot;
    }

    function mapJsonText() {
        const arr = mapSnapshot || ((typeof normalizeMapData === 'function' && typeof mapData !== 'undefined') ? normalizeMapData(mapData) : []);
        return JSON.stringify({ objects: arr }, null, 2);
    }

    function packageEntries(withPhotos) {
        const list = [];
        if (withPhotos) picked.forEach((f, p) => { if (!writtenViaHandle.has(p)) list.push({ name: cfg().physRoot + p, file: f }); });
        list.push({ name: cfg().json, file: new File([JSON.stringify(gdata, null, 2)], 'gallery.json', { type: 'application/json' }) });
        list.push({ name: 'data/map.json', file: new File([mapJsonText()], 'map.json', { type: 'application/json' }) });
        list.push({
            name: 'README-РАСПАКОВАТЬ.txt',
            file: new File([
                'Распакуй содержимое архива в КОРЕНЬ репозитория (рядом с admin.html), с заменой файлов.\r\n' +
                'Внутри:\r\n' +
                '  ' + cfg().json + ' — галерея раздела\r\n' +
                '  data/map.json — маркеры карты\r\n' +
                '  ' + cfg().physRoot + GAL + '<папка объекта>/ — фото\r\n' +
                'После распаковки: git add -A && git commit && git push.\r\n'
            ], 'README.txt', { type: 'text/plain' })
        });
        return list;
    }

    function updateStoreStatus(msg, cls) {
        const el = $g('rrStoreStatus');
        if (!el) return;
        if (msg) { el.textContent = msg; el.style.color = cls === 'err' ? '#f5a623' : ''; return; }
        if (!fsSupported()) { el.textContent = 'Браузер без прямой записи (нужен Chrome/Edge) — сохраняем одним ZIP-пакетом.'; return; }
        el.textContent = repoRoot
            ? 'Папка репозитория: ' + repoRoot.name + (directWrite ? ' — запись включена. Папка объекта создаётся кнопкой «📁 Создать папку».' : ' — запись выключена, отдаём ZIP.')
            : 'Папка не выбрана — после сохранения скачивается ZIP-пакет (фото + оба JSON).';
    }

    async function pickRepoRoot() {
        if (!fsSupported()) { alert('Этот браузер не умеет писать файлы на диск.\nОткрой админку в Chrome или Edge — либо пользуйся ZIP-пакетом.'); return; }
        try {
            const h = await window.showDirectoryPicker({ mode: 'readwrite' });
            try { await h.getFileHandle('admin.html'); }
            catch (e) {
                if (!confirm('В этой папке нет admin.html. Это точно корень репозитория razum-remont?')) return;
            }
            repoRoot = h;
            const ok = await rootPermission(true);
            try { await idbSet(IDB_KEY, h); } catch (e) { }
            updateStoreStatus(ok ? '' : 'Папка выбрана, но доступ не подтверждён — нажми кнопку ещё раз.', ok ? '' : 'err');
            if (ok) {
                alert('Готово. Теперь:\n• заполни название, адрес и площадь;\n• нажми «📁 Создать папку» — она появится на диске;\n• потом кидай фото в дропзону — они лягут в папку;\n• JSON и map.json пишутся прямо в репозиторий.');
                updateFolderCreateButton();
                updatePhotoZoneEnabled();
            }
        } catch (e) {
            if (e && e.name === 'AbortError') return;
            alert('Не удалось получить доступ к папке: ' + (e.message || e));
        }
    }

    async function restoreRepoRoot() {
        if (!fsSupported()) { updateStoreStatus(); return; }
        try {
            const h = await idbGet(IDB_KEY);
            if (h) { repoRoot = h; await rootPermission(false); }
        } catch (e) { }
        updateStoreStatus();
    }

    async function persistObject(mapSynced) {
        if (!repoRoot && fsSupported()) {
            try {
                const h = await idbGet(IDB_KEY);
                if (h) { repoRoot = h; await rootPermission(false); }
            } catch (e) { }
        }
        await prepareMapSnapshot();
        const photos = picked.size;
        const pins = mapSnapshot ? mapSnapshot.length : 0;

        const canWrite = repoRoot && directWrite && await rootPermission(true);

        if (canWrite) {
            let n = 0;
            for (const [p, f] of picked) {
                if (writtenViaHandle.has(p)) continue;
                const parts = (cfg().physRoot + p).split('/').filter(Boolean);
                let dir = repoRoot;
                try {
                    for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: true });
                    const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
                    const w = await fh.createWritable();
                    await w.write(f);
                    await w.close();
                    n++;
                } catch (e) { console.warn('RR: не удалось записать фото', p, e && e.message); }
            }
            try {
                await writeRepoFile(cfg().json, JSON.stringify(gdata, null, 2));
                await writeRepoFile('data/map.json', mapJsonText());
            } catch (e) {
                updateStoreStatus('❌ Ошибка записи JSON: ' + (e.message || e), 'err');
                throw e;
            }
            mapDirty = false;
            writeCache(section, gdata);
            clearGalleryState(); clearMapState();
            updateStoreStatus('✅ Записано в «' + repoRoot.name + '»: ' + cfg().json + ', data/map.json (' + pins + ' маркеров)' + (n ? ', фото ' + n + ' шт.' : ''));
            return 'Записано прямо в папку «' + repoRoot.name + '»:\n• ' + cfg().json +
                '\n• data/map.json — маркеров: ' + pins +
                (n ? '\n• фото: ' + n + ' шт. в ' + cfg().physRoot + GAL + currentSlug() + '/' : '') +
                '\n\nОсталось закоммитить.';
        }
        const blob = await buildZip(packageEntries(true));
        download(blob, section + '-object-' + currentSlug() + '.zip');
        return 'Скачан ZIP-пакет: фото (' + photos + '), ' + cfg().json + ', data/map.json (маркеров: ' + pins + ').' +
            '\nРаспакуй его в КОРЕНЬ репозитория с заменой — папки создадутся сами, дальше коммит.' +
            (fsSupported() ? '\n\nЧтобы ничего не распаковывать: «📂 Выбрать папку репозитория» и разреши запись.' : '');
    }

    async function downloadGalleryPackage() {
        const btn = $g('rrPackBtn');
        const old = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Собираю…'; }
        try {
            await prepareMapSnapshot();
            const blob = await buildZip(packageEntries(true));
            download(blob, section + '-package.zip');
            alert('Пакет скачан: фото + ' + cfg().json + ' + data/map.json.\nРаспакуй в корень репозитория с заменой и коммить.');
        } catch (e) {
            alert('Не удалось собрать пакет: ' + (e.message || e));
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = old; }
        }
    }

    function injectStoreBlock() {
        if ($g('rrStoreBlock')) return;
        const pane = $g('paneGallery');
        if (!pane) return;
        revStyles();
        const box = document.createElement('div');
        box.className = 'export-section';
        box.id = 'rrStoreBlock';
        box.innerHTML =
            '<h3>💾 Автосохранение объекта и маркера</h3>' +
            '<p>После сохранения проекта всё пишется само: JSON галереи, <code>data/map.json</code> и фото. ' +
            'Папка объекта создаётся кнопкой «📁 Создать папку» (активна, когда заполнены название, адрес и площадь). ' +
            'Черновик формы и несохранённые правки переживают перезагрузку страницы.</p>' +
            '<button type="button" class="btn btn-primary" id="rrPickRoot">📂 Выбрать папку репозитория</button>' +
            '<button type="button" class="btn btn-secondary" id="rrPackBtn">📦 Скачать пакет (фото + JSON + карта)</button>' +
            '<button type="button" class="btn btn-success" id="rrAllMarkersBtn">📍 Маркеры для всех объектов</button>' +
            '<label class="map-toggle-label" style="margin-top:10px;"><input type="checkbox" id="rrDirectWrite" checked> Писать на диск сразу после сохранения</label>' +
            '<div class="path-preview" id="rrStoreStatus"></div>' +
            '<div class="marker-report" id="rrMarkersReport"></div>';
        const migration = $g('migrateReport');
        const anchor = migration ? migration.closest('.export-section') : null;
        if (anchor) pane.insertBefore(box, anchor); else pane.appendChild(box);

        $g('rrPickRoot').addEventListener('click', pickRepoRoot);
        $g('rrPackBtn').addEventListener('click', downloadGalleryPackage);
        $g('rrAllMarkersBtn').addEventListener('click', makeMarkersForAll);
        $g('rrDirectWrite').addEventListener('change', e => { directWrite = e.target.checked; updateStoreStatus(); updateFolderCreateButton(); updatePhotoZoneEnabled(); });
        updateStoreStatus();
    }

    function mapDefaultOn() { try { return localStorage.getItem('rr_gmap_default') !== '0'; } catch (e) { return true; } }

    function hookMapDeletions() {
        const orig = window.delMapMarker;
        if (typeof orig !== 'function' || orig.__rrHooked) return;
        const wrapped = function (id) {
            const before = (typeof mapData !== 'undefined') ? mapData.length : 0;
            orig.apply(this, arguments);
            const after = (typeof mapData !== 'undefined') ? mapData.length : 0;
            if (after < before) deletedMarkerIds.add(parseInt(id, 10));
            mapDirty = true;
            saveMapState();
            renderList(); renderAudit(); refreshUsage();
        };
        wrapped.__rrHooked = true;
        window.delMapMarker = wrapped;
    }

    function refreshGalleryForMap() {
        renderList();
        renderAudit();
        rebuildAllPickers();
        refreshUsage();
    }

    function hookMapLoad() {
        const orig = window.loadMap;
        if (typeof orig === 'function' && !orig.__rrHooked) {
            const wrapped = function () {
                const r = orig.apply(this, arguments);
                if (r && typeof r.then === 'function') r.then(refreshGalleryForMap, refreshGalleryForMap);
                else refreshGalleryForMap();
                return r;
            };
            wrapped.__rrHooked = true;
            window.loadMap = wrapped;
        }
        const started = Date.now();
        let done = false;
        const tick = () => {
            if (done) return;
            if (typeof mapData !== 'undefined' && mapData.length) {
                done = true;
                refreshGalleryForMap();
                return;
            }
            if (Date.now() - started > 20000) { done = true; return; }
            setTimeout(tick, 250);
        };
        setTimeout(tick, 200);
    }

    function injectFolderStatus() {
        if ($g('folderStatus')) return;
        const folderGroup = $g('gFolder');
        if (!folderGroup) return;
        const anchor = (folderGroup.closest('.geo-row') || folderGroup).parentNode;
        const st = document.createElement('div');
        st.className = 'path-preview';
        st.id = 'folderStatus';
        anchor.appendChild(st);
    }

    window.clearDraftManually = function () {
        clearDraft();
        const notice = $g('sectionNotice');
        if (notice) notice.classList.add('hidden');
    };

    /* ---------- МАССОВАЯ ПРОСТАНОВКА МАРКЕРОВ ---------- */
    async function makeMarkersForAll() {
        if (typeof mapData === 'undefined') { alert('Данные карты не загружены. Открой вкладку «Карта» и повтори.'); return; }
        const list = gdata.projects.slice();
        if (!list.length) { alert('В этом разделе нет объектов.'); return; }
        if (!confirm('Создать/обновить маркеры для ' + list.length + ' объектов раздела «' + cfg().label + '»?\n\nКоординаты берутся из существующего маркера, из координат в адресе или ищутся по адресу (OSM). Объекты без адреса будут пропущены.')) return;
        const btn = $g('rrAllMarkersBtn');
        const old = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Проставляю…'; }
        revStyles();
        const rep = $g('rrMarkersReport');
        const lines = [];
        let created = 0, updated = 0, skipped = 0;
        for (const p of list) {
            const addr = String(p.address || deriveAddress(p.title) || '').trim();
            const existing = markerFor(section, p.id);
            let coords = null;
            if (existing && Array.isArray(existing.coords) && isFinite(existing.coords[0]) && isFinite(existing.coords[1])) {
                coords = [existing.coords[0], existing.coords[1]];
            }
            if (!coords && addr && window.RRGEO && window.RRGEO.parseCoords) {
                const c = window.RRGEO.parseCoords(addr);
                if (c) coords = [c.lat, c.lng];
            }
            if (!coords && addr && window.RRGEO) {
                if (rep) rep.innerHTML = 'Ищу координаты: ' + esc(p.title) + '…<br>' + lines.map(esc).join('<br>');
                try {
                    const r = await window.RRGEO.search(addr);
                    if (r.list.length) coords = [r.list[0].lat, r.list[0].lng];
                } catch (e) { }
            }
            if (!coords) {
                skipped++;
                lines.push('⚠️ #' + p.id + ' ' + p.title + ' — ' + (addr ? 'адрес не нашёлся: ' + addr : 'нет адреса'));
                continue;
            }
            const type = section === 'electrical' ? 'electric' : 'flooring';
            const area = fmtArea(p.area != null ? p.area : deriveArea(p.title));
            const desc = area ? ((p.desc || '') ? p.desc + ' · ' + area : area) : (p.desc || '');
            if (existing) {
                existing.title = p.title;
                existing.desc = desc;
                existing.type = type;
                existing.coords = coords;
                existing.address = addr;
                if (p.reviewId != null) existing.reviewId = p.reviewId;
                updated++;
                lines.push('✏️ #' + p.id + ' → маркер #' + existing.id + ' (' + coords[0].toFixed(5) + ', ' + coords[1].toFixed(5) + ')');
            } else {
                const m = {
                    id: nextMapId(),
                    type: type,
                    coords: coords,
                    title: p.title,
                    desc: desc,
                    reviewId: p.reviewId != null ? p.reviewId : null,
                    gallery: { section: section, project: p.id },
                    address: addr
                };
                mapData.push(m);
                created++;
                lines.push('✅ #' + p.id + ' → новый маркер #' + m.id + ' (' + coords[0].toFixed(5) + ', ' + coords[1].toFixed(5) + ')');
            }
            if (!p.address && addr) p.address = addr;
            if (p.area == null) { const a = deriveArea(p.title); if (a != null) p.area = a; }
        }
        mapDirty = true;
        saveGalleryState();
        saveMapState();
        if (typeof renderMap === 'function') renderMap();
        renderList();
        renderAudit();
        refreshUsage();
        let saved = '';
        try { saved = await persistObject(true); }
        catch (err) { saved = '⚠️ Записать файлы не удалось: ' + (err.message || err) + '\nЖми «📦 Скачать пакет».'; }
        if (rep) rep.innerHTML = lines.map(esc).join('<br>');
        if (btn) { btn.disabled = false; btn.textContent = old; }
        alert('Маркеры: создано ' + created + ', обновлено ' + updated + ', пропущено ' + skipped + '.\n\n' + saved +
            (skipped ? '\n\nПропущенным объектам впиши адрес или координаты из 2ГИС и повтори.' : ''));
    }

    /* ---------- ВОССТАНОВЛЕНИЕ ЧЕРНОВИКА ФОРМЫ ---------- */
    function restoreDraftIfNeeded() {
        const draft = loadDraft();
        if (!draft) return;
        if (draft.section && draft.section !== section) {
            const sel = $g('sectionSel');
            if (sel) sel.value = draft.section;
            section = draft.section;
        }
        if (draft.editingId != null) {
            const p = gdata.projects.find(x => x.id === draft.editingId);
            if (p) { startEdit(p.id); return; }
        }
        const f = draft.fields || {};
        if ($g('gTitle')) $g('gTitle').value = f.title || '';
        if ($g('gDesc')) $g('gDesc').value = f.desc || '';
        if ($g('gCat') && f.cat) $g('gCat').value = f.cat;
        if ($g('gTags')) $g('gTags').value = f.tags || '';
        if ($g('gArea')) $g('gArea').value = f.area || '';
        if ($g('gAddr')) $g('gAddr').value = f.address || '';
        if ($g('gFolder')) $g('gFolder').value = f.folder || '';
        folderTouched = !!draft.folderTouched;
        addrTouched = !!draft.addrTouched;
        areaTouched = !!draft.areaTouched;
        linkedReviewId = draft.reviewId != null ? draft.reviewId : null;
        images = Array.isArray(draft.images) ? draft.images.slice() : [];
        renderChips(); updateHints();
        updateFolderCreateButton();
        updatePhotoZoneEnabled();
        refreshReviewUI();

        // ВАЖНО: если это новый объект и в черновике есть папка — пробуем
        // подхватить её на диске (она могла остаться после ребута Live Server).
        // Без этого дропзона будет заблокирована, и пользователь не сможет
        // кинуть фото повторно.
        const slug = f.folder || '';
        if (!draft.editingId && slug && directWrite && repoRoot) {
            ensureFolderHandle(slug).then(ok => {
                if (ok) {
                    updatePhotoZoneEnabled();
                    updateFolderCreateButton();
                }
            });
        }
    }

    /* ---------- ИНИЦИАЛИЗАЦИЯ ---------- */
    function init() {
        const dz = $g('dropzone'), fp = $g('filePick'), fol = $g('folderPick');
        if (dz) {
            dz.addEventListener('click', async () => {
                // если папка нужна но handle потерян после ребута — создаём автоматически
                if (!folderHandle && directWrite && repoRoot) {
                    const ok = await ensureFolderIfNeeded();
                    if (!ok) { alert('Сначала создай папку объекта кнопкой «📁 Создать папку».'); return; }
                }
                if (fp) fp.click();
            });
            ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
            ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
            dz.addEventListener('drop', async e => {
                e.preventDefault();
                if (!folderHandle && directWrite && repoRoot) {
                    const ok = await ensureFolderIfNeeded();
                    if (!ok) { alert('Сначала создай папку объекта кнопкой «📁 Создать папку».'); return; }
                }
                try { await intakeDataTransfer(e.dataTransfer); }
                catch (err) { alert('Не удалось прочитать папку: ' + err.message + '\nПопробуй кнопку «📁 Выбрать папку».'); }
            });
        }
        if (fp) fp.addEventListener('change', async e => {
            if (!folderHandle && directWrite && repoRoot) {
                const ok = await ensureFolderIfNeeded();
                if (!ok) { alert('Сначала создай папку объекта кнопкой «📁 Создать папку».'); fp.value = ''; return; }
            }
            intakePlain(e.target.files); fp.value = '';
        });
        if (fol) fol.addEventListener('change', async e => {
            if (!folderHandle && directWrite && repoRoot) {
                const ok = await ensureFolderIfNeeded();
                if (!ok) { alert('Сначала создай папку объекта кнопкой «📁 Создать папку».'); fol.value = ''; return; }
            }
            intakeFolderInput(e.target.files); fol.value = '';
        });

        const form = $g('projectForm');
        if (form) form.addEventListener('submit', onSubmit);

        injectAreaField();
        injectAddressField();
        injectFolderStatus();
        injectFolderCreateButton();
        injectReviewBlock();
        injectUsageFilter();
        killAutofill();

        const onFormInput = () => { updateFolderCreateButton(); scheduleDraft(); };
        const t = $g('gTitle');
        if (t) t.addEventListener('input', () => {
            if (!folderTouched) { $g('gFolder').value = slugify(t.value); remapFolder(); }
            if (!addrTouched && $g('gAddr')) $g('gAddr').value = deriveAddress(t.value);
            if (!areaTouched && $g('gArea')) { const a = deriveArea(t.value); $g('gArea').value = a == null ? '' : a; }
            syncMapFromProject();
            onFormInput();
        });
        const d = $g('gDesc');
        if (d) d.addEventListener('input', () => { syncMapFromProject(); scheduleDraft(); });
        const tagsInput = $g('gTags');
        if (tagsInput) tagsInput.addEventListener('input', scheduleDraft);
        const folderInput = $g('gFolder');
        if (folderInput) folderInput.addEventListener('input', () => { folderTouched = true; remapFolder(); scheduleDraft(); });
        ['gMapTitle', 'gMapDesc', 'gMapAddr'].forEach(id => {
            const el = $g(id);
            if (el) el.addEventListener('input', () => mapTouched.add(id));
        });

        const rf = $g('reviewForm');
        if (rf) rf.addEventListener('submit', () => { refreshUsage(); setTimeout(() => { saveMapState(); saveGalleryState(); }, 0); });
        const mf2 = $g('mapForm');
        if (mf2) mf2.addEventListener('submit', () => setTimeout(() => { saveMapState(); saveGalleryState(); }, 0));

        setupGalleryMapToggle();
        updateHints();
        initProjectPickers();
        injectStoreBlock();
        restoreRepoRoot();
        loadReviewsCache();
        const cbInit = $g('gMapLink');
        if (cbInit && !editingId) { cbInit.checked = mapDefaultOn(); toggleGalleryMapFields(cbInit.checked); }

        updateFolderCreateButton();
        updatePhotoZoneEnabled();

        const afterInline = () => {
            upgradeMapReviewPicker();
            hookMapDeletions();
            hookMapLoad();
            rebuildUsageIndex();
            renderList(); renderAudit();
            decorateReviewsList();
            refreshUsage();
            loadGallery().then(() => {
                restoreDraftIfNeeded();
                setTimeout(mergeSavedMapState, 700);
            });
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', afterInline);
        else afterInline();
    }

    /* ---------- ЭКСПОРТ В GLOBAL ---------- */
    window.loadGallery = loadGallery;
    window.renderGallery = renderList;
    window.startGalleryEdit = startEdit;
    window.cancelGalleryEdit = cancelEdit;
    window.delProject = delProject;
    window.addCategory = addCategory;
    window.exportGallery = exportGallery;
    window.importGallery = importGallery;
    window.addManualPath = addManualPath;
    window.removeImg = removeImg;
    window.makeCover = makeCover;
    window.clearImages = clearImages;
    window.sortImagesByName = sortImagesByName;
    window.copyProjectFolder = copyProjectFolder;
    window.applyFolderFromTitle = applyFolderFromTitle;
    window.downloadObjectZip = downloadObjectZip;
    window.migrateGalleryFolders = migrateGalleryFolders;
    window.downloadMigrationScript = downloadMigrationScript;
    window.setupGalleryMapToggle = setupGalleryMapToggle;
    window.pickFolder = () => { const el = $g('folderPick'); if (el) el.click(); };
    window.pickFiles = () => { const el = $g('filePick'); if (el) el.click(); };
    window.refreshGalleryProjectPickers = refreshGalleryProjectPickers;
    window.downloadGalleryPackage = downloadGalleryPackage;
    window.pickRepoRoot = pickRepoRoot;
    window.refreshReviewPickers = refreshReviewUI;
    window.makeMarkersForAll = makeMarkersForAll;
    window.refreshReviewUsage = refreshUsage;

    init();
})();