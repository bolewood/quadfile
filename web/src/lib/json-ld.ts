import { REPO_URL } from "./repo";
import { SITE_NAME, SITE_ORIGIN } from "./site";

export const WEBSITE_JSON_LD_ID = `${SITE_ORIGIN}/#website`;
export const ORGANIZATION_JSON_LD_ID = `${SITE_ORIGIN}/#organization`;
export const FOUNDER_JSON_LD_ID = `${SITE_ORIGIN}/about#founder`;
export const PARENT_ORG_JSON_LD_ID = "https://bolewood.com/#organization";

export const FOUNDER_JSON_LD = {
  "@type": "Person",
  "@id": FOUNDER_JSON_LD_ID,
  name: "Anthony Showalter",
  jobTitle: "Founder",
  image: `${SITE_ORIGIN}/about/anthony-showalter.jpg`,
  homeLocation: {
    "@type": "Place",
    name: "Tulsa, Oklahoma",
  },
  sameAs: [
    "https://www.linkedin.com/in/santhonys/",
    "https://github.com/santhonys",
    "https://bolewood.com",
  ],
} as const;

export const ORGANIZATION_JSON_LD = {
  "@type": "Organization",
  "@id": ORGANIZATION_JSON_LD_ID,
  name: SITE_NAME,
  url: SITE_ORIGIN,
  email: "contact@bolewood.com",
  sameAs: [REPO_URL],
  parentOrganization: {
    "@type": "Organization",
    "@id": PARENT_ORG_JSON_LD_ID,
    name: "Bolewood Group, LLC",
    url: "https://bolewood.com",
  },
  founder: {
    "@id": FOUNDER_JSON_LD_ID,
  },
} as const;

export function buildHomeJsonLd(description: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": WEBSITE_JSON_LD_ID,
        name: SITE_NAME,
        url: SITE_ORIGIN,
        description,
        publisher: { "@id": ORGANIZATION_JSON_LD_ID },
      },
      ORGANIZATION_JSON_LD,
      FOUNDER_JSON_LD,
    ] as const,
  };
}

export function buildAboutJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "AboutPage",
        "@id": `${SITE_ORIGIN}/about#webpage`,
        name: `About ${SITE_NAME}`,
        url: `${SITE_ORIGIN}/about`,
        isPartOf: { "@id": WEBSITE_JSON_LD_ID },
        mainEntity: { "@id": ORGANIZATION_JSON_LD_ID },
      },
      ORGANIZATION_JSON_LD,
      FOUNDER_JSON_LD,
    ] as const,
  };
}
