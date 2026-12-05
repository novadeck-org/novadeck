export { desktop, desktopMachine } from "./desktop.js"
export { deviceUrl } from "./device-url.js"
export { hasCode, type RunnerErrorCode } from "./errors.js"
export {
  connectRunner,
  type CompanionWatchItem,
  type ConnectOptions,
  type HistoryWatchItem,
  type ProcedurePath,
  type Runner,
  type TerminalWatchItem,
  type WorkWatchItem,
} from "./runner.js"
export type { ServerIdentity as RunnerIdentity } from "@novadeck/wire"
export { type AttachedTerminal, type AttachMode, type TerminalMode } from "./terminal.js"
