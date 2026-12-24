import { t } from "@/lib/i18n";
import * as React from "react";
import { AlertCircle, Check, CheckCheck, Clock3, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import type { MessageStatus } from "@/lib/up/message-store";

const LABEL: Record<MessageStatus, string> = {
  get pending() { return t("ticks.sending"); },
  get sent() { return t("ticks.sent"); },
  get delivered() { return t("ticks.delivered"); },
  get read() { return t("ticks.read"); },
  get failed() { return t("ticks.notSent"); },
  get blocked() { return t("ticks.waitingSecurityCodeChanged"); },
};

/**
 * The state of an own message (design §3.3): a clock while it waits, one tick
 * when the server took it, two when a recipient's device has it, two in the
 * accent colour once read (UP6).
 */
export function Ticks({ status, className, onOwnBubble = false }: { status: MessageStatus; className?: string; /** Drawn on an own bubble, whose colour needs a stronger red (RC-4). */ onOwnBubble?: boolean }) {
  const props = {
    className: cn(
      "h-4 w-4",
      status === "read" && "text-up-accent",
      (status === "failed" || status === "blocked") && (onOwnBubble ? "text-up-bubble-own-danger" : "text-destructive"),
      className,
    ),
    "aria-label": LABEL[status],
    "data-testid": "ticks",
    "data-status": status,
    role: "img",
  } as const;
  switch (status) {
    case "pending":
      return <Clock3 {...props} className={cn(props.className, "h-3.5 w-3.5")} />;
    case "sent":
      return <Check {...props} />;
    case "delivered":
    case "read":
      return <CheckCheck {...props} />;
    case "failed":
      return <AlertCircle {...props} className={cn(props.className, "h-3.5 w-3.5")} />;
    case "blocked":
      return <ShieldAlert {...props} className={cn(props.className, "h-3.5 w-3.5")} />;
  }
}
