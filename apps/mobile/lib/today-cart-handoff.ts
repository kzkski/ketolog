/**
 * Quick Action スキャンなど Today 外からカート行を渡す（AsyncStorage）。
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MealType } from "@ketolog/types";
import { incrementCount } from "@ketolog/domain/cart-serving";

import type { CartLineState } from "../components/TodayCartDock";

const storageKey = (userId: string) => `@ketolog/today_cart_handoff/v1/${userId}`;

export type TodayCartHandoff = {
  mealType: MealType;
  lines: CartLineState[];
  updatedAt: string;
};

type Stored = TodayCartHandoff;

function mergeLine(lines: CartLineState[], line: CartLineState): CartLineState[] {
  const idx = lines.findIndex((l) => l.menuItemId === line.menuItemId);
  if (idx < 0) return [...lines, line];
  const cur = lines[idx]!;
  const next = [...lines];
  next[idx] = { ...cur, count: incrementCount(cur.count) };
  return next;
}

async function readStored(userId: string): Promise<Stored | null> {
  const raw = await AsyncStorage.getItem(storageKey(userId));
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Stored;
    if (!j || !Array.isArray(j.lines) || typeof j.mealType !== "string") return null;
    return j;
  } catch {
    return null;
  }
}

export async function appendTodayCartHandoffLines(
  userId: string,
  mealType: MealType,
  newLines: CartLineState[]
): Promise<void> {
  if (newLines.length === 0) return;
  const prev = await readStored(userId);
  let lines = prev?.lines ?? [];
  for (const line of newLines) {
    lines = mergeLine(lines, line);
  }
  const stored: Stored = {
    mealType,
    lines,
    updatedAt: new Date().toISOString(),
  };
  await AsyncStorage.setItem(storageKey(userId), JSON.stringify(stored));
}

/** Today マウント時に 1 回だけ呼び出し、内容をクリアする */
export async function consumeTodayCartHandoff(userId: string): Promise<TodayCartHandoff | null> {
  const data = await readStored(userId);
  if (!data || data.lines.length === 0) {
    await AsyncStorage.removeItem(storageKey(userId));
    return null;
  }
  await AsyncStorage.removeItem(storageKey(userId));
  return data;
}

export function mergeCartLineIntoMap(
  prev: Map<string, CartLineState>,
  line: CartLineState
): Map<string, CartLineState> {
  const next = new Map(prev);
  const cur = next.get(line.menuItemId);
  if (cur) {
    next.set(line.menuItemId, { ...cur, count: incrementCount(cur.count) });
  } else {
    next.set(line.menuItemId, line);
  }
  return next;
}