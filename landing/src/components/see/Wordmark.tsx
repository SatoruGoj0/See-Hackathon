import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/see/Logo";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function Wordmark({ withTagline = false, className }: { withTagline?: boolean; className?: string }) {
  const { t } = useT();
  return (
    <Link to="/" className={cn("inline-flex flex-col items-start leading-none", className)} aria-label={t("brand.home")}>
      <Logo className="h-9 text-brand" title="SEE" />
      {withTagline && (
        <span className="mt-1.5 text-[10px] font-semibold uppercase max-[400px]:hidden tracking-[0.22em] text-muted-foreground">
          Social Exchange Experience
        </span>
      )}
    </Link>
  );
}
