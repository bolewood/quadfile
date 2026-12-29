import { assertEquals, assertRejects } from "jsr:@std/assert";
import {
  extractCdsAnchors,
  rewriteCmsBackendUrl,
  rewriteDropboxUrl,
  rewriteShareUrl,
  rewriteSharePointUrl,
  RefusedUrls,
} from "./resolve.ts";
import { downloadWithCaps, PermanentError, provenanceUrl } from "./archive.ts";
import { authWallOutcome } from "./probe_outcome.ts";

// --- rewrites ---------------------------------------------------------

Deno.test("rewriteDropboxUrl: dl=0 becomes dl=1, rlkey kept", () => {
  const got = rewriteDropboxUrl(
    "https://www.dropbox.com/scl/fi/abc123/CDS-2025-26.xlsx?rlkey=KEY&st=xyz&dl=0",
  );
  assertEquals(
    got,
    "https://www.dropbox.com/scl/fi/abc123/CDS-2025-26.xlsx?rlkey=KEY&st=xyz&dl=1",
  );
});

Deno.test("rewriteDropboxUrl: missing dl is added; dl=1 is stable", () => {
  assertEquals(
    rewriteDropboxUrl("https://www.dropbox.com/s/abc/cds.pdf"),
    "https://www.dropbox.com/s/abc/cds.pdf?dl=1",
  );
  const done = "https://www.dropbox.com/scl/fi/a/b.pdf?rlkey=K&dl=1";
  assertEquals(rewriteDropboxUrl(done), done);
});

Deno.test("rewriteDropboxUrl: other hosts and non-share paths pass through", () => {
  for (
    const u of [
      "https://example.edu/cds.pdf?dl=0",
      "https://notdropbox.com/s/abc/cds.pdf?dl=0",
      "https://www.dropbox.com/home?dl=0",
      "not a url",
    ]
  ) assertEquals(rewriteDropboxUrl(u), u);
});

Deno.test("rewriteSharePointUrl: anonymous share links get download=1", () => {
  assertEquals(
    rewriteSharePointUrl(
      "https://csustan.sharepoint.com/:b:/s/StanStatePublicDocs/IQBBZsF?e=Lnjlzo",
    ),
    "https://csustan.sharepoint.com/:b:/s/StanStatePublicDocs/IQBBZsF?e=Lnjlzo&download=1",
  );
  assertEquals(
    rewriteSharePointUrl("https://gordonedu.sharepoint.com/:x:/s/CommonDataSet/IQA3?e=mYdPPL"),
    "https://gordonedu.sharepoint.com/:x:/s/CommonDataSet/IQA3?e=mYdPPL&download=1",
  );
  assertEquals(
    rewriteSharePointUrl("https://t.sharepoint.com/:w:/g/personal/x_y/EAB"),
    "https://t.sharepoint.com/:w:/g/personal/x_y/EAB?download=1",
  );
  // download=0 is replaced, not duplicated
  assertEquals(
    rewriteSharePointUrl("https://t.sharepoint.com/:b:/g/p/x?e=1&download=0"),
    "https://t.sharepoint.com/:b:/g/p/x?e=1&download=1",
  );
});

Deno.test("rewriteSharePointUrl: login-required and non-share links untouched", () => {
  for (
    const u of [
      "https://pace.sharepoint.com/:b:/r/sites/X/Secure%20File%20Repository/cds.pdf?csf=1&web=1",
      "https://t.sharepoint.com/sites/X/Shared%20Documents/cds.pdf",
      "https://example.edu/:b:/s/x?e=1",
      "https://sharepoint.com.evil.example/:b:/s/x?e=1",
    ]
  ) assertEquals(rewriteSharePointUrl(u), u);
});

Deno.test("rewriteShareUrl composes Dropbox and SharePoint", () => {
  assertEquals(
    rewriteShareUrl("https://www.dropbox.com/s/a/b.pdf?dl=0"),
    "https://www.dropbox.com/s/a/b.pdf?dl=1",
  );
  assertEquals(
    rewriteShareUrl("https://t.sharepoint.com/:b:/s/x/y?e=1"),
    "https://t.sharepoint.com/:b:/s/x/y?e=1&download=1",
  );
  assertEquals(rewriteShareUrl("https://example.edu/cds.pdf"), "https://example.edu/cds.pdf");
});

