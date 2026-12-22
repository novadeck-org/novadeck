# @novadeck/wire

RPC calls and streams between processes over a WebSocket or a MessagePort: channels, a client
generic over its contract, its transports, a connection that keeps itself alive and the streams it
follows across it, the server's sessions, transports and streams of state, and its errors. It
carries an oRPC contract it doesn't know: the app's procedures and their codes stay the app's,
beside the wire's own handshake.

## Subpaths

- `.`: what both ends share.
  - `Channel`, a bidirectional message channel (`open`, `send`, `listen`, `closed`, `close`),
    and `socketChannel` and `portChannel` over anything shaped like a WebSocket or a
    MessagePort (`WebSocketLike`, `MessagePortLike`: structural types, so DOM, Node.js, `ws`
    and Electron's ports all fit). Closing a channel here settles `closed` at once, as a port
    only tells its peer and a socket's close event can take a round trip.
  - `WireError`, the error a client reports, with a stable `code` (the wire's or the app's)
    and the contract's `data`; `normalize` turns an oRPC error into one, and `hasCode`
    matches one by code.
  - `wireErrors`, the codes the wire defines for both ends, as an oRPC error map for the app
    to spread into its contract's. Its server side refuses with `UNAUTHORIZED`,
    `INCOMPATIBLE_PROTOCOL` and `RESOURCE_LIMIT`; `CLOSING` (shutting down), `SLOW_CONSUMER`
    and `INVALID_CURSOR` are the app's to throw, and `follow` acts on them. The client adds
    `DISCONNECTED` and `CLOSED`, and oRPC `BAD_REQUEST` and `INTERNAL_SERVER_ERROR`
    (`WireErrorCode`).
  - `wireContract`, the wire's own procedure for the app to spread into its contract:
    `wire.handshake({ protocolVersion, token?, clientId? })`, which opens every connection
    and answers `{ epoch, protocolVersion }`.
- `./client`: the client side, for browsers and Node.
  - `createWireClient<C>(channel)`, an oRPC client of contract `C` over a channel. Requests
    fail and streams end as soon as the channel closes. A call in flight when it closes
    fails as `DISCONNECTED`; a stream's pending read, and the call whose send threw, fail
    with oRPC's own error, so a caller that needs the cause asks the channel whether it's
    still open, or reads it with `lost`. A channel whose send throws, or that brings a
    message the client can't read, is closed, so whoever holds it replaces it; its other
    calls and its streams' pending reads fail as `DISCONNECTED`, with what broke it as the
    cause.
  - `lost(error, session)`, a session's failure as a `WireError`: oRPC's with their code,
    anything else as `DISCONNECTED` once its channel has closed and `INTERNAL_SERVER_ERROR`
    while it's open (though the app's own code, such as its `open`, may have thrown it), each
    with what was raised as its cause.
  - `connect({ contract, transport, protocolVersion, fatal, retryDelay, timeoutMs, signal })`,
    a supervised connection to a server of `contract` (which has `wireContract` in it),
    resolving after the first handshake. Each new channel's handshake sends `protocolVersion`,
    one `clientId` for every connection of the client (so a server can take over from a
    half-open one) and the transport's token; the server answers its `epoch`, its lifetime,
    which a stream's cursor belongs to, and a server that answers another protocol is
    `INCOMPATIBLE_PROTOCOL`. A connection that drops comes back on its own, after
    `retryDelay(attempt, error)` (`min(250·2ⁿ, 5000)` ms by default, whatever the error; `attempt` counts on across
    sessions lost within 10 s of their handshake, so one that fails each time it resumes
    doesn't spin, and starts afresh after one that lasted), until `close()` or a fatal
    code: `UNAUTHORIZED`, `INCOMPATIBLE_PROTOCOL`, `CLOSED` and whatever `fatal(code)` adds.
    A connection or handshake taking longer than `timeoutMs` (10 s) fails; the transport
    hears of it through its signal, and must give up when that aborts. The time starts once
    the transport is ready (`prepare`, below).
    The `Wire` it gives has:
    - `status`, the `WireStatus` as a `Watching` value: `connected` in an epoch,
      `reconnecting` with the error that dropped it, or `closed`, with why if it wasn't
      asked to;
    - `session()`, the live `{ client, epoch, channel }`, for calls that must not wait: it
      throws `DISCONNECTED` while reconnecting and why it closed (or `CLOSED`) once closed,
      and never queues;
    - `ready()`, which waits for a live session, resolving `undefined` once closed or
      throwing why it closed, and `close()`.
  - `keep(options)`, a connection kept for good, as a runner keeps its link to another: it
    takes `connect`'s options, returns the `Wire` at once (`reconnecting` until it connects)
    and tries from the first attempt, so a server that starts later is reached. The wire's own
    fatal codes back off like any failure instead of closing it, since the other end may be
    changed or updated meanwhile; only `fatal(code)` and `close()` end it. While it backs off,
    `status` carries the error that ended the last attempt, as `UNAUTHORIZED` with its reason.
  - `follow(wire, { open, resume, gone })`, a stream followed across the connection's
    sessions, which its reader sees as one. `open(client, { after, signal })` opens it on a
    session. It resumes one of two ways:
    - from a cursor (`{ cursor, ack }`): a new session's stream picks up after the last item
      read (`after`), unless the epoch changed, the server refused the reader as too slow
      (`SLOW_CONSUMER`) or can't resume from its cursor (`INVALID_CURSOR`), which start it
      afresh. Each item counts as read once the next is asked for, and `ack` tells the
      server, one acknowledgement in flight at a time, a refused one retried after
      `min(50·2ⁿ, 3000)` ms. Its first stream opens on the live session or fails.
      Once it has yielded, only a lost connection is resumed: any other failure, or why the
      connection closed, ends it, thrown to the reader;
    - by starting over (`{ restart: true, reset, holdReset }`): each stream it opens says
      `reset` first, so the reader replaces what it has with what follows, up to its own
      marker (such as `synced`). With `holdReset`, `reset` waits for a stream opened again
      to yield its first item, and the first stream has none. It never throws: a lost
      connection or a closing server (`CLOSING`) is followed to the next session, and any
      other refusal is retried after `min(200·2ⁿ, 3000)` ms.

    For a restarting stream, `gone(error)` says its subject was removed, which ends it. One
    that can lose its subject is opened again as soon as its server ends it, to learn whether
    it's still there, unless it keeps ending before it yields anything: from the second
    such end in a row, it backs off as a refusal does. One that can't is opened again on the
    next session. The `Following` it
    gives says which `session` its stream has yielded on, and why it `finished`: `ended` by
    the server, `stopped` by `return()` or the connection's close, or `failed`.

  - `Watching<T>`, a value and its changes, read-only: `value`, `next()` for the next change,
    and `watch()`, which yields the latest value after each change, coalescing quick ones,
    until a final one.
  - `Transport`, how a client opens a channel (`connect(signal)`) and the token it sends in
    its handshake, if any. Its `prepare(signal)`, if it has one, readies what the next channel
    needs (a one-use token asked for elsewhere) before the connection's `timeoutMs` starts: it
    bounds its own wait, and its rejection fails that attempt. Its `opened(channel, answer)`, if it has one, is told of each
    handshake the server answered (`Answer`: its epoch, revision and identity) before the
    session is used, and may refuse the session by throwing a `WireError`. `websocket(url, { token })` reaches a server deployed on its own,
    the token kept out of the URL; `messagePort(port)` reaches one bundled with the app, which
    hands it a port. A single port connects once; pass a function that asks for a fresh port
    to reconnect. `brokeredPort({ request, message, lateAnswerMs })` is such a transport for a
    page in Electron's renderer: `request(id)` asks the main process (through what the
    preload exposes), and the port comes back as a window message `{ type: message, id }`.
    A port that answers a request given up on is closed, if it comes within `lateAnswerMs`.
