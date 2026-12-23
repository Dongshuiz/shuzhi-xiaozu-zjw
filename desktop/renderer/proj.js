(function () {
  'use strict';
  var img = document.getElementById('img');
  function set(p) {
    if (!p) { img.style.display = 'none'; return; }
    img.src = 'file:///' + String(p).replace(/\\/g, '/').replace(/^\//, '');
    img.style.display = 'block';
  }
  if (window.desk && window.desk.onProjImg) window.desk.onProjImg(set);
})();
