import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { VideoRung, VideoRungCustom } from '@inkadra/shared';
import { trackTool } from '../monitor/children.ts';
import {
  encoderMemory,
  FFMPEG_MEMORY,
  gpuDecodes,
  SOFTWARE_ENCODER,
  type VideoEncoder,
  videoPipeline,
} from './hwaccel.ts';
import {
  DEFAULT_VIDEO_QUALITY,
  parseBitrate,
  type RungRate,
  rungRate,
  type VideoQuality,
} from './quality.ts';
import { ffmpegError, keepTail, limitedCommand, runTool, toolEnv } from './tools.ts';

export { type MediaTools, mediaTools, resetMediaTools } from './tools.ts';

/**
 * Container formats the worker opens. Uploads are untrusted: playlists (HLS, concat, …) could
 * make ffmpeg read other files or fetch URLs, so ffmpeg only gets these demuxers and the file
 * protocol.
 */
const FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,mxf';
/** The same for audio files (#327): only the demuxers of the formats audio cards take. */
const AUDIO_FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,aac,ogg,flac,aiff,caf';

/**
 * Input options of an untrusted video whose sniffed type is `container`. QuickTime and MP4 also
 * get `-enable_drefs 0`: external references are off by default in ffmpeg, said again here as
 * defence in depth (see privateInput). Only there: ffmpeg refuses the option for any other
 * demuxer.
 */
export function safeInput(container: string | null) {
  const audio = container?.startsWith('audio/') ?? false;
  const mov = ['video/quicktime', 'video/mp4', 'audio/mp4'].includes(container ?? '');
  return [
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    audio ? AUDIO_FORMATS : FORMATS,
    ...(mov ? ['-enable_drefs', '0'] : []),
  ];
}

/** Video container from the first bytes, or null if it is not one ffmpeg should open. */
export function sniffVideo(head: Uint8Array): string | null {
  const text = (from: number, length: number) =>
    String.fromCharCode(...head.subarray(from, from + length));
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  if (text(4, 4) === 'ftyp') return text(8, 2) === 'qt' ? 'video/quicktime' : 'video/mp4';
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return 'video/webm';
  if (text(0, 4) === 'RIFF' && text(8, 3) === 'AVI') return 'video/x-msvideo';
  if (starts(0x00, 0x00, 0x01, 0xba)) return 'video/mpeg';
  if (starts(0x06, 0x0e, 0x2b, 0x34)) return 'application/mxf';
  // What follows starts with letters a text may have at the same place; a text has no control
  // characters but tabs and new lines, and the headers of a video always do.
  if (head.every((b) => b >= 0x20 || (b >= 0x09 && b <= 0x0d))) return null;
  // QuickTime files of before `ftyp` start with another atom, after its size: of the header at
  // least, 0 up to the end of the file, 1 when a 64-bit size follows.
  const size = head.length < 8 ? 0 : new DataView(head.buffer, head.byteOffset).getUint32(0);
  if (text(4, 4) === 'wide' && size === 8) return 'video/quicktime';
  if (['mdat', 'moov', 'free', 'skip'].includes(text(4, 4)) && (size < 2 || size >= 8))
    return 'video/quicktime';
  if (head[0] === 0x47 && head[188] === 0x47) return 'video/mp2t';
  // AVCHD and Blu-ray (`.m2ts`, `.mts`): four bytes of timecode before each packet, whose header
  // has no error, is not scrambled and says what follows it.
  const packet = (at: number) =>
    head[at] === 0x47 &&
    ((head[at + 1] ?? 0x80) & 0x80) === 0 &&
    ((head[at + 3] ?? 0) & 0xc0) === 0 &&
    ((head[at + 3] ?? 0) & 0x30) !== 0;
  if (packet(4) && packet(196)) return 'video/mp2t';
  return null;
}

