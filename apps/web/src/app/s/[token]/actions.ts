"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifySharePassword } from "@/server/services/public-share";
import { clientIp, SHARE_PROOF_COOKIE } from "./share-support";

/** Verifies the password, stores a proof in an httpOnly cookie scoped to this link, reloads the page. */
export async function submitSharePassword(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  if (token.length < 20 || token.length > 200) redirect("/");
  const res = await verifySharePassword(token, password, await clientIp());
  if (res.status === "ok") {
    (await cookies()).set(SHARE_PROOF_COOKIE, res.proof, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: `/s/${token}`,
      maxAge: 8 * 3600,
    });
    redirect(`/s/${token}`);
  }
  redirect(`/s/${token}?e=${res.status === "rate_limited" ? "rate" : "wrong"}`);
}
