"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect, useTransition } from "react";

export default function Error({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-24 text-center">
      <h1 className="serif text-3xl">Something went wrong</h1>
      <p className="mt-4 text-[var(--ink-2)]">
        Unable to load data. This is usually temporary.
      </p>
      <button
        type="button"
        className="cd-btn mt-8"
        aria-busy={pending}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) startTransition(unstable_retry);
        }}
      >
        Try again
      </button>
    </div>
  );
}
