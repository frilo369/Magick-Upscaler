const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const steps = [
  { name: "TypeScript typecheck", cmd: "corepack pnpm typecheck", cwd: ROOT },
  { name: "Rust clippy lints (-D warnings)", cmd: "cargo clippy --all-targets -- -D warnings", cwd: path.join(ROOT, "src-tauri") },
  { name: "Rust unit tests", cmd: "cargo test --lib", cwd: path.join(ROOT, "src-tauri") },
  { name: "Production frontend build", cmd: "corepack pnpm build", cwd: ROOT },
  { name: "Production UI smoke check", cmd: "node scripts/test-ui.cjs", cwd: ROOT },
];

for (const step of steps) {
  console.log(`\n=== ${step.name} ===`);
  const res = spawnSync(step.cmd, { cwd: step.cwd, stdio: "inherit", shell: true });
  if (res.status !== 0) {
    console.error(`\nFAILED: ${step.name} (exit ${res.status ?? 1})`);
    process.exit(res.status ?? 1);
  }
}

console.log(`\nAll v${pkg.version} offline checks passed.`);
