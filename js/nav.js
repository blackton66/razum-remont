/* Единая шапка сайта.
   v5: дропдаун "О нас" (О мастере / Отзывы / Гарантии / Карта) включён ПО УМОЛЧАНИЮ
   на всех страницах, где подключён nav.js — атрибут data-about-dropdown больше не нужен
   и игнорируется (лишний атрибут на about.html безвреден). Пункты рендерятся с отдельным
   узлом текста (.dd-label) и площадкой под иконку (.tag-*) -> airy-вид, см. css/nav.css.
   Подсветка активного: верхний пункт горит на about/reviews/warranty/map; внутренний
   пункт горит по совпадению имени текущего файла. */

(function () {
  var SECTIONS = [
    { key:'flooring',   icon:'🔨', label:'Полы' },
    { key:'electrical', icon:'⚡', label:'Электрика' }
  ];

  var ABOUT_ITEMS = [
    { href:'about.html',    icon:'👤', label:'О мастере' },
    { href:'reviews.html',  icon:'💬', label:'Отзывы' },
    { href:'warranty.html', icon:'🛡', label:'Гарантии' },
    { href:'map.html',      icon:'🗺', label:'Карта' }
  ];

  var ITEMS = [
    { key:'home',     label:'Главная', dropdown:'index.html' },
    { key:'about',    label:'О нас',    aboutDropdown:true },
    { key:'pricing',  label:'Цены',     dropdown:'pricing.html' },
    { key:'gallery',  label:'Галерея',  dropdown:'gallery.html' },
    { key:'articles', label:'Статьи',   dropdown:'articles.html' },
    { key:'contacts', label:'Контакты', pill:'contacts.html' }
  ];

  // pageKey (имя файла текущей страницы) -> key верхнего пункта.
  var TOP_ACTIVE = {
    'index.html':'home',
    'about.html':'about', 'reviews.html':'about', 'warranty.html':'about', 'map.html':'about',
    'pricing.html':'pricing', 'gallery.html':'gallery', 'articles.html':'articles', 'read.html':'articles'
  };

  function detectCurrent(){
    var segs = window.location.pathname.split('/').filter(Boolean);
    var file = segs.length ? segs[segs.length - 1] : '';
    var pageKey;
    if (/\.html?$/i.test(file))      pageKey = file.toLowerCase();
    else if (file === 'flooring' || file === 'electrical') pageKey = 'index.html';
    else                             pageKey = 'index.html';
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
      var actCls = (it.key === cur.topActiveKey) ? ' rr-active' : '';

      // Дроп "О нас" теперь всегда (без флага).
      if (it.aboutDropdown){
        var alinks = ABOUT_ITEMS.map(function(link){
          var isActive = cur.pageKey === link.href.toLowerCase();
          return '<a href="' + base + link.href + '"' + (isActive ? ' class="rr-active"' : '') + '>' +
                   '<span class="tag-about">' + link.icon + '</span>' +
                   '<span class="dd-label">' + link.label + '</span>' +
                 '</a>';
        }).join('');
        return '<li class="nav-item dropdown about-dropdown">' +
                 '<button type="button" class="dropbtn has-dropdown' + actCls + '">' + it.label + '</button>' +
                 '<div class="dropdown-content">' + alinks + '</div>' +
               '</li>';
      }

      if (it.dropdown){
        var links = SECTIONS.map(function(s){
          var subAct = (cur.topActiveKey === it.key && cur.section === s.key) ? ' rr-active' : '';
          return '<a href="' + base + s.key + '/' + it.dropdown + '"' + (subAct ? ' class="rr-active"' : '') + '>' +
                   '<span class="' + (s.key==='flooring' ? 'tag-floor' : 'tag-elec') + '">' + s.icon + '</span>' +
                   '<span class="dd-label">' + s.label + '</span>' +
                 '</a>';
        }).join('');
        return '<li class="nav-item dropdown">' +
                 '<button type="button" class="dropbtn has-dropdown' + actCls + '">' + it.label + '</button>' +
                 '<div class="dropdown-content">' + links + '</div>' +
               '</li>';
      }

      if (it.pill){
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

  // Логика дропдауна — открытие по клику (без ховер-щели -> пункты кликабельны).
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