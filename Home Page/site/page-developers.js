
// A copy button on the address and on every snippet. Without script the text is still selectable.
document.querySelectorAll('.snip').forEach((s) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn small copy'; b.textContent = 'Copy';
  b.dataset.copy = s.querySelector('code').textContent;
  s.appendChild(b);
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b || !navigator.clipboard) return;
  navigator.clipboard.writeText(b.dataset.copy).then(() => {
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = 'Copy'; }, 1500);
  });
});
