"use client";

import { Menu } from "@base-ui/react/menu";
import { UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonVariants } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { SIGN_IN_PATH } from "@/lib/auth-config";

/**
 * Link to the sign-in page. On a plain click it carries the current page along as callbackURL, so
 * signing in returns here; it reads the location at click time, so it still prerenders.
 */
export function SignInLink() {
  const router = useRouter();
  return (
    <Link
      href={SIGN_IN_PATH}
      className={buttonVariants({ variant: "ghost" })}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        const here = window.location.pathname + window.location.search;
        router.push(`${SIGN_IN_PATH}?callbackURL=${encodeURIComponent(here)}`);
      }}
    >
      Sign in
    </Link>
  );
}

/** The signed-in reader's email and a Sign out item. */
export function AccountMenu({ email }: { email: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Menu.Root>
      <Menu.Trigger aria-label="Account" className={buttonVariants({ variant: "ghost", size: "icon" })}>
        <UserRound />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-50">
          <Menu.Popup className="min-w-48 rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
            <p className="truncate px-2 py-1.5 text-muted-foreground">{email}</p>
            <Menu.Item
              disabled={pending}
              closeOnClick={false}
              onClick={() =>
                startTransition(async () => {
                  await authClient.signOut();
                  router.refresh();
                })
              }
              className="flex min-h-8 cursor-default items-center rounded-md px-2 outline-none select-none data-highlighted:bg-muted data-disabled:opacity-60"
            >
              {pending ? "Signing out…" : "Sign out"}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
