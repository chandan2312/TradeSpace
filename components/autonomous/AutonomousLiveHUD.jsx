"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import {
  Zap,
  Activity,
  ChevronUp,
  ChevronDown,
  X,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  TrendingUp,
  Target,
  Shield,
  Layers,
  Clock,
  FileText,
  FileSpreadsheet,
  Compass,
  Terminal,
  Maximize2,
  Minimize2,
  Power,
  Sliders,
} from "lucide-react";
import {
  tradeRiskTelemetry,
  formatPrice,
  formatR,
  formatUsd,
  formatIR,
  formatAR,
  IRARBadge,
  finiteNumber,
  calculateSlDistance,
} from "./TradeTelemetry";
import { groupStagedTrades } from "./StagedQueue";
import JournalView from "../journal/JournalView";
import PairRadar from "./PairRadar";
import BrainInspectorModal from "./BrainInspectorModal";
import AuditLog from "./AuditLog";
import StagedTradeModal from "./StagedTradeModal";
import LiveTradeModal from "./LiveTradeModal";
import ModelBadge from "./ModelBadge";
import SessionLedDot from "./SessionLedDot";
import ControlConsole from "./ControlConsole";
import ExecutionDiagnostics from "./ExecutionDiagnostics";
import { getEetTime } from "../../lib/time";

