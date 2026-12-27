import type { ReactNode } from "react";
import { helpFor, helpUrl, type Help } from "@/client/lib/helpLinks";

/** A link to a public help page, in a new tab. The Guide prints it with its address (.help-link). */
export function HelpLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={helpUrl(to)}
      target="_blank"
      rel="noreferrer"
      className="help-link text-primary hover:underline"
    >
      {children}
    </a>
  );
}

/** A flight message, then a link to the help that answers it (or to `fallback`), if any. */
export function WithHelp({ message, fallback }: { message: string; fallback?: Help }) {
  const help = helpFor(message) ?? fallback;
  return (
    <>
      {message}
      {help && (
        <>
          {" "}
          <HelpLink to={help.to}>{help.label}</HelpLink>
        </>
      )}
    </>
  );
}
