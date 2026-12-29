import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { SchoolApiNote } from "@/components/SchoolApiNote";
import { keepRenderBriefly } from "@/lib/degraded-render";
import { deriveInks } from "@/lib/derive-inks";
import { getEarlyRoundSchool } from "@/lib/early-rounds";
import { isRoutableSchoolSlug } from "@/lib/school-cache-tags";
import { cachedSchoolInks, schoolInkWrapperProps } from "@/lib/school-inks";

export const dynamic = "force-static";
export const revalidate = 604800;

export default async function SchoolRecordLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ school_id: string }>;
}) {
  const { school_id } = await params;
  // A slug with characters no school can have: 404 before reading any data.
  if (!isRoutableSchoolSlug(school_id)) notFound();
  const inks = await cachedSchoolInks(school_id).catch(async (error) => {
    // Header colors must not take down a school's December announcements, which are in git.
    if (!getEarlyRoundSchool(school_id)) throw error;
    console.warn(`SchoolRecordLayout(${school_id}): ${String(error)}`);
    await keepRenderBriefly();
    return deriveInks(null);
  });
  return (
    <div {...schoolInkWrapperProps(inks)}>
      {children}
      <SchoolApiNote />
    </div>
  );
}
