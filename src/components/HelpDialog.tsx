import { BRAND } from "@/lib/brand"
import { Button } from "@/components/ui/button"
import { CollapsibleCard } from "@/components/CollapsibleCard"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Code2, HelpCircle } from "lucide-react"

export function HelpDialog({
  open,
  onOpenChange,
  resetCommand,
  onOpenSnippets,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  resetCommand: string
  onOpenSnippets: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4" /> Hilfe
          </DialogTitle>
          <DialogDescription>
            Kurzanleitung zu Multi-Account-Einrichtung, Endpunkten, Zugang und Oberfläche in {BRAND.brandName}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <CollapsibleCard
            id="help.multiaccount_overview"
            defaultOpen={true}
            title="Multi-Account-Einrichtung"
            description="Isolierte KI-Profile (codex-p, claude-p, agy-p) & Synchronisation"
            headerClassName="py-3"
          >
            <div className="space-y-2.5 text-xs leading-relaxed text-muted-foreground">
              <p>
                Die Wrapper <code className="font-mono text-foreground">codex-p</code>,{" "}
                <code className="font-mono text-foreground">claude-p</code> und{" "}
                <code className="font-mono text-foreground">agy-p</code> trennen pro Profil nur die jeweiligen
                Login- und Kontodaten (<code className="font-mono text-foreground">CODEX_HOME</code>,{" "}
                <code className="font-mono text-foreground">CLAUDE_CONFIG_DIR</code>,{" "}
                <code className="font-mono text-foreground">AGY_PROFILE</code> + eigenes{" "}
                <code className="font-mono text-foreground">HOME</code>).
              </p>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  <strong className="text-foreground">Geteilt:</strong> Skills, Regeln, Hooks und gemeinsame
                  Einstellungen per Symlink (Linux/macOS) bzw. NTFS-Junction (Windows).
                </li>
                <li>
                  <strong className="text-foreground">Getrennt:</strong> Tokens, Zugangsdaten und Sitzungsverläufe
                  bleiben pro Account streng isoliert (Dateirechte <code className="font-mono text-foreground">0600</code>).
                </li>
                <li>
                  <strong className="text-foreground">Im Dashboard:</strong> Unter{" "}
                  <strong className="text-foreground">KI-Konten → + Konto</strong> neue Profile anlegen, per
                  Device-Code oder OAuth anmelden und ungenutzte Konten über{" "}
                  <strong className="text-foreground">Ausblenden</strong> aus Zählern &amp; Empfehlung herausnehmen.
                </li>
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/35 px-3 py-2">
                <span>
                  Das fertige Einrichtungs-Prompt für einen neuen Windows-, macOS- oder Linux-PC liegt bei den{" "}
                  <strong className="text-foreground">Snippets</strong>.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="KI-Prompt in Snippets öffnen"
                  onClick={onOpenSnippets}
                >
                  <Code2 className="h-3.5 w-3.5" /> KI-Prompt in Snippets öffnen
                </Button>
              </div>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.auth_access"
            defaultOpen={false}
            title="Anmeldung, Zugang & Passwort-Reset"
            description="Tailscale-Anmeldung, Zugang ändern und Notfall-Reset per SSH"
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Über den Tailscale-Proxy erkennt {BRAND.brandName} das angemeldete Gerät automatisch — ohne Sitzungs-Timeout.
              </p>
              <p>
                Über das Schlüssel-Symbol (<strong className="text-foreground">Zugang ändern</strong>) lassen sich
                Anzeigename und Passwort anpassen. Ist das Passwort vergessen, kann es direkt per SSH auf dem Server
                zurückgesetzt werden:
              </p>
              <code className="block overflow-x-auto whitespace-nowrap rounded-md border bg-secondary/40 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                {resetCommand}
              </code>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.hosts_modules"
            defaultOpen={false}
            title="Endpunkte, Proxmox & Wake-on-LAN"
            description="Live-Messung ohne Dauer-Polling & geschützte Systemdienste"
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Alle Werte werden erst beim Öffnen oder manuellen Aktualisieren live erhoben — ohne Hintergrund-Polling.
              </p>
              <p>
                Unter <strong className="text-foreground">Module</strong> (Schieberegler-Symbol) bzw.{" "}
                <strong className="text-foreground">+ Endpunkt</strong> lassen sich weitere Linux-, Raspberry-Pi-, macOS-
                und Windows-Systeme per Tailscale-SSH sowie Proxmox anbinden. Geschützte Dienste und „Nur Lesen“-Hosts
                verhindern versehentliches Stoppen.
              </p>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.layout_pwa"
            defaultOpen={false}
            title="Anordnung, Darstellung & App-Installation"
            description="Kacheln sortieren, Hell/Dunkel/System und Smartphone-PWA"
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Über <strong className="text-foreground">Anordnen</strong> auf der Übersicht lassen sich Kacheln
                verschieben, zwischen halber und voller Breite umschalten sowie ein- und ausblenden.
              </p>
              <p>
                Das Farbschema (<strong className="text-foreground">System</strong> /{" "}
                <strong className="text-foreground">Hell</strong> / <strong className="text-foreground">Dunkel</strong>)
                wird unter <strong className="text-foreground">Module</strong> gewählt. Am Smartphone lässt sich{" "}
                {BRAND.brandName} über „Zum Home-Bildschirm“ wie eine App installieren.
              </p>
            </div>
          </CollapsibleCard>

          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Schließen
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
