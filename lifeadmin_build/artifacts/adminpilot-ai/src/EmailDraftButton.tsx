import { useEffect, useId, useState } from "react";
import { openEmailDraft } from "./lib/offline/plan-email.mjs";
import { openExternalDeviceUrl } from "./lib/offline/device-files.mjs";

export default function EmailDraftButton({ subject, body, className, disabled = false, onStatus }: {
  subject: string; body: string; className: string; disabled?: boolean;
  onStatus?: (message: string) => void;
}) {
  const errorId = useId();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setError(""); }, [subject, body]);
  return <div className="inline-flex max-w-full flex-col align-top">
    <button type="button" className={className} disabled={disabled || opening}
      aria-describedby={error ? errorId : undefined} aria-busy={opening}
      onClick={() => {
        setError(""); setOpening(true);
        void openEmailDraft({ subject, body }, openExternalDeviceUrl)
          .then(() => onStatus?.("Email app opening requested. Review the recipient and wording before sending."))
          .catch(failure => setError(failure instanceof Error ? failure.message : "Email did not open. Copy the full message into your email app."))
          .finally(() => setOpening(false));
      }}>{opening ? "Opening email app…" : "Open email app"}</button>
    {error && <p id={errorId} role="alert" className="mt-2 max-w-xl text-base font-semibold text-red-800">{error}</p>}
  </div>;
}
