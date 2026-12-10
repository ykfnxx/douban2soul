import { useEffect, useState } from "react";
import type { RunVersion, RunComparison } from "@douban2soul/contracts";
import { fmt, label, request, stamp } from "./common";
export function History({ versions, base }: { versions: RunVersion[]; base: string }) {
  const [left, setLeft] = useState(versions[1]?.id ?? ""),
    [right, setRight] = useState(versions[0]?.id ?? "");
  const [diff, setDiff] = useState<RunComparison | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    setDiff(null);
    setError("");
    if (left && right && left !== right)
      request<RunComparison>(base + "/compare?before=" + left + "&after=" + right, "GET", undefined, ctrl.signal)
        .then(setDiff)
        .catch((e) => {
          if (!ctrl.signal.aborted) setError(e.message);
        });
    return () => ctrl.abort();
  }, [left, right, base]);
  const options = versions.map((v) => (
    <option key={v.id} value={v.id}>
      {stamp(v.created_at)} · {v.id.slice(0, 6)}
    </option>
  ));
  return (
    <section>
      <h2>历史对比</h2>
      {versions.length < 2 ? (
        <p>生成两份报告后可对比版本。</p>
      ) : (
        <>
          <div className="controls">
            <label>
              较早版本{" "}
              <select value={left} onChange={(e) => setLeft(e.target.value)}>
                {options}
              </select>
            </label>
            <label>
              比较版本{" "}
              <select value={right} onChange={(e) => setRight(e.target.value)}>
                {options}
              </select>
            </label>
          </div>
          {left === right && <p>请选两个不同版本。</p>}
          {diff && (
            <>
              <table>
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>较早版本</th>
                    <th>比较版本</th>
                    <th>变化</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.metrics.map((m) => (
                    <tr key={m.metric}>
                      <th>{label(m.metric)}</th>
                      <td>{fmt(m.before)}</td>
                      <td>{fmt(m.after)}</td>
                      <td>{fmt(m.before !== null && m.after !== null ? m.after - m.before : null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>洞察变化</h3>
              {diff.added_insights.map((x, i) => (
                <p key={"a" + i}>新增 · {x}</p>
              ))}
              {diff.removed_insights.map((x, i) => (
                <p key={"r" + i}>移除 · {x}</p>
              ))}
              {!diff.added_insights.length && !diff.removed_insights.length && <p>两版洞察文字相同。</p>}
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
