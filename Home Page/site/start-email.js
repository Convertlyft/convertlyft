// "Or start free with email" opens the box; the cursor lands in it.
(function () {
  var email = document.querySelector('.free-email');
  email.addEventListener('toggle', function () { if (email.open) email.querySelector('input').focus(); });
})();
