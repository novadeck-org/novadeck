-- The workspace schema at version 35, as that version's runner created it (sqlite3 .schema),
-- for store.test.ts to carry forward. Never edit it: a later version gets a file of its own.
CREATE TABLE projects (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
    cwd TEXT NOT NULL CHECK(length(cwd) > 0),
    -- Its place in the person's order; null until they first arrange the projects.
    rank INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))
  ) STRICT;
CREATE TABLE sessions (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
    -- Opaque client state, such as a UI layout; null until the first save.
    client_state TEXT,
    -- When the person last visited it, in epoch milliseconds; null until they first do.
    visited_at REAL,
    -- Its place among its project's sessions; null until the person arranges them, after
    -- the ranked ones, in the order they were created.
    rank INTEGER,
    -- Raised by every change to it (its state, name or place), so the clients that share it
    -- can tell a newer one from what they hold.
    revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
CREATE INDEX sessions_project ON sessions(project_id);
CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    -- Its handle, a word such as moth, which its project gave it (see project_handles). Only
    -- terminals made before handles were unique in a project share one with another session's.
    handle TEXT NOT NULL,
    -- The shell's last reported directory.
    cwd TEXT NOT NULL,
    -- The latest session each agent reported, as JSON: { "claude": { sessionId, seq } }.
    agent_reports TEXT NOT NULL,
    -- When the shell last showed its prompt, in epoch milliseconds.
    prompted_at REAL,
    -- The screen and scrollback, serialized; null when not kept.
    transcript TEXT,
    saved_at REAL NOT NULL,
    -- The title the person gave it; null when its title is automatic.
    person_title TEXT,
    -- The title the agent that opened it asked for; opener_handle is the handle that agent's
    -- terminal had then, which the title's source names.
    opener_title TEXT,
    -- The title murmur last wrote for it.
    murmur_title TEXT,
    -- What its own agent said it works on, through describe.
    summary TEXT,
    -- The id of the terminal whose agent opened it, which may have closed since; null
    -- otherwise.
    opener_terminal TEXT,
    -- The id of its lead: the terminal whose agent opened it with a brief for the agent
    -- there, until that agent exits; null otherwise.
    lead_terminal TEXT,
    -- The command it was opened to run at its first prompt.
    command TEXT,
    -- The program in its foreground when its shell was last seen.
    last_program TEXT,
    -- What its root agent session worked on, for agents messaging each other, as JSON.
    work TEXT,
    -- Where the person interrupted turns its agents' transcripts don't record, as JSON:
    -- [{ "sessionId", "step", "at" }], oldest first; null for none.
    interruptions TEXT,
    -- The title its own agent gave through describe.
    own_title TEXT,
    -- Whether a line was ever entered in it; closing one where none was leaves no row in
    -- History. New terminals start at 0.
    ran INTEGER NOT NULL DEFAULT 1 CHECK (ran IN (0, 1)),
    -- The handle of the terminal that opened it as that terminal had it then: a display
    -- snapshot, for the source of opener_title ("named by the agent in @moth"), which
    -- opener_terminal, the link, cannot give once that terminal has closed. Null where no
    -- agent opened it; kept whether or not that agent asked for a title.
    opener_handle TEXT,
    -- Where its handle comes in the order the project gave them, which is the order the
    -- terminals were asked for and is listed in.
    handle_seq INTEGER NOT NULL DEFAULT 0,
    -- When it was given its handle, in epoch milliseconds; 0, long ago, where that is not
    -- known (terminals made before it was kept).
    handle_given_at REAL NOT NULL DEFAULT 0,
    UNIQUE (session_id, handle),
    -- What an item's foreign key names; a save may move a terminal to another session, and
    -- its items go with it.
    UNIQUE (id, session_id)
  ) STRICT;
CREATE TABLE project_handles (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    handle TEXT NOT NULL,
    given_seq INTEGER NOT NULL,
    given_at REAL NOT NULL,
    taken_at REAL NOT NULL,
    freed_at REAL,
    freed_by TEXT,
    PRIMARY KEY (project_id, handle)
  ) STRICT;
CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    -- When the person set it, on the hybrid clock (settings.ts), for the settings that are the
    -- person's; null for the rest, and for one set before version 28.
    at REAL
  ) STRICT;
CREATE TABLE preferences (
    key TEXT PRIMARY KEY,
    value TEXT,
    at REAL NOT NULL
  ) STRICT;
CREATE TABLE message_threads (
    id TEXT PRIMARY KEY,
    -- Its two terminals, in the order its first message went, and their projects in the
    -- same order: one project twice, or two where its agents message across projects.
    -- Removing either project removes it, with its messages.
    first_terminal TEXT NOT NULL,
    second_terminal TEXT NOT NULL,
    first_project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    second_project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    hops INTEGER NOT NULL,
    -- The hop from which its messages are held for the person, null when none is; held_for
    -- says why ('loop').
    held_from INTEGER,
    held_for TEXT CHECK (held_for IN ('loop')),
    last_at REAL NOT NULL,
    -- When the person stopped it; null if they have not, or released it since.
    stopped_at REAL,
    -- Where its other terminal is on a linked runner: the id both runners know it by, that
    -- runner, the far end's project and its word as that runner said; both project columns
    -- above are then this runner's own. Null for a thread within this runner.
    link_thread TEXT CHECK (link_thread IS NULL OR length(link_thread) = 24),
    peer_runner TEXT,
    peer_project TEXT,
    peer_project_word TEXT,
    -- The person's release and stop of it yet to reach that runner, in order, as JSON.
    pending TEXT
  ) STRICT;
CREATE INDEX message_threads_first_project ON message_threads(first_project);
CREATE INDEX message_threads_second_project ON message_threads(second_project);
CREATE UNIQUE INDEX message_threads_link_thread ON message_threads(link_thread);
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    -- Its sender's project: an agent's, or, for the person's and Novadeck's, its recipient's.
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    -- The thread between two agents it belongs to; null for the person's and Novadeck's.
    thread_id TEXT REFERENCES message_threads(id) ON DELETE CASCADE,
    hop INTEGER NOT NULL,
    -- Who sent it. Only an agent's has a terminal, handle and thread: the person's carries
    -- the id of the Inbox entry it answers in its response, Novadeck's has nothing else.
    from_kind TEXT NOT NULL CHECK (from_kind IN ('agent', 'person', 'novadeck')),
    from_terminal TEXT,
    from_handle TEXT,
    from_agent TEXT,
    from_agent_session TEXT,
    to_terminal TEXT NOT NULL,
    to_handle TEXT NOT NULL,
    to_agent TEXT NOT NULL,
    -- Null while it waits for the first session of its agent to bind there.
    to_agent_session TEXT,
    text TEXT NOT NULL,
    sent_at REAL NOT NULL,
    state TEXT NOT NULL,
    delivered_at REAL,
    -- Whether its sender was told it is gone.
    notified INTEGER NOT NULL,
    -- Whether the person stopped its thread before it was delivered.
    stopped INTEGER NOT NULL,
    -- Whether its sender was its recipient's lead when it was sent.
    from_lead INTEGER NOT NULL,
    -- Whether its recipient was its sender's lead when it was sent.
    to_lead INTEGER NOT NULL,
    response TEXT,
    -- Where its two terminals are in different projects, each one's project as the other
    -- addresses it (moth@api), as the address was when it was sent; null within one project.
    from_project_word TEXT,
    to_project_word TEXT,
    -- The linked runner its sender or recipient runs on; null for this runner's own.
    from_runner TEXT,
    to_runner TEXT CHECK (from_runner IS NULL OR to_runner IS NULL),
    -- For one to another runner (state 'remote' all its life): when that runner accepted it,
    -- by this runner's clock, and where it stands there, as that runner said, with why it
    -- won't arrive once gone.
    accepted_at REAL,
    remote_state TEXT,
    remote_gone TEXT,
    CHECK (from_kind <> 'person' OR json_type(response, '$.askId') IS 'text'),
    CHECK ((from_kind = 'agent') = (from_terminal IS NOT NULL)),
    CHECK ((from_kind = 'agent') = (from_handle IS NOT NULL)),
    CHECK ((from_kind = 'agent') = (thread_id IS NOT NULL)),
    CHECK ((from_project_word IS NULL) = (to_project_word IS NULL)),
    CHECK (from_project_word IS NULL OR from_kind = 'agent')
  ) STRICT;
