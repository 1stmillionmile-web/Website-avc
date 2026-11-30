import { getSpotlights } from "@/lib/data";
import { shortDate } from "@/components/format";
import ExtLink from "@/components/ExtLink";

export default function SpotlightPage() {
  const list = getSpotlights();
  const days = [...new Set(list.map((s) => s.date))];
  return (
    <>
      <h1>Deeptech Spotlight</h1>
      {list.length === 0 && <div className="empty">No picks yet.</div>}
      {days.map((day) => (
        <div key={day}>
          <h2>{shortDate(day)}</h2>
          {list.filter((s) => s.date === day).map((s) => (
            <div className="card" key={`${s.date}-${s.name}`}>
              <div><b style={{ fontSize: 16 }}>{s.name}</b> {s.field && <span className="tag accent">{s.field}</span>} {s.stage && <span className="tag">{s.stage}</span>}</div>
              {s.origin && <div className="muted">{s.origin}</div>}
              <p style={{ margin: "8px 0" }}>{s.what}</p>
              {(s.whyAsha || s.whyItMatters) && <p style={{ margin: "8px 0" }}><b>Why Asha:</b> {s.whyAsha || s.whyItMatters}</p>}
              {s.founders && <div className="muted">Founders: {s.founders}</div>}
              <ExtLink href={s.source_url}>{s.source}: {s.headline}</ExtLink>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
