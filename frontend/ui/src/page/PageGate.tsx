import type { Page } from "@novadeck/core/page"
import type { Store } from "@novadeck/core/store"
import { Fragment, useSyncExternalStore, type ReactNode } from "react"

import { SignInScreen } from "./SignInScreen"

// A browser's page served by a runner (architecture/multi-runner-3b-ui.md): the app once the page
// is signed in, the sign-in screen until then. Each new sign-in starts the app afresh, as one
// another tab made.
export const PageGate = ({
  page,
  session,
  app,
}: {
  readonly page: Page
  readonly session: Store<number>
  readonly app: () => ReactNode
}): React.JSX.Element => {
  const state = useSyncExternalStore(page.state.subscribe, page.state.getSnapshot)
  const closed = useSyncExternalStore(page.closed.subscribe, page.closed.getSnapshot)
  const started = useSyncExternalStore(session.subscribe, session.getSnapshot)
  return state === "signed-in" ? (
    <Fragment key={started}>{app()}</Fragment>
  ) : (
    <SignInScreen state={state} closed={closed} retry={page.retry} />
  )
}
