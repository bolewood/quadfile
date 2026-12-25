import { unstable_cache } from "next/cache";

/** How long a page built while a read was failing may be kept, instead of its route's window. */
export const DEGRADED_REVALIDATE_SECONDS = 60;

const degradedMarker = unstable_cache(async () => true, ["degraded-render"], {
  revalidate: DEGRADED_REVALIDATE_SECONDS,
});

/**
 * Call on a failure path only. Next keeps a static page for the shortest
 * `revalidate` used in its render, so this shortens that one render and leaves
 * healthy ones alone. noStore() and connection() do nothing on a force-static
 * route, and throwing gives a 500 when there is no stored page to fall back on.
 */
export async function keepRenderBriefly(): Promise<void> {
  // The window is already shortened if the cache itself then fails.
  await degradedMarker().catch(() => undefined);
}
