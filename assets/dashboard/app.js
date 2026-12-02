// The local page of egon: an enhancement only (docs/design/shipping.md). Without it the page
// works the same: an answer is a form POST, the context a <details>. This keeps the title and
// the favicon in step with the open questions and reloads when something new arrived or the run
// moved on, but never while an answer is being written or an option is chosen.
(function () {
  'use strict';
  var last = null;

  function busy() {
    var fields = document.querySelectorAll('.question__form textarea, .question__form input[type=radio]');
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.type === 'radio' ? f.checked : f.value.trim() !== '') return true;
    }
    return false;
  }

  function favicons(open) {
    var name = open > 0 ? 'favicon-notify' : 'favicon';
    var links = document.querySelectorAll('link[rel=icon]');
    for (var i = 0; i < links.length; i++) {
      links[i].setAttribute('href', '/' + name + (links[i].type === 'image/png' ? '-32.png' : '.svg'));
    }
  }

  function tick() {
    fetch('/count', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) return;
        document.title = d.title;
        favicons(d.open);
        // state changes with every step of the run (stage, session, its last action, the watch).
        var now = d.open + ':' + d.events + ':' + d.state;
        if (last !== null && now !== last && !busy()) location.reload();
        last = now;
      })
      .catch(function () {});
  }

  tick();
  setInterval(tick, 5000);
})();
