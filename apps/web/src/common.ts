import type { AnalysisRun, CardFeedback, MovieEssenceProfile } from "@douban2soul/contracts";

export type Labels = Pick<
  MovieEssenceProfile,
  "production" | "narrative" | "tone" | "expression" | "pacing" | "ending"
>;
export type Detail = {
  run: AnalysisRun;
  feedback: Record<string, CardFeedback>;
  corrections: Record<string, Partial<Labels>>;
};
export const words: Record<string, string> = {
  taste: "审美偏好",
  crew: "演职员",
  scoring: "评分习惯",
  expression: "表达",
  viewing_needs: "观影需求",
  values: "价值判断",
  personality: "观影性格",
  genre: "类型",
  country: "国家 / 地区",
  region: "地域",
  decade: "年代",
  duration: "片长",
  production: "制作定位",
  narrative: "叙事",
  tone: "基调",
  pacing: "节奏",
  ending: "结局",
  director: "导演",
  writer: "独立编剧",
  writer_director: "编导合一",
  lead: "真人主演",
  voice: "动画配音",
  consistent_favorite: "稳定偏好",
  divided: "评价分化",
  high_exposure: "高频低分",
  confounded: "归因待辨",
  accurate: "准",
  off: "偏了",
  neutral: "一般",
  supported: "证据支持",
  weak: "证据偏弱",
  simulated: "模拟核验",
  watched: "已看",
  rated: "已评分",
  comparable: "可比较",
  global_gap: "平均评分差",
  pearson_r: "评分相关性",
  profile_n: "已分类影片",
  arthouse: "艺术电影",
  auteur_blockbuster: "作者大片",
  genre_film: "类型电影",
  franchise_sequel: "系列续作",
  independent_cult: "独立 / 邪典",
  linear_plot: "线性叙事",
  nonlinear_puzzle: "非线性谜局",
  character_study: "人物研究",
  poetic: "诗意叙事",
  experimental: "实验叙事",
  epic: "史诗",
  restrained_realism: "克制现实主义",
  dark_satire: "黑色讽刺",
  warm: "温暖",
  suspenseful: "悬疑",
  light_entertainment: "轻松娱乐",
  slow: "舒缓",
  steady: "平稳",
  brisk: "明快",
  high: "高",
  medium: "中",
  low: "低",
  restrained: "克制",
  explicit: "直接",
  didactic: "说教",
  uplifting: "振奋",
  bittersweet: "苦乐参半",
  open: "开放",
  tragic: "悲剧",
  unclear: "未判定",
  family: "家庭",
  identity: "身份",
  moral_conflict: "道德冲突",
  history_and_institutions: "历史与制度",
  exploration: "探索",
  ordinary_dignity: "平凡尊严",
  love: "爱情",
  survival: "生存",
  other: "其他",
  up_to_90: "90 分钟以内",
  "91_to_120": "91–120 分钟",
  "121_to_150": "121–150 分钟",
  over_150: "超过 150 分钟",
  done: "已完成",
  queued: "排队中",
  running: "进行中",
  interrupted: "已中断",
  failed: "失败",
  partial: "部分完成",
  needs_auth: "请在连接 openCLI 的 Chrome 中登录豆瓣，再重试。",
  import_records: "导入观影记录",
  import_catalog: "导入片库",
  prepare: "准备报告",
  classify: "标注影片与短评",
  recommend: "筛选推荐",
  synthesize: "生成报告",
  verify: "核验洞察",
  sync: "增量同步",
  backfill: "回填影片",
  marks: "读取观影记录",
  preflight: "检查豆瓣登录",
  greater_china: "大中华区",
  east_asia: "东亚",
  southeast_asia: "东南亚",
  south_asia: "南亚",
  north_america: "北美",
  western_europe: "西欧",
  northern_europe: "北欧",
  eastern_europe: "东欧",
  oceania: "大洋洲",
  latin_america: "拉丁美洲",
  middle_east: "中东",
  africa: "非洲",
  skewness: "评分偏度",
  bimodality: "评分双峰系数",
  empty_dataset: "请先导入观影记录。",
  invalid_input: "文件格式有误，请检查导入内容。",
  sync_unavailable: "同步组件尚未接入。",
};
export function label(key: string): string {
  if (key.startsWith("theme:")) return "主题 · " + label(key.slice(6));
  if (key.startsWith("density:")) return "信息密度 · " + label(key.slice(8));
  return words[key] ?? key;
}
export const fmt = (n: number | null) =>
  n === null ? "—" : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 }).format(n);
export const stamp = (t: string) => new Date(t).toLocaleString("zh-CN", { hour12: false });
export async function request<T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(label(result.error || "HTTP " + response.status));
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
