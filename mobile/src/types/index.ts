export type SensitivityMode = "strict" | "balanced" | "broad";

export type ScanJobStatus = "queued" | "listing" | "scanning" | "completed" | "failed";

export interface MatchedPhoto {
  file_id: string;
  name: string;
  folder_path: string;
  thumbnail_url: string;
  download_url: string;
  similarity: number;
  confidence_pct: number;
  face_count: number;
  is_group_photo: boolean;
  is_favorite: boolean;
  is_saved: boolean;
  width?: number | null;
  height?: number | null;
  mime_type: string;
}

export interface ScanStatusResponse {
  job_id: string;
  folder_id: string;
  status: ScanJobStatus;
  message: string;
  total_photos: number;
  scanned_photos: number;
  indexed_faces: number;
  cached: boolean;
  sensitivity: SensitivityMode;
  profile_id?: string | null;
  partner_profile_id?: string | null;
  matches: MatchedPhoto[];
  solo_count: number;
  group_count: number;
  favorite_count: number;
  saved_count: number;
  expires_at?: string | null;
  share_url?: string | null;
  error?: string | null;
}

export interface RecentScanSummary {
  job_id: string;
  folder_id: string;
  total_photos: number;
  indexed_faces: number;
  sensitivity: SensitivityMode;
  updated_at: string;
}

export interface ProfileSummary {
  profile_id: string;
  name: string;
  preview_url?: string | null;
  selfie_count: number;
  updated_at: string;
}

export interface SavedSelfieInfo {
  has_saved: boolean;
  profile_id?: string | null;
  name?: string | null;
  preview_url?: string | null;
  selfie_count: number;
  updated_at?: string | null;
}

export interface SelfieAsset {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
}

export interface ServerHealthInfo {
  status: string;
  drive_api_key_configured: boolean;
  google_oauth_client_id?: string;
  ttl_days: number;
}

export interface DriveExportStatus {
  export_id: string;
  status: "running" | "completed" | "failed";
  folder_id: string;
  folder_url: string;
  folder_name: string;
  total: number;
  copied: number;
  failed: number;
  message: string;
  error?: string | null;
}

export type TopPickMode = "all" | "solo" | "group";

export type ReelTemplateId = "beat_drop" | "cinematic" | "speed_ramp" | "polaroid";

export interface ReelAudioAsset {
  name: string;
  file?: File;
}

export interface ReelJobStatus {
  reel_id: string;
  status: "running" | "completed" | "failed";
  template: ReelTemplateId;
  total: number;
  rendered: number;
  progress_pct: number;
  download_url: string;
  message: string;
  error?: string | null;
}

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedFaceInfo {
  face_key: string;
  bbox: NormalizedBox;
  avatar_data_url: string;
  is_current_user: boolean;
  matched_profile_id?: string | null;
  matched_profile_name?: string | null;
  match_count: number;
}

export interface PhotoFacesResponse {
  file_id: string;
  img_width: number;
  img_height: number;
  faces: DetectedFaceInfo[];
}

export interface CoStarSummary {
  face_key: string;
  avatar_data_url: string;
  sample_file_id: string;
  together_count: number;
  total_count: number;
  matched_profile_id?: string | null;
  name?: string | null;
}

export type FocusPersonMode = "person_all" | "together";

export interface FocusPersonResponse {
  job: ScanStatusResponse;
  profile: ProfileSummary;
}

export interface AuthUser {
  user_id: string;
  email: string;
  name: string;
  avatar_url?: string | null;
  auth_provider: string;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}