- `./electron` (Node only: Electron's main process and preload): the other side of
  `brokeredPort`, with `electron` as an optional peer.
  - `brokerPorts({ channel, allow, deliver })`, in the main process: a page that asks on the
    IPC `channel` (and that `allow` lets ask: a port is whatever access the service gives)
    gets one end of a fresh `MessageChannelMain` under its request id; `deliver` hands the
    other end to the service, or returns false while there's none, and the request is
    dropped.
  - `relayPorts({ channel, message })`, in the preload: ports can't cross the context bridge,
    so it relays each one to the page as a window message, and returns the request function
    for the bridge to expose.

  Forking, restarting and closing the service's process stay the app's.

- `./server` (Node only): the server's side.
  - `createSessions({ protocolVersion, router, admit, permits, closed, error, failed, epoch })`, a
    server's sessions, and the router its transports serve: the wire's handshake beside the
    app's `router`, whose context is `{ session }`. The handshake refuses a session whose
    token its transport doesn't accept (`UNAUTHORIZED`) or that speaks another protocol
    (`INCOMPATIBLE_PROTOCOL`), then asks `admit`, which may refuse with a code of the app's.
    A session's `principal` is whom its latest handshake proved it to be, as its transport's
    `verify` says (`Verdict`): the owner (`true`, or `{ owner: true }`), a device
    (`{ device: { id, name } }`), another server linked to this one (`{ link: { runnerId,
    name } }`) or one holding an invite to link (`{ invite: { id } }`), each keyed by its
    kind, so another joins as one more.
    Its `origin` is the browser origin its connection came from (a WebSocket upgrade's
    `Origin`), none where the client sent none. A second handshake that is refused, for its
    token, its revision or by `admit`, leaves the session whom it was, and served.
    A session whose client connects again is closed, and its transport ended, as the new
    one's handshake takes over: a client notices a dead connection before the server does.
    A session that handshakes again as another client is only that one's from then on.
    `closed(session)` tells the app a session ended, to release what it held, and
    `failed(path, error)` tells it, for a log, each failure of a call or a stream before
    `error` maps it, each handshake refused, whether for its input, by the wire or by
    `admit`, and, by the path `[]`, what a transport met outside any call. The sessions'
    `failed` tells it the same way. `revoke(deviceId)` ends every session of a device, and
    `revokeLink(runnerId)` every session of a linked server: each is closed at once, its
    transport ended a moment later, once the answer to the call that revoked it is out.
  - The gate, in front of every procedure of the app's `router`: a session that hasn't
    authenticated, or has closed, is `UNAUTHORIZED`; one with `maxCalls` calls running is
    `RESOURCE_LIMIT`. Before it runs, a call of a proven session is asked of the app's
    `permits(session, path)`: `true` serves it, and `false`, or `{ forbidden: message }`,
    refuses it with `FORBIDDEN`, which runs nothing and leaves the connection up. Without
    `permits` every call is served, so the wire knows no app's rules. A session refused as unproven more than three times, by its handshake's
    token or the gate, is closed and its transport ended: the app's client handshakes once.
    A failure is mapped with `error`, the app's codes beside the wire's. A stream a procedure
    returns is guarded too: it ends once its session closes, even while it waits for its next
    item or one that closed before it began, and is told it's done (without waiting for a
    generator, which only hears once the read it's in settles); its failures are mapped the
    same way. A stream holds
    its call only until the procedure hands it back: open streams don't count against
    `maxCalls`.
  - `serveChannel(sessions, channel, { verify, maxCalls, authenticated, terminate })`, the
    sessions served to the one client at the far end of any `Channel`: one session for the
    channel's life. `servePort`, `serveWebSocket` and `serveLinks` are each this over their
    own channel. A message it can't read goes to `failed`, and the next is served as ever.
  - `guardSocket(socket, { sendBudgetBytes, heartbeatMs }, ended)`, a `ws` socket as a channel
    guarded at its own end, whichever end opened it: it pings, drops a far end that misses a
    pong or can't keep up with its sends, and tells `ended` at once as it ends.
    `socketServer(options, accept)` is the upgrade side every socket server here shares:
    path, origins (a list, or a function asked at each upgrade, for origins that come and
    go), connections, the handshake deadline, and a guarded socket for each, with the origin
    and cookies its upgrade came with.
  - `serveWebSocket(sessions, { path, token | verify, origins, maxPayloadBytes,
    sendBudgetBytes, maxConnections, maxCalls, heartbeatMs, authMs })`, sockets for clients
    that authenticate in their handshake: its `upgrade` takes an HTTP server's upgrade
    requests. `verify(token, { origin, cookie })` is given the socket's origin and `Cookie`
    header too, for a credential good only from one page, or a page signed in by a cookie. The token is compared as a SHA-256 digest in constant time; a socket has
    `authMs` (10 s) to authenticate, answers a ping each `heartbeatMs` (30 s) or is dropped,
    and is cut off once its unsent bytes outgrow `sendBudgetBytes`. Unknown paths are 404,
    other origins 403, and sockets beyond `maxConnections` (32) 429. A peer's close frame
    releases its session before the reply, so it can reconnect at once.
  - `servePort(sessions, port, { maxCalls })`, one trusted client over a DOM `MessagePort`
    or Electron's `MessagePortMain`: holding the port is the credential, so no token. A
    message it can't read, or an answer it can't post, goes to `failed`, never to the host as
    a rejection nobody handles.
  - Links: two servers on one WebSocket, each serving its sessions to the other and calling
    the other's. `split(channel)` makes its two halves: `client`, to call the far end on, and
    `server`, to serve it on, each an ordinary channel. Every frame carries one tag byte
    saying which half of the receiver it is for (oRPC's frames carry no direction, and both
    ends' call ids start at "0"); a frame for the server half before it has a reader waits
    for one (16 frames and 1 MiB at most), and one for the client half before it has a reader
    (an answer comes only after a call) or one it can't place ends the channel. The halves share the socket's fate: one
    budget, one heartbeat, one close, so a big stream either way drops both, and a refused
    handshake either way ends the socket.
    - `serveLinks(sessions, { path, verify, origins, arrived, … })`, the end that can be
      reached: `socketServer`'s options, each socket split, its server half serving the
      dialler, whose credential `verify` judges; once the dialler proves itself, `arrived`
      gets the socket's client half and the session, to call it back on. A dialler that proves
      itself again as another is cut off: the half was handed over as the first.
    - `dial(url, { token, server, serve, socket, … })`, the dialling end's `Transport`, for
      `keep`: a `ws` socket (Node's global WebSocket can't ping), guarded at this end too.
      The listener's calls come back on its server half, which `serve` serves once the
      handshake showed who answered; another server than `server` (its id) is refused
      `UNAUTHORIZED` with reason `other-server` (`otherServer`).
    - `dialOver({ open, server, serve })`, the same over a channel `open` makes another way,
      with the token for that one channel (Novadeck's, through its relay); `serveLink` serves
      the other end of one. `relayChannel` is likewise `relaySocket` over such a channel.
    - `inbound()`, the listener's `Transport` back to one dialler, for `keep`: it can't dial,
      so each connection is the client half the next arrival hands over (`arrive`). Its
      `keep` takes a `retryDelay` of 0: each attempt waits for an arrival itself.

    A call answered by calling back holds a call of each end until it returns, so a link's
    handlers call back at most one hop, or a chain uses up `maxCalls`.

  - `KeyedChanges<Key, Change>`, one reader's stream of keyed state: the current state, then
    `synced`, then later changes, holding only the latest unread change per key, each in the
    place its key first changed. A key the reader was never told of leaves without a removal.
  - `Versioned<State>`, whole state for any number of readers: each reads it now and again
    after every change, however many changes came between; `progress()` tells a change in
    progress at most once every `throttleMs`. `release(owner)` ends one owner's streams.
  - `Latest<T>`, one reader's stream of snapshots that keeps only the newest unread one, and
    never sends again the one the reader has.

  None holds changes for a reader: changes made while it hasn't read yet come to it as one
  (one per key, for `KeyedChanges`).
  Across the wire, though, the reader is oRPC's, not the app's: it pulls the next item as
  soon as the last one is sent, and neither a socket's nor a port's send waits for the far
  end. So only changes within one burst are merged; each later one goes on the wire, and a
  client that doesn't read yet holds them all, in order, in oRPC's queue for that stream. A
  client's reads should keep pace, or its stream be bounded as terminal output's is, by
  acknowledgements. A remote reader that can't keep up isn't slowed either: the server's
  socket sends what it reads, and cuts off a reader whose unsent bytes outgrow its send
  budget; a port has no such budget.

- `./testing`: channels held in memory, for tests that need no socket or port.
  `memoryPorts()` is the two ends of a port, delivering on a microtask, cloned, in the same
  order every run; `fakeChannel()` is a channel whose far end is the test, which sees what
  was sent and can deliver, drop the channel and make sends fail.

## Pins

`@orpc/client`, `@orpc/contract`, `@orpc/standard-server-peer` and `@orpc/server` come from
the pnpm catalog in the root `pnpm-workspace.yaml`, which every package that uses oRPC takes
them from too, so a client and its server can't drift apart. `ws` comes from it as well.
`@orpc/server` and `ws` are optional peers: only a server that uses `./server` installs them.
