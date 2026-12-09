import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  engineDirectory as murmurDirectory,
  engineManifest as murmurManifest,
} from "@novadeck/murmur"
import { engineDirectory, engineManifest } from "@novadeck/whisper"

import type { ServerOptions } from "./server.js"

const defaultCorsOrigins = ["http://127.0.0.1:5173"]

/**
 * Where the runner's own page is when `NOVADECK_WEB` names none: the web build
 * `pnpm build:server` puts in the runner's `dist/web`, wherever it runs from (`src/` or `dist/`).
 */
export const defaultWeb = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist", "web")

const readPort = (value: string | undefined): number => {
  const port = Number(value ?? "8787")

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535")
  }

  return port
}

const readOrigins = (value: string | undefined): readonly string[] => {
  if (value === undefined) return defaultCorsOrigins

  const origins = value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)

  if (origins.length === 0) throw new Error("CORS_ORIGINS must contain at least one origin")

  return origins
}

/** Whether `host` names this machine only: `localhost`, 127.x.x.x or ::1. */
export const isLoopback = (host: string): boolean => {
  const name = host.replace(/^\[(.*)\]$/, "$1").toLowerCase()
  return name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name)
}

const readHost = (environment: NodeJS.ProcessEnv): string => {
  const host = environment.HOST?.trim() || "127.0.0.1"
  const allowed = ["1", "true"].includes(environment.NOVADECK_ALLOW_REMOTE_HOST?.trim() ?? "")
  if (!allowed && !isLoopback(host)) {
    throw new Error(
      `HOST ${host} is not a loopback address: the listener would be open to the network. ` +
        "Set NOVADECK_ALLOW_REMOTE_HOST=1 to allow it, behind a trusted HTTPS/WSS proxy or a private network.",
    )
  }
  return host
}

const readPublicUrl = (value: string | undefined): string | undefined => {
  const text = value?.trim()
  if (!text) return undefined
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`NOVADECK_PUBLIC_URL ${text} is not a URL, such as https://vps.example.com`)
  }
  if (!["https:", "http:", "wss:", "ws:"].includes(url.protocol))
    throw new Error(
      `NOVADECK_PUBLIC_URL ${text} must start with https://, http://, wss:// or ws://`,
    )
  return url.toString()
}

