import { cn } from "@/lib/utils";
import type { Author } from "@/lib/see";

export function PersonAvatar({ author, size = 36, className }: { author: Author; size?: number; className?: string }) {
  const style = { width: size, height: size };
  if (author.avatarUrl) {
    return <img src={author.avatarUrl} alt="" style={style} className={cn("shrink-0 rounded-full object-cover", className)} referrerPolicy="no-referrer" />;
  }
  return (
    <span
      aria-hidden="true"
      style={{ ...style, background: `oklch(0.86 0.06 ${author.hue})`, color: `oklch(0.3 0.08 ${author.hue})` }}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full text-xs font-semibold", className)}
    >
      {author.initials}
    </span>
  );
}
