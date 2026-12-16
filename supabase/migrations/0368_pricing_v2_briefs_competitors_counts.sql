update public.pricing_v2_allowances a set page_plans = v.pp, competitors = v.c
  from (values ('free', 5000, 5, 5), ('pro', 10000, 15, 10), ('pro', 25000, 30, 15), ('pro', 50000, 50, 25),
               ('pro', 100000, 90, 40), ('pro', 250000, 180, 50), ('pro', 500000, 260, 54)) v(plan, step, pp, c)
 where a.plan = v.plan and a.step_visits = v.step;
