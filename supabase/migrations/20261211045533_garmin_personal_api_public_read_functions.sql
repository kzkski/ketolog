-- Garmin Personal API の公開読み取り関数（garmin_daily / garmin_activities / garmin_energy）。
-- 旧ビュー garmin_daily_summary / garmin_activity_claude_summary / daily_activity_summary(kcal) の置き換え。
-- 本番には 2026-12-11 に MCP 経由で適用済み。後続の
--   20261211045622 garmin_activities_search_path_for_type_mapping
--   20261211053807 garmin_daily_vo2max_carry_forward
-- の変更もこのファイルの最終形に含めてある（後続 2 本は no-op）。
-- いずれも private.garmin_caller_allowed() で本人（または MCP / service_role）以外には 0 行を返す。

-- アクティビティ一覧（garmin_activity_claude_summary の置き換え）＋注釈 JOIN ＋ sRPE
-- search_path: 既存 garmin_activity_type_to_discipline が非修飾名で workout_type 関数を呼ぶため public を含める。
create or replace function public.garmin_activities(p_start date, p_end date)
returns table (
  garmin_activity_id bigint,
  date date,
  start_time_local timestamp,
  start_time timestamptz,
  activity_type_key text,
  activity_name text,
  discipline text,
  workout_type text,
  duration_min numeric,
  distance_km numeric,
  avg_hr numeric,
  max_hr numeric,
  cadence_spm numeric,
  avg_power_w numeric,
  aerobic_te numeric,
  training_load numeric,
  calories_kcal numeric,
  bmr_kcal numeric,
  active_kcal numeric,
  hr_zone_min jsonb,
  rpe smallint,
  condition_notes text,
  surface text,
  notes text,
  srpe numeric
)
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not private.garmin_caller_allowed() then return; end if;
  return query
  with l as (select x from private.garmin_activity_list(p_start, p_end) x),
  a as (
    select (x ->> 'activityId')::bigint id,
           (x ->> 'startTimeLocal')::timestamp stl,
           ((x ->> 'startTimeGMT') || '+00')::timestamptz stg,
           x -> 'activityType' ->> 'typeKey' tk,
           x ->> 'activityName' nm,
           (x ->> 'duration')::numeric dur,
           (x ->> 'distance')::numeric dist,
           (x ->> 'averageHR')::numeric ahr,
           (x ->> 'maxHR')::numeric mhr,
           (x ->> 'averageRunningCadenceInStepsPerMinute')::numeric cad,
           (x ->> 'avgPower')::numeric pw,
           (x ->> 'aerobicTrainingEffect')::numeric te,
           (x ->> 'activityTrainingLoad')::numeric tl,
           (x ->> 'calories')::numeric cal,
           (x ->> 'bmrCalories')::numeric bmr,
           x
    from l
  )
  select a.id,
         a.stl::date,
         a.stl,
         a.stg,
         a.tk,
         a.nm,
         public.garmin_activity_type_to_discipline(a.tk),
         public.garmin_activity_type_to_workout_type(a.tk),
         round(a.dur / 60, 1),
         round(a.dist / 1000, 2),
         a.ahr, a.mhr, round(a.cad, 1), a.pw, a.te, round(a.tl, 1),
         a.cal, a.bmr,
         case when a.cal is not null then a.cal - coalesce(a.bmr, 0) end,
         jsonb_build_array(
           round((a.x ->> 'hrTimeInZone_1')::numeric / 60, 1),
           round((a.x ->> 'hrTimeInZone_2')::numeric / 60, 1),
           round((a.x ->> 'hrTimeInZone_3')::numeric / 60, 1),
           round((a.x ->> 'hrTimeInZone_4')::numeric / 60, 1),
           round((a.x ->> 'hrTimeInZone_5')::numeric / 60, 1)),
         n.rpe, n.condition_notes, n.surface, n.notes,
         round(a.dur / 60 * n.rpe, 1)
  from a
  left join public.activity_annotation n
    on n.user_id = private.garmin_owner() and n.garmin_activity_id = a.id
  where a.stl::date between p_start and p_end
  order by a.stl;
end;
$$;

