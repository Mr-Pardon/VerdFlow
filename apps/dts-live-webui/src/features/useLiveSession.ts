import { shallowRef, ref, computed, onMounted, onBeforeUnmount } from "vue";
import { type SessionSnapshot, type SelectionConfiguration, type LiveGeometry, type LivePath, type LiveRegion } from "../types";
import { cancelOperation, sessionSnapshot, commandsAfter, bootstrapSession, beginSelection, claimDelivery } from "../api";
import { DtsSdkBridge } from "../sdk/DtsSdkBridge";
import type { Ref } from "vue";
import { readableError, wait } from "../shared/presentation";

interface SessionCallbacks {
  initializeConfiguration: () => Promise<void>;
  onRestored: (snapshot: SessionSnapshot) => void;
  onCompleted: () => void;
  onRegionDrawn: (region: LiveGeometry) => void;
  onDrawingFinished: () => void;
  onRegionClicked: (id: string) => void;
}

export function useLiveSession(errorMessage: Ref<string | null>, callbacks: SessionCallbacks) {
  const TERMINAL_STAGES = new Set(["completed", "cancelled", "superseded", "failed"]);

  const snapshot = shallowRef<SessionSnapshot | null>(null);

  const loading = ref(true);

  const sdkReady = ref(false);

  const sdkStatus = ref("正在连接 DTS Explorer");

  const submitting = ref(false);

  const samplingActivity = ref("");
  const activityStage = ref<string | null>(null);

  const cancelling = ref(false);

  let afterSequence = 0;

  let stopped = false;

  let snapshotTimer: number | undefined;
  let noticeTimer: number | undefined;
  let requestedRefresh = 0;
  let appliedRefresh = 0;
  const roleNotice = ref("");
  const clearRoleNotice = () => {
    window.clearTimeout(noticeTimer);
    roleNotice.value = "";
  };

  const currentStage = computed(() => snapshot.value?.stage ?? null);

  const operationActive = computed(
    () => currentStage.value !== null && !TERMINAL_STAGES.has(currentStage.value),
  );

  const stageLabel = computed(() => {
    const pathMode = Boolean(snapshot.value?.selection_paths?.length);
    if (["elevation_pending", "delivery_pending"].includes(currentStage.value ?? "") &&
        activityStage.value === currentStage.value && samplingActivity.value) return samplingActivity.value;
    const labels: Record<string, string> = {
      selection_pending: pathMode ? "等待路径绘制" : "等待区域绘制",
      selection_ready: "正在生成植被点位",
      elevation_pending: "正在采样高程",
      elevation_ready: "正在整理高程结果并生成 XML",
      delivery_pending: "正在加载到 DTS",
      completed: samplingFailures.value.length ? `部分完成 · 跳过 ${samplingFailures.value.length} ${samplingFailures.value[0]?.path_id ? '条路径' : '个面'}` : "本次种植已完成",
      cancelled: "本次种植已取消",
      superseded: "本次种植已被替换",
      failed: "本次种植失败",
    };
    return labels[currentStage.value ?? ""] ?? null;
  });

  const samplingFailures = computed(() => snapshot.value?.sampling_failures ?? []);

  const cancel = async () => {
    if (!operationActive.value || currentStage.value === "delivery_pending" || cancelling.value) return;
    cancelling.value = true;
    try {
      snapshot.value = await cancelOperation();
      if (snapshot.value.stage !== "delivery_pending") sdk.cancelPendingCommands();
    } catch (error) {
      errorMessage.value = readableError(error);
    } finally {
      cancelling.value = false;
    }
  };

  const refreshSnapshot = async () => {
    if (stopped) return;
    try {
      const sequence = ++requestedRefresh;
      const refreshed = await sessionSnapshot();
      if (stopped || sequence < appliedRefresh) return;
      appliedRefresh = sequence;
      const previous = snapshot.value;
      snapshot.value = refreshed;
      if (refreshed.error && (refreshed.error !== previous?.error ||
          refreshed.operation_id !== previous?.operation_id ||
          refreshed.generation_token !== previous?.generation_token)) {
        errorMessage.value = refreshed.error;
      }
      const newOperation = previous?.operation_id !== refreshed.operation_id ||
        previous?.generation_token !== refreshed.generation_token;
      if (newOperation) clearRoleNotice();
      if (refreshed.stage === "completed" && (previous?.stage !== "completed" || newOperation)) {
        callbacks.onCompleted();
        const names = refreshed.missing_role_names;
        if (names?.length && !refreshed.sampling_failures?.length) {
          const roles = names.slice(0, 3).join("、") + (names.length > 3 ? `等 ${names.length} 个角色` : "");
          roleNotice.value = `本次选区未生成：${roles}。可尝试扩大选区或调小种植间距。`;
          noticeTimer = window.setTimeout(clearRoleNotice, 5000);
        }
      }
      if (["cancelled", "superseded", "failed"].includes(snapshot.value.stage ?? "")) sdk.cancelPendingCommands();
    } catch (error) {
      errorMessage.value = readableError(error);
    }
  };

  const pollCommands = async () => {
    while (!stopped) {
      try {
        const page = await commandsAfter(afterSequence);
        if (stopped) return;
        for (const command of page.items) {
          if (command.sequence <= afterSequence) continue;
          while (!sdkReady.value && !stopped) await wait(250);
          if (stopped) return;
          afterSequence = command.sequence;
          await refreshSnapshot();
          if (stopped) return;
          if (snapshot.value?.pending_request_id !== command.correlation.request_id) continue;
          try {
            if (command.kind === "import_xml" && !(await claimDelivery(command.correlation)).claimed) continue;
            if (stopped) return;
            await sdk.execute(command);
          } catch (error) {
            await refreshSnapshot();
            if (stopped) return;
            if (
              snapshot.value?.operation_id === command.correlation.operation_id &&
              snapshot.value?.generation_token === command.correlation.generation_token &&
              snapshot.value?.pending_request_id === command.correlation.request_id &&
              operationActive.value
            ) {
              errorMessage.value = readableError(error);
              if (command.kind !== "import_xml") snapshot.value = await cancelOperation();
            }
          }
        }
        await refreshSnapshot();
      } catch (error) {
        if (stopped) return;
        errorMessage.value = readableError(error);
        await wait(1200);
      }
    }
  };

  const sdk = new DtsSdkBridge({
    onReady: () => {
      sdkReady.value = true;
      sdkStatus.value = "DTS Explorer 已连接";
    },
    onActivity: (message) => { samplingActivity.value = message; activityStage.value = currentStage.value; },
    onRegionDrawn: callbacks.onRegionDrawn,
    onPathDrawn: callbacks.onRegionDrawn,
    onDrawingFinished: callbacks.onDrawingFinished,
    onRegionClicked: callbacks.onRegionClicked,
    onError: (message) => {
      errorMessage.value = message;
    },
    onCommandComplete: () => void refreshSnapshot(),
  });

  const initialize = async () => {
    loading.value = true;
    errorMessage.value = null;
    try {
      const initialSnapshot = await bootstrapSession();
      if (stopped) return;
      snapshot.value = initialSnapshot;
      await callbacks.initializeConfiguration();
      if (stopped) return;
      callbacks.onRestored(initialSnapshot);
      void pollCommands();
      void sdk.initialize().catch((error) => {
        errorMessage.value = readableError(error);
        sdkStatus.value = "DTS Explorer 未连接";
      });
    } catch (error) {
      errorMessage.value = readableError(error);
      sdkStatus.value = "DTS Explorer 未连接";
    } finally {
      loading.value = false;
    }
  };

  const startSelection = async (configuration: SelectionConfiguration, regions: LiveGeometry[]) => {
    if (operationActive.value || submitting.value) return;
    submitting.value = true;
    clearRoleNotice();
    errorMessage.value = null;
    samplingActivity.value = "";
    try {
      const paths = regions.filter((geometry): geometry is LivePath => Boolean(geometry.path_id));
      const areas = regions.filter((geometry): geometry is LiveRegion => !geometry.path_id);
      if (paths.length && areas.length) throw new Error("一次种植不能混用区域和路径");
      await beginSelection({ ...configuration, ...(paths.length ? {paths} : {regions: areas}) });
      await refreshSnapshot();
    } catch (error) { errorMessage.value = readableError(error); }
    finally { submitting.value = false; }
  };

  onMounted(() => {
    void initialize();
    snapshotTimer = window.setInterval(() => {
      if (operationActive.value) void refreshSnapshot();
    }, 1200);
  });
  onBeforeUnmount(() => {
    stopped = true;
    clearRoleNotice();
    sdk.dispose();
    if (snapshotTimer) window.clearInterval(snapshotTimer);
  });
  return {
    sdk,
    startSelection,
    snapshot,
    loading,
    sdkReady,
    sdkStatus,
    submitting,
    samplingActivity,
    cancelling,
    currentStage,
    operationActive,
    stageLabel,
    roleNotice,
    samplingFailures,
    cancel,
    refreshSnapshot,
    pollCommands,
  };
}