CREATE INDEX messages_thread ON messages(thread_id);
CREATE INDEX messages_project ON messages(project_id);
CREATE TABLE inbox_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    terminal_id TEXT NOT NULL,
    at REAL NOT NULL,
    record TEXT NOT NULL
  ) STRICT;
CREATE INDEX inbox_entries_project ON inbox_entries(project_id);
CREATE TABLE report_log (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    terminal_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    agent_session TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('done', 'tell', 'ask', 'turn')),
    at REAL NOT NULL,
    -- When a turn started; null where that isn't known.
    from_at REAL,
    -- A report's or ask's subject.
    subject TEXT,
    outcome TEXT CHECK (outcome IN ('completed', 'failed')),
    -- The start of a completed turn's reply, or a failed one's error.
    text TEXT,
    -- The latest pull request link in a report.
    pr TEXT,
    -- What a report or ask said at length.
    body TEXT
  ) STRICT;
CREATE INDEX report_log_session ON report_log(agent, agent_session, at);
CREATE INDEX report_log_project ON report_log(project_id);
CREATE TABLE worktrees (
    path TEXT PRIMARY KEY,
    common_dir TEXT NOT NULL,
    branch TEXT NOT NULL,
    base TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    terminal_id TEXT,
    adopted INTEGER NOT NULL CHECK (adopted IN (0, 1)),
    branch_made INTEGER NOT NULL DEFAULT 0 CHECK (branch_made IN (0, 1)),
    created_at INTEGER NOT NULL
  ) STRICT;
CREATE INDEX worktrees_project ON worktrees(project_id);
CREATE INDEX worktrees_terminal ON worktrees(terminal_id);
CREATE TABLE companion_windows (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    -- Undocked from a bar, or the session's project window, the one the person opens files in.
    home TEXT NOT NULL CHECK (home IN ('undocked', 'project')),
    -- The title the person gave it; null when it is named by its item.
    person_title TEXT,
    created_at REAL NOT NULL,
    UNIQUE (id, session_id)
  ) STRICT;
CREATE TABLE companion_items (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    terminal_id TEXT,
    window_id TEXT UNIQUE,
    -- A file's resolved path, a page's pageKey, or a plan's slot, unique on one bar.
    pointer_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'pdf', 'model', 'file', 'folder', 'page', 'plan', 'changes', 'shells')),
    path TEXT,
    url TEXT,
    lines_from INTEGER,
    lines_to INTEGER,
    -- A plan's agent, session and actor (empty for the root), and whether it is a file
    -- or text in the transcript or rollout at path.
    plan_agent TEXT,
    plan_agent_session TEXT,
    plan_actor TEXT,
    plan_format TEXT CHECK (plan_format IN ('file', 'text')),
    name TEXT NOT NULL,
    detail TEXT NOT NULL,
    -- Whether it is a file that may hold secrets, which opens only when the person picks it.
    secret INTEGER NOT NULL,
    shown_by TEXT NOT NULL CHECK (shown_by IN ('agent', 'person')),
    -- The terminal it was shown or attached in, and its handle; both null for a file the
    -- person opened in their project window.
    from_terminal TEXT,
    from_handle TEXT,
    version INTEGER NOT NULL,
    -- Whether its latest show asked to open it.
    open_asked INTEGER NOT NULL,
    shown_at REAL NOT NULL,
    observed_at REAL,
    -- A changes item's two refs where it is a compare an agent named, as it named them:
    -- head against base. Both null for a checkout's own change, and for every other kind.
    compare_base TEXT,
    compare_head TEXT CHECK ((compare_base IS NULL) = (compare_head IS NULL)),
    FOREIGN KEY (terminal_id, session_id) REFERENCES terminals(id, session_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY (window_id, session_id) REFERENCES companion_windows(id, session_id)
      ON DELETE CASCADE,
    CHECK ((terminal_id IS NULL) <> (window_id IS NULL)),
    CHECK ((from_terminal IS NULL) = (from_handle IS NULL))
  ) STRICT;
