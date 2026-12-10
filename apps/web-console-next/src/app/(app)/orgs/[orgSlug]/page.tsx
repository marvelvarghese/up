import { redirect } from "next/navigation";
import { orgHomePath } from "@/lib/solo-mode";

export default function OrgRoot({ params }: { params: { orgSlug: string } }) {
  // The org root resolves to the workspace's home: the messenger.
  redirect(orgHomePath(params.orgSlug));
}