/**
 * Audio container from the first bytes (#327), or null: MP3 (with or without ID3), ADTS AAC,
 * WAV, Ogg, FLAC, MP4/M4A, WebM (voice notes from Chrome and Firefox), AIFF and CAF.
 */
export function sniffAudio(head: Uint8Array): string | null {
  const text = (from: number, length: number) =>
    String.fromCharCode(...head.subarray(from, from + length));
  const b1 = head[1] ?? 0;
  if (text(0, 3) === 'ID3') return 'audio/mpeg';
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WAVE') return 'audio/wav';
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  if (text(0, 4) === 'fLaC') return 'audio/flac';
  if (text(4, 4) === 'ftyp') return 'audio/mp4';
  if (text(0, 4) === '\x1a\x45\xdf\xa3') return 'audio/webm';
  if (text(0, 4) === 'FORM' && ['AIFF', 'AIFC'].includes(text(8, 4))) return 'audio/aiff';
  if (text(0, 4) === 'caff') return 'audio/x-caf';
  // Frame sync: layer 00 is ADTS AAC, any other layer MPEG audio.
  if (head[0] === 0xff && (b1 & 0xf6) === 0xf0) return 'audio/aac';
  if (head[0] === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0) return 'audio/mpeg';
  return null;
}

/** Audio every browser plays as it is, by sniffed container: the rest gets an AAC copy. */
const PLAYABLE_AUDIO: Record<string, string[]> = {
  'audio/mpeg': ['mp3'],
  'audio/aac': ['aac'],
  'audio/mp4': ['aac', 'mp3'],
  'audio/wav': ['pcm_s16le', 'pcm_s24le', 'pcm_u8', 'pcm_f32le'],
  'audio/flac': ['flac'],
};

export interface VideoInfo {
  durationMs: number | null;
  /** Of the picture as shown, rotation applied. */
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  frameRate: number | null;
  /** Pixel format of the video stream (`yuv420p`, `yuv422p10le`…). */
  pixelFormat: string | null;
  /** HDR transfer: PQ (HDR10, Dolby Vision 8.1) or HLG (iPhone); null for SDR. */
  hdr?: 'pq' | 'hlg' | null;
  /** Bits per sample of the picture: 8, 10, 12. */
  bits?: number;
  /** Interlaced fields (DV, XDCAM 1080i, AVCHD), to deinterlace. */
  interlaced?: boolean;
  /** Turned by its display matrix (phone videos): ffmpeg rotates it on the CPU only. */
  rotated?: boolean;
  /** Channels of each audio track, in order (`[1, 1]`: two mono tracks of a camera). */
  audioChannels?: number[];
}

interface ProbeStream {
  color_transfer?: string;
  field_order?: string;
  channels?: number;
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: Array<{ rotation?: number }>;
}

const rate = (value: string | undefined) => {
  const [n, d] = (value ?? '').split('/').map(Number);
  const fps = d ? (n ?? 0) / d : Number.NaN;
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Math.round(fps * 1000) / 1000 : null;
};

/** Largest value of an `integer` column, and of a Node timer: longer durations are lies. */
export const MAX_INT32 = 2 ** 31 - 1;

const name = (value: string | undefined) =>
  value && /^[a-z0-9_.-]{1,40}$/i.test(value) ? value.toLowerCase() : null;

