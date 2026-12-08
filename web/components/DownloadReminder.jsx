"use client";
// Weekly download reminder. The last download time is kept in this browser
// (the live site cannot write files), so each person gets their own reminder.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export const DOWNLOADS_KEY = "radar-downloads";

export function readDownloads() {
  try {
    return JSON.parse(localStorage.getItem(DOWNLOADS_KEY)) || { last: null, history: [] };
  } catch {
    return { last: null, history: [] };
  }
}

export function recordDownload(entry) {
  const d = readDownloads();
  const next = { last: entry.at, history: [entry, ...(d.history || [])].slice(0, 20) };
  try {
    localStorage.setItem(DOWNLOADS_KEY, JSON.stringify(next));
  } catch {}
  window.dispatchEvent(new Event("radar-downloads"));
  return next;
}

export default function DownloadReminder({ every = 7 }) {
  const path = usePathname();
  const [since, setSince] = useState(undefined); // undefined = not read yet

  useEffect(() => {
    const update = () => {
      const last = readDownloads().last;
      setSince(last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null);
    };
    update();
    window.addEventListener("radar-downloads", update);
    return () => window.removeEventListener("radar-downloads", update);
  }, []);

  if (path === "/login" || since === undefined || (since !== null && since < every)) return null;
  return (
    <div className="banner">
      {since === null ? "No weekly download yet." : `It has been ${since} days since the last weekly download.`}{" "}
      <Link href="/downloads">Download this week →</Link>
    </div>
  );
}
