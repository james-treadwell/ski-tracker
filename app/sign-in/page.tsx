import type { Metadata } from "next";
import { Suspense } from "react";
import { SignInForm } from "@/components/sign-in-form";
import { googleEnabled, safeCallbackURL } from "@/lib/auth-config";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false, follow: false },
};

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col gap-6 px-4 py-12 sm:px-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          {googleEnabled ? "Use your Google account or get a sign-in link by email." : "Get a sign-in link by email."}
        </p>
      </div>
      {/* The query string is request-time data; the rest of the page still prerenders. */}
      <Suspense fallback={<SignInForm google={googleEnabled} callbackURL={null} error={null} />}>
        <SignInFromQuery searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SignInFromQuery({ searchParams }: Pick<PageProps<"/sign-in">, "searchParams">) {
  const { callbackURL, error } = await searchParams;
  return (
    <SignInForm
      google={googleEnabled}
      callbackURL={safeCallbackURL(callbackURL)}
      error={typeof error === "string" ? error : null}
    />
  );
}