/** The fields of an ffprobe JSON answer the worker keeps; anything odd becomes null. */
export function parseProbe(json: unknown): VideoInfo {
  const data = (json ?? {}) as { format?: { duration?: string }; streams?: ProbeStream[] };
  const streams = Array.isArray(data.streams) ? data.streams : [];
  // Cover art of an MP4 or MKV is a "video" stream too: never take it for the picture.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const audios = streams.filter((s) => s.codec_type === 'audio');
  const seconds = Number(data.format?.duration);
  const ms = Math.round(seconds * 1000);
  const rotation = Math.abs(video?.side_data_list?.find((d) => d.rotation)?.rotation ?? 0);
  const turned = rotation === 90 || rotation === 270;
  const size = (v: number | undefined) =>
    v !== undefined && Number.isInteger(v) && v > 0 ? v : null;
  return {
    // A header can claim any length: one past what the row holds is discarded, not saved.
    durationMs: Number.isFinite(ms) && ms > 0 && ms <= MAX_INT32 ? ms : null,
    width: size(turned ? video?.height : video?.width),
    height: size(turned ? video?.width : video?.height),
    videoCodec: name(video?.codec_name),
    audioCodec: name(audio?.codec_name),
    frameRate: rate(video?.avg_frame_rate) ?? rate(video?.r_frame_rate),
    pixelFormat: name(video?.pix_fmt),
    hdr: HDR_TRANSFERS[video?.color_transfer ?? ''] ?? null,
    bits: bitsOf(video?.pix_fmt),
    interlaced: ['tt', 'bb', 'tb', 'bt'].includes(video?.field_order ?? ''),
    rotated: rotation % 360 !== 0,
    audioChannels: audios.map((a) =>
      Number.isInteger(a.channels) && (a.channels ?? 0) > 0 ? (a.channels as number) : 0,
    ),
  };
}

const HDR_TRANSFERS: Record<string, 'pq' | 'hlg'> = { smpte2084: 'pq', 'arib-std-b67': 'hlg' };

/** Bits per sample from a pixel format name: `yuv420p10le` is 10, `p010le` 10, the rest 8. */
const bitsOf = (format: string | undefined) => {
  const m = /p(\d{2})(le|be)?$/.exec(format ?? '') ?? /^p0(\d{2})/.exec(format ?? '');
  const bits = m ? Number(m[1]) : 8;
  return bits >= 9 && bits <= 16 ? bits : 8;
};

export async function probeVideo(
  ffprobe: string,
  file: string,
  container: string | null,
): Promise<VideoInfo> {
  const stdout = await runTool(
    ffprobe,
    [
      '-v',
      'error',
      ...safeInput(container),
      '-show_entries',
      'format=duration:stream=codec_type,codec_name,pix_fmt,width,height,avg_frame_rate,' +
        'r_frame_rate,color_transfer,field_order,channels:stream_disposition=attached_pic:' +
        'stream_side_data=rotation',
      '-of',
      'json',
      file,
    ],
    { timeoutMs: 30_000, memoryBytes: FFMPEG_MEMORY, maxBuffer: 1024 * 1024 },
  );
  return parseProbe(JSON.parse(stdout.toString('utf8')));
}

/**
 * Writes one frame as PNG: a tenth of the way in (at most 5 s), which skips black leaders and
 * fades, or the first frame of very short clips. ffmpeg applies the rotation of phone videos.
 */
export async function extractPoster(
  ffmpeg: string,
  file: string,
  out: string,
  durationMs: number | null,
  container: string | null,
): Promise<void> {
  const at = durationMs ? Math.min(5, durationMs / 10_000) : 0;
  const grab = (seek: number) =>
    runTool(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-y',
        ...safeInput(container),
        '-ss',
        seek.toFixed(3),
        '-i',
        file,
        '-frames:v',
        '1',
        '-an',
        '-vf',
        "scale='min(2048,iw)':-2",
        '-f',
        'image2',
        '-c:v',
        'png',
        out,
      ],
      { timeoutMs: 120_000, memoryBytes: FFMPEG_MEMORY, fileBytes: 256 * 1024 * 1024 },
    );
  const written = async () => (await stat(out).catch(() => null))?.size ?? 0;
  // Seeking past the end of a broken or variable-rate file writes nothing: try the start.
  try {
    await grab(at);
    if ((await written()) > 0) return;
  } catch (err) {
    if (at === 0) throw err;
  }
  await grab(0);
  if ((await written()) === 0) throw new Error('ffmpeg wrote no poster frame');
}

