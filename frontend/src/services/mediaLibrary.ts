import api from "./api";
import type { ApiResponse } from "../types";

export interface MediaFile {
  id: string;
  url: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  sizes: string[];
  usedIn: string[];
  trashedAt: string | null;
  canTrash: boolean;
  canPurge: boolean;
}
export interface MediaLibrary {
  files: MediaFile[];
  graceDays: number;
  binDays: number;
  purgeEnabled: boolean;
}

export interface StorageCheck {
  objects: number;
  bytes: number;
  /** What the upload limit is checked against. Differs from `bytes` while something is repairable. */
  countedBytes: number;
  limitBytes: number;
  unfinished: number;
  leftover: number;
  repairable: number;
  /** Only after a repair */
  done: { counted: number; corrected: number; returned: number; cleared: number; removed: number } | null;
  missing: { key: string; name: string | null }[];
  unrecorded: { key: string; sizeBytes: number }[];
}

export const mediaLibraryService = {
  check: async () => (await api.get<ApiResponse<StorageCheck>>("/admin/media/check")).data.data!,
  repair: async () => (await api.post<ApiResponse<StorageCheck>>("/admin/media/repair")).data.data!,
  list: async () => (await api.get<ApiResponse<MediaLibrary>>("/admin/media")).data.data!,
  trash: async (id: string) => (await api.post<ApiResponse<MediaFile>>(`/admin/media/${id}/trash`)).data.data!,
  restore: async (id: string) => (await api.post<ApiResponse<MediaFile>>(`/admin/media/${id}/restore`)).data.data!,
  purge: async (id: string) => void (await api.delete(`/admin/media/${id}`)),
};
