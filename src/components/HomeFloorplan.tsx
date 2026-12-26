import { tr } from "../i18n/index.ts";
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  IconMap as MapIcon,
  IconUpload as Upload,
} from "./v5/KubaiIcons";
import { InspectorDialog } from "./clients/ClientUi";
import type { NetworkSnapshot } from "../types/network";
import {
  captureFloorplanSurvey,
  deleteFloorplanSurvey,
  fetchFloorplanConfig,
  fetchFloorplanLayout,
  fetchFloorplanPresence,
  saveFloorplanPins,
  type FloorplanPresenceSensor,
  type FloorplanSurveyRecord,
} from "../engine/liveAdapter";
import {
  buildCalibratedBandField,
  computeDownlinkOffsetDb,
  type ApCoordsMap,
  type ApNodePin,
} from "../engine/rfCalibration";
import { LiveRefresh, pollVisible } from "../engine/visiblePolling";
import { isWeakWifiRssi } from "../lib/signalTone";
import {
  STORAGE_PINS_KEY,
  STORAGE_SURVEY_CLIENT_KEY,
  buildSurveyClientOptions,
  buildWirePinsPayload,
  clearStoredLayout,
  collectApAnchors,
  computeRoomCoverage,
  computeStageMetrics,
  getPrimaryApNode,
  loadPinsMap,
  loadStoredLayout,
  loadSurveyClientMac,
  parseFloorplanLayoutFile,
  probeRoomByRssi,
  resolveApPinsForLayout,
  type FloorplanLayoutConfig,
  type FloorplanViewMode,
  type HeatBand,
} from "../features/topology/floorplan/floorplanCalc";
import { FloorplanControls } from "../features/topology/floorplan/FloorplanControls";
import {
  FloorplanCoverageMatrix,
  FloorplanLegend,
  FloorplanPresencePanel,
  FloorplanWeakClientsList,
} from "../features/topology/floorplan/FloorplanLegend";
import { FloorplanSvgCanvas } from "../features/topology/floorplan/FloorplanSvgCanvas";
import { Floorplan3D, type Floorplan3DDot } from "../features/topology/floorplan/Floorplan3D";
import { mergeRuijieClients, useRuijieStatus, withZteApNode } from "../features/clients/ruijie";

function FloorplanEmptyState({
  loading,
  error,
  serverDefaultOnly,
  onImportClick,
}: {
  loading: boolean;
  error: string | null;
  serverDefaultOnly?: boolean;
  onImportClick: () => void;
}) {
  return (
    <div className="min-h-0 flex-1 px-4 pt-2 pb-4 md:overflow-y-auto md:p-[var(--u5-gutter)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="mx-auto flex max-w-[1440px] flex-col items-center justify-center py-12">
        <section className="ui-panel flex w-full max-w-[440px] flex-col items-center px-6 py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--u5-subtle)] text-[var(--u5-ink-3)]">
            <MapIcon size={22} />
          </div>
          <h3 className="mt-4 text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">
            {loading ? tr("正在加载户型配置…") : tr("未配置户型图")}
          </h3>
          {!loading && (
            <>
              <p className="mt-1.5 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {serverDefaultOnly
                  ? tr("服务端只有默认户型与默认点位，未展示。导入你的户型 JSON 后显示。")
                  : tr("可导入 JSON 户型配置文件，或在站点根目录部署 floorplan-layout.json")}
              </p>
              <button
                type="button"
                onClick={onImportClick}
                className="u5-btn u5-btn-primary mt-5"
              >
                <Upload size={14} />
                <span>{tr("导入户型配置 (JSON)")}</span>
              </button>
              {error && <p className="mt-3 text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-bad)]">{error}</p>}
            </>
          )}
        </section>
      </div>
    </div>
  );
}


function UnplacedApNotice({
  aps,
  placingApId,
  onToggle,
}: {
  aps: NetworkSnapshot["apNodes"];
  placingApId: string | null;
  onToggle: (id: string | null) => void;
}) {
  if (aps.length === 0) return null;
  return (
    <div className="ui-panel flex flex-wrap items-center gap-2 px-4 py-2.5 text-[length:var(--u5-fs-sm)]">
      <span className="text-[var(--u5-ink-2)]">
        {placingApId ? tr("点按户型图放置所选 AP") : tr("未放置位置的 AP 不显示、不参与信号推演")}
      </span>
      {aps.map((ap) => (
        <button
          key={ap.id}
          type="button"
          aria-pressed={placingApId === ap.id}
          onClick={() => onToggle(placingApId === ap.id ? null : ap.id)}
          className={`u5-btn ${placingApId === ap.id ? "u5-btn-primary" : "u5-btn-secondary"}`}
        >
          {tr("放置 {0}", ap.name || ap.id)}
        </button>
      ))}
    </div>
  );
}

