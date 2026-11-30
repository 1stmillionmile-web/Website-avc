import { getSourcesConfig, getState } from "@/lib/data";
import { dmyTime } from "@/components/format";

export default function SourcesPage() {
  const cfg = getSourcesConfig();
  const state = getState();
  const health = state.sources || {};
  const all = [
    ...cfg.feeds.map((f) => ({ name: f.name, kind: "RSS feed", group: f.group, where: f.url, active: f.active !== false })),
    ...cfg.searches.map((s) => ({ name: s.name, kind: "Google News", group: s.group, where: s.q, active: s.active !== false })),
  ];
  const failed = all.filter((s) => health[s.name] && !health[s.name].ok).length;
  const runs = state.runs || [];
  return (
    <>
      <h1>Sources</h1>
      <p className="sub">{all.length} sources ({cfg.feeds.length} feeds, {cfg.searches.length} searches). {failed > 0 ? <span className="bad">{failed} failed in the last run.</span> : "All worked in the last run."} Edit the list in <code>pipeline/config/sources.json</code>.</p>
      {state.pending?.length > 0 && <div className="banner">{state.pending.length} funding headlines are waiting for Gemini (no key yet, or the free limit was reached). They are sent on the next run.</div>}

      <h2>Recent runs</h2>
      {runs.length === 0 ? <div className="empty">No runs yet.</div> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Started</th><th>New items</th><th>Deals</th><th>News</th><th>Signals</th><th>Gemini calls</th><th>Notes</th></tr></thead>
          <tbody>{runs.slice(0, 10).map((r) => (
            <tr key={r.started}><td>{dmyTime(r.started)}</td><td>{r.items_new}</td><td>{r.deals_added}</td><td>{r.news_added}</td><td>{r.signals_added}</td>
              <td>{r.ai_calls}{r.model && <span className="muted"> ({r.model})</span>}</td><td className="muted">{(r.errors || []).join(" · ")}</td></tr>))}
          </tbody></table></div>
      )}

      <h2>Sources</h2>
      <div className="table-wrap"><table>
        <thead><tr><th>Source</th><th>Type</th><th>Goes to</th><th>Last run</th><th>Feed / search</th></tr></thead>
        <tbody>{all.map((s) => {
          const h = health[s.name];
          return (
            <tr key={s.name}>
              <td><b>{s.name}</b>{!s.active && <span className="tag">paused</span>}</td>
              <td>{s.kind}</td>
              <td><span className="tag">{s.group}</span></td>
              <td>{!h ? <span className="muted">not run</span> : h.ok ? <span className="ok">✓ {h.items} items</span> : <span className="bad" title={h.error}>✗ {h.error.slice(0, 50)}</span>}</td>
              <td className="muted" style={{ wordBreak: "break-all" }}>{s.where}</td>
            </tr>);
        })}</tbody>
      </table></div>
    </>
  );
}