// Playable copies (decision 0048) ---------------------------------------------------------

/** What the instance allows for playable copies, from the VIDEO_PROXY_* settings. */
export interface ProxySettings {
  enabled: boolean;
  /** Longest source in seconds; 0 = no limit. */
  maxDurationS: number;
  /** Largest source in bytes; 0 = no limit. */
  maxSourceBytes: number;
  /** Shorter side of the copy, in pixels (VIDEO_PROXY_RESOLUTION, else 1080). */
  resolution: number;
  /** Quality preset (decision 0128): the rate and quality of each size. */
  quality: VideoQuality;
  /** Cap on the peak video bitrate, as ffmpeg reads it (VIDEO_PROXY_BITRATE); null: the preset's. */
  bitrate: string | null;
  /** Rungs of the ladder made and stored (decision 0128), smallest first. */
  rungs: VideoRung[];
  /** Originals the browser plays: the ladder only when heavy, always, or never. */
  playable: 'heavy' | 'always' | 'never';
  /** Values the admin set over the preset, by rung (Advanced, decision 0128). */
  custom?: Partial<Record<VideoRung, VideoRungCustom>>;
  /** Encoder threads of one copy. */
  threads: number;
  /** Detected when the worker starts (VIDEO_PROXY_HWACCEL); libx264 if unset. */
  encoder?: VideoEncoder;
}

export const DEFAULT_PROXY_SETTINGS: ProxySettings = {
  enabled: true,
  maxDurationS: 7200,
  maxSourceBytes: 0,
  resolution: 1080,
  quality: DEFAULT_VIDEO_QUALITY,
  bitrate: null,
  rungs: ['480', '720', '1080'],
  playable: 'heavy',
  threads: 2,
};

/**
 * Longest a copy may run, whatever the video: 4 hours. A copy that stops progressing is killed
 * long before, by the stall watchdog (StallWatch).
 */
export const PROXY_MAX_RUN_MS = 4 * 60 * 60 * 1000;

/** 8-bit 4:2:0 H.264, which every browser decodes. */
const plainH264 = (info: VideoInfo) =>
  info.videoCodec === 'h264' && (info.pixelFormat === 'yuv420p' || info.pixelFormat === 'yuvj420p');

/**
 * Whether a browser plays the original as it is: H.264 (8-bit 4:2:0) with AAC, MP3 or no
 * sound in an MP4, or VP8 or VP9 with Opus, Vorbis or no sound in a WebM. QuickTime,
 * Matroska with other codecs, AVI, MPEG and MXF are not played reliably by every browser.
 */
export function webPlayable(container: string, info: VideoInfo): boolean {
  if (container === 'video/mp4')
    return plainH264(info) && [null, 'aac', 'mp3'].includes(info.audioCodec);
  if (container === 'video/webm')
    return (
      // Not AV1: Safari decodes it only on hardware with an AV1 decoder (decision 0128).
      ['vp8', 'vp9'].includes(info.videoCodec ?? '') &&
      [null, 'opus', 'vorbis'].includes(info.audioCodec)
    );
  return false;
}

/**
 * What to do about the playable copy of a video: `none` when the original plays (or has no
 * picture at all), `skip` when one is needed but the instance does not make it, `make`
 * otherwise.
 */
export function proxyPlan(
  container: string,
  info: VideoInfo,
  sourceBytes: number,
  settings: ProxySettings,
): 'none' | 'skip' | 'make' {
  if (container.startsWith('audio/')) {
    // Audio files (#327): Ogg, Opus, WebM voice notes, AIFF, CAF, ALAC get an AAC copy.
    const plays = PLAYABLE_AUDIO[container]?.includes(info.audioCodec ?? '') ?? false;
    if (!info.audioCodec || plays) return 'none';
  } else if (!info.videoCodec || webPlayable(container, info)) return 'none';
  // A video with no duration is still copied: `-t` and the timeout use the caps.
  return withinLimits(info, sourceBytes, settings) ? 'make' : 'skip';
}

