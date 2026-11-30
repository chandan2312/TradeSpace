// lib/chart/zoomMemory.js — Per-symbol & per-timeframe zoom level memory
// Remembers user's visible bar count (zoom) and right-edge offset per symbol & timeframe.
// Seamlessly persists across symbol switches, loop/slideshow mode, and reloads.
"use client";

import { toCanonicalSymbol } from "../symbols/mapping.js";

const LS_ZOOM_KEY = "ts_symbol_zooms";
const LS_LAST_ZOOM_KEY = "ts_last_zoom";
const memoryCache = new Map();
let lastActiveZoom = null; // { visibleBars: number, rightOffset: number, updatedAt: number }
let isHydrated = false;
let saveDebounceTimer = null;

function hydrate() {
  if (isHydrated || typeof window === "undefined") return;
  isHydrated = true;
  try {
    const raw = localStorage.getItem(LS_ZOOM_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.visibleBars === "number" && Number.isFinite(v.visibleBars)) {
            memoryCache.set(k, v);
          }
        }
      }
    }
  } catch (e) {
    console.warn("[zoomMemory] failed to parse saved zooms:", e);
  }

  try {
    const rawLast = localStorage.getItem(LS_LAST_ZOOM_KEY);
    if (rawLast) {
      const parsedLast = JSON.parse(rawLast);
      if (parsedLast && typeof parsedLast.visibleBars === "number" && Number.isFinite(parsedLast.visibleBars)) {
        lastActiveZoom = parsedLast;
      }
    }
  } catch (e) {
    console.warn("[zoomMemory] failed to parse last active zoom:", e);
  }
}

function persistToLocalStorage() {
  if (typeof window === "undefined") return;
  try {
    const obj = {};
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(LS_ZOOM_KEY, JSON.stringify(obj));
    if (lastActiveZoom) {
      localStorage.setItem(LS_LAST_ZOOM_KEY, JSON.stringify(lastActiveZoom));
    }
  } catch (e) {
    console.warn("[zoomMemory] failed to save zooms to localStorage:", e);
  }
}

/**
 * Retrieves the saved zoom settings for a symbol and timeframe.
 * Priority:
 * 1. If preferLastActive === true (e.g. in loop mode / continuous browsing), return lastActiveZoom
 * 2. Specific `${canonical}:${tf}`
 * 3. General `${canonical}`
 * 4. Fallback: lastActiveZoom (preserves zoom across new symbols seamlessly)
 * @param {string} symbol
 * @param {string} [tf]
 * @param {{ preferLastActive?: boolean }} [options]
 * @returns {{ visibleBars: number, rightOffset: number } | null}
 */
export function getSymbolZoom(symbol, tf, options = {}) {
  hydrate();
  const { preferLastActive = false } = options;

  if (preferLastActive && lastActiveZoom && typeof lastActiveZoom.visibleBars === "number") {
    return lastActiveZoom;
  }

  if (symbol) {
    const canon = toCanonicalSymbol(symbol) || symbol;
    const specificKey = `${canon}:${tf || ""}`;
    const generalKey = canon;

    if (memoryCache.has(specificKey)) {
      return memoryCache.get(specificKey);
    }
    if (memoryCache.has(generalKey)) {
      return memoryCache.get(generalKey);
    }
  }

  if (lastActiveZoom && typeof lastActiveZoom.visibleBars === "number") {
    return lastActiveZoom;
  }

  return null;
}

/**
 * Saves the current zoom settings for a symbol and timeframe.
 * Updates both the specific `${canonical}:${tf}`, general `${canonical}`, and global lastActiveZoom.
 */
export function saveSymbolZoom(symbol, tf, zoom) {
  if (!zoom || typeof zoom.visibleBars !== "number") return;
  hydrate();

  const entry = {
    visibleBars: Math.max(10, Math.min(2500, Math.round(zoom.visibleBars))),
    rightOffset: Math.max(-50, Math.min(150, Math.round(zoom.rightOffset ?? 12))),
    updatedAt: Date.now(),
  };

  // Always update global last active zoom
  lastActiveZoom = entry;

  if (symbol) {
    const canon = toCanonicalSymbol(symbol) || symbol;
    const specificKey = `${canon}:${tf || ""}`;
    const generalKey = canon;

    memoryCache.set(specificKey, entry);
    memoryCache.set(generalKey, entry);
  }

  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(persistToLocalStorage, 250);
}

/**
 * Directly records the last active zoom level across the application.
 */
export function saveLastActiveZoom(zoom) {
  if (!zoom || typeof zoom.visibleBars !== "number") return;
  hydrate();
  const entry = {
    visibleBars: Math.max(10, Math.min(2500, Math.round(zoom.visibleBars))),
    rightOffset: Math.max(-50, Math.min(150, Math.round(zoom.rightOffset ?? 12))),
    updatedAt: Date.now(),
  };
  lastActiveZoom = entry;
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(LS_LAST_ZOOM_KEY, JSON.stringify(entry));
    }
  } catch {}
}

/**
 * Retrieves the last active zoom level across any symbol/chart.
 */
export function getLastActiveZoom() {
  hydrate();
  return lastActiveZoom;
}
