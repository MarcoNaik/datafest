import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

const WEB_DIR = path.resolve(import.meta.dir, "..");
const REPO_ROOT = path.resolve(WEB_DIR, "../..");
const SERVER_ENTRY = path.join(WEB_DIR, ".next/standalone/apps/web/server.js");
const SCREENSHOT_DIR = path.join(REPO_ROOT, ".datafest/verify-screenshots");

function resolveBrowserExecutablePath(): string | undefined {
  const envCandidates = [
    process.env.CHROME_PATH?.trim(),
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim(),
  ].filter((v): v is string => Boolean(v));
  for (const candidate of envCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath && existsSync(pwPath)) {
      return pwPath;
    }
  } catch {
  }

  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH?.trim(),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ].filter((v): v is string => Boolean(v));

  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    try {
      const dirs = readdirSync(root)
        .filter((name) => name.startsWith("chromium"))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const dirName of dirs) {
        const base = path.join(root, dirName);
        const relBins = [
          path.join("chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          path.join("chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          path.join("chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
          path.join("chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
          path.join("chrome-linux", "chrome"),
          path.join("chrome-linux64", "chrome"),
          path.join("chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
          path.join("chrome-headless-shell-mac-x64", "chrome-headless-shell"),
          path.join("chrome-headless-shell-linux64", "chrome-headless-shell"),
        ];
        for (const rel of relBins) {
          const full = path.join(base, rel);
          if (existsSync(full)) {
            return full;
          }
        }
      }
    } catch {
    }
  }

  const bunWhich = (globalThis as { Bun?: { which?: (cmd: string) => string | null } }).Bun?.which;
  if (typeof bunWhich === "function") {
    for (const cmd of ["google-chrome", "chromium", "chromium-browser", "chrome"]) {
      const resolved = bunWhich(cmd);
      if (resolved && existsSync(resolved)) {
        return resolved;
      }
    }
  }

  for (const linuxPath of [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (existsSync(linuxPath)) {
      return linuxPath;
    }
  }

  if (process.platform === "darwin") {
    try {
      const found = execFileSync(
        "mdfind",
        ["kMDItemCFBundleIdentifier == 'com.google.Chrome'"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      )
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const appBundle of found) {
        const exe = path.join(appBundle, "Contents", "MacOS", "Google Chrome");
        if (existsSync(exe)) {
          return exe;
        }
      }
    } catch {
    }
  }

  return undefined;
}

type Theme = "dark" | "light";
type ViewportSpec = { name: string; width: number; height: number };

const VIEWPORTS: ViewportSpec[] = [
  { name: "desktop-1280", width: 1280, height: 900 },
  { name: "mobile-390", width: 390, height: 844 },
];

const THEMES: Theme[] = ["dark", "light"];

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate ephemeral port."));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

async function waitForReady(baseUrl: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastInfo = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/dashboard/bootstrap`);
      const text = await res.text().catch(() => "");
      lastInfo = `status=${res.status} body=${text.slice(0, 400)}`;
      if (res.ok) return;
    } catch (err) {
      lastInfo = `fetchErr=${err instanceof Error ? err.message : String(err)}`;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `Standalone server did not become ready within ${timeoutMs}ms (${lastInfo}).`,
  );
}

async function saveShot(page: Page, filename: string): Promise<string> {
  const target = path.join(SCREENSHOT_DIR, filename);
  await page.waitForTimeout(350);
  await page.screenshot({ path: target, fullPage: false });
  return filename;
}

async function assertNoBadRequests(
  errors: string[],
  badResponses: Array<{ url: string; status: number }>,
  label: string,
): Promise<void> {
  if (badResponses.length > 0 || errors.length > 0) {
    const parts: string[] = [];
    if (badResponses.length > 0) {
      parts.push(
        `Failed HTTP responses:\n${badResponses.map((r) => `${r.status} ${r.url}`).join("\n")}`,
      );
    }
    if (errors.length > 0) {
      parts.push(`Browser console/page errors:\n${errors.join("\n")}`);
    }
    throw new Error(`[${label}] ${parts.join("\n")}`);
  }
}

async function run(): Promise<void> {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const existing = await fs.readdir(SCREENSHOT_DIR);
  await Promise.all(
    existing
      .filter((f) => f.endsWith(".png"))
      .map((f) => fs.rm(path.join(SCREENSHOT_DIR, f), { force: true })),
  );

  const standaloneAppDir = path.dirname(SERVER_ENTRY);
  const srcStaticDir = path.join(WEB_DIR, ".next/static");
  const destStaticDir = path.join(standaloneAppDir, ".next/static");
  await fs.rm(destStaticDir, { recursive: true, force: true });
  await fs.cp(srcStaticDir, destStaticDir, { recursive: true });
  const srcPublicDir = path.join(WEB_DIR, "public");
  const destPublicDir = path.join(standaloneAppDir, "public");
  if (await fs.stat(srcPublicDir).then(() => true).catch(() => false)) {
    await fs.rm(destPublicDir, { recursive: true, force: true });
    await fs.cp(srcPublicDir, destPublicDir, { recursive: true });
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "datafest-verify-"));
  const sqlitePath = path.join(tmpDir, "verify.sqlite");
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  let serverProc: ChildProcess | null = null;
  let browser: Browser | null = null;
  const captured: string[] = [];

  try {
    serverProc = spawn("bun", [SERVER_ENTRY], {
      cwd: standaloneAppDir,
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(port),
        HOSTNAME: "127.0.0.1",
        DATAFEST_SQLITE_PATH: sqlitePath,
        DATAFEST_DEMO_BRIDGE: "true",
        DATAFEST_COOKIE_SECURE: "false",
        DATAFEST_PUBLIC_URL: baseUrl,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let serverLogs = "";
    serverProc.stdout?.on("data", (chunk: Buffer) => {
      serverLogs += chunk.toString();
    });
    serverProc.stderr?.on("data", (chunk: Buffer) => {
      serverLogs += chunk.toString();
    });

    try {
      await waitForReady(baseUrl, 8_000);
    } catch (err) {
      throw new Error(
        `${err instanceof Error ? err.message : String(err)}\nServer logs:\n${serverLogs}`,
      );
    }

    const faviconRes = await fetch(`${baseUrl}/favicon.ico`);
    if (faviconRes.status !== 200) {
      throw new Error(`Expected GET /favicon.ico to return 200, got ${faviconRes.status}.`);
    }
    const faviconBytes = new Uint8Array(await faviconRes.arrayBuffer());
    if (
      faviconBytes.length < 22 ||
      faviconBytes[0] !== 0 ||
      faviconBytes[1] !== 0 ||
      faviconBytes[2] !== 1 ||
      faviconBytes[3] !== 0
    ) {
      throw new Error(`Invalid /favicon.ico binary header (${faviconBytes.length} bytes).`);
    }

    const scriptRes = await fetch(`${baseUrl}/js/script.js`);
    if (scriptRes.status !== 200) {
      throw new Error(`Expected GET /js/script.js to return 200, got ${scriptRes.status}.`);
    }
    const scriptBody = await scriptRes.text();
    for (const token of [
      "datafest_visitor_id",
      "datafest_ignore",
      "data-fest-goal",
    ]) {
      if (!scriptBody.includes(token)) {
        throw new Error(`Expected /js/script.js to contain ${JSON.stringify(token)}.`);
      }
    }
    const windowAliases = [...scriptBody.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*window\b/g)].map(
      (match) => match[1],
    );
    const bindsWindowDatafest =
      /\bwindow\.datafest\s*=/.test(scriptBody) ||
      windowAliases.some((alias) =>
        new RegExp(`\\b${alias}\\.datafest\\s*=`).test(scriptBody),
      );
    if (!bindsWindowDatafest) {
      throw new Error("Expected /js/script.js to bind window.datafest.");
    }

    const browserExecutablePath = resolveBrowserExecutablePath();
    browser = await chromium.launch({
      ...(browserExecutablePath ? { executablePath: browserExecutablePath } : {}),
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--use-gl=angle",
        "--use-angle=swiftshader",
      ],
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });

    const setupPage = await context.newPage();
    await setupPage.goto(`${baseUrl}/onboarding`, { waitUntil: "domcontentloaded" });

    const { emptyWebsiteId, seededWebsiteId } = await setupPage.evaluate(async () => {
      const signUpRes = await fetch("/api/dashboard/auth/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "owner@datafest.test",
          password: "VerifyPassword123!",
          name: "Ada Lovelace",
        }),
      });
      if (!signUpRes.ok) {
        throw new Error(`Sign-up failed: ${signUpRes.status} ${await signUpRes.text()}`);
      }

      const dupSignUpRes = await fetch("/api/dashboard/auth/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "second@datafest.test",
          password: "VerifyPassword123!",
        }),
      });
      if (dupSignUpRes.status !== 403) {
        throw new Error(
          `Expected 403 on duplicate sign-up, got ${dupSignUpRes.status}`,
        );
      }

      const emptySiteRes = await fetch("/api/dashboard/websites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          domain: "waiting-demo.test",
          name: "Waiting Site",
          timezone: "UTC",
          currency: "USD",
        }),
      });
      if (!emptySiteRes.ok) {
        throw new Error(`Create empty site failed: ${emptySiteRes.status}`);
      }
      const emptySiteJson = (await emptySiteRes.json()) as {
        website?: { websiteId: string };
        websiteId?: string;
      };
      const emptyWebsiteId =
        emptySiteJson.website?.websiteId ?? emptySiteJson.websiteId ?? "";

      const seedRes = await fetch("/api/dashboard/seed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          domain: "demo.datafest.example.test",
          timezone: "UTC",
          currency: "USD",
          visitorCount: 60,
          days: 30,
          seed: "datafest-parity-verify-2026",
        }),
      });
      if (!seedRes.ok) {
        throw new Error(`Seed failed: ${seedRes.status} ${await seedRes.text()}`);
      }
      const seedJson = (await seedRes.json()) as { websiteId: string };
      const seededWebsiteId = seedJson.websiteId;

      const patchRes = await fetch(
        `/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            isPublicDashboardEnabled: true,
            publicShareSlug: "demo-share",
            showBotTraffic: true,
          }),
        },
      );
      if (!patchRes.ok) {
        throw new Error(
          `Public share enable failed: ${patchRes.status} ${await patchRes.text()}`,
        );
      }

      const botSettingsRes = await fetch(
        `/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}/bot-traffic/settings`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ trackBots: true, showBotTraffic: true }),
        },
      );
      if (!botSettingsRes.ok) {
        throw new Error(`Bot settings update failed: ${botSettingsRes.status}`);
      }

      return { emptyWebsiteId, seededWebsiteId };
    });

    await setupPage.close();

    const attachTelemetry = (
      targetPage: Page,
      errors: string[],
      badResponses: Array<{ url: string; status: number }>,
      allowExpected?: (info: { kind: "console" | "response"; text?: string; url?: string; status?: number }) => boolean,
    ) => {
      targetPage.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          if (allowExpected?.({ kind: "console", text })) return;
          errors.push(text);
        }
      });
      targetPage.on("pageerror", (err) => {
        errors.push(err.message);
      });
      targetPage.on("response", (res) => {
        const u = res.url();
        const st = res.status();
        if (st >= 400) {
          if (allowExpected?.({ kind: "response", url: u, status: st })) return;
          badResponses.push({ url: u, status: st });
        }
      });
    };

    if (emptyWebsiteId) {
      const emptyErrors: string[] = [];
      const emptyBad: Array<{ url: string; status: number }> = [];
      const emptyPage = await context.newPage();
      attachTelemetry(emptyPage, emptyErrors, emptyBad);
      await emptyPage.goto(
        `${baseUrl}/?websiteId=${encodeURIComponent(emptyWebsiteId)}`,
        { waitUntil: "domcontentloaded" },
      );
      try {
        await emptyPage
          .locator('[role="status"]')
          .filter({ hasText: "Waiting for first event" })
          .waitFor({
            state: "visible",
            timeout: 10_000,
          });
        captured.push(await saveShot(emptyPage, "waiting-banner-dark-desktop-1280.png"));
        await assertNoBadRequests(emptyErrors, emptyBad, "waiting-banner");
      } catch (err) {
        const bodyText = await emptyPage.locator("body").innerText().catch(() => "");
        throw new Error(
          `Empty website banner missing (emptyWebsiteId=${emptyWebsiteId}, url=${emptyPage.url()}, errors=${JSON.stringify(emptyErrors)}, bad=${JSON.stringify(emptyBad)}): ${err instanceof Error ? err.message : String(err)}\nBODY:\n${bodyText.slice(0, 1000)}`,
        );
      } finally {
        await emptyPage.close();
      }
    }

    for (const theme of THEMES) {
      for (const vp of VIEWPORTS) {
        const errors: string[] = [];
        const badResponses: Array<{ url: string; status: number }> = [];
        const page = await context.newPage();
        attachTelemetry(page, errors, badResponses);
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.addInitScript((targetTheme: string) => {
          window.localStorage.setItem("datafest.theme", targetTheme);
          if (document.documentElement) {
            document.documentElement.dataset.theme = targetTheme;
          }
        }, theme);

        await page.goto(
          `${baseUrl}/?websiteId=${encodeURIComponent(seededWebsiteId)}&period=Last+30+days`,
          { waitUntil: "domcontentloaded" },
        );

        await page.evaluate((t: string) => {
          window.localStorage.setItem("datafest.theme", t);
          if (document.documentElement) {
            document.documentElement.dataset.theme = t;
          }
          window.dispatchEvent(new CustomEvent("datafest:theme-request", { detail: t }));
        }, theme);

        const kpiTiles = page.locator('[aria-label="Key metrics"] button[data-metric]');
        await kpiTiles.first().waitFor({ state: "visible", timeout: 15_000 });
        const kpiCount = await kpiTiles.count();
        if (kpiCount !== 8) {
          throw new Error(
            `Expected 8 KPI tiles on overview (${theme}/${vp.name}), got ${kpiCount}.`,
          );
        }

        if (vp.width >= 1280) {
          const singleRow = await page.evaluate(() => {
            const items = Array.from(
              document.querySelectorAll('[aria-label="Key metrics"] button[data-metric]'),
            );
            if (items.length !== 8) return false;
            const tops = items.map((el) => el.getBoundingClientRect().top);
            return Math.max(...tops) - Math.min(...tops) < 8;
          });
          if (!singleRow) {
            throw new Error(`Expected 8 KPI tiles in 1 row at 1280px (${theme}).`);
          }
        }

        const revBarLoc = page.locator("section[aria-label='Analytics overview'] .recharts-bar-rectangle");
        await revBarLoc
          .first()
          .waitFor({ state: "attached", timeout: 15_000 })
          .catch(() => {});
        const revBarsCount = await revBarLoc.count();
        if (revBarsCount === 0) {
          const loadingText = await page.locator("body").innerText().catch(() => "");
          throw new Error(
            `Expected revenue <Bar> elements on Overview chart (${theme}/${vp.name}) errors=${JSON.stringify(errors)} bad=${JSON.stringify(badResponses)} text=${loadingText.slice(0, 400)}.`,
          );
        }

        const suffix = `${theme}-${vp.name}.png`;
        captured.push(await saveShot(page, `overview-${suffix}`));

        await page.getByRole("button", { name: /^Compare$/ }).click();
        await page
          .locator('[aria-label="Comparison period"] button')
          .filter({ hasText: "Previous period" })
          .click();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(500);
        captured.push(await saveShot(page, `compare-${suffix}`));

        const mapTab = page.locator('[aria-label="Map, Country, Region, City breakdown"] [role="tab"]', {
          hasText: "Map",
        });
        await mapTab.scrollIntoViewIfNeeded();
        await mapTab.waitFor({ state: "visible" });
        const mapCardDetailsCount = await page
          .locator('[aria-label="Map, Country, Region, City breakdown"] button', {
            hasText: "Details",
          })
          .count();
        if (mapCardDetailsCount !== 0) {
          throw new Error(`Map tab must NOT render Details button (${theme}/${vp.name}).`);
        }
        await page
          .locator('[aria-label="Map, Country, Region, City breakdown"] [role="tab"]', {
            hasText: "Country",
          })
          .click();
        await page
          .locator('[aria-label="Map, Country, Region, City breakdown"] button', {
            hasText: "Details",
          })
          .click();
        await page.locator("dialog[open]").waitFor({ state: "visible" });
        captured.push(await saveShot(page, `map-details-${suffix}`));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);

        const crawlersSection = page.locator('section[aria-label="Crawler traffic"]');
        try {
          await crawlersSection.scrollIntoViewIfNeeded({ timeout: 8_000 });
        } catch (err) {
          const domInfo = await page.evaluate(() => ({
            sections: Array.from(document.querySelectorAll("section")).map(
              (s) => s.getAttribute("aria-label") || s.className,
            ),
            dialogsOpen: document.querySelectorAll("dialog[open]").length,
            bodyText: document.body.innerText.slice(0, 600),
          }));
          throw new Error(
            `Crawlers missing (${theme}/${vp.name}) errors=${JSON.stringify(errors)} bad=${JSON.stringify(badResponses)} dom=${JSON.stringify(domInfo)}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        await crawlersSection.waitFor({ state: "visible" });
        await crawlersSection
          .locator("button", { hasText: "Training" })
          .waitFor({ state: "visible" });
        await page.waitForTimeout(400);
        if (vp.width <= 390) {
          const crawlersFit = await crawlersSection.evaluate((sec) => {
            const buttons = Array.from(sec.querySelectorAll(":scope > div:first-child button"));
            return buttons.every((btn) => {
              const r = btn.getBoundingClientRect();
              return r.width > 0 && r.right <= window.innerWidth + 1;
            });
          });
          if (!crawlersFit) {
            throw new Error(`Crawlers buttons clipped horizontally (${theme}/${vp.name}).`);
          }
        }
        captured.push(await saveShot(page, `crawlers-${suffix}`));

        const convSection = page.locator('section[aria-label="Conversions and visitor journeys"]');
        await convSection.scrollIntoViewIfNeeded();
        await convSection.waitFor({ state: "visible" });
        await page.waitForTimeout(300);
        if (vp.width <= 390) {
          const convGoalFit = await convSection.evaluate((sec) => {
            const controls = Array.from(
              sec.querySelectorAll(":scope > div:first-child button, :scope > div:first-child input, [role='tablist'] button"),
            );
            return controls.every((el) => {
              const r = el.getBoundingClientRect();
              return r.width === 0 || (r.left >= -1 && r.right <= window.innerWidth + 1);
            });
          });
          if (!convGoalFit) {
            throw new Error(`Conversions Goal toolbar clipped horizontally (${theme}/${vp.name}).`);
          }
        }
        captured.push(await saveShot(page, `conversions-goal-${suffix}`));

        const firstGoalRow = convSection
          .locator('[aria-label="Goal totals"] button[data-goal]')
          .first();
        await firstGoalRow.waitFor({ state: "visible", timeout: 10_000 });
        await firstGoalRow.click();
        const goalDialog = page.locator('dialog[open][aria-label="Goal details"]');
        await goalDialog.waitFor({ state: "visible", timeout: 10_000 });
        await goalDialog.locator(".recharts-line-curve").first().waitFor({
          state: "visible",
          timeout: 10_000,
        });
        const goalTrendCheck = await goalDialog.evaluate((dlg) => {
          const heading = Array.from(dlg.querySelectorAll("h3")).find((el) =>
            /over time$/i.test(el.textContent?.trim() ?? ""),
          );
          const chart = dlg.querySelector('[role="img"]');
          const curves = Array.from(dlg.querySelectorAll(".recharts-line-curve"));
          if (!heading || !chart) {
            return { ok: false, reason: "missing trend heading or chart container" };
          }
          const hRect = heading.getBoundingClientRect();
          const cRect = chart.getBoundingClientRect();
          const maxCurveWidth = curves.reduce(
            (max, el) => Math.max(max, el.getBoundingClientRect().width),
            0,
          );
          return {
            ok:
              hRect.bottom <= cRect.top + 8 &&
              cRect.width >= 150 &&
              cRect.height >= 120 &&
              curves.length >= 1 &&
              maxCurveWidth > 40,
            headingBottom: hRect.bottom,
            chartTop: cRect.top,
            chartWidth: cRect.width,
            chartHeight: cRect.height,
            curvesCount: curves.length,
            maxCurveWidth,
          };
        });
        if (!goalTrendCheck.ok) {
          throw new Error(
            `Goal details trend chart check failed (${theme}/${vp.name}): ${JSON.stringify(goalTrendCheck)}`,
          );
        }
        await goalDialog
          .locator('[aria-label="Goal trend metric"] button', { hasText: "Completions" })
          .click();
        await page.waitForTimeout(150);
        const completionsCheck = await goalDialog.evaluate(() => {
          const btn = Array.from(
            document.querySelectorAll('dialog[open][aria-label="Goal details"] [aria-label="Goal trend metric"] button'),
          ).find((el) => el.textContent?.trim() === "Completions");
          const curves = document.querySelectorAll(
            'dialog[open][aria-label="Goal details"] .recharts-line-curve',
          );
          return {
            ok: btn?.getAttribute("aria-pressed") === "true" && curves.length >= 1,
            pressed: btn?.getAttribute("aria-pressed"),
            curvesCount: curves.length,
          };
        });
        if (!completionsCheck.ok) {
          throw new Error(
            `Goal details Completions toggle check failed (${theme}/${vp.name}): ${JSON.stringify(completionsCheck)}`,
          );
        }
        if (theme === "light") {
          const textBtnCheck = await goalDialog.evaluate((dlg) => {
            const filterBtn = Array.from(dlg.querySelectorAll("button")).find(
              (btn) => btn.textContent?.includes("Filter goal"),
            );
            if (!filterBtn) return { ok: false, reason: "missing Filter goal textButton" };
            const filterColor = window.getComputedStyle(filterBtn).color;
            const propToggleBtns = Array.from(dlg.querySelectorAll("h3"))
              .find((h) => h.textContent?.trim() === "Properties")
              ?.nextElementSibling?.querySelectorAll(":scope > div > button");
            const propChecks = propToggleBtns
              ? Array.from(propToggleBtns).map((btn) => {
                  const st = window.getComputedStyle(btn);
                  const r = btn.getBoundingClientRect();
                  const pr = btn.parentElement?.getBoundingClientRect();
                  return {
                    justifyContent: st.justifyContent,
                    widthMatch: pr ? Math.abs(r.width - pr.width) <= 2 : false,
                  };
                })
              : [];
            return {
              ok:
                filterColor === "rgb(37, 99, 235)" &&
                propChecks.every((c) => c.justifyContent === "space-between" && c.widthMatch),
              filterColor,
              propChecks,
            };
          });
          if (!textBtnCheck.ok) {
            throw new Error(
              `Light-mode .textButton / property toggle check failed (${vp.name}): ${JSON.stringify(textBtnCheck)}`,
            );
          }
        }
        captured.push(await saveShot(page, `goal-details-${suffix}`));
        await goalDialog
          .locator('[aria-label="Goal trend metric"] button', { hasText: "Visitors" })
          .click();
        await goalDialog.getByRole("button", { name: "Close details" }).click();
        await goalDialog.waitFor({ state: "hidden", timeout: 5_000 });

        if (vp.width >= 1280 && theme === "dark") {
          await convSection.locator('button[aria-label="Add goals"]').click();
          const addGoalsDialog = page.locator('dialog[open][aria-label="Add goals"]');
          await addGoalsDialog.waitFor({ state: "visible", timeout: 10_000 });
          await addGoalsDialog.locator("summary", { hasText: "API" }).click();
          const apiSnippetText = await addGoalsDialog
            .locator("details", { hasText: "API" })
            .locator("pre")
            .innerText();
          if (
            !apiSnippetText.includes("websiteId") ||
            !apiSnippetText.includes(seededWebsiteId) ||
            !apiSnippetText.includes("/api/goal")
          ) {
            throw new Error(`Add goals API snippet missing websiteId or /api/goal: ${apiSnippetText}`);
          }
          await addGoalsDialog.locator('button[aria-label="Close add goals"]').click();
          await addGoalsDialog.waitFor({ state: "hidden", timeout: 5_000 });
        }

        await convSection.locator('[role="tab"]', { hasText: "Funnel" }).click();
        await page.waitForTimeout(400);
        if (vp.width <= 390) {
          const twoFunnelMobileCheck = await page.evaluate(() => {
            const aside = document.querySelector('aside[aria-label="Choose funnel"]');
            if (!aside) return { ok: false, reason: "missing funnelChooser aside" };
            const buttons = Array.from(aside.querySelectorAll("button[aria-pressed]"));
            const scroller = buttons[0]?.parentElement;
            if (!scroller) return { ok: false, reason: "missing funnelList scroller" };
            const overflowingAttr = scroller.getAttribute("data-overflowing");
            const boxShadow = window.getComputedStyle(scroller).boxShadow;
            return {
              ok:
                buttons.length === 2 &&
                overflowingAttr !== "true" &&
                boxShadow === "none",
              buttonCount: buttons.length,
              overflowingAttr,
              boxShadow,
            };
          });
          if (!twoFunnelMobileCheck.ok) {
            throw new Error(
              `2-funnel 390x844 overflow shadow check failed (${theme}): ${JSON.stringify(twoFunnelMobileCheck)}`,
            );
          }
        }
        if (vp.width >= 1280 && theme === "light") {
          await convSection.locator('button[aria-label="Add funnel"]').click();
          const saveFunnelBtn = convSection.locator('button[type="submit"]', { hasText: "Save funnel" });
          await saveFunnelBtn.waitFor({ state: "visible", timeout: 10_000 });
          const saveFunnelStyle = await saveFunnelBtn.evaluate((el) => {
            const st = window.getComputedStyle(el);
            return {
              color: st.color,
              fontWeight: st.fontWeight,
              fontSize: st.fontSize,
            };
          });
          if (
            saveFunnelStyle.color !== "rgb(31, 31, 31)" ||
            saveFunnelStyle.fontWeight !== "600" ||
            saveFunnelStyle.fontSize !== "12px"
          ) {
            throw new Error(
              `Save funnel style mismatch: ${JSON.stringify(saveFunnelStyle)}`,
            );
          }
          await convSection.locator('button', { hasText: "Cancel" }).click();
          await page.waitForTimeout(200);
        }
        captured.push(await saveShot(page, `conversions-funnel-${suffix}`));

        await convSection.locator('[role="tab"]', { hasText: "User" }).click();
        await convSection
          .locator("table[data-users] tbody tr")
          .first()
          .waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(500);
        if (vp.width <= 390) {
          const mobileUsersCheck = await page.evaluate(() => {
            const table = document.querySelector("table[data-users]");
            const scroller = table?.parentElement;
            const thead = table?.querySelector("thead");
            if (!table || !scroller || !thead) {
              return { ok: false, reason: "missing User table or scroller" };
            }
            const rows = Array.from(table.querySelectorAll("tbody tr"));
            const scrollerRect = scroller.getBoundingClientRect();
            const tableRect = table.getBoundingClientRect();
            const theadDisplay = window.getComputedStyle(thead).display;
            const rowClipped = rows.some((tr) => {
              const r = tr.getBoundingClientRect();
              return (
                r.left < -1 ||
                r.right > window.innerWidth + 1 ||
                r.top < scrollerRect.top - 1 ||
                r.bottom > scrollerRect.bottom + 1
              );
            });
            const traitClipped = Array.from(
              table.querySelectorAll("tbody td span"),
            ).some((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
            });
            return {
              ok:
                theadDisplay === "none" &&
                rows.length >= 5 &&
                scroller.scrollHeight <= scroller.clientHeight + 1 &&
                scroller.scrollWidth <= scroller.clientWidth + 1 &&
                tableRect.width <= window.innerWidth + 1 &&
                !rowClipped &&
                !traitClipped,
              theadDisplay,
              rowCount: rows.length,
              scrollHeight: scroller.scrollHeight,
              clientHeight: scroller.clientHeight,
              scrollWidth: scroller.scrollWidth,
              clientWidth: scroller.clientWidth,
              tableWidth: tableRect.width,
              rowClipped,
              traitClipped,
            };
          });
          if (!mobileUsersCheck.ok) {
            throw new Error(
              `Mobile 390x844 User stacked cards check failed (${theme}): ${JSON.stringify(mobileUsersCheck)}`,
            );
          }
        }
        captured.push(await saveShot(page, `conversions-user-${suffix}`));

        await convSection.locator('[role="tab"]', { hasText: "Journey" }).click();
        await page.waitForTimeout(500);
        captured.push(await saveShot(page, `conversions-journey-${suffix}`));

        const firstJourneyVisitorBtn = convSection
          .locator("tr[data-visitor-id] button")
          .first();
        await firstJourneyVisitorBtn.waitFor({ state: "visible", timeout: 10_000 });
        await firstJourneyVisitorBtn.click();
        const journeyDialog = page.locator('dialog[aria-label="Visitor journey"]');
        await journeyDialog.waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(500);
        captured.push(await saveShot(page, `conversions-drawer-${suffix}`));
        await journeyDialog.locator('button[aria-label="Close visitor journey"]').click();
        await journeyDialog.waitFor({ state: "hidden", timeout: 5_000 });

        const accountsSection = page.locator("#accounts-addon");
        await accountsSection.scrollIntoViewIfNeeded();
        await accountsSection.waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(500);
        const accountsBarRects = await accountsSection
          .locator(".recharts-bar-rectangle, .recharts-bar")
          .count();
        if (accountsBarRects !== 0) {
          throw new Error(
            `AccountsAddon must have 0 bar elements (${theme}/${vp.name}), got ${accountsBarRects}.`,
          );
        }
        captured.push(await saveShot(page, `accounts-addon-${suffix}`));

        const firstAccountRow = accountsSection.locator("tbody tr").first();
        await firstAccountRow.waitFor({ state: "visible", timeout: 10_000 });
        await firstAccountRow.click();
        const personDialog = page.locator('dialog[open][aria-label^="Person 360 profile"]');
        await personDialog.waitFor({ state: "visible", timeout: 10_000 });
        await personDialog.getByText("Account ID").waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(500);
        captured.push(await saveShot(page, `person360-drawer-${suffix}`));
        await personDialog.locator('button[aria-label="Close person profile"]').click();
        await personDialog.waitFor({ state: "hidden", timeout: 5_000 });

        await page.evaluate(() => window.scrollTo({ top: 0 }));
        await page.locator('button[data-dock="live"]').click();
        await page.locator("dialog[open]").waitFor({ state: "visible", timeout: 10_000 });
        await page.waitForTimeout(600);
        const hudButtonsOk = await page.evaluate(() => {
          const dialog = document.querySelector("dialog[open]");
          if (!dialog) return false;
          const buttons = Array.from(dialog.querySelectorAll("header button"));
          if (buttons.length === 0) return false;
          return buttons.every((btn) => {
            const b = btn.getBoundingClientRect();
            const svg = btn.querySelector("svg");
            if (!svg) return true;
            const s = svg.getBoundingClientRect();
            const dx = Math.abs((b.left + b.width / 2) - (s.left + s.width / 2));
            const dy = Math.abs((b.top + b.height / 2) - (s.top + s.height / 2));
            return dx <= 2.5 && dy <= 2.5;
          });
        });
        if (!hudButtonsOk) {
          throw new Error(`LiveMap HUD buttons not properly centered (${theme}/${vp.name}).`);
        }
        captured.push(await saveShot(page, `livemap-${suffix}`));
        await page.locator('dialog[open] button[aria-label="Close"]').click();
        await page.waitForTimeout(200);

        await page.locator('button[aria-label="Analytics settings"]').click();
        await page.locator("#site-settings-title").waitFor({ state: "visible", timeout: 10_000 });
        if (vp.width >= 1280) {
          const generalInputCheck = await page.evaluate(() => {
            const displayInput = document.querySelector('input[aria-label="Display name"]');
            const hostsInput = document.querySelector('input[aria-label="Allowed hostnames"]');
            if (!displayInput || !hostsInput) return { ok: false, reason: "missing inputs" };
            const dWidth = displayInput.getBoundingClientRect().width;
            const hWidth = hostsInput.getBoundingClientRect().width;
            return { ok: dWidth >= 260 && hWidth >= 260, dWidth, hWidth };
          });
          if (!generalInputCheck.ok) {
            throw new Error(`General settings inputs too narrow: ${JSON.stringify(generalInputCheck)}`);
          }
        }
        captured.push(await saveShot(page, `settings-general-${suffix}`));

        const openSettingsTab = async (key: string, label: string) => {
          if (vp.width < 768) {
            await page.locator('select[aria-label="Section"]').selectOption(key);
          } else {
            await page
              .locator('nav[aria-label="Website settings sections"] button')
              .filter({ hasText: label })
              .click();
          }
          await page.waitForTimeout(350);
        };

        await openSettingsTab("revenue", "Revenue");
        const connectCheck = await page.evaluate(() => {
          const connectBtn = Array.from(document.querySelectorAll("button")).find(
            (btn) => btn.textContent?.trim() === "Connect" && btn.disabled,
          );
          if (!connectBtn) return { ok: false, reason: "missing disabled Connect button" };
          const st = window.getComputedStyle(connectBtn);
          return { ok: st.opacity === "1", opacity: st.opacity };
        });
        if (!connectCheck.ok) {
          throw new Error(`Disabled Connect button failed opacity check: ${JSON.stringify(connectCheck)}`);
        }
        captured.push(await saveShot(page, `settings-revenue-${suffix}`));

        await openSettingsTab("team", "Team");
        if (vp.width >= 1280) {
          const teamRowCheck = await page.evaluate(() => {
            const emailEl = document.querySelector('input[aria-label="Teammate email"]');
            const roleEl = document.querySelector('select[aria-label="Teammate role"]');
            const inviteBtn = Array.from(document.querySelectorAll("button")).find(
              (btn) => btn.textContent?.trim() === "Invite",
            );
            if (!emailEl || !roleEl || !inviteBtn) return { ok: false, reason: "missing controls" };
            const r1 = emailEl.getBoundingClientRect();
            const r2 = roleEl.getBoundingClientRect();
            const r3 = inviteBtn.getBoundingClientRect();
            const tops = [r1.top, r2.top, r3.top];
            const sameRow = Math.max(...tops) - Math.min(...tops) < 12;
            const leftToRight = r1.right <= r2.left + 2 && r2.right <= r3.left + 2;
            const opacity = window.getComputedStyle(inviteBtn).opacity;
            return {
              ok: sameRow && leftToRight && inviteBtn.disabled && opacity === "1",
              sameRow,
              leftToRight,
              disabled: inviteBtn.disabled,
              opacity,
              tops,
            };
          });
          if (!teamRowCheck.ok) {
            throw new Error(`Team invite controls check failed: ${JSON.stringify(teamRowCheck)}`);
          }
        }
        captured.push(await saveShot(page, `settings-team-${suffix}`));

        await openSettingsTab("api", "API / MCP");
        captured.push(await saveShot(page, `settings-api-${suffix}`));

        await openSettingsTab("alerts", "Alerts");
        captured.push(await saveShot(page, `settings-alerts-${suffix}`));

        await openSettingsTab("widgets", "Widgets");
        captured.push(await saveShot(page, `settings-widgets-${suffix}`));

        await openSettingsTab("integrations", "Integrations");
        captured.push(await saveShot(page, `settings-integrations-${suffix}`));

        await openSettingsTab("exclusions", "Exclusions");
        const exclusionSelectCheck = await page.evaluate(() => {
          const sel = document.querySelector('select[aria-label="Countries"]');
          if (!sel) return { ok: false, reason: "missing Countries select" };
          const rect = sel.getBoundingClientRect();
          const st = window.getComputedStyle(sel);
          const addButtons = Array.from(document.querySelectorAll("button")).filter(
            (btn) => btn.textContent?.trim() === "Add" && btn.disabled,
          );
          const addOpacities = addButtons.map((btn) => window.getComputedStyle(btn).opacity);
          return {
            ok:
              Math.abs(rect.height - 32) <= 0.5 &&
              st.paddingRight === "32px" &&
              st.borderRadius === "8px" &&
              addButtons.length === 4 &&
              addOpacities.every((op) => op === "1"),
            height: rect.height,
            paddingRight: st.paddingRight,
            borderRadius: st.borderRadius,
            addCount: addButtons.length,
            addOpacities,
          };
        });
        if (!exclusionSelectCheck.ok) {
          throw new Error(
            `Exclusions select/disabled Add failed styling check (${theme}/${vp.name}): ${JSON.stringify(exclusionSelectCheck)}`,
          );
        }
        captured.push(await saveShot(page, `settings-exclusions-${suffix}`));

        await openSettingsTab("security", "Security");
        const deleteBtnCheck = await page.evaluate((checkRowLayout: boolean) => {
          const inputEl = document.querySelector('input[aria-label="Confirm website domain to delete"]');
          const deleteBtn = Array.from(document.querySelectorAll("button")).find(
            (btn) => btn.textContent?.trim() === "Delete website",
          ) as HTMLButtonElement | undefined;
          if (!inputEl || !deleteBtn) return { ok: false, reason: "missing Delete website controls" };
          const opacity = window.getComputedStyle(deleteBtn).opacity;
          const r1 = inputEl.getBoundingClientRect();
          const r2 = deleteBtn.getBoundingClientRect();
          const sameRow = Math.abs(r1.top - r2.top) < 8;
          const leftToRight = r1.right <= r2.left + 2;
          return {
            ok:
              deleteBtn.disabled &&
              opacity === "1" &&
              (!checkRowLayout || (sameRow && leftToRight)),
            disabled: deleteBtn.disabled,
            opacity,
            sameRow,
            leftToRight,
            top1: r1.top,
            top2: r2.top,
          };
        }, vp.width >= 1280);
        if (!deleteBtnCheck.ok) {
          throw new Error(`Security Delete website check failed (${theme}/${vp.name}): ${JSON.stringify(deleteBtnCheck)}`);
        }
        captured.push(await saveShot(page, `settings-security-${suffix}`));

        await page.goto(`${baseUrl}/onboarding`, { waitUntil: "domcontentloaded" });
        await page.locator("h1").filter({ hasText: /Workspace setup/i }).waitFor({
          state: "visible",
          timeout: 15_000,
        });
        await page.getByRole("tab", { name: "Expo" }).click();
        await page.getByText("@datafest/sdk/react-native").waitFor({
          state: "visible",
          timeout: 10_000,
        });
        await page.getByText("createReactNativeClient").waitFor({
          state: "visible",
          timeout: 10_000,
        });
        await page.getByRole("tab", { name: "Next.js" }).click();
        await page.evaluate((t: string) => {
          window.localStorage.setItem("datafest.theme", t);
          if (document.documentElement) {
            document.documentElement.dataset.theme = t;
          }
          window.dispatchEvent(new CustomEvent("datafest:theme-sync", { detail: t }));
        }, theme);
        await page.waitForTimeout(400);
        captured.push(await saveShot(page, `onboarding-${suffix}`));

        await assertNoBadRequests(errors, badResponses, `${theme}/${vp.name}`);
        await page.close();
      }
    }

    for (const funnelSpec of [
      {
        name: "Pricing to Checkout",
        steps: [
          { name: "Pricing", kind: "pageview", value: "/pricing" },
          { name: "Payment", kind: "goal", value: "@payment" },
        ],
      },
      {
        name: "Docs to Signup",
        steps: [
          { name: "Docs", kind: "pageview", value: "/docs" },
          { name: "Signup", kind: "goal", value: "signup_started" },
        ],
      },
      {
        name: "Referral Activation",
        steps: [
          { name: "Home", kind: "pageview", value: "/" },
          { name: "Activated", kind: "goal", value: "onboarding_completed" },
        ],
      },
    ]) {
      const fRes = await context.request.post(
        `${baseUrl}/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}/funnels`,
        { data: funnelSpec },
      );
      if (!fRes.ok()) {
        throw new Error(`Failed creating mobile verify funnel "${funnelSpec.name}": ${fRes.status()} ${await fRes.text()}`);
      }
    }

    const mobileFunnelErrors: string[] = [];
    const mobileFunnelBad: Array<{ url: string; status: number }> = [];
    const mobileFunnelPage = await context.newPage();
    attachTelemetry(mobileFunnelPage, mobileFunnelErrors, mobileFunnelBad);
    await mobileFunnelPage.setViewportSize({ width: 390, height: 844 });
    await mobileFunnelPage.addInitScript(() => {
      window.localStorage.setItem("datafest.theme", "dark");
      if (document.documentElement) {
        document.documentElement.dataset.theme = "dark";
      }
    });
    await mobileFunnelPage.goto(
      `${baseUrl}/?websiteId=${encodeURIComponent(seededWebsiteId)}&period=Last+30+days`,
      { waitUntil: "domcontentloaded" },
    );
    const mobileConvSection = mobileFunnelPage.locator('section[aria-label="Conversions and visitor journeys"]');
    await mobileConvSection.scrollIntoViewIfNeeded();
    await mobileConvSection.locator('[role="tab"]', { hasText: "Funnel" }).click();
    await mobileFunnelPage.waitForFunction(() => {
      const aside = document.querySelector('aside[aria-label="Choose funnel"]');
      return aside ? aside.querySelectorAll("button[aria-pressed]").length >= 5 : false;
    }, { timeout: 10_000 });
    const mobileFunnelCheck = await mobileFunnelPage.evaluate(() => {
      const aside = document.querySelector('aside[aria-label="Choose funnel"]');
      if (!aside) return { ok: false, reason: "missing funnelChooser aside" };
      const buttons = Array.from(aside.querySelectorAll("button[aria-pressed]"));
      const scroller = buttons[0]?.parentElement;
      const addBtn = aside.querySelector('button[aria-label="Add funnel"]');
      const manageSummary = aside.querySelector('summary[aria-label="Manage funnel"]');
      if (!scroller || !addBtn || !manageSummary) {
        return { ok: false, reason: "missing scroller/addBtn/manageSummary" };
      }
      const scrollerStyle = window.getComputedStyle(scroller);
      const asideRect = aside.getBoundingClientRect();
      const addRect = addBtn.getBoundingClientRect();
      const manageRect = manageSummary.getBoundingClientRect();
      const btnStats = buttons.map((btn) => {
        const bRect = btn.getBoundingClientRect();
        const strong = btn.querySelector("strong");
        const sRect = strong?.getBoundingClientRect();
        return {
          text: strong?.textContent?.trim() ?? "",
          btnWidth: bRect.width,
          strongWidth: sRect?.width ?? 0,
        };
      });
      const overflowingAttr = scroller.getAttribute("data-overflowing");
      return {
        ok:
          buttons.length >= 5 &&
          overflowingAttr === "true" &&
          scroller.scrollWidth > scroller.clientWidth &&
          scrollerStyle.overflowX === "auto" &&
          scrollerStyle.boxShadow !== "none" &&
          btnStats.every((s) => s.btnWidth >= 112 && s.strongWidth >= 60 && s.text.length > 3) &&
          addRect.right <= window.innerWidth + 1 &&
          manageRect.right <= addRect.left + 2 &&
          Math.abs(addRect.top - asideRect.top) < 30,
        buttonCount: buttons.length,
        overflowingAttr,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
        overflowX: scrollerStyle.overflowX,
        boxShadow: scrollerStyle.boxShadow,
        addRect,
        manageRect,
        asideTop: asideRect.top,
        btnStats,
      };
    });
    if (!mobileFunnelCheck.ok) {
      throw new Error(`5-funnel 390x844 chooser check failed: ${JSON.stringify(mobileFunnelCheck)}`);
    }
    captured.push(await saveShot(mobileFunnelPage, "conversions-funnel-5funnels-dark-mobile-390.png"));
    await assertNoBadRequests(mobileFunnelErrors, mobileFunnelBad, "mobile-390-5-funnels");
    await mobileFunnelPage.close();

    const flowErrors: string[] = [];
    const flowBad: Array<{ url: string; status: number }> = [];
    const flowPage = await context.newPage();
    attachTelemetry(flowPage, flowErrors, flowBad);

    const oauthRegRes = await flowPage.request.post(`${baseUrl}/api/oauth/register`, {
      data: {
        client_name: "Verify MCP Client",
        redirect_uris: ["https://client.example.test/cb"],
        scope: "analytics:read offline_access",
      },
    });
    if (!oauthRegRes.ok()) {
      throw new Error(`OAuth register failed: ${oauthRegRes.status()}`);
    }
    const oauthClient = (await oauthRegRes.json()) as { client_id: string };
    await flowPage.route("https://client.example.test/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<html><body>OAuth Authorized</body></html>",
      }),
    );
    const oauthStartUrl =
      `${baseUrl}/oauth/authorize?client_id=${encodeURIComponent(oauthClient.client_id)}` +
      `&redirect_uri=${encodeURIComponent("https://client.example.test/cb")}` +
      `&response_type=code&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM` +
      `&code_challenge_method=S256&state=verify_state&scope=analytics:read`;
    await flowPage.goto(oauthStartUrl, { waitUntil: "domcontentloaded" });
    await flowPage.getByRole("button", { name: "Approve" }).waitFor({
      state: "visible",
      timeout: 15_000,
    });
    const [oauthPostRes] = await Promise.all([
      flowPage.waitForResponse(
        (res) =>
          res.url().endsWith("/api/oauth/authorize") &&
          res.request().method() === "POST",
      ),
      flowPage.getByRole("button", { name: "Approve" }).click(),
    ]);
    if (oauthPostRes.status() !== 200) {
      throw new Error(`OAuth POST authorize failed: ${oauthPostRes.status()}`);
    }
    await flowPage.waitForURL(
      (u) => u.origin === "https://client.example.test" && u.searchParams.has("code"),
      { timeout: 10_000 },
    );
    const cbUrl = new URL(flowPage.url());
    if (
      !cbUrl.searchParams.get("code")?.startsWith("df_code_") ||
      cbUrl.searchParams.get("state") !== "verify_state"
    ) {
      throw new Error(`Unexpected OAuth callback URL: ${flowPage.url()}`);
    }

    await flowPage.goto(
      `${baseUrl}/?websiteId=${encodeURIComponent(seededWebsiteId)}&settings=general`,
      { waitUntil: "domcontentloaded" },
    );
    await flowPage.locator('select[aria-label="#1 KPI"]').waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await flowPage.locator('input[aria-label="Display name"]').fill("Demo Analytics");
    await flowPage.getByRole("button", { name: "Save changes" }).click();
    await flowPage.getByText("General settings saved.").waitFor({
      state: "visible",
      timeout: 10_000,
    });
    if ((await flowPage.getByRole("button", { name: "Confirm KPI" }).count()) !== 0) {
      throw new Error("Saving unchanged #1 KPI must NOT open Confirm #1 KPI modal.");
    }
    await flowPage.locator('select[aria-label="#1 KPI"]').selectOption("sessions");
    await flowPage.getByRole("button", { name: "Save changes" }).click();
    await flowPage.getByRole("button", { name: "Confirm KPI" }).waitFor({
      state: "visible",
      timeout: 10_000,
    });
    const [prefPatchRes, sitePatchRes] = await Promise.all([
      flowPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}/preferences`) &&
          res.request().method() === "PATCH",
      ),
      flowPage.waitForResponse(
        (res) =>
          res.url().endsWith(`/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}`) &&
          res.request().method() === "PATCH",
      ),
      flowPage.getByRole("button", { name: "Confirm KPI" }).click(),
    ]);
    if (prefPatchRes.status() !== 200 || sitePatchRes.status() !== 200) {
      throw new Error(
        `KPI confirm returned non-200: prefs=${prefPatchRes.status()}, site=${sitePatchRes.status()}`,
      );
    }
    await flowPage.locator('select[aria-label="#1 KPI"]').selectOption("visitors");
    await flowPage.getByRole("button", { name: "Save changes" }).click();
    await flowPage.getByRole("button", { name: "Confirm KPI" }).waitFor({
      state: "visible",
      timeout: 10_000,
    });
    await flowPage.getByRole("button", { name: "Confirm KPI" }).click();
    await flowPage.getByRole("button", { name: "Confirm KPI" }).waitFor({
      state: "hidden",
      timeout: 10_000,
    });
    await flowPage.getByRole("button", { name: "Back" }).click();
    await flowPage.locator('[aria-label="Key metrics"]').waitFor({ state: "visible", timeout: 10_000 });
    const [themePrefRes] = await Promise.all([
      flowPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}/preferences`) &&
          res.request().method() === "PATCH",
      ),
      flowPage.locator('button[aria-label="Toggle color theme"]').click(),
    ]);
    if (themePrefRes.status() !== 200) {
      throw new Error(`Theme save after KPI confirm failed with status ${themePrefRes.status()}`);
    }

    await flowPage.goto(
      `${baseUrl}/?websiteId=${encodeURIComponent(seededWebsiteId)}&settings=widgets`,
      { waitUntil: "domcontentloaded" },
    );
    await flowPage.locator('input[aria-label="Public share slug"]').waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await flowPage.locator('input[aria-label="Public share slug"]').fill("pw-only");
    await flowPage.getByRole("button", { name: "Save slug" }).click();
    await flowPage.getByText("Share slug saved.").waitFor({ state: "visible", timeout: 10_000 });
    await flowPage.locator('input[aria-label="Public share password"]').fill("verify-secret-42");
    await flowPage.getByRole("button", { name: "Set password" }).click();
    await flowPage.getByText("Share password updated.").waitFor({ state: "visible", timeout: 10_000 });

    const unauthContext = await browser.newContext();
    const pwErrors: string[] = [];
    const pwBad: Array<{ url: string; status: number }> = [];
    let pwUnlocked = false;
    const pwPage = await unauthContext.newPage();
    attachTelemetry(pwPage, pwErrors, pwBad, (info) => {
      if (!pwUnlocked) {
        if (info.kind === "response" && info.url?.includes("/api/dashboard/public/pw-only") && info.status === 401) {
          return true;
        }
        if (info.kind === "console" && info.text?.includes("401")) {
          return true;
        }
      }
      return false;
    });
    await pwPage.goto(`${baseUrl}/share/pw-only`, { waitUntil: "domcontentloaded" });
    await pwPage.getByPlaceholder("Enter password").waitFor({ state: "visible", timeout: 15_000 });
    const unauthMetricCount = await pwPage.locator('[aria-label="Key metrics"]').count();
    if (unauthMetricCount !== 0) {
      throw new Error(`Expected unauthenticated /share/pw-only to block metrics, found ${unauthMetricCount}.`);
    }
    await pwPage.getByPlaceholder("Enter password").fill("wrong-password");
    await pwPage.getByRole("button", { name: "Unlock dashboard" }).click();
    await pwPage.getByText("Incorrect password. Try again.").waitFor({ state: "visible", timeout: 10_000 });
    if ((await pwPage.locator('[aria-label="Key metrics"]').count()) !== 0) {
      throw new Error("Wrong password on /share/pw-only must not unlock metrics.");
    }
    pwUnlocked = true;
    await pwPage.getByPlaceholder("Enter password").fill("verify-secret-42");
    await pwPage.getByRole("button", { name: "Unlock dashboard" }).click();
    await pwPage.locator('[aria-label="Key metrics"] button[data-metric]').first().waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await assertNoBadRequests(pwErrors, pwBad, "public-share-password");
    await pwPage.close();
    await unauthContext.close();

    await flowPage.getByRole("button", { name: "Clear" }).click();
    await flowPage.getByText("Share password cleared.").waitFor({ state: "visible", timeout: 10_000 });
    await flowPage.locator('input[aria-label="Public share slug"]').fill("demo-share");
    await flowPage.getByRole("button", { name: "Save slug" }).click();
    await flowPage.getByText("Share slug saved.").waitFor({ state: "visible", timeout: 10_000 });

    await flowPage.getByRole("button", { name: "Rotate share token" }).waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await flowPage.getByRole("button", { name: "Rotate share token" }).click();
    const shareAnchor = flowPage.getByRole("link", { name: "Open share link" });
    await shareAnchor.waitFor({ state: "visible", timeout: 10_000 });
    await flowPage.waitForFunction(() => {
      const link = Array.from(document.querySelectorAll("a")).find(
        (el) => el.textContent?.trim() === "Open share link",
      );
      return Boolean(link?.getAttribute("href")?.includes("#token="));
    });
    const shareHref = await shareAnchor.getAttribute("href");
    if (!shareHref || !shareHref.includes("#token=") || shareHref.includes("?token=")) {
      throw new Error(`Expected #token= fragment on Open share link href, got: ${shareHref}`);
    }
    if (emptyWebsiteId) {
      for (let i = 0; i < 25; i++) {
        const alertRes = await flowPage.request.post(
          `${baseUrl}/api/dashboard/websites/${encodeURIComponent(emptyWebsiteId)}/alerts`,
          {
            data: {
              name: `Verify Cap Alert ${i + 1}`,
              trigger: "capture",
              destinationType: "email",
              recipients: ["alerts@datafest.test"],
              message: "Conversion threshold notification for verification.",
              enabled: true,
            },
          },
        );
        if (!alertRes.ok()) {
          throw new Error(`Failed creating cap alert ${i + 1}: ${alertRes.status()} ${await alertRes.text()}`);
        }
      }
      await flowPage.goto(
        `${baseUrl}/?websiteId=${encodeURIComponent(emptyWebsiteId)}&settings=alerts`,
        { waitUntil: "domcontentloaded" },
      );
      const createAlertBtn = flowPage.getByRole("button", { name: "Create alert" });
      await createAlertBtn.waitFor({ state: "visible", timeout: 10_000 });
      const alertBtnCheck = await createAlertBtn.evaluate((el) => {
        const btn = el as HTMLButtonElement;
        return {
          disabled: btn.disabled,
          opacity: window.getComputedStyle(btn).opacity,
        };
      });
      if (!alertBtnCheck.disabled || alertBtnCheck.opacity !== "1") {
        throw new Error(`Disabled Create alert button failed check: ${JSON.stringify(alertBtnCheck)}`);
      }
    }

    await assertNoBadRequests(flowErrors, flowBad, "oauth-and-share-settings");
    await flowPage.close();

    const shareErrors: string[] = [];
    const shareBad: Array<{ url: string; status: number }> = [];
    const sharePage = await context.newPage();
    attachTelemetry(sharePage, shareErrors, shareBad);
    await sharePage.setViewportSize({ width: 1280, height: 900 });
    await sharePage.addInitScript(() => {
      window.localStorage.setItem("datafest.theme", "dark");
    });
    await sharePage.goto(shareHref, { waitUntil: "domcontentloaded" });
    await sharePage.locator('[aria-label="Key metrics"] button[data-metric]').first().waitFor({
      state: "visible",
      timeout: 15_000,
    });
    const strippedShareUrl = new URL(sharePage.url());
    if (strippedShareUrl.hash !== "" || strippedShareUrl.searchParams.has("token")) {
      throw new Error(`Expected #token= to be stripped from URL, got: ${sharePage.url()}`);
    }
    const shareContrast = await sharePage.evaluate(() => {
      const parseRgba = (raw: string): [number, number, number, number] => {
        const m = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) return [0, 0, 0, 0];
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      };
      const effectiveBg = (el: Element): [number, number, number] => {
        let cur: Element | null = el;
        while (cur) {
          const [r, g, b, a] = parseRgba(window.getComputedStyle(cur).backgroundColor);
          if (a > 0.1) return [r, g, b];
          cur = cur.parentElement;
        }
        return [31, 31, 31];
      };
      const luminance = ([r, g, b]: [number, number, number]) => {
        const chan = [r, g, b].map((c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * chan[0]! + 0.7152 * chan[1]! + 0.0722 * chan[2]!;
      };
      const contrastRatio = (fg: [number, number, number], bg: [number, number, number]) => {
        const l1 = luminance(fg);
        const l2 = luminance(bg);
        const hi = Math.max(l1, l2);
        const lo = Math.min(l1, l2);
        return (hi + 0.05) / (lo + 0.05);
      };
      const pill = document.querySelector('button[aria-label^="Active website"]');
      if (!pill) return { ok: false, reason: "missing site pill" };
      const st = window.getComputedStyle(pill);
      const [r, g, b] = parseRgba(st.color);
      const bg = effectiveBg(pill);
      const ratio = contrastRatio([r, g, b], bg);
      return {
        ok: ratio >= 4.5 && st.cursor === "default",
        ratio,
        color: st.color,
        bg,
        cursor: st.cursor,
      };
    });
    if (!shareContrast.ok) {
      throw new Error(`Public share domain pill failed contrast/cursor check: ${JSON.stringify(shareContrast)}`);
    }
    captured.push(await saveShot(sharePage, "public-share-dark-desktop-1280.png"));
    await sharePage.close();

    const longSiteTitle = "Acme Super Long Enterprise SaaS Analytics Workspace Title 2026";
    const renameShareRes = await context.request.patch(
      `${baseUrl}/api/dashboard/websites/${encodeURIComponent(seededWebsiteId)}`,
      { data: { name: longSiteTitle } },
    );
    if (!renameShareRes.ok()) {
      throw new Error(`Failed renaming seeded site for Public Share mobile test: ${renameShareRes.status()}`);
    }
    const mobileSharePage = await context.newPage();
    attachTelemetry(mobileSharePage, shareErrors, shareBad);
    await mobileSharePage.setViewportSize({ width: 390, height: 844 });
    await mobileSharePage.addInitScript(() => {
      window.localStorage.setItem("datafest.theme", "dark");
    });
    await mobileSharePage.goto(shareHref, { waitUntil: "domcontentloaded" });
    await mobileSharePage.locator('[aria-label="Key metrics"] button[data-metric]').first().waitFor({
      state: "visible",
      timeout: 15_000,
    });
    await mobileSharePage.getByText(longSiteTitle).waitFor({ state: "visible", timeout: 10_000 });
    const mobileShareHeaderCheck = await mobileSharePage.evaluate((title: string) => {
      const header = document.querySelector("main > header");
      const themeBtn = header?.querySelector('button[aria-label="Toggle color theme"]');
      const brand = header?.querySelector("span");
      const badge = Array.from(header?.querySelectorAll("span") ?? []).find(
        (el) => el.textContent?.trim() === title,
      );
      if (!header || !themeBtn || !brand || !badge) {
        return { ok: false, reason: "missing header/brand/badge/themeBtn" };
      }
      const bRect = brand.getBoundingClientRect();
      const sRect = badge.getBoundingClientRect();
      const tRect = themeBtn.getBoundingClientRect();
      const st = window.getComputedStyle(badge);
      return {
        ok:
          Math.abs(bRect.top - tRect.top) < 12 &&
          Math.abs(sRect.top - tRect.top) < 12 &&
          tRect.right <= window.innerWidth + 1 &&
          sRect.right <= tRect.left + 2 &&
          badge.scrollWidth > badge.clientWidth &&
          st.textOverflow === "ellipsis" &&
          st.whiteSpace === "nowrap" &&
          st.overflowX === "hidden",
        brandTop: bRect.top,
        badgeTop: sRect.top,
        themeTop: tRect.top,
        badgeRight: sRect.right,
        themeLeft: tRect.left,
        themeRight: tRect.right,
        scrollWidth: badge.scrollWidth,
        clientWidth: badge.clientWidth,
        textOverflow: st.textOverflow,
      };
    }, longSiteTitle);
    if (!mobileShareHeaderCheck.ok) {
      throw new Error(
        `Public share 390x844 long-title single-row header check failed: ${JSON.stringify(mobileShareHeaderCheck)}`,
      );
    }
    captured.push(await saveShot(mobileSharePage, "public-share-dark-mobile-390.png"));

    await assertNoBadRequests(shareErrors, shareBad, "public-share");
    await mobileSharePage.close();

    console.log(
      JSON.stringify(
        {
          ok: true,
          capturedCount: captured.length,
          screenshotsDir: SCREENSHOT_DIR,
          sampleFiles: captured.slice(0, 12),
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 400));
      if (!serverProc.killed) {
        serverProc.kill("SIGKILL");
      }
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
