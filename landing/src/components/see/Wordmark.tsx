import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

export function Wordmark({ withTagline = false, className }: { withTagline?: boolean; className?: string }) {
  return (
    <Link to="/" className={cn("inline-flex flex-col leading-none", className)} aria-label="SEE home">
      <span className="font-brand text-[28px] font-black tracking-tight text-foreground">SEE</span>
      {withTagline && (
        <span className="mt-1 text-[10px] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
          Social Exchange Experience
        </span>
      )}
    </Link>
  );
}
