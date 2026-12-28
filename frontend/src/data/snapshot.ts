import raw from "./publicSnapshot.json";
import type { Category, Product, ProductsResponse } from "../types";
import type { HomepageContentConfig } from "../services/homepage";

/**
 * Last published public content, shipped with the site.
 *
 * It gives a first-time visitor real content immediately, before the backend
 * answers. It is only a starting point: every page still requests live data and
 * replaces this as soon as it arrives. Refresh it with `npm run snapshot`.
 */
const snapshot = raw as unknown as {
  homepage: HomepageContentConfig;
  categories: Category[];
  homepageCategories: Category[];
  products: Product[];
  totalProducts: number;
};

const isComplete = snapshot.products.length >= snapshot.totalProducts;

export const snapshotHomepage = (): HomepageContentConfig => snapshot.homepage;
export const snapshotCategories = (): Category[] => snapshot.categories;
export const snapshotHomepageCategories = (): Category[] => snapshot.homepageCategories;

export const snapshotProduct = (slug: string): Product | null =>
  snapshot.products.find((p) => p.slug === slug) ?? null;

export function snapshotProducts(params?: {
  category?: string;
  search?: string;
  featured?: boolean;
  page?: number;
  limit?: number;
}): ProductsResponse | null {
  const page = params?.page ?? 1;
  const limit = params?.limit ?? 12;
  const filtered = Boolean(params?.category || params?.featured);

  // Search and later pages always need the backend. Filtering is only correct
  // when the snapshot holds every product.
  if (params?.search || page !== 1 || (filtered && !isComplete)) return null;

  const wanted = params?.category?.trim().toLowerCase();
  const categoryName = wanted
    ? snapshot.categories.find((c) => c.slug.toLowerCase() === wanted || c.name.toLowerCase() === wanted)?.name
    : undefined;
  if (wanted && !categoryName) return null;

  const matches = snapshot.products.filter(
    (p) => (!categoryName || p.category === categoryName) && (!params?.featured || p.featured)
  );
  if (matches.length === 0) return null;

  const total = filtered ? matches.length : snapshot.totalProducts;
  return {
    products: matches.slice(0, limit),
    total,
    page: 1,
    pages: Math.ceil(total / limit),
  } as ProductsResponse;
}
