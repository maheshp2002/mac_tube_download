import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root =
  process.cwd();

/*
 * This controls ONLY YouTube.
 *
 * ytdlp:
 *   YouTube -> yt-dlp
 *   Other   -> yt-dlp
 *
 * cobalt:
 *   YouTube -> Cobalt
 *   Other   -> yt-dlp
 */
const mediaMode =
  process.env.MEDIA_MODE?.trim().toLowerCase() ??
  (process.env.VERCEL ? "server" : "local");

const rawDownloader =
  process.env.YOUTUBE_DOWNLOADER?.trim().toLowerCase() ?? "ytdlp";

const youtubeDownloader =
  rawDownloader === "yt-dlp" ? "ytdlp" : rawDownloader;

let provider = null;
let bgutilBaseUrl = process.env.BGUTIL_BASE_URL?.trim();

if (mediaMode === "server") {
  console.log("[media] Server mode enabled; skipping yt-dlp/bgutil startup.");
} else if (
  youtubeDownloader ===
  "ytdlp"
) {
  const providerServer =
    join(
      root,
      "vendor",
      "bgutil",
      "server",
      "build",
      "main.js"
    );

  if (
    !existsSync(
      providerServer
    )
  ) {
    console.error(
      `[bgutil] Provider server not found: ${providerServer}`
    );

    process.exit(1);
  }

  console.log(
    "[media] YouTube downloader: yt-dlp"
  );

  console.log(
    `[bgutil] Starting provider: ${providerServer}`
  );

  const bgutilPort = process.env.BGUTIL_PORT?.trim() || "4416";
  bgutilBaseUrl = bgutilBaseUrl || `http://127.0.0.1:${bgutilPort}`;

  provider =
    spawn(
      process.execPath,
      [
        providerServer,
        "--port",
        bgutilPort,
      ],
      {
        cwd: join(
          root,
          "vendor",
          "bgutil",
          "server"
        ),

        stdio:
          "inherit",

        env: {
          ...process.env,
        },
      }
    );

  provider.on(
    "error",
    (error) => {
      console.error(
        "[bgutil] Failed to start provider:",
        error
      );

      process.exit(1);
    }
  );

  provider.on(
    "exit",
    (code, signal) => {
      if (code !== 0) {
        console.error(
          `[bgutil] Provider exited. code=${code} signal=${signal}`
        );

        process.exit(
          code ?? 1
        );
      }
    }
  );
} else if (
  youtubeDownloader ===
  "cobalt"
) {
  console.log(
    "[media] YouTube downloader: cobalt"
  );

  if (
    !process.env.COBALT_API_URL?.trim()
  ) {
    console.error(
      "[media] COBALT_API_URL is required when YOUTUBE_DOWNLOADER=cobalt."
    );

    process.exit(1);
  }

  console.log(
    `[media] Cobalt API: ${process.env.COBALT_API_URL}`
  );
} else {
  console.error(
    `[media] Unsupported YOUTUBE_DOWNLOADER="${youtubeDownloader}".`
  );

  console.error(
    '[media] Use "ytdlp" or "cobalt".'
  );

  process.exit(1);
}

console.log(
  "[next] Starting Next.js..."
);

const next =
  spawn(
    join(
      root,
      "node_modules",
      ".bin",
      "next"
    ),
    ["start"],
    {
      cwd: root,

      stdio:
        "inherit",

      env: {
        ...process.env,

        ...(bgutilBaseUrl ? { BGUTIL_BASE_URL: bgutilBaseUrl } : {}),

        PORT:
          process.env.PORT ??
          "10000",
      },
    }
  );

next.on(
  "error",
  (error) => {
    console.error(
      "[next] Failed to start:",
      error
    );

    provider?.kill(
      "SIGTERM"
    );

    process.exit(1);
  }
);

next.on(
  "exit",
  (code, signal) => {
    provider?.kill(
      "SIGTERM"
    );

    if (signal) {
      process.kill(
        process.pid,
        signal
      );
    }

    process.exit(
      code ?? 0
    );
  }
);

function shutdown() {
  console.log(
    "[shutdown] Stopping services..."
  );

  next.kill(
    "SIGTERM"
  );

  provider?.kill(
    "SIGTERM"
  );
}

process.on(
  "SIGTERM",
  shutdown
);

process.on(
  "SIGINT",
  shutdown
);