// --- downloader -------------------------------------------------------

type Handler = (req: Request) => Response;

async function withFetch<T>(handler: Handler, fn: () => Promise<T>): Promise<T> {
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input as string, init);
    const resp = handler(req);
    // Response.url is empty for constructed responses; real fetch fills it in
    // (for redirect:"follow" with the final URL).
    Object.defineProperty(resp, "url", { value: req.url });
    return Promise.resolve(resp);
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

const PDF = new TextEncoder().encode("%PDF-1.4\nhello\n%%EOF");
const SHARE = "https://t.sharepoint.com/:b:/s/Site/IQabc?e=xyz&download=1";
const FILE = "https://t.sharepoint.com/sites/Site/Shared%20Documents/cds.pdf";

// Behaves like SharePoint: first hop sets FedAuth and redirects to the file
// path; the file path serves bytes only with the cookie.
const sharepointHandler: Handler = (req) => {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/:b:/")) {
    return new Response(null, {
      status: 302,
      headers: { location: FILE, "set-cookie": "FedAuth=tok123; path=/; secure; HttpOnly" },
    });
  }
  if (req.headers.get("cookie")?.includes("FedAuth=tok123")) {
    return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });
  }
  return new Response(null, {
    status: 302,
    headers: { location: "https://login.microsoftonline.com/common/oauth2/authorize" },
  });
};

Deno.test("downloadWithCaps: SharePoint cookie from first 302 is sent on the next hop", async () => {
  // Guards #613: redirect:"follow" drops Set-Cookie, so the chain ended at login.
  const got = await withFetch(sharepointHandler, () => downloadWithCaps(SHARE));
  assertEquals(got.bytes, PDF);
  assertEquals(got.finalUrl, FILE);
  assertEquals(got.contentType, "application/pdf");
});

Deno.test("downloadWithCaps: SharePoint chain ending at Microsoft login is still auth-walled", async () => {
  const handler: Handler = (req) => {
    if (req.url.startsWith("https://login.microsoftonline.com/")) {
      return new Response("<html>sign in</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response(null, {
      status: 302,
      headers: { location: "https://login.microsoftonline.com/common/oauth2/authorize" },
    });
  };
  const got = await withFetch(handler, () => downloadWithCaps(SHARE));
  assertEquals(authWallOutcome(got.finalUrl), "auth_walled_microsoft");
});

Deno.test("downloadWithCaps: cookies are not sent to an off-host redirect", async () => {
  let loginCookie: string | null = "unset";
  const handler: Handler = (req) => {
    if (req.url.startsWith("https://login.microsoftonline.com/")) {
      loginCookie = req.headers.get("cookie");
      return new Response("x", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response(null, {
      status: 302,
      headers: {
        location: "https://login.microsoftonline.com/x",
        "set-cookie": "FedAuth=secret; path=/",
      },
    });
  };
  await withFetch(handler, () => downloadWithCaps(SHARE));
  assertEquals(loginCookie, null);
});

Deno.test("downloadWithCaps: a refused SharePoint sharing link is not requested again, nor its file", async () => {
  const requested: string[] = [];
  const handler: Handler = (req) => {
    requested.push(req.url);
    return new Response("", { status: 403 });
  };
  const refused = new RefusedUrls();
  const folder = "https://t.sharepoint.com/:f:/s/Site/folder";
  await withFetch(handler, async () => {
    for (const file of [FILE, `${FILE}?other`]) {
      const error = await assertRejects(() => downloadWithCaps(file, folder, refused), PermanentError);
      assertEquals(error.category, "http_403");
    }
  });
  assertEquals(requested, [folder]);
});

Deno.test("downloadWithCaps: a login page that answers 403 is a refusal; one that answers 200 stays an auth wall", async () => {
  const login = "https://login.microsoftonline.com/common/oauth2/authorize";
  for (const status of [403, 200]) {
    const requested: string[] = [];
    const handler: Handler = (req) => {
      requested.push(req.url);
      return req.url === login
        ? new Response("sign in", { status, headers: { "content-type": "text/html" } })
        : new Response(null, { status: 302, headers: { location: login } });
    };
    const refused = new RefusedUrls();
    await withFetch(handler, async () => {
      if (status === 200) {
        assertEquals(authWallOutcome((await downloadWithCaps(SHARE, undefined, refused)).finalUrl), "auth_walled_microsoft");
        assertEquals(refused.any, false);
        return;
      }
      const error = await assertRejects(() => downloadWithCaps(SHARE, undefined, refused), PermanentError);
      assertEquals(error.category, "http_403");
      // Another file that leads to the same login page does not reach it again.
      await assertRejects(() => downloadWithCaps(`${SHARE}&other=1`, undefined, refused), PermanentError);
      assertEquals(requested.filter((u) => u === login).length, 1);
    });
  }
});

Deno.test("downloadWithCaps: SharePoint redirect loop is capped", async () => {
  let calls = 0;
  const handler: Handler = () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: SHARE } });
  };
  await withFetch(handler, async () => {
    await assertRejects(() => downloadWithCaps(SHARE), PermanentError);
  });
  assertEquals(calls, 11);
});