CREATE UNIQUE INDEX companion_items_bar ON companion_items(terminal_id, pointer_key)
    WHERE terminal_id IS NOT NULL;
CREATE INDEX companion_items_session ON companion_items(session_id);
CREATE UNIQUE INDEX companion_windows_project ON companion_windows(session_id)
    WHERE home = 'project';
CREATE TABLE closed_terminals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    handle TEXT NOT NULL,
    -- The agent whose icon it shows; null for a plain terminal.
    agent TEXT,
    cwd TEXT NOT NULL,
    -- The latest session each agent reported, as JSON, without its turn.
    agent_reports TEXT NOT NULL,
    -- The layers of its title, as terminals keeps them.
    person_title TEXT,
    opener_title TEXT,
    murmur_title TEXT,
    own_title TEXT,
    summary TEXT,
    command TEXT,
    last_program TEXT,
    interruptions TEXT,
    closed_at REAL NOT NULL,
    -- The handle of the agent that closed it; null when the person did.
    closed_by TEXT,
    -- A plain terminal's screen and scrollback, serialized; the only heavy column, which
    -- listing never reads. Last, so reading the others never walks its overflow pages.
    transcript TEXT
  ) STRICT;
CREATE INDEX closed_terminals_project ON closed_terminals(project_id, closed_at);
CREATE TABLE devices (
    id TEXT PRIMARY KEY CHECK(length(id) = 22),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
    -- A credential's device: the hash of its secret. Null for a key's device (public_key).
    secret_hash BLOB CHECK(secret_hash IS NULL OR length(secret_hash) = 32),
    created_at REAL NOT NULL,
    last_seen_at REAL,
    -- Kept for credentials that expire, as pairing may give; none does yet.
    expires_at REAL,
    revoked_at REAL,
    -- A device minted at a linked runner's asking (link.device): that runner, and the
    -- frontend it named, its own device or its desktop app, which has one row here at most.
    via_runner TEXT CHECK (via_runner IS NULL OR length(via_runner) = 36),
    via_device TEXT CHECK (via_device IS NULL OR length(via_device) = 22),
    -- The web page a device signed in from (POST /sign-in), or a linked runner's page named
    -- (link.device), as a browser's Origin names it: the only origin it is admitted from. Null
    -- for a device bound to no page, as one the owner minted or a desktop app.
    origin TEXT CHECK (origin IS NULL OR length(origin) BETWEEN 1 AND 256),
    -- A phone's device on the tunnel: its P-256 public key, the uncompressed SEC1 point, whose
    -- signature proves it on each connection. Null for a credential's device.
    public_key BLOB CHECK(public_key IS NULL OR length(public_key) = 65),
    -- A proved tunnel sign-in: the slot, its confirmed binding epoch and the pairing runner.
    key_slot TEXT CHECK(key_slot IS NULL OR (length(key_slot) = 26 AND key_slot NOT GLOB '*[^a-z2-7]*')),
    key_epoch TEXT CHECK(key_epoch IS NULL OR (length(key_epoch) = 22 AND key_epoch NOT GLOB '*[^A-Za-z0-9_-]*')),
    paired_by TEXT CHECK(paired_by IS NULL OR length(paired_by) = 36),
    -- A local departure cleanup, distinct from a real sign-out that can be exported.
    key_local_only INTEGER NOT NULL DEFAULT 0 CHECK(key_local_only IN (0, 1)),
    -- One kind or the other.
    CHECK ((secret_hash IS NULL) <> (public_key IS NULL))
  ) STRICT;
