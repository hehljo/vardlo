import { barTone, fmtMb, tone } from "@/lib/api"
import { useI18n } from "@/i18n/core"
import { cn } from "@/lib/utils"

// Ein Messbalken mit Zahl. Bewusst mit ausgeschriebenem Wert daneben:
// ein Balken allein sagt "ziemlich voll", aber nicht, ob das 2 GB oder
// 200 GB sind — und genau die Zahl entscheidet, ob man handeln muss.
export function Meter({
  label,
  usedMb,
  totalMb,
  warn,
  crit,
  hint,
  unit = "size",
}: {
  label: string
  usedMb: number
  totalMb: number
  warn: number
  crit: number
  hint?: string
  unit?: "size" | "percent"
}) {
  const { t, intlLocale } = useI18n()
  const pct = totalMb > 0 ? Math.round((usedMb / totalMb) * 100) : 0
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className={cn("text-xs tabular-nums font-semibold", tone(pct, warn, crit))}>{pct}%</span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
        <div
          className={cn("h-full rounded-full transition-all", barTone(pct, warn, crit))}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
        <span>
          {unit === "percent" ? (
            <span className="opacity-80">{t("common.measured1s")}</span>
          ) : (
            <>
              {fmtMb(usedMb, intlLocale)} <span className="opacity-80">{t("common.ofTotal", { total: fmtMb(totalMb, intlLocale) })}</span>
            </>
          )}
        </span>
        {hint && <span className="opacity-85">{hint}</span>}
      </div>
    </div>
  )
}
