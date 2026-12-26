/**
 * Which UIs and runners work together, as revisions of this contract. A UI and a runner from
 * different releases work together while each is inside the other's window, and are refused
 * at the handshake, with which side to update, once one isn't. Never later, with a call that
 * fails to decode or validate. dev-docs/backend-api.md ("Versions") says how each kind of change
 * ships; `contract.json` beside this package is the contract as each release had it, which
 * `scripts/compatibility` compares the next one with.
 */
export type Compatibility = {
  /** The contract this build speaks, raised once in each release whose contract changed. */
  readonly revision: number
  /** The oldest UI a runner of this build serves: one below it is refused. */
  readonly oldestClient: number
  /** The oldest runner a UI of this build works with: one below it is refused. */
  readonly oldestRunner: number
}

/**
 * Revision 1 was every build before the window, which compared versions exactly: none of them
 * is inside it, as a UI and its runner always shipped together until then.
 */
export const compatibility: Compatibility = {
  // 3: UIs read open schemas tolerantly (open.ts), which UIs at 2 don't.
  // 4: sessions keep a revision, and clients share them (`sessions.change`, `sessions.watch`).
  // 5: clients follow the projects and sessions others make, arrange and remove
  //    (`projects.watch`, and `sessions.watch`'s `arranged`).
  // 6: each device has its own credential, revoked on its own (`devices.*`).
  // 7: the person's settings follow them from device to device, live (`settings.watch`,
  //    `preferences.*`).
  // 8: a terminal's control moves between clients (`terminals.take`, `terminals.controls`).
  // 9: an agent asks several questions at once (an ask's `questions` shape, `inbox.answerQuestions`).
  // 10: the shipping gate's standing permits (`agents.detail` `permits`, a terminal's `permits`,
  //     `agents.takeBack`).
  // 11: opencode, an agent the UI may name in an input (a resume, Preferences, the tour), which
  // runners before it refuse; and an agent's `limited` gains reasons (outdated, unsupported),
  // read tolerantly from here, which UIs before it don't.
  // 12: the tour runs on opencode alone, on a model of Novadeck's (`tour.prepare` takes no
  // agent, which a runner before it requires).
  // 13: a terminal says which agent it is starting (a terminal's `expecting`), so a client
  // shows its chat from the start.
  // 14: clients follow each agent's connection, and hear of one lost outside Novadeck
  // (`agents.watch`, an agent's `lost`).
  // 15: pi, an agent the UI may name in an input (a resume, Preferences), marked since 15
  // (`inputEnum`), so a runner at 14 stays in the window and a UI asks for it only of a runner at 15.
  // 16: Novadeck's own pi behind an Experimental switch (settings' `bundledPi`, which a runner
  // before it drops, and `bundledPiFetch`, which says where its download stands); a UI offers the
  // switch only where the runner's settings report `bundledPi`.
  // 17: a work's `title` and `changedAt`.
  // 18: a work's pull request says its target branch, its checks one by one and where its review
  // stands (`base`, `checks`, `review`), the checks' state and the review read tolerantly.
  // 19: the repositories of a project whose origin keeps failing to fetch (`works.origins`).
  // 20: Murmur behind an Experimental switch (settings' `murmur`, which a runner before it drops);
  // a UI hides Murmur's offer and controls only where the runner's settings report it off.
  // 21: the tour runs on Novadeck's own pi (`tour.fetch` downloads it ahead, and settings'
  // `bundledPiFetch` says where that download stands while its switch is off too); a UI offers
  // the tour only to a runner at 21, as one before it runs the tour on opencode.
  // 22: a terminal and a closed terminal say when their agent is Nova, Novadeck's own pi (`nova`),
  // which a UI before it shows as Pi.
  // 23: each git repository in a project says how it stands against origin's main (`projects.sync`,
  // `projects.syncSeen`), and `projects.updateCheckout` takes a repository's `path`.
  // 24: "Keep main current" is a runner setting (settings' `keepMain`, which a runner before it
  // drops); a UI offers the switch only where the runner's settings report it. The runner also
  // moves the local main branch while the checkout is on another branch, so `projects.sync`
  // shows a repository's landing, or its behind with a reason, off main too.
  // 25: `projects.sync` adds what the Files card shows (a repository's `home` and `pullUrl`, a
  // landing's `ref`, a behind's `command` and `local`) and `projects.updateCheckout` says what git
  // printed on a refusal (`git`); all optional, so a UI reads a runner before it without them.
  // 26: Nova and the tour are one Experimental switch: settings' `bundledPi` and `bundledPiFetch`
  // are now `nova` and `novaFetch`, and `tour.fetch` does nothing (kept for UIs before 26), as
  // the tour runs only while Nova is switched on. A UI before it reads neither setting, so offers
  // no Nova switch of a runner at 26; one at 26 offers neither Nova nor the tour to a runner
  // before it.
  // 27: `projects.sync` adds a repository's `outgoing`: the commits main has that origin lacks and
  // the command that pushes them, for the Files card that offers it. Optional, so a UI reads a
  // runner before it without the card.
  // 28: `companions.part` with `file` reads the pictures a Markdown file shows, as it does a web
  // page's files; a runner before it refuses them (NOT_FOUND), so a UI shows their alt text.
  // 29: `projects.sync` adds the branch a repository's checkout is on (`checkout`), which the Files
  // tree shows on the repository's row. Optional, so a UI reads a runner before it without it.
  // 30: the handshake names the runner (`server`: the `id` it keeps across restarts and updates,
  // and its `name`), so a client tells one runner from another where an epoch only tells its
  // lifetimes apart. Optional, so a UI reads a runner before it without one.
  // 31: agent modes leave Experimental: the runner serves the saved `agentMode` whatever settings'
  // `agentModes` said, and reports `agentModes` true, so a UI before it offers its picker on
  // Experimental. A runner before it serves Herd while its switch is off, so there a UI at 31's
  // Solo or Swarm pick takes once the runner updates.
  // 32: agents message across sessions and projects: a message's parties may name their
  // project's word (`project`), where they are in different projects, and a thread whether
  // its peer's terminal is open (`peerOpen`). Optional, so a UI before it reads them as it did.
  // 33: Nova leaves Experimental: the runner starts it for everyone, downloading it once something
  // asks (its launcher, `tour.prepare`, or `tour.fetch`, which the tour's offer calls again), and
  // reports settings' `nova` true, so a UI from 26 to 32 offers Nova and its tour as switched on;
  // its switch turned on again starts the download its tour waits for, as it never calls
  // `tour.fetch`.
  // Settings' `tourHelp` is the Experimental switch of the footer's Help menu, which offers the
  // tour again; a UI offers it, and the tour after the welcome dialog, only where the runner's
  // settings report it. A runner before it holds Nova and the tour behind settings' `nova`.
  // 34: `tour.available` says whether Nova's free model has money left, so a UI offers the tour
  // after the welcome dialog only while it has; one before it, or a runner before it, offers it
  // as before.
  // 35: runners link to each other as machines (`machines.*`, which the person calls, and
  // `link.*`, which only a linked runner may, over the link's own connection); a UI offers
  // machines only of a runner at 35.
  // 36: linked runners' agents message each other (`link.roster`, `link.post`, `link.follow`,
  // `link.release`, `link.stop`); a message handed to a linked runner says so (`handed`, a
  // party's `runner`, a thread's `shared`), and a machine lists its projects and the messages
  // waiting for it. A UI before it shows such a message as an ordinary one.
  // 37: a frontend follows linked machines as a device of each (`machines.credential`, which
  // asks a linked runner to mint one through `link.device`); `preferences.set` and the person's
  // runner settings take when a change was made (`at`) and whether it is one carried from
  // another runner (`carried`), and `get`/`watch` answer each key's `at`, so the newest wins key
  // by key across runners. A runner before it drops both and keeps the last write.
  // 38: removing a machine tells it to forget the link too (`link.drop`), now or once it can be
  // reached, so the two can link again. A runner before it forgets only its own side.
  // 39: a phone or browser signs in by a link (`devices.invite`, then the runner's
  // `POST /sign-in`, which answers an HttpOnly cookie), as a device bound to its page's origin,
  // which `link.device` carries to linked runners, whose credentials for a page are one-use
  // tickets (`expiresAt`); any device may revoke or rename any device (`devices.rename`); a
  // device says its `origin` and `from`, a machine its `door` (`devices.door` here, the roster's
  // `door` there), and sign-ins are told once (`devices.signIns`). A UI offers sign-in only of a
  // runner at 39.
  // 40: a runner tells a linked runner the names its own devices go by now (`link.names`), as one
  // is renamed and each time the link comes up, so the rows kept there for them are renamed too.
  // A runner before it keeps the name it was given.
  // 41: the app that started a runner hands it the transcript key, ends it and follows whether
  // its agents work and what its launch check says over its own connection (`host.*`, the
  // owner's only), rather than over a desktop utility process's parent port alone.
  // 42: a desktop app's runner listens for other devices once the person turns it on
  // (`listener.get`, `listener.set`), at an address they give; its door opens then. A UI offers
  // the setting only of a runner at 42.
  // 43: a sleeping terminal's summary says its agent rests on a failed turn
  // (`lastTurnFailed`), so its error mark stands through sleep as a done report's does. A runner
  // before it never sets it, and its sleepers lose the mark.
  // 44: the person picks the shell new terminals start in (settings' `shell`, which a runner before
  // it drops), of those the runner says it can start (`shells`); a UI offers the picker only where
  // the runner's settings report `shell`.
  // 45: a later part of an upload may say where in the file it goes (`terminals.upload`'s `at`),
  // so a client sends several at once; a runner before it drops `at` and adds parts in the order
  // they come, so a client sends it one part at a time.
  // 46: the tunnel, a phone reaching this computer through a blind relay (`tunnel.*`, the owner's
  // only). A UI offers it only of a runner at 46 whose `tunnel.get` doesn't answer CONFLICT, as
  // one with no tunnel does.
  // 47: the tunnel's status follows its changes (`tunnel.watch`), and says whether this build has
  // the channel library (`library`) and why it isn't connected as a kind (`reason`). A UI reads a
  // runner at 46's status every few seconds, and its library as unknown.
  // 48: only the owner marks sign-ins read (`devices.readSignIns`), so a device can't hide its
  // own sign-in from the person. A UI keeps a refused mark as read where it shows it, and a
  // runner before it takes any device's.
  // 49: a headless server's updates (`server.*`, the owner's and a device's): its release, the
  // newest on its channel, and an update a frontend starts, followed by `server.watch`; a roster
  // tells a linked runner's (`machine.server`). A UI offers it only of a runner at 49.
  // 50: verified link pairing and dial evidence; dormant pool membership and exchange readers.
  // 51: typed tunnel invite refusals, the discovered relay protocol and per-slot host capacity.
  // 52: dormant sharing recovery, key revokes and enrolments, cut previews and two-sided consent.
  // 53: authoritative pool snapshots and configured singleton surrender agreement.
  // 54: direct link admission and confirmation of phone sign-outs from either endpoint.
  // 55: indirect availability, explicit sharing refusals and shared Forget results.
  // 56: agents' approvals wait in the Inbox first (`stage` `ask`), and the dialog asks only once
  // the agent calls again for the same thing (`confirm`); each carries the agent's `why` and its
  // `at`. A UI before it shows every approval as the dialog, and a runner before it sends none.
  // 57: the tunnel reports v1 as its relay protocol. Other protocols read as unknown.
  // 58: agents ask to use the computer, behind a local Experimental switch.
  // 59: optional action, screenshot and pointer measurements on host.computerReply;
  // computer actions can limit the longest side of the returned screenshot.
  // 60: owner sessions hold automatic relay access while pairing a device.
  // 61: the desktop bridge can show a local item in the file manager.
  // 62: JPEG XR and large PNG previews read their images in stamped parts.
  // 63: closing a terminal tells which of its worktrees would stay, for holding work that lives
  // only there (`works.leaving`), and takes what the person said of each (`works.answerLeaving`).
  // 64: agents cut short as Novadeck stopped are woken only once the person says so
  // (`terminals.wakes`, `terminals.answerWakes`). A UI before it never asks, so they stay asleep
  // until opened; a runner before it wakes them by itself.
  // 65: each agent's account limits, asked of its program with no terminal open
  // (`agents.limits`). A UI before it never follows them; with a runner before it, a UI shows
  // only what running terminals report.
  revision: 65,
  oldestClient: 11,
  oldestRunner: 12,
}
