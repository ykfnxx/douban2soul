import { useEffect, useRef, useState } from "react";
import { Essence } from "@douban2soul/contracts";
import { label, request, type Detail, type Labels } from "./common";

export function Film({
  id,
  detail,
  base,
  close,
  saved,
}: {
  id: string;
  detail: Detail;
  base: string;
  close: () => void;
  saved: (p: Partial<Labels>) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const p = detail.run.movie_profiles.find((p) => p.movie_id === id),
    source = detail.run.source_films?.find((f) => f.movie_id === id);
  const existing = detail.corrections[id];
  const initial = p ? { ...p, ...existing } : null;
  const [edit, setEdit] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const select = (name: string, title: string, value: string, opts: readonly string[]) => (
    <label>
      {title}
      <select aria-label={title} name={name} defaultValue={value}>
        {opts.map((k) => (
          <option key={k} value={k}>
            {label(k)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <dialog ref={ref} onCancel={close} aria-labelledby="film-title">
      <div className="dialogHead">
        <h2 id="film-title">{source?.title ?? "豆瓣 " + id}</h2>
        <button onClick={close} aria-label="关闭">
          关闭
        </button>
      </div>
      <p>
        <a href={"https://movie.douban.com/subject/" + id + "/"} target="_blank" rel="noreferrer">
          豆瓣条目 ↗
        </a>
        {source?.rating != null && "　我的评分 " + source.rating + " / 10"}
      </p>
      <h3>我的原评</h3>
      {source?.comment && <blockquote>{source.comment}</blockquote>}
      {source?.long_review && <blockquote>{source.long_review}</blockquote>}
      {!source?.comment && !source?.long_review && (
        <p>{detail.run.source_films ? "没有原评。" : "此历史版本未保存原评快照。"}</p>
      )}
      <h3>影片分类依据</h3>
      {p && initial ? (
        <>
          <dl className="facts">
            {[
              ["制作定位", label(p.production)],
              ["叙事", label(p.narrative)],
              ["基调", label(p.tone)],
              ["表达", [label(p.expression.restraint), ...p.expression.themes.map(label)].join(" · ")],
              ["节奏", label(p.pacing.tempo) + " · " + label(p.pacing.information_density) + "信息密度"],
              ["结局", label(p.ending)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          {!!p.corrected_fields?.length && <p>本版已采用纠偏：{p.corrected_fields.map(label).join("、")}</p>}
          <details>
            <summary>查看原始依据（{p.evidence.length}）</summary>
            {p.evidence.map((e) => (
              <p className="evidence" key={e}>
                {e}
              </p>
            ))}
          </details>
          {existing && <p className="muted">已保存的纠偏会用于再次生成报告。</p>}
          {!edit ? (
            <button onClick={() => setEdit(true)}>纠正分类</button>
          ) : (
            <form
              className="editor"
              onSubmit={async (e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const v = (k: string) => String(data.get(k));
                const fields = Essence.parse({
                  production: v("production"),
                  narrative: v("narrative"),
                  tone: v("tone"),
                  ending: v("ending"),
                  expression: {
                    restraint: v("restraint"),
                    themes: v("themes")
                      .split(/[,，、]/)
                      .map((t) => t.trim())
                      .filter(Boolean),
                  },
                  pacing: { tempo: v("tempo"), information_density: v("density") },
                });
                const patch = Object.fromEntries(
                  Essence.keyof()
                    .options.filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(initial[k]))
                    .map((k) => [k, fields[k]]),
                );
                if (!Object.keys(patch).length) {
                  setEdit(false);
                  return;
                }
                setBusy(true);
                setError("");
                try {
                  await request(base + "/runs/" + detail.run.id + "/films/" + id, "PATCH", patch);
                  saved(patch);
                  setEdit(false);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {select("production", "制作定位", initial.production, Essence.shape.production.options)}
              {select("narrative", "叙事", initial.narrative, Essence.shape.narrative.options)}
              {select("tone", "基调", initial.tone, Essence.shape.tone.options)}
              {select(
                "restraint",
                "表达",
                initial.expression.restraint,
                Essence.shape.expression.shape.restraint.options,
              )}
              <label>
                主题（逗号分隔）
                <input name="themes" defaultValue={initial.expression.themes.join(", ")} />
              </label>
              {select("tempo", "节奏", initial.pacing.tempo, Essence.shape.pacing.shape.tempo.options)}
              {select(
                "density",
                "信息密度",
                initial.pacing.information_density,
                Essence.shape.pacing.shape.information_density.options,
              )}
              {select("ending", "结局", initial.ending, Essence.shape.ending.options)}
              <button disabled={busy}>保存纠偏</button>
              <button type="button" onClick={() => setEdit(false)}>
                取消
              </button>
            </form>
          )}
        </>
      ) : (
        <p>此版本缺少可核验的影片分类。</p>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