CREATE UNIQUE INDEX devices_via ON devices(via_runner, via_device);
CREATE TABLE tunnel (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    slot_key BLOB NOT NULL CHECK(length(slot_key) = 32),
    host_key BLOB NOT NULL CHECK(length(host_key) = 32),
    relay TEXT CHECK(relay IS NULL OR length(relay) BETWEEN 1 AND 2048),
    secret TEXT CHECK(secret IS NULL OR length(secret) BETWEEN 1 AND 512),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    rebinding INTEGER NOT NULL DEFAULT 0 CHECK (rebinding IN (0, 1)),
    rebind_from TEXT CHECK(rebind_from IS NULL OR length(rebind_from) = 26),
    created_at REAL NOT NULL,
    -- The relay's address that its secret was set for, the only one it's sent to; null with no
    -- secret.
    secret_relay TEXT CHECK(secret_relay IS NULL OR length(secret_relay) BETWEEN 1 AND 2048),
    born INTEGER CHECK(born IS NULL OR born BETWEEN 0 AND 8640000000000000),
    founder TEXT CHECK(founder IS NULL OR length(founder) = 36),
    roster_version TEXT CHECK(roster_version IS NULL OR (length(roster_version) = 22 AND roster_version NOT GLOB '*[^A-Za-z0-9_-]*')),
    origin TEXT CHECK(origin IS NULL OR length(origin) BETWEEN 1 AND 256),
    epoch TEXT CHECK(epoch IS NULL OR (length(epoch) = 22 AND epoch NOT GLOB '*[^A-Za-z0-9_-]*')),
    next_epoch TEXT CHECK(next_epoch IS NULL OR (length(next_epoch) = 22 AND next_epoch NOT GLOB '*[^A-Za-z0-9_-]*')),
    retired TEXT CHECK(retired IS NULL OR (length(retired) = 22 AND retired NOT GLOB '*[^A-Za-z0-9_-]*')),
    legacy_issuer TEXT CHECK(legacy_issuer IS NULL OR length(legacy_issuer) = 36),
    enabled_at INTEGER NOT NULL DEFAULT 0 CHECK(enabled_at BETWEEN 0 AND 8640000000000000),
    relay_at INTEGER NOT NULL DEFAULT 0 CHECK(relay_at BETWEEN 0 AND 8640000000000000),
    rotation_pending INTEGER NOT NULL DEFAULT 0 CHECK(rotation_pending IN (0, 1))
  ) STRICT;
CREATE TABLE device_sign_ins (
    id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),
    device_id TEXT NOT NULL CHECK(length(device_id) = 22),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
    at REAL NOT NULL,
    read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1))
  ) STRICT;
CREATE TABLE links (
    -- The other runner's identity id: what the link is to, whatever it calls itself.
    runner_id TEXT PRIMARY KEY CHECK(length(runner_id) = 36),
    -- Its own name, as it last said, and the short word it goes by here (machines.rename).
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
    word TEXT NOT NULL UNIQUE CHECK(length(word) BETWEEN 1 AND 64),
    -- When this runner dials it: where, and the credential it presents there, kept as given,
    -- as this runner must present it.
    url TEXT CHECK(length(url) BETWEEN 1 AND 2048),
    outbound TEXT CHECK(length(outbound) BETWEEN 1 AND 512),
    -- When it dials here: its credential's id and the hash of its secret, never the secret.
    key_id TEXT UNIQUE CHECK(length(key_id) = 22),
    secret_hash BLOB CHECK(length(secret_hash) = 32),
    created_at REAL NOT NULL,
    -- The roster it last told this runner, as JSON: kept while it can't be reached.
    roster TEXT,
    -- The devices revoked here whose revoke is yet to reach it, by id, as JSON.
    revokes TEXT,
    -- When the person removed it here, while it is yet to be told to forget the link too: such
    -- a link is no longer a machine, and goes by its runner id, which frees its word.
    removed_at REAL,
    -- Evidence for this credential only; existing credentials remain ineligible.
    secure_pair INTEGER NOT NULL DEFAULT 0 CHECK(secure_pair IN (0, 1)),
    CHECK ((url IS NULL) = (outbound IS NULL)),
    CHECK ((key_id IS NULL) = (secret_hash IS NULL)),
    -- One end dials, the other is dialled.
    CHECK ((url IS NULL) <> (key_id IS NULL))
  ) STRICT;
