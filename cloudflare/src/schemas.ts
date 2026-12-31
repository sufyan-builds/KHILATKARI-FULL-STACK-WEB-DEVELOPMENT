// Input validation. Mirrors the legacy Pydantic rules (lengths, enums, ranges) and is stricter where that was unsafe.
import { z } from "zod";
import { HttpError } from "./lib";

function schemeOf(raw: string): string | null {
  const stripped = raw.replace(/[\s\u0000-\u001f]/g, "").toLowerCase();
  const m = /^([a-z][a-z0-9+.-]*):/.exec(stripped);
  return m ? m[1] : null;
}

const mediaUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => {
    const s = schemeOf(v);
    return s === null || s === "http" || s === "https";
  }, "Only http(s) or relative media URLs are allowed")
  .refine((v) => !v.startsWith("//"), "Protocol-relative URLs are not allowed");

const linkUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => {
    const s = schemeOf(v);
    return s === null || ["http", "https", "tel", "mailto", "whatsapp"].includes(s);
  }, "Disallowed link scheme")
  .refine((v) => !v.startsWith("//"), "Protocol-relative URLs are not allowed");

const mediaList = z
  .array(z.string())
  .max(40)
  .transform((l) => l.map((s) => s.trim()).filter(Boolean))
  .pipe(z.array(mediaUrl));

const price = z.preprocess((v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}, z.number().min(0).max(1e9).nullable());

const availabilityMap: Record<string, string> = {
  available: "Available",
  reserved: "Reserved",
  sold: "Sold",
  archived: "Archived",
};
const availability = z.preprocess(
  (v) => (typeof v === "string" ? availabilityMap[v.trim().toLowerCase()] ?? v : v),
  z.enum(["Available", "Reserved", "Sold", "Archived"]),
);

const categoryName = z.preprocess(
  (v) => (typeof v === "string" && (v.trim() === "" || v.trim() === "All") ? "Chikankari" : v),
  z.string().trim().min(1).max(100),
);

const text = (max: number) => z.string().trim().max(max).nullish();

const productFields = {
  name: z.string().trim().min(2).max(200),
  category: categoryName,
  description: text(5000),
  price,
  priceDisplayMode: z.enum(["fixed_price", "price_on_request"]),
  fabric: text(200),
  craftsmanship: text(300),
  color: text(100),
  occasion: text(200),
  sizes: z.array(z.string().trim().min(1).max(60)).max(30),
  images: mediaList,
  videos: mediaList,
  featured: z.boolean(),
  available: z.boolean(),
  availability,
};

export const ProductCreate = z.object({
  ...productFields,
  slug: z.string().trim().max(200).nullish(),
  category: categoryName.default("Chikankari"),
  price: price.default(null),
  priceDisplayMode: productFields.priceDisplayMode.default("price_on_request"),
  sizes: productFields.sizes.default(["Free Size"]),
  images: mediaList.default([]),
  videos: mediaList.default([]),
  featured: z.boolean().default(false),
  available: z.boolean().default(true),
  availability: availability.default("Available"),
});
export const ProductUpdate = z.object({ ...productFields, slug: z.string().trim().max(200) }).partial();

const framing = z.object({
  zoom: z.number().min(0.5).max(3).default(1),
  posX: z.number().min(0).max(100).default(50),
  posY: z.number().min(0).max(100).default(0),
});

const categoryFields = {
  name: z.string().trim().min(2).max(100),
  slug: z.string().trim().max(120).nullish(),
  description: text(1000),
  coverImage: mediaUrl.or(z.literal("")).nullish(),
  imagePosition: framing.nullish(),
  featuredOnHomepage: z.boolean(),
  homepageDescription: text(1000),
  homepageOrder: z.number().int().min(0).max(10000),
  displayOrder: z.number().int().min(0).max(10000),
  isActive: z.boolean(),
};
export const CategoryCreate = z.object({
  ...categoryFields,
  featuredOnHomepage: z.boolean().default(false),
  homepageOrder: categoryFields.homepageOrder.default(0),
  displayOrder: categoryFields.displayOrder.default(0),
  isActive: z.boolean().default(true),
});
export const CategoryUpdate = z.object(categoryFields).partial();

export const Reassign = z.object({
  sourceCategoryName: z.string().trim().min(1).max(100),
  targetCategoryName: z.string().trim().min(1).max(100),
});