/** Copies are on, and the source is within the size and duration limits of the instance. */
export function withinLimits(info: VideoInfo, sourceBytes: number, settings: ProxySettings) {
  if (!settings.enabled) return false;
  if (settings.maxSourceBytes > 0 && sourceBytes > settings.maxSourceBytes) return false;
  return !(settings.maxDurationS > 0 && (info.durationMs ?? 0) > settings.maxDurationS * 1000);
}

/** Seconds a copy is planned for: the duration, else the limit of the instance or 4 hours. */
function plannedSeconds(info: VideoInfo, settings: ProxySettings) {
  const cap = settings.maxDurationS > 0 ? settings.maxDurationS : PROXY_MAX_RUN_MS / 4000;
  return info.durationMs ? Math.min(info.durationMs / 1000, cap) : cap;
}

/** Shorter side of the copy of `info`: the source's, at most the resolution of `settings`. */
function copySide(info: VideoInfo, settings: ProxySettings) {
  const short = Math.min(info.width ?? Infinity, info.height ?? Infinity);
  return Number.isFinite(short) ? Math.min(short, settings.resolution) : settings.resolution;
}

/** Rate of the copy of `info`: the preset's for its size and frame rate, under the cap. */
export function proxyRate(info: VideoInfo, settings: ProxySettings): RungRate {
  return rungRate(
    settings.quality,
    copySide(info, settings),
    info.frameRate,
    parseBitrate(settings.bitrate),
  );
}

/** Average bitrate of a whole source file, bit/s, or null without a duration. */
export const sourceBitrate = (info: VideoInfo, sourceBytes: number) =>
  info.durationMs ? (sourceBytes * 8 * 1000) / info.durationMs : null;

/**
 * H.264 that already fits only changes container: the picture is copied, not re-encoded. It
 * fits when it is 8-bit 4:2:0, no larger than the copy, at most 60 frames per second, and no
 * heavier than the peak of the High preset at its size (a 100 Mbit/s camera file is encoded).
 */
export function copiesVideo(info: VideoInfo, settings: ProxySettings, sourceBytes: number) {
  const short = Math.min(info.width ?? Infinity, info.height ?? Infinity);
  if (!plainH264(info) || short > settings.resolution) return false;
  if ((info.frameRate ?? 0) > 60) return false;
  const rate = sourceBitrate(info, sourceBytes);
  // Below the smallest rung, the rate of the smallest rung: a tiny clip is not "heavy".
  return rate !== null && rate <= rungRate('high', Math.max(short, 480), info.frameRate).peak;
}

/**
 * Largest playable copy ffmpeg may write (`-fs`): half again what the peak bitrates give over
 * the planned length (the source size for a remux), never more than the largest source.
 */
export function proxyMaxBytes(info: VideoInfo, settings: ProxySettings, sourceBytes: number) {
  const margin = 16 * 1024 * 1024;
  const video = info.videoCodec ? proxyRate(info, settings).peak : 0;
  const estimate = copiesVideo(info, settings, sourceBytes)
    ? sourceBytes * 1.1
    : (plannedSeconds(info, settings) * (video + 384_000) * 1.5) / 8;
  const capped =
    settings.maxSourceBytes > 0 ? Math.min(estimate, settings.maxSourceBytes * 1.1) : estimate;
  return Math.ceil(capped + margin);
}

/**
 * Whether `encoder` decodes `info` on the GPU (else the CPU decodes, and it is capped as such).
 * Never a rotated source (frames kept on the card skip the rotation without an error) nor an
 * interlaced one (deinterlaced on the CPU).
 */
export function decodesOnGpu(encoder: VideoEncoder, info: VideoInfo) {
  return (
    encoder.backend !== 'software' &&
    !encoder.cpuDecode &&
    !info.rotated &&
    !info.interlaced &&
    gpuDecodes(info.videoCodec, info.pixelFormat)
  );
}

