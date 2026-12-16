/*
 * /START'S EMAIL ROW ANSWERS A PRESS IT CANNOT SEND (CRO-1, review #9).
 *
 * Start free with the box empty, or with an address the browser cannot send, showed only the browser's own bubble
 * (3 taps from 3 phone visits, 1 dead click, 30 days). The browser still refuses the send; this puts one plain line
 * under the box instead of the bubble, marks the box, and keeps what was typed. Typing again clears the line.
 *
 * The words are owner-words.ts START_PAGE (docs/GLOSSARY.md); this static page cannot import the module, so
 * apps/web/tests/start-page-cro1.test.ts pins them. An external file because every inline script needs its own CSP hash.
 */
(function () {
  var WORDS = {
    missing: 'Type your email address first.',
    invalid: 'Check your email address: it should look like you@company.com.',
  };
  var form = document.getElementById('signupForm');
  var note = document.getElementById('signupNote');
  var field = form && form.querySelector('input[type="email"]');
  if (!field || !note) return;

  field.addEventListener('invalid', function (e) {
    e.preventDefault(); // our line in place of the browser's bubble; the send is still refused
    note.textContent = (field.validity && field.validity.valueMissing) || !field.value ? WORDS.missing : WORDS.invalid;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
  });
  field.addEventListener('input', function () {
    if (!note.textContent) return;
    note.textContent = '';
    field.removeAttribute('aria-invalid');
  });
})();
