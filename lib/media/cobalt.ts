import type { MediaFormat, MediaMetadata } from "./types";

type CobaltResponse =
  | {
      status: "tunnel" | "redirect";
      url: string;
      filename?: string;
    }
  | {
      status: "local-processing";
      type: string;
      service: string;
      tunnel: string[];
      output?: {
        type?: string;
        filename?: string;
        metadata?: Record<string, unknown>;
      };
    }
  | {
      status: "picker";
      picker?: Array<{
        type?: string;
        url?: string;
        thumb?: string;
      }>;
    }
  | {
      status: "error";
      error?: {
        code?: string;
        context?: Record<string, unknown>;
      };
    };

type YoutubeMetadata = {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  duration?: number;
};

const VIDEO_QUALITIES = [
  "4320",
  "2160",
  "1440",
  "1080",
  "720",
  "480",
  "360",
  "240",
  "144",
  "max",
] as const;

function getCobaltUrl() {
  const value = process.env.COBALT_API_URL?.trim();

  if (!value) {
    throw new Error(
      "COBALT_API_URL is not configured. Set it to your Cobalt API instance."
    );
  }

  return value.replace(/\/+$/, "");
}

async function cobaltRequest(
  body: Record<string, unknown>
): Promise<CobaltResponse> {
  const baseUrl = getCobaltUrl();

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  const apiKey =
    process.env.COBALT_API_KEY?.trim();

  if (apiKey) {
    headers.Authorization =
      `Api-Key ${apiKey}`;
  }

  const response = await fetch(
    baseUrl,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    }
  );

  const text =
    await response.text();

  let data: CobaltResponse | null =
    null;

  try {
    data = JSON.parse(text) as CobaltResponse;
  } catch {
    if (response.status === 429) {
      throw new Error(
        "Cobalt rate limit exceeded (HTTP 429). Wait a moment and try again."
      );
    }

    throw new Error(
      `Cobalt returned a non-JSON response (HTTP ${response.status}).`
    );
  }

  if (!response.ok) {
    if (
      response.status === 429
    ) {
      const retryAfter =
        response.headers.get(
          "Retry-After"
        );

      throw new Error(
        retryAfter
          ? `Cobalt rate limit exceeded. Try again in ${retryAfter} seconds.`
          : "Cobalt rate limit exceeded. Try again in a moment."
      );
    }

    if (
      data &&
      data.status === "error"
    ) {
      throw new Error(
        data.error?.code ??
          `Cobalt request failed with HTTP ${response.status}.`
      );
    }

    throw new Error(
      `Cobalt request failed with HTTP ${response.status}.`
    );
  }

  if (
    data?.status === "error"
  ) {
    throw new Error(
      data.error?.code ??
        "Cobalt could not process this source."
    );
  }

  return data as CobaltResponse;
}

