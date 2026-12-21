import { creditedAuthor, type FeaturedQuad } from "@/lib/featured-quads";

/**
 * A school's campus photograph beside the school-page header, with the
 * attribution its license asks for: author, license (linked to the deed when
 * there is one) and the Wikimedia Commons file page.
 */
export function SchoolQuadFigure({ quad }: { quad: FeaturedQuad }) {
  const author = creditedAuthor(quad);
  return (
    <figure className="cd-school-quad">
      <div className="cd-school-quad__frame">
        <picture>
          <source srcSet={quad.webpSrc} type="image/webp" />
          <img
            src={quad.jpgSrc}
            alt={quad.alt}
            width={quad.width}
            height={quad.height}
            fetchPriority="high"
          />
        </picture>
      </div>
      <figcaption>
        {quad.placeName ? <span className="cd-school-quad__place">{quad.placeName}</span> : null}{" "}
        <span className="cd-school-quad__credit">
          {/* A credit that already reads "Photo by …" is printed as given. */}
          {author ? `${author.startsWith("Photo by ") ? "" : "Photo: "}${author} · ` : null}
          {quad.licenseUrl ? (
            <a href={quad.licenseUrl} target="_blank" rel="noopener noreferrer">
              {quad.license}
            </a>
          ) : (
            quad.license
          )}{" "}
          ·{" "}
          <a href={quad.commonsUrl} target="_blank" rel="noopener noreferrer">
            Wikimedia Commons
          </a>
        </span>
      </figcaption>
    </figure>
  );
}
