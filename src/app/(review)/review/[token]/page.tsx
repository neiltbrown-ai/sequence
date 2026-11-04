import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPageByToken, getResponse } from "@/lib/review/server";
import ReviewForm from "@/components/review/review-form";

// Token-gated and stateful; calls createAdminClient(). Never prerender.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Conversation Review" },
  robots: { index: false, follow: false, nocache: true },
  // No OG/Twitter preview for a private link.
  openGraph: null,
  twitter: null,
};

export default async function ReviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const page = await getPageByToken(token);
  if (!page) notFound();

  const response = await getResponse(page.id);

  return (
    <ReviewForm
      token={token}
      reviewerName={page.reviewer_name}
      content={page.content}
      initialState={response.state}
      initialUpdatedAt={response.updated_at || null}
      initialSubmittedAt={response.submitted_at}
    />
  );
}