async function getYoutubeWatchMetadata(
  videoId: string
): Promise<YoutubeMetadata | null> {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const response = await fetch(watchUrl, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  if (!response.ok) {
    return null;
  }

  const html = await response.text();
  const title =
    readMetaContent(html, "property", "og:title") ??
    readMetaContent(html, "name", "title") ??
    decodeHtmlEntities(
      html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s*-\s*YouTube\s*$/i, "")
    );

  if (!title) {
    return null;
  }

  const author =
    decodeHtmlEntities(html.match(/<link\s+itemprop=["']name["']\s+content=["']([^"']+)["']/i)?.[1]) ??
    decodeJsonString(html.match(/"ownerChannelName":"((?:\\.|[^"\\])*)"/)?.[1]) ??
    decodeJsonString(html.match(/"author":"((?:\\.|[^"\\])*)"/)?.[1]);

  const thumbnail =
    readMetaContent(html, "property", "og:image") ??
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const durationRaw = html.match(/"lengthSeconds":"(\d+)"/)?.[1];
  const duration = durationRaw ? Number(durationRaw) : undefined;

  return {
    title,
    author_name: author,
    thumbnail_url: thumbnail,
    duration: Number.isFinite(duration) ? duration : undefined,
  };
}

async function getYoutubeMetadata(
  url: string
): Promise<YoutubeMetadata> {
  const videoId = extractYoutubeId(url);
  const canonicalUrl =
    videoId !== url
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
      : url;

  const endpoint =
    `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}` +
    `&format=json`;

  try {
    const response = await fetch(endpoint, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (response.ok) {
      return (await response.json()) as YoutubeMetadata;
    }
  } catch {
    // Fall back to watch page metadata when oEmbed is unavailable.
  }

  if (videoId !== url) {
    const watchMetadata = await getYoutubeWatchMetadata(videoId).catch(() => null);
    if (watchMetadata) {
      return watchMetadata;
    }
  }

  throw new Error(
    "YouTube did not expose public metadata for this URL."
  );
}

export async function inspectCobaltMedia(
  url: string
): Promise<MediaMetadata> {
  const metadata = await getYoutubeMetadata(url);

  const formats: MediaFormat[] = VIDEO_QUALITIES.map(
    (quality) => ({
      id: quality,
      label:
        quality === "max"
          ? "Best"
          : `${quality}p`,
      ext: "MP4",
      protocol: "https",
      height:
        quality === "max"
          ? undefined
          : Number(quality),
      width:
        quality === "max"
          ? undefined
          : Math.round(
              Number(quality) * (16 / 9)
            ),
      hasAudio: true,
      audioOnly: false,
      requiresFfmpeg: false,
      note:
        quality === "max"
          ? "Highest available"
          : undefined,
    })
  );

  return {
    id: extractYoutubeId(url),
    sourceUrl: url,
    title: metadata.title ?? "YouTube video",
    author: metadata.author_name,
    duration: metadata.duration,
    thumbnail: metadata.thumbnail_url,
    thumbnailWidth: metadata.thumbnail_width,
    thumbnailHeight: metadata.thumbnail_height,
    formats,
  };
}

export async function resolveCobaltDownload(
  url: string,
  options: {
    type: "video" | "audio";
    quality?: string;
    bitrate?: string;
  }
) {
  const body: Record<string, unknown> = {
    url,
    filenameStyle: "basic",
  };

  if (options.type === "audio") {
    body.audioFormat = "mp3";
    body.audioBitrate =
      options.bitrate ?? "320";
    body.downloadMode = "audio";
  } else {
    body.videoQuality =
      options.quality ?? "max";
    body.youtubeVideoCodec = "h264";
    body.youtubeVideoContainer = "mp4";
  }

  const result = await cobaltRequest(body);

  if (
    result.status === "redirect" ||
    result.status === "tunnel"
  ) {
    return {
      url: result.url,
      filename: result.filename,
      contentType:
        options.type === "audio"
          ? "audio/mpeg"
          : "video/mp4",
    };
  }

  if (result.status === "local-processing") {
    const tunnel = result.tunnel?.[0];

    if (!tunnel) {
      throw new Error(
        "Cobalt completed processing but did not return a download URL."
      );
    }

    return {
      url: tunnel,
      filename:
        result.output?.filename ??
        (options.type === "audio"
          ? "audio.mp3"
          : "video.mp4"),
      contentType:
        result.output?.type ??
        (options.type === "audio"
          ? "audio/mpeg"
          : "video/mp4"),
    };
  }

  if (result.status === "picker") {
    const firstVideo = result.picker?.find(
      (item) => item.type === "video"
    );

    if (!firstVideo?.url) {
      throw new Error(
        "Cobalt returned multiple media choices instead of a direct video."
      );
    }

    return {
      url: firstVideo.url,
      filename: "video.mp4",
      contentType: "video/mp4",
    };
  }

  throw new Error(
    "Cobalt did not return a downloadable media URL."
  );
}

function readMetaContent(
  html: string,
  attr: "property" | "name",
  key: string
) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<meta\\b[^>]*\\b${attr}=["']${escapedKey}["'][^>]*\\bcontent=["']([^"']*)["']|<meta\\b[^>]*\\bcontent=["']([^"']*)["'][^>]*\\b${attr}=["']${escapedKey}["']`,
    "i"
  );
  const match = html.match(pattern);
  return decodeHtmlEntities(match?.[1] ?? match?.[2]);
}

function decodeHtmlEntities(value?: string) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function decodeJsonString(value?: string) {
  if (!value) return undefined;
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value;
  }
}

function extractYoutubeId(url: string) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();

    if (hostname === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0];
      if (id) return id;
    }

    if (
      hostname === "youtube.com" ||
      hostname === "www.youtube.com" ||
      hostname === "m.youtube.com" ||
      hostname === "music.youtube.com" ||
      hostname.endsWith(".youtube.com")
    ) {
      const watchId = parsed.searchParams.get("v");

      if (watchId) {
        return watchId;
      }

      const parts = parsed.pathname
        .split("/")
        .filter(Boolean);

      if (
        parts[0] === "shorts" ||
        parts[0] === "embed" ||
        parts[0] === "live" ||
        parts[0] === "v"
      ) {
        return parts[1] ?? url;
      }
    }
  } catch {
    // Fall through.
  }

  return url;
}