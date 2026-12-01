import type { BarcodePrefill, OwnBarcodeMenuMatch } from "@ketolog/domain/barcode-menu-prefill";
import type { CartLineState } from "../components/TodayCartDock";
import { newClientRowId } from "./food-log-outbox";
import {
  buildQuickBarcodeFoodLogDraft,
  type BuildQuickBarcodeDraftInput,
} from "./quick-barcode-food-log";

export type BuildBarcodeCartLineInput = BuildQuickBarcodeDraftInput & {
  sharedBarcode?: string | null;
};

export function buildCartLineFromBarcodeConfirm(input: BuildBarcodeCartLineInput): CartLineState {
  const { prefill, selectedOwnMenu, snapshotRestaurantId, grams, sharedBarcode } = input;
  const draft = buildQuickBarcodeFoodLogDraft(input);
  const useOwn = prefill.source === "own_menu_item" && selectedOwnMenu;

  if (useOwn) {
    return {
      menuItemId: selectedOwnMenu.id,
      restaurantId: selectedOwnMenu.restaurant_id,
      name: draft.item_name,
      gramsPerServing: grams,
      count: 1,
      protein_per_100g:
        selectedOwnMenu.protein_per_100g != null ? Number(selectedOwnMenu.protein_per_100g) : null,
      fat_per_100g:
        selectedOwnMenu.fat_per_100g != null ? Number(selectedOwnMenu.fat_per_100g) : null,
      carbs_per_100g:
        selectedOwnMenu.carbs_per_100g != null ? Number(selectedOwnMenu.carbs_per_100g) : null,
    };
  }

  const p = prefill as BarcodePrefill;
  return {
    menuItemId: newClientRowId(),
    restaurantId: snapshotRestaurantId,
    name: draft.item_name,
    gramsPerServing: grams,
    count: 1,
    protein_per_100g: p.protein_per_100g != null ? Number(p.protein_per_100g) : null,
    fat_per_100g: p.fat_per_100g != null ? Number(p.fat_per_100g) : null,
    carbs_per_100g: p.carbs_per_100g != null ? Number(p.carbs_per_100g) : null,
    snapshotDraft: true,
    shared_barcode: sharedBarcode?.trim() || null,
  };
}

export function buildCartLineFromMenuEditorSaved(input: {
  menuItemId: string;
  restaurantId: string;
  name: string;
  gramsPerServing: number;
  protein_per_100g: number | null;
  fat_per_100g: number | null;
  carbs_per_100g: number | null;
}): CartLineState {
  return {
    menuItemId: input.menuItemId,
    restaurantId: input.restaurantId,
    name: input.name,
    gramsPerServing: input.gramsPerServing,
    count: 1,
    protein_per_100g: input.protein_per_100g,
    fat_per_100g: input.fat_per_100g,
    carbs_per_100g: input.carbs_per_100g,
  };
}
