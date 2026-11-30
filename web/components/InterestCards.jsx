"use client";
// Deal boxes for the Asha Interests tab: pick a bucket, see each day's rounds as cards.
import { useState } from "react";
import { BUCKETS, longDate } from "./format";

function Card({ d }) {
  return (
    <div className="ai-card">
      {d.industry && <div className="ai-industry">{d.industry}</div>}
      <div className="ai-name">{d.startup}</div>
      <div className="ai-raised">{d.raised}</div>
      <div className="ai-rule" />
      <div className="ai-backed">
        <div className="ai-label">Backed by</div>
        <div className="ai-investors">{d.backers || "Investors not disclosed"}</div>
      </div>
      <div className="ai-rule" />
      <div className="ai-valuation">{d.valuation || "Valuation not disclosed"}</div>
      {d.story && (
        <a className="ai-button" href={d.story} target="_blank" rel="noopener noreferrer nofollow">
          Read the story
        </a>
      )}
    </div>
  );
}

export default function InterestCards({ deals }) {
  const [pick, setPick] = useState("");
  const count = (name) => deals.filter((d) => d.bucket === name).length;
  const shown = pick ? deals.filter((d) => d.bucket === pick) : deals;
  const days = [...new Set(shown.map((d) => d.date))].sort().reverse();

  return (
    <>
      <div className="ai-pills">
        <button className={pick === "" ? "on" : ""} onClick={() => setPick("")}>All ({deals.length})</button>
        {BUCKETS.map((b) => (
          <button key={b.name} className={pick === b.name ? "on" : ""} onClick={() => setPick(b.name)} disabled={count(b.name) === 0}>
            {b.name} ({count(b.name)})
          </button>
        ))}
      </div>

      {days.length === 0 && <div className="empty">No funding rounds in the last 14 days{pick ? ` for ${pick}` : ""}.</div>}

      {days.map((day) => (
        <section key={day} className="ai-day">
          <h2 className="ai-date">{longDate(day)}</h2>
          {BUCKETS.map((b) => {
            const list = shown.filter((d) => d.date === day && d.bucket === b.name);
            if (!list.length) return null;
            return (
              <div key={b.name} className="ai-bucket">
                <div className="ai-bucket-name">{b.name}</div>
                <div className="ai-grid">
                  {list.map((d) => <Card key={d.id} d={d} />)}
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </>
  );
}
