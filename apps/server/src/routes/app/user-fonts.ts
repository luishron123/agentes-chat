import {
  type ArtifactDeps,
  addUserFont,
  addUserFontFromDrive,
  FONT_MAX_BYTES,
  listUserFonts,
  removeUserFont,
  USER_FONT_MAX_MB,
  userFontCss,
  userFontFile,
  userFontStatic,
} from "@agenteschat/engine";
import { MAX_USER_FONTS } from "@agenteschat/live";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, json, MULTIPART_SLACK_BYTES, noContent, requireSession } from "./context";
import { FontAlignMetrics } from "./schemas";

const tags = ["Fonts"];
const security = [{ session: [] }];
const errors = {
  400: errorResponse("Invalid font or limit reached"),
  401: errorResponse("Not signed in"),
  403: errorResponse("Not allowed"),
  404: errorResponse("Font or Drive file not found"),
};

const IMMUTABLE_PRIVATE = "private, max-age=31536000, immutable";

const UserFont = z
  .object({
    id: z.uuid(),
    ref: z.string().openapi({ description: "Preference value for `ChatPrefs.font` (`user:<id>`)." }),
    cssFamily: z.string().openapi({ description: "Safe CSS / React Native family name (`uf-<id>`)." }),
    family: z.string().openapi({ description: "Family name from the font file (display text only)." }),
    style: z.string(),
    weight: z.number().int(),
    weightRange: z.tuple([z.number().int(), z.number().int()]).nullable(),
    italic: z.boolean(),
    format: z.enum(["ttf", "otf", "woff"]),
    size: z.number().int(),
    embedding: z.enum(["installable", "editable", "preview", "restricted"]),
    metrics: FontAlignMetrics,
    cssUrl: z.string(),
    fileUrl: z.string(),
    staticUrl: z.string(),
    createdAt: z.string(),
  })
  .openapi("UserFont");

const UserFontList = z
  .object({
    fonts: z.array(UserFont),
    limit: z.number().int().openapi({ description: "Maximum number of custom app fonts per person." }),
  })
  .openapi("UserFontList");

const UserFontStatic = z
  .object({
    files: z.record(z.string(), z.string()),
    format: z.enum(["ttf", "otf", "woff"]),
    cssFamily: z.string(),
    metrics: FontAlignMetrics,
  })
  .openapi("UserFontStatic");

const fontFileField = z.any().openapi({
  type: "string",
  format: "binary",
  description: `Font file (.ttf, .otf or .woff, ≤ ${USER_FONT_MAX_MB} MB).`,
});

const FontIdParams = z.object({ fontId: z.uuid() });

/**
 * A person's own custom app fonts (ADR 0220 addendum): upload `.ttf`/`.otf`/`.woff` or copy from the Drive, validated
 * with `readFont` (≤ 10 MB), capped at `MAX_USER_FONTS` per person, and served (raw file, `@font-face` CSS and mobile
 * `static.json`) only to their owner.
 */
