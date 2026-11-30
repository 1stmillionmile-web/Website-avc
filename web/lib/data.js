// Reads the JSON files the Python pipeline writes in ../data. Server-side only.
import fs from "fs";
import path from "path";

export const ROOT = path.join(process.cwd(), "..");
export const DATA_DIR = path.join(ROOT, "data");
const CONFIG_DIR = path.join(ROOT, "pipeline", "config");

function read(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export const getDeals = () => read(path.join(DATA_DIR, "deals.json"), { deals: [] }).deals;
export const getNews = () => read(path.join(DATA_DIR, "news.json"), { items: [] }).items;
export const getSignals = () => read(path.join(DATA_DIR, "signals.json"), { items: [] }).items;
export const getSpotlights = () => read(path.join(DATA_DIR, "spotlight.json"), { spotlights: [] }).spotlights;
export const getState = () => read(path.join(DATA_DIR, "state.json"), { runs: [], sources: {}, pending: [] });
export const getSourcesConfig = () => read(path.join(CONFIG_DIR, "sources.json"), { feeds: [], searches: [] });
export const getSettings = () => read(path.join(CONFIG_DIR, "settings.json"), {});
export const getSectorNames = () =>
  read(path.join(CONFIG_DIR, "sectors.json"), { sectors: [] }).sectors.map((s) => s.name).concat(["Deeptech", "Other"]);

export function daysSince(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

export function todayIST() {
  return new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
}

export function addDays(day, n) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
