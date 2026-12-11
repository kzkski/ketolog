-- Garmin Personal API 移行（phase 4）: 非公式 API 経由の Garmin 同期ディスパッチを停止する。
-- Garmin データは garmin_daily / garmin_activities / garmin_energy で Personal API を都度参照する。
-- 本番には MCP で適用済み（schema_migrations に記録済み）。戻すときは enable trigger。
alter table public.garmin_sync_request disable trigger garmin_sync_request_notify_dispatch;
