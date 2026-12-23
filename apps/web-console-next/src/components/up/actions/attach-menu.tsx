"use client";

/**
 * The composer's attach menu (up-actions AC-7): the paperclip opens a short
 * list, "Photo or file" (the picker it always opened) and what the actions
 * add to a chat: a poll (and, with AC-8, a location and a contact).
 *
 * Without a conversation (a composer that only attaches files) it is the
 * plain button it was.
 */
import * as React from "react";
import { BarChart3, Paperclip, File as FileIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PollDialog } from "./poll";

const BUTTON =
  "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none wide:h-10 wide:w-10 hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function AttachMenu({
  conversationId,
  disabled,
  onPickFile,
}: {
  /** The chat the composer writes to; undefined where only files can be attached. */
  conversationId?: string | undefined;
  disabled: boolean;
  onPickFile: () => void;
}) {
  const [poll, setPoll] = React.useState(false);
  if (!conversationId) {
    return (
      <button type="button" aria-label="Attach a photo or file" disabled={disabled} data-testid="attach-button" onClick={onPickFile} className={BUTTON}>
        <Paperclip className="h-5 w-5" />
      </button>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Attach" disabled={disabled} data-testid="attach-button" className={BUTTON}>
            <Paperclip className="h-5 w-5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="min-w-[190px]" data-testid="attach-menu">
          <DropdownMenuItem data-testid="attach-file" onSelect={onPickFile}>
            <FileIcon className="h-4 w-4 opacity-70" /> Photo or file
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="attach-poll" onSelect={() => setPoll(true)}>
            <BarChart3 className="h-4 w-4 opacity-70" /> Poll
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {poll && <PollDialog conversationId={conversationId} onClose={() => setPoll(false)} />}
    </>
  );
}
