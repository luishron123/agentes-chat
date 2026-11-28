import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * A person's own app fonts (ADR 0220 addendum): `.ttf`, `.otf` or `.woff` files uploaded or copied from the Drive,
 * checked with `readFont` (≤ 10 MB), stored in platform storage (`user-fonts/{userId}/{id}.{format}`), and served
 * only to their owner. Selected per workspace via `organization_members.chat_prefs.font` as `user:<id>`.
 */
export const userFonts = pgTable(
  "user_fonts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blobKey: text().notNull(),
    /** `ttf` | `otf` | `woff`, from `readFont`. */
    format: text().$type<"ttf" | "otf" | "woff">().notNull(),
    /** `font/ttf` | `font/otf` | `font/woff`, from `fontMediaType`. */
    contentType: text().notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    /** Family name as the font file gives it (`readFont`), shown only as text in the picker. */
    family: text().notNull(),
    /** Style name ("Regular", "Bold Italic"), from `readFont`. */
    style: text().notNull(),
    /** 100..900 from OS/2 (`readFont`). */
    weight: integer().notNull(),
    /** Variable font `wght` axis `[min, max]` when present; null for a static face. */
    weightRange: jsonb().$type<[number, number] | null>(),
    italic: boolean().notNull().default(false),
    /** Embedding rights from OS/2 `fsType` (`installable` | `editable` | `preview` | `restricted`). */
    embedding: text().$type<"installable" | "editable" | "preview" | "restricted">().notNull(),
    /** Vertical alignment metrics (`ascent`, `descent`, `capHeight`, `xHeight`, `capMid`, `capTop`). */
    metrics: jsonb()
      .$type<{
        ascent: number;
        descent: number;
        capHeight: number;
        xHeight: number;
        capMid: number;
        capTop: number;
      }>()
      .notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.userId, t.createdAt), index().on(t.userId, t.sha256)],
);
