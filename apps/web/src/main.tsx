import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CardFeedback, ConsoleJob, ConsoleStatus, RunVersion } from "@douban2soul/contracts";
import { fmt, label, request, stamp, type Detail } from "./common";
import { Coordinates, Crew } from "./Stats";
import { Report } from "./Report";
import { Film } from "./Film";
import { History } from "./History";
import "./style.css";

const tabs = ["观影报告", "审美坐标", "演职员", "历史对比", "数据同步"] as const;
const active = (j: ConsoleJob) => j.state === "queued" || j.state === "running";
function Console({ uid }: { uid: string }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(uid ? "观影报告" : "数据同步");
  const [status, setStatus] = useState<ConsoleStatus | null>(null),
    [versions, setVersions] = useState<RunVersion[]>([]);
  const [id, setId] = useState(""),
    [detail, setDetail] = useState<Detail | null>(null),
    [film, setFilm] = useState("");
  const [jobs, setJobs] = useState<ConsoleJob[]>([]),
    [refresh, setRefresh] = useState(0),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const base = "/api/profiling/" + encodeURIComponent(uid),
    ing = "/api/ingestion/" + encodeURIComponent(uid);
  const selectNext = useRef(false);
  useEffect(() => {
    if (!uid) return;
    const ctrl = new AbortController();
    Promise.all([
      request<ConsoleStatus>(ing + "/status", "GET", undefined, ctrl.signal),
      request<RunVersion[]>(base + "/runs", "GET", undefined, ctrl.signal),
    ])
      .then(([st, vs]) => {
        setStatus(st);
        setJobs(st.jobs);
        setVersions(vs);
        if (selectNext.current) {
          setId(vs[0]?.id ?? "");
          selectNext.current = false;
        } else setId((prev) => (vs.some((v) => v.id === prev) ? prev : (vs[0]?.id ?? "")));
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    return () => ctrl.abort();
  }, [base, ing, uid, refresh]);
  const openJobs = jobs
    .filter(active)
    .map((j) => j.job_id)
    .sort()
    .join(",");
  useEffect(() => {
    const streams = openJobs
      ? openJobs.split(",").map((key) => {
          const source = new EventSource("/api/jobs/" + key + "/events");
          source.addEventListener("progress", (e) => {
            const job = JSON.parse((e as MessageEvent).data) as ConsoleJob;
            setJobs((prev) => [job, ...prev.filter((j) => j.job_id !== key)]);
            if (!active(job)) {
              source.close();
              if (job.domain === "profiling" && job.state === "done") selectNext.current = true;
              setRefresh((i) => i + 1);
            }
          });
          return source;
        })
      : [];
    return () => streams.forEach((s) => s.close());
  }, [openJobs]);
  useEffect(() => {
    setDetail(null);
    setFilm("");
    if (!id) return;
    const ctrl = new AbortController();
    request<Detail>(base + "/runs/" + id, "GET", undefined, ctrl.signal)
      .then(setDetail)
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    return () => ctrl.abort();
  }, [id, base]);
  async function start(path: string, data: unknown) {
    setPending(true);
    setError("");
    try {
      const job = await request<ConsoleJob>(path, "POST", data);
      setJobs((prev) => [job, ...prev.filter((j) => j.job_id !== job.job_id)]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function upload(file: File | undefined, kind: string) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      await start(ing + "/import/" + kind, data);
    } catch {
      setError("文件不是有效的 JSON。");
    }
  }
  async function vote(index: number, value: CardFeedback) {
    setPending(true);
    setError("");
    try {
      await request(base + "/runs/" + id + "/cards/" + index, "PUT", { value });
      setDetail((d) => (d?.run.id === id ? { ...d, feedback: { ...d.feedback, [index]: value } } : d));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const run = detail?.run,
    stats = run?.stats;
  const sources = useMemo(() => new Map(run?.source_films?.map((f) => [f.movie_id, f.title])), [run]);
  const title = (id: string) => sources.get(id) ?? "豆瓣 " + id;
  const working = jobs.some((j) => active(j) && j.domain === "profiling");
  const jobRow = (j: ConsoleJob) => (
    <div className="job" key={j.job_id}>
      <span>
        {label(j.stage)} · {label(j.state)}
      </span>
      {j.total !== null && (
        <>
          <progress value={j.completed} max={j.total || 1} />
          <small>
            {j.completed} / {j.total}
          </small>
        </>
      )}
      {(j.state === "failed" || j.state === "partial") && <small>{j.detail}</small>}
    </div>
  );
  const state = jobs.find(active) ?? (["needs_auth", "failed"].includes(jobs[0]?.state) ? jobs[0] : undefined);
  function changeVersion(value: string) {
    setDetail(null);
    setId(value);
  }
  return (
    <main>
      <header className="title">
        <h1>{tab}</h1>
        <button
          className="primary"
          disabled={!uid || !status?.coverage.records || working || pending}
          onClick={() => start(base + "/runs", {})}
        >
          {working ? "正在生成" : "生成观影报告"}
        </button>
      </header>
      <div className="meta">
        <span>
          {uid || "未选择账号"}
          {status && " · " + ((run?.mode ?? status.mode) === "mock" ? "离线模拟" : "真实模型")}
        </span>
        {versions.length > 0 && (
          <label>
            报告版本{" "}
            <select aria-label="报告版本" value={id} onChange={(e) => changeVersion(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {stamp(v.created_at)} · {v.id.slice(0, 6)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <nav aria-label="工作区">
        {tabs.map((t) => (
          <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="alert">
          {error} <button onClick={() => setError("")}>关闭</button>
        </p>
      )}
      {state && tab !== "数据同步" && <div aria-live="polite">{jobRow(state)}</div>}
      {tab === "数据同步" ? (
        <div className="split">
          <section>
            <h2>观影资料</h2>
            {!uid ? (
              <p>输入豆瓣 ID 后即可导入片单。</p>
            ) : (
              <>
                <dl className="coverage">
                  {[
                    ["观影记录", status?.coverage.records],
                    ["已有片库资料", status?.coverage.catalogued],
                    ["已完整回填", status?.coverage.complete],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{fmt(typeof v === "number" ? v : null)} 部</dd>
                    </div>
                  ))}
                </dl>
                <div className="controls">
                  {[
                    ["records", "导入观影 JSON"],
                    ["catalog", "导入片库 JSON"],
                  ].map(([k, v]) => (
                    <label className="file" key={k}>
                      {v}
                      <input
                        type="file"
                        accept=".json,application/json"
                        aria-label={v}
                        disabled={pending}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          void upload(f, k);
                        }}
                      />
                    </label>
                  ))}
                </div>
                <h3>豆瓣同步</h3>
                <div className="controls">
                  {["sync", "backfill"].map((a) => (
                    <button
                      key={a}
                      disabled={!status?.sync_available || pending}
                      onClick={() => start(ing + "/" + a, {})}
                    >
                      {label(a)}
                    </button>
                  ))}
                </div>
                {status && !status.sync_available && <p className="muted">本机尚未接入豆瓣同步组件。</p>}
              </>
            )}
          </section>
          <section>
            <h2>任务进度</h2>
            <div aria-live="polite">{jobs.length ? jobs.map(jobRow) : <p>暂无任务。</p>}</div>
          </section>
        </div>
      ) : tab === "历史对比" ? (
        <History key={versions.map((v) => v.id).join(",")} versions={versions} base={base} />
      ) : !stats || !run || !detail ? (
        <section>
          <h2>{id ? "正在读取报告" : "暂无观影报告"}</h2>
          {!id && <button onClick={() => setTab("数据同步")}>管理观影资料</button>}
        </section>
      ) : (
        <>
          <div className="totals">
            {(["watched", "rated", "comparable"] as const).map((k) => (
              <div key={k}>
                <span>{label(k)}</span>
                <strong>
                  {fmt(stats[k])}
                  <small> 部</small>
                </strong>
              </div>
            ))}
          </div>
          {tab === "审美坐标" ? (
            <Coordinates stats={stats} open={setFilm} title={title} />
          ) : tab === "演职员" ? (
            <Crew stats={stats} open={setFilm} title={title} />
          ) : (
            <Report detail={detail} pending={pending} title={title} open={setFilm} vote={vote} />
          )}
        </>
      )}
      {film && detail && (
        <Film
          key={film}
          id={film}
          detail={detail}
          base={base}
          close={() => setFilm("")}
          saved={(patch) =>
            setDetail(
              (d) =>
                d && { ...d, corrections: { ...d.corrections, [film]: { ...d.corrections[film], ...patch } } },
            )
          }
        />
      )}
    </main>
  );
}
function App() {
  const [uid, setUid] = useState(() => localStorage.getItem("douban-user") ?? ""),
    [input, setInput] = useState(uid);
  return (
    <div className="page">
      <div className="mast">
        <span className="brand">
          <i aria-hidden="true">✥</i> Douban2Soul
        </span>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const v = input.trim();
            if (v) {
              setUid(v);
              localStorage.setItem("douban-user", v);
            }
          }}
        >
          <label>
            豆瓣账号{" "}
            <input
              required
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="豆瓣 ID"
              maxLength={100}
            />
          </label>
          <button type="submit">打开</button>
        </form>
      </div>
      <Console key={uid} uid={uid} />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
