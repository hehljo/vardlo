import { BRAND } from "@/lib/brand"
import { cn } from "@/lib/utils"

// Exakte Vektorpfade aus Vardlo_Marketing_Kit_v1.0.0/03-logo/master/ (WARD-Route).
// Farben nutzen CSS-Tokens (--logo-ink, --brand), sodass Hell- und Dunkelmodus
// ohne doppelte Assets nahtlos greifen.
export function VardloSymbol({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 104"
      className={cn("h-7 w-7 shrink-0", className)}
      aria-hidden="true"
    >
      <path
        d="M12 25 L31 40 L50 76 L69 40 L88 25 V51 Q88 70 50 96 Q12 70 12 51 Z"
        fill="var(--logo-ink)"
      />
      <path d="M22 20 L50 7 L78 20 L50 34 Z" fill="var(--brand)" />
    </svg>
  )
}

export function VardloLockup({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 273 92"
      className={cn("h-auto w-[132px] shrink-0", className)}
      role="img"
      aria-label={BRAND.brandName}
    >
      <g transform="translate(3 5) scale(.8)">
        <path
          d="M12 25 L31 40 L50 76 L69 40 L88 25 V51 Q88 70 50 96 Q12 70 12 51 Z"
          fill="var(--logo-ink)"
        />
        <path d="M22 20 L50 7 L78 20 L50 34 Z" fill="var(--brand)" />
      </g>
      <g transform="translate(96 65)" fill="var(--logo-ink)">
        <path d="M532 0H924L1436 1490H1105L872 765C829 623 783 463 731 280C677 463 630 623 585 765L344 1490H9Z" transform="translate(0.0000 0) scale(0.026855 -0.026855)" />
        <path d="M427 -18C589 -18 680 46 736 149H740V0H1028V716C1028 942 862 1078 573 1078C283 1078 111 940 98 722H375C382 803 454 859 564 859C672 859 737 805 737 727V720C737 652 669 643 476 624C256 604 64 536 64 298C64 87 216 -18 427 -18ZM509 187C410 187 346 231 346 306C346 390 426 429 527 444C622 459 705 473 739 492V386C739 272 651 187 509 187Z" transform="translate(38.1348 0) scale(0.026855 -0.026855)" />
        <path d="M104 0H399V572C399 731 488 815 609 815C659 815 714 811 736 810V1061C712 1062 683 1063 649 1063C510 1063 430 1003 391 876H388V1056H104Z" transform="translate(67.8638 0) scale(0.026855 -0.026855)" />
        <path d="M515 -22C654 -22 767 39 828 162H829V0H1119V1490H825V910H824C756 1024 650 1078 513 1078C243 1078 58 853 58 529C58 198 239 -22 515 -22ZM591 218C448 218 355 331 355 529C355 727 448 840 591 840C740 840 839 717 839 529C839 340 740 218 591 218Z" transform="translate(87.7100 0) scale(0.026855 -0.026855)" />
        <path d="M399 1490H104V0H399Z" transform="translate(119.9097 0) scale(0.026855 -0.026855)" />
        <path d="M594 -24C915 -24 1131 196 1131 527C1131 858 915 1080 594 1080C274 1080 58 858 58 527C58 196 274 -24 594 -24ZM594 215C451 215 355 331 355 527C355 724 452 841 594 841C737 841 834 724 834 527C834 331 738 215 594 215Z" transform="translate(132.7466 0) scale(0.026855 -0.026855)" />
      </g>
    </svg>
  )
}
