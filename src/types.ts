export type TrackRole = 'original' | 'dubbed' | 'descriptive';

export type AudioOutputFormat = 'mp3' | 'm4a' | 'opus' | 'wav';

export type DownloadMode = 'audio' | 'video';

export interface AudioTrack {
  formatId: string;
  languageCode: string;
  languageName: string;
  nativeName: string;
  role: TrackRole;
  roleLabel: string;
  acodec: string;
  ext: string;
  abr: number | null;
  asr: number | null;
  audioChannels: number | null;
  filesizeApprox: number | null;
  protocol: string;
  formatNote: string;
}

export interface VideoSummary {
  id: string;
  url: string;
  title: string;
  uploader: string;
  duration: number | null;
  thumbnail: string;
  viewCount: number | null;
}

export interface AnalyzeResponse {
  video: VideoSummary;
  audioTracks: AudioTrack[];
  videoQualities: number[];
  cached: boolean;
}

export interface AnalyzeErrorResponse {
  error: string;
  code: 'INVALID_URL' | 'BOT_CHECK_REQUIRED' | 'INVALID_COOKIES' | 'UNAVAILABLE' | 'SERVER_ERROR';
  oembed?: {
    title: string;
    authorName: string;
    thumbnailUrl: string;
  };
}
