import { eq } from "drizzle-orm";
import type { Db } from "./access.ts";
import { userPreferences } from "./schema.ts";

export async function preferencesOf(db: Db, userId: string) {
  const [row] = await db.select({ mentionEmail: userPreferences.mentionEmail, reviewEmail: userPreferences.reviewEmail,
    lastCompanyId: userPreferences.lastCompanyId, pictureKey: userPreferences.pictureKey }).from(userPreferences).where(eq(userPreferences.userId, userId));
  return row ?? { mentionEmail: true, reviewEmail: true, lastCompanyId: null, pictureKey: null };
}

/** Asked again right before sending, so an email somebody turned off is not sent. */
export async function wantsEmail(db: Db, userId: string, kind: "mention" | "review") {
  const choice = await preferencesOf(db, userId);
  return kind === "mention" ? choice.mentionEmail : choice.reviewEmail;
}
