import { SITE_ORIGIN } from "./site";

// Local Next production builds also report NODE_ENV=production. Keep their
// traces and automated browser checks out of visitor timing distributions.
export function isVisitorBrowser(origin: string, automated: boolean): boolean {
  return origin === SITE_ORIGIN && !automated;
}

type Vital = { type: "vital"; url: string; route?: string };

// Only accept known public page templates. The collector keeps its original
// route even when beforeSend rewrites the URL, so validate both independently.
const publicPage = /^\/(?:browse|match|schools)?$/;
const schoolRoute = /^\/schools\/\[school_id\](?:\/(?:\[year\]|acceptance-rate|gpa|early-action|early-decision))?$/;

export function privateVital(event: Vital): Vital | null {
  try {
    const { origin, pathname } = new URL(event.url);
    if (origin !== SITE_ORIGIN || !event.route) return null;
    if (publicPage.test(pathname) && pathname === event.route) {
      return { ...event, url: origin + pathname };
    }
    if (!schoolRoute.test(event.route)) return null;
    const route = pathname.replace(/^\/schools\/[a-z0-9-]+(?=\/|$)/, "/schools/[school_id]")
      .replace(/\/\d{4}-\d{2}$/, "/[year]");
    if (route !== event.route) return null;
    return { ...event, url: origin + route };
  } catch {
    return null;
  }
}
