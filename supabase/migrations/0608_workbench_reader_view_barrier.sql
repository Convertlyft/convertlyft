set local lock_timeout = '3s';

alter view operator.heat_rollup set (security_barrier = true);
alter view operator.outbound_hour set (security_barrier = true);
alter view operator.click_targets set (security_barrier = true);
alter view operator.page_scroll set (security_barrier = true);
