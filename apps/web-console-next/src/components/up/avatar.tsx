import * as React from "react";
import { cn } from "@/lib/cn";
import { hueFor, personInitials } from "@/lib/up/people";

const SIZES = {
  sm: "h-8 w-8 text-[11px]",
  md: "h-10 w-10 text-[13px]",
  lg: "h-12 w-12 text-sm",
  xl: "h-20 w-20 text-2xl",
} as const;

/**
 * A round avatar: initials on a colour derived from the person's id, so the
 * same person is the same colour in every list and (later) every group.
 * There are no profile pictures yet.
 */
export function PersonAvatar({
  person,
  size = "md",
  className,
}: {
  person: { userId: string; displayName: string | null; email: string | null };
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const hue = hueFor(person.userId);
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid shrink-0 select-none place-items-center rounded-full font-semibold text-white",
        SIZES[size],
        className,
      )}
      style={{ backgroundColor: `hsl(${hue} 42% 46%)` }}
    >
      {personInitials(person)}
    </span>
  );
}
