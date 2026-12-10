// Managed by Douban2Soul.
import { AuthRequiredError } from "@jackwener/opencli/errors";
import { cli, Strategy } from "@jackwener/opencli/registry";
import { extractSelfIdentity, inspectPage } from "./pages.js";

cli({
  site: "douban", name: "whoami", access: "read", description: "Show the signed-in Douban movie account",
  domain: "movie.douban.com", strategy: Strategy.COOKIE, navigateBefore: false, siteSession: "persistent",
  args: [], columns: ["logged_in", "site", "user_id", "name"],
  func: async page => {
    await page.goto("https://movie.douban.com/mine", { waitUntil: "load", settleMs: 1200 });
    const state = await page.evaluate("(" + inspectPage.toString() + ")()");
    if (state.auth || state.host !== "movie.douban.com") throw new AuthRequiredError("douban.com");
    const identity = await page.evaluate("(" + extractSelfIdentity.toString() + ")()");
    if (!identity) throw new AuthRequiredError("douban.com");
    return identity;
  },
});
