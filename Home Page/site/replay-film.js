// The film autoplays muted; someone who asked for less motion starts it themselves.
(function () {
  var film = document.querySelector('.stage-film video');
  if (film && matchMedia('(prefers-reduced-motion: reduce)').matches) {
    film.removeAttribute('autoplay');
    film.pause();
  }
})();