/**
 * Whether `encoder` can encode `info` in real time for live playback (decision 0128): only a
 * hardware encoder, and only for a source the card decodes and scales itself (gpuDecodes, not
 * rotated, not interlaced, not 4:2:2/4:4:4, not ProRes or DNx) and that needs no tone mapping on
 * the CPU (HDR). Everything else waits for its stored rungs.
 */
export function liveDecodable(encoder: VideoEncoder | undefined, info: VideoInfo) {
  return Boolean(encoder) && decodesOnGpu(encoder as VideoEncoder, info) && !info.hdr;
}

/** HDR (PQ or HLG) to SDR BT.709 with the Hable curve, dithered to 8 bit (decision 0128). */
export const TONEMAP =
  'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,' +
  'zscale=t=bt709:m=bt709:r=tv:dither=error_diffusion,format=yuv420p';

/** CPU filters around the scale: deinterlacing before, tone mapping or dithering after. */
export function frameFilters(info: VideoInfo): { pre?: string; post?: string; hdr?: boolean } {
  // 4:2:0 first: zscale finds no path from untagged 4:2:2 (camera log) without a matrix.
  const post = info.hdr
    ? `format=yuv420p10le,${TONEMAP}`
    : (info.bits ?? 8) > 8
      ? 'format=yuv420p10le,zscale=dither=error_diffusion,format=yuv420p'
      : undefined;
  return {
    ...(info.interlaced ? { pre: 'bwdif=mode=send_frame:deint=interlaced' } : {}),
    ...(post ? { post } : {}),
    ...(info.hdr ? { hdr: true } : {}),
  };
}

/** The first two audio tracks are mono (camera files): they become one stereo track. */
export const mergesMono = (info: VideoInfo) =>
  info.audioChannels?.[0] === 1 && info.audioChannels?.[1] === 1;

/**
 * Why a finished copy cannot be kept, or null: shorter than the source (up to the duration
 * limit) by more than a second or 2 %. ffmpeg ends with 0 on a decode error half way through.
 */
export function shortCopy(info: VideoInfo, copy: VideoInfo, settings: ProxySettings) {
  if (!info.durationMs) return null;
  const expected =
    settings.maxDurationS > 0
      ? Math.min(info.durationMs, settings.maxDurationS * 1000)
      : info.durationMs;
  const got = copy.durationMs ?? 0;
  const slack = Math.max(1000, expected * 0.02);
  return got >= expected - slack
    ? null
    : `the copy lasts ${(got / 1000).toFixed(1)} s of ${(expected / 1000).toFixed(1)} s`;
}

/**
 * ffmpeg arguments of the playable copy of `input`, progress on stdout, with `encoder` (the
 * one of `settings`, else libx264). A remux uses no encoder at all.
 */
