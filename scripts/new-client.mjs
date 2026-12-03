// Gives a project its own space and key on the media service.
//
//   npm run new-client -- <name>                        e.g. manan-store
//   npm run new-client -- <name> --vercel <project>     also saves the settings in that Vercel project
//
// The key goes to Cloudflare as the secret CLIENT_<NAME> and to .env.<name> here (git-ignored). It is
// never printed. Other projects' keys are not touched. Needs `npx wrangler login` once per computer.
import fs from "node:fs";
import { randomBytes, randomInt } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ORIGIN = "https://media-service.tuvshee894.workers.dev";
const [name, flag, project] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{2,40}$/.test(name || "") || (flag && (flag !== "--vercel" || !/^[a-z0-9-]+$/.test(project || "")))) {
  console.error("Usage: npm run new-client -- <name: small letters, digits, dashes> [--vercel <project>]");
  process.exit(1);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const file = `${root}.env.${name}`;
const run = (command, input) => spawnSync(command, { cwd: root, shell: true, input, encoding: "utf8" });
const read = () => Object.fromEntries(fs.readFileSync(file, "utf8").trim().split("\n").map((line) => line.trim().split("=")));
const secretName = `CLIENT_${name.toUpperCase().replaceAll("-", "_")}`;

if (!fs.existsSync(file)) {
  // A key made on another computer is not here; replacing it would cut that project off.
  const list = run("npx wrangler secret list");
  if (list.status !== 0) throw new Error("Could not list the service's secrets. Run: npx wrangler login");
  if (list.stdout.includes(`"${secretName}"`)) {
    console.error(`${name} already has a key, made on another computer. Copy .env.${name} from there, or use its settings in Vercel.`);
    process.exit(1);
  }
  const key = Array.from({ length: 15 }, () => randomInt(10)).join("");
  fs.writeFileSync(file, `MEDIA_ORIGIN=${ORIGIN}\nMEDIA_CLOUD=${name}\nMEDIA_API_KEY=${key}\nMEDIA_API_SECRET=${randomBytes(32).toString("hex")}\n`);
  const env = read();
  const put = run(`npx wrangler secret put ${secretName}`, JSON.stringify({ key: env.MEDIA_API_KEY, secret: env.MEDIA_API_SECRET }));
  if (put.status !== 0) {
    fs.rmSync(file);
    throw new Error("Cloudflare did not accept the key");
  }
  console.log(`Created "${name}" on ${ORIGIN}`);
} else console.log(`"${name}" already exists here`);
console.log(`Settings: ${file} (copy its four lines to the project's .env.local; never commit or paste them)`);

if (project) {
  for (const [key, value] of Object.entries(read())) {
    const added = run(`npx vercel env add ${key} production${key.includes("API") ? " --sensitive" : ""} --project ${project} --scope tuvshinsaihans-projects`, value);
    console.log(`Vercel ${project}: ${key} ${added.status === 0 ? "saved" : "NOT saved (already there, or not logged in)"}`);
  }
}
