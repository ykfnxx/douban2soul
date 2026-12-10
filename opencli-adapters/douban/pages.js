// Managed by Douban2Soul.
export function inspectPage() {
  return {
    auth: ["sec.douban.com", "accounts.douban.com"].includes(location.hostname) ||
      /登录跳转|异常请求|安全验证|访问受限|禁止访问|Too Many Requests|403 Forbidden/i.test(document.title) ||
      !!document.querySelector("#captcha_image, form[action*='/passport/login']") ||
      /检测到有异常请求/.test(document.body?.innerText ?? ""),
    unavailable: /页面不存在|条目不存在|页面没有找到|404 Not Found/i.test(document.title),
    path: location.pathname, host: location.hostname,
  };
}

export function extractMarks(status) {
  const grid = document.querySelector(".grid-view, .list-view");
  if (!grid && !document.querySelector("#content .article .empty")) throw new Error("Unrecognized marks page");
  const items = [...(grid?.querySelectorAll(".item") ?? [])];
  return items.map(item => {
    const link = item.querySelector(".info a[href*='/subject/']");
    const href = link?.href ?? "";
    const movieId = href.match(/\/subject\/(\d+)/)?.[1];
    if (!movieId) throw new Error("Mark has no subject ID");
    const text = selector => item.querySelector(selector)?.textContent.trim() ?? "";
    const stars = item.querySelector("span[class*='rating']")?.className.match(/rating([1-5])-t/);
    return {
      movieId, title: (text(".info a em") || link.textContent).split("/")[0].trim(), url: href,
      year: text(".intro").match(/\d{4}/)?.[0] ?? "", myRating: stars ? Number(stars[1]) * 2 : null,
      myDate: text(".date"), myComment: text(".comment"), myStatus: status,
      myTags: text(".tags").replace(/^标签\s*[:：]\s*/, "").split(/\s+/).filter(Boolean),
    };
  });
}

export function extractMovie() {
  const info = document.querySelector("#info");
  const text = (node) => node?.textContent.replace(/\s+/g, " ").trim() || null;
  const title = text(document.querySelector('[property="v:itemreviewed"]'));
  if (!info || !title) throw new Error("Unrecognized movie page");
  const role = (label, selector) => {
    const heading = [...info.querySelectorAll(".pl")].find(node => text(node)?.replace(/[:：]$/, "") === label);
    const attrs = heading?.parentElement?.querySelector(".attrs");
    const links = attrs ? attrs.querySelectorAll("a") : info.querySelectorAll(selector);
    const credits = [];
    for (const link of links) {
      const name = text(link);
      if (!name || link.classList.contains("more-actor") || /^\s*javascript:/i.test(link.href)) continue;
      credits.push({
        person_id: link.href.match(/\/(?:celebrity|personage)\/(\d+)/)?.[1] ?? null,
        name, billing_order: credits.length + 1,
      });
    }
    return credits;
  };
  const block = info.innerText ?? info.textContent;
  const countries = block.match(/制片国家\/地区\s*[:：]\s*([^\n]+)/)?.[1].split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean) ?? [];
  const number = (selector, regex) => {
    const value = text(document.querySelector(selector))?.match(regex)?.[0];
    return value ? Number(value.replace(/,/g, "")) : null;
  };
  const list = selector => [...document.querySelectorAll(selector)].map(text).filter(Boolean);
  const fields = {
    title, year: number(".year", /\d{4}/), imdb_id: block.match(/\btt\d{5,}\b/i)?.[0] ?? null,
    countries, genres: list('[property="v:genre"]'), duration: number('[property="v:runtime"]', /\d+/),
    summary: text(document.querySelector("#link-report-intra .all, #link-report .all")) ??
      text(document.querySelector('[property="v:summary"]')),
    douban_rating: number('[property="v:average"]', /\d+(?:\.\d+)?/),
    rating_count: number('[property="v:votes"]', /[\d,]+/),
    hot_comments: list("#hot-comments .short, #comments-section .comment-item .short").slice(0, 5),
    awards: list(".mod .award, #awards .award"),
  };
  return { fields, credits: {
    director: role("导演", 'a[rel="v:directedBy"]'), writer: role("编剧", 'a[rel="v:writer"]'),
    cast: role("主演", 'a[rel="v:starring"]'),
  } };
}

export function markBoundary(marks, sinceId, sinceDate) {
  return marks.findIndex(mark => mark.movieId === sinceId || (sinceDate && mark.myDate && mark.myDate < sinceDate));
}

export function extractSelfIdentity() {
  const account = document.querySelector(".nav-user-account");
  if (!account?.querySelector('a[href*="/accounts/logout"]')) return null;
  const path = document.querySelector('#content a[href$="/collect"]')?.getAttribute("href");
  const user_id = path?.match(/\/people\/([^/?#]+)\/collect$/)?.[1];
  if (!user_id) throw new Error("Signed-in movie homepage has no collection link");
  return { logged_in: true, site: "douban", user_id, name: account.querySelector(".bn-more")?.textContent.trim() ?? "" };
}
