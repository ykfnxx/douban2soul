import type { CardFeedback } from "@douban2soul/contracts";
import { Distribution } from "./Stats";
import { fmt, label, type Detail } from "./common";

export function Report({
  detail,
  pending,
  title,
  open,
  vote,
}: {
  detail: Detail;
  pending: boolean;
  title: (id: string) => string;
  open: (id: string) => void;
  vote: (index: number, value: CardFeedback) => void;
}) {
  return (
    <div className="split">
      <Distribution stats={detail.run.stats} />
      <section>
        <h2>观影观察</h2>
        {detail.run.report.insights.map((c, i) => (
          <article key={i}>
            <small>
              {label(c.dimension)} · {label(c.verification)}
            </small>
            <h3>{c.text}</h3>
            <div className="links">
              {c.evidence_movie_ids.map((k) => (
                <button key={k} className="link" onClick={() => open(k)}>
                  {title(k)} ↗
                </button>
              ))}
            </div>
            {!!c.counterexample_ids.length && (
              <p>
                反例{" "}
                {c.counterexample_ids.map((k) => (
                  <button key={k} className="link" onClick={() => open(k)}>
                    {title(k)}
                  </button>
                ))}
              </p>
            )}
            {!!c.metrics.length && (
              <p className="muted">
                {c.metrics
                  .map((m) => {
                    const [section, dim, group] = m.path;
                    const name =
                      section === "groups"
                        ? label(dim) + " · " + label(group)
                        : section === "crew"
                          ? (detail.run.stats.crew[Number(dim)]?.name ?? label(section))
                          : label(section);
                    return name + " " + fmt(m.value);
                  })
                  .join(" · ")}
              </p>
            )}
            <div className="feedback">
              {(["accurate", "off", "mixed"] as CardFeedback[]).map((k) => (
                <button
                  key={k}
                  disabled={pending}
                  aria-pressed={detail.feedback[i] === k}
                  onClick={() => vote(i, k)}
                >
                  {label(k)}
                </button>
              ))}
            </div>
          </article>
        ))}
        {!!detail.run.report.recommendations.length && (
          <>
            <h2>未看推荐</h2>
            {detail.run.report.recommendations.map((r) => (
              <p key={r.movie_id}>
                <button className="link" onClick={() => open(r.movie_id)}>
                  {title(r.movie_id)}
                </button>{" "}
                · {r.reason}
              </p>
            ))}
          </>
        )}
      </section>
    </div>
  );
}
