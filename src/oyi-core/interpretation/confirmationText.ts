// Pure confirmation classification; no runtime dependency initialization.
export function isConfirmationText(message: unknown) {
  return /^(?:(?:yes|yeah|yep)(?:\s*[,;]\s*|\s+)(?:please\s+)?(?:proceed|go ahead|confirm|do it)|yes|yeah|yep|confirm|confirmed|proceed|go ahead|turn it (?:on|off)|do it)\W*$/i.test(String(message ?? "").trim());
}
