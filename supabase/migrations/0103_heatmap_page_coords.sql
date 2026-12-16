alter table heatmap_points add column if not exists page_y_pct real;
alter table heatmap_points add column if not exists doc_h integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'heatmap_points_page_y_check'
  ) then
    alter table heatmap_points add constraint heatmap_points_page_y_check
      check (page_y_pct is null or (page_y_pct >= 0 and page_y_pct <= 100));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'heatmap_points_doc_h_check'
  ) then
    alter table heatmap_points add constraint heatmap_points_doc_h_check
      check (doc_h is null or (doc_h >= 1 and doc_h <= 200000));
  end if;
end $$;

alter table screenshots add column if not exists full_page boolean not null default false;
alter table screenshots add column if not exists page_h integer;
