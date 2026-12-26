/* ============================================================
   js/admin-stayput.js — «остаться где был» в единой админке
   Подключается в admin.html (defer) после inline-скрипта.

   Проблема: после сохранения объекта списки (объекты/маркеры/отзывы)
   перерисовываются, DOM под курсором смещается, и случайный клик
   попадал на кнопку строки (💬/✏️), которая переключала вкладку —
   пользователя «перебрасывало» на Отзывы.

   Что делает модуль:
     1) ~0.9 c после submit любой формы клики по кнопкам списков
        (.row-actions) игнорируются — случайное нажатие не сработает;
     2) охрана switchEntity: программный переход на чужую вкладку
        в течение 5 c после сохранения откатывается обратно;
     3) ссылки reviews.html внутри админки открываются в новой вкладке;
     4) позиция скролла возвращается туда, где был пользователь;
     5) последняя открытая вкладка запоминается (sessionStorage)
        и восстанавливается после перезагрузки страницы.
   ============================================================ */
(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    let lockClickUntil = 0;
    let guard = null;

    function currentEntity() {
        return (typeof entity !== 'undefined') ? entity : null;
    }

    /* 1) глушим случайные клики по кнопкам строк сразу после сохранения */
    document.addEventListener('click', e => {
        if (Date.now() < lockClickUntil) {
            const t = e.target.closest ? e.target.closest('.row-actions button, .row-actions a') : null;
            if (t) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
        }
    }, true);

    /* 2) охрана switchEntity: неожиданный программный переход откатываем */
    const origSwitch = window.switchEntity;
    if (typeof origSwitch === 'function') {
        window.switchEntity = function (e) {
            const r = origSwitch.apply(this, arguments);
            if (guard && Date.now() < guard.until && e !== guard.entity) {
                const back = guard.entity;
                const y = guard.y;
                setTimeout(() => {
                    origSwitch(back);
                    window.scrollTo({ top: y, behavior: 'auto' });
                }, 0);
            }
            return r;
        };
    }

    /* 3) ссылки на страницу отзывов не уводят с админки */
    document.addEventListener('click', e => {
        const a = e.target.closest ? e.target.closest('a[href="reviews.html"], a[href^="reviews.html?"]') : null;
        if (a && !a.getAttribute('target')) a.setAttribute('target', '_blank');
    }, true);

    /* 4) + 5) на время сохранения держим вкладку и скролл */
    ['projectForm', 'reviewForm', 'articleForm', 'mapForm'].forEach(id => {
        const f = $(id);
        if (!f) return;
        f.addEventListener('submit', () => {
            lockClickUntil = Date.now() + 900;
            const y = window.scrollY;
            guard = { entity: currentEntity() || 'reviews', y: y, until: Date.now() + 5000 };
            setTimeout(() => { if (guard && Date.now() >= guard.until) guard = null; }, 5200);
            [60, 250, 600, 1200].forEach(t => setTimeout(() => window.scrollTo({ top: y, behavior: 'auto' }), t));
        }, true);
    });

    /* 5) последняя вкладка переживает перезагрузку страницы */
    try {
        const saved = sessionStorage.getItem('rr-admin-tab');
        if (saved && typeof origSwitch === 'function' && currentEntity() !== saved) {
            const apply = () => origSwitch(saved);
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(apply, 0));
            else setTimeout(apply, 0);
        }
        document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
            try { sessionStorage.setItem('rr-admin-tab', t.dataset.entity); } catch (e) { }
        }));
    } catch (e) { /* приватный режим — просто без запоминания */ }
})();