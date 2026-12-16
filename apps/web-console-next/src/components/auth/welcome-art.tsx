import * as React from "react";
import { cn } from "@/lib/cn";

/**
 * The welcome screen's picture: Up's mark (the upward chevron on petrol,
 * drawn to the same proportions as components/up/up-mark.tsx) with the people
 * around it linked to each other and to it, the way the mesh carries a message
 * from phone to phone (UP-21), and a lock beside it. Original artwork,
 * in the theme's colours, so it follows light and dark.
 */
export function WelcomeArt({ className }: { className?: string }) {
  // Members on the outer ring, as angles in degrees from twelve o'clock.
  const members = [
    { angle: -58, r: 11, tone: "opacity-90" },
    { angle: 22, r: 8, tone: "opacity-60" },
    { angle: 128, r: 9.5, tone: "opacity-75" },
    { angle: 205, r: 7, tone: "opacity-50" },
  ];
  const at = (angle: number, radius: number) => {
    const rad = ((angle - 90) * Math.PI) / 180;
    return { x: 120 + radius * Math.cos(rad), y: 120 + radius * Math.sin(rad) };
  };
  return (
    <svg viewBox="0 0 240 240" role="img" aria-label="Up" className={cn("h-56 w-56", className)} data-testid="welcome-art">
      <circle cx="120" cy="120" r="118" className="fill-up-accent-soft" />
            {/* Each person linked to the next and to Up: the mesh. */}
      {members.map((m, i) => {
        const p = at(m.angle, 90);
        const q = at(members[(i + 1) % members.length]!.angle, 90);
        return (
          <g key={`link-${m.angle}`} className="stroke-up-accent opacity-25" strokeWidth="1.5" fill="none">
            <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} strokeDasharray="2 5" strokeLinecap="round" />
            <line x1={p.x} y1={p.y} x2={120} y2={120} />
          </g>
        );
      })}
      {members.map((m) => {
        const p = at(m.angle, 90);
        return (
          <g key={m.angle} className={m.tone}>
            <circle cx={p.x} cy={p.y} r={m.r + 3} className="fill-up-accent-soft" />
            <circle cx={p.x} cy={p.y} r={m.r} className="fill-up-accent" />
          </g>
        );
      })}
      <rect x="84" y="84" width="72" height="72" rx="20" className="fill-up-accent" />
      <path
        d="M109.6 124.4 120 113.9l10.4 10.5"
        fill="none"
        strokeWidth="4.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-up-accent-foreground"
      />
      {/* The lock: messages are sealed on the device. */}
      <circle cx="154" cy="154" r="17" className="fill-background" />
      <circle cx="154" cy="154" r="13.5" className="fill-up-accent-soft" />
      <rect x="147.5" y="152" width="13" height="10" rx="2.2" className="fill-up-accent" />
      <path d="M150.5 152v-3a3.5 3.5 0 0 1 7 0v3" fill="none" strokeWidth="2" className="stroke-up-accent" />
    </svg>
  );
}
