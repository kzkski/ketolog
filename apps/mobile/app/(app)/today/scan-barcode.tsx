import { useCallback, useEffect, useMemo, useState } from "react";
import { Stack, useRouter } from "expo-router";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { toJstDateString } from "@ketolog/domain/date";
import { getMealTypeForTimeZone } from "@ketolog/domain/meal-timezone";
import type { OwnBarcodeMenuMatch } from "@ketolog/domain/barcode-menu-prefill";
import type { MealType } from "@ketolog/types";

import { MenuBarcodeSection } from "../../../components/MenuBarcodeSection";
import { BarcodeQuickConfirmSheet } from "../../../components/BarcodeQuickConfirmSheet";
import {
  MenuItemEditorModal,
  type MenuItemEditorSavedPayload,
  type MenuItemEditorState,
} from "../../../components/MenuItemEditorModal";
import type { CartLineState } from "../../../components/TodayCartDock";
import { useAuthSessionContext } from "../../../contexts/AuthSessionContext";
import { useBarcodeScanLookup } from "../../../hooks/useBarcodeScanLookup";
import { getOrCreateSnapshotRestaurant } from "../../../lib/get-or-create-snapshot-restaurant";
import {
  buildQuickBarcodeFoodLogDraft,
  persistQuickBarcodeFoodLog,
} from "../../../lib/quick-barcode-food-log";
import {
  buildCartLineFromBarcodeConfirm,
  buildCartLineFromMenuEditorSaved,
} from "../../../lib/quick-barcode-cart-line";
import { getSupabase } from "../../../lib/supabase";
import { appendTodayCartHandoffLines } from "../../../lib/today-cart-handoff";

const COLORS = {
  bg: "#0a0a0a",
  text: "#e5e7eb",
  textMuted: "#9ca3af",
  border: "#374151",
  primary: "#10b981",
  danger: "#ef4444",
};

