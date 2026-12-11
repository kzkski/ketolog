-- Garmin アクティビティ（activityId）キーの注釈テーブル。training_log の RPE 等をコピー（training_log は変更しない）。
-- 本番には 2026-12-11 に MCP 経由で適用済み（コピー 120 行、移行元と 120/120 一致を確認）。

create table public.activity_annotation (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  garmin_activity_id bigint not null,
  rpe smallint check (rpe between 0 and 10),
  condition_notes text,
  surface text,
  notes text,
  equipment text,
  migrated_from_training_log_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, garmin_activity_id)
);
comment on table public.activity_annotation is
  'Garmin アクティビティ（activityId）に対する主観データ（RPE・体調メモ等）。計測値は Garmin Personal API から都度取得し、ここには持たない。';

alter table public.activity_annotation enable row level security;
create policy activity_annotation_select_own on public.activity_annotation
  for select to authenticated using (user_id = auth.uid());
create policy activity_annotation_insert_own on public.activity_annotation
  for insert to authenticated with check (user_id = auth.uid());
create policy activity_annotation_update_own on public.activity_annotation
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.activity_annotation from anon;
grant select, insert, update on public.activity_annotation to authenticated;

-- 注釈の upsert。NULL の引数は既存値を保持（明示クリアは不可。旧 RPC と同じ方針）。
-- 新規行のときだけ、activityId が Garmin に実在するかを確認する。
create or replace function public.upsert_activity_annotation(
  p_garmin_activity_id bigint,
  p_rpe smallint default null,
  p_condition_notes text default null,
  p_surface text default null,
  p_notes text default null,
  p_equipment text default null
)
returns public.activity_annotation
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.activity_annotation;
  r jsonb;
begin
  if not private.garmin_caller_allowed() then
    raise exception 'upsert_activity_annotation: not allowed';
  end if;
  v_uid := coalesce(v_uid, private.garmin_owner());
  if p_garmin_activity_id is null then
    raise exception 'upsert_activity_annotation: p_garmin_activity_id is required';
  end if;

  if not exists (select 1 from public.activity_annotation a
                 where a.user_id = v_uid and a.garmin_activity_id = p_garmin_activity_id) then
    r := private.garmin_api('/activity-service/activity/' || p_garmin_activity_id, null);
    if (r ->> 'status')::int <> 200 then
      raise exception 'upsert_activity_annotation: activity % not found in Garmin (HTTP %)',
        p_garmin_activity_id, r ->> 'status';
    end if;
  end if;

  insert into public.activity_annotation as t
    (user_id, garmin_activity_id, rpe, condition_notes, surface, notes, equipment)
  values (v_uid, p_garmin_activity_id, p_rpe, p_condition_notes, p_surface, p_notes, p_equipment)
  on conflict (user_id, garmin_activity_id) do update set
    rpe             = coalesce(excluded.rpe, t.rpe),
    condition_notes = coalesce(excluded.condition_notes, t.condition_notes),
    surface         = coalesce(excluded.surface, t.surface),
    notes           = coalesce(excluded.notes, t.notes),
    equipment       = coalesce(excluded.equipment, t.equipment),
    updated_at      = now()
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.upsert_activity_annotation(bigint, smallint, text, text, text, text) from public, anon;
grant execute on function public.upsert_activity_annotation(bigint, smallint, text, text, text, text) to authenticated;

-- 既存の注釈をコピー（training_log は変更しない）
insert into public.activity_annotation
  (user_id, garmin_activity_id, rpe, condition_notes, surface, notes, equipment, migrated_from_training_log_id, created_at, updated_at)
select t.user_id, a.garmin_activity_id, t.rpe, t.condition_notes, t.surface, t.notes, t.equipment, t.id, t.created_at, t.updated_at
from public.training_log t
join public.garmin_activity_archive a on a.training_log_id = t.id
where t.user_id = '77ea5bd6-e655-4f45-8143-40777562ace1'
  and t.data_source = 'garmin'
  and (t.rpe is not null or t.condition_notes is not null or t.surface is not null
       or t.notes is not null or t.equipment is not null)
on conflict (user_id, garmin_activity_id) do nothing;
