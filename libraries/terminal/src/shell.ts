// Shell integration: the files and launch that make a shell report its directory, keep a
// folder first on PATH and run a startup command; Windows' registry PATH, the locale a
// shell starts in, the length of its line, and the launch a program in it reports.
export {
  programWord,
  shellLaunch,
  shellName,
  startsCommands,
  type ShellLaunch,
} from "./shell/launch.js"
export { afterKeys, emptyLine, type Line } from "./shell/line.js"
export { withLocale } from "./shell/locale.js"
export { launchCode, launchOf, markOf, type Launch } from "./shell/osc.js"
export { cmdQuote, shQuote } from "./shell/quote.js"
export {
  shellScriptPaths,
  shellScripts,
  type ShellFile,
  type ShellScriptPaths,
} from "./shell/scripts.js"
export { forgetPath, pathKey, readRegistry, refreshPath } from "./shell/windows-path.js"
