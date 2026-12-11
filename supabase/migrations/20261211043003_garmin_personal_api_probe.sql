-- Garmin Connect Personal API を SQL から同期 HTTP で読む基盤（http 拡張 + Vault のキー + JWT キャッシュ）。
--
-- 本番には 2026-12-11 に MCP 経由で適用。適用履歴は次の 4 バージョンに分かれているが、
-- 途中版（トークン取得 POST の Content-Type 調整）は最終形に置き換わっているため、
-- このファイルに最終形をまとめ、後続 3 本は履歴合わせの no-op とした。
--   20261211043003 garmin_personal_api_probe
--   20261211043024 garmin_personal_api_probe_fix_post_body
--   20261211043151 garmin_personal_api_probe_match_official_token_request
--   20261211043259 garmin_personal_api_probe_token_content_type
--
-- 前提: Vault に `garmin_personal_api_key`（Personal API キー）を Dashboard から登録済みであること。
-- 注意: トークン取得 POST に Content-Type: application/json を付けると Garmin 側が HTTP 504 を返す。

create extension if not exists http with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- JWT キャッシュ（1 行のみ）。anon/authenticated からは不可視。
create table if not exists private.garmin_token (
  id int primary key default 1 check (id = 1),
  jwt text not null,
  expires_at timestamptz not null,
  fetched_at timestamptz not null default now()
);
revoke all on private.garmin_token from public, anon, authenticated;

-- Personal API への同期 GET。戻り値: {status, body}。キー・JWT は返さない／例外文に含めない。
create or replace function private.garmin_api(p_path text, p_query text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base constant text := 'https://personal.connectapi.garmin.com';
  v_key text;
  v_jwt text;
  v_exp timestamptz;
  v_payload text;
  r extensions.http_response;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '30000');

  select t.jwt, t.expires_at into v_jwt, v_exp from private.garmin_token t where t.id = 1;

  if v_jwt is null or v_exp < now() + interval '1 hour' then
    select s.decrypted_secret into v_key
      from vault.decrypted_secrets s where s.name = 'garmin_personal_api_key';
    if v_key is null then
      raise exception 'garmin_api: vault secret garmin_personal_api_key not found';
    end if;

    -- 公式クライアントに近い形: 空本文・Accept */*（application/json だと 504）
    r := extensions.http(row(
      'POST',
      v_base || '/personalapitoken-service/personal-api/personal-api-key/token',
      array[
        extensions.http_header('Accept', '*/*'),
        extensions.http_header('Authorization', 'ApiKey ' || btrim(v_key))
      ],
      'application/x-www-form-urlencoded', ''
    )::extensions.http_request);
    v_key := null;

    if r.status <> 200 then
      raise exception 'garmin_api: token request failed with HTTP %', r.status;
    end if;

    v_jwt := btrim(r.content, E' \t\r\n"');
    begin
      v_payload := translate(split_part(v_jwt, '.', 2), '-_', '+/');
      v_payload := v_payload || repeat('=', (4 - length(v_payload) % 4) % 4);
      v_exp := to_timestamp((convert_from(decode(v_payload, 'base64'), 'UTF8')::jsonb ->> 'exp')::bigint);
    exception when others then
      v_exp := now() + interval '23 hours';
    end;
    if v_exp is null then v_exp := now() + interval '23 hours'; end if;

    insert into private.garmin_token (id, jwt, expires_at, fetched_at)
    values (1, v_jwt, v_exp, now())
    on conflict (id) do update set jwt = excluded.jwt, expires_at = excluded.expires_at, fetched_at = excluded.fetched_at;
  end if;

  r := extensions.http(row(
    'GET',
    v_base || p_path || coalesce('?' || p_query, ''),
    array[
      extensions.http_header('Accept', 'application/json'),
      extensions.http_header('Authorization', 'Bearer ' || v_jwt)
    ],
    null, null
  )::extensions.http_request);

  if r.status = 401 then
    delete from private.garmin_token where id = 1;  -- 次回はキーから取り直す
  end if;

  return jsonb_build_object(
    'status', r.status,
    'body', case
      when r.content is null or r.content = '' then null
      when left(btrim(r.content), 1) in ('{', '[') then r.content::jsonb
      else to_jsonb(left(r.content, 200))
    end
  );
end;
$$;

-- JSON の「形」だけを返す（値は出さない）。配列は長さ＋先頭要素の形。プローブ・調査用。
create or replace function private.jsonb_shape(j jsonb, depth int default 3)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case jsonb_typeof(j)
    when 'object' then case when depth <= 0 then to_jsonb('object'::text) else
      coalesce((select jsonb_object_agg(k, private.jsonb_shape(v, depth - 1)) from jsonb_each(j) e(k, v)), '{}'::jsonb) end
    when 'array' then jsonb_build_object('_array_len', jsonb_array_length(j),
      '_elem', case when jsonb_array_length(j) > 0 and depth > 0 then private.jsonb_shape(j -> 0, depth - 1) end)
    else to_jsonb(jsonb_typeof(j))
  end
$$;

revoke all on function private.garmin_api(text, text) from public, anon, authenticated;
revoke all on function private.jsonb_shape(jsonb, int) from public, anon, authenticated;
