import { Platform } from "react-native";
import { File, Paths } from "expo-file-system";
import * as MediaLibrary from "expo-media-library";
import {
  DriveExportStatus,
  MatchedPhoto,
  ProfileSummary,
  RecentScanSummary,
  SavedSelfieInfo,
  ScanStatusResponse,
  SelfieAsset,
  SensitivityMode,
  ServerHealthInfo,
} from "../types";

export function defaultBackendUrl(): string {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  if (Platform.OS === "web" && typeof window !== "undefined" && window.location?.origin) {
    const origin = window.location.origin.replace(/\/+$/, "");
    if (!origin.includes(":8081") && !origin.includes(":19006")) {
      return origin;
    }
  }
  if (Platform.OS === "android") {
    return "http://10.0.2.2:8000";
  }
  return "http://localhost:8000";
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(text || `Server returned HTTP ${res.status}`);
  }
  if (!res.ok) {
    throw new Error(parsed?.detail || parsed?.error || `Request failed (${res.status})`);
  }
  return parsed as T;
}

async function appendSelfiesToForm(form: FormData, selfies: SelfieAsset[]): Promise<void> {
  for (let i = 0; i < selfies.length; i += 1) {
    const asset = selfies[i];
    const name = asset.fileName || `selfie_${i + 1}.jpg`;
    const type = asset.mimeType || "image/jpeg";
    if (Platform.OS === "web") {
      const resp = await fetch(asset.uri);
      const blob = await resp.blob();
      form.append("selfies", blob, name);
    } else {
      form.append("selfies", { uri: asset.uri, name, type } as any);
    }
  }
}

export async function fetchServerHealth(backendUrl: string): Promise<ServerHealthInfo> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/health`);
  return parseJsonOrThrow<ServerHealthInfo>(res);
}

export async function fetchRecentScans(backendUrl: string): Promise<RecentScanSummary[]> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/scans?limit=5`);
  return parseJsonOrThrow<RecentScanSummary[]>(res);
}

export async function fetchProfiles(backendUrl: string): Promise<ProfileSummary[]> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/profiles`);
  return parseJsonOrThrow<ProfileSummary[]>(res);
}

export async function saveNamedProfile(params: {
  backendUrl: string;
  name: string;
  selfies: SelfieAsset[];
  profileId?: string;
}): Promise<ProfileSummary> {
  const form = new FormData();
  form.append("name", params.name.trim() || "Friend");
  if (params.profileId) {
    form.append("profile_id", params.profileId);
  }
  await appendSelfiesToForm(form, params.selfies);
  const res = await fetch(`${cleanBaseUrl(params.backendUrl)}/api/profiles`, {
    method: "POST",
    body: form,
  });
  return parseJsonOrThrow<ProfileSummary>(res);
}

export async function deleteProfile(backendUrl: string, profileId: string): Promise<void> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/profiles/${encodeURIComponent(profileId)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}

export async function fetchSavedSelfie(backendUrl: string): Promise<SavedSelfieInfo> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/profile/selfie`);
  return parseJsonOrThrow<SavedSelfieInfo>(res);
}

export async function clearSavedSelfie(backendUrl: string): Promise<SavedSelfieInfo> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/profile/selfie`, { method: "DELETE" });
  return parseJsonOrThrow<SavedSelfieInfo>(res);
}

export async function startScan(params: {
  backendUrl: string;
  driveUrl: string;
  sensitivity: SensitivityMode;
  oauthToken?: string;
  useSavedSelfie?: boolean;
  profileId?: string;
  profileName?: string;
  selfies: SelfieAsset[];
}): Promise<ScanStatusResponse> {
  const base = cleanBaseUrl(params.backendUrl);
  const form = new FormData();
  form.append("drive_url", params.driveUrl.trim());
  form.append("sensitivity", params.sensitivity);
  form.append("use_saved_selfie", params.useSavedSelfie ? "true" : "false");
  if (params.profileId) {
    form.append("profile_id", params.profileId);
  }
  if (params.profileName?.trim()) {
    form.append("profile_name", params.profileName.trim());
  }
  if (params.oauthToken?.trim()) {
    form.append("oauth_token", params.oauthToken.trim());
  }

  await appendSelfiesToForm(form, params.selfies);

  const res = await fetch(`${base}/api/scans`, {
    method: "POST",
    body: form,
  });
  return parseJsonOrThrow<ScanStatusResponse>(res);
}

export async function getScanStatus(backendUrl: string, jobId: string): Promise<ScanStatusResponse> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/scans/${jobId}`);
  return parseJsonOrThrow<ScanStatusResponse>(res);
}

