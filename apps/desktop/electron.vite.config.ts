import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"

import { thirdPartyNotices } from "@novadeck/build-kit/third-party-notices"
import { defineConfig } from "electron-vite"

// The runner's source, which the app's dependency on it finds wherever its folder is.
const runnerSource = dirname(createRequire(import.meta.url).resolve("@novadeck/runner"))

export default defineConfig({
  main: {
    // The licences of the packages the main process and the runner carry, beside them.
    plugins: [thirdPartyNotices()],
    // ws loads bufferutil and utf-8-validate only if they're installed; bundled, each becomes an
    // empty stub ws takes for the real thing, so the first masked frame of 48 bytes or more
    // throws and every socket the app dials fails at its handshake. ws's own switches turn them
    // off, for its JavaScript versions (src/main/bundled-ws.test.ts).
    define: {
      "process.env.WS_NO_BUFFER_UTIL": JSON.stringify("1"),
      "process.env.WS_NO_UTF_8_VALIDATE": JSON.stringify("1"),
    },
    ssr: {
      resolve: {
        // @xterm/headless's module field points at a browser entry it does not ship.
        mainFields: ["main", "module"],
      },
    },
    build: {
      rollupOptions: {
        input: {
          boot: resolve("src/main/boot.ts"),
          index: resolve("src/main/index.ts"),
          // The runner runs in its own utility process.
          runner: resolve("src/runner/index.ts"),
          // The thread murmur redacts digests in, which the runner starts from a file beside it.
          murmurWorker: resolve(runnerSource, "murmur/worker.ts"),
          // The thread that masks secrets in saved transcripts, started the same way.
          redactionWorker: resolve(runnerSource, "terminals/redactionWorker.ts"),
        },
        // Native PTYs load through Node's own resolver, from the unpacked package.
        external: ["node-pty"],
      },
    },
  },
  preload: {
    plugins: [thirdPartyNotices()],
    // The preload runs in Electron, not a page: it also takes a library's Node-only
    // subpath for it, as wire's `/electron`, which names only the `node` condition. That
    // condition is added to the preset's, so a package's Node build could win where it lists
    // `node` first: the bundle is checked to need nothing but electron.
    ssr: { resolve: { conditions: ["node"] } },
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          computer: resolve("src/preload/computer.ts"),
        },
        output: {
          entryFileNames: "[name].cjs",
          format: "cjs",
        },
      },
    },
  },
})
