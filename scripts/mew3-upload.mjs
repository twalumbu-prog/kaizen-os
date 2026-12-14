#!/usr/bin/env node
// Submits MEW3's daily documents to production from files on this Mac.
//
//   node scripts/mew3-upload.mjs plan    2026-12-12
//   node scripts/mew3-upload.mjs submit  2026-12-12 --register a.jpg --receipts b.heic c.jpg --deposits d.pdf [--append]
//   node scripts/mew3-upload.mjs release 2026-12-12     (after checking the figures: lets the day post to MoneyWise)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

const KINDS = { "--register": "guestRegister", "--receipts": "receipts", "--deposits": "deposits" };
const TYPES = { ".pdf": ["pdf", "application/pdf"], ".jpg": ["jpg", "image/jpeg"], ".jpeg": ["jpg", "image/jpeg"], ".png": ["png", "image/png"] };

const [command, date, ...rest] = process.argv.slice(2);
if (!["plan", "submit", "release"].includes(command) || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
  console.error("Usage: mew3-upload.mjs plan|submit|release YYYY-MM-DD [--register f…] [--receipts f…] [--deposits f…] [--append]");
  process.exit(1);
}

const convex = (fn, args) => {
  const out = execFileSync("npx", ["convex", "run", fn, JSON.stringify(args), "--prod"], { encoding: "utf8" }).trim();
  return out ? JSON.parse(out) : null;
};

/** iPhone photos arrive as HEIC, which neither the app nor the reader accepts. */
function prepare(path) {
  statSync(path);
  const ext = extname(path).toLowerCase();
  if (ext === ".heic" || ext === ".heif") {
    const out = join(mkdtempSync(join(tmpdir(), "mew3-")), `${basename(path, extname(path))}.jpg`);
    execFileSync("sips", ["-s", "format", "jpeg", path, "--out", out], { stdio: "ignore" });
    return { path: out, fileName: basename(out), type: TYPES[".jpg"] };
  }
  if (!TYPES[ext]) throw new Error(`${path}: only PDF, JPG, PNG or HEIC files can be submitted.`);
  return { path, fileName: basename(path), type: TYPES[ext] };
}

if (command === "plan") {
  console.log(JSON.stringify(convex("mew3Upload:plan", { date }), null, 2));
} else if (command === "release") {
  convex("mew3Upload:release", { date });
  console.log(`${date}: released for MoneyWise posting.`);
} else {
  const append = rest.includes("--append");
  const documents = {};
  let current = null;
  for (const arg of rest.filter((a) => a !== "--append")) {
    if (KINDS[arg]) current = documents[KINDS[arg]] ??= [];
    else if (current) current.push(arg);
    else throw new Error(`Say which document ${arg} is: --register, --receipts or --deposits.`);
  }
  // Every file is checked before anything is uploaded.
  const ready = Object.entries(documents).map(([kind, paths]) => [kind, paths.map(prepare)]);
  if (!ready.length) throw new Error("No files given.");
  const existing = convex("mew3Upload:plan", { date });
  for (const [kind] of ready) {
    const there = existing.find((x) => x.kind === kind).files;
    if (there.length && !append) throw new Error(`${kind} for ${date} already has: ${there.join(", ")}. Use --append to add to it.`);
  }

  for (const [kind, files] of ready) {
    const uploaded = [];
    for (const f of files) {
      const res = await fetch(convex("mew3Upload:uploadUrl", {}), { method: "POST", headers: { "Content-Type": f.type[1] }, body: readFileSync(f.path) });
      if (!res.ok) throw new Error(`Upload of ${f.fileName} failed (${res.status}).`);
      const { storageId } = await res.json();
      uploaded.push({ storageId, fileName: f.fileName, fileType: f.type[0] });
    }
    const out = convex("mew3Upload:submit", { date, kind, files: uploaded, ...(append ? { append } : {}) });
    console.log(`${out.report} ${date}: ${uploaded.length} file(s) submitted as ${out.filedAs}.`);
  }
  console.log(`MoneyWise posting for ${date} is held. Check the figures, then run: node scripts/mew3-upload.mjs release ${date}`);
}
