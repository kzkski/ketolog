-- Garmin Personal API: 呼び出し可否の判定と、範囲 API / アクティビティ一覧の取得ヘルパー（private）。
-- 本番には 2026-12-11 に MCP 経由で適用済み。

-- Personal API キーは本人の Garmin アカウントのもの。呼び出し可否はここで一元判定する。
create or replace function private.garmin_owner()
returns uuid language sql immutable set search_path = ''
as $$ select '77ea5bd6-e655-4f45-8143-40777562ace1'::uuid $$;

-- 許可: 本人の JWT、または JWT なし（MCP の postgres 直結）・service_role。anon / 他ユーザーは不可。
create or replace function private.garmin_caller_allowed()
returns boolean language sql stable set search_path = ''
as $$
  select auth.uid() = private.garmin_owner()
      or (auth.uid() is null and coalesce(auth.role(), '') in ('', 'service_role'))
$$;

-- 範囲 API を上限で分割して要素を返す
create or replace function private.garmin_range(p_kind text, p_start date, p_end date)
returns setof jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s date := p_start;
  e date;
  chunk int := case p_kind when 'summary' then 365 else 28 end;
  v_path text;
  v_q text;
  r jsonb;
  arr jsonb;
begin
  if p_end < p_start then return; end if;
  if p_end - p_start > 400 then
    raise exception 'garmin_range: range too long (% days)', p_end - p_start + 1;
  end if;
  while s <= p_end loop
    e := least(s + chunk - 1, p_end);
    v_q := format('startDate=%s&endDate=%s', s, e);
    case p_kind
      when 'hrv'     then v_path := format('/hrv-service/hrv/daily/%s/%s', s, e); v_q := null;
      when 'vo2'     then v_path := format('/metrics-service/metrics/maxmet/daily/%s/%s', s, e); v_q := null;
      when 'sleep'   then v_path := '/sleep-service/sleep/dailySleepSummariesByDate';
      when 'bb'      then v_path := '/wellness-service/wellness/bodyBattery/reports/daily';
      when 'summary' then v_path := '/usersummary-service/v2/dailysummaries';
      else raise exception 'garmin_range: unknown kind %', p_kind;
    end case;
    r := private.garmin_api(v_path, v_q);
    if (r ->> 'status')::int <> 200 then
      raise exception 'garmin_range %: HTTP % for % .. %', p_kind, r ->> 'status', s, e;
    end if;
    arr := case p_kind
             when 'hrv' then r -> 'body' -> 'hrvSummaries'
             when 'summary' then r -> 'body' -> 'data'
             else r -> 'body'
           end;
    if jsonb_typeof(arr) = 'array' then
      return query select x from jsonb_array_elements(arr) x;
    end if;
    s := e + 1;
  end loop;
end;
$$;

-- アクティビティ一覧（100 件ずつページング）
create or replace function private.garmin_activity_list(p_start date, p_end date)
returns setof jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_off int := 0;
  r jsonb;
  n int;
begin
  if p_end < p_start then return; end if;
  if p_end - p_start > 400 then
    raise exception 'garmin_activity_list: range too long (% days)', p_end - p_start + 1;
  end if;
  loop
    r := private.garmin_api('/activitylist-service/activities/search/activities',
           format('start=%s&limit=100&startDate=%s&endDate=%s', v_off, p_start, p_end));
    if (r ->> 'status')::int <> 200 then
      raise exception 'garmin_activity_list: HTTP % (offset %)', r ->> 'status', v_off;
    end if;
    if jsonb_typeof(r -> 'body') <> 'array' then return; end if;
    n := jsonb_array_length(r -> 'body');
    return query select x from jsonb_array_elements(r -> 'body') x;
    exit when n < 100 or v_off >= 2000;
    v_off := v_off + 100;
  end loop;
end;
$$;

revoke all on function private.garmin_owner() from public, anon, authenticated;
revoke all on function private.garmin_caller_allowed() from public, anon, authenticated;
revoke all on function private.garmin_range(text, date, date) from public, anon, authenticated;
revoke all on function private.garmin_activity_list(date, date) from public, anon, authenticated;
