import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import {
  engineDirectory as murmurDirectory,
  engineManifest as murmurManifest,
} from "@novadeck/murmur"
import { engineDirectory, engineManifest } from "@novadeck/whisper"

import { defaultWeb, forgetSettings, readConfig, serverSettings } from "./config.js"
import { describe, expect, it } from "./test.js"

describe("server configuration", () => {
  it("reads the terminal API token and database path", () => {
    const token = "configuration-tests-only-not-a-real-credential"
    expect(
      readConfig({
        NOVADECK_TOKEN: token,
        NOVADECK_DATABASE: "/tmp/novadeck-test.sqlite",
      }),
    ).toMatchObject({ token, database: resolve("/tmp/novadeck-test.sqlite") })
  })

  it("makes a relative database path absolute, with the shell integration and uploads beside it", () => {
    const token = "configuration-tests-only-not-a-real-credential"
    const config = readConfig({ NOVADECK_TOKEN: token, NOVADECK_DATABASE: "data/workspace.sqlite" })
    expect(config.database).toBe(resolve("data/workspace.sqlite"))
    expect(config.shell).toBe(join(resolve("data"), "shell"))
    expect(config.uploads).toBe(join(resolve("data"), "uploads"))
    expect(config.dialogs).toBe(join(resolve("data"), "dialogs"))
  })

  it("keeps the transcript key in a file beside the database unless another is named", () => {
    const token = "configuration-tests-only-not-a-real-credential"
    const base = { NOVADECK_TOKEN: token, NOVADECK_DATABASE: "data/workspace.sqlite" }
    expect(readConfig(base).transcriptKeyFile).toBe(join(resolve("data"), "transcript.key"))
    expect(
      readConfig({ ...base, NOVADECK_TRANSCRIPT_KEY_FILE: "secrets/transcript.key" })
        .transcriptKeyFile,
    ).toBe(resolve("secrets/transcript.key"))
    // Without a token there is no runner, and no key.
    expect(readConfig({}).transcriptKeyFile).toBeUndefined()
  })

  it("installs voice input beside the database, from the engine built here unless another is named", () => {
    const token = "configuration-tests-only-not-a-real-credential"
    const base = { NOVADECK_TOKEN: token, NOVADECK_DATABASE: "data/workspace.sqlite" }

    expect(readConfig(base).voice).toEqual({
      engine: engineManifest,
      source: engineDirectory,
      directory: join(resolve("data"), "voice"),
    })
    expect(
      readConfig({
        ...base,
        NOVADECK_VOICE_ENGINE: "pack/engine.json",
        NOVADECK_VOICE_SOURCE: "https://downloads.test/voice/",
      }).voice,
    ).toMatchObject({
      engine: resolve("pack/engine.json"),
      source: "https://downloads.test/voice/",
    })
  })

  it("installs murmur beside the database, from the engine built here unless another is named", () => {
    const token = "configuration-tests-only-not-a-real-credential"
    const base = { NOVADECK_TOKEN: token, NOVADECK_DATABASE: "data/workspace.sqlite" }

    expect(readConfig(base).murmur).toEqual({
      engine: murmurManifest,
      source: murmurDirectory,
      directory: join(resolve("data"), "murmur"),
    })
    expect(
      readConfig({
        ...base,
        NOVADECK_MURMUR_ENGINE: "pack/engine.json",
        NOVADECK_MURMUR_SOURCE: "https://downloads.test/murmur/",
      }).murmur,
    ).toMatchObject({
      engine: resolve("pack/engine.json"),
      source: "https://downloads.test/murmur/",
    })
    expect(readConfig({ ...base, NOVADECK_MURMUR_SOURCE: "pack" }).murmur?.source).toBe(
      resolve("pack"),
    )
  })

  it("takes another build of the relay, as an absolute path, or leaves it to the package", () => {
    expect(readConfig({ NOVADECK_RELAY: "bin/novadeck-relay" }).relay).toBe(
      resolve("bin/novadeck-relay"),
    )
    expect(readConfig({ NOVADECK_RELAY: " " })).not.toHaveProperty("relay")
    expect(readConfig({})).not.toHaveProperty("relay")
  })

  it("names the command it is run by from NOVADECK_SERVER_COMMAND's file, for its page", () => {
    expect(
      readConfig({ NOVADECK_SERVER_COMMAND: " /srv/novadeck/current/bin/novadeck-server " })
        .command,
    ).toBe("novadeck-server")
    expect(readConfig({ NOVADECK_SERVER_COMMAND: " " })).not.toHaveProperty("command")
    expect(readConfig({})).not.toHaveProperty("command")
  })

  it("takes the build's version from NOVADECK_VERSION, for its runner.json", () => {
    expect(readConfig({ NOVADECK_VERSION: " 1.2.3 " }).version).toBe("1.2.3")
    expect(readConfig({})).not.toHaveProperty("version")
  })

  it("takes a server install from what its command tells, with its version", () => {
    const told = {
      NOVADECK_VERSION: "1.2.3",
      NOVADECK_SERVER_HOME: " /home/me/.local/share/novadeck-server ",
      NOVADECK_SERVER_COMMAND: "/home/me/.local/share/novadeck-server/current/bin/novadeck-server",
    }

    expect(readConfig({ ...told, NOVADECK_SERVER_SERVICE: "1" }).server).toEqual({
      home: resolve("/home/me/.local/share/novadeck-server"),
      command: resolve("/home/me/.local/share/novadeck-server/current/bin/novadeck-server"),
      service: true,
      version: "1.2.3",
    })
    expect(readConfig({ ...told, NOVADECK_SERVER_SERVICE: "" }).server?.service).toBe(false)
    // A dev run or a desktop app: none.
    expect(readConfig({ ...told, NOVADECK_VERSION: "" })).not.toHaveProperty("server")
    expect(readConfig({ NOVADECK_VERSION: "1.2.3" })).not.toHaveProperty("server")
  })

  it("takes the tour's seed and library from NOVADECK_TOUR, or leaves them to the repository", () => {
    expect(readConfig({ NOVADECK_TOUR: " server/tour " }).tour).toEqual({
      seed: resolve("server/tour/seed"),
      three: resolve("server/tour/three"),
    })
    expect(readConfig({ NOVADECK_TOUR: " " })).not.toHaveProperty("tour")
    expect(readConfig({})).not.toHaveProperty("tour")
  })

  it("names the runner as NOVADECK_RUNNER_NAME says, or leaves it to the machine's name", () => {
    expect(readConfig({ NOVADECK_RUNNER_NAME: " vps " }).name).toBe("vps")
    expect(readConfig({ NOVADECK_RUNNER_NAME: " " })).not.toHaveProperty("name")
    expect(readConfig({})).not.toHaveProperty("name")
  })

  it("takes the tunnel's default relay and a channel library's copy, where set", () => {
    const config = readConfig({
      NOVADECK_TUNNEL_URL: " http://127.0.0.1:8788 ",
      NOVADECK_LINK_CLIENT: "client/dist",
    })
    expect(config.tunnelUrl).toBe("http://127.0.0.1:8788")
    expect(config.linkClient).toBe(resolve("client/dist"))
    expect(readConfig({ NOVADECK_TUNNEL_URL: "" })).not.toHaveProperty("tunnelUrl")
    expect(readConfig({})).not.toHaveProperty("linkClient")
  })

  it("takes where other runners reach this one from NOVADECK_PUBLIC_URL, a URL or nothing", () => {
    expect(readConfig({ NOVADECK_PUBLIC_URL: " https://vps.example:7300 " }).publicUrl).toBe(
      "https://vps.example:7300/",
    )
    expect(readConfig({ NOVADECK_PUBLIC_URL: "" })).not.toHaveProperty("publicUrl")
    expect(() => readConfig({ NOVADECK_PUBLIC_URL: "vps" })).toThrow("NOVADECK_PUBLIC_URL")
    expect(() => readConfig({ NOVADECK_PUBLIC_URL: "ftp://vps" })).toThrow("NOVADECK_PUBLIC_URL")
  })

  it("rejects empty, short, and oversized credentials", () => {
    for (const token of ["", " ", "short", "x".repeat(513)]) {
      expect(() => readConfig({ NOVADECK_TOKEN: token })).toThrow("NOVADECK_TOKEN")
    }
  })

  it("reads server and CORS settings from environment variables", () => {
    expect(
      readConfig({
        HOST: "0.0.0.0",
        NOVADECK_ALLOW_REMOTE_HOST: "1",
        PORT: "4321",
        CORS_ORIGINS: "https://novadeck.example, https://mzpkdev.github.io",
      }),
    ).toEqual({
      hostname: "0.0.0.0",
      port: 4321,
      origins: ["https://novadeck.example", "https://mzpkdev.github.io"],
      web: defaultWeb,
    })
  })

  it("refuses a host off this machine unless allowed", () => {
    for (const HOST of ["0.0.0.0", "192.168.1.5", "::", "example.com"]) {
      expect(() => readConfig({ HOST })).toThrow("NOVADECK_ALLOW_REMOTE_HOST")
    }
    for (const HOST of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) {
      expect(readConfig({ HOST }).hostname).toBe(HOST)
    }
    expect(readConfig({ HOST: "0.0.0.0", NOVADECK_ALLOW_REMOTE_HOST: "true" }).hostname).toBe(
      "0.0.0.0",
    )
    expect(() => readConfig({ HOST: "0.0.0.0", NOVADECK_ALLOW_REMOTE_HOST: "0" })).toThrow()
  })

  it("uses local defaults without environment variables", () => {
    expect(readConfig({})).toEqual({
      hostname: "127.0.0.1",
      port: 8787,
      origins: ["http://127.0.0.1:5173"],
      web: defaultWeb,
    })
  })

  it("serves the page from NOVADECK_WEB, else from the runner's dist/web", () => {
    expect(defaultWeb).toBe(resolve(import.meta.dirname, "..", "dist", "web"))
    expect(readConfig({ NOVADECK_WEB: " site " }).web).toBe(resolve("site"))
    expect(readConfig({ NOVADECK_WEB: "" }).web).toBe(defaultWeb)
  })

  it("forgets every setting it reads but the token, which shells never inherit", () => {
    const source = readFileSync(join(import.meta.dirname, "config.ts"), "utf8")
    const read = new Set(source.match(/(?<=environment\.)[A-Z_]+/g))
    read.delete("NOVADECK_TOKEN")
    expect(new Set(serverSettings)).toEqual(read)

    const environment = { PORT: "8787", NOVADECK_WEB: "web", NOVADECK_TOKEN: "kept", PATH: "/bin" }
    forgetSettings(environment)
    expect(environment).toEqual({ NOVADECK_TOKEN: "kept", PATH: "/bin" })
  })

  it("rejects invalid port values", () => {
    expect(() => readConfig({ PORT: "not-a-port" })).toThrow(
      "PORT must be an integer between 0 and 65535",
    )
  })
})
