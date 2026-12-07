import Link from "next/link";

export default function ResortNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-3 px-4 py-10 sm:px-6">
      <h1 className="font-heading text-2xl font-semibold tracking-tight">Resort not found</h1>
      <p className="text-muted-foreground">We don&apos;t have a forecast for that resort.</p>
      <Link href="/" className="w-fit font-medium underline-offset-4 hover:underline">
        See all resorts
      </Link>
    </main>
  );
}
