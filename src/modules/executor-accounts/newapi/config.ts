import { z } from "zod";

// Allow a reverse proxy's path prefix. Credentials belong to a single
// origin and must not be exposed over an unencrypted remote connection.
export const site = z
  .string()
  .max(2048)
  .refine((text) => {
    if (
      !/^https?:\/\//.test(text) ||
      /[?#\\\s]/.test(text) ||
      !URL.canParse(text)
    )
      return false;
    const url = new URL(text);
    return (
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    );
  })
  .transform((text) => new URL(text).href.replace(/\/+$/, ""));
export const user = z.union([
  z.int().positive(),
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().positive()),
]);
