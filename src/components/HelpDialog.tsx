import { BRAND } from "@/lib/brand"
import { useI18n } from "@/i18n/core"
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
  const { t } = useI18n()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4" /> {t("help.title")}
          </DialogTitle>
          <DialogDescription>
            {t("help.description", { brand: BRAND.brandName })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <CollapsibleCard
            id="help.multiaccount_overview"
            defaultOpen={true}
            title={t("help.multiTitle")}
            description={t("help.multiDesc")}
            headerClassName="py-3"
          >
            <div className="space-y-2.5 text-xs leading-relaxed text-muted-foreground">
              <p>
                {t("help.multiIntro1")}{" "}
                <code className="font-mono text-foreground">{"codex-p"}</code>,{" "}
                <code className="font-mono text-foreground">{"claude-p"}</code>{" "}
                {t("help.multiIntro2")}{" "}
                <code className="font-mono text-foreground">{"agy-p"}</code>{" "}
                {t("help.multiIntro3")}
                <code className="font-mono text-foreground">{"CODEX_HOME"}</code>,{" "}
                <code className="font-mono text-foreground">{"CLAUDE_CONFIG_DIR"}</code>,{" "}
                <code className="font-mono text-foreground">{"AGY_PROFILE"}</code>{" "}
                {t("help.multiIntro4")}{" "}
                <code className="font-mono text-foreground">{"HOME"}</code>).
              </p>
              <ul className="list-disc space-y-1 pl-4">
                <li>
                  <strong className="text-foreground">{t("help.multiSharedLabel")}</strong>{" "}
                  {t("help.multiSharedText")}
                </li>
                <li>
                  <strong className="text-foreground">{t("help.multiIsolatedLabel")}</strong>{" "}
                  {t("help.multiIsolatedText")}{" "}
                  <code className="font-mono text-foreground">{"0600"}</code>).
                </li>
                <li>
                  <strong className="text-foreground">{t("help.multiDashLabel")}</strong>{" "}
                  {t("help.multiDashPre")}{" "}
                  <strong className="text-foreground">{t("help.multiDashBold1")}</strong>{" "}
                  {t("help.multiDashMid")}{" "}
                  <strong className="text-foreground">{t("help.multiDashBold2")}</strong>{" "}
                  {t("help.multiDashPost")}
                </li>
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/35 px-3 py-2">
                <span>
                  {t("help.multiPromptHintPre")}{" "}
                  <strong className="text-foreground">{t("help.multiPromptHintBold")}</strong>.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={t("help.openSnippetPrompt")}
                  onClick={onOpenSnippets}
                >
                  <Code2 className="h-3.5 w-3.5" /> {t("help.openSnippetPrompt")}
                </Button>
              </div>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.auth_access"
            defaultOpen={false}
            title={t("help.authTitle")}
            description={t("help.authDesc")}
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                {t("help.authP1", { brand: BRAND.brandName })}
              </p>
              <p>
                {t("help.authP2Pre")}
                <strong className="text-foreground">{t("help.authP2Bold")}</strong>
                {t("help.authP2Post")}
              </p>
              <code className="block overflow-x-auto whitespace-nowrap rounded-md border bg-secondary/40 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                {resetCommand}
              </code>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.hosts_modules"
            defaultOpen={false}
            title={t("help.hostsTitle")}
            description={t("help.hostsDesc")}
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>{t("help.hostsP1")}</p>
              <p>
                {t("help.hostsP2Pre")}{" "}
                <strong className="text-foreground">{t("help.hostsP2Bold1")}</strong>{" "}
                {t("help.hostsP2Mid")}{" "}
                <strong className="text-foreground">{t("help.hostsP2Bold2")}</strong>{" "}
                {t("help.hostsP2Post")}
              </p>
            </div>
          </CollapsibleCard>

          <CollapsibleCard
            id="help.layout_pwa"
            defaultOpen={false}
            title={t("help.layoutTitle")}
            description={t("help.layoutDesc")}
            headerClassName="py-3"
          >
            <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                {t("help.layoutP1Pre")}{" "}
                <strong className="text-foreground">{t("help.layoutP1Bold")}</strong>{" "}
                {t("help.layoutP1Post")}
              </p>
              <p>
                {t("help.layoutP2Pre")}
                <strong className="text-foreground">{t("help.layoutP2Sys")}</strong> /{" "}
                <strong className="text-foreground">{t("help.layoutP2Light")}</strong> /{" "}
                <strong className="text-foreground">{t("help.layoutP2Dark")}</strong>
                {t("help.layoutP2Mid")}{" "}
                <strong className="text-foreground">{t("help.layoutP2Mod")}</strong>{" "}
                {t("help.layoutP2Post", { brand: BRAND.brandName })}
              </p>
            </div>
          </CollapsibleCard>

          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
