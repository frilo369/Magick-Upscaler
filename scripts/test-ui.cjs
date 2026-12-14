const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const puppeteer = require("puppeteer-core");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const SHOTS = path.join(__dirname, "screenshots");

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
        src1: makeTestSvg("Original 480×320", "#111633", "#1e2756", false),
        out1: makeTestSvg("AI Upscaled 1920×1280", "#0f1942", "#312468", true),
        diff1: makeTestSvg("AI Detail Heatmap", "#070918", "#5b21b6", true),
      };

      const models = [
        { id: "4xNomos8kSC", name: "Nomos 8K", desc: "Flagship photorealistic restoration.", category: "photo", nativeScale: 4, speed: 3, sharpness: 4, realism: 5, tags: ["Photos", "De-JPEG"], sizeBytes: 33532559, builtin: true, modelDir: "engine/models" },
        { id: "ultrasharp-4x", name: "UltraSharp 4×", desc: "Razor-sharp edges for AI art and games.", category: "universal", nativeScale: 4, speed: 3, sharpness: 5, realism: 4, tags: ["AI Art", "4K"], sizeBytes: 33540549, builtin: true, modelDir: "engine/models" },
        { id: "remacri-4x", name: "Remacri Natural", desc: "Organic textures for portraits and nature.", category: "photo", nativeScale: 4, speed: 3, sharpness: 3, realism: 5, tags: ["Portraits"], sizeBytes: 33564815, builtin: true, modelDir: "engine/models" },
        { id: "4xHFA2k", name: "HFA2k Anime", desc: "High-fidelity anime and illustration model.", category: "anime", nativeScale: 4, speed: 3, sharpness: 5, realism: 3, tags: ["Anime"], sizeBytes: 33532559, builtin: true, modelDir: "engine/models" },
        { id: "upscayl-lite-4x", name: "Lite 4× (Fast)", desc: "Compact architecture for rapid batches.", category: "fast", nativeScale: 4, speed: 5, sharpness: 3, realism: 3, tags: ["Fast"], sizeBytes: 2440291, builtin: true, modelDir: "engine/models" },
      ];

      const presets = [
        { id: "builtin-photo-restore", name: "Photo Restore (Nomos 8K)", desc: "Rebuilds compressed web photos.", category: "Photo", builtin: true, optsJson: JSON.stringify({ model: "4xNomos8kSC", mode: "4" }), createdAt: Date.now() },
        { id: "builtin-4k-wallpaper", name: "4K Wallpaper Crisp (UltraSharp)", desc: "Fits inside 3840x2160.", category: "Wallpaper", builtin: true, optsJson: JSON.stringify({ model: "ultrasharp-4x", mode: "custom", width: 3840, height: 2160 }), createdAt: Date.now() },
      ];

      const mockHist = {
        r: Array.from({ length: 64 }, (_, i) => Math.round(400 * Math.exp(-Math.pow((i - 28) / 14, 2)))),
        g: Array.from({ length: 64 }, (_, i) => Math.round(420 * Math.exp(-Math.pow((i - 32) / 14, 2)))),
        b: Array.from({ length: 64 }, (_, i) => Math.round(460 * Math.exp(-Math.pow((i - 36) / 13, 2)))),
        luma: Array.from({ length: 64 }, (_, i) => Math.round(480 * Math.exp(-Math.pow((i - 32) / 15, 2)))),
      };

      const history = [
        {
          id: "h1",
          srcPath: "C:\\Pictures\\sunset.jpg",
          outPath: "C:\\Pictures\\Magick Upscaled\\sunset (4x, 4xNomos8kSC).png",
          srcName: "sunset.jpg",
          srcW: 1280,
          srcH: 720,
          outW: 5120,
          outH: 2880,
          outSize: 8420100,
          model: "4xNomos8kSC",
          secondModel: null,
          scaleLabel: "4x",
          format: "png",
          ms: 1420,
          mpPerSec: 10.4,
          optsJson: "{}",
          createdAt: Date.now(),
        },
      ];

      const settings = {};
      let shellMenu = false;
      window.__MAGICK_MOCK__ = {
        imgUrl: (tok) => imgs[tok] || tok,
        invoke: async (cmd, args = {}) => {
          if (cmd === "take_launch_paths") return [];
          if (cmd === "shell_menu_status") return shellMenu;
          if (cmd === "shell_menu_set") { shellMenu = !!args.enabled; return shellMenu; }
          if (cmd === "upscale_analyze") {
            return {
              contentKind: "compressed_photo",
              sharpnessScore: 44,
              noiseScore: 28,
              jpegBlockiness: 61,
              flatnessRatio: 32,
              pixelArtScore: 5,
              hasAlpha: false,
              recommendedModel: "4x_NMKD-Siax_200k",
              recommendedSecondModel: "4xNomos8kSC",
              recommendedModelMix: 0.4,
              recommendedPreDenoise: 0.3,
              recommendedColorPreserve: 0.65,
              recommendedSharpen: 0.16,
              recommendedClarity: 0.1,
              recommendedGrain: 0.08,
              recommendedKernel: "lanczos3",
              summary: "Compressed / noisy source (JPEG 61%, noise 28%) → NMKD Siax + Nomos 8K rescue",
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
              outDir: "C:\\Users\\FrYiLo\\Pictures\\Magick Upscaled",
            };
          }
          if (cmd === "system_gpu_stats") {
            return [{ id: 0, name: "NVIDIA GeForce RTX 5070 Ti", vramTotalMb: 16303, vramUsedMb: 1240, utilizationPct: 14, tempC: 41, driver: "621.47" }];
          }
          if (cmd === "presets_list") return presets;
          if (cmd === "history_list") return history;
          if (cmd === "register_preview_file") return "out1";
          if (cmd === "clipboard_paste_image") {
            return { path: "C:\\Temp\\clip.png", name: "clipboard.png", token: "src1", width: 480, height: 320, size: 184200, hasAlpha: false, frameCount: 1 };
          }
          if (cmd === "upscale_run") {
            return { output: "C:\\Out\\cityscape (4x).png", token: "out1", width: 1920, height: 1280, outSize: 2840100, ms: 640, mpPerSec: 3.8, histogram: mockHist };
          }
          if (cmd === "upscale_refinish") {
            return { token: "out1", width: 1920, height: 1280, ms: 42, histogram: mockHist };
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

    // Test Crop & Transform toggle
    await page.click("button[title='Crop & Transform (C)']");
    await page.waitForSelector(".crop-box");
    await page.screenshot({ path: path.join(SHOTS, "v2-01-crop.png") });
    await clickByText(page, ".crop-bar button", "Done");

    // Upscale and check Live Finish + Histogram
    await clickByText(page, "button", "Upscale This");
    await page.waitForSelector(".cmp-handle");
    await clickByText(page, ".inspector-pane .segmented button", "Finish");
    await page.waitForSelector(".hist-box");
    await page.screenshot({ path: path.join(SHOTS, "v2-02-finish-hist.png") });

    // Arena with model selector bar
    await clickByText(page, ".stage-bar button", "Arena");
    await page.waitForSelector(".arena-bar");
    await page.waitForSelector(".arena-grid");
    await page.screenshot({ path: path.join(SHOTS, "v2-03-arena.png") });

    // Settings with Explorer integration + inline color swatches
    await clickByText(page, ".nav-item", "Settings");
    await page.waitForSelector(".swatch-mini");
    await page.screenshot({ path: path.join(SHOTS, "v2-04-settings.png") });

    assert.equal(errors.length, 0, `UI errors observed:\n${errors.join("\n")}`);
    console.log("v2.0.0 UI verification passed with 0 errors.");
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
