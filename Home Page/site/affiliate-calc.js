// Earnings sliders. Plans, prices and the rate come from the page's own table and terms, so there is one source.
(function () {
  var form = document.getElementById('affCalc');
  var people = document.getElementById('affPeople');
  var plan = document.getElementById('affPlan');
  var rows = document.querySelectorAll('.aff-earn tbody tr');
  var percent = parseInt(document.querySelector('[data-affiliate="commissionPercent"]').textContent, 10);
  var months = parseInt(document.querySelector('[data-affiliate="commissionMonths"]').textContent, 10);
  plan.max = rows.length - 1;

  function money(cents) {
    return '$' + (cents / 100).toLocaleString('en-US', cents % 100 ? { minimumFractionDigits: 2 } : {});
  }
  function text(row, name) { return row.querySelector('[data-earn="' + name + '"]').textContent; }

  function paint() {
    var row = rows[Number(plan.value)];
    var dollars = text(row, 'price');
    // whole cents: a percent of a dollar price is never a fraction of a cent here, round guards float noise
    var month = Math.round(parseFloat(dollars.replace(/[^0-9.]/g, '')) * percent) * Number(people.value);
    var name = text(row, 'visits') + ' visits, ' + dollars + ' a month';
    document.getElementById('affPeopleOut').textContent = people.value;
    document.getElementById('affPlanOut').textContent = name;
    plan.setAttribute('aria-valuetext', name);
    document.getElementById('affMonth').textContent = money(month);
    document.getElementById('affTotal').textContent = money(month * months);
    rows.forEach(function (r) { r.classList.toggle('on', r === row); });
  }

  form.addEventListener('input', paint);
  form.addEventListener('submit', function (e) { e.preventDefault(); });
  paint();
  form.hidden = false;
  document.getElementById('affResult').hidden = false;
})();
