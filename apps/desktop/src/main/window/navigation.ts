// Where a window's page may navigate itself: nowhere but its own page again, a reload, as its
// Reload buttons ask (a crash's, and Preferences > Machines' once Machines came on after the
// window opened). Any other address, as a link or a script would load, is refused, so the window
// never leaves the packaged UI (SECURITY.md).
export const reloadsItself = (target: string, current: string): boolean => {
  const to = URL.parse(target)
  const at = URL.parse(current)
  if (to === null || at === null) return false
  to.hash = ""
  at.hash = ""
  return to.href === at.href
}