export const CITIES = ["Lahore", "Islamabad", "Rawalpindi", "Peshawar"] as const;
export const STATUSES = ["pending", "contacted", "confirmed", "completed", "cancelled", "rescheduled"] as const;

function isRealDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const AppointmentCreate = z.object({
  customerName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .min(10)
    .max(20)
    .refine((v) => /^\+?\d{10,15}$/.test(v.replace(/[\s\-()]/g, "")), "Invalid phone number"),
  email: z.preprocess((v) => (v === "" ? null : v), z.email().max(200).nullish()),
  city: z.enum(CITIES),
  preferredDate: z.string().refine(isRealDate, "Date must be a valid YYYY-MM-DD date"),
  preferredTime: z.string().trim().min(2).max(100),
  collection: z.string().trim().min(2).max(100),
  interestedPiece: text(200),
  productId: z.string().trim().max(64).nullish(),
  message: text(1000),
  turnstileToken: z.string().max(4096).optional(),
});

export const StatusUpdate = z.object({
  status: z.enum(STATUSES),
  adminNotes: z.string().trim().max(1000).nullish(),
});

export const Login = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(256), // the cap keeps hashing cost bounded
  turnstileToken: z.string().max(4096).optional(),
});

export const PasswordChange = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(12, "Use at least 12 characters").max(256),
});

// ---------- Homepage CMS ----------
const image = z.object({
  id: z.string().max(100).nullish(),
  mediaType: z.enum(["image", "video"]).default("image"),
  imageUrl: mediaUrl.or(z.literal("")).nullish(),
  videoUrl: mediaUrl.or(z.literal("")).nullish(),
  posterUrl: mediaUrl.or(z.literal("")).nullish(),
  zoom: z.number().min(0.5).max(3).default(1),
  posX: z.number().min(0).max(100).default(50),
  posY: z.number().min(0).max(100).default(20),
  title: text(300),
  subtitle: text(1000),
  tag: text(100),
  ctaText: text(100),
  ctaLink: linkUrl.or(z.literal("")).nullish(),
});
const copy = text(3000);
export const HomepageUpdate = z
  .object({
    heroSlides: z.array(image).max(20),
    experienceImage: image,
    galleryStrip: z.array(image).max(40),
    statementSection: z
      .object({
        backgroundImage: image.nullish(),
        headlineMain: copy, headlineItalic: copy, bodyText: copy,
        button1Text: text(100), button1Link: linkUrl.or(z.literal("")).nullish(),
        button2Text: text(100), button2Link: linkUrl.or(z.literal("")).nullish(),
      })
      .partial(),
    aboutPage: z
      .object({
        heroHeadlineMain: copy, heroHeadlineItalic: copy, heroIntroText: copy,
        philosophyHeadline: copy, philosophyPara1: copy, philosophyPara2: copy, philosophyPara3: copy,
        ctaHeadline: copy, ctaBodyText: copy,
        collageImage1: image.nullish(), collageImage2: image.nullish(),
        collageImage3: image.nullish(), collageImage4: image.nullish(),
      })
      .partial(),
    collectionsPage: z.object({ label: copy, heading: copy, description: copy }).partial(),
    expectedUpdatedAt: z.string().max(64).nullish(),
  })
  .partial();

/** Parse a JSON body against a schema, turning every failure into a clean 4xx. */
export async function readBody<T extends z.ZodType>(req: Request, schema: T, maxBytes = 512 * 1024): Promise<z.output<T>> {
  const type = req.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("application/json")) throw new HttpError(415, "Expected application/json");
  if (Number(req.headers.get("content-length") || 0) > maxBytes) throw new HttpError(413, "Request body too large"); // before buffering
  // Without a Content-Length the size is only known while reading, so stop as soon as it is too much.
  const decoder = new TextDecoder();
  let raw = "";
  let length = 0;
  for await (const part of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    length += part.byteLength;
    if (length > maxBytes) throw new HttpError(413, "Request body too large");
    raw += decoder.decode(part, { stream: true });
  }
  raw += decoder.decode();
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Malformed JSON body");
  }
  const r = schema.safeParse(json);
  if (!r.success) {
    const issues = r.error.issues.slice(0, 10).map((i) => ({ field: i.path.join("."), message: i.message }));
    const first = issues[0];
    throw new HttpError(422, first?.field ? `${first.field}: ${first.message}` : "Validation error", issues);
  }
  return r.data;
}