export function proxyArgs(
  input: string,
  output: string,
  info: VideoInfo,
  settings: ProxySettings,
  sourceBytes: number,
  encoder: VideoEncoder = settings.encoder ?? SOFTWARE_ENCODER,
  container: string | null = null,
) {
  const copyVideo = copiesVideo(info, settings, sourceBytes);
  // An audio file (#327) has no picture: only its sound is copied or encoded, as for videos.
  const soundOnly = !info.videoCodec;
  const merge = mergesMono(info);
  const copyAudio = info.audioCodec === 'aac' && !merge && (info.audioChannels?.[0] ?? 2) <= 2;
  const pipeline = videoPipeline(encoder, {
    resolution: settings.resolution,
    rate: proxyRate(info, settings),
    quality: settings.quality,
    fps: info.frameRate,
    gpu: decodesOnGpu(encoder, info),
    ...frameFilters(info),
  });
  // Timestamps pass through (variable frame rate stays so); slow motion is brought to 60 fps.
  // ffmpeg refuses the two together.
  const fps = (info.frameRate ?? 0) > 60 ? ['-fpsmax', '60'] : ['-fps_mode', 'passthrough'];
  return [
    '-nostdin',
    '-v',
    'error',
    '-y',
    ...safeInput(container),
    ...(copyVideo || soundOnly ? [] : pipeline.input),
    '-i',
    input,
    // `V`, not `v`: video streams that are not cover art (attached pictures).
    ...(merge ? ['-filter_complex', '[0:a:0][0:a:1]amerge=inputs=2[a]'] : []),
    ...(soundOnly
      ? ['-map', merge ? '[a]' : '0:a:0', '-vn']
      : ['-map', '0:V:0', '-map', merge ? '[a]' : '0:a:0?']),
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    ...(soundOnly
      ? []
      : copyVideo
        ? ['-c:v', 'copy']
        : ['-vf', pipeline.filter, ...pipeline.codec, ...fps]),
    ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000']),
    '-threads',
    String(settings.threads),
    // Whatever the header says, the copy stops at the length it is planned for. No `-fs`: a
    // copy cut at a size would end with 0 and look finished; the kernel's limit kills it instead.
    ...(settings.maxDurationS > 0 ? ['-t', String(settings.maxDurationS)] : []),
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    '-progress',
    'pipe:1',
    '-nostats',
    output,
  ];
}

/** Address-space cap of the copy of `info` with `encoder`: 4 GiB whenever the CPU decodes. */
export function proxyMemory(
  info: VideoInfo,
  settings: ProxySettings,
  encoder: VideoEncoder,
  sourceBytes: number,
) {
  return copiesVideo(info, settings, sourceBytes) || !info.videoCodec
    ? FFMPEG_MEMORY
    : encoderMemory(encoder, decodesOnGpu(encoder, info));
}

/** ffmpeg ran out of time: another attempt would too. */
export class ProxyTimeout extends Error {}

/** No progress for this long: ffmpeg is stuck on the file or the device, and is killed. */
export const STALL_MS = 5 * 60_000;

/**
 * Watches the `out_time_us` ffmpeg reports: stalled once it has not grown for `stallMs`. The
 * time before the first frame counts too (a device that never opens).
 */
export class StallWatch {
  private best = -1;
  private since: number;
  constructor(
    private readonly stallMs: number,
    now: number,
  ) {
    this.since = now;
  }
  progress(outTimeUs: number, now: number) {
    if (outTimeUs > this.best) {
      this.best = outTimeUs;
      this.since = now;
    }
  }
  stalled(now: number) {
    return now - this.since >= this.stallMs;
  }
}

/**
 * Writes the playable H.264/AAC MP4 of `input` to `output`, calling `onProgress` with the
 * percent done (0–99) as ffmpeg reports it. Runs at a lower priority, with caps on memory and
 * on the file it writes; killed past `timeoutMs` with ProxyTimeout.
 */
export async function makeProxy(
  ffmpeg: string,
  input: string,
  output: string,
  info: VideoInfo,
  settings: ProxySettings,
  opts: {
    timeoutMs: number;
    sourceBytes: number;
    /** Overrides the encoder of `settings`: the software retry of a failed hardware copy. */
    encoder?: VideoEncoder;
    /** Sniffed type of the source (sniffVideo). */
    container?: string | null;
    onProgress?: (percent: number) => void;
    /** No progress for this long kills ffmpeg as a failed (retried) attempt. */
    stallMs?: number;
  },
): Promise<void> {
  const encoder = opts.encoder ?? settings.encoder ?? SOFTWARE_ENCODER;
  await runEncode(
    ffmpeg,
    proxyArgs(input, output, info, settings, opts.sourceBytes, encoder, opts.container ?? null),
    info,
    {
      ...opts,
      memoryBytes: proxyMemory(info, settings, encoder, opts.sourceBytes),
      // The kernel's limit: a copy past what its peak rate allows is killed, never cut short.
      fileBytes: proxyMaxBytes(info, settings, opts.sourceBytes) + 64 * 1024 * 1024,
    },
  );
}

