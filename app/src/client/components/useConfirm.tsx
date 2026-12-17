import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@/client/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/client/components/ui/dialog";

export type ConfirmOptions = {
  title: string;
  description?: string;
  /** The yes button's label, e.g. "Delete". */
  confirmLabel: string;
  /** A red yes button, for actions that remove something. */
  destructive?: boolean;
};

/**
 * An in-page yes/no question in place of window.confirm(), which some browsers (and automated
 * test browsers) answer or block on their own. `ask(...)` resolves true only on the yes button;
 * Cancel, the close button, Escape or a click outside resolve false. Render `confirmDialog` once
 * anywhere in the component.
 */
export function useConfirm(): {
  ask: (options: ConfirmOptions) => Promise<boolean>;
  confirmDialog: ReactNode;
} {
  const [open, setOpen] = useState(false);
  // Kept after closing so the text doesn't blank out during the close animation.
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((yes: boolean) => void) | null>(null);

  const settle = useCallback((yes: boolean) => {
    resolver.current?.(yes);
    resolver.current = null;
    setOpen(false);
  }, []);

  const ask = useCallback((next: ConfirmOptions) => {
    resolver.current?.(false); // a question still open is answered no
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      // Opened on the next task, outside any React transition: a button whose click handler
      // runs as a transition would otherwise hold this update back until the handler finishes,
      // and the handler is waiting for this answer.
      setTimeout(() => {
        setOptions(next);
        setOpen(true);
      }, 0);
    });
  }, []);

  const confirmDialog = (
    <Dialog open={open} onOpenChange={(open) => !open && settle(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{options?.title}</DialogTitle>
          {options?.description && (
            <DialogDescription>{options.description}</DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            variant={options?.destructive ? "destructive" : "default"}
            onClick={() => settle(true)}
          >
            {options?.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { ask, confirmDialog };
}