Deno.test("downloadWithCaps: SharePoint redirect to an unsafe host is blocked", async () => {
  const handler: Handler = () =>
    new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
  await withFetch(handler, async () => {
    await assertRejects(() => downloadWithCaps(SHARE), PermanentError, "unsafe");
  });
});

Deno.test("provenanceUrl keeps the Dropbox share link, not the signed download", () => {
  const share = "https://www.dropbox.com/scl/fi/abc/CDS.xlsx?rlkey=k&dl=1";
  const signed = "https://uc434a106fd.dl.dropboxusercontent.com/cd/0/get/XYZ/file?dl=1";
  assertEquals(provenanceUrl(share, signed), share);
});

Deno.test("provenanceUrl keeps the final URL for ordinary redirects", () => {
  const start = "https://example.edu/cds";
  const final = "https://example.edu/files/cds-2025-26.pdf";
  assertEquals(provenanceUrl(start, final), final);
  const sp = "https://csustan.sharepoint.com/sites/x/Shared%20Documents/cds.pdf?ga=1";
  assertEquals(provenanceUrl("https://csustan.sharepoint.com/:b:/s/x/abc?download=1", sp), sp);
});

Deno.test("rewriteCmsBackendUrl maps a Cascade renderfile link to the page's host", () => {
  const backend =
    "https://cwu.cascadecms.com/renderfile/53dc57e10a0000431d7b610f5694c9b7/about/offices/institutional-effectiveness/_documents/cwu_cds_2024-25.pdf";
  const page = "https://www.cwu.edu/about/offices/institutional-effectiveness/reports/index.php";
  assertEquals(
    rewriteCmsBackendUrl(backend, page),
    "https://www.cwu.edu/about/offices/institutional-effectiveness/_documents/cwu_cds_2024-25.pdf",
  );
});

Deno.test("rewriteCmsBackendUrl leaves other links alone", () => {
  const page = "https://www.cwu.edu/reports/index.php";
  const plain = "https://www.cwu.edu/_documents/cds.pdf";
  assertEquals(rewriteCmsBackendUrl(plain, page), plain);
  // Not a renderfile path.
  const other = "https://cwu.cascadecms.com/entity/open.act?id=1";
  assertEquals(rewriteCmsBackendUrl(other, page), other);
  // Page itself on the CMS host: no public host to map to.
  const backend = "https://cwu.cascadecms.com/renderfile/53dc57e10a0000431d7b610f5694c9b7/a/cds.pdf";
  assertEquals(rewriteCmsBackendUrl(backend, "https://cwu.cascadecms.com/a/index.php"), backend);
});

Deno.test("extractCdsAnchors finds the public URL behind a Cascade back-end link", () => {
  const page = "https://www.cwu.edu/about/offices/institutional-effectiveness/reports/index.php";
  const html = `<html><body>
    <a href="https://cwu.cascadecms.com/renderfile/53dc57e10a0000431d7b610f5694c9b7/about/offices/institutional-effectiveness/_documents/cwu_cds_2024-25.pdf">2024-25 Common Data Set</a>
  </body></html>`;
  const urls = extractCdsAnchors(html, page).map((a) => a.url);
  assertEquals(urls, [
    "https://www.cwu.edu/about/offices/institutional-effectiveness/_documents/cwu_cds_2024-25.pdf",
  ]);
});
