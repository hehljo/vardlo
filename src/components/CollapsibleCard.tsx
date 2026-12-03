import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { useCardOpen } from "@/lib/cardState"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChevronDown } from "lucide-react"

export function CollapsibleCard({
  id,
  title,
  description,
  defaultOpen = true,
  className,
  headerClassName,
  contentClassName,
  children,
}: {
  id: string
  title: ReactNode
  description?: ReactNode
  defaultOpen?: boolean
  className?: string
  headerClassName?: string
  contentClassName?: string
  children: ReactNode
}) {
  const [open, toggle] = useCardOpen(id, defaultOpen)

  return (
    <Card className={className}>
      <CardHeader className={cn(open ? headerClassName : "py-3", "select-none")}>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex w-full items-start justify-between gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm">{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </div>
          <ChevronDown
            className={cn(
              "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150",
              !open && "-rotate-90"
            )}
          />
        </button>
      </CardHeader>
      {open && <CardContent className={contentClassName}>{children}</CardContent>}
    </Card>
  )
}
