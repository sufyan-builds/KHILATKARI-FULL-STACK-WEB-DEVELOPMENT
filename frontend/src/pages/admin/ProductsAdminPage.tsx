import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Plus,
  Search,
  Edit2,
  Trash2,
  ExternalLink,
  CheckCircle,
  XCircle,
  Star,
  Sparkles,
  Loader2,
} from "lucide-react";
import { productsService } from "../../services/products";
import type { Product } from "../../types";
import PageHead, { LoadError } from "../../components/admin/PageHead";
import { confirmAction, notify } from "../../components/admin/feedback";
import { getMediaUrl, handleMediaImageError } from "../../utils/media";

export default function ProductsAdminPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [total, setTotal] = useState(0);

  // The API returns at most 100 at a time; read every page so search covers the whole catalogue
  const fetchProducts = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const all: Product[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const { data } = await productsService.adminGetAll({ limit: 100, page });
        if (!data) throw new Error("No data");
        all.push(...data.products);
        pages = data.pages;
        setTotal(data.total);
      }
      setProducts(all);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProducts();
  }, []);

  const handleDelete = async (id: string, name: string) => {
    const yes = await confirmAction({
      title: "Delete this piece?",
      text: `"${name}" will be removed from the website for good. To take it off the website but keep it here, edit it and hide it instead.`,
      action: "Delete",
      danger: true,
    });
    if (!yes) return;
    setDeletingId(id);
    try {
      const res = await productsService.adminDelete(id);
      if (res.success) {
        setProducts((prev) => prev.filter((p) => p.id !== id));
        setTotal((n) => n - 1);
        notify.ok(`"${name}" deleted.`);
      } else {
        notify.error(res.message || "Failed to delete product");
      }
    } catch {
      notify.error("Failed to delete product. Please try again.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleFeatured = async (item: Product) => {
    setTogglingId(item.id);
    try {
      const res = await productsService.adminUpdate(item.id, { featured: !item.featured });
      if (res.success && res.data) {
        setProducts((prev) =>
          prev.map((p) => (p.id === item.id ? { ...p, featured: !item.featured } : p))
        );
        notify.ok(item.featured
            ? `"${item.name}" removed from Featured Pieces.`
            : `"${item.name}" added to Featured Pieces on homepage.`);
      } else {
        notify.error("Failed to update featured status.");
      }
    } catch {
      notify.error("Network error while updating featured status.");
    } finally {
      setTogglingId(null);
    }
  };

  const filtered = products.filter(
    (p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.category.toLowerCase().includes(search.toLowerCase()) ||
      p.color?.toLowerCase().includes(search.toLowerCase())
  );

  const featuredCount = products.filter((p) => p.featured).length;

  return (
    <div className="space-y-4 max-w-7xl mx-auto">
      <PageHead title="Products" note={`${loading ? "–" : total} pieces in the boutique, ${loading ? "–" : featuredCount} featured on the homepage`}>
        <Link to="/admin/products/new" className="btn-primary btn-sm">
          <Plus size={16} aria-hidden /> Add a piece
        </Link>
      </PageHead>

      {/* Featured info banner when no featured products */}
      {!loading && !failed && featuredCount === 0 && (
        <div className="bg-amber-50 border border-amber-200 p-4 text-xs text-amber-800 flex items-start gap-2">
          <Star size={14} className="text-amber-500 flex-shrink-0 mt-0.5" />
          <span>
            No products are currently featured on the homepage. Use the <Star size={11} className="inline" /> toggle in the Featured column below to add pieces to the homepage "Featured Pieces" section.
          </span>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="search"
            aria-label="Search pieces"
            placeholder="Search by name, category or colour"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="form-input pl-11"
          />
        </div>
        {search && (
          <span className="text-xs text-text-muted">{filtered.length} result{filtered.length !== 1 ? "s" : ""}</span>
        )}
      </div>

      {failed && <LoadError what="The catalogue" retry={fetchProducts} />}

      {/* Table */}
      {!failed && (
      <div className="bg-white border border-[#E0D8CE] rounded-xs shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-xs text-text-muted">Loading inventory pieces...</div>
        ) : filtered.length === 0 ? (
          <div className="p-16 text-center text-text-muted">
            <Sparkles size={32} className="mx-auto text-[#C9A96E] mb-2" />
            <p className="text-sm font-medium text-[#1C1814]">No products match your criteria</p>
            <p className="text-xs mt-1">Try another search term or create a new piece.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="stack-table w-full text-left text-xs">
              <thead className="bg-[#FAF8F5] border-b border-[#E0D8CE] uppercase tracking-wider text-text-muted">
                <tr>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold">Piece</th>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold">Category</th>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold">Fabric &amp; Craft</th>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold">Pricing</th>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold text-center">Status</th>
                  {/* ─── Featured column ─── */}
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold text-center">
                    <span className="flex items-center justify-center gap-1">
                      <Star size={12} className="text-[#C9A96E]" /> Featured
                    </span>
                  </th>
                  <th className="py-2.5 px-2.5 first:pl-4 last:pr-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E0D8CE]">
                {filtered.map((item) => (
                  <tr
                    key={item.id}
                    className={`hover:bg-[#FAF8F5]/80 transition-colors ${item.featured ? "bg-[#C9A96E]/5" : ""}`}
                  >
                    {/* Piece Thumbnail & Name */}
                    <td className="py-2.5 px-2.5 first:pl-4 last:pr-4">
                      <div className="flex items-center gap-3">
                        <img
                          src={getMediaUrl(item.images?.[0] || "/images/placeholder.jpg", 160)}
                          alt={item.name}
                          loading="lazy"
                          decoding="async"
                          onError={(e) => handleMediaImageError(e, item.images?.[0])}
                          className="w-10 h-13 object-cover object-top border border-[#E0D8CE] rounded-xs flex-shrink-0"
                        />
                        <div className="min-w-0 xl:min-w-36">
                          <div className="font-semibold text-sm text-[#1C1814]">
                            {item.name}
                          </div>
                          <div className="text-[0.75rem] text-text-muted mt-0.5 max-w-64 xl:max-w-48 xl:truncate" title={item.slug}>
                            {item.slug}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Category */}
                    <td data-label="Category" className="py-2.5 px-2.5 first:pl-4 last:pr-4">
                      <span className="px-2.5 py-1 bg-[#FAF8F5] border border-[#E0D8CE] text-[0.75rem] font-medium text-[#6B5B4E] uppercase tracking-wider">
                        {item.category}
                      </span>
                    </td>

                    {/* Fabric */}
                    <td data-label="Fabric and craft" className="py-2.5 px-2.5 first:pl-4 last:pr-4 text-[#6B5B4E]">
                      <div className="xl:min-w-28">{item.fabric || "—"}</div>
                      <div className="text-[0.75rem] text-text-muted">{item.craftsmanship || "—"}</div>
                    </td>

                    {/* Price */}
                    <td data-label="Price" className="py-2.5 px-2.5 first:pl-4 last:pr-4 text-[#1C1814] font-medium">
                      {item.priceDisplayMode === "fixed_price" && item.price ? (
                        `PKR ${item.price.toLocaleString()}`
                      ) : (
                        <span className="text-text-muted text-[0.75rem] uppercase tracking-wider italic">
                          On Request
                        </span>
                      )}
                    </td>

                    {/* Availability Status */}
                    <td data-label="Status" className="py-2.5 px-2.5 first:pl-4 last:pr-4 text-center">
                      {item.available ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 text-[0.75rem] font-medium">
                          <CheckCircle size={13} aria-hidden /> Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-gray-500 text-[0.75rem] font-medium">
                          <XCircle size={13} /> Archived
                        </span>
                      )}
                    </td>

                    {/* Featured Toggle */}
                    <td data-label="Homepage" className="py-2.5 px-2.5 first:pl-4 last:pr-4 text-center">
                      <button
                        type="button"
                        onClick={() => handleToggleFeatured(item)}
                        disabled={togglingId === item.id}
                        aria-pressed={item.featured}
                        aria-label={`${item.featured ? "Featured" : "Not Featured"}: ${item.name}`}
                        title={item.featured ? "Remove from Featured Pieces" : "Add to Featured Pieces on homepage"}
                        className={`inline-flex flex-col items-center gap-1 cursor-pointer transition-all group ${
                          togglingId === item.id ? "opacity-40 pointer-events-none" : ""
                        }`}
                      >
                        {togglingId === item.id ? (
                          <Loader2 size={18} className="animate-spin text-[#C9A96E]" />
                        ) : item.featured ? (
                          <Star size={18} className="fill-[#C9A96E] text-[#C9A96E] group-hover:fill-transparent transition-all" />
                        ) : (
                          <Star size={18} className="text-[#CFC5B8] group-hover:text-[#C9A96E] transition-colors" />
                        )}
                        <span className={`text-[0.75rem] font-medium ${item.featured ? "text-gold-text" : "text-text-muted"}`}>
                          {item.featured ? "Featured" : "Not Featured"}
                        </span>
                      </button>
                    </td>

                    {/* Actions */}
                    <td className="py-2.5 px-2.5 first:pl-4 last:pr-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Link to={`/products/${item.slug}`} target="_blank" rel="noopener noreferrer" className="icon-btn" aria-label={`View ${item.name} on the website`} title="View on website">
                          <ExternalLink size={16} aria-hidden />
                        </Link>
                        <Link to={`/admin/products/${item.id}/edit`} className="btn-quiet" aria-label={`Edit ${item.name}`}>
                          <Edit2 size={14} aria-hidden /> Edit
                        </Link>
                        <button type="button" disabled={deletingId === item.id} onClick={() => handleDelete(item.id, item.name)} className="icon-btn text-danger" aria-label={`Delete ${item.name}`} title="Delete">
                          <Trash2 size={16} aria-hidden />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}
    </div>
  );
}
