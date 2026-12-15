"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { MAGIC_LINK_MINUTES, SIGN_IN_PATH } from "@/lib/auth-config";

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "redirecting" }
  | { kind: "sent"; email: string }
  | { kind: "error"; message: string };

/** Messages for the ?error= codes Better Auth redirects back with. */
const ERRORS: Record<string, string> = {
  INVALID_TOKEN: "That sign-in link has expired or was already used. Ask for a new one below.",
  account_not_linked:
    "Google hasn't verified that email address, so it can't sign in to an existing account. Use an email link instead.",
};
const GENERIC_ERROR = "Sign-in didn't work. Please try again.";

/**
 * Google button (when configured) and the email-link form. `callbackURL` is where to land after
 * signing in; null while the page is still reading it, which keeps the form disabled.
 */
export function SignInForm({
  google,
  callbackURL,
  error,
}: {
  google: boolean;
  callbackURL: string | null;
  error: string | null;
}) {
  const [status, setStatus] = useState<Status>(
    error ? { kind: "error", message: ERRORS[error] ?? GENERIC_ERROR } : { kind: "idle" },
  );
  const busy = callbackURL === null || status.kind === "sending" || status.kind === "redirecting";
  const target = callbackURL ?? "/";
  // Failed links come back here, still knowing where to go next.
  const errorCallbackURL = `${SIGN_IN_PATH}?callbackURL=${encodeURIComponent(target)}`;

  if (status.kind === "sent") {
    return (
      <div className="flex flex-col gap-3" role="status">
        <p className="font-medium">Check your email for a sign-in link</p>
        <p className="text-muted-foreground">
          We sent it to {status.email}. It works once and expires in {MAGIC_LINK_MINUTES} minutes.
        </p>
        <Button variant="outline" className="self-start" onClick={() => setStatus({ kind: "idle" })}>
          Use a different email
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {status.kind === "error" && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-destructive">
          {status.message}
        </p>
      )}
      {google && (
        <Button
          variant="outline"
          size="lg"
          disabled={busy}
          onClick={async () => {
            setStatus({ kind: "redirecting" });
            const { error } = await authClient.signIn.social({ provider: "google", callbackURL: target, errorCallbackURL });
            if (error) setStatus({ kind: "error", message: GENERIC_ERROR });
          }}
        >
          Continue with Google
        </Button>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const email = String(new FormData(e.currentTarget).get("email")).trim();
          setStatus({ kind: "sending" });
          const { error } = await authClient.signIn.magicLink({ email, callbackURL: target, errorCallbackURL });
          setStatus(
            error
              ? {
                  kind: "error",
                  message:
                    error.status === 429
                      ? "Too many sign-in emails. Wait a minute and try again."
                      : "We couldn't send the sign-in email. Please try again.",
                }
              : { kind: "sent", email },
          );
        }}
      >
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required disabled={busy} />
        <Button type="submit" size="lg" disabled={busy}>
          {status.kind === "sending" ? "Sending…" : "Email me a sign-in link"}
        </Button>
      </form>
    </div>
  );
}