export async function requeryScan(
  backendUrl: string,
  jobId: string,
  opts: {
    sensitivity?: SensitivityMode;
    profileId?: string;
    partnerProfileId?: string;
    clearPartner?: boolean;
  }
): Promise<ScanStatusResponse> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/scans/${jobId}/requery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sensitivity: opts.sensitivity ?? null,
      profile_id: opts.profileId ?? null,
      partner_profile_id: opts.partnerProfileId ?? null,
      clear_partner: Boolean(opts.clearPartner),
    }),
  });
  return parseJsonOrThrow<ScanStatusResponse>(res);
}

export async function updatePhotoMarks(
  backendUrl: string,
  folderId: string,
  fileIds: string[],
  marks: { is_favorite?: boolean; is_saved?: boolean }
): Promise<void> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/folders/${encodeURIComponent(folderId)}/marks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      file_ids: fileIds,
      is_favorite: marks.is_favorite ?? null,
      is_saved: marks.is_saved ?? null,
    }),
  });
  await parseJsonOrThrow(res);
}

function withOauth(url: string, oauthToken?: string): string {
  if (!oauthToken?.trim()) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}oauth_token=${encodeURIComponent(oauthToken.trim())}`;
}

export function buildThumbnailUrl(photo: MatchedPhoto, oauthToken?: string): string {
  return withOauth(photo.thumbnail_url, oauthToken);
}

export function buildDownloadUrl(photo: MatchedPhoto, oauthToken?: string): string {
  return withOauth(photo.download_url, oauthToken);
}

export async function downloadSelectedAsZip(
  backendUrl: string,
  folderId: string,
  fileIds: string[],
  oauthToken?: string
): Promise<{ copied: number; total: number }> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/photos/${folderId}/zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_ids: fileIds, oauth_token: oauthToken?.trim() || null }),
  });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(msg || `ZIP download failed (${res.status})`);
  }
  const copied = Number(res.headers.get("X-MomentMatch-Copied") || fileIds.length);
  const total = Number(res.headers.get("X-MomentMatch-Total") || fileIds.length);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = `momentmatch_${copied}_photos.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
  return { copied, total };
}

export async function startDriveExport(params: {
  backendUrl: string;
  folderId: string;
  fileIds: string[];
  oauthToken: string;
  folderName: string;
  makePublic?: boolean;
}): Promise<DriveExportStatus> {
  const res = await fetch(`${cleanBaseUrl(params.backendUrl)}/api/photos/${params.folderId}/drive-export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      file_ids: params.fileIds,
      oauth_token: params.oauthToken.trim(),
      folder_name: params.folderName.trim() || "MomentMatch Photos",
      make_public: params.makePublic ?? true,
    }),
  });
  return parseJsonOrThrow<DriveExportStatus>(res);
}

export async function getDriveExportStatus(
  backendUrl: string,
  exportId: string
): Promise<DriveExportStatus> {
  const res = await fetch(`${cleanBaseUrl(backendUrl)}/api/drive-exports/${exportId}`);
  return parseJsonOrThrow<DriveExportStatus>(res);
}

export async function savePhotoToGallery(photo: MatchedPhoto, oauthToken?: string): Promise<void> {
  const url = buildDownloadUrl(photo, oauthToken);

  if (Platform.OS === "web") {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
    const blob = await resp.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = photo.name || `${photo.file_id}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
    return;
  }

  const perm = await MediaLibrary.requestPermissionsAsync(true);
  if (!perm.granted) {
    throw new Error("Photo library permission is required to save images.");
  }

  const safeName = (photo.name || `${photo.file_id}.jpg`).replace(/[^A-Za-z0-9._-]/g, "_");
  const destination = new File(Paths.cache, `${Date.now()}_${safeName}`);
  const downloaded = await File.downloadFileAsync(url, destination, { idempotent: true });
  try {
    await MediaLibrary.saveToLibraryAsync(downloaded.uri);
  } finally {
    if (downloaded.exists) {
      downloaded.delete();
    }
  }
}