/**
 * Runs one encode of ffmpeg (`args` with `-progress pipe:1`), at a lower priority and under the
 * caps given, calling `onProgress` with the percent done of `info`. Killed past `timeoutMs`
 * with ProxyTimeout, or when it stops progressing for `stallMs` (a failed, retried attempt).
 */
export async function runEncode(
  ffmpeg: string,
  args: string[],
  info: VideoInfo,
  opts: {
    timeoutMs: number;
    memoryBytes: number;
    fileBytes: number;
    onProgress?: (percent: number) => void;
    stallMs?: number;
  },
): Promise<void> {
  const [file, argv] = await limitedCommand(ffmpeg, args, {
    memoryBytes: opts.memoryBytes,
    fileBytes: opts.fileBytes,
    nice: true,
  });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, argv, { env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    trackTool(child, ffmpeg);
    let stderr = '';
    let pending = '';
    let last = -1;
    let timedOut = false;
    let stalled = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill('SIGKILL');
      },
      Math.min(opts.timeoutMs, MAX_INT32),
    );
    const watch = new StallWatch(opts.stallMs ?? STALL_MS, Date.now());
    const watchdog = setInterval(
      () => {
        if (!watch.stalled(Date.now())) return;
        stalled = true;
        child.kill('SIGKILL');
      },
      Math.min(15_000, opts.stallMs ?? STALL_MS),
    );
    const stop = () => {
      clearTimeout(timer);
      clearInterval(watchdog);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) watch.progress(Number(m[1]), Date.now());
        if (!m || !info.durationMs) continue;
        const percent = Math.min(99, Math.floor(Number(m[1]) / 10 / info.durationMs));
        if (percent > last) {
          last = percent;
          opts.onProgress?.(percent);
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = keepTail(stderr, chunk);
    });
    child.on('error', (err) => {
      stop();
      reject(err);
    });
    child.on('close', (code, signal) => {
      stop();
      if (code === 0) resolve();
      else if (stalled)
        reject(
          new Error(
            `ffmpeg made no progress for ${Math.round((opts.stallMs ?? STALL_MS) / 60_000)} minutes`,
          ),
        );
      else if (timedOut)
        reject(new ProxyTimeout(`ffmpeg ran past ${Math.round(opts.timeoutMs / 60_000)} minutes`));
      else
        reject(
          new Error(
            `ffmpeg could not make the playable copy (${signal ?? `exit ${code}`}): ${ffmpegError(stderr)}`,
          ),
        );
    });
  });
}

/** Past the last frame of the file ffmpeg succeeds and writes nothing. */
export class NoVideoFrame extends Error {}

/** Largest PNG of one frame. */
export const FRAME_MAX_BYTES = 256 * 1024 * 1024;

/** Extract exactly the requested original presentation, with no proxy or scaling. */
export async function extractVideoFrame(
  ffmpeg: string,
  file: string,
  out: string,
  time: number,
  container: string | null,
  signal?: AbortSignal,
) {
  if (!Number.isFinite(time) || time < 0 || time > 86400) throw new Error('invalid-time');
  await runTool(
    ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-y',
      ...safeInput(container),
      '-ss',
      time.toFixed(6),
      '-i',
      file,
      '-frames:v',
      '1',
      '-an',
      '-threads',
      '1',
      '-f',
      'image2',
      '-c:v',
      'png',
      out,
    ],
    {
      timeoutMs: 30000,
      memoryBytes: FFMPEG_MEMORY,
      fileBytes: FRAME_MAX_BYTES,
      ...(signal ? { signal } : {}),
    },
  );
  const written = await stat(out).catch(() => null);
  if (!written?.size) throw new NoVideoFrame();
}
