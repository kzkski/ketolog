"use server";

import { getSupabaseAuthForRequest } from "@/lib/supabase/request-auth";
import { addDaysJst } from "@/lib/insights";
import type { InsightFoodLogEntry, InsightPfcTargetSnapshot } from "@/lib/insights";
import {
  parseGarminEnergyRow,
  resolveEnergyBurnSources,
  type BodyCompRow,
  type DasRow,
  type EnergyBurnSource,
  type TrainingBurnRow,
  type TrainingLogBurnRow,
} from "@ketolog/domain/energy-availability";
import type { MealType } from "@ketolog/types";

const INSIGHTS_PAGE_SIZE = 1000;

export async function getInsightsFoodLogForDateRange(
  start: string,
  end: string,
  mealTypes?: MealType[]
): Promise<{ entries: InsightFoodLogEntry[]; error: string | null }> {
  const { supabase, user } = await getSupabaseAuthForRequest();
  if (!user) return { entries: [], error: "認証が必要です" };

  const entries: InsightFoodLogEntry[] = [];
  let offset = 0;

  for (;;) {
    let query = supabase
      .from("food_log")
      .select(
        "id, date, meal_type, eaten_at, item_name, grams, protein_g, fat_g, carbs_g, source, menu_item_id, created_at"
      )
      .eq("user_id", user.id)
      .gte("date", start)
      .lte("date", end)
      .order("date", { ascending: true })
      .order("eaten_at", { ascending: true })
      .order("created_at", { ascending: true })
      .range(offset, offset + INSIGHTS_PAGE_SIZE - 1);
    if (mealTypes && mealTypes.length > 0) {
      query = query.in("meal_type", mealTypes);
    }
    const { data, error } = await query;

    if (error) return { entries: [], error: error.message };

    const rows = data ?? [];
    for (const row of rows) {
      const r = row as Record<string, unknown>;
      entries.push({
        id: String(r.id),
        date: String(r.date),
        meal_type: String(r.meal_type),
        eaten_at: String(r.eaten_at),
        item_name: String(r.item_name),
        grams: Number(r.grams),
        protein_g: r.protein_g == null ? null : Number(r.protein_g),
        fat_g: r.fat_g == null ? null : Number(r.fat_g),
        carbs_g: r.carbs_g == null ? null : Number(r.carbs_g),
        source: r.source == null ? null : String(r.source),
        menu_item_id: r.menu_item_id == null ? null : String(r.menu_item_id),
        created_at: String(r.created_at),
      });
    }

    if (rows.length < INSIGHTS_PAGE_SIZE) break;
    offset += INSIGHTS_PAGE_SIZE;
  }

  return { entries, error: null };
}

export async function getInsightsPfcTargetSnapshotsForDateRange(
  start: string,
  end: string
): Promise<{ snapshots: InsightPfcTargetSnapshot[]; error: string | null }> {
  const { supabase, user } = await getSupabaseAuthForRequest();
  if (!user) return { snapshots: [], error: "認証が必要です" };

  const { data, error } = await supabase
    .from("daily_pfc_target_snapshot")
    .select(
      "date, diet_phase, phase_name, protein_target_g, fat_target_g, carbs_target_g"
    )
    .eq("user_id", user.id)
    .gte("date", start)
    .lte("date", end)
    .order("date", { ascending: true });

  if (error) return { snapshots: [], error: error.message };

  const snapshots: InsightPfcTargetSnapshot[] = (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    return {
      date: String(r.date),
      diet_phase: Number(r.diet_phase),
      phase_name: r.phase_name == null ? null : String(r.phase_name),
      protein_target_g: Number(r.protein_target_g),
      fat_target_g: Number(r.fat_target_g),
      carbs_target_g: Number(r.carbs_target_g),
    };
  });

  return { snapshots, error: null };
}

/**
 * 収支・EA の消費側（DAS 形式の基礎/活動代謝 ＋ アクティビティ消費）。
 * Garmin 連携ユーザーは RPC `garmin_energy`（Garmin Personal API を都度参照）を正とし、
 * RPC が値を返さない場合（他ユーザー・Garmin 応答なし）は従来の
 * daily_activity_summary / training_log にフォールバックする。
 */
export async function getInsightsEnergyBurnForDateRange(
  start: string,
  end: string
): Promise<{
  dasRows: DasRow[];
  trainingRows: TrainingBurnRow[];
  source: EnergyBurnSource | null;
  error: string | null;
}> {
  const { supabase, user } = await getSupabaseAuthForRequest();
  if (!user) return { dasRows: [], trainingRows: [], source: null, error: "認証が必要です" };

  // DAS.date は格納日 = 活動日 D+1
  const storageStart = addDaysJst(start, 1);
  const storageEnd = addDaysJst(end, 1);

  const [garminResult, dasResult, trainingResult] = await Promise.all([
    supabase.rpc("garmin_energy", { p_start: start, p_end: end }),
    supabase
      .from("daily_activity_summary")
      .select("date, basal_calories_kcal, active_calories_kcal")
      .eq("user_id", user.id)
      .gte("date", storageStart)
      .lte("date", storageEnd)
      .order("date", { ascending: true }),
    supabase
      .from("training_log")
      .select("date, calories_burned, data_source")
      .eq("user_id", user.id)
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
  if (garminResult.error) {
    // Garmin 側の障害でも画面は従来データで出す
    console.warn("[insights] garmin_energy failed; falling back to stored data", garminResult.error.message);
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

export async function getInsightsBodyCompForDateRange(
  start: string,
  end: string
): Promise<{ rows: BodyCompRow[]; error: string | null }> {
  const { supabase, user } = await getSupabaseAuthForRequest();
  if (!user) return { rows: [], error: "認証が必要です" };

  const { data, error } = await supabase
    .from("body_composition_sample")
    .select("date, measured_at, weight_kg, body_fat_pct")
    .eq("user_id", user.id)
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
