/* js/footer-year.js — автоматически держит КОНЕЧНЫЙ год в копирайтах актуальным.
   Правило: в каждом <footer> находим ПОСЛЕДНЮЮ 4-значную дату года (1600–2099)
   и заменяем её на текущий год. Начальный год диапазона («2011 - …») не трогается
   (он не последний), одиночный «© 2026» обновляется корректно.
   Меняем только текстовые узлы -> ссылки/разметка внутри футера не ломаются.
   Год считаем по таймзоне Asia/Yekaterinburg (ваша), с fallback на локальную.
   Подключение (одна строка в <head> каждой страницы):
       <script src="{B}js/footer-year.js" defer></script>
   где {B} = '' на корневых страницах и '../' внутри flooring/ и electrical/.
   После этого год в HTML править НЕ НУЖНО НИКОГДА — 2027 подставится само. */
(function () {
  function currentYear() {
    try {
      return new Intl.DateTimeFormat('en', {
        timeZone: 'Asia/Yekaterinburg',
        year: 'numeric'
      }).format(new Date());
    } catch (e) {
      return String(new Date().getFullYear());
    }
  }

  function fixFooterYears() {
    var cur = currentYear();
    var footers = document.querySelectorAll('footer');
    footers.forEach(function (footer) {
      // TreeWalker идёт по текстовым узлам в порядке DOM; запоминаем ПОСЛЕДНИЙ найденный год.
      var walker = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT, null);
      var node, last = null;
      while ((node = walker.nextNode())) {
        var t = node.nodeValue;
        if (!t) continue;
        var re = /\b(?:1[6-9]\d{2}|20\d{2})\b/g, m, found = null;
        while ((m = re.exec(t))) found = m;          // оставляем последнее совпадение в этом узле
        if (found) last = { node: node, index: found.index, len: found[0].length, val: found[0] };
      }
      // Одна замена на весь футер — именно хвостовой год копирайта.
      if (last && last.val !== cur) {
        var n = last.node, txt = n.nodeValue;
        n.nodeValue = txt.slice(0, last.index) + cur + txt.slice(last.index + last.len);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fixFooterYears);
  } else {
    fixFooterYears();
  }
})();