CREATE TABLE tunnel_members (
    member TEXT PRIMARY KEY CHECK(length(member) = 22 AND member NOT GLOB '*[^A-Za-z0-9_-]*'),
    runner_id TEXT NOT NULL UNIQUE CHECK(length(runner_id) = 36),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    host_key BLOB UNIQUE CHECK(host_key IS NULL OR length(host_key) = 32),
    revision INTEGER CHECK(revision IS NULL OR revision BETWEEN 1 AND 9007199254740991),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64)
  ) STRICT;
CREATE TABLE tunnel_edges (
    edge TEXT PRIMARY KEY CHECK(length(edge) = 22 AND edge NOT GLOB '*[^A-Za-z0-9_-]*'),
    a TEXT NOT NULL REFERENCES tunnel_members(member),
    b TEXT NOT NULL REFERENCES tunnel_members(member),
    CHECK(a <> b)
  ) STRICT;
CREATE TABLE tunnel_drops (
    member TEXT NOT NULL CHECK(length(member) = 22 AND member NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    runner_id TEXT NOT NULL CHECK(length(runner_id) = 36),
    host_key BLOB CHECK(host_key IS NULL OR length(host_key) = 32),
    notify_until INTEGER NOT NULL CHECK(notify_until BETWEEN 0 AND 8640000000000000),
    PRIMARY KEY(member, slot)
  ) STRICT;
CREATE TABLE tunnel_work (
    tx TEXT PRIMARY KEY CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    coordinator TEXT NOT NULL CHECK(length(coordinator) = 36),
    digest TEXT NOT NULL CHECK(length(digest) = 43 AND digest NOT GLOB '*[^A-Za-z0-9_-]*'),
    required_revision INTEGER NOT NULL CHECK(required_revision BETWEEN 1 AND 9007199254740991),
    phase TEXT NOT NULL CHECK(length(phase) BETWEEN 1 AND 32),
    graph TEXT NOT NULL CHECK(length(CAST(graph AS BLOB)) <= 196608 AND json_valid(graph) AND json_type(graph) = 'object'),
    decision TEXT CHECK(decision IS NULL OR (length(CAST(decision AS BLOB)) <= 196608 AND json_valid(decision) AND json_type(decision) = 'object')),
    pending TEXT NOT NULL CHECK(length(CAST(pending AS BLOB)) <= 196608 AND json_valid(pending) AND json_type(pending) = 'object')
  ) STRICT;
CREATE TABLE tunnel_lock (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    tx TEXT NOT NULL REFERENCES tunnel_work(tx),
    input_version TEXT NOT NULL CHECK(length(input_version) = 22 AND input_version NOT GLOB '*[^A-Za-z0-9_-]*')
  ) STRICT;
CREATE TABLE tunnel_pending (
    peer TEXT NOT NULL CHECK(length(peer) = 36),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    id TEXT NOT NULL CHECK(length(id) = 22 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
    kind TEXT NOT NULL CHECK(kind IN ('enrol', 'revoke')),
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 196608 AND json_valid(payload) AND json_type(payload) = 'object'),
    PRIMARY KEY(peer, slot, id)
  ) STRICT;
CREATE TRIGGER tunnel_pending_revoke BEFORE UPDATE ON tunnel_pending
    WHEN OLD.kind = 'revoke' AND NEW.kind <> 'revoke'
    BEGIN SELECT RAISE(ABORT, 'A pending revoke cannot become an enrolment'); END;
CREATE TABLE tunnel_revokes (
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    id TEXT NOT NULL CHECK(length(id) = 22 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 196608 AND json_valid(payload) AND json_type(payload) = 'object'),
    PRIMARY KEY(slot, id)
  ) STRICT;
CREATE TRIGGER tunnel_revokes_immutable BEFORE UPDATE ON tunnel_revokes
    BEGIN SELECT RAISE(ABORT, 'A real revoke is immutable'); END;
CREATE TABLE tunnel_acks (
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    origin TEXT NOT NULL CHECK(length(origin) BETWEEN 1 AND 256),
    epoch TEXT NOT NULL CHECK(length(epoch) = 22 AND epoch NOT GLOB '*[^A-Za-z0-9_-]*'),
    id TEXT NOT NULL CHECK(length(id) = 22 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
    member TEXT NOT NULL CHECK(length(member) = 22 AND member NOT GLOB '*[^A-Za-z0-9_-]*'),
    host_key BLOB NOT NULL CHECK(length(host_key) = 32),
    PRIMARY KEY(slot, origin, epoch, id, member, host_key)
  ) STRICT;
CREATE TABLE tunnel_retired (
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    epoch TEXT NOT NULL CHECK(length(epoch) = 22 AND epoch NOT GLOB '*[^A-Za-z0-9_-]*'),
    PRIMARY KEY(slot, epoch)
  ) STRICT;
CREATE TABLE tunnel_handoffs (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    by TEXT NOT NULL CHECK(length(by) = 36),
    phase TEXT NOT NULL CHECK(phase IN ('vote', 'final')),
    digest TEXT NOT NULL CHECK(length(digest) = 43 AND digest NOT GLOB '*[^A-Za-z0-9_-]*'),
    recipient TEXT NOT NULL CHECK(length(recipient) = 36),
    count INTEGER NOT NULL CHECK(count BETWEEN 0 AND 9007199254740991),
    hash TEXT NOT NULL CHECK(length(hash) = 43 AND hash NOT GLOB '*[^A-Za-z0-9_-]*'),
    -- Local journal position frozen with the vote, independent of delivery progress.
    revoke_cut INTEGER NOT NULL DEFAULT 0 CHECK(revoke_cut BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY(tx, slot, by, phase)
  ) STRICT;
CREATE TRIGGER tunnel_handoffs_immutable BEFORE UPDATE ON tunnel_handoffs
    BEGIN SELECT RAISE(ABORT, 'A handoff batch is immutable'); END;
CREATE TABLE tunnel_handoff_pages (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    by TEXT NOT NULL CHECK(length(by) = 36),
    phase TEXT NOT NULL CHECK(phase IN ('vote', 'final')),
    page_index INTEGER NOT NULL CHECK(page_index BETWEEN 0 AND 9007199254740991),
    digest TEXT NOT NULL CHECK(length(digest) = 43 AND digest NOT GLOB '*[^A-Za-z0-9_-]*'),
    count INTEGER NOT NULL CHECK(count BETWEEN 0 AND 9007199254740991),
    hash TEXT NOT NULL CHECK(length(hash) = 43 AND hash NOT GLOB '*[^A-Za-z0-9_-]*'),
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 196608 AND json_valid(payload) AND json_type(payload) = 'array' AND json_array_length(payload) <= 64),
    PRIMARY KEY(tx, slot, by, phase, page_index),
    CHECK((count = 0 AND page_index = 0 AND json_array_length(payload) = 0) OR
      (count > 0 AND json_array_length(payload) BETWEEN 1 AND 64 AND page_index + json_array_length(payload) <= count)),
    FOREIGN KEY(tx, slot, by, phase) REFERENCES tunnel_handoffs(tx, slot, by, phase)
  ) STRICT;
CREATE TRIGGER tunnel_handoff_pages_immutable BEFORE UPDATE ON tunnel_handoff_pages
    BEGIN SELECT RAISE(ABORT, 'A handoff page is immutable'); END;
CREATE TABLE tunnel_handoff_receipts (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    voter TEXT NOT NULL CHECK(length(voter) = 36),
    recipient TEXT NOT NULL CHECK(length(recipient) = 36),
    phase TEXT NOT NULL CHECK(phase IN ('vote', 'final')),
    count INTEGER NOT NULL CHECK(count BETWEEN 0 AND 9007199254740991),
    hash TEXT NOT NULL CHECK(length(hash) = 43 AND hash NOT GLOB '*[^A-Za-z0-9_-]*'),
    digest TEXT NOT NULL CHECK(length(digest) = 43 AND digest NOT GLOB '*[^A-Za-z0-9_-]*'),
    PRIMARY KEY(tx, slot, voter, recipient, phase)
  ) STRICT;
CREATE TRIGGER tunnel_handoff_receipts_immutable BEFORE UPDATE ON tunnel_handoff_receipts
    BEGIN SELECT RAISE(ABORT, 'A handoff receipt is immutable'); END;
CREATE TABLE tunnel_handoff_applied (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    by TEXT NOT NULL CHECK(length(by) = 36),
    phase TEXT NOT NULL CHECK(phase IN ('vote', 'final')),
    PRIMARY KEY(tx, slot, by, phase),
    FOREIGN KEY(tx, slot, by, phase) REFERENCES tunnel_handoffs(tx, slot, by, phase)
  ) STRICT;
CREATE TABLE tunnel_routes (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    edge TEXT NOT NULL CHECK(length(edge) = 22 AND edge NOT GLOB '*[^A-Za-z0-9_-]*'),
    peer TEXT NOT NULL CHECK(length(peer) = 36),
    slot TEXT NOT NULL CHECK(length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*'),
    member TEXT NOT NULL CHECK(length(member) = 22 AND member NOT GLOB '*[^A-Za-z0-9_-]*'),
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 196608 AND json_valid(payload) AND json_type(payload) = 'object'),
    PRIMARY KEY(tx, edge, slot, member)
  ) STRICT;
CREATE TABLE tunnel_route_receipts (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    edge TEXT NOT NULL CHECK(length(edge) = 22 AND edge NOT GLOB '*[^A-Za-z0-9_-]*'),
    by TEXT NOT NULL CHECK(length(by) = 36),
    phase TEXT NOT NULL CHECK(phase IN ('receipt', 'release')),
    digest TEXT NOT NULL CHECK(length(digest) = 43 AND digest NOT GLOB '*[^A-Za-z0-9_-]*'),
    PRIMARY KEY(tx, edge, by, phase)
  ) STRICT;
CREATE TRIGGER tunnel_route_receipts_immutable BEFORE UPDATE ON tunnel_route_receipts
    BEGIN SELECT RAISE(ABORT, 'A route receipt is immutable'); END;
CREATE TABLE tunnel_candidates (
    tx TEXT PRIMARY KEY CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    member TEXT NOT NULL CHECK(length(member) = 22 AND member NOT GLOB '*[^A-Za-z0-9_-]*'),
    slot TEXT CHECK(slot IS NULL OR (length(slot) = 26 AND slot NOT GLOB '*[^a-z2-7]*')),
    slot_key BLOB CHECK(slot_key IS NULL OR length(slot_key) = 32),
    host_key BLOB NOT NULL CHECK(length(host_key) = 32),
    payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) <= 196608 AND json_valid(payload) AND json_type(payload) = 'object')
  ) STRICT;
CREATE TABLE tunnel_snapshots (
    tx TEXT NOT NULL CHECK(length(tx) = 22 AND tx NOT GLOB '*[^A-Za-z0-9_-]*'),
    hash TEXT NOT NULL CHECK(length(hash) = 43 AND hash NOT GLOB '*[^A-Za-z0-9_-]*'),
    roster TEXT NOT NULL CHECK(length(CAST(roster AS BLOB)) <= 196608 AND json_valid(roster) AND json_type(roster) = 'object'),
    drops TEXT NOT NULL CHECK(length(CAST(drops AS BLOB)) <= 196608 AND json_valid(drops) AND json_type(drops) = 'array'),
    PRIMARY KEY(tx, hash)
  ) STRICT;
CREATE TABLE tunnel_current (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    roster TEXT NOT NULL CHECK(length(CAST(roster AS BLOB)) <= 196608 AND json_valid(roster) AND json_type(roster) = 'object')
  ) STRICT;
