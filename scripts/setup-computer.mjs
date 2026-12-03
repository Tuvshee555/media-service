// Adds (or refreshes) the media-service rule in this computer's global Claude memory, ~/.claude/CLAUDE.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const rule = fs.readFileSync(new URL("../claude-rule.md", import.meta.url), "utf8").replaceAll("\r\n", "\n").trim();
const title = rule.split("\n")[0];
const file = path.join(os.homedir(), ".claude", "CLAUDE.md");
fs.mkdirSync(path.dirname(file), { recursive: true });
const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") : "";
const start = old.indexOf(title);
// This section only: up to the next top-level heading. Everything else in the file stays.
const next = start < 0 ? -1 : old.indexOf("\n# ", start + title.length);
const kept = start < 0 ? old.trimEnd() : (old.slice(0, start) + (next < 0 ? "" : old.slice(next + 1))).trimEnd();
fs.writeFileSync(file, `${kept ? `${kept}\n\n` : ""}${rule}\n`);
console.log(`Claude on this computer now knows the media service (${file})`);
console.log("To add projects from here, log in once: npx wrangler login --device --browser=false");
