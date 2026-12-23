"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

/**
 * A full-screen layer that behaves as a dialog (up-reach RC-4): the viewers
 * for a photo, a Status and a profile picture, and the Status composer.
 *
 * It is the Radix Dialog the rest of the app uses, without that dialog's
 * card: focus moves into the layer when it opens, Tab stays inside it,
 * Escape closes it, focus goes back to what opened it, and what is behind is
 * hidden from assistive technology. The caller keeps its own layout and
 * styling: every other prop goes to the layer's element. `label` names it.
 */
export const Overlay = React.forwardRef<
  HTMLDivElement,
  Omit<React.ComponentPropsWithoutRef<"div">, "role" | "aria-modal" | "aria-label"> & { label: string; onClose: () => void }
>(({ label, onClose, children, ...props }, ref) => {
  // What had focus when the layer was asked for, noted while rendering: a field inside with
  // `autoFocus` takes focus before the dialog looks, and focus must go back to the opener, not to it.
  const opener = React.useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={ref}
          aria-label={label}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            const target = opener.current;
            if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
              event.preventDefault();
              target.focus();
            }
          }}
          {...props}
        >
          <DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
});
Overlay.displayName = "Overlay";
