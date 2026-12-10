import { notFound } from "next/navigation";
import { isSettingsSection } from "@/lib/up/routes";

// The workspace layout draws the section (components/up/shell.tsx reads the
// URL); this page only refuses an address that names no section.
export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!isSettingsSection(section)) notFound();
  return null;
}
