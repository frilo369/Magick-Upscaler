const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const puppeteer = require("puppeteer-core");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const KEEP_SHOTS = process.argv.includes("--keep");
const SHOTS = KEEP_SHOTS ? path.join(__dirname, "screenshots") : fs.mkdtempSync(path.join(os.tmpdir(), "magick-ui-"));

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

async function clickByText(page, selector, text) {
  const ok = await page.evaluate(
    (sel, txt) => {
      const els = [...document.querySelectorAll(sel)];
      const match = els.find((el) => el.textContent && el.textContent.includes(txt));
      if (!match) return false;
      match.click();
      return true;
    },
    selector,
    text,
  );
  assert(ok, `Could not find element "${selector}" containing "${text}"`);
}

async function hasText(page, selector, text) {
  return page.evaluate(
    (sel, txt) => [...document.querySelectorAll(sel)].some((el) => el.textContent && el.textContent.includes(txt)),
    selector,
    text,
  );
}

async function main() {
  const executablePath = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find((p) => p && fs.existsSync(p));
  assert(executablePath, "Chrome or Edge executable not found.");
  assert(fs.existsSync(path.join(DIST, "index.html")), "dist/index.html missing — run pnpm build first.");

  fs.mkdirSync(SHOTS, { recursive: true });

  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (pathname === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    const file = path.resolve(DIST, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("Content-Type", MIME[path.extname(file)] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      defaultViewport: { width: 1380, height: 860 },
    });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });

    await page.evaluateOnNewDocument(() => {
      function makeTestSvg(label, bg1, bg2, sharp) {
        const grid = sharp
          ? `<g stroke="rgba(255,255,255,0.22)" stroke-width="2"><circle cx="240" cy="170" r="85" fill="rgba(79,140,255,0.35)"/><polygon points="240,95 305,220 175,220" fill="rgba(139,92,246,0.55)" stroke="#fff"/></g>`
          : `<g opacity="0.6"><circle cx="240" cy="170" r="82" fill="rgba(79,140,255,0.3)"/><polygon points="240,100 300,215 180,215" fill="rgba(139,92,246,0.4)"/></g>`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="480" height="320" fill="url(#g)"/>${grid}<text x="24" y="294" fill="#eceffd" font-family="Segoe UI, sans-serif" font-size="18" font-weight="600">${label}</text></svg>`;
        return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
      }

      const imgs = {
        src1: makeTestSvg("Original 480x320", "#111633", "#1e2756", false),
        out1: makeTestSvg("AI Upscaled 1920x1280", "#0f1942", "#312468", true),
        diff1: makeTestSvg("AI Detail Heatmap", "#070918", "#5b21b6", true),
      };

      const models = [
        { id: "4xNomos8kSC", name: "Nomos 8K", desc: "Flagship photorealistic restoration.", category: "photo", nativeScale: 4, speed: 3, sharpness: 4, realism: 5, tags: ["Photos", "De-JPEG"], sizeBytes: 33532559, builtin: true, modelDir: "engine/models" },
        { id: "uniscale_restore", name: "UniScale Restore", desc: "Dedicated 1x-4x restoration & artifact cleanup.", category: "restore", nativeScale: 4, speed: 4, sharpness: 4, realism: 5, tags: ["Restore", "Denoise"], sizeBytes: 33424520, builtin: true, modelDir: "engine/models" },
        { id: "ultrasharp-4x", name: "UltraSharp 4x", desc: "Razor-sharp edges for AI art and games.", category: "universal", nativeScale: 4, speed: 3, sharpness: 5, realism: 4, tags: ["AI Art", "4K"], sizeBytes: 33540549, builtin: true, modelDir: "engine/models" },
        { id: "remacri-4x", name: "Remacri Natural", desc: "Organic textures for portraits and nature.", category: "photo", nativeScale: 4, speed: 3, sharpness: 3, realism: 5, tags: ["Portraits"], sizeBytes: 33564815, builtin: true, modelDir: "engine/models" },
        { id: "4xHFA2k", name: "HFA2k Anime", desc: "High-fidelity anime and illustration model.", category: "anime", nativeScale: 4, speed: 3, sharpness: 5, realism: 3, tags: ["Anime"], sizeBytes: 33532559, builtin: true, modelDir: "engine/models" },
        { id: "upscayl-lite-4x", name: "Lite 4x (Fast)", desc: "Compact architecture for rapid batches.", category: "fast", nativeScale: 4, speed: 5, sharpness: 3, realism: 3, tags: ["Fast"], sizeBytes: 2440291, builtin: true, modelDir: "engine/models" },
      ];

      const presets = [
        { id: "builtin-photo-restore", name: "Photo Restore (Nomos 8K)", desc: "Rebuilds compressed web photos.", category: "Photo", builtin: true, optsJson: JSON.stringify({ model: "4xNomos8kSC", mode: "4" }), createdAt: Date.now() },
        { id: "builtin-chain-restore", name: "Chain Restore Pro (UniScale -> Nomos 8K)", desc: "2-stage restore then 4x enhance.", category: "Restore", builtin: true, optsJson: JSON.stringify({ model: "uniscale_restore", secondModel: "4xNomos8kSC", chainMode: "sequential", chainMidScale: 1, mode: "4" }), createdAt: Date.now() },
      ];

      const mockHist = {
        r: Array.from({ length: 64 }, (_, i) => Math.round(400 * Math.exp(-Math.pow((i - 28) / 14, 2)))),
        g: Array.from({ length: 64 }, (_, i) => Math.round(420 * Math.exp(-Math.pow((i - 32) / 14, 2)))),
        b: Array.from({ length: 64 }, (_, i) => Math.round(460 * Math.exp(-Math.pow((i - 36) / 13, 2)))),
        luma: Array.from({ length: 64 }, (_, i) => Math.round(480 * Math.exp(-Math.pow((i - 32) / 15, 2)))),
      };

      const mockMetrics = { sharpnessGainPct: 42, acutance: 18.4, fidelityPct: 96.2, chromaDelta: 1.4 };

      const settings = {};
      let shellMenu = false;
      let shortcutEnabled = false;
      window.__MAGICK_MOCK__ = {
        imgUrl: (tok) => imgs[tok] || tok,
        invoke: async (cmd, args = {}) => {
          if (cmd === "take_launch_paths") return [];
          if (cmd === "shell_menu_status") return shellMenu;
          if (cmd === "shell_menu_set") { shellMenu = !!args.enabled; return shellMenu; }
          if (cmd === "shortcut_configure") { shortcutEnabled = !!args.enabled; return shortcutEnabled; }
          if (cmd === "upscale_export_compare") {
            return args.copyToClipboard ? "copied" : (args.outPath || "C:\\Out\\compare.png");
          }
          if (cmd === "upscale_analyze") {
            return {
              contentKind: "compressed_photo",
              sharpnessScore: 44,
              noiseScore: 28,
              jpegBlockiness: 61,
              flatnessRatio: 32,
              pixelArtScore: 5,
              hasAlpha: false,
              recommendedModel: "uniscale_restore",
              recommendedSecondModel: "4xNomos8kSC",
              recommendedModelMix: 0.4,
              recommendedChainMode: "sequential",
              recommendedChainMidScale: 1,
              recommendedPreDenoise: 0.3,
              recommendedColorPreserve: 0.65,
              recommendedSharpen: 0.16,
              recommendedClarity: 0.1,
              recommendedGrain: 0.08,
              recommendedKernel: "lanczos3",
              summary: "Compressed / noisy source (JPEG 61%) -> UniScale + Nomos 8K",
            };
          }
          if (cmd === "settings_all") return { ...settings };
          if (cmd === "settings_set") { settings[args.key] = args.value; return; }
          if (cmd === "upscale_info") {
            return {
              available: true,
              engineName: "Upscayl NCNN Vulkan + Linear-Light Studio",
              models,
              gpus: [{ id: 0, name: "NVIDIA GeForce RTX 5070 Ti", vramTotalMb: 16303, vramUsedMb: 1240, utilizationPct: 14, tempC: 41, driver: "621.47" }],
              gpu: 0,
              outDir: "C:\\Users\\Player\\Pictures\\Magick Upscaled",
            };
          }
          if (cmd === "system_gpu_stats") {
            return [{ id: 0, name: "NVIDIA GeForce RTX 5070 Ti", vramTotalMb: 16303, vramUsedMb: 1240, utilizationPct: 14, tempC: 41, driver: "621.47" }];
          }
          if (cmd === "presets_list") return presets;
          if (cmd === "history_list") return [];
          if (cmd === "register_preview_file") return "out1";
          if (cmd === "clipboard_paste_image") {
            return { path: "C:\\Temp\\clip.png", name: "clipboard.png", token: "src1", width: 480, height: 320, size: 184200, hasAlpha: false, frameCount: 1 };
          }
          if (cmd === "upscale_run") {
            return { output: "C:\\Out\\cityscape (4x).png", token: "out1", origToken: "src1", width: 1920, height: 1280, outSize: 2840100, ms: 640, mpPerSec: 3.8, histogram: mockHist, metrics: mockMetrics };
          }
          if (cmd === "upscale_refinish") {
            return { token: "out1", width: 1920, height: 1280, ms: 42, histogram: mockHist, metrics: mockMetrics };
          }
          if (cmd === "upscale_preview") {
            return {
              before: "src1",
              size: 512,
              cropX: 100,
              cropY: 80,
              cropSide: 256,
              items: args.models.map((m, i) => ({ model: m, token: "out1", diffToken: "diff1", ms: 110 + i * 25 })),
            };
          }
          return null;
        },
      };
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle0" });
    await page.waitForSelector(".hero-drop");

    await clickByText(page, "button", "Paste Clipboard");
    await page.waitForSelector(".studio-grid");
    await page.waitForSelector(".auto-card");

    // 1. Verify v3.0.0 Model Search, Category Filter & Magick Auto Sequential Chain
    await clickByText(page, ".auto-card button", "Apply Magick Auto");
    await page.waitForSelector("select[aria-label='Stage 1 Scale']");
    await clickByText(page, ".inspector-pane button.chip", "Restore");
    assert(await hasText(page, ".model-card-mini", "UniScale Restore"), "Restore filter should show UniScale Restore");
    await page.type("input[aria-label='Search AI models']", "UniScale");
    assert(await hasText(page, ".model-card-mini", "UniScale Restore"), "Model search should keep UniScale Restore");
    await page.click("input[aria-label='Search AI models']", { clickCount: 3 });
    await page.keyboard.press("Backspace");
    await clickByText(page, ".inspector-pane button.chip", "All");

    // 2. Verify Sequential Chaining controls when selecting second model
    await page.select("select[aria-label='Hybrid blending model']", "ultrasharp-4x");
    await clickByText(page, ".inspector-pane button", "Sequential Chain");
    await page.waitForSelector("select[aria-label='Stage 1 Scale']");
    await page.select("select[aria-label='Stage 1 Scale']", "1");

    // 3. Verify Selective Brush Mask mode ('M' button)
    await page.click("button[title*='Selective Brush Mask']");
    await page.waitForSelector(".mask-bar");
    await page.waitForSelector(".mask-canvas");
    await page.screenshot({ path: path.join(SHOTS, "v3-01-mask.png") });
    await clickByText(page, ".mask-bar button", "Done");

    // 4. Verify Export Max File Size preset (Discord 8 MB)
    await clickByText(page, ".inspector-pane .segmented button", "Export");
    await clickByText(page, ".inspector-pane .segmented button", "jpg");
    await clickByText(page, ".inspector-pane button.chip", "8 MB Discord");
    assert(await hasText(page, ".inspector-pane .badge", "8000 KB"), "Discord 8 MB chip should set 8000 KB target");

    // 5. Upscale 1st image & verify Quality Metrics badges, Compare Card menu, & Finish Histogram
    await clickByText(page, "button", "Upscale This");
    await page.waitForSelector(".cmp-handle");
    assert(await hasText(page, ".badge", "Detail +42%"), "Quality sharpness badge missing");
    assert(await hasText(page, ".badge", "Fidelity 96%"), "Quality fidelity badge missing");
    assert(await hasText(page, ".badge", "1.4"), "Chroma delta badge missing");

    await clickByText(page, "button", "Compare Card");
    await page.waitForSelector(".menu");
    await clickByText(page, ".menu button", "Copy Split Comparison");

    await clickByText(page, ".inspector-pane .segmented button", "Finish");
    await page.waitForSelector(".hist-box");
    await page.screenshot({ path: path.join(SHOTS, "v3-02-result-finish.png") });

    // 5b. Queue 2 more clipboard images & run batch to verify .batch-banner
    await page.click("button[title='Paste clipboard (Ctrl+V)']");
    await page.click("button[title='Paste clipboard (Ctrl+V)']");
    await clickByText(page, ".queue-pane button", "Upscale All");
    await page.waitForSelector(".batch-banner");
    await page.screenshot({ path: path.join(SHOTS, "v3-02b-batch-banner.png") });
    await page.click("button[aria-label='Dismiss batch summary']");

    // 6. Arena with model selector bar
    await clickByText(page, ".stage-bar button", "Arena");
    await page.waitForSelector(".arena-bar");
    await page.waitForSelector(".arena-grid");

    // 7. Settings: Tray & Hotkey toggles + v3.0.0 label
    await clickByText(page, ".nav-item", "Settings");
    await page.waitForSelector(".swatch-mini");
    assert(await hasText(page, ".settings-box", "Minimize to System Tray on Close"), "Tray toggle missing in Settings");
    assert(await hasText(page, ".settings-box", "Ctrl+Alt+U"), "Global hotkey toggle missing in Settings");
    assert(await hasText(page, ".settings-box", "v3.2.0"), "v3.2.0 label missing in Settings");
    await page.screenshot({ path: path.join(SHOTS, "v3-03-settings.png") });

    // 8. Verify responsive compact viewport (960x620 minWindowSize) without horizontal overflow
    await clickByText(page, ".nav-item", "Studio");
    await page.setViewport({ width: 960, height: 620 });
    await page.waitForSelector(".studio-grid");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 2, `Expected zero horizontal overflow at 960x620, got ${overflow}px`);
    await page.screenshot({ path: path.join(SHOTS, "v3-04-compact-960.png") });

    assert.equal(errors.length, 0, `UI errors observed:\n${errors.join("\n")}`);
    console.log("v3.2.0 UI verification passed with 0 errors.");
  } finally {
    if (browser) await browser.close();
    server.close();
    if (!KEEP_SHOTS) {
      fs.rmSync(SHOTS, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