-- 日次（garmin_daily_summary の置き換え）。
-- acwr_self = 直近7日 load 合計 ÷ (直近28日合計 / 4)。Garmin 公式 ACWR（指数加重）とは絶対値がずれる。
-- vo2max は 90 日前から取得し、各日でその日以前の直近測定値を引き継ぐ。
create or replace function public.garmin_daily(
  p_start date,
  p_end date default (now() at time zone 'Asia/Tokyo')::date
)
returns table (
  date date,
  finalized boolean,
  hrv_last_night_avg numeric,
  hrv_weekly_avg numeric,
  hrv_status text,
  hrv_baseline_low numeric,
  hrv_baseline_high numeric,
  sleep_score int,
  sleep_qualifier text,
  sleep_minutes int,
  deep_min int,
  light_min int,
  rem_min int,
  awake_min int,
  sleep_start timestamptz,
  sleep_end timestamptz,
  bb_charged numeric,
  bb_drained numeric,
  bb_net numeric,
  total_kcal numeric,
  active_kcal numeric,
  bmr_kcal numeric,
  vo2max numeric,
  training_load numeric,
  acwr_self numeric
)
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.garmin_caller_allowed() then return; end if;
  return query
  with d as (select g::date d from generate_series(p_start, p_end, interval '1 day') g),
  hrv as (select (x ->> 'calendarDate')::date d, x from private.garmin_range('hrv', p_start, p_end) x),
  sl  as (select (x ->> 'calendarDate')::date d, x from private.garmin_range('sleep', p_start, p_end) x),
  bb  as (select (x ->> 'date')::date d, x from private.garmin_range('bb', p_start, p_end) x),
  sm  as (select (x ->> 'calendarDate')::date d, x from private.garmin_range('summary', p_start, p_end) x),
  vo  as (select (x -> 'generic' ->> 'calendarDate')::date d,
                 (x -> 'generic' ->> 'vo2MaxPreciseValue')::numeric v
          from private.garmin_range('vo2', p_start - 90, p_end) x),
  act as (select ((x ->> 'startTimeLocal')::timestamp)::date d,
                 sum((x ->> 'activityTrainingLoad')::numeric) tl
          from private.garmin_activity_list(p_start - 27, p_end) x
          group by 1),
  load as (
    select dd.d,
           (select coalesce(sum(a.tl), 0) from act a where a.d = dd.d) tl_day,
           (select coalesce(sum(a.tl), 0) from act a where a.d between dd.d - 6 and dd.d) acute,
           (select coalesce(sum(a.tl), 0) from act a where a.d between dd.d - 27 and dd.d) chronic
    from d dd
  )
  select d.d,
         d.d < (now() at time zone 'Asia/Tokyo')::date,
         (hrv.x ->> 'lastNightAvg')::numeric,
         (hrv.x ->> 'weeklyAvg')::numeric,
         hrv.x ->> 'status',
         (hrv.x -> 'baseline' ->> 'balancedLow')::numeric,
         (hrv.x -> 'baseline' ->> 'balancedUpper')::numeric,
         (sl.x -> 'sleepScores' -> 'overall' ->> 'value')::int,
         sl.x -> 'sleepScores' -> 'overall' ->> 'qualifierKey',
         (sl.x ->> 'sleepTimeSeconds')::int / 60,
         (sl.x ->> 'deepSleepSeconds')::int / 60,
         (sl.x ->> 'lightSleepSeconds')::int / 60,
         (sl.x ->> 'remSleepSeconds')::int / 60,
         (sl.x ->> 'awakeSleepSeconds')::int / 60,
         to_timestamp((sl.x ->> 'sleepStartTimestampGMT')::bigint / 1000.0),
         to_timestamp((sl.x ->> 'sleepEndTimestampGMT')::bigint / 1000.0),
         (bb.x ->> 'charged')::numeric,
         (bb.x ->> 'drained')::numeric,
         (bb.x ->> 'charged')::numeric - (bb.x ->> 'drained')::numeric,
         (sm.x -> 'calories' ->> 'burnedTotal')::numeric,
         (sm.x -> 'calories' ->> 'burnedActive')::numeric,
         (sm.x -> 'calories' ->> 'burnedResting')::numeric,
         (select v2.v from vo v2 where v2.d <= d.d and v2.v is not null order by v2.d desc limit 1),
         round(load.tl_day, 1),
         case when load.chronic > 0 then round(load.acute / (load.chronic / 4), 2) end
  from d
  left join hrv on hrv.d = d.d
  left join sl  on sl.d  = d.d
  left join bb  on bb.d  = d.d
  left join sm  on sm.d  = d.d
  left join load on load.d = d.d
  order by d.d;
end;
$$;

-- アプリ用（インサイトの収支・EA）。活動日キー。本人以外は空。
create or replace function public.garmin_energy(p_start date, p_end date)
returns table (
  date date,
  finalized boolean,
  total_kcal numeric,
  active_kcal numeric,
  bmr_kcal numeric,
  activity_count int,
  activity_kcal numeric,
  activity_active_kcal numeric
)
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.garmin_caller_allowed() then return; end if;
  return query
  with d as (select g::date d from generate_series(p_start, p_end, interval '1 day') g),
  sm as (select (x ->> 'calendarDate')::date d, x from private.garmin_range('summary', p_start, p_end) x),
  act as (
    select ((x ->> 'startTimeLocal')::timestamp)::date d,
           count(*)::int n,
           sum((x ->> 'calories')::numeric) cal,
           sum((x ->> 'calories')::numeric - coalesce((x ->> 'bmrCalories')::numeric, 0)) act_cal
    from private.garmin_activity_list(p_start, p_end) x
    group by 1
  )
  select d.d,
         d.d < (now() at time zone 'Asia/Tokyo')::date,
         (sm.x -> 'calories' ->> 'burnedTotal')::numeric,
         (sm.x -> 'calories' ->> 'burnedActive')::numeric,
         (sm.x -> 'calories' ->> 'burnedResting')::numeric,
         coalesce(act.n, 0),
         coalesce(act.cal, 0),
         coalesce(act.act_cal, 0)
  from d
  left join sm on sm.d = d.d
  left join act on act.d = d.d
  order by d.d;
end;
$$;

revoke all on function public.garmin_activities(date, date) from public, anon;
revoke all on function public.garmin_daily(date, date) from public, anon;
revoke all on function public.garmin_energy(date, date) from public, anon;
grant execute on function public.garmin_activities(date, date) to authenticated;
grant execute on function public.garmin_daily(date, date) to authenticated;
grant execute on function public.garmin_energy(date, date) to authenticated;
