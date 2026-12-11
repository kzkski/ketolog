import type { SupabaseClient } from "@supabase/supabase-js";
import { addDaysJst } from "@ketolog/domain/date";
import {
  parseGarminEnergyRow,
  resolveEnergyBurnSources,
  type BodyCompRow,
  type DasRow,
  type EnergyBurnSource,
  type TrainingBurnRow,
  type TrainingLogBurnRow,
} from "@ketolog/domain/energy-availability";

/**
 * 収支・EA の消費側。Web の getInsightsEnergyBurnForDateRange と同じ規則
 * （RPC `garmin_energy` を正とし、値が無ければ daily_activity_summary / training_log）。
 */
export async function fetchInsightsEnergyBurnForDateRange(
  supabase: SupabaseClient,
  userId: string,
  start: string,
  end: string
): Promise<{
  dasRows: DasRow[];
  trainingRows: TrainingBurnRow[];
  source: EnergyBurnSource | null;
  error: string | null;
}> {
  const storageStart = addDaysJst(start, 1);
  const storageEnd = addDaysJst(end, 1);

  const [garminResult, dasResult, trainingResult] = await Promise.all([
    supabase.rpc("garmin_energy", { p_start: start, p_end: end }),
    supabase
      .from("daily_activity_summary")
      .select("date, basal_calories_kcal, active_calories_kcal")
      .eq("user_id", userId)
      .gte("date", storageStart)
      .lte("date", storageEnd)
      .order("date", { ascending: true }),
    supabase
      .from("training_log")
      .select("date, calories_burned, data_source")
      .eq("user_id", userId)
      .gte("date", start)
      .lte("date", end)
      .order("date", { ascending: true }),
  ]);

  if (dasResult.error) {
    return { dasRows: [], trainingRows: [], source: null, error: dasResult.error.message };
  }
  if (trainingResult.error) {
    return { dasRows: [], trainingRows: [], source: null, error: trainingResult.error.message };
  }

  const legacyDasRows: DasRow[] = (dasResult.data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    return {
      date: String(r.date),
      basal_calories_kcal:
        r.basal_calories_kcal == null ? null : Number(r.basal_calories_kcal),
      active_calories_kcal:
        r.active_calories_kcal == null ? null : Number(r.active_calories_kcal),
    };
  });
  const legacyTrainingRows: TrainingLogBurnRow[] = (trainingResult.data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    return {
      date: String(r.date),
      calories_burned: r.calories_burned == null ? null : Number(r.calories_burned),
      data_source: r.data_source == null ? null : String(r.data_source),
    };
  });
  const garminRows = garminResult.error
    ? null
    : ((garminResult.data ?? []) as Record<string, unknown>[]).map(parseGarminEnergyRow);

  const resolved = resolveEnergyBurnSources({ garminRows, legacyDasRows, legacyTrainingRows });
  return { ...resolved, error: null };
}

export async function fetchInsightsBodyCompForDateRange(
  supabase: SupabaseClient,
  userId: string,
  start: string,
  end: string
): Promise<{ rows: BodyCompRow[]; error: string | null }> {
  const { data, error } = await supabase
    .from("body_composition_sample")
    .select("date, measured_at, weight_kg, body_fat_pct")
    .eq("user_id", userId)
    .gte("date", start)
    .lte("date", end)
    .order("measured_at", { ascending: true });

  if (error) return { rows: [], error: error.message };

  const rows: BodyCompRow[] = (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    return {
      date: String(r.date),
      measured_at: String(r.measured_at),
      weight_kg: r.weight_kg == null ? null : Number(r.weight_kg),
      body_fat_pct: r.body_fat_pct == null ? null : Number(r.body_fat_pct),
    };
  });

  return { rows, error: null };
}