export function HomeFloorplan({
  snap,
  settingsOpen,
  closeSettings,
  toolbar,
  onSelectClient,
}: {
  snap: NetworkSnapshot;
  onSelectClient: (clientId: string) => void;
  toolbar?: (extra: React.ReactNode) => React.ReactNode;
  settingsOpen?: boolean;
  closeSettings?: () => void;
}) {
  const live = useContext(LiveRefresh);
  const ruijie = useRuijieStatus();
  const allClients = useMemo(() => mergeRuijieClients(snap.clients, ruijie.clients), [snap.clients, ruijie.clients]);
  const allApNodes = useMemo(() => withZteApNode(snap.apNodes, ruijie.terminals, ruijie.meshAps), [snap.apNodes, ruijie.terminals, ruijie.meshAps]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [layoutState, setLayoutState] = useState<{
    custom: FloorplanLayoutConfig | null;
    server: FloorplanLayoutConfig | null;
    loading: boolean;
    error: string | null;
  }>(() => {
    const stored = loadStoredLayout();
    return { custom: stored, server: null, loading: !stored, error: null };
  });
  const [ui, setUi] = useState<{ heatBand: HeatBand; viewMode: FloorplanViewMode; savedNotice: string | null }>({
    heatBand: "5g",
    viewMode: "browse",
    savedNotice: null,
  });
  const [pinState, setPinState] = useState<{ local: ApCoordsMap; remote: ApCoordsMap | null }>(() => ({
    local: loadPinsMap(),
    remote: null,
  }));
  const [rf, setRf] = useState<{ surveys: FloorplanSurveyRecord[]; txPower5g: number | null; txPower24g: number | null }>({
    surveys: [],
    txPower5g: null,
    txPower24g: null,
  });
  // Whether the agent holds user-saved pins. A server layout is only shown
  // once this is known to be the user's own configuration, never the
  // shipped default floor plan with default pins.
  const [pinConfig, setPinConfig] = useState<{ loaded: boolean; isDefault: boolean | null }>({
    loaded: false,
    isDefault: null,
  });
  const [placingApId, setPlacingApId] = useState<string | null>(null);
  const [floorId, setFloorId] = useState<string | null>(null);
  const [view3d, setView3d] = useState(false);
  const [surveyUi, setSurveyUi] = useState<{
    clientMac: string;
    needManualClient: boolean;
    capturingAt: { x: number; y: number } | null;
    feedback: { tone: "ok" | "error"; text: string } | null;
  }>(() => ({ clientMac: loadSurveyClientMac(), needManualClient: false, capturingAt: null, feedback: null }));
  const [presence, setPresence] = useState<{ sensors: FloorplanPresenceSensor[]; nowSec: number }>(() => ({
    sensors: [],
    nowSec: Math.floor(Date.now() / 1000),
  }));

  useEffect(() => {
    let active = true;
    void fetchFloorplanLayout().then((remoteLayout) => {
      if (active) setLayoutState((prev) => ({ ...prev, server: remoteLayout, loading: false }));
    });
    void fetchFloorplanConfig().then((remote) => {
      if (!active) return;
      if (!remote) {
        setPinConfig({ loaded: true, isDefault: null });
        return;
      }
      setPinConfig({ loaded: true, isDefault: remote.isDefault });
      setRf({ surveys: remote.surveys, txPower5g: remote.txPower5gDbm, txPower24g: remote.txPower24gDbm });
      if (remote.isDefault) {
        // Default pins are not the user's: never merge or cache them, and
        // purge copies an older build may have written to localStorage.
        setPinState((prev) => {
          const local = { ...prev.local };
          for (const [key, coord] of Object.entries(local)) {
            const def = remote.pins[key];
            if (def && def.x === coord.x && def.y === coord.y) delete local[key];
          }
          try { localStorage.setItem(STORAGE_PINS_KEY, JSON.stringify(local)); } catch (err) { void err; }
          return { local, remote: null };
        });
        return;
      }
      setPinState((prev) => ({
        local: Object.keys(remote.pins).length > 0 ? { ...prev.local, ...remote.pins } : prev.local,
        remote: remote.pins,
      }));
      if (Object.keys(remote.pins).length > 0) {
        try { localStorage.setItem(STORAGE_PINS_KEY, JSON.stringify(remote.pins)); } catch (err) { void err; }
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let activeCtrl: AbortController | null = null;
    return pollVisible(
      async () => {
        activeCtrl?.abort();
        const ctrl = new AbortController();
        activeCtrl = ctrl;
        const res = await fetchFloorplanPresence(ctrl.signal);
        if (!ctrl.signal.aborted && res) {
          setPresence({ sensors: res.sensors, nowSec: res.updatedAt || Math.floor(Date.now() / 1000) });
        }
      },
      () => {
        activeCtrl?.abort();
        activeCtrl = null;
      },
      4000,
      live,
    );
  }, [live]);

  const baseLayout = layoutState.custom ?? ((pinConfig.isDefault === false || layoutState.server?.floors?.length) ? layoutState.server : null);
  const layout = useMemo(() => {
    if (!baseLayout) return null;
    const floors = baseLayout.floors;
    if (!floors?.length) return baseLayout;
    const picked = floors.find((f) => f.id === floorId) ?? floors[Math.min(1, floors.length - 1)];
    return { ...baseLayout, ...picked, floors };
  }, [baseLayout, floorId]);
  const serverDefaultOnly = !layoutState.custom && Boolean(layoutState.server) && pinConfig.loaded && pinConfig.isDefault !== false;
  const metrics = useMemo(() => (layout ? computeStageMetrics(layout) : null), [layout]);
  const primaryApId = getPrimaryApNode(allApNodes)?.id;
  const anchors = useMemo(() => (baseLayout?.floors ? collectApAnchors(baseLayout.floors) : []), [baseLayout]);
  const floorIndex = baseLayout?.floors && layout ? Math.max(0, baseLayout.floors.findIndex((f) => f.id === layout.id)) : 0;
  const resolvedPins = useMemo(() => {
    if (!layout) return {};
    if (anchors.length > 0) {
      // Confirmed AP anchors: only this floor's AP pin is drawn here;
      // other floors' APs still feed the heat field with slab loss.
      const out: ApCoordsMap = {};
      for (const a of anchors) if (a.floorId === layout.id) out[a.host === ruijie.meshAps[0]?.parentHost ? "zte-e2633-ap" : `zte-mesh-${a.host.replaceAll(".", "-")}`] = { x: a.x, y: a.y };
      return out;
    }
    return resolveApPinsForLayout(allApNodes, layout, pinState.local, pinState.remote);
  }, [allApNodes, layout, pinState.local, pinState.remote, anchors, ruijie.meshAps]);
  const apPinsKey = useMemo(() => {
    if (!layout) return "";
    if (anchors.length > 0) {
      return anchors.map((a) => `${a.host}\t${a.x}\t${a.y}\t${(a.floorIndex === 1 ? 2 : 0) - 15 * Math.abs(a.floorIndex - floorIndex)}`).join("\n");
    }
    return allApNodes
      .flatMap((ap) => {
        const coord = resolvedPins[ap.id];
        if (!coord) return [];
        const txBoost = ap.id === primaryApId ? 2 : 0;
        return [`${ap.id}\t${coord.x}\t${coord.y}\t${txBoost}`];
      })
      .sort()
      .join("\n");
  }, [layout, allApNodes, resolvedPins, primaryApId, anchors, floorIndex]);
  const apPinList = useMemo<ApNodePin[]>(() => {
    if (!apPinsKey) return [];
    return apPinsKey.split("\n").map((row) => {
      const [id, xStr, yStr, boostStr] = row.split("\t");
      return { id, x: Number(xStr), y: Number(yStr), txBoost: Number(boostStr) };
    });
  }, [apPinsKey]);
  const presenceByRoom = useMemo(() => {
    const map: Record<string, FloorplanPresenceSensor> = {};
    for (const s of presence.sensors) {
      if (s && s.roomId && (!map[s.roomId] || s.occupied)) map[s.roomId] = s;
    }
    return map;
  }, [presence.sensors]);

  const field5g = useMemo(
    () => (layout ? buildCalibratedBandField("5g", apPinList, layout.walls, layout.rooms, rf.surveys, rf.txPower5g, primaryApId, { widthMm: layout.widthMm, heightMm: layout.heightMm }) : null),
    [layout, apPinList, rf.surveys, rf.txPower5g, primaryApId],
  );
  const field24g = useMemo(
    () => (layout ? buildCalibratedBandField("2.4g", apPinList, layout.walls, layout.rooms, rf.surveys, rf.txPower24g, primaryApId, { widthMm: layout.widthMm, heightMm: layout.heightMm }) : null),
    [layout, apPinList, rf.surveys, rf.txPower24g, primaryApId],
  );
  const roomCoverage = useMemo(
    () => (layout && field5g && field24g ? computeRoomCoverage(layout.rooms, field5g, field24g) : []),
    [layout, field5g, field24g],
  );
  const surveyClientOptions = useMemo(() => buildSurveyClientOptions(allClients), [allClients]);
  const [r5cObs, setR5cObs] = useState<Record<string, { rssi: number; channel: number }>>({});
  const [probing, setProbing] = useState(false);
  const [probeNote, setProbeNote] = useState("");
  const runMonitorProbe = async () => {
    setProbing(true); setProbeNote("");
    try {
      const res = await fetch("/api/v1/wifi/monitor-probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seconds: 36 }) });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || res.status);
      const map: Record<string, { rssi: number; channel: number }> = {};
      for (const o of data.observations ?? []) map[String(o.mac).toLowerCase()] = { rssi: o.rssi, channel: o.channel };
      setR5cObs(map);
      setProbeNote(tr("R5C 听测 {0} 台", Object.keys(map).length));
    } catch (e) { setProbeNote(String(e)); } finally { setProbing(false); }
  };
  const probeResults = useMemo(() => {
    if (!baseLayout?.floors || anchors.length === 0) return [];
    return ruijie.terminals
      .filter((t) => t.apHost && t.rssi && Number(t.rssi) < 0 && (t.band === "5g" || t.band === "2.4g"))
      .map((t) => {
        const o = t.mac ? r5cObs[t.mac.toLowerCase()] : undefined;
        return { terminal: t, r5c: o, result: probeRoomByRssi(baseLayout.floors!, anchors, { apHost: t.apHost!, rssiDbm: Number(t.rssi), band: t.band as "5g" | "2.4g", r5cRssiDbm: o?.rssi, r5cBand: o ? (o.channel > 14 ? "5g" : "2.4g") : undefined }) };
      })
      .filter((r) => r.result)
      .sort((a, b) => Number(b.terminal.rssi) - Number(a.terminal.rssi));
  }, [baseLayout, anchors, ruijie.terminals, r5cObs]);
  const locatedDots = useMemo(() => {
    if (!layout) return [];
    const perRoom = new Map<string, number>();
    return probeResults.flatMap(({ terminal, result }) => {
      if (!result || result.best.floorId !== layout.id) return [];
      const room = layout.rooms.find((r) => r.id === result.best.roomId);
      if (!room) return [];
      const n = perRoom.get(room.id) ?? 0;
      perRoom.set(room.id, n + 1);
      return [{ id: terminal.mac || terminal.ip, label: terminal.label || terminal.name, x: room.probePos[0] + (n % 4 - 1.5) * 420, y: room.probePos[1] + 520 + Math.floor(n / 4) * 420, confidence: result.confidence }];
    });
  }, [layout, probeResults]);
  const dots3d = useMemo<Floorplan3DDot[]>(() => {
    if (!baseLayout?.floors) return [];
    const perRoom = new Map<string, number>();
    return probeResults.flatMap(({ terminal, result }) => {
      if (!result) return [];
      const fl = baseLayout.floors!.find((f) => f.id === result.best.floorId);
      const room = fl?.rooms.find((r) => r.id === result.best.roomId);
      if (!fl || !room) return [];
      const key = `${fl.id}:${room.id}`;
      const n = perRoom.get(key) ?? 0;
      perRoom.set(key, n + 1);
      return [{ id: terminal.mac || terminal.ip, label: terminal.label || terminal.name, floorId: fl.id,
        x: room.probePos[0] + (n % 4 - 1.5) * 420, y: room.probePos[1] + 520 + Math.floor(n / 4) * 420,
        confidence: result.confidence, apHost: terminal.apHost, rssiDbm: Number(terminal.rssi) }];
    });
  }, [baseLayout, probeResults]);
  const weakClients = useMemo(
    () =>
      allClients
        .filter((c): c is typeof c & { signalDbm: number } => c.online && isWeakWifiRssi(c.signalDbm))
        .sort((a, b) => a.signalDbm - b.signalDbm),
    [allClients],
  );

  const showNotice = (msg: string) => {
    setUi((prev) => ({ ...prev, savedNotice: msg }));
    window.setTimeout(() => setUi((prev) => ({ ...prev, savedNotice: null })), 2200);
  };

  const persistPins = (next: ApCoordsMap) => {
    try { localStorage.setItem(STORAGE_PINS_KEY, JSON.stringify(next)); } catch (err) { void err; }
    void saveFloorplanPins(buildWirePinsPayload(next, snap.apNodes)).then((ok) => {
      if (ok) showNotice(tr("点位已同步"));
    });
  };

  const handleLayoutFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const res = await parseFloorplanLayoutFile(file);
    if (res.ok) {
      setLayoutState((prev) => ({ ...prev, custom: res.layout, loading: false, error: null }));
      showNotice(tr("已导入户型配置"));
    } else {
      setLayoutState((prev) => ({ ...prev, error: res.error }));
    }
  };

  const handleCapturePoint = async (pt: { x: number; y: number }) => {
    setSurveyUi((prev) => ({ ...prev, capturingAt: pt, feedback: null }));
    const res = await captureFloorplanSurvey({ x: pt.x, y: pt.y, clientMac: surveyUi.clientMac || undefined });
    if (res.ok && res.survey) {
      const saved = res.survey;
      setRf((prev) => ({ ...prev, surveys: [...prev.surveys, saved] }));
      const bandKey = saved.band === "2.4g" ? "2.4g" : "5g";
      const dlEst = Math.max(-95, Math.min(-28, saved.rssiDbm + computeDownlinkOffsetDb(saved.txPowerDbm, bandKey)));
      setSurveyUi((prev) => ({ ...prev, capturingAt: null, needManualClient: false, feedback: { tone: "ok", text: `${saved.clientName} ${bandKey.toUpperCase()} ${dlEst} dBm` } }));
    } else {
      setSurveyUi((prev) => ({ ...prev, capturingAt: null, needManualClient: res.code === "select_client" ? true : prev.needManualClient, feedback: { tone: "error", text: res.error || tr("点测失败，请重试") } }));
    }
  };

  const handleRemoveSurvey = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (await deleteFloorplanSurvey(id)) setRf((prev) => ({ ...prev, surveys: prev.surveys.filter((s) => s.id !== id) }));
  };

  const handleClearSurveys = async () => {
    if (await deleteFloorplanSurvey()) {
      setRf((prev) => ({ ...prev, surveys: [] }));
      setSurveyUi((prev) => ({ ...prev, feedback: { tone: "ok", text: tr("已清空全部实测点") } }));
    }
  };

  const hiddenFileInput = (
    <input ref={fileInputRef} type="file" accept=".json,application/json" className="hidden" onChange={(e) => void handleLayoutFileChange(e)} />
  );

  if (!layout || !metrics || !field5g || !field24g) {
    return (
      <>
        {hiddenFileInput}
        {toolbar?.(null)}
        <FloorplanEmptyState
          loading={layoutState.loading || (!layoutState.custom && Boolean(layoutState.server) && !pinConfig.loaded)}
          error={layoutState.error}
          serverDefaultOnly={serverDefaultOnly}
          onImportClick={() => fileInputRef.current?.click()}
        />
      </>
    );
  }

  const isMoved = Object.keys(resolvedPins).length > 0;
  const unplacedAps = anchors.length > 0 ? [] : allApNodes.filter((ap) => !resolvedPins[ap.id]);
  // 2.4G is only shown with real evidence (a reported 2.4G channel, a
  // measured 2.4G TX power, or a client actually on 2.4G). The R5C radio
  // itself is 5GHz-only, so there is no assumed 2.4G heat map.
  const has24g =
    rf.txPower24g !== null ||
    allApNodes.some((ap) => ap.channel24g.trim().length > 0) ||
    allClients.some((c) => c.online && c.band === "2.4g");
  const heatBand: HeatBand = ui.heatBand === "2.4g" && !has24g ? "5g" : ui.heatBand;
  const activeSurveys = rf.surveys.filter((s) => !s.stale);
  const activeCalSummary = heatBand === "2.4g" ? field24g.summary : field5g.summary;
  const activeTxPower = heatBand === "2.4g" ? rf.txPower24g : rf.txPower5g;
  const calBadgeText = `${activeCalSummary.mode === "calibrated" ? tr("实测校准 {0} 点", activeCalSummary.activeCount) : tr("模型推演")} / ${tr("发射功率")} ${activeTxPower !== null ? `${activeTxPower} dBm` : "—"}`;

  const controls = (
    <FloorplanControls
      viewMode={ui.viewMode}
      heatBand={heatBand}
      has24g={has24g}
      onHeatBandChange={(heatBand) => setUi((prev) => ({ ...prev, heatBand }))}
      isMoved={isMoved}
      onResetPins={() => { setPinState({ local: {}, remote: null }); persistPins({}); }}
      onSwitchViewMode={(next) => {
        setUi((prev) => ({ ...prev, viewMode: next, heatBand: next === "survey" && prev.heatBand === "off" ? "5g" : prev.heatBand }));
        setSurveyUi((prev) => ({ ...prev, feedback: null, needManualClient: next === "browse" ? false : prev.needManualClient }));
      }}
      onImportLayoutClick={() => fileInputRef.current?.click()}
      hasCustomLayout={Boolean(layoutState.custom)}
      onClearCustomLayout={() => { clearStoredLayout(); setLayoutState((prev) => ({ ...prev, custom: null, error: null })); }}
      capturing={Boolean(surveyUi.capturingAt)}
      surveyFeedback={surveyUi.feedback}
      surveyCount={rf.surveys.length}
      onClearSurveys={() => void handleClearSurveys()}
      needManualClient={surveyUi.needManualClient}
      surveyClientMac={surveyUi.clientMac}
      onSelectSurveyClient={(mac) => {
        setSurveyUi((prev) => ({ ...prev, clientMac: mac }));
        try {
          if (mac) localStorage.setItem(STORAGE_SURVEY_CLIENT_KEY, mac);
          else localStorage.removeItem(STORAGE_SURVEY_CLIENT_KEY);
        } catch (err) { void err; }
      }}
      surveyClientOptions={surveyClientOptions}
    />
  );

  return (
    <>
      {hiddenFileInput}
      {toolbar?.(
        <div className="hidden min-w-0 flex-1 items-center gap-3 md:flex">
          <div className="min-w-0 flex-1">{controls}</div>
        </div>,
      )}
      <div className="min-h-0 flex-1 px-4 pt-2 pb-4 md:overflow-y-auto md:p-[var(--u5-gutter)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="mx-auto max-w-[1440px] space-y-3">
          {settingsOpen && closeSettings && (
            <InspectorDialog label={tr("户型图设置")} historyKey="floorplan-settings" onClose={closeSettings} header={<h2 className="text-[length:var(--u5-fs-md)] font-semibold">{tr("户型图设置")}</h2>}>
              <div className="p-4">{controls}</div>
            </InspectorDialog>
          )}
          {!toolbar && (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">{controls}</div>
            </div>
          )}
          {layoutState.error && (
            <div className="ui-panel px-4 py-2 text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-bad)]">{layoutState.error}</div>
          )}
          {layout.floors && layout.floors.length > 1 && (
            <div className="flex items-center gap-2" role="tablist" aria-label={tr("楼层")}>
              {layout.floors.map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={layout.id === f.id}
                  onClick={() => setFloorId(f.id)}
                  className={`u5-btn ${layout.id === f.id ? "u5-btn-primary" : "u5-btn-secondary"}`}>{f.name}</button>
              ))}
              <button type="button" aria-pressed={view3d} onClick={() => setView3d((v) => !v)}
                className={`u5-btn ${view3d ? "u5-btn-primary" : "u5-btn-secondary"}`}>{tr("3D 三层")}</button>
              <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{tr("按手绘图绘制，比例示意")}</span>
            </div>
          )}
          <UnplacedApNotice aps={unplacedAps} placingApId={placingApId} onToggle={setPlacingApId} />
          <div className="grid gap-4 lg:grid-cols-12">
            {view3d && layout.floors ? (
              <Floorplan3D floors={layout.floors} dots={dots3d} selectedFloorId={layout.id}
                onSelectFloor={(id) => setFloorId(id)} />
            ) : (
            <FloorplanSvgCanvas
              layout={layout} metrics={metrics} ports={snap.ports} apNodes={allApNodes} primaryApId={primaryApId} locatedDots={locatedDots}
              pins={resolvedPins} heatBand={heatBand} has24g={has24g} viewMode={ui.viewMode} field5g={field5g} field24g={field24g}
              placingApId={placingApId}
              onPlacePoint={(pt) => {
                if (!placingApId) return;
                const next = { ...resolvedPins, [placingApId]: pt };
                setPinState((prev) => ({ ...prev, local: next }));
                persistPins(next);
                setPlacingApId(null);
              }}
              presenceByRoom={presenceByRoom} activeSurveys={activeSurveys} capturingAt={surveyUi.capturingAt} savedNotice={ui.savedNotice}
              footer={ui.viewMode === "browse" ? <FloorplanLegend /> : undefined}
              onPinsChange={(next) => setPinState((prev) => ({ ...prev, local: next }))} onPinsCommit={persistPins}
              onCapturePoint={(pt) => void handleCapturePoint(pt)} onRemoveSurvey={(id, e) => void handleRemoveSurvey(id, e)}
            />
            )}
            <div className="space-y-4 lg:col-span-5">
              <FloorplanCoverageMatrix roomCoverage={roomCoverage} calMode={activeCalSummary.mode} calBadgeText={calBadgeText} apNodes={allApNodes} has24g={has24g} />
              {probeResults.length > 0 && (
                <section className="ui-panel overflow-hidden">
                  <div className="flex items-center justify-between gap-2 px-4 py-3 ui-hairline-b">
                    <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">{tr("终端房间探测")}</h3>
                    <button type="button" disabled={probing} onClick={() => void runMonitorProbe()} className="u5-btn u5-btn-secondary">
                      {probing ? tr("R5C 听测中…") : tr("R5C 双测点探测")}
                    </button>
                    <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{probeNote || tr("服务 AP + R5C 听测")}</span>
                  </div>
                  <div className="max-h-[420px] overflow-y-auto px-4 py-2">
                    {probeResults.map(({ terminal, result }) => result && (
                      <button key={terminal.mac || terminal.ip} type="button" onClick={() => setFloorId(result.best.floorId)}
                        className="flex w-full items-center justify-between gap-3 py-1.5 text-left text-[length:var(--u5-fs-sm)]">
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-[var(--u5-ink)]">{terminal.label || terminal.name}</span>
                          <span className="block text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                            {result.anchor.label} · {terminal.band === "5g" ? "5G" : "2.4G"} {terminal.rssi} dBm{probeResults.find((p) => p.terminal === terminal)?.r5c ? ` · R5C ${probeResults.find((p) => p.terminal === terminal)!.r5c!.rssi} dBm` : ""} · {tr("约 {0} m", result.rangeM)}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-semibold text-[var(--u5-ink)]">{result.best.floorName} · {result.best.roomName}</span>
                          <span className="block text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                            {result.confidence === "high" ? tr("置信高") : result.confidence === "medium" ? tr("置信中") : tr("置信低")}
                            {result.runnerUp ? ` · ${tr("次选")} ${result.runnerUp.floorName}${result.runnerUp.roomName}` : ""}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              <FloorplanPresencePanel sensors={presence.sensors} nowSec={presence.nowSec} />
              <section className="ui-panel overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-4 py-3 ui-hairline-b">
                  <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">
                    {tr("弱信号设备")}{" "}<span className="whitespace-nowrap">(&lt;-65 dBm)</span>
                  </h3>
                  <span className="shrink-0 whitespace-nowrap u5-mono text-[length:var(--u5-fs-sm)] font-semibold text-[var(--u5-warn)]">
                    {tr("{0} 台", weakClients.length)}
                  </span>
                </div>
                <FloorplanWeakClientsList weakClients={weakClients} onSelectClient={onSelectClient} />
              </section>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
