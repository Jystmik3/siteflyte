import { Check, Copy } from "lucide-react";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { useCopy } from "@/client/hooks/useCopy";

/** A small button that copies `value` and says "Copied" for a moment. */
export function CopyButton({
  value,
  successMessage,
  label = "Copy",
}: {
  value: string;
  successMessage: string;
  label?: string;
}) {
  const { copied, copy } = useCopy();
  return (
    <Button
      size="sm"
      label={copied ? "Copied" : label}
      icon={<Icon icon={copied ? Check : Copy} color={copied ? "success" : undefined} />}
      onClick={() => void copy(value, successMessage)}
    />
  );
}
