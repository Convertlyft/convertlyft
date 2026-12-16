/* CVL-795: the film plays by itself on a computer; a phone shows its still and a play button, so the page stays under 250 KiB there. */
if (window.matchMedia('(min-width:761px)').matches) document.getElementById('replayVideo').play().catch(function () {});
