/**
 * Capture equivalent screenshots from git commit 1d19e2a in a worktree.
 * Does not modify the current working tree. No commit/push.
 */
import { spawn } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const ROOT = process.cwd();
const WORKTREE = "/tmp/sacramento-visual-base-1d19e2a";
const OUT = join(ROOT, "test-results", "visual-base-1d19e2a");
const PORT = "4179";

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", ...opts });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} -> ${code}`))));
  });
}

async function waitFor(url) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server not ready: ${url}`);
}

const shots = [
  { name: "home-en", path: "/en/", fallback: "/en/", lang: "en" },
  { name: "home-es", path: "/es/", fallback: "/es/", lang: "es" },
  {
    name: "experiencia-bodega-en",
    path: "/en/actividades/experiencia-bodega/",
    fallback: "/Actividades/experiencia-bodega.html",
    lang: "en"
  },
  {
    name: "bodega-boutique-es",
    path: "/es/actividades/bodega-boutique/",
    fallback: "/Actividades/bodega-boutique.html",
    lang: "es"
  },
  {
    name: "quinton-pt",
    path: "/pt/actividades/quinton/",
    fallback: "/Actividades/quinton.html",
    lang: "pt"
  },
  {
    name: "lasliebres-en",
    path: "/en/actividades/lasliebres/",
    fallback: "/Actividades/lasliebres.html",
    lang: "en"
  },
  {
    name: "romantic-en",
    path: "/en/actividades/romantic/",
    fallback: "/Actividades/romantic.html",
    lang: "en"
  }
];

const viewports = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "mobile", width: 390, height: 844 }
];

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(WORKTREE)) {
    await run("git", ["worktree", "add", "--detach", WORKTREE, "1d19e2a"]);
  }
  await run("npm", ["install", "--omit=optional"], { cwd: WORKTREE });
  await run("npm", ["run", "prerender"], { cwd: WORKTREE });
  const server = spawn("python3", ["-m", "http.server", PORT, "--bind", "127.0.0.1"], {
    cwd: WORKTREE,
    stdio: "inherit"
  });
  try {
    await waitFor(`http://127.0.0.1:${PORT}/en/`);
    const browser = await chromium.launch();
    for (const viewport of viewports) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      await page.addInitScript((lang) => {
        localStorage.setItem("selectedLanguage", lang);
        localStorage.setItem("sacramentoLanguageChosen", "1");
        localStorage.setItem("sacramentoWelcomeSeen", "1");
        localStorage.setItem("sacramentoCookieConsent", "accepted");
      }, "en");
      for (const shot of shots) {
        await page.addInitScript((lang) => {
          localStorage.setItem("selectedLanguage", lang);
          localStorage.setItem("sacramentoLanguageChosen", "1");
          localStorage.setItem("sacramentoWelcomeSeen", "1");
          localStorage.setItem("sacramentoCookieConsent", "accepted");
        }, shot.lang);
        const origin = `http://127.0.0.1:${PORT}`;
        const res = await page.goto(`${origin}${shot.path}`, { waitUntil: "domcontentloaded" });
        if (!res || res.status() >= 400) {
          await page.goto(`${origin}${shot.fallback}`, { waitUntil: "domcontentloaded" });
        }
        await page.waitForLoadState("domcontentloaded");
        await page.locator("h1").first().waitFor({ state: "visible", timeout: 8_000 }).catch(() => {});
        await page.screenshot({
          path: join(OUT, `${shot.name}-${viewport.id}.png`),
          fullPage: true
        });
      }
      await context.close();
    }
    await browser.close();
  } finally {
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
