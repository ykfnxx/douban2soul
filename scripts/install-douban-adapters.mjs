import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = join(homedir(), ".opencli", "clis", "douban");
const manifest = join(dir, ".douban2soul-files");
const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : {};
const digest = file => createHash("sha256").update(file).digest("hex");
const files = ["pages.js", "reader.js", "whoami.js", "marks.js", "subject.js", "subjects-batch.js"];
const desired = new Map(files.map(name => [
  name, readFileSync(new URL("../opencli-adapters/douban/" + name, import.meta.url)),
]));
const version = execFileSync("opencli", ["--version"], { encoding: "utf8" }).trim();
if (version !== "1.8.6") throw new Error("These adapters target openCLI 1.8.6. Found " + version);
for (const [name, bytes] of desired) {
  const target = join(dir, name);
  if (!existsSync(target)) continue;
  const actual = digest(readFileSync(target));
  if (actual !== digest(bytes) && actual !== previous[name]) throw new Error("Existing local edit at " + target);
}
mkdirSync(dir, { recursive: true });
for (const [name, bytes] of desired) {
  const target = join(dir, name);
  writeFileSync(target + ".tmp", bytes);
  renameSync(target + ".tmp", target);
}
writeFileSync(manifest, JSON.stringify(Object.fromEntries([...desired].map(([name, bytes]) => [name, digest(bytes)]))));
for (const [command, flag] of [["whoami", "signed-in Douban movie account"], ["marks", "--since-id"], ["subjects-batch", "--ids-file"], ["subject", "--type"]]) {
  const help = execFileSync("opencli", ["douban", command, "--help"], { encoding: "utf8" });
  if (!help.includes(flag)) throw new Error("openCLI failed to load " + command);
}
console.log("Verified Douban2Soul adapters for openCLI " + version);
