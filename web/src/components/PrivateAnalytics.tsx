"use client";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { filterAnalytics, isSpamReferrer } from "@/lib/community-privacy";
import { isVisitorBrowser, privateVital } from "@/lib/visitor-performance";

function visitorVital(event: Parameters<typeof privateVital>[0]) {
  if (!isVisitorBrowser(window.location.origin, navigator.webdriver)) return null;
  return isSpamReferrer(document.referrer) ? null : privateVital(event);
}

export function PrivateAnalytics() {
  return (
    <>
      <Analytics beforeSend={(event) => filterAnalytics(event, document.referrer)} />
      {process.env.NEXT_PUBLIC_VERCEL_ENV === "production" && (
        <SpeedInsights sampleRate={0.02} beforeSend={visitorVital} />
      )}
    </>
  );
}
