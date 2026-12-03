/** Prüfstand-Vorbereitung: Navigiert auf die KI-Konten-Ansicht von Vardlo. */
export default async function setup(page) {
  const tile = page.getByText("KI-Konten", { exact: true }).first();
  await tile.waitFor({ state: "visible", timeout: 10000 });
  await tile.click();
  await page.getByText("Empfohlener nächster Start").waitFor({ state: "visible", timeout: 10000 });
}
