import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { extractMarks, extractMovie, extractSelfIdentity, inspectPage, markBoundary } from "../douban/pages.js";

function evaluate(fn, html, args = [], href = "https://movie.douban.com/subject/1/") {
  const { document } = parseHTML("<html><head></head><body>" + html + "</body></html>");
  return JSON.parse(JSON.stringify(vm.runInNewContext("(" + fn.toString() + ")(...args)", {
    document, args, location: new URL(href),
  })));
}
test("extracts complete movie facts and linked credits from one loaded DOM", () => {
  const html = '<h1><span property="v:itemreviewed">Test</span><span class="year">(2020)</span></h1>' +
    '<div id="info"><span><span class="pl">编剧</span>: <span class="attrs">' +
    '<a href="/celebrity/42/">Writer</a></span></span><br>' +
    '<span><span class="pl">主演</span>: <span class="attrs"><a href="/personage/43/">One</a> / ' +
    '<a href="/celebrity/44/">Two</a></span></span><br>IMDb: tt1234567<br></div>' +
    '<div id="link-report-intra"><span property="v:summary">Short</span><span class="all">' + 'Full '.repeat(100) +
    '</span></div><div id="hot-comments">' + '<span class="short">Review</span>'.repeat(7) + '</div>';
  const { fields, credits } = evaluate(extractMovie, html);
  assert.equal(credits.writer[0].person_id, "42");
  assert.deepEqual(credits.cast.map(c => [c.person_id, c.billing_order]), [["43",1],["44",2]]);
  assert.equal(fields.summary.length, 499);
  assert.equal(fields.imdb_id, "tt1234567");
  assert.equal(fields.hot_comments.length, 5);
  assert.deepEqual(fields.awards, []);
  assert.equal(fields.duration, null);
  assert.throws(() => evaluate(extractMovie, "<h1>Not found</h1>"), /Unrecognized/);
});
test("ignores cast controls and blank names before assigning billing order", () => {
  const html = `<h1 property="v:itemreviewed">Example</h1>
    <div id="info"><span><span class="pl">主演</span>: <span class="attrs">
      <a href="/celebrity/42/">First</a>
      <a class="more-actor" href="#cast">更多...</a>
      <a href="javascript:;">展开</a>
      <a href="/celebrity/43/">  </a>
      <a href="/personage/44/">Second</a>
      <a href="javascript:;" class="more-actor">更多...</a>
    </span></span></div>`;
  assert.deepEqual(evaluate(extractMovie, html).credits.cast, [
    { person_id: "42", name: "First", billing_order: 1 },
    { person_id: "44", name: "Second", billing_order: 2 },
  ]);
});

test("reads tags and stops at an ID or an older day without dropping marks on the same day", () => {
  const [mark] = evaluate(extractMarks, '<div class="grid-view"><div class="item"><div class="info">' +
    '<a href="https://movie.douban.com/subject/123/"><em>Example</em></a><span class="rating4-t"></span>' +
    '<span class="date">2026-01-01</span><span class="tags">标签: 喜剧 家庭</span></div></div></div>', ["collect"]);
  assert.deepEqual([mark.movieId, mark.myRating, mark.myTags], ["123", 8, ["喜剧","家庭"]]);
  const rows = [mark, { ...mark, movieId: "122", myDate: "2025-12-31" }];
  assert.equal(markBoundary(rows, "122"), 1);
  assert.equal(markBoundary(rows, null, mark.myDate), 1);
  assert.equal(markBoundary(rows, "999"), -1);
  assert.equal(evaluate(inspectPage, "", [], "https://sec.douban.com/").auth, true);
  assert.throws(() => evaluate(extractMarks, "<p>Loading</p>", ["collect"]), /Unrecognized/);
});

test("identifies the signed-in account from its movie collection link", () => {
  const profile = '<div id="content"><a href="/people/example/collect">看过</a></div>';
  const account = '<div class="nav-user-account"><a class="bn-more" href="/passport/setting/">我的账号</a>' +
    '<a href="/accounts/logout">退出</a></div>';
  assert.equal(evaluate(extractSelfIdentity, account + profile).user_id, "example");
  assert.equal(evaluate(extractSelfIdentity, profile), null);
  assert.throws(() => evaluate(extractSelfIdentity, account), /no collection link/);
});
