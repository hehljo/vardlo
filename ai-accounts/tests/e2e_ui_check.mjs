#!/usr/bin/env node
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const META = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../project_meta.json"), "utf8"));
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require("/root/.nvm/versions/node/v24.10.0/lib/node_modules/playwright"));
}

const URL_TARGET = process.env.AI_UI_TEST_URL || "http://127.0.0.1:8899";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const browser = await chromium.launch();
  const errors = [];
  const failedRequests = [];

  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 420 }, locale: "de-DE" });
    const page = await context.newPage();
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console: ${m.text()}`);
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("response", (r) => {
      if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
    });

    await page.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.getByText(META.brandName, { exact: true }).first().waitFor({ state: "visible", timeout: 10000 });
    const bodyText = await page.locator("body").innerText();
    assert(!bodyText.includes(META.legacyName), `Legacy-Markenname '${META.legacyName}' in gerenderter UI gefunden`);

    // 0. Hilfe-Dialog prüfen (nur echte Hilfe-Themen, Sprung ins Snippet-Menü fürs Multi-Account-Prompt)
    await page.getByRole("button", { name: "Hilfe & Einrichtung" }).click();
    await page.getByText("Multi-Account-Einrichtung", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    assert((await page.getByText("README-MULTIACCOUNT.md").count()) === 0, "Multi-Account-Prompt gehört zu Snippets, nicht in Hilfe");
    const authHelpBtn = page.locator("button[aria-expanded]", { hasText: "Anmeldung, Zugang & Passwort-Reset" }).first();
    const initialAuthHelpOpen = await authHelpBtn.getAttribute("aria-expanded");
    const toggledAuthHelpOpen = initialAuthHelpOpen === "true" ? "false" : "true";
    await authHelpBtn.click();
    assert((await authHelpBtn.getAttribute("aria-expanded")) === toggledAuthHelpOpen, "Hilfe-Abschnitt ließ sich nicht umschalten");
    await authHelpBtn.click();
    assert((await authHelpBtn.getAttribute("aria-expanded")) === initialAuthHelpOpen, "Hilfe-Abschnitt ließ sich nicht zurückschalten");
    const multiHelpBtn = page.locator("button[aria-expanded]", { hasText: "Multi-Account-Einrichtung" }).first();
    const multiInitiallyClosed = (await multiHelpBtn.getAttribute("aria-expanded")) !== "true";
    if (multiInitiallyClosed) {
      await multiHelpBtn.click();
    }
    await page.getByRole("button", { name: "KI-Prompt in Snippets öffnen" }).click();
    await page.getByText("Multi-Account-Einrichtung (Windows, macOS & Linux) — KI-Prompt").waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Schließen" }).click();
    if (multiInitiallyClosed) {
      await page.getByRole("button", { name: "Hilfe & Einrichtung" }).click();
      await page.locator("button[aria-expanded]", { hasText: "Multi-Account-Einrichtung" }).first().click();
      await page.getByRole("button", { name: "Schließen" }).click();
    }

    // 0b. Snippet-Manager im Header testen (anlegen, kopieren, umbenennen, löschen)
    await page.getByRole("button", { name: "Snippets" }).click();
    await page.getByRole("button", { name: "Neues Snippet" }).click();
    await page.getByPlaceholder("Titel (z. B. Docker Cleanup oder SSH Tunnel)").fill("E2E Snippet");
    await page.getByPlaceholder("Code oder Befehl einfügen …").fill("echo e2e-ok");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByRole("button", { name: "Snippet E2E Snippet kopieren" }).click();
    await page.getByRole("button", { name: "Snippet E2E Snippet bearbeiten" }).click();
    await page.getByPlaceholder("Titel").fill("E2E Snippet Renamed");
    await page.getByRole("button", { name: "Speichern" }).click();
    await page.getByRole("button", { name: "Snippet E2E Snippet Renamed löschen" }).click();
    await page.getByRole("button", { name: "Löschen von E2E Snippet Renamed bestätigen" }).click();
    await page.getByRole("button", { name: "Schließen" }).click();

    // 0c. Zugang-Dialog: Passwort-vergessen-SSH-Hinweis prüfen
    await page.getByRole("button", { name: "Zugang ändern" }).click();
    await page.getByRole("button", { name: "Bisheriges Passwort vergessen?" }).click();
    await page.locator("code", { hasText: "reset-password.mjs" }).first().waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Reset-Befehl kopieren" }).click();
    await page.getByRole("button", { name: "Schließen" }).click();

    // 1. VPS-Festplattenauslastung auf Übersicht prüfen + Konto-Pfeil-Wechsel auf Kachel testen
    await page.getByText("Systempartition").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByText(/^Reset:\s+\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2}$/).first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByText(/^(Reset-Guthaben bis|Reset:)\s+\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2}$/).nth(1).waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("link", { name: "Data: codex-reset.com" }).first().waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("link", { name: "Data: claude-resets.com" }).first().waitFor({ state: "visible", timeout: 5000 });
    const nextAgyBtn = page.getByRole("button", { name: "Nächstes Antigravity-Konto" });
    await nextAgyBtn.waitFor({ state: "visible", timeout: 10000 });
    await nextAgyBtn.click();
    // Seite darf durch Klick auf den Pfeil NICHT die Übersicht verlassen, sondern muss Konto wechseln:
    await page.getByText("Übersicht", { exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Vorheriges Antigravity-Konto" }).click();

    // 1a. Copy-Button für Startbefehl neben Kontoname auf Hauptübersicht testen (darf Übersicht nicht verlassen)
    const copyOverviewBtn = page.locator('button[aria-label^="Startbefehl für Antigravity "]').first();
    await copyOverviewBtn.waitFor({ state: "visible", timeout: 5000 });
    const copyTitle = await copyOverviewBtn.getAttribute("title");
    assert(copyTitle && copyTitle.includes("agy-p "), `Unerwarteter Startbefehl auf Kachel: ${copyTitle}`);
    await copyOverviewBtn.click();
    await page.getByText("Übersicht", { exact: true }).waitFor({ state: "visible", timeout: 5000 });

    // 1b. Flexible Dashboard-Anordnung testen (verschieben, Breite, Reload-Persistenz & Wiederherstellung)
    const prevLayout = await page.evaluate(async () => (await fetch("/api/layout")).json());
    await page.getByRole("button", { name: "Anordnen" }).click();
    await page.getByRole("button", { name: "VPS nach unten" }).click();
    await page.getByRole("button", { name: "VPS Breite umschalten" }).click();
    await page.getByRole("button", { name: "Fertig" }).click();
    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    const lyRes = await page.evaluate(async () => (await fetch("/api/layout")).json());
    assert(
      JSON.stringify(lyRes.order) !== JSON.stringify(prevLayout.order) ||
        JSON.stringify(lyRes.wide) !== JSON.stringify(prevLayout.wide),
      `Layout-Änderung nicht persistiert: ${JSON.stringify(lyRes)}`
    );
    await page.evaluate(async (orig) => {
      await fetch("/api/layout", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orig),
      });
    }, prevLayout);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });

    // 1c. Universelle Module, Darstellungs- & Sprachumschalter (DE/EN) & Endpunkt-Dialog prüfen (inkl. Anlegen & direktes Löschen aus Module-Dialog)
    await page.getByRole("button", { name: "Module konfigurieren" }).click();
    await page.getByText("Module verwalten").waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Dunkel", exact: true }).click();
    assert(await page.evaluate(() => document.documentElement.classList.contains("dark")), "Dark-Theme-Klasse wurde nicht gesetzt");
    await page.getByRole("button", { name: "Hell", exact: true }).click();
    assert(await page.evaluate(() => document.documentElement.classList.contains("light")), "Light-Theme-Klasse wurde nicht gesetzt");
    await page.getByRole("group", { name: "Darstellung" }).getByRole("button", { name: "System", exact: true }).click();

    assert((await page.evaluate(() => document.documentElement.lang)) === "de", "Initiale Browser-Sprache DE wurde nicht gesetzt");
    await page.getByRole("group", { name: "Sprache" }).getByRole("button", { name: "English", exact: true }).click();
    await page.getByText("Manage modules").waitFor({ state: "visible", timeout: 5000 });
    assert((await page.evaluate(() => document.documentElement.lang)) === "en", "<html lang> wechselte nicht auf en");
    assert((await page.title()).includes("Vardlo"), `Unerwarteter EN-Seitentitel: ${await page.title()}`);
    await page.getByRole("group", { name: "Language" }).getByRole("button", { name: "System", exact: true }).click();
    await page.getByText("Module verwalten").waitFor({ state: "visible", timeout: 5000 });
    assert((await page.evaluate(() => document.documentElement.lang)) === "de", "<html lang> kehrte nicht auf de zurück");
    await page.getByRole("button", { name: "Endpunkt hinzufügen" }).waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Endpunkt hinzufügen" }).click();
    await page.getByText("Endpunkt hinzufügen").waitFor({ state: "visible", timeout: 5000 });
    await page.getByPlaceholder("z.B. Homeserver, Pi oder Workstation").fill("E2E TestPi");
    await page.getByPlaceholder("z.B. 100.64.0.10 oder homeserver").fill("127.0.0.1");
    await page.locator('input[type="number"]').fill("9");
    await page.getByRole("button", { name: "Verbindung testen" }).click();
    await page.getByText("SSH abgelehnt", { exact: false }).waitFor({ state: "visible", timeout: 10000 });
    await page.locator('input[type="number"]').fill("22");
    await page.getByPlaceholder("z.B. 100.64.0.10 oder homeserver").fill("100.64.0.250");
    const addEpSubmit = page.getByRole("button", { name: "Hinzufügen" });
    await addEpSubmit.scrollIntoViewIfNeeded();
    assert(await addEpSubmit.isVisible(), "Endpunkt Hinzufügen-Button nicht sichtbar");
    await addEpSubmit.click();
    await page.getByText("E2E TestPi").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Module konfigurieren" }).click();
    await page.getByRole("button", { name: "E2E TestPi entfernen" }).click();
    await page.getByRole("button", { name: "Löschen", exact: true }).click();
    await page.getByRole("button", { name: "E2E TestPi entfernen" }).waitFor({ state: "detached", timeout: 5000 });

    // 1d. macOS & Windows Endpunkt-Typen im UI prüfen (Windows blendet Dateien-Button aus)
    await page.getByRole("button", { name: "Endpunkt hinzufügen" }).click();
    await page.getByRole("button", { name: "macOS", exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Windows", exact: true }).click();
    await page.getByPlaceholder("z.B. Homeserver, Pi oder Workstation").fill("E2E TestWin");
    await page.getByPlaceholder("z.B. 100.64.0.10 oder homeserver").fill("100.64.0.251");
    const addWinSubmit = page.getByRole("button", { name: "Hinzufügen" });
    await addWinSubmit.scrollIntoViewIfNeeded();
    await addWinSubmit.click();
    await page.getByText("E2E TestWin").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByText("E2E TestWin").first().click();
    await page.getByRole("button", { name: "Modul", exact: true }).waitFor({ state: "visible", timeout: 5000 });
    assert((await page.getByRole("button", { name: "Dateien" }).count()) === 0, "Windows-Detailansicht darf keinen Dateien-Button zeigen");
    await page.getByRole("button", { name: "Zurück" }).click();
    await page.getByRole("button", { name: "Module konfigurieren" }).click();
    await page.getByRole("button", { name: "E2E TestWin entfernen" }).click();
    await page.getByRole("button", { name: "Löschen", exact: true }).click();
    await page.getByRole("button", { name: "E2E TestWin entfernen" }).waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("Escape");

    // 2. VPS-Detailansicht prüfen (Systempartition & Modul-Button müssen dort erscheinen)
    await page.getByText("VPS", { exact: true }).first().click();
    await page.getByText("Speicher freigeben").waitFor({ state: "visible", timeout: 10000 });
    await page.getByText("Systempartition").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Modul", exact: true }).waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Zurück" }).click();

    // 2b. Proxmox-Modul prüfen (falls aktuell wach/erreichbar)
    await page.getByText("Proxmox", { exact: true }).first().click();
    await page.waitForTimeout(800);
    const pveUp = await page.getByText("Speicher (", { exact: false }).isVisible().catch(() => false);
    if (pveUp) {
      await page.getByRole("button", { name: "Apps prüfen" }).waitFor({ state: "visible", timeout: 5000 });
      await page.getByText("Erkannte Apps").first().waitFor({ state: "visible", timeout: 25000 });
      await page.locator('a[target="_blank"][href^="http"]').first().waitFor({ state: "visible", timeout: 10000 });
      const appUpdateBtn = page.getByRole("button", { name: /^Update auf / }).first();
      if (await appUpdateBtn.count()) {
        await appUpdateBtn.click();
        await page.getByRole("dialog").getByText("aktualisieren", { exact: false }).first().waitFor({ state: "visible", timeout: 5000 });
        await page.getByRole("button", { name: "Abbrechen" }).click();
      }
      for (const label of ["Laufend", "Gestoppt", "Alle"]) {
        await page.locator("button", { hasText: label }).first().click();
      }
    } else {
      await page.getByText("Proxmox", { exact: true }).first().waitFor({ state: "visible", timeout: 5000 });
    }
    await page.getByRole("button", { name: "Modul", exact: true }).click();
    await page.getByText("Proxmox-Modul konfigurieren").waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Abbrechen" }).click();
    await page.getByRole("button", { name: "Zurück" }).click();

    // 2c. DiskStation-Apps prüfen (Kachel öffnen, Apps-Sektion, URLs, Filter & Abbrechen im Update-Dialog)
    await page.getByText("DiskStation", { exact: true }).first().click();
    await page.getByText("Speicher freigeben").waitFor({ state: "visible", timeout: 15000 });
    await page.locator('button[aria-expanded]', { hasText: "Apps" }).first().waitFor({ state: "visible", timeout: 25000 });
    await page.getByRole("button", { name: "Apps prüfen" }).waitFor({ state: "visible", timeout: 5000 });
    await page.locator('a[target="_blank"][href^="http"]').first().waitFor({ state: "visible", timeout: 10000 });
    const dsUpdateBtn = page.getByRole("button", { name: /^Update( auf )?/ }).first();
    if (await dsUpdateBtn.count()) {
      await dsUpdateBtn.click();
      await page.getByRole("dialog").getByText("aktualisieren", { exact: false }).first().waitFor({ state: "visible", timeout: 5000 });
      await page.getByRole("button", { name: "Abbrechen" }).click();
    }
    for (const label of ["Laufend", "Gestoppt", "Alle"]) {
      const filterBtn = page.locator("button", { hasText: label }).first();
      if (await filterBtn.count()) await filterBtn.click();
    }
    await page.getByRole("button", { name: "Zurück" }).click();

    // 3. KI-Konten-Kachel öffnen
    await page.getByText("KI-Konten", { exact: true }).first().click();
    await page.getByText("Empfohlener nächster Start").waitFor({ state: "visible", timeout: 15000 });

    // 3.1 Codex- & Claude-Reset-Tracker + Quellenangaben in den Detail-Bereichen prüfen
    await page.getByText("Globaler Codex-Reset & Dienststatus").waitFor({ state: "visible", timeout: 10000 });
    await page.getByText("Claude-Resets & Limit-Verlauf").waitFor({ state: "visible", timeout: 10000 });
    const resetSourceCount = await page.getByText("Data: codex-reset.com").count();
    assert(resetSourceCount >= 1, "Quellenlink Data: codex-reset.com fehlt in der KI-Konten-Ansicht");
    const claudeSourceCount = await page.getByText("Data: claude-resets.com").count();
    assert(claudeSourceCount >= 1, "Quellenlink Data: claude-resets.com fehlt in der KI-Konten-Ansicht");

    // 3a. Deaktivierte Konten (z. B. agy default) werden standardmäßig weder mitgezählt noch angezeigt
    const agyFilterBtn = page.locator("button", { hasText: "Antigravity (" }).first();
    const agyText = (await agyFilterBtn.innerText()).trim();
    assert(agyText === "Antigravity (2)", `Deaktiviertes agy-Konto wurde mitgezählt: ${agyText}`);
    const hideDisabledBtn = page.getByRole("button", { name: "Deaktivierte ausblenden" });
    if (await hideDisabledBtn.count()) {
      await hideDisabledBtn.click();
    }
    const toggleDisabledBtn = page.locator("button", { hasText: "Deaktivierte (" }).first();
    if (await toggleDisabledBtn.count()) {
      await toggleDisabledBtn.click();
      await page.locator("button[aria-expanded]", { hasText: "deaktiviert" }).first().waitFor({ state: "visible", timeout: 5000 });
      await page.getByRole("button", { name: "Deaktivierte ausblenden" }).click();
    }

    // 3b. Zuklappbare Detail-Cards prüfen (Zustand über Reload merken)
    const recCardBtn = page.locator("button[aria-expanded]", { hasText: "Empfohlener nächster Start" }).first();
    assert((await recCardBtn.getAttribute("aria-expanded")) === "true", "Empfohlener nächster Start war nicht offen");
    await recCardBtn.click();
    assert((await recCardBtn.getAttribute("aria-expanded")) === "false", "Empfohlener nächster Start ließ sich nicht zuklappen");
    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    await page.getByText("KI-Konten", { exact: true }).first().click();
    const recAfterReload = page.locator("button[aria-expanded]", { hasText: "Empfohlener nächster Start" }).first();
    await recAfterReload.waitFor({ state: "visible", timeout: 15000 });
    assert((await recAfterReload.getAttribute("aria-expanded")) === "false", "Zugeklappter Zustand ging nach Reload verloren");
    await recAfterReload.click();
    assert((await recAfterReload.getAttribute("aria-expanded")) === "true", "Wiederaufklappen fehlgeschlagen");

    // 4. Filter-Tabs testen
    for (const label of ["Antigravity", "Claude Code", "Codex CLI", "Alle"]) {
      const btn = page.locator("button", { hasText: label }).first();
      await btn.click();
    }

    // 5. Dialoge bei kleiner Höhe (390x420) durchklicken & Erreichbarkeit der Submit-Buttons prüfen
    await page.getByRole("button", { name: "Einstellungen" }).click();
    await page.getByText("KI-Konten Addon konfigurieren").waitFor({ state: "visible", timeout: 5000 });
    const saveCfg = page.getByRole("button", { name: "Speichern" });
    await saveCfg.scrollIntoViewIfNeeded();
    assert(await saveCfg.isVisible(), "Addon-Einstellungen Speichern-Button nicht sichtbar");
    await page.getByRole("button", { name: "Abbrechen" }).click();

    await page.getByRole("button", { name: "Konto", exact: true }).click();
    await page.getByText("Neues KI-Profil anlegen").waitFor({ state: "visible", timeout: 5000 });
    const createBtn = page.getByRole("button", { name: "Anlegen" });
    await createBtn.scrollIntoViewIfNeeded();
    assert(await createBtn.isVisible(), "Konto-Anlegen Button nicht sichtbar");
    await page.getByRole("button", { name: "Abbrechen" }).click();

    await page.getByText("Konfigurieren", { exact: true }).first().click();
    await page.getByText("Profilregeln, Standardmodell und Notiz konfigurieren.").waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Abbrechen" }).click();

    await page.getByText("Anmelden / Token", { exact: true }).first().click();
    await page.getByText("Zugangsdaten werden ausschließlich serverseitig").waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "Schließen" }).click();

    // Codex Device-Code direkt über UI testen (acc1)
    await page.locator("button", { hasText: "Codex CLI" }).first().click();
    await page.getByRole("button", { name: "acc1 anmelden" }).click();
    await page.getByRole("button", { name: "Device-Code anfordern" }).click();
    await page.getByText("https://auth.openai.com/codex/device").waitFor({ state: "visible", timeout: 15000 });
    await page.getByRole("button", { name: "Schließen" }).click();

    // Claude OAuth-Link direkt über UI testen (default)
    await page.locator("button", { hasText: "Claude Code" }).first().click();
    await page.getByRole("button", { name: "default anmelden" }).click();
    await page.getByRole("button", { name: "Login-Link erzeugen" }).click();
    await page.getByText("Anthropic Login öffnen").waitFor({ state: "visible", timeout: 20000 });
    await page.getByRole("button", { name: "Schließen" }).click();

    await page.locator("button", { hasText: "Alle" }).first().click();

    // 6. Desktop-Ansicht prüfen (kein Überlauf)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, `Horizontaler Überlauf auf Desktop: ${overflow}px`);

    assert(errors.length === 0, `Browser-Fehler: ${errors.join("; ")}`);
    assert(failedRequests.length === 0, `HTTP-Fehler: ${failedRequests.join("; ")}`);

    // 7. Auth- & Meta-Check: mobile-web-app-capable im DOM, kein irreführender Abmelden-Knopf,
    // Footer-Links auf Hauptseite + Login-Seite, Verbindungsfehler bei /api/me=502 und "Passwort falsch" bei /api/login=401.
    const hasMobileCapable = await page.evaluate(
      () => document.querySelector('meta[name="mobile-web-app-capable"]')?.getAttribute("content") === "yes"
    );
    assert(hasMobileCapable, 'Meta-Tag <meta name="mobile-web-app-capable" content="yes"> fehlt im DOM');
    const logoutBtnCount = await page.getByRole("button", { name: "Abmelden" }).count();
    assert(logoutBtnCount === 0, "Irreführender Abmelden-Button trotz authRequired:false sichtbar");

    const mainPubLink = page.locator(`footer a[href="${META.publisher.url}"]`);
    const mainRepoLink = page.locator(`footer a[href="${META.repoUrl}"]`);
    assert((await mainPubLink.count()) === 1 && (await mainPubLink.isVisible()), "Publisher-Link im Hauptseiten-Footer fehlt");
    assert((await mainRepoLink.count()) === 1 && (await mainRepoLink.isVisible()), "GitHub-Link im Hauptseiten-Footer fehlt");

    const authCtx = await browser.newContext({ viewport: { width: 390, height: 600 }, locale: "de-DE" });
    try {
      const authPage = await authCtx.newPage();
      await authPage.route("**/api/me", (route) =>
        route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Bad Gateway" }) })
      );
      await authPage.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 20000 });
      await authPage.getByText("Verbindung unterbrochen").waitFor({ state: "visible", timeout: 10000 });
      await authPage.getByRole("button", { name: "Erneut versuchen" }).waitFor({ state: "visible", timeout: 5000 });
      assert((await authPage.getByPlaceholder("Passwort").count()) === 0, "Login-Maske erschien fälschlich bei /api/me=502");

      await authPage.unroute("**/api/me");
      await authPage.route("**/api/me", (route) =>
        route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "unauthorized" }) })
      );
      await authPage.route("**/api/setup-state", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ configured: true, resetCommand: "node /root/vps-dashboard/server/reset-password.mjs" }),
        })
      );
      await authPage.route("**/api/login", (route) =>
        route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Passwort falsch" }) })
      );
      await authPage.getByRole("button", { name: "Erneut versuchen" }).click();
      await authPage.getByPlaceholder("Passwort").waitFor({ state: "visible", timeout: 10000 });
      const loginPubLink = authPage.locator(`footer a[href="${META.publisher.url}"]`);
      const loginRepoLink = authPage.locator(`footer a[href="${META.repoUrl}"]`);
      assert((await loginPubLink.count()) === 1 && (await loginPubLink.isVisible()), "Publisher-Link im Login-Footer fehlt");
      assert((await loginRepoLink.count()) === 1 && (await loginRepoLink.isVisible()), "GitHub-Link im Login-Footer fehlt");
      await authPage.getByRole("button", { name: "Passwort vergessen?" }).click();
      await authPage.locator("code", { hasText: "reset-password.mjs" }).first().waitFor({ state: "visible", timeout: 5000 });
      await authPage.getByRole("button", { name: "Reset-Befehl kopieren" }).click();
      await authPage.getByPlaceholder("Passwort").fill("falsches-passwort");
      await authPage.getByRole("button", { name: "Anmelden" }).click();
      await authPage.getByText("Passwort falsch").waitFor({ state: "visible", timeout: 5000 });
      assert(
        (await authPage.getByText("Sitzung abgelaufen").count()) === 0,
        'Login zeigte fälschlich "Sitzung abgelaufen" statt "Passwort falsch"'
      );
    } finally {
      await authCtx.close();
    }

    console.log("✅ E2E-UI-Prüfung über Tailscale erfolgreich (VPS-Disk, KI-Konten, Filter, Auth-Schutz & alle Dialoge).");
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("❌ E2E-UI-Prüfung fehlgeschlagen:", err.message);
  process.exit(1);
});
