import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import { AccountMenu, SignInLink } from "@/components/account-menu";
import { ResortSearch } from "@/components/resort-search";
import { UnitToggle } from "@/components/unit-toggle";
import { getSignedInUser } from "@/lib/session";
import { getUnits } from "@/lib/units-server";
import { OpenMeteoAttribution, OpenSkiMapAttribution } from "@/components/attribution";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Snowcast", template: "%s · Snowcast" },
  description:
    "Colorado ski resort snow forecasts by elevation, blended from several weather models.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <header className="border-b">
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
            <Link href="/" className="font-heading text-base font-semibold tracking-tight">
              Snowcast
            </Link>
            <div className="flex items-center gap-2">
              <ResortSearch />
              {/* The cookie is request-time data; the rest of the page still prerenders. */}
              <Suspense fallback={<UnitToggle units={null} />}>
                <CurrentUnitToggle />
              </Suspense>
              <Suspense fallback={<SignInLink />}>
                <CurrentAccount />
              </Suspense>
            </div>
          </div>
        </header>
        {children}
        <footer className="border-t">
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-4 py-6 text-sm text-muted-foreground sm:px-6">
            <p>
              <OpenMeteoAttribution />, blended by Snowcast.{" "}
              <Link href="/methodology" className="underline underline-offset-4 hover:text-foreground">
                How the forecast works
              </Link>
            </p>
            <p>
              Forecast discussions from the National Weather Service. Snow observations from USDA NRCS SNOTEL. Avalanche danger from CAIC via avalanche.org.
            </p>
            <p>
              <OpenSkiMapAttribution />.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}

async function CurrentUnitToggle() {
  return <UnitToggle units={await getUnits()} />;
}

/** Signed out (no session cookie) renders exactly the fallback, so there's nothing to swap in. */
async function CurrentAccount() {
  const user = await getSignedInUser();
  return user ? <AccountMenu email={user.email} /> : <SignInLink />;
}
