import { useState } from "react";
import type { StatsSnapshot } from "@douban2soul/contracts";
import { fmt, label } from "./common";

type Props = { stats: StatsSnapshot; open: (id: string) => void; title: (id: string) => string };
export function Distribution({ stats }: { stats: StatsSnapshot }) {
  return (
    <section>
      <h2>评分分布</h2>
      <div className="bars">
        {[10, 8, 6, 4, 2].map((n) => {
          const count = stats.rating_distribution[n] ?? 0;
          return (
            <div className="rating" key={n}>
              <span>{n / 2} 星</span>
              <i>
                <b style={{ width: (stats.rated ? (count / stats.rated) * 100 : 0) + "%" }} />
              </i>
              <span>{fmt(count)} 部</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
export function Coordinates({ stats, open }: Props) {
  const dims = [
    "genre",
    "region",
    "country",
    "decade",
    "duration",
    "production",
    "narrative",
    "tone",
    "expression",
    "pacing",
    "ending",
  ];
  const [dim, setDim] = useState("genre");
  const bins = Object.entries(stats.groups[dim] ?? {})
    .filter(([, b]) => b.n >= 10)
    .sort((a, b) => b[1].shrunk_lift - a[1].shrunk_lift);
  const max = Math.max(0.01, ...bins.map(([, g]) => Math.abs(g.shrunk_lift)));
  const [genre, setGenre] = useState("");
  const contrast = stats.contrasts.find((c) => c.genre === genre) ?? stats.contrasts[0];
  return (
    <div className="split">
      <section>
        <h2>审美坐标</h2>
        <label>
          维度{" "}
          <select value={dim} onChange={(e) => setDim(e.target.value)}>
            {dims.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">校正后偏好分 · 至少 10 部</p>
        {bins.length === 0 && <p>该维度样本不足。</p>}
        {bins.map(([key, g]) => (
          <div className="lift" key={key}>
            <span>
              {label(key)}
              <small>{g.n} 部</small>
            </span>
            <i>
              <b
                className={g.shrunk_lift < 0 ? "negative" : "positive"}
                style={{ width: (Math.abs(g.shrunk_lift) / max) * 50 + "%" }}
              />
            </i>
            <strong>
              {g.shrunk_lift > 0 ? "+" : ""}
              {fmt(g.shrunk_lift)}
            </strong>
          </div>
        ))}
      </section>
      <section>
        <h2>同类片评分对照</h2>
        {contrast ? (
          <>
            <select aria-label="对照类型" value={contrast.genre} onChange={(e) => setGenre(e.target.value)}>
              {stats.contrasts.map((c) => (
                <option key={c.genre}>{c.genre}</option>
              ))}
            </select>
            {(["high", "low"] as const).map((side) => (
              <div key={side}>
                <h3>{side === "high" ? "10 分" : "2–4 分"}</h3>
                {contrast[side].films.map((f) => (
                  <details key={f.movie_id}>
                    <summary>
                      {f.title ?? f.movie_id} · {f.rating} 分
                    </summary>
                    <blockquote>{f.comment}</blockquote>
                    <button onClick={() => open(f.movie_id)}>影片依据</button>
                  </details>
                ))}
              </div>
            ))}
          </>
        ) : (
          <p>暂无带原评的同类型高低分样本。</p>
        )}
      </section>
    </div>
  );
}
export function Crew({ stats, open, title }: Props) {
  const [track, setTrack] = useState("director"),
    [limit, setLimit] = useState(20);
  const people = stats.crew.filter((p) => p.track === track);
  return (
    <section>
      <h2>演职员偏好</h2>
      <div className="toggles">
        {["director", "writer", "writer_director", "lead", "voice"].map((k) => (
          <button
            key={k}
            aria-pressed={k === track}
            onClick={() => {
              setTrack(k);
              setLimit(20);
            }}
          >
            {label(k)}
          </button>
        ))}
      </div>
      {!people.length && <p>该轨暂无可比较的演职员记录。</p>}
      {people.slice(0, limit).map((p) => (
        <details key={p.person_id ?? p.name} className="member">
          <summary>
            <strong>{p.name}</strong>
            <span>
              {p.classification ? label(p.classification) : "样本待积累"} · {p.n} 部 · {fmt(p.shrunk_lift)} 分
            </span>
          </summary>
          <p>
            评分标准差 {fmt(p.rating_sd)} · 已知独立项目 {p.known_projects} 个
          </p>
          <p>
            系列集中度{" "}
            {p.series[0] ? p.series[0].label + " · " + fmt(p.series[0].share * 100) + "%" : "暂无已知系列"}
            ，项目未归类 {p.unclassified_projects} 部。
          </p>
          {!!p.profile_concentration.length && (
            <p>
              影片属性集中度{" "}
              {p.profile_concentration
                .map((t) => label(t.dimension) + " · " + label(t.value) + " " + fmt(t.share * 100) + "%")
                .join("，")}
            </p>
          )}
          <p>
            评分反例{" "}
            {p.counterexamples.length
              ? p.counterexamples.map((c) => (
                  <button key={c.movie_id} className="link" onClick={() => open(c.movie_id)}>
                    {c.title ?? c.movie_id} · {c.rating} 分
                  </button>
                ))
              : "暂无"}
          </p>
          <div className="links">
            {p.movie_ids.map((id) => (
              <button key={id} className="link" onClick={() => open(id)}>
                {title(id)}
              </button>
            ))}
          </div>
        </details>
      ))}
      {people.length > limit && <button onClick={() => setLimit(limit + 20)}>再看 20 位</button>}
    </section>
  );
}
