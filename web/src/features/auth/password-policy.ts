import { z } from "zod";

/** The rule the Supabase project is expected to enforce. */
export const PASSWORD_RULE = "Use at least 12 characters with an uppercase letter, a lowercase letter, and a number.";

export const passwordSchema = z.string()
  .min(12, "Use at least 12 characters.")
  .max(72, "Use 72 characters or fewer.")
  .regex(/[a-z]/, "Add a lowercase letter.")
  .regex(/[A-Z]/, "Add an uppercase letter.")
  .regex(/[0-9]/, "Add a number.");
