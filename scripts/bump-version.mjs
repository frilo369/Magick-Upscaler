import fs from "node:fs";
import path from "node:path";

const ver = process.argv[2];
if (!ver || !/^\d+\.\d+\.\d+$/.test(ver)) {
  console.error("Usage: node scripts/bump-version.mjs X.Y.Z");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");

// 1. package.json
const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = ver;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

// 2. src-tauri/tauri.conf.json
const confPath = path.join(root, "src-tauri", "tauri.conf.json");
const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
conf.version = ver;
fs.writeFileSync(confPath, JSON.stringify(conf, null, 2) + "\n");

// 3. src-tauri/Cargo.toml
const cargoPath = path.join(root, "src-tauri", "Cargo.toml");
let cargo = fs.readFileSync(cargoPath, "utf8");
cargo = cargo.replace(/^version = "[^"]+"/m, `version = "${ver}"`);
fs.writeFileSync(cargoPath, cargo);

console.log(`Bumped version to ${ver}`);
