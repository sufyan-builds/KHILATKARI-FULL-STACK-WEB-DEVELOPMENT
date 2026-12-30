import { useCallback, useEffect, useState } from "react";
import { Download, Film, RotateCcw, Trash2 } from "lucide-react";
import PageHead, { LoadError } from "../../components/admin/PageHead";
import { confirmAction, notify } from "../../components/admin/feedback";
import { apiErrorMessage } from "../../services/api";
import { mediaLibraryService, type MediaFile, type MediaLibrary, type StorageCheck } from "../../services/mediaLibrary";

type View = "all" | "used" | "unused" | "bin";
const VIEWS: { key: View; label: string; has: (f: MediaFile) => boolean }[] = [
  { key: "all", label: "All files", has: (f) => !f.trashedAt },
  { key: "used", label: "In use", has: (f) => !f.trashedAt && f.usedIn.length > 0 },
  { key: "unused", label: "Not used", has: (f) => !f.trashedAt && f.usedIn.length === 0 },
  { key: "bin", label: "Bin", has: (f) => f.trashedAt !== null },
];

const megabytes = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-PK", { day: "numeric", month: "short", year: "numeric" });

export default function MediaLibraryPage() {
  const [data, setData] = useState<MediaLibrary | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>("all");
  const [busy, setBusy] = useState("");
  const [storage, setStorage] = useState<StorageCheck | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    mediaLibraryService.list().then(setData).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const act = async (file: MediaFile, work: () => Promise<unknown>, done: string) => {
    setBusy(file.id);
    try {
      await work();
      notify.ok(done);
    } catch (err) {
      notify.error(apiErrorMessage(err, "That did not work. Please try again."));
    } finally {
      setBusy("");
      load();
    }
  };

  const checkStorage = async () => {
    setBusy("storage");
    try {
      setStorage(await mediaLibraryService.check());
    } catch (err) {
      notify.error(apiErrorMessage(err, "Storage could not be checked. Please try again."));
    } finally {
      setBusy("");
    }
  };

  const purge = async (file: MediaFile) => {
    const yes = await confirmAction({
      title: "Delete this file forever?",
      text: `"${file.name}" and its smaller copies will be removed from storage. This cannot be undone.`,
      action: "Delete forever",
      danger: true,
    });
    if (yes) act(file, () => mediaLibraryService.purge(file.id), "File deleted");
  };

  const shown = data?.files.filter(VIEWS.find((v) => v.key === view)!.has) ?? [];

  return (
    <div className="max-w-7xl mx-auto">
      <PageHead
        title="Media library"
        note="Photos and videos uploaded here. Older Cloudinary images and the site's built-in images are not listed and are never touched."
      />
      {failed ? (
        <LoadError what="Your files" retry={load} />
      ) : (
        <>
          <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label="Show">
            {VIEWS.map((v) => (
              <button key={v.key} type="button" className="chip" aria-pressed={view === v.key} onClick={() => setView(v.key)}>
                {v.label} <span className="tabular-nums inline-block min-w-[3ch]">({data ? data.files.filter(v.has).length : "–"})</span>
              </button>
            ))}
          </div>
          <p className={`text-sm text-text-secondary mb-5 max-w-3xl ${data ? "" : "invisible"}`}>
            A file nothing uses can go to the bin {data?.graceDays} days after upload, and can always be restored.{" "}
            {data?.purgeEnabled
              ? `After ${data.binDays} days in the bin it can be deleted forever.`
              : "Permanent deletion is switched off, so nothing is ever removed from storage."}
          </p>
          {!data ? (
            <div className="media-grid" aria-busy="true" aria-label="Loading files">
              {Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton aspect-[3/4]" />)}
            </div>
          ) : shown.length === 0 ? (
            <div className="panel p-12 text-center text-sm text-text-secondary">
              {view === "bin" ? "The bin is empty." : "No files here yet. Photos you add to products and pages appear in this list."}
            </div>
          ) : (
            <ul className="media-grid">
              {shown.map((f) => (
                <li key={f.id} className="panel flex flex-col">
                  <div className="aspect-[4/3] bg-cream flex items-center justify-center overflow-hidden">
                    {f.contentType.startsWith("video/") ? (
                      <Film size={32} className="text-gold-text" aria-hidden />
                    ) : (
                      <img src={`${f.url}?w=480`} alt="" loading="lazy" className="w-full h-full object-cover" />
                    )}
                  </div>
                  <div className="p-3.5 flex flex-col gap-1.5 flex-1 text-sm">
                    <p className="font-medium truncate" title={f.name}>{f.name}</p>
                    <p className="text-xs text-text-secondary">
                      {megabytes(f.sizeBytes)}, added {day(f.createdAt)}
                      {f.contentType.startsWith("image/") && (f.sizes.length ? `, ${f.sizes.length} ready sizes` : ", original size only")}
                    </p>
                    <p className="text-xs">
                      {f.usedIn.length ? <span className="status status-good">{f.usedIn.join(", ")}</span> : <span className="status">Not used</span>}
                    </p>
                    <div className="mt-auto pt-2 flex flex-wrap gap-2">
                      <a className="btn-quiet" href={`${f.url}?original=1`} target="_blank" rel="noopener noreferrer" aria-label={`Open the original of ${f.name}`}>
                        <Download size={14} aria-hidden /> Original
                      </a>
                      {f.trashedAt ? (
                        <>
                          <button type="button" className="btn-quiet" disabled={busy === f.id} onClick={() => act(f, () => mediaLibraryService.restore(f.id), "File restored")}>
                            <RotateCcw size={14} aria-hidden /> Restore
                          </button>
                          {f.canPurge && (
                            <button type="button" className="btn-quiet btn-quiet-danger" disabled={busy === f.id} onClick={() => purge(f)}>
                              <Trash2 size={14} aria-hidden /> Delete forever
                            </button>
                          )}
                        </>
                      ) : (
                        f.canTrash && (
                          <button type="button" className="btn-quiet" disabled={busy === f.id} onClick={() => act(f, () => mediaLibraryService.trash(f.id), "Moved to the bin")}>
                            <Trash2 size={14} aria-hidden /> Move to bin
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data && <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-text-secondary">
            <button type="button" className="btn-quiet" disabled={busy === "storage"} onClick={checkStorage}>
              {busy === "storage" ? "Checking" : "Check storage"}
            </button>
            <p role="status">
              {storage &&
                `${megabytes(storage.bytes)} of ${Math.round(storage.limitBytes / 1e9)} GB used. ${
                  storage.missing.length || storage.unrecorded.length
                    ? `Files listed here but missing from storage: ${storage.missing.length}${storage.missing.length ? ` (${storage.missing.slice(0, 3).map((m) => m.name || m.key).join(", ")})` : ""}. Stored but not listed here: ${storage.unrecorded.length}. Nothing was changed.`
                    : "Every file is in place."
                }`}
            </p>
          </div>}
        </>
      )}
    </div>
  );
}
