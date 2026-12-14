const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const steps = [
  { name: "TypeScript typecheck", cmd: "corepack pnpm typecheck", cwd: ROOT },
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

console.log("\nAll v3.0.0 offline checks passed.");
