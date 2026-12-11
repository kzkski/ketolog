-- 本番適用履歴合わせの no-op。garmin_daily の vo2max 直近値引き継ぎ（90 日前から取得し、
-- 各日でその日以前の直近測定値を返す）は 20261211045533_garmin_personal_api_public_read_functions.sql の
-- 最終形に含めてある。
select 1;