export default function ScanBarcodeScreen() {
  const router = useRouter();
  const { session, loading: authLoading } = useAuthSessionContext();
  const userId = session?.user?.id ?? "";
  const supabase = useMemo(() => getSupabase(), []);

  const { scanLoading, scanError, setScanError, result, lookupBarcode, resetForRescan } =
    useBarcodeScanLookup(supabase, userId);

  const [cameraOn, setCameraOn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [snapshotRestaurantId, setSnapshotRestaurantId] = useState<string | null>(null);
  const [snapshotLoadError, setSnapshotLoadError] = useState<string | null>(null);
  const [menuEditorOpen, setMenuEditorOpen] = useState(false);
  const [menuEditorState, setMenuEditorState] = useState<MenuItemEditorState | null>(null);
  const [postRegisterSaved, setPostRegisterSaved] = useState<MenuItemEditorSavedPayload | null>(
    null
  );

  const mealTypeForLog = useMemo(
    () => getMealTypeForTimeZone(new Date(), "Asia/Tokyo"),
    []
  );

  const prefill = result?.lookup.prefill ?? null;
  const isNotFound =
    result != null && (result.lookup.status === "not_found" || !result.lookup.prefill);
  const confirmVisible = Boolean(prefill && !isNotFound);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (authLoading || !userId) return;
    void (async () => {
      const { data, error } = await getOrCreateSnapshotRestaurant(supabase, userId);
      if (error || !data?.id) {
        setSnapshotLoadError(error ?? "スナップショット店舗を準備できませんでした");
        return;
      }
      setSnapshotRestaurantId(data.id);
    })();
  }, [authLoading, supabase, userId]);

  const onBarcodeData = useCallback(
    async (raw: string) => {
      setCameraOn(false);
      await lookupBarcode(raw);
    },
    [lookupBarcode]
  );

  const handleRescan = useCallback(() => {
    resetForRescan();
    setScanError(null);
    setPostRegisterSaved(null);
    setCameraOn(true);
  }, [resetForRescan, setScanError]);

  const continueScanAfterAction = useCallback(
    (message: string) => {
      setToast(message);
      setTimeout(() => {
        handleRescan();
      }, 400);
    },
    [handleRescan]
  );

  const pushCartHandoff = useCallback(
    async (line: CartLineState, mealType: MealType) => {
      if (!userId) return;
      await appendTodayCartHandoffLines(userId, mealType, [line]);
    },
    [userId]
  );

  const goToday = useCallback(() => {
    router.replace("/(app)/today");
  }, [router]);

  const openRegisterMenu = useCallback(() => {
    const barcode = result?.barcode?.trim();
    if (!barcode) return;
    setPostRegisterSaved(null);
    setMenuEditorState({
      kind: "add",
      registerRestaurantIdHint: null,
      initialSharedBarcode: barcode,
    });
    setMenuEditorOpen(true);
  }, [result?.barcode]);

  const closeMenuEditor = useCallback(() => {
    setMenuEditorOpen(false);
    setMenuEditorState(null);
  }, []);

  const handleConfirm = useCallback(
    async (input: {
      mealType: MealType;
      grams: number;
      selectedOwnMenu: OwnBarcodeMenuMatch | null;
    }) => {
      if (!prefill || !userId) return;
      const needsSnapshot = prefill.source !== "own_menu_item";
      if (needsSnapshot && !snapshotRestaurantId) {
        setScanError(snapshotLoadError ?? "記録用の店舗情報を読み込めていません。");
        return;
      }

      const draft = buildQuickBarcodeFoodLogDraft({
        prefill,
        selectedOwnMenu: input.selectedOwnMenu,
        snapshotRestaurantId: snapshotRestaurantId ?? "",
        grams: input.grams,
        mealType: input.mealType,
        date: toJstDateString(),
      });

      setBusy(true);
      const persisted = await persistQuickBarcodeFoodLog(supabase, userId, draft);
      setBusy(false);

      if (!persisted.ok) {
        setScanError(persisted.error);
        return;
      }

      continueScanAfterAction(`${persisted.message} 続けて読み取れます。`);
    },
    [continueScanAfterAction, prefill, snapshotLoadError, snapshotRestaurantId, supabase, userId]
  );

  const handleAddToCart = useCallback(
    async (input: {
      mealType: MealType;
      grams: number;
      selectedOwnMenu: OwnBarcodeMenuMatch | null;
    }) => {
      if (!prefill || !userId) return;
      const needsSnapshot = prefill.source !== "own_menu_item";
      if (needsSnapshot && !snapshotRestaurantId) {
        setScanError(snapshotLoadError ?? "カート用の店舗情報を読み込めていません。");
        return;
      }

      const line = buildCartLineFromBarcodeConfirm({
        prefill,
        selectedOwnMenu: input.selectedOwnMenu,
        snapshotRestaurantId: snapshotRestaurantId ?? "",
        grams: input.grams,
        mealType: input.mealType,
        date: toJstDateString(),
        sharedBarcode: result?.barcode ?? null,
      });

      setBusy(true);
      await pushCartHandoff(line, input.mealType);
      setBusy(false);
      continueScanAfterAction("カートに入れました。Today でまとめて記録できます。続けて読み取れます。");
    },
    [
      continueScanAfterAction,
      prefill,
      pushCartHandoff,
      result?.barcode,
      snapshotLoadError,
      snapshotRestaurantId,
      userId,
    ]
  );

  const handleMenuEditorSaved = useCallback(async (saved?: MenuItemEditorSavedPayload) => {
    if (saved) {
      setPostRegisterSaved(saved);
      resetForRescan();
      setScanError(null);
      setCameraOn(false);
    }
  }, [resetForRescan, setScanError]);

  const handlePostRegisterAddToCart = useCallback(async () => {
    if (!postRegisterSaved || !userId) return;
    const line = buildCartLineFromMenuEditorSaved(postRegisterSaved);
    setBusy(true);
    await pushCartHandoff(line, mealTypeForLog);
    setBusy(false);
    continueScanAfterAction("カートに入れました。続けて読み取れます。");
  }, [continueScanAfterAction, mealTypeForLog, postRegisterSaved, pushCartHandoff, userId]);

  return (
    <>
      <Stack.Screen options={{ title: "バーコード読み取り", headerShown: false }} />
      <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
        <View style={styles.topBar}>
          <Pressable onPress={goToday} hitSlop={8}>
            <Text style={styles.topBarLink}>Today へ戻る</Text>
          </Pressable>
          <Text style={styles.topBarTitle}>バーコード読み取り</Text>
          <View style={styles.topBarSpacer} />
        </View>

        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {!isNotFound && !confirmVisible && !postRegisterSaved ? (
            <MenuBarcodeSection
              cameraOn={cameraOn}
              onToggleCamera={() => setCameraOn((v) => !v)}
              acceptQr={false}
              scanLoading={scanLoading}
              scanError={scanError}
              cameraResult={null}
              menuQrImportDone={null}
              manualSharedProductPending={false}
              sharedBarcode={result?.barcode ?? null}
              servingHint={null}
              onBarcodeData={onBarcodeData}
              onRuntimeError={(msg) => setScanError(msg)}
              onCameraClosed={() => setCameraOn(false)}
            />
          ) : null}

          {postRegisterSaved ? (
            <View style={styles.notFoundCard}>
              <Text style={styles.notFoundTitle}>メニューを登録しました</Text>
              <Text style={styles.notFoundBody}>{postRegisterSaved.name}</Text>
              <Pressable
                onPress={() => void handlePostRegisterAddToCart()}
                style={styles.registerMenuCta}
                disabled={busy}
              >
                {busy ? (
                  <Text style={styles.registerMenuCtaText}>…</Text>
                ) : (
                  <Text style={styles.registerMenuCtaText}>カートに入れる</Text>
                )}
              </Pressable>
              <Pressable onPress={handleRescan} style={styles.rescanLink}>
                <Text style={styles.rescanLinkText}>続けて読み取る</Text>
              </Pressable>
              <Pressable onPress={goToday} style={styles.todaySecondaryLink}>
                <Text style={styles.todaySecondaryLinkText}>Today へ戻る</Text>
              </Pressable>
            </View>
          ) : null}

          {isNotFound ? (
            <View style={styles.notFoundCard}>
              <Text style={styles.notFoundTitle}>登録が見つかりませんでした</Text>
              <Text style={styles.notFoundBody}>
                このバーコードは Open Food Facts にも、あなたのメニューにも登録されていません。メニューを登録してから記録できます。
              </Text>
              {result?.barcode ? (
                <Text style={styles.notFoundBarcode}>読み取り: {result.barcode}</Text>
              ) : null}
              <Pressable
                onPress={openRegisterMenu}
                style={styles.registerMenuCta}
                disabled={!result?.barcode}
              >
                <Text style={styles.registerMenuCtaText}>メニューを登録</Text>
              </Pressable>
              <Pressable onPress={goToday} style={styles.todaySecondaryLink}>
                <Text style={styles.todaySecondaryLinkText}>Today へ戻る</Text>
              </Pressable>
              <Pressable onPress={handleRescan} style={styles.rescanLink}>
                <Text style={styles.rescanLinkText}>もう一度読み取る</Text>
              </Pressable>
            </View>
          ) : null}

          {scanError && !isNotFound && !scanLoading ? (
            <Pressable onPress={handleRescan} style={styles.rescanInline}>
              <Text style={styles.rescanLinkText}>もう一度読み取る</Text>
            </Pressable>
          ) : null}
        </ScrollView>

        {prefill && result ? (
          <BarcodeQuickConfirmSheet
            visible={confirmVisible}
            barcode={result.barcode}
            prefill={prefill}
            ownMenuItems={result.lookup.ownMenuItems}
            loading={scanLoading}
            busy={busy}
            onClose={handleRescan}
            onRescan={handleRescan}
            onConfirm={handleConfirm}
            onAddToCart={handleAddToCart}
          />
        ) : null}

        {toast ? (
          <View style={styles.toast} pointerEvents="none">
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        ) : null}

        <MenuItemEditorModal
          visible={menuEditorOpen}
          state={menuEditorState}
          supabase={supabase}
          userId={userId}
          date={toJstDateString()}
          mealTypeForLog={mealTypeForLog}
          snapshotRestaurantId={snapshotRestaurantId}
          onClose={closeMenuEditor}
          onSaved={handleMenuEditorSaved}
          onToast={setToast}
          onRequestOpenStandardFoodComposition={() => {
            closeMenuEditor();
            goToday();
          }}
          onRequestEditExisting={(menuItemId) =>
            setMenuEditorState({ kind: "edit", menuItemId })
          }
        />

        <StatusBar style="light" />
      </SafeAreaView>
    </>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.bg },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  topBarLink: { color: COLORS.primary, fontSize: 14, width: 100 },
  topBarTitle: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  topBarSpacer: { width: 100 },
  scroll: { padding: 16, paddingBottom: 40 },
  notFoundCard: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 16,
    gap: 10,
    backgroundColor: "#111827",
  },
  notFoundTitle: { color: COLORS.danger, fontSize: 16, fontWeight: "600" },
  notFoundBody: { color: COLORS.textMuted, fontSize: 14, lineHeight: 21 },
  notFoundBarcode: { color: COLORS.textMuted, fontSize: 12 },
  registerMenuCta: {
    marginTop: 8,
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
  },
  registerMenuCtaText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  todaySecondaryLink: { alignItems: "center", paddingVertical: 6 },
  todaySecondaryLinkText: { color: COLORS.textMuted, fontSize: 14 },
  rescanLink: { alignItems: "center", paddingVertical: 10 },
  rescanInline: { alignItems: "center", marginTop: 8 },
  rescanLinkText: { color: COLORS.textMuted, fontSize: 14 },
  toast: {
    position: "absolute",
    bottom: 32,
    left: 24,
    right: 24,
    backgroundColor: "#1f2937",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  toastText: { color: COLORS.text, fontSize: 13, textAlign: "center" },
});