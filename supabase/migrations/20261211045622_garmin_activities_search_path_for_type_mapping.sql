-- 本番適用履歴合わせの no-op。public.garmin_activities の search_path 変更
-- （既存 garmin_activity_type_to_discipline が非修飾名で workout_type 関数を呼ぶため public, pg_temp に）は
-- 20261211045533_garmin_personal_api_public_read_functions.sql の最終形に含めてある。
select 1;
