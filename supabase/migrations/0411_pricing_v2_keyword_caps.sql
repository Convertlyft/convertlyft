update public.pricing_v2_allowances a set keywords = v.k
  from (values ('free', 5000, 50), ('pro', 10000, 80), ('pro', 25000, 150), ('pro', 50000, 250),
               ('pro', 100000, 500), ('pro', 250000, 1100), ('pro', 500000, 1800)) v(plan, step, k)
 where a.plan = v.plan and a.step_visits = v.step;
