/* Единая шапка. Точная копия меню из contacts.html: четыре привязанных
   дропдауна (Главная/Цены/Галерея/Статьи -> Полы/Электрика), О нас, пилюля
   Контакты, открытие по КЛИКУ (без ховер-щели -> пункты кликабельны).
   Отличие только в префиксе путей: data-base='' на корне, '../' в подпапках. */
(function () {
  var SECTIONS = [
    { key:'flooring',   icon:'🔨', label:'Полы' },
    { key:'electrical', icon:'⚡', label:'Электрика' }
  ];
  var ITEMS = [
    { label:'Главная', dropdown:'index.html' },
    { label:'О нас',    href:'about.html' },
    { label:'Цены',     dropdown:'pricing.html' },
    { label:'Галерея',  dropdown:'gallery.html' },
    { label:'Статьи',   dropdown:'articles.html' },
    { label:'Контакты', pill:'contacts.html' }
  ];

  function build(){
    var mount = document.getElementById('rr-header');
    if (!mount || mount.dataset.rrBuilt === '1') return;
    mount.dataset.rrBuilt = '1';

    var base  = mount.getAttribute('data-base')  || '';
    var brand = mount.getAttribute('data-brand') || 'РЕМОНТ';

    var lis = ITEMS.map(function(it){
      if (it.dropdown){
        var links = SECTIONS.map(function(s){
          return '<a href="' + base + s.key + '/' + it.dropdown + '">' +
                 '<span class="' + (s.key==='flooring'?'tag-floor':'tag-elec') + '">' + s.icon + '</span> ' + s.label + '</a>';
        }).join('');
        return '<li class="nav-item dropdown">' +
                 '<button type="button" class="dropbtn has-dropdown">' + it.label + '</button>' +
                 '<div class="dropdown-content">' + links + '</div>' +
               '</li>';
      }
      if (it.pill){
        return '<li><a href="' + base + it.pill + '" class="btn-contact-mini">' + it.label + '</a></li>';
      }
      return '<li><a href="' + base + it.href + '">' + it.label + '</a></li>';
    }).join('');

    mount.innerHTML =
      '<div class="container header-content">' +
        '<div class="logo"><a href="' + base + 'index.html"><h1>РАЗУМНЫЙ<span>' + brand + '</span></h1></a></div>' +
        '<nav class="internal-nav"><ul>' + lis + '</ul></nav>' +
      '</div>';

    wireDropdowns(mount);
  }

  // Логика дропдауна — дословно как в contacts.html (клик, не ховер)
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