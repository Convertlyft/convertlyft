/*
 * /affiliates/kit (kit polish, 2026-11-03): a "Copy" button under each block of words, which says "Copied" once the
 * words are on the clipboard. No clipboard (no JS, an old browser, a page not served over https): no button, and the
 * block stays plain text to select. When the browser refuses the clipboard, it says "Couldn't copy" and leaves the words selected.
 * Words: AFFILIATES.kitCopy / kitCopied / kitCopyFailed (packages/db/src/owner-words.ts).
 */
(function () {
  if (!navigator.clipboard || !window.isSecureContext) return;
  Array.prototype.forEach.call(document.querySelectorAll('pre.kit-copy'), function (pre) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ghost small kit-copy-btn';
    btn.textContent = 'Copy';
    btn.setAttribute('aria-live', 'polite');
    btn.addEventListener('click', function () {
      navigator.clipboard.writeText(pre.textContent).then(function () {
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
      }, function () {
        // CVL-767: the browser refused the clipboard (permission denied). Say so, and leave the words selected.
        var range = document.createRange();
        range.selectNodeContents(pre);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        btn.textContent = "Couldn't copy";
        setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
      });
    });
    pre.after(btn);
  });
})();
