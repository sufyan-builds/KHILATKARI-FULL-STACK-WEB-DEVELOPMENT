import type { ReactNode } from "react";

export default function PageHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {note && <p>{note}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2.5">{children}</div>}
    </div>
  );
}

export function LoadError({ what, retry }: { what: string; retry: () => void }) {
  return (
    <div role="alert" className="panel p-10 text-center">
      <p className="mb-4 text-sm">{what} could not be loaded. Please check your connection.</p>
      <button type="button" className="btn-outline btn-sm" onClick={retry}>Try again</button>
    </div>
  );
}
