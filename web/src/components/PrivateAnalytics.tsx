"use client";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { communityAnalyticsUrl } from "@/lib/community-privacy";
import { isVisitorBrowser, privateVital } from "@/lib/visitor-performance";

function visitorVital(event: Parameters<typeof privateVital>[0]) {
  return isVisitorBrowser(window.location.origin, navigator.webdriver) ? privateVital(event) : null;
}

export function PrivateAnalytics() {
  return (
    <>
      <Analytics
        beforeSend={(event) => ({
          ...event,
          url: communityAnalyticsUrl(event.url),
        })}
      />
      {process.env.NEXT_PUBLIC_VERCEL_ENV === "production" && (
        <SpeedInsights sampleRate={0.02} beforeSend={visitorVital} />
      )}
    </>
  );
}
