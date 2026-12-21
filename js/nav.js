/* Единая шапка. Точная копия меню из contacts.html: четыре привязанных
   дропдауна (Главная/Цены/Галерея/Статьи -> Полы/Электрика), О нас, пилюля
   Контакты, открытие по КЛИКУ (без ховер-щели -> пункты кликабельны).
   Отличие только в префиксе путей: data-base='' на корне, '../' в подпапках.
   v3: подсветка АКТИВНОГО пункта текущей страницы (класс rr-active, стили в nav.css).
     - верхний пункт горит по имени файла (read.html => Статьи, директория => Главная);
     - ссылка внутри дропдауна горит по сегменту пути flooring/electrical;
     - на корневых страницах внутреннего active нет (мы не в подразделе);
     - пилюля «Контакты» намеренно НЕ помечается (она и так акцентная на любой
       странице). Чтобы включить — добавь 'contacts.html':'contacts' в TOP_ACTIVE. */
(function () {
  var SECTIONS = [
    { key:'flooring',   icon:'🔨', label:'Полы' },
    { key:'electrical', icon:'⚡', label:'Электрика' }
  ];
  var ITEMS = [
    { key:'home',     label:'Главная', dropdown:'index.html' },
    { key:'about',    label:'О нас',    href:'about.html' },
    { key:'pricing',  label:'Цены',     dropdown:'pricing.html' },
    { key:'gallery',  label:'Галерея',  dropdown:'gallery.html' },
    { key:'articles', label:'Статьи',   dropdown:'articles.html' },
    { key:'contacts', label:'Контакты', pill:'contacts.html' }
  ];
  // pageKey (имя файла текущей страницы) -> key верхнего пункта. read.html => Статьи.
  var TOP_ACTIVE = {
    'index.html':'home', 'about.html':'about', 'pricing.html':'pricing',
    'gallery.html':'gallery', 'articles.html':'articles', 'read.html':'articles'
    // 'contacts.html':'contacts'  // <- раскомментировать, чтобы пилюля тоже помечалась
  };

  // Определяем текущую страницу и раздел по pathname (hash/?admin не влияют).
  function detectCurrent(){
    var segs = window.location.pathname.split('/').filter(Boolean);
    var file = segs.length ? segs[segs.length - 1] : '';
    var pageKey;
    if (/\.html?$/i.test(file))      pageKey = file.toLowerCase();
    else if (file === 'flooring' || file === 'electrical') pageKey = 'index.html'; // директория раздела = его index
    else                             pageKey = 'index.html';                        // корневая директория / пустой файл
    var section = '';
    if (segs.indexOf('flooring')   !== -1) section = 'flooring';
    else if (segs.indexOf('electrical') !== -1) section = 'electrical';
    return { pageKey: pageKey, section: section, topActiveKey: TOP_ACTIVE[pageKey] || null };
  }

  function build(){
    var mount = document.getElementById('rr-header');
    if (!mount || mount.dataset.rrBuilt === '1') return;
    mount.dataset.rrBuilt = '1';

    var base  = mount.getAttribute('data-base')  || '';
    var brand = mount.getAttribute('data-brand') || 'РЕМОНТ';
    var cur   = detectCurrent();

    var lis = ITEMS.map(function(it){
      var actCls = (it.key === cur.topActiveKey) ? ' rr-active' : '';   // верхний активный пункт
      if (it.dropdown){
        // внутренняя ссылка горит, если мы в этом подразделе И верхний пункт = этот дропдаун
        var links = SECTIONS.map(function(s){
          var subAct = (cur.topActiveKey === it.key && cur.section === s.key) ? ' rr-active' : '';
          return '<a href="' + base + s.key + '/' + it.dropdown + '"' + (subAct ? ' class="rr-active"' : '') + '>' +
                 '<span class="' + (s.key==='flooring'?'tag-floor':'tag-elec') + '">' + s.icon + '</span> ' + s.label + '</a>';
        }).join('');
        return '<li class="nav-item dropdown">' +
                 '<button type="button" class="dropbtn has-dropdown' + actCls + '">' + it.label + '</button>' +
                 '<div class="dropdown-content">' + links + '</div>' +
               '</li>';
      }
      if (it.pill){
        // пилюля Contacts: actCls обычно '' (contacts не в TOP_ACTIVE) — см. knob выше
        return '<li><a href="' + base + it.pill + '" class="btn-contact-mini' + actCls + '">' + it.label + '</a></li>';
      }
      return '<li><a href="' + base + it.href + '"' + (actCls ? ' class="rr-active"' : '') + '>' + it.label + '</a></li>';
    }).join('');

    mount.innerHTML =
      '<div class="container header-content">' +
        '<div class="logo"><a href="' + base + 'index.html"><h1>РАЗУМНЫЙ<span>' + brand + '</span></h1></a></div>' +
        '<nav class="internal-nav"><ul>' + lis + '</ul></nav>' +
      '</div>';

    wireDropdowns(mount);
  }

  // Логика дропдауна — дословно как в contacts.html (клик, не ховер). Класс rr-active не мешает селекторам.
  function wireDropdowns(root){
    var dropdowns = root.querySelectorAll('.dropdown');
    dropdowns.forEach(function(dropdown){
      var btn = dropdown.querySelector('.dropbtn');
      btn.addEventListener('click', function(e){
        e.stopPropagation();
        dropdowns.forEach(function(d){ if (d !== dropdown) d.classList.remove('open'); });
        dropdown.classList.toggle('open');
      });
    });
    document.addEventListener('click', function(){
      dropdowns.forEach(function(d){ d.classList.remove('open'); });
    });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape') dropdowns.forEach(function(d){ d.classList.remove('open'); });
    });
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', build);
  else build();
})();