export function userFontRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  const session = requireSession(deps.auth);
  app.use("/me/fonts", session);
  app.use("/me/fonts/*", session);
  app.use(
    "/me/fonts",
    bodyLimit({
      maxSize: FONT_MAX_BYTES + MULTIPART_SLACK_BYTES,
      onError: (c) =>
        apiError(c, 413, "font.too_large", `The font is too large (max ${USER_FONT_MAX_MB} MB)`, {
          max: USER_FONT_MAX_MB,
        }),
    }),
  );

  const artifacts = (): ArtifactDeps => {
    const found = deps.extras?.artifacts;
    if (!found) throw new Error("artifacts are not configured on this server");
    return found;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/me/fonts",
      tags,
      security,
      summary: "List your custom app fonts",
      description: "Every custom font you uploaded or brought from the Drive, with its alignment metrics and URLs.",
      responses: { 200: json(UserFontList), 401: errors[401] },
    }),
    async (c) => {
      const fonts = await listUserFonts(db, c.get("user").id);
      return c.json({ fonts, limit: MAX_USER_FONTS }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/me/fonts",
      tags,
      security,
      summary: `Upload a custom app font (.ttf, .otf or .woff, ≤ ${USER_FONT_MAX_MB} MB)`,
      description:
        "Checked with `readFont` (same bounds as live file fonts). Kept as one of yours (up to 10); pass its `ref` (`user:<id>`) to `PUT …/me/chat`.",
      request: {
        body: { required: true, content: { "multipart/form-data": { schema: z.object({ file: fontFileField }) } } },
      },
      responses: {
        201: json(UserFont, "Added"),
        413: errorResponse("The font is too large"),
        429: errorResponse("Too many font uploads"),
        ...errors,
      },
    }),
    async (c) => {
      const user = c.get("user");
      const { file } = c.req.valid("form");
      if (!(file instanceof File)) {
        return apiError(c, 400, "live.font_invalid", "Send the font in the field file");
      }
      if (file.size > FONT_MAX_BYTES) {
        return apiError(c, 413, "font.too_large", `The font is too large (max ${USER_FONT_MAX_MB} MB)`, {
          max: USER_FONT_MAX_MB,
        });
      }
      const limit = await deps.adapters.rateLimiter.consume(`user-fonts:${user.id}`, {
        limit: 20,
        windowMs: 3600_000,
      });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many font uploads. Try again later.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const font = await addUserFont({ db, blobs: deps.adapters.platformBlobs }, user.id, bytes);
      return c.json(font, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/me/fonts/from-drive",
      tags,
      security,
      summary: "Add a custom app font from a Drive file you can read",
      description:
        "Copies a `.ttf`, `.otf` or `.woff` from the Drive into your own app fonts under your read check on that file, then checks it with `readFont`.",
      request: { body: body(z.object({ orgId: z.uuid(), artifactId: z.uuid() })) },
      responses: {
        201: json(UserFont, "Added"),
        429: errorResponse("Too many font uploads"),
        ...errors,
      },
    }),
    async (c) => {
      const user = c.get("user");
      const { orgId, artifactId } = c.req.valid("json");
      const limit = await deps.adapters.rateLimiter.consume(`user-fonts:${user.id}`, {
        limit: 20,
        windowMs: 3600_000,
      });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many font uploads. Try again later.");
      const font = await addUserFontFromDrive(
        { db, blobs: deps.adapters.platformBlobs, artifacts: artifacts() },
        user.id,
        orgId,
        artifactId,
      );
      return c.json(font, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/me/fonts/{fontId}",
      tags,
      security,
      summary: "Remove one of your custom app fonts",
      description:
        "Deletes the font and clears `chatPrefs.font` in any workspace where it was active (falling back to Onest).",
      request: { params: FontIdParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      await removeUserFont(
        { db, blobs: deps.adapters.platformBlobs, pubsub: deps.adapters.pubsub },
        c.get("user").id,
        c.req.valid("param").fontId,
      );
      return c.body(null, 204);
    },
  );

  // `@font-face` stylesheet, served only to the font's owner.
  app.get("/me/fonts/:name{[0-9a-f-]+\\.css}", async (c) => {
    const fontId = c.req.param("name").replace(/\.css$/, "");
    const { css, sha256 } = await userFontCss(db, c.get("user").id, fontId);
    const etag = `"${sha256}"`;
    const headers: Record<string, string> = {
      "content-type": "text/css; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": IMMUTABLE_PRIVATE,
      etag,
    };
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return c.body(css, 200, headers);
  });

  // Mobile static manifest (mirrors `/api/fonts/<id>/static.json`), served only to the font's owner.
  app.openapi(
    createRoute({
      method: "get",
      path: "/me/fonts/{fontId}/static.json",
      tags,
      security,
      summary: "Static font manifest for one of your custom fonts (mobile)",
      description:
        "Mirrors `/api/fonts/<id>/static.json`. When the uploaded font is `.woff`, its URL asks for unwrapped sfnt (`?format=sfnt`) so React Native can load it.",
      request: { params: FontIdParams },
      responses: { 200: json(UserFontStatic), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const data = await userFontStatic(db, c.get("user").id, c.req.valid("param").fontId);
      c.header("cache-control", IMMUTABLE_PRIVATE);
      return c.json(data, 200);
    },
  );

  // Raw font bytes, served only to the font's owner.
  app.get("/me/fonts/:fontId/file", async (c) => {
    const fontId = c.req.param("fontId");
    const unwrapWoff = c.req.query("format") === "sfnt";
    const file = await userFontFile({ db, blobs: deps.adapters.platformBlobs }, c.get("user").id, fontId, {
      unwrapWoff,
    });
    const etag = `"${file.sha256}"`;
    const headers: Record<string, string> = {
      "content-type": file.contentType,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": IMMUTABLE_PRIVATE,
      etag,
    };
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(file.body as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: { ...headers, "content-length": String(file.body.byteLength) },
    });
  });

  return app;
}