export default function AutonomousLiveHUD({
  trades = [],
  ticks = {},
  radarPairs: radarPairsProp = [],
  logs: logsProp = [],
  onRefresh,
  onConfigSaved,
  isOpen: isOpenProp,
  onClose,
  config: configProp,
  brokerAccount: brokerAccountProp,
  executionTrades: executionTradesProp,
  diagnostics: diagnosticsProp,
  allTimeSlots: allTimeSlotsProp,
  allSymbolProfiles: allSymbolProfilesProp,
  allEntryModels: allEntryModelsProp,
  universe: universeProp,
  isScanning: isScanningProp,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = typeof isOpenProp === "boolean";
  const isOpen = isControlled ? isOpenProp : internalOpen;

  const [tab, setTab] = useState("active"); // "active" | "staged" | "journal" | "radar" | "logs"
  const [hudModelFilter, setHudModelFilter] = useState("all"); // "all" | "default" | "prop_firm"
  const [isExpanded, setIsExpanded] = useState(false);
  const [loadingAction, setLoadingAction] = useState(null);
  const [actionMsg, setActionMsg] = useState(null);
  const [isMobile, setIsMobile] = useState(false);

  const [selectedActiveTrade, setSelectedActiveTrade] = useState(null);
  const [selectedStagedSetup, setSelectedStagedSetup] = useState(null);
  const [inspectedPair, setInspectedPair] = useState(null);

  const [auxRadarPairs, setAuxRadarPairs] = useState(radarPairsProp || []);
  const [auxRadarScannedAt, setAuxRadarScannedAt] = useState(null);
  const [auxLogs, setAuxLogs] = useState(logsProp || []);
  const [auxConfig, setAuxConfig] = useState({});
  const [auxBrokerAccount, setAuxBrokerAccount] = useState(null);
  const [isScanning, setIsScanning] = useState(false);
  const [auxExecutionTrades, setAuxExecutionTrades] = useState([]);
  const [auxDiagnostics, setAuxDiagnostics] = useState(null);
  const [auxAllTimeSlots, setAuxAllTimeSlots] = useState([]);
  const [auxAllSymbolProfiles, setAuxAllSymbolProfiles] = useState({});
  const [auxAllEntryModels, setAuxAllEntryModels] = useState({});
  const [auxUniverse, setAuxUniverse] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [eetClock, setEetClock] = useState("");
  const [eetTz, setEetTz] = useState("EET");

  useEffect(() => {
    const tickClock = () => {
      const now = new Date();
      const { h, m, s, tz } = getEetTime(now);
      if (Number.isFinite(h)) {
        setEetClock(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`);
        setEetTz(tz || "EET");
      }
    };
    tickClock();
    const timer = setInterval(tickClock, 1000);
    return () => clearInterval(timer);
  }, []);
  const inFlightAuxRef = useRef(false);
  const lastAuxFetchRef = useRef(0);

  const fetchAuxState = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastAuxFetchRef.current < 30_000) return;
    if (inFlightAuxRef.current) return;
    inFlightAuxRef.current = true;
    lastAuxFetchRef.current = now;
    try {
      const res = await fetch("/api/autonomous");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok) {
        if (data.config) setAuxConfig(data.config);
        if (data.brokerAccount !== undefined) setAuxBrokerAccount(data.brokerAccount);
        if (typeof data.isScanning === "boolean") setIsScanning(data.isScanning);
        if (Array.isArray(data.executionTrades)) setAuxExecutionTrades(data.executionTrades);
        if (data.executionDiagnostics) setAuxDiagnostics(data.executionDiagnostics);
        if (Array.isArray(data.allTimeSlots)) setAuxAllTimeSlots(data.allTimeSlots);
        if (data.allSymbolProfiles) setAuxAllSymbolProfiles(data.allSymbolProfiles);
        if (data.allEntryModels) setAuxAllEntryModels(data.allEntryModels);
        if (Array.isArray(data.allWatchlistSymbols)) {
          setAuxUniverse(data.allWatchlistSymbols);
        } else if (Array.isArray(data.universe)) {
          setAuxUniverse(data.universe);
        }
        if (Array.isArray(data.leaderboard?.rankedPairs)) {
          setAuxRadarPairs(data.leaderboard.rankedPairs);
          if (data.leaderboard?.scannedAt) setAuxRadarScannedAt(data.leaderboard.scannedAt);
        }
        if (Array.isArray(data.logs)) {
          setAuxLogs(data.logs);
        }
      }
    } catch (_) {} finally {
      inFlightAuxRef.current = false;
    }
  }, []);

  const mutate = useCallback(async (body, path = "/api/autonomous") => {
    setLoadingAction(body.action || "saving");
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok || result.ok === false) {
        throw new Error(result.error || result.reason || "Action failed");
      }
      if (result?.config) {
        setAuxConfig(result.config);
        onConfigSaved?.(result.config);
      }
      setActionMsg({
        type: "success",
        text:
          body.action === "toggle"
            ? (result.config?.enabled ? "Autonomous Trading Activated" : "Autonomous Trading Paused")
            : body.action === "toggleLive"
            ? (result.config?.liveTrading ? "Live MT5 Execution Enabled" : "Paper Execution Mode Set")
            : body.action === "scan"
            ? "Universe Scan Triggered"
            : "Settings Saved",
      });
      setTimeout(() => setActionMsg(null), 3500);
      if (onRefresh) {
        await onRefresh(true);
      } else {
        await fetchAuxState(true);
      }
      return result;
    } catch (err) {
      setActionMsg({ type: "error", text: err.message || "Action failed" });
      setTimeout(() => setActionMsg(null), 4000);
      throw err;
    } finally {
      setLoadingAction(null);
    }
  }, [fetchAuxState, onRefresh, onConfigSaved]);

  const handleTogglePower = () => mutate({ action: "toggle" }).catch(() => {});
  const handleToggleLiveTrading = () => mutate({ action: "toggleLive" }).catch(() => {});
  const handleScanNow = async () => {
    setIsScanning(true);
    try {
      await mutate({ action: "scan" });
    } finally {
      setTimeout(() => setIsScanning(false), 2000);
    }
  };
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const closeInspector = useCallback(() => setInspectedPair(null), []);
  const handleSaveConfig = useCallback((patch) => mutate(patch, "/api/autonomous/config"), [mutate]);

  // Only fetch auxiliary state if parent did not provide config prop (e.g. standalone mounting)
  useEffect(() => {
    if (!configProp) {
      fetchAuxState();
    }
  }, [configProp, fetchAuxState]);

  const effectiveRadarPairs = (radarPairsProp && radarPairsProp.length > 0) ? radarPairsProp : auxRadarPairs;
  const effectiveLogs = (logsProp && logsProp.length > 0) ? logsProp : auxLogs;
  const effectiveConfig = (configProp && Object.keys(configProp).length > 0) ? configProp : auxConfig;
  const effectiveBrokerAccount = brokerAccountProp !== undefined ? brokerAccountProp : auxBrokerAccount;
  const effectiveExecutionTrades = (executionTradesProp && executionTradesProp.length > 0) ? executionTradesProp : auxExecutionTrades;
  const effectiveDiagnostics = diagnosticsProp || auxDiagnostics;
  const effectiveAllTimeSlots = (allTimeSlotsProp && allTimeSlotsProp.length > 0) ? allTimeSlotsProp : auxAllTimeSlots;
  const effectiveAllSymbolProfiles = (allSymbolProfilesProp && Object.keys(allSymbolProfilesProp).length > 0) ? allSymbolProfilesProp : auxAllSymbolProfiles;
  const effectiveAllEntryModels = (allEntryModelsProp && Object.keys(allEntryModelsProp).length > 0) ? allEntryModelsProp : auxAllEntryModels;
  const effectiveUniverse = (universeProp && universeProp.length > 0) ? universeProp : auxUniverse;
  const effectiveIsScanning = typeof isScanningProp === "boolean" ? isScanningProp : isScanning;

  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth < 768);
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  const handleDismiss = () => {
    if (onClose) {
      onClose();
    } else {
      setInternalOpen(false);
    }
  };

  // Keyboard shortcut: Escape to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        handleDismiss();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);



  const activeTrades = useMemo(() => {
    return (trades || []).filter((t) =>
      ["active", "managing", "closing", "open", "filling", "armed_fill", "pending"].includes(t.status)
    );
  }, [trades]);

  const defaultActiveTrades = useMemo(
    () => activeTrades.filter((t) => !(t.isPropFirm || t.managementLogic === "prop_firm_safe" || t.legId === "prop_firm")),
    [activeTrades]
  );
  const propActiveTrades = useMemo(
    () => activeTrades.filter((t) => Boolean(t.isPropFirm || t.managementLogic === "prop_firm_safe" || t.legId === "prop_firm")),
    [activeTrades]
  );
  const displayedActiveTrades = useMemo(() => {
    if (hudModelFilter === "default") return defaultActiveTrades;
    if (hudModelFilter === "prop_firm") return propActiveTrades;
    return activeTrades;
  }, [activeTrades, defaultActiveTrades, propActiveTrades, hudModelFilter]);

  const stagedTrades = useMemo(() => {
    return (trades || []).filter((t) => ["staged", "confirming", "armed"].includes(t.status));
  }, [trades]);

  const unifiedStagedSetups = useMemo(() => {
    return groupStagedTrades(stagedTrades);
  }, [stagedTrades]);

  // If there are no active positions but there are staged setups, automatically show staged tab
  useEffect(() => {
    if (isOpen && activeTrades.length === 0 && unifiedStagedSetups.length > 0) {
      setTab("staged");
    }
  }, [isOpen, activeTrades.length, unifiedStagedSetups.length]);

  const closedTrades = useMemo(() => {
    return (trades || [])
      .filter((t) =>
        ["closed_tp", "closed_sl", "closed_be", "closed"].includes(t.status) || Boolean(t.closedAt)
      )
      .sort((a, b) => new Date(b.closedAt || b.createdAt) - new Date(a.closedAt || a.createdAt));
  }, [trades]);

  // Aggregate telemetry for active positions (strictly defaultActiveTrades to prevent 2x double counting)
  const netTelemetry = useMemo(() => {
    let totalFloatingUsd = 0;
    let totalFloatingR = 0;
    let hasTelemetry = false;
    const liveTrades = activeTrades.filter((t) => t.status !== "pending" && t.status !== "placing");
    const pendingLimitTrades = activeTrades.filter((t) => t.status === "pending" || t.status === "placing");

    const tradesToAggregate = defaultActiveTrades.length > 0 ? defaultActiveTrades : activeTrades;

    tradesToAggregate.forEach((trade) => {
      if (trade.status === "pending" || trade.status === "placing") return;
      const tel = tradeRiskTelemetry(trade, ticks);
      if (tel.floatingUsd !== null) {
        totalFloatingUsd += tel.floatingUsd;
        hasTelemetry = true;
      }
      const r = tel.actualR ?? tel.totalR ?? tel.priceR;
      if (r !== null && Number.isFinite(r)) {
        totalFloatingR += r;
      }
    });

    return {
      totalUsd: hasTelemetry ? totalFloatingUsd : null,
      totalR: hasTelemetry ? totalFloatingR : null,
      count: tradesToAggregate.length,
      liveCount: liveTrades.length,
      pendingCount: pendingLimitTrades.length,
      stagedCount: unifiedStagedSetups.length,
    };
  }, [defaultActiveTrades, activeTrades, unifiedStagedSetups, ticks]);

  // Quick action: close active position
  const handleCloseTrade = async (tradeId) => {
    if (loadingAction) return;
    setLoadingAction(tradeId);
    setActionMsg(null);
    try {
      const res = await fetch("/api/autonomous", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close", tradeId }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Failed to close trade");
      }
      setActionMsg({ type: "success", text: "Close order dispatched" });
      onRefresh?.();
    } catch (err) {
      setActionMsg({ type: "error", text: err.message });
    } finally {
      setLoadingAction(null);
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  // Quick action: approve staged setup
  const handleApprove = async (setupOrId) => {
    const isObj = setupOrId && typeof setupOrId === "object";
    const primaryId = isObj ? (setupOrId.primaryId || setupOrId._id) : setupOrId;
    const hasGroupId = isObj ? Boolean(setupOrId.groupId) : false;
    const allIds = isObj && Array.isArray(setupOrId.tradeIds) ? setupOrId.tradeIds : [primaryId];

    if (loadingAction) return;
    setLoadingAction(primaryId);
    setActionMsg(null);
    try {
      const res = await fetch("/api/autonomous", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", tradeId: primaryId }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Failed to approve setup");
      }

      // If not grouped by backend groupId and there are separate sibling ids, approve remaining
      if (!hasGroupId && allIds.length > 1) {
        for (const id of allIds) {
          if (id === primaryId) continue;
          await fetch("/api/autonomous", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "approve", tradeId: id }),
          });
        }
      }

      setActionMsg({ type: "success", text: "Setup approved for execution" });
      onRefresh?.();
    } catch (err) {
      setActionMsg({ type: "error", text: err.message });
    } finally {
      setLoadingAction(null);
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  // Quick action: dismiss staged setup
  const handleDismissSetup = async (setupOrId) => {
    const isObj = setupOrId && typeof setupOrId === "object";
    const primaryId = isObj ? (setupOrId.primaryId || setupOrId._id) : setupOrId;
    const hasGroupId = isObj ? Boolean(setupOrId.groupId) : false;
    const allIds = isObj && Array.isArray(setupOrId.tradeIds) ? setupOrId.tradeIds : [primaryId];

    if (loadingAction) return;
    setLoadingAction(primaryId);
    setActionMsg(null);
    try {
      const res = await fetch("/api/autonomous", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", tradeId: primaryId }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || "Failed to dismiss setup");
      }

      if (!hasGroupId && allIds.length > 1) {
        for (const id of allIds) {
          if (id === primaryId) continue;
          await fetch("/api/autonomous", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "dismiss", tradeId: id }),
          });
        }
      }

      setActionMsg({ type: "success", text: "Setup dismissed" });
      onRefresh?.();
    } catch (err) {
      setActionMsg({ type: "error", text: err.message });
    } finally {
      setLoadingAction(null);
      setTimeout(() => setActionMsg(null), 3000);
    }
  };

  const hasTrades = activeTrades.length > 0 || unifiedStagedSetups.length > 0;
  const isNetProfit = (netTelemetry.totalUsd ?? 0) >= 0;

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Autonomous Live Trading Cockpit"
      onClick={handleDismiss}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(0, 0, 0, 0.65)",
        backdropFilter: "blur(6px)",
        WebkitBackdropFilter: "blur(6px)",
        animation: "autoBackdropFadeIn 0.2s ease-out",
        display: "flex",
        justifyContent: isMobile ? "center" : "flex-end",
        alignItems: isMobile ? "flex-end" : "stretch",
      }}
    >
      <aside
        aria-label="Autonomous Live Trading Cockpit"
        onClick={(e) => e.stopPropagation()}
        style={
          isMobile
            ? {
                width: "100%",
                maxHeight: "88vh",
                background: "var(--panel)",
                borderTop: "1px solid var(--border-hi)",
                borderRadius: "20px 20px 0 0",
                boxShadow: "0 -10px 40px rgba(0, 0, 0, 0.8)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                animation: "autoSheetSlideInUp 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
                fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif",
              }
            : {
                width: (isExpanded || tab === "journal" || tab === "radar") ? "min(1080px, 96vw)" : 460,
                maxWidth: "96vw",
                height: "100vh",
                transition: "width 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
                background: "var(--panel)",
                borderLeft: "1px solid var(--border-hi)",
                boxShadow: "-12px 0 40px rgba(0, 0, 0, 0.7)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                animation: "autoDrawerSlideInRight 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
                fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif",
              }
        }
      >
        {/* On mobile: touch drag handle & dedicated top-right corner close button */}
        {isMobile && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "10px 14px 4px",
              flexShrink: 0,
            }}
          >
            {/* Left placeholder to balance the close button and keep handle centered */}
            <div style={{ width: 28 }} />

            {/* Centered touch drag handle */}
            <div
              style={{
                width: 44,
                height: 4,
                borderRadius: 2,
                background: "var(--border-hi)",
                cursor: "grab",
              }}
            />

            {/* Dedicated Top-Right Close Button on Mobile */}
            <button
              onClick={handleDismiss}
              aria-label="Close Cockpit"
              title="Close Cockpit"
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                background: "rgba(255, 255, 255, 0.08)",
                border: "1px solid var(--border)",
                color: "var(--fg)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                padding: 0,
                transition: "all 0.15s ease",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "rgba(239, 68, 68, 0.2)";
                e.currentTarget.style.color = "var(--red)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "rgba(255, 255, 255, 0.08)";
                e.currentTarget.style.color = "var(--fg)";
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "rgba(255, 255, 255, 0.02)",
            flexShrink: 0,
          }}
        >
          {/* Left Title & Status Controls */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: (effectiveConfig.enabled ?? true) ? "var(--green)" : "var(--muted)",
                boxShadow: (effectiveConfig.enabled ?? true) ? "0 0 8px var(--green)" : "none",
                flexShrink: 0,
              }}
            />
            <strong style={{ fontSize: 13, fontWeight: 700, letterSpacing: -0.2, whiteSpace: "nowrap" }}>
              Cockpit
            </strong>

            {/* Power Toggle Button */}
            <button
              onClick={handleTogglePower}
              title={(effectiveConfig.enabled ?? true) ? "Click to Pause Autonomous Bot" : "Click to Enable Autonomous Bot"}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 10,
                fontWeight: 700,
                padding: "2px 7px",
                borderRadius: 5,
                cursor: "pointer",
                border: (effectiveConfig.enabled ?? true)
                  ? "1px solid rgba(34, 197, 94, 0.4)"
                  : "1px solid rgba(239, 68, 68, 0.4)",
                background: (effectiveConfig.enabled ?? true)
                  ? "rgba(34, 197, 94, 0.15)"
                  : "rgba(239, 68, 68, 0.15)",
                color: (effectiveConfig.enabled ?? true) ? "var(--green)" : "var(--red)",
                transition: "all 0.15s ease",
              }}
            >
              <Power size={11} />
              <span>{(effectiveConfig.enabled ?? true) ? "AUTO ON" : "AUTO OFF"}</span>
            </button>

            {/* Live MT5 / Paper Toggle Button */}
            <button
              onClick={handleToggleLiveTrading}
              title={effectiveConfig.liveTrading ? "Live MT5 Execution (Click to switch to Paper)" : "Paper Mode (Click to switch to Live MT5)"}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 10,
                fontWeight: 700,
                padding: "2px 7px",
                borderRadius: 5,
                cursor: "pointer",
                border: effectiveConfig.liveTrading
                  ? "1px solid rgba(56, 189, 248, 0.4)"
                  : "1px solid rgba(245, 158, 11, 0.4)",
                background: effectiveConfig.liveTrading
                  ? "rgba(56, 189, 248, 0.15)"
                  : "rgba(245, 158, 11, 0.15)",
                color: effectiveConfig.liveTrading ? "var(--accent)" : "var(--orange)",
                transition: "all 0.15s ease",
              }}
            >
              <span>{effectiveConfig.liveTrading ? "LIVE MT5" : "PAPER"}</span>
            </button>

            {/* Broker Account Pill (if available) */}
            {effectiveBrokerAccount && (
              <span
                title={`Broker: ${effectiveBrokerAccount.company || "MT5"} · Equity: $${effectiveBrokerAccount.equity?.toLocaleString() || "-"} · Margin: $${effectiveBrokerAccount.margin_free?.toLocaleString() || "-"}`}
                style={{
                  fontSize: 10,
                  fontFamily: "monospace",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 6px",
                  borderRadius: 4,
                  background: "rgba(255, 255, 255, 0.05)",
                  color: "var(--muted)",
                  whiteSpace: "nowrap",
                }}
              >
                <span
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: "50%",
                    background: effectiveBrokerAccount.connected !== false ? "var(--green)" : "var(--red)",
                  }}
                />
                <span>${effectiveBrokerAccount.equity ? Math.round(effectiveBrokerAccount.equity).toLocaleString() : "MT5"}</span>
              </span>
            )}

            {/* Live EET/EEST Session Clock Pill */}
            {eetClock && (
              <span
                title={`Autonomous Market Session Clock: ${eetClock} ${eetTz} (${eetTz === "EEST" ? "UTC+3 Summer" : "UTC+2 Winter"})\nEurope/Athens DST-synchronized to 17:00 NY Cash Close`}
                style={{
                  fontSize: 10,
                  fontFamily: "monospace",
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 7px",
                  borderRadius: 5,
                  background: "rgba(255, 255, 255, 0.05)",
                  border: "1px solid var(--border)",
                  color: "var(--fg)",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  userSelect: "none",
                }}
              >
                <Clock size={11} style={{ color: "var(--accent)" }} />
                <span>{eetClock}</span>
                <span style={{ color: "var(--accent)", fontWeight: 700, fontSize: 9 }}>{eetTz}</span>
              </span>
            )}
          </div>

          {/* Right Tools Row */}
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            {/* Scan Now Button */}
            <button
              onClick={handleScanNow}
              disabled={isScanning}
              title="Scan Universe Now"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                fontWeight: 600,
                padding: "3px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "transparent",
                color: isScanning ? "var(--accent)" : "var(--muted)",
                cursor: isScanning ? "wait" : "pointer",
                transition: "all 0.15s ease",
              }}
            >
              <Compass size={12} style={isScanning ? { animation: "spin 1s linear infinite" } : {}} />
              <span>{isScanning ? "Scanning…" : "Scan"}</span>
            </button>

            {/* Settings Button */}
            <button
              onClick={() => setSettingsOpen(true)}
              title="Autonomous Risk & Bot Settings"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                fontWeight: 600,
                padding: "3px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--muted)",
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = "var(--fg)")}
              onMouseLeave={(e) => (e.currentTarget.style.color = "var(--muted)")}
            >
              <Sliders size={12} />
              <span>Config</span>
            </button>

            {/* Expand / Collapse Width (Desktop only) */}
            {!isMobile && (
              <button
                onClick={() => setIsExpanded(!isExpanded)}
                title={isExpanded ? "Collapse Width" : "Expand Cockpit Width"}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--muted)",
                  cursor: "pointer",
                  padding: 4,
                  display: "flex",
                  alignItems: "center",
                  borderRadius: 4,
                  transition: "color 0.15s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = "var(--fg)")}
                onMouseLeave={(e) => (e.currentTarget.style.color = "var(--muted)")}
              >
                {isExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            )}

            {/* Refresh Trades */}
            {onRefresh && (
              <button
                onClick={onRefresh}
                title="Refresh trades"
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--muted)",
                  cursor: "pointer",
                  padding: 4,
                  display: "flex",
                  alignItems: "center",
                  borderRadius: 4,
                  transition: "color 0.15s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = "var(--fg)")}
                onMouseLeave={(e) => (e.currentTarget.style.color = "var(--muted)")}
              >
                <RefreshCw size={14} />
              </button>
            )}

            {/* Full Page Link */}
            <Link
              href="/autonomous"
              title="Open Full Autonomous Page"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                color: "var(--muted)",
                textDecoration: "none",
                padding: "3px 7px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                transition: "color 0.15s",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = "var(--fg)")}
              onMouseLeave={(e) => (e.currentTarget.style.color = "var(--muted)")}
            >
              <span>Full Page</span>
              <ExternalLink size={11} />
            </Link>

            {/* Close Button */}
            <button
              onClick={handleDismiss}
              aria-label="Close Autonomous Cockpit"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 26,
                height: 26,
                borderRadius: 6,
                background: "transparent",
                border: "none",
                color: "var(--muted)",
                cursor: "pointer",
                transition: "all 0.15s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = "var(--fg)";
                e.currentTarget.style.background = "var(--panel-2)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = "var(--muted)";
                e.currentTarget.style.background = "transparent";
              }}
              title="Close Cockpit (Esc)"
            >
              <X size={17} />
            </button>
          </div>
        </div>

          {/* Action Notification Toast */}
          {actionMsg && (
            <div
              style={{
                padding: "8px 12px",
                fontSize: 11,
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: 6,
                background:
                  actionMsg.type === "success" ? "rgba(34, 197, 94, 0.15)" : "rgba(239, 68, 68, 0.15)",
                color: actionMsg.type === "success" ? "var(--green)" : "var(--red)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              {actionMsg.type === "success" ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
              <span>{actionMsg.text}</span>
            </div>
          )}

          {/* Net Floating Summary Banner */}
          {activeTrades.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "10px 14px",
                background: isNetProfit ? "rgba(34, 197, 94, 0.08)" : "rgba(239, 68, 68, 0.08)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <div>
                <div style={{ fontSize: 10, color: "var(--muted)", textTransform: "uppercase" }}>
                  Net Unrealized P&L
                </div>
                <div
                  style={{
                    fontFamily: "monospace",
                    fontSize: 16,
                    fontWeight: 800,
                    color: isNetProfit ? "var(--green)" : "var(--red)",
                  }}
                >
                  {formatUsd(netTelemetry.totalUsd)}
                  <span style={{ fontSize: 12, marginLeft: 6, fontWeight: 700 }}>
                    ({formatR(netTelemetry.totalR)})
                  </span>
                </div>
              </div>

              <div style={{ textAlign: "right", fontSize: 11, display: "inline-flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                {netTelemetry.liveCount > 0 && (
                  <span
                    style={{
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: 10,
                      background: isNetProfit ? "rgba(38, 166, 154, 0.16)" : "rgba(239, 83, 80, 0.16)",
                      color: isNetProfit ? "var(--green)" : "var(--red)",
                    }}
                  >
                    {netTelemetry.liveCount} Live
                  </span>
                )}
                {netTelemetry.pendingCount > 0 && (
                  <span
                    style={{
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: 10,
                      background: "rgba(245, 158, 11, 0.16)",
                      color: "#fbbf24",
                    }}
                  >
                    {netTelemetry.pendingCount} Limit
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Tab Filter (5 Institutional Cockpit Tabs) */}
          <div
            style={{
              display: "flex",
              borderBottom: "1px solid var(--border)",
              background: "var(--panel-2)",
              overflowX: "auto",
              flexShrink: 0,
              scrollbarWidth: "none",
            }}
          >
            {/* Tab 1: Active Positions */}
            <button
              onClick={() => setTab("active")}
              title={`Active Positions (${netTelemetry.liveCount} Live · ${netTelemetry.pendingCount} Limit)`}
              aria-label={`Active Positions (${netTelemetry.liveCount} Live, ${netTelemetry.pendingCount} Limit)`}
              style={{
                flex: 1,
                minWidth: isMobile ? 36 : 70,
                padding: isMobile ? "8px 6px" : "8px 10px",
                fontSize: 11,
                fontWeight: 700,
                border: "none",
                background: tab === "active" ? "rgba(255, 255, 255, 0.06)" : "transparent",
                color: tab === "active" ? "var(--fg)" : "var(--muted)",
                borderBottom: tab === "active" ? "2px solid var(--accent)" : "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                whiteSpace: "nowrap",
              }}
            >
              <Zap size={13} />
              {!isMobile && <span>Active</span>}
              <span
                style={{
                  fontSize: 10,
                  padding: "1px 5px",
                  borderRadius: 10,
                  background: tab === "active" ? "rgba(255, 255, 255, 0.2)" : "rgba(255, 255, 255, 0.05)",
                  color: tab === "active" ? "#fff" : "var(--muted)",
                  fontWeight: 800,
                }}
              >
                {activeTrades.length}
              </span>
            </button>

            {/* Tab 2: Staged Setups */}
            <button
              onClick={() => setTab("staged")}
              title="Staged Setups"
              aria-label="Staged Setups"
              style={{
                flex: 1,
                minWidth: isMobile ? 36 : 72,
                padding: isMobile ? "8px 6px" : "8px 10px",
                fontSize: 11,
                fontWeight: 700,
                border: "none",
                background: tab === "staged" ? "rgba(255, 255, 255, 0.06)" : "transparent",
                color: tab === "staged" ? "var(--fg)" : (unifiedStagedSetups.length > 0 ? "var(--accent)" : "var(--muted)"),
                borderBottom: tab === "staged" ? "2px solid var(--accent)" : "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                whiteSpace: "nowrap",
              }}
            >
              <Clock size={13} />
              {!isMobile && <span>Staged</span>}
              <span
                style={{
                  fontSize: 10,
                  padding: "1px 5px",
                  borderRadius: 10,
                  background: unifiedStagedSetups.length > 0 ? "rgba(56, 189, 248, 0.2)" : "rgba(255, 255, 255, 0.05)",
                  color: unifiedStagedSetups.length > 0 ? "var(--accent)" : "var(--muted)",
                  fontWeight: 800,
                }}
              >
                {unifiedStagedSetups.length}
              </span>
            </button>

            {/* Tab 3: Trading Journal */}
            <button
              onClick={() => setTab("journal")}
              title="Trading Journal"
              aria-label="Trading Journal"
              style={{
                flex: 1,
                minWidth: isMobile ? 36 : 72,
                padding: isMobile ? "8px 6px" : "8px 10px",
                fontSize: 11,
                fontWeight: 700,
                border: "none",
                background: tab === "journal" ? "rgba(255, 255, 255, 0.06)" : "transparent",
                color: tab === "journal" ? "var(--fg)" : "var(--muted)",
                borderBottom: tab === "journal" ? "2px solid var(--accent)" : "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                whiteSpace: "nowrap",
              }}
            >
              <FileSpreadsheet size={13} />
              {!isMobile && <span>Journal</span>}
            </button>

            {/* Tab 4: Market Radar */}
            <button
              onClick={() => setTab("radar")}
              title="Market Radar"
              aria-label="Market Radar"
              style={{
                flex: 1,
                minWidth: isMobile ? 36 : 68,
                padding: isMobile ? "8px 6px" : "8px 10px",
                fontSize: 11,
                fontWeight: 700,
                border: "none",
                background: tab === "radar" ? "rgba(255, 255, 255, 0.06)" : "transparent",
                color: tab === "radar" ? "var(--fg)" : "var(--muted)",
                borderBottom: tab === "radar" ? "2px solid var(--accent)" : "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                whiteSpace: "nowrap",
              }}
            >
              <Compass size={13} />
              {!isMobile && <span>Radar</span>}
              {effectiveRadarPairs.length > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    padding: "1px 5px",
                    borderRadius: 10,
                    background: tab === "radar" ? "rgba(255, 255, 255, 0.2)" : "rgba(255, 255, 255, 0.05)",
                    color: tab === "radar" ? "#fff" : "var(--muted)",
                    fontWeight: 800,
                  }}
                >
                  {effectiveRadarPairs.length}
                </span>
              )}
            </button>

            {/* Tab 5: Audit Logs */}
            <button
              onClick={() => setTab("logs")}
              title="Audit Logs"
              aria-label="Audit Logs"
              style={{
                flex: 1,
                minWidth: isMobile ? 36 : 62,
                padding: isMobile ? "8px 6px" : "8px 10px",
                fontSize: 11,
                fontWeight: 700,
                border: "none",
                background: tab === "logs" ? "rgba(255, 255, 255, 0.06)" : "transparent",
                color: tab === "logs" ? "var(--fg)" : "var(--muted)",
                borderBottom: tab === "logs" ? "2px solid var(--accent)" : "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                whiteSpace: "nowrap",
              }}
            >
              <Terminal size={13} />
              {!isMobile && <span>Logs</span>}
              {effectiveLogs.length > 0 && (
                <span
                  style={{
                    fontSize: 10,
                    padding: "1px 5px",
                    borderRadius: 10,
                    background: tab === "logs" ? "rgba(255, 255, 255, 0.2)" : "rgba(255, 255, 255, 0.05)",
                    color: tab === "logs" ? "#fff" : "var(--muted)",
                    fontWeight: 800,
                  }}
                >
                  {effectiveLogs.length}
                </span>
              )}
            </button>
          </div>

          {/* Body Content / Card List */}
          <div
            style={{
              padding: tab === "journal" || tab === "radar" || tab === "logs" ? 6 : 12,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 10,
              minHeight: 120,
              flex: 1,
            }}
          >
            {/* TAB: ACTIVE POSITIONS */}
            {tab === "active" && (
              <>
                {effectiveExecutionTrades.length > 0 && (
                  <div style={{ marginBottom: 10 }}>
                    <ExecutionDiagnostics
                      trades={effectiveExecutionTrades}
                      diagnostics={effectiveDiagnostics}
                      onRefresh={onRefresh || fetchAuxState}
                    />
                  </div>
                )}

                {/* Strategy Filter Bar */}
                {activeTrades.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                      marginBottom: 10,
                      background: "rgba(255, 255, 255, 0.03)",
                      padding: "4px 8px",
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                    }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)" }}>
                      Filter Model:
                    </span>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        onClick={() => setHudModelFilter("all")}
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: 4,
                          border: "none",
                          cursor: "pointer",
                          background: hudModelFilter === "all" ? "var(--accent)" : "transparent",
                          color: hudModelFilter === "all" ? "#fff" : "var(--muted)",
                        }}
                      >
                        All ({activeTrades.length})
                      </button>
                      <button
                        onClick={() => setHudModelFilter("default")}
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: 4,
                          border: "none",
                          cursor: "pointer",
                          background: hudModelFilter === "default" ? "rgba(56, 189, 248, 0.2)" : "transparent",
                          color: hudModelFilter === "default" ? "var(--accent)" : "var(--muted)",
                        }}
                      >
                        Default ({defaultActiveTrades.length})
                      </button>
                      <button
                        onClick={() => setHudModelFilter("prop_firm")}
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: 4,
                          border: "none",
                          cursor: "pointer",
                          background: hudModelFilter === "prop_firm" ? "rgba(168, 85, 247, 0.2)" : "transparent",
                          color: hudModelFilter === "prop_firm" ? "var(--purple, #c084fc)" : "var(--muted)",
                        }}
                      >
                        Prop-Firm ({propActiveTrades.length})
                      </button>
                    </div>
                  </div>
                )}

                {displayedActiveTrades.length === 0 ? (
                  <div
                    style={{
                      textAlign: "center",
                      padding: "24px 16px",
                      color: "var(--muted)",
                      fontSize: 12,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Activity size={24} style={{ opacity: 0.4 }} />
                    <div>{activeTrades.length === 0 ? "No open positions currently running." : "No matching positions for this filter."}</div>
                    <div style={{ fontSize: 11, opacity: 0.7 }}>
                      Scanner is actively monitoring qualified SMC setups.
                    </div>
                  </div>
                ) : (
                  displayedActiveTrades.map((trade) => {
                    const telemetry = tradeRiskTelemetry(trade, ticks);
                    const targets = Array.isArray(trade.targets) ? trade.targets : [];
                    const fill = telemetry.fill ?? trade.entryPrice;
                    const mark = telemetry.mark;
                    const target = targets.find((t) => t.id === "runner")?.price ?? trade.tpPrice;
                    const targetDistance =
                      typeof target === "number" && typeof fill === "number" ? Math.abs(target - fill) : null;
                    const dir = trade.dir ?? (String(trade.direction || trade.dirLabel || "").toLowerCase() === "sell" ? -1 : 1);
                    const targetRR = finiteNumber(trade.targetRR) || (targetDistance && telemetry.initialRisk ? targetDistance / telemetry.initialRisk : 2.0);

                    // 1. Current Progress % (clamped 0 to 100)
                    let currentProgress = 0;
                    if (targetDistance > 0 && mark !== null && fill !== null) {
                      currentProgress = Math.min(100, Math.max(0, ((dir * (mark - fill)) / targetDistance) * 100));
                    } else if (targetRR > 0 && telemetry.priceR !== null) {
                      currentProgress = Math.min(100, Math.max(0, (telemetry.priceR / targetRR) * 100));
                    }

                    // 2. Highest Reach Point / Max Excursion % (clamped 0 to 100, always >= currentProgress)
                    const peakPrice = telemetry.peakPrice ?? trade.peakPrice;
                    const peakR = telemetry.peakR ?? trade.peakR;
                    let maxReached = currentProgress;
                    if (targetDistance > 0 && peakPrice !== null && fill !== null && Number.isFinite(peakPrice)) {
                      const pFromPrice = Math.min(100, Math.max(0, ((dir * (peakPrice - fill)) / targetDistance) * 100));
                      maxReached = Math.max(maxReached, pFromPrice);
                    }
                    if (targetRR > 0 && peakR !== null && Number.isFinite(peakR)) {
                      const pFromR = Math.min(100, Math.max(0, (peakR / targetRR) * 100));
                      maxReached = Math.max(maxReached, pFromR);
                    }
                    maxReached = Math.max(currentProgress, maxReached);

                    const isProfitable = (telemetry.priceR ?? 0) >= 0;
                    const isClosing = loadingAction === trade._id;

                    return (
                      <div
                        key={trade._id || `${trade.symbol}-${trade.createdAt}`}
                        onClick={() => setSelectedActiveTrade(trade)}
                        title="Click to view live trade popup"
                        style={{
                          background: "rgba(255, 255, 255, 0.02)",
                          border: "1px solid var(--border)",
                          borderRadius: 10,
                          padding: 12,
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                          cursor: "pointer",
                          transition: "border-color 0.15s ease, background 0.15s ease",
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.borderColor = "var(--accent)";
                          e.currentTarget.style.background = "rgba(255, 255, 255, 0.04)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.borderColor = "var(--border)";
                          e.currentTarget.style.background = "rgba(255, 255, 255, 0.02)";
                        }}
                      >
                        {/* Top Line: Symbol, Direction, Status, Live P&L */}
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong style={{ fontSize: 14 }}>{trade.symbol}</strong>
                            <SessionLedDot symbol={trade.symbol} config={effectiveConfig} size={7} />
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 800,
                                padding: "2px 6px",
                                borderRadius: 4,
                                background:
                                  trade.dir === 1 ? "rgba(34, 197, 94, 0.2)" : "rgba(239, 68, 68, 0.2)",
                                color: trade.dir === 1 ? "var(--green)" : "var(--red)",
                              }}
                            >
                              {trade.dir === 1 ? "BUY" : "SELL"}
                            </span>
                            <ModelBadge item={trade} size="xs" />
                            {Boolean(trade.isPropFirm || trade.managementLogic === "prop_firm_safe" || trade.legId === "prop_firm") ? (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 800,
                                  padding: "2px 6px",
                                  borderRadius: 4,
                                  background: "rgba(168, 85, 247, 0.18)",
                                  color: "var(--purple, #c084fc)",
                                  border: "1px solid rgba(168, 85, 247, 0.35)",
                                }}
                              >
                                🛡️ PROP
                              </span>
                            ) : (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 800,
                                  padding: "2px 6px",
                                  borderRadius: 4,
                                  background: "rgba(56, 189, 248, 0.18)",
                                  color: "var(--accent)",
                                  border: "1px solid rgba(56, 189, 248, 0.35)",
                                }}
                              >
                                🏛️ DEFAULT
                              </span>
                            )}
                            {trade.lot && (
                              <span style={{ fontSize: 10, color: "var(--muted)", fontFamily: "monospace" }}>
                                {trade.lot}L
                              </span>
                            )}
                          </div>

                          <div style={{ textAlign: "right", fontFamily: "monospace" }}>
                            {trade.status === "pending" ? (
                              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                                <span
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 800,
                                    padding: "2px 7px",
                                    borderRadius: 4,
                                    background: "rgba(245, 158, 11, 0.2)",
                                    color: "#fbbf24",
                                    border: "1px solid rgba(245, 158, 11, 0.4)",
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <Clock size={11} /> RESTING LIMIT
                                </span>
                                <span style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>
                                  Order #{trade.orderTicket || trade.ticket || "MT5"}
                                </span>
                              </div>
                            ) : (
                              <>
                                <div style={{ display: "flex", alignItems: "baseline", justifyContent: "flex-end", gap: 6 }}>
                                  <span
                                    title="Actual R (AR): Effective account return with closed partials + remaining quantity"
                                    style={{
                                      fontSize: 14,
                                      fontWeight: 800,
                                      color: (telemetry.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)",
                                    }}
                                  >
                                    {formatAR(telemetry.actualR)}
                                  </span>
                                  <span
                                    title="Ideal R (IR): Theoretical return assuming 100% position was held without partials"
                                    style={{
                                      fontSize: 10,
                                      color: "var(--muted)",
                                      fontWeight: 600,
                                    }}
                                  >
                                    ({formatIR(telemetry.idealR)})
                                  </span>
                                </div>
                                {(telemetry.totalUsd !== null || telemetry.floatingUsd !== null) && (
                                  <div style={{ fontSize: 10, color: "var(--muted)" }}>
                                    {formatUsd(telemetry.totalUsd ?? telemetry.floatingUsd)}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {/* Three-Layered Trade Progress Bar or Pending Order Specs */}
                        {trade.status === "pending" ? (
                          <div
                            style={{
                              background: "rgba(245, 158, 11, 0.05)",
                              border: "1px dashed rgba(245, 158, 11, 0.25)",
                              borderRadius: 6,
                              padding: "8px 10px",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                              fontSize: 11,
                              fontFamily: "monospace",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <span style={{ color: "var(--muted)" }}>Limit Entry:</span>
                              <strong style={{ color: "var(--fg)" }}>{formatPrice(trade.entryPrice)}</strong>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <span style={{ color: "var(--muted)" }}>Current Mark:</span>
                              <span>
                                {formatPrice(mark)}{" "}
                                {mark !== null && trade.entryPrice
                                  ? `(${Math.abs(mark - trade.entryPrice).toFixed(trade.digits ?? 2)} pts away)`
                                  : ""}
                              </span>
                            </div>
                            {trade.expiresAt && (
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", color: "#fbbf24", fontSize: 10 }}>
                                <span>Expires in:</span>
                                <span>
                                  {Math.max(0, Math.round((new Date(trade.expiresAt).getTime() - Date.now()) / 60000))}m if unfilled
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div>
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                fontSize: 10,
                                color: "var(--muted)",
                                marginBottom: 4,
                              }}
                            >
                              <span>Fill: {formatPrice(fill)}</span>
                              <span style={{ fontFamily: "monospace" }}>
                                {`Live: ${Math.round(currentProgress)}% · Peak: ${Math.round(maxReached)}%`}
                              </span>
                              <span>TP: {formatPrice(target)}</span>
                            </div>

                            <div
                              style={{
                                width: "100%",
                                height: 7,
                                borderRadius: 4,
                                background: "rgba(255, 255, 255, 0.08)", // Layer 1: Progress below line
                                position: "relative",
                                overflow: "visible",
                              }}
                            >
                              {/* Layer 2: Max Reached Range (Darker background color showing peak excursion) */}
                              {maxReached > 0 && (
                                <div
                                  title={`Peak Reached: ${Math.round(maxReached)}%`}
                                  style={{
                                    position: "absolute",
                                    left: 0,
                                    top: 0,
                                    width: `${Math.min(100, Math.max(0, maxReached))}%`,
                                    height: "100%",
                                    background: isProfitable
                                      ? "rgba(16, 185, 129, 0.28)" // Darker green background
                                      : "rgba(239, 68, 68, 0.28)", // Darker red background
                                    borderRadius: 4,
                                    transition: "width 0.3s ease",
                                    zIndex: 1,
                                  }}
                                />
                              )}

                              {/* Layer 2 Peak Boundary Notch */}
                              {maxReached > 0 && (
                                <div
                                  title={`Highest Reach Point: ${Math.round(maxReached)}%`}
                                  style={{
                                    position: "absolute",
                                    left: `calc(${Math.min(100, Math.max(0, maxReached))}% - 1px)`,
                                    top: -2,
                                    width: 2,
                                    height: 11,
                                    background: isProfitable ? "#34d399" : "#f87171",
                                    borderRadius: 1,
                                    zIndex: 2,
                                    boxShadow: isProfitable ? "0 0 5px rgba(52, 211, 153, 0.9)" : "0 0 5px rgba(248, 113, 113, 0.9)",
                                  }}
                                />
                              )}

                              {/* 50% Milestone Marker (Books 40% & moves SL to BE) */}
                              <div
                                title="50% Target Milestone (40% Booked, SL to BE)"
                                style={{
                                  position: "absolute",
                                  left: "calc(50% - 1px)",
                                  top: -2,
                                  width: 2,
                                  height: 11,
                                  background: trade.halfTargetBooked || trade.isBreakeven ? "var(--green)" : "rgba(255, 255, 255, 0.4)",
                                  borderRadius: 1,
                                  zIndex: 3,
                                }}
                              />

                              {/* Layer 3: Current Progress Bar (Bright active fill) */}
                              <div
                                title={`Current Progress: ${Math.round(currentProgress)}%`}
                                style={{
                                  position: "absolute",
                                  left: 0,
                                  top: 0,
                                  width: `${Math.min(100, Math.max(0, currentProgress))}%`,
                                  height: "100%",
                                  borderRadius: 4,
                                  background: isProfitable
                                    ? "linear-gradient(90deg, #10b981, #059669)"
                                    : "linear-gradient(90deg, #ef4444, #dc2626)",
                                  transition: "width 0.3s ease",
                                  zIndex: 4,
                                }}
                              />
                            </div>

                            {/* Milestone & Trailing state label */}
                            {(trade.isTrailing || trade.halfTargetBooked || trade.isBreakeven) && (
                              <div
                                style={{
                                  fontSize: 9,
                                  color: "var(--green)",
                                  fontWeight: 700,
                                  marginTop: 4,
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 4,
                                }}
                              >
                                <Shield size={10} />
                                {trade.isTrailing
                                  ? (trade.halfTargetBooked ? "40% Booked · Trailing Stop Active" : "Trailing Stop Active")
                                  : trade.halfTargetBooked
                                  ? "40% Booked · Stop at Breakeven"
                                  : Boolean(trade.isPropFirm || trade.managementLogic === "prop_firm_safe" || trade.legId === "prop_firm")
                                  ? "Stop at Breakeven · Risk-Free Bracket"
                                  : "Stop at Breakeven"}
                              </div>
                            )}

                            {trade.redecisionDone && (
                              <div
                                style={{
                                  fontSize: 9,
                                  color:
                                    trade.redecisionAction === "CLOSE_FULL_NOW"
                                      ? "var(--red)"
                                      : trade.redecisionAction === "REDUCE_TP"
                                      ? "var(--accent)"
                                      : trade.redecisionAction === "EXPAND_TP"
                                      ? "var(--purple, #c084fc)"
                                      : "var(--green)",
                                  fontWeight: 700,
                                  marginTop: 2,
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 4,
                                  fontFamily: "monospace",
                                }}
                              >
                                <span>
                                  {trade.redecisionAction === "CLOSE_FULL_NOW"
                                    ? "⚡ Redecision: Closed Full Runner"
                                    : trade.redecisionAction === "REDUCE_TP"
                                    ? `⚡ Redecision: Reduced TP (${trade.redecisionNewRR || trade.targetRR}R)`
                                    : trade.redecisionAction === "EXPAND_TP"
                                    ? `🚀 Redecision: Expanded TP (${trade.redecisionNewRR || trade.targetRR}R)`
                                    : `💎 Redecision: Hold Full (${trade.targetRR}R)`}
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Price chips & Actions */}
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: 10,
                            paddingTop: 4,
                            borderTop: "1px solid rgba(255, 255, 255, 0.04)",
                          }}
                        >
                          <div style={{ display: "flex", gap: 8, color: "var(--muted)", fontFamily: "monospace", flexWrap: "wrap", alignItems: "center" }}>
                            <span>SL: {formatPrice(trade.confirmedSlPrice ?? trade.slPrice)}{(() => {
                              const dist = calculateSlDistance(trade.filledPrice ?? trade.entryPrice, trade.confirmedSlPrice ?? trade.slPrice, trade.symbol);
                              return dist?.short ? ` (${dist.short})` : "";
                            })()}</span>
                            <span>Mark: {formatPrice(mark)}</span>
                            <span style={{ color: "var(--accent)" }}>{formatIR(telemetry.idealR)}</span>
                            <span style={{ color: (telemetry.actualR ?? 0) >= 0 ? "var(--green)" : "var(--red)", fontWeight: 700 }}>
                              {formatAR(telemetry.actualR)}
                            </span>
                          </div>

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCloseTrade(trade._id);
                            }}
                            disabled={isClosing}
                            style={{
                              padding: "3px 8px",
                              borderRadius: 4,
                              fontSize: 10,
                              fontWeight: 700,
                              background: trade.status === "pending" ? "rgba(245, 158, 11, 0.15)" : "rgba(239, 68, 68, 0.15)",
                              color: trade.status === "pending" ? "#fbbf24" : "var(--red)",
                              border: trade.status === "pending" ? "1px solid rgba(245, 158, 11, 0.35)" : "1px solid rgba(239, 68, 68, 0.3)",
                              cursor: isClosing ? "wait" : "pointer",
                            }}
                          >
                            {isClosing
                              ? (trade.status === "pending" ? "Cancelling..." : "Closing...")
                              : (trade.status === "pending" ? "Cancel Order" : "Close")}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}

            {/* TAB: STAGED SETUPS */}
            {tab === "staged" && (
              <>
                {unifiedStagedSetups.length === 0 ? (
                  <div
                    style={{
                      textAlign: "center",
                      padding: "24px 16px",
                      color: "var(--muted)",
                      fontSize: 12,
                    }}
                  >
                    No setups currently staged.
                  </div>
                ) : (
                  unifiedStagedSetups.map((setup) => {
                    const trade = setup.primaryTrade || setup;
                    const level = trade.levelDetails || trade.stagedLevel || {};
                    const isApproving = loadingAction === (setup.primaryId || setup._id);
                    const confluence = level.confluenceScore ?? trade.confluenceScore ?? 85;
                    const hudBreakdown =
                      trade.confluenceBreakdown ||
                      level.confluenceBreakdown ||
                      trade.evidence?.confluenceBreakdown ||
                      level.evidence?.confluenceBreakdown ||
                      {};
                    const hudPosScore =
                      trade.positiveScore ??
                      level.positiveScore ??
                      hudBreakdown.positiveScore ??
                      (confluence > 0 ? confluence : 0);
                    const hudNegScore =
                      trade.negativeScore ??
                      level.negativeScore ??
                      (typeof hudBreakdown.negativeScore === "number"
                        ? hudBreakdown.negativeScore
                        : typeof hudBreakdown.netScore === "number" && typeof hudBreakdown.positiveScore === "number"
                        ? hudBreakdown.netScore - hudBreakdown.positiveScore
                        : 0);
                    const propLeg = setup.propLeg || setup;

                    return (
                      <div
                        key={setup.groupKey || setup.primaryId || setup._id}
                        onClick={() => setSelectedStagedSetup(setup)}
                        title="Click to view staged setup popup"
                        style={{
                          background: "rgba(255, 255, 255, 0.02)",
                          border: "1px solid var(--border)",
                          borderRadius: 10,
                          padding: 12,
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                          cursor: "pointer",
                          transition: "border-color 0.15s ease, background 0.15s ease",
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.borderColor = "var(--accent)";
                          e.currentTarget.style.background = "rgba(255, 255, 255, 0.04)";
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.borderColor = "var(--border)";
                          e.currentTarget.style.background = "rgba(255, 255, 255, 0.02)";
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong style={{ fontSize: 13 }}>{setup.symbol}</strong>
                            <SessionLedDot symbol={setup.symbol} config={effectiveConfig} size={7} />
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: "2px 6px",
                                borderRadius: 4,
                                background:
                                  setup.dir === 1 ? "rgba(34, 197, 94, 0.2)" : "rgba(239, 68, 68, 0.2)",
                                color: setup.dir === 1 ? "var(--green)" : "var(--red)",
                              }}
                            >
                              {setup.dir === 1 ? "BUY SETUP" : "SELL SETUP"}
                            </span>
                            <ModelBadge item={setup} size="xs" />
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 5, fontFamily: "monospace" }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                color: "var(--accent)",
                              }}
                            >
                              Score: {confluence}/100
                            </span>
                            <span style={{ fontSize: 9.5, color: "var(--green)", fontWeight: 700 }}>
                              +{hudPosScore} Pos
                            </span>
                            {hudNegScore < 0 && (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  color: "var(--red)",
                                  fontWeight: 700,
                                  background: "rgba(239, 68, 68, 0.12)",
                                  padding: "0 3px",
                                  borderRadius: 3,
                                }}
                              >
                                {hudNegScore} Neg
                              </span>
                            )}
                          </div>
                        </div>

                        <div style={{ fontSize: 11, color: "var(--muted)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span>Model:</span>
                            <ModelBadge item={setup} size="xs" showName={true} />
                          </div>
                          {setup.status === "armed" && (
                            <span style={{ color: "var(--green)", fontWeight: 700, fontSize: 10 }}>⚡ ARMED</span>
                          )}
                        </div>

                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 10,
                            fontFamily: "monospace",
                            background: "var(--panel-2)",
                            padding: "6px 8px",
                            borderRadius: 6,
                          }}
                        >
                          <span>Entry: <strong style={{ color: "var(--fg)" }}>{formatPrice(setup.entryPrice ?? level.entry)}</strong></span>
                          <span>SL: <strong style={{ color: "var(--red)" }}>{formatPrice(setup.slPrice ?? level.sl)}{(() => {
                            const dist = calculateSlDistance(setup.entryPrice ?? level.entry, setup.slPrice ?? level.sl, setup.symbol);
                            return dist?.short ? ` (${dist.short})` : "";
                          })()}</strong></span>
                          <span>TP: <strong style={{ color: "var(--green)" }}>{formatPrice(setup.propTp || setup.tpPrice || level.tp)}</strong></span>
                        </div>

                        {/* Prop-Firm Safe Execution Strip */}
                        <div
                          style={{
                            background: "rgba(168, 85, 247, 0.04)",
                            border: "1px solid rgba(168, 85, 247, 0.22)",
                            borderRadius: 6,
                            padding: "6px 8px",
                            display: "flex",
                            flexDirection: "column",
                            gap: 3,
                            fontSize: 10,
                            fontFamily: "monospace",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ fontWeight: 800, color: "var(--purple, #c084fc)", fontSize: 9 }}>
                              DYNAMIC STRUCTURAL TARGET
                            </span>
                            {(setup.magicNumber || propLeg?.magicNumber || propLeg?.routing?.magicNumber) && (
                              <span style={{ color: "var(--purple, #c084fc)", fontSize: 9 }}>⚡ MT5 #{setup.magicNumber || propLeg?.magicNumber || propLeg?.routing?.magicNumber}</span>
                            )}
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ color: "var(--muted)", fontSize: 9.5 }}>
                              Target: <strong style={{ color: "var(--green)" }}>{formatPrice(setup.propTp || setup.tpPrice || level.tp)}</strong> ({Number(setup.propRR || setup.targetRR || 2.0).toFixed(1)}R)
                            </span>
                            <span style={{ fontSize: 8.5, color: "var(--purple, #c084fc)", fontWeight: 700 }}>100% Exit at Target</span>
                          </div>
                          {(setup.targetLandmark || propLeg?.targetLandmark || setup.propTarget?.source || propLeg?.propTarget?.source) && (
                            <div style={{ color: "var(--purple, #c084fc)", fontSize: 8.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              🎯 Landmark: {setup.targetLandmark || propLeg?.targetLandmark || setup.propTarget?.source || propLeg?.propTarget?.source}
                            </div>
                          )}
                        </div>

                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, paddingTop: 2 }}>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDismissSetup(setup);
                            }}
                            disabled={isApproving}
                            style={{
                              padding: "4px 10px",
                              borderRadius: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              background: "rgba(255, 255, 255, 0.05)",
                              color: "var(--muted)",
                              border: "1px solid var(--border)",
                              cursor: isApproving ? "wait" : "pointer",
                            }}
                          >
                            Dismiss
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleApprove(setup);
                            }}
                            disabled={isApproving}
                            style={{
                              padding: "4px 10px",
                              borderRadius: 5,
                              fontSize: 11,
                              fontWeight: 700,
                              background: "var(--accent)",
                              color: "#fff",
                              border: "none",
                              cursor: isApproving ? "wait" : "pointer",
                            }}
                          >
                            {isApproving ? "Approving..." : "Approve Trade"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}

            {/* TAB: TRADING JOURNAL */}
            {tab === "journal" && (
              <div style={{ flex: 1, width: "100%" }}>
                <JournalView />
              </div>
            )}

            {/* TAB: MARKET RADAR */}
            {tab === "radar" && (
              <div style={{ flex: 1, minHeight: 480, overflowY: "auto" }}>
                <PairRadar
                  pairs={effectiveRadarPairs}
                  ticks={ticks}
                  config={effectiveConfig}
                  scannedAt={auxRadarScannedAt}
                  onInspectPair={(p) => setInspectedPair(p)}
                />
              </div>
            )}

            {/* TAB: AUDIT LOGS */}
            {tab === "logs" && (
              <div style={{ flex: 1, minHeight: 480, overflowY: "auto" }}>
                <AuditLog logs={effectiveLogs} />
              </div>
            )}
          </div>

          {/* Footer Bar */}
          <div
            style={{
              padding: "8px 14px",
              borderTop: "1px solid var(--border)",
              background: "var(--panel-2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 10,
              color: "var(--muted)",
            }}
          >
            <span>Auto-syncs on tick stream</span>
            <Link
              href="/autonomous"
              style={{
                color: "var(--accent)",
                textDecoration: "none",
                fontWeight: 600,
              }}
            >
              Open Full Cockpit →
            </Link>
          </div>

          {/* Modals: Staged Setup, Live Position, and Radar Brain Inspector */}
          {selectedStagedSetup && (
            <StagedTradeModal
              setup={selectedStagedSetup}
              ticks={ticks}
              onClose={() => setSelectedStagedSetup(null)}
              onApprove={(s) => {
                handleApprove(s);
                setSelectedStagedSetup(null);
              }}
              onDismiss={(s) => {
                handleDismissSetup(s);
                setSelectedStagedSetup(null);
              }}
              pendingAction={loadingAction}
            />
          )}

          {selectedActiveTrade && (
            <LiveTradeModal
              trade={selectedActiveTrade}
              ticks={ticks}
              onClose={() => setSelectedActiveTrade(null)}
              onCloseTrade={(id) => {
                handleCloseTrade(id);
                setSelectedActiveTrade(null);
              }}
            />
          )}

          {inspectedPair && (
            <BrainInspectorModal
              pair={effectiveRadarPairs.find((p) => (p.radarKey && inspectedPair.radarKey ? p.radarKey === inspectedPair.radarKey : p.symbol === inspectedPair.symbol)) || inspectedPair}
              ticks={ticks}
              onClose={closeInspector}
            />
          )}

          {settingsOpen && (
            <ControlConsole
              config={effectiveConfig}
              brokerAccount={effectiveBrokerAccount}
              allTimeSlots={effectiveAllTimeSlots}
              allSymbolProfiles={effectiveAllSymbolProfiles}
              allEntryModels={effectiveAllEntryModels}
              universe={effectiveUniverse.length > 0 ? effectiveUniverse : (effectiveConfig.universe || [])}
              onSaveConfig={handleSaveConfig}
              onClose={closeSettings}
            />
          )}
        </aside>
    </div>
  );
}
