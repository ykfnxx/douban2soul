import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { z } from "zod";
import { BatchEvent, MarkPage, NeedsAuth, type Status, type SyncSource } from "./sync-types.js";

const exec = promisify(execFile);
const browser = ["--window", "background", "--site-session", "persistent", "--keep-tab", "true"];
const identity = z.object({ logged_in: z.boolean() });

export class OpencliSource implements SyncSource {
  constructor(private readonly profile: string) {}

  private async output(args: string[]): Promise<string> {
    try {
      const { stdout } = await exec("opencli", ["--profile", this.profile, ...args], { timeout: 120_000 });
      return stdout;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException & { code?: string | number }).code;
      if (Number(code) === 77) throw new NeedsAuth("Douban session required");
      throw new Error("openCLI " + args.slice(0, 2).join(" ") + " failed (" + code + ")");
    }
  }

  async preflight(): Promise<void> {
    await this.output(["doctor"]);
    const result = JSON.parse(await this.output(["douban", "whoami", ...browser, "-f", "json"]));
    const row = identity.parse(Array.isArray(result) ? result[0] : result);
    if (!row.logged_in) throw new NeedsAuth("Douban session required");
  }

  async marks(uid: string, status: Status, offset: number, sinceId: string | null) {
    const args = ["douban", "marks", "--uid", uid, "--status", status, "--start-offset", String(offset),
      "--page-only", "true", ...browser, "-f", "json"];
    if (sinceId) args.push("--since-id", sinceId);
    return MarkPage.parse(JSON.parse(await this.output(args)));
  }

  async *subjects(ids: string[]): AsyncIterable<BatchEvent> {
    const dir = await mkdtemp(join(tmpdir(), "d2s-subjects-"));
    try {
      const file = join(dir, "ids");
      await writeFile(file, ids.join("\n"), { mode: 0o600 });
      const child = spawn("opencli", ["--profile", this.profile, "douban", "subjects-batch", "--ids-file", file,
        "--timeout", "180", ...browser], { stdio: ["ignore", "pipe", "pipe"] });
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      // Attach the error handler before reading stdout (spawn can fail before the first line).
      const outcome = closed.then(code => ({ code }), (error: Error) => ({ error }));
      child.stderr.resume();
      try {
        for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
          if (line.trim()) yield BatchEvent.parse(JSON.parse(line));
        }
        const result = await outcome;
        if ("error" in result) throw result.error;
        if (result.code === 77) throw new NeedsAuth("Douban session required");
        if (result.code !== 0) throw new Error("openCLI batch failed (" + result.code + ")");
      } finally {
        if (child.exitCode === null && !child.signalCode) child.kill();
        await outcome;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