export const readConfig = (environment: NodeJS.ProcessEnv = process.env): ServerOptions => {
  const token = environment.NOVADECK_TOKEN?.trim()
  if (token !== undefined && (token.length < 32 || token.length > 512)) {
    throw new Error("NOVADECK_TOKEN must contain between 32 and 512 characters")
  }
  // Absolute, so shells started anywhere find the shell integration beside it.
  const database = resolve(
    environment.NOVADECK_DATABASE?.trim() ||
      join(homedir(), ".local", "share", "novadeck", "workspace.sqlite"),
  )
  const relay = environment.NOVADECK_RELAY?.trim()
  // What the runner is called where its handshake names it: the machine's name unless set.
  const name = environment.NOVADECK_RUNNER_NAME?.trim()
  // Where other runners reach this one to link: an invite names it. None makes no invite.
  const publicUrl = readPublicUrl(environment.NOVADECK_PUBLIC_URL)
  // The tunnel's relay where the person names none: Novadeck's unless set, as a test relay.
  const tunnelUrl = environment.NOVADECK_TUNNEL_URL?.trim()
  // Another built copy of the channel library, in place of the package the runner carries.
  const linkClient = environment.NOVADECK_LINK_CLIENT?.trim()
  // The transcript key: a file beside the database unless another is named, as a systemd
  // credential or a Docker secret.
  const keyFile = environment.NOVADECK_TRANSCRIPT_KEY_FILE?.trim()
  // The engine voice input downloads: the one built here unless another is named.
  const engine = environment.NOVADECK_VOICE_ENGINE?.trim()
  const source = environment.NOVADECK_VOICE_SOURCE?.trim()
  const murmurEngine = environment.NOVADECK_MURMUR_ENGINE?.trim()
  const murmurSource = environment.NOVADECK_MURMUR_SOURCE?.trim()
  // The runner's own page: the web build in this folder, served while Machines is on.
  const web = environment.NOVADECK_WEB?.trim()
  // The build's version, as a packaged server names it; its runner.json says it.
  const version = environment.NOVADECK_VERSION?.trim()
  // The tour's seed project and its library, in `seed` and `three` here, as a packaged server
  // ships them; from the repository otherwise.
  const tour = environment.NOVADECK_TOUR?.trim()
  // A packaged server install, as its command tells: where it keeps its channel and an update's
  // status, the command itself, and whether it runs as its service. With its version, it can
  // update itself for a frontend.
  const serverHome = environment.NOVADECK_SERVER_HOME?.trim()
  const serverCommand = environment.NOVADECK_SERVER_COMMAND?.trim()
  const server =
    serverHome && serverCommand && version
      ? {
          home: resolve(serverHome),
          command: resolve(serverCommand),
          service: environment.NOVADECK_SERVER_SERVICE?.trim() === "1",
          version,
        }
      : undefined
  // The command a person runs it by in its shell, by the name it is on their PATH as
  // (`novadeck-server`): the sign-in page names it.
  const command = serverCommand ? basename(serverCommand) : undefined
  return {
    ...(command && { command }),
    hostname: readHost(environment),
    port: readPort(environment.PORT),
    origins: readOrigins(environment.CORS_ORIGINS),
    web: web ? resolve(web) : defaultWeb,
    // The shell integration and pasted files live beside the metadata.
    ...(token !== undefined && {
      token,
      database,
      shell: join(dirname(database), "shell"),
      uploads: join(dirname(database), "uploads"),
      dialogs: join(dirname(database), "dialogs"),
      transcriptKeyFile: keyFile ? resolve(keyFile) : join(dirname(database), "transcript.key"),
      voice: {
        engine: engine ? resolve(engine) : engineManifest,
        // A URL as given, or a folder.
        source: source
          ? /^https?:\/\//i.test(source)
            ? source
            : resolve(source)
          : engineDirectory,
        directory: join(dirname(database), "voice"),
      },
      murmur: {
        engine: murmurEngine ? resolve(murmurEngine) : murmurManifest,
        source: murmurSource
          ? /^https?:\/\//i.test(murmurSource)
            ? murmurSource
            : resolve(murmurSource)
          : murmurDirectory,
        directory: join(dirname(database), "murmur"),
      },
    }),
    // Another build of the relay than `@novadeck/relay`'s, as a packaged one.
    ...(relay ? { relay: resolve(relay) } : {}),
    ...(name ? { name } : {}),
    ...(version ? { version } : {}),
    ...(server !== undefined && { server }),
    ...(tour ? { tour: { seed: resolve(tour, "seed"), three: resolve(tour, "three") } } : {}),
    ...(publicUrl !== undefined && { publicUrl }),
    ...(tunnelUrl ? { tunnelUrl } : {}),
    ...(linkClient ? { linkClient: resolve(linkClient) } : {}),
  }
}

/**
 * The settings `readConfig` reads, but the token, which every runner keeps from its shells
 * (`inherited`). A standalone runner reads them once and forgets them, so they don't reach the
 * shells and agents it starts: a server's `PORT=8787` would send every dev server that honours
 * `PORT` to the runner's own port.
 */
export const serverSettings = [
  "HOST",
  "PORT",
  "CORS_ORIGINS",
  "NOVADECK_ALLOW_REMOTE_HOST",
  "NOVADECK_DATABASE",
  "NOVADECK_RELAY",
  "NOVADECK_RUNNER_NAME",
  "NOVADECK_PUBLIC_URL",
  "NOVADECK_TUNNEL_URL",
  "NOVADECK_LINK_CLIENT",
  "NOVADECK_TRANSCRIPT_KEY_FILE",
  "NOVADECK_VOICE_ENGINE",
  "NOVADECK_VOICE_SOURCE",
  "NOVADECK_MURMUR_ENGINE",
  "NOVADECK_MURMUR_SOURCE",
  "NOVADECK_WEB",
  "NOVADECK_TOUR",
  "NOVADECK_VERSION",
  "NOVADECK_SERVER_HOME",
  "NOVADECK_SERVER_COMMAND",
  "NOVADECK_SERVER_SERVICE",
] as const

/** Removes `serverSettings` from `environment` itself. */
export const forgetSettings = (environment: NodeJS.ProcessEnv): void => {
  for (const name of serverSettings) delete environment[name]
}
