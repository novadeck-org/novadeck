import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { realpath, stat } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import {
  isAgentName,
  newer,
  unsafeInLine,
  type AgentName,
  type ApprovalAction,
  type Project,
  type SessionPatch,
  type WorkspaceSession,
} from "@novadeck/protocol"
import { z } from "zod"

import type { ItemRecord, ItemRecords, Placed, WindowRecord } from "../companions/records.js"
import { DeviceRecords } from "../devices/records.js"
import { DomainError } from "../errors.js"
import { LinkRecords } from "../links/records.js"
import { logs } from "../log.js"
import type { InboxRecords, StoredEntry } from "../messaging/inbox.js"
import {
  novadeckSender,
  personSender,
  type Handed,
  type Message,
  type Thread,
  type ThreadLink,
} from "../messaging/messages.js"
import type { MessageRecords } from "../messaging/records.js"
import { storedReport, type LoggedReport, type LogWrite } from "../messaging/report-log.js"
import type { KeptApproval, KeptCall } from "../terminals/approvals.js"
import {
  claimable,
  handleCooldown,
  handleOrder,
  nextHandle,
  type PooledHandle,
} from "../terminals/handles.js"
import type {
  HandleOptions,
  ListedTerminal,
  SavedTerminal,
  TerminalIdentity,
  TerminalRecords,
  TerminalToSave,
} from "../terminals/saved-terminals.js"
import { sealedShape } from "../terminals/sealing.js"
import type { Naming } from "../terminals/titles.js"
import type { Work } from "../terminals/work.js"
import { TunnelRecords } from "../tunnel/records.js"
import type { WorktreeRecord, WorktreeRecords } from "../worktrees/records.js"
import type { ClosedRecord, ClosedRecords, ListedClosed } from "./closed.js"
import { patched } from "./patch.js"
import { type Queries, queries } from "./queries.js"
import { Settings } from "./settings.js"

const log = logs.for("store")

/** How many projects the person can pin; the switcher's pins bar holds as many. */
const pinLimit = 9

type ProjectRow = Omit<Project, "pinned"> & { readonly pinned: number }

const projectOf = ({ pinned, ...project }: ProjectRow): Project => ({
  ...project,
  pinned: pinned === 1,
})

// Raise it for any change to a table's columns or constraints, and for a new table, with a
// step in `migrations` that carries a database of the version before to it: a person's
// workspace is carried forward, never set aside.
// 7: the tables say what they hold: a row belongs to its parent by a foreign key, the
// person's and Novadeck's messages say so in `from_kind`, and a session's visit is its own
// column; see the step from 6.
// 8: a project keeps where the person put it in the switcher (`rank`) and whether they
// pinned it; `position` stays the order it was added in.
// 9: a terminal keeps where the person interrupted turns its agents' transcripts don't
// record (`interruptions`), which only the runner's memory held until then.
// 10: a terminal keeps the title its own agent gave (`own_title`), the lowest layer of its
// naming above the default.
// 11: a closed terminal is kept in History (`closed_terminals`), and a terminal
// remembers whether anything was ever run in it (`ran`).
// 12: a session keeps where the person put it among its project's (`rank`); `position`
// stays the order it was created in.
// 13: what agents reported and how their turns ended has a log of its own (`report_log`),
// apart from the Inbox's entries, filled from them in the step from 12.
// 14: the worktrees agents work in have an ownership table of their own (`worktrees`).
// 15: a terminal's opener and lead are named by terminal id (`opener_terminal`,
// `lead_terminal`), not by handle, with the opener's handle kept for display
// (`opener_handle`).
// 16: handles are unique in a project, not a session, and come back an hour after their
// terminal is gone: `project_handles` replaces `session_handles`, and a terminal keeps
// where its handle comes in the order they were given (`handle_seq`) and when it was
// given (`handle_given_at`).
// 17: an item may be a terminal's background shells (`kind` takes 'shells').
// 18: a changes item may be a compare of two refs an agent named (`compare_base`,
// `compare_head`).
// 19: an item may be a video or a recording (`kind` takes 'video' and 'audio').
// 20: an item may be a PDF (`kind` takes 'pdf').
// 21: an item may be a folder (`kind` takes 'folder').
// 22: an item may be a 3D model (`kind` takes 'model').
// 23: a session keeps a revision, raised by every write, so clients that share it can tell a
//     newer state from what they hold.
// 24: devices, each with its own credential to reach a standalone runner by (`devices`).
// 25: agents message across projects: a thread keeps both its terminals' projects
// (`first_project`, `second_project`), and a message the project words of its address
// (`from_project_word`, `to_project_word`).
// 26: runners link to each other: each link keeps the other runner by its id, its name and
// word, and how the two reach each other (`links`).
// 27: agents message agents on linked runners: a link keeps the roster it last heard
// (`links.roster`), a message a remote party's runner and where it stands there
// (`from_runner`, `to_runner`, `accepted_at`, `remote_state`, `remote_gone`), and a thread the
// id it shares with that runner, its far end and the person's release or stop yet to reach it
// (`link_thread`, `peer_runner`, `peer_project`, `peer_project_word`, `pending`).
// 28: a frontend follows linked runners as a device of each: a device minted at a linked
// runner's asking keeps that runner and the frontend it named (`via_runner`, `via_device`), a
// link the device revokes yet to reach it (`links.revokes`); the person's preferences have a
// table of their own, each stamped when it was set and a forgotten one kept as null
// (`preferences`), and a setting keeps its stamp (`settings.at`), so the newest wins across
// runners.
// 29: a machine removed here is kept until it is told to forget the link too
// (`links.removed_at`), so the two can link again.
// 30: a device a web page signed in as keeps that page's origin (`devices.origin`), the only
// one it is admitted from; and the sign-ins to tell the person of (`device_sign_ins`).
// 31: a device is a credential's hash or a phone's key (`devices.public_key`, proved over the
// tunnel only), one kind or the other.
// 32: the tunnel keeps its host keys and relay (`tunnel`).
// 33: the tunnel keeps the relay its secret was set for (`tunnel.secret_relay`), so a secret
// never goes to another.
// 34: secure link pairing evidence, tunnel membership and durable change records, and each
// phone sign-in's slot, epoch and pairing runner. Old keys keep their unknown provenance.
// 35: durable device delivery, immutable revocation handoffs and their receipts, retained
// routes and local candidates. Local departure cleanup never becomes an exportable revoke.
// 36: agents' requests that wait on the person's approval are kept (`approvals`), so they
// outlive a restart.
const schemaVersion = 36
const schema = `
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
  -- Every terminal, until it is closed, and what restores it after its shell is gone:
  -- kept as it changes, so a runner that is killed still leaves it behind.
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
  -- Every handle a project has given, to terminals since closed too. A terminal (a row here
  -- or a record in the runner) holds its handle; once none does, the handle rests a cooldown
  -- from freed_at, then the project may give it again, the one freed longest ago first.
  -- freed_by is the terminal that went, or took the handle, which may take it back sooner.
  -- freed_at is null until one goes: the cooldown then runs from taken_at, when the handle was
  -- last given or taken back, which holds the handle of a create that has not ended, or
  -- failed. given_seq orders the gives; given_at is when the terminal now holding the handle
  -- was given it, which a terminal taking back its own (a restore) keeps.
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
  -- The person's preferences (preferences.*), each as the UI wrote it, stamped when it was set
  -- on the hybrid clock; a forgotten one is kept as a null value with its stamp, so another
  -- runner's older value doesn't bring it back.
  CREATE TABLE preferences (
    key TEXT PRIMARY KEY,
    value TEXT,
    at REAL NOT NULL
  ) STRICT;
  -- Agent messaging (dev-docs/agent-messaging.md).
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
  -- What agents put in the person's Inbox. An entry outlives its terminal, so that has no
  -- foreign key.
  CREATE TABLE inbox_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    terminal_id TEXT NOT NULL,
    at REAL NOT NULL,
    record TEXT NOT NULL
  ) STRICT;
  CREATE INDEX inbox_entries_project ON inbox_entries(project_id);
  -- What agents reported and asked, and how their turns ended, apart from the Inbox: the
  -- Inbox's entries go when the person has read them and a day has passed, while this stays
  -- as long as the agent session can be resumed. By agent session, so a terminal restored
  -- from History reads what its session did before; the terminal is only where a row was
  -- made, and a row outlives it, so that has no foreign key. The body is last, so listing
  -- the others never walks its overflow pages.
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
  -- The git worktrees agents work in, which Novadeck made or was told of, and who owns each.
  -- path is the worktree's top folder, common_dir its repository's git common dir and
  -- base the commit it started from. The owner is a terminal, live or closed but still in
  -- History, so terminal_id has no foreign key; it is null once orphaned. adopted is 1
  -- for a worktree some other tool made, and branch_made 1 when Novadeck created its branch
  -- (only such a branch is ever deleted).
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
  -- What agents show and the person attaches beside a terminal: pointers, never copies.
  -- Each item is held by one terminal's bar or one window, and goes with it.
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
  -- Every terminal closed in the last 7 days, with what restores it. A row outlives its
  -- session, so that has no foreign key; the project's removal takes its rows.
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
  -- Each device given its own credential to reach the runner by (devices/records.ts): only
  -- a hash of its secret, never the secret. A revoked device keeps its row, so the next time
  -- it proves its credential it is told it was revoked, rather than that it is unknown.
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
  -- The tunnel (tunnel/): one row once it was first turned on. Its slot key (an Ed25519 seed,
  -- which names the slot) and host key (an X25519 private key, what a phone's channel checks),
  -- made again by "Forget every phone"; the relay it uses (null for Novadeck's), whether it is
  -- on, and an owner-mode relay's admission secret. A relay that serves one computer at a time
  -- is moved to this one by a rebind (rebinding), kept until the relay admits it: from the slot
  -- in rebind_from (this computer's earlier one, after a Forget), or, where that is null, from
  -- whichever the relay says it serves.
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
  -- The phones and browsers signed in here, to tell the person of once (devices.signIns):
  -- the newest only, as many as maxDeviceSignIns; read once a frontend marks it so or its device
  -- is signed out.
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
  -- Committed membership and exclusions; a disconnected member keeps its place.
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
  -- Exact proposals, votes, decisions, fences and routed acknowledgements survive restart.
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
  -- One unresolved input version and lock holder for this runner's local pool.
  CREATE TABLE tunnel_lock (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    tx TEXT NOT NULL REFERENCES tunnel_work(tx),
    input_version TEXT NOT NULL CHECK(length(input_version) = 22 AND input_version NOT GLOB '*[^A-Za-z0-9_-]*')
  ) STRICT;
  -- Mutable per-peer delivery, separate from the immutable vote and final batches.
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
  -- Only real revocations enter this journal. Local departure cleanup stays on devices.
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
  -- Whole-batch identity and recipient; its records are frozen in separately bounded pages.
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
  -- Retained credentials and routing evidence outlive ordinary machine membership.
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
  -- Private candidates never enter a roster or a link response. Payload keeps staged slot state.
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
  -- Agents' requests that wait on the person's approval (terminals/approvals.ts), kept so they
  -- outlive a restart: the request as its client was last sent it, from the terminal
  -- from_terminal, and the agent's tool call that asked (call: its type and arguments), which
  -- the runner makes again once that terminal is back. A row goes once the request is answered
  -- or taken back, and at start where its terminal closed for good.
  CREATE TABLE approvals (
    request_id TEXT PRIMARY KEY,
    from_terminal TEXT NOT NULL,
    terminal_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(length(CAST(action AS BLOB)) <= 1048576 AND json_valid(action) AND json_type(action) = 'object'),
    why TEXT,
    stage TEXT NOT NULL CHECK(stage IN ('ask', 'confirm')),
    at REAL NOT NULL,
    call TEXT NOT NULL CHECK(length(CAST(call AS BLOB)) <= 1048576 AND json_valid(call) AND json_type(call) = 'object')
  ) STRICT;

`
/**
 * A step that carries a database forward: the SQL that version's tables needed, or, where
 * the SQL alone can't see that it worked, a function of the database in its transaction
 * (it throws `EarlierWorkspaceError` for a database it can't carry).
 */
type Step = string | ((database: DatabaseSync, path: string) => void)

/** Whether a SQLite error is a constraint the table refused (SQLITE_CONSTRAINT, 19). */
export const refusedByTable = (error: unknown): boolean =>
  error instanceof Error && "errcode" in error && (Number(error.errcode) & 0xff) === 19

/**
 * The steps that carry a database forward, by the version each starts from, each to the
 * next. A step is the SQL that version's tables needed, written out as it was then, never
 * taken from `schema`, which later versions change again; `schemas/` keeps each version's
 * tables, for its step's test. A database older than the first step is older than this
 * build carries, and is set aside. A step that renames a table others reference drops it
 * only once those others are gone: renaming points their references at the old one, and
 * dropping it first deletes their rows through ON DELETE CASCADE.
 */
const migrations: Readonly<Record<number, Step>> = {
  // The log is filled from the Inbox's entries, by the rules the Inbox reads them with at
  // start (`storedReport`): one it would drop, as of an agent this build doesn't know or
  // content that no longer parses, is not logged, and one that can't be read is skipped,
  // never a reason to set the workspace aside. Each keeps its id and its project's, which
  // the entry's own row names. What the Inbox already let go is lost to the log too.
  12: (database) => {
    database.exec(`
      CREATE TABLE report_log (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        terminal_id TEXT NOT NULL,
        agent TEXT NOT NULL,
        agent_session TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('done', 'tell', 'ask', 'turn')),
        at REAL NOT NULL,
        from_at REAL,
        subject TEXT,
        outcome TEXT CHECK (outcome IN ('completed', 'failed')),
        text TEXT,
        pr TEXT,
        body TEXT
      ) STRICT;
      CREATE INDEX report_log_session ON report_log(agent, agent_session, at);
      CREATE INDEX report_log_project ON report_log(project_id);
    `)
    const insert = database.prepare(`
      INSERT OR IGNORE INTO report_log (id, project_id, terminal_id, agent, agent_session, kind,
        at, from_at, subject, outcome, text, pr, body)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const entries = database
      .prepare("SELECT id, project_id, record FROM inbox_entries ORDER BY at")
      .all() as { id: string; project_id: string; record: string }[]
    for (const entry of entries) {
      let record: unknown
      try {
        record = JSON.parse(entry.record)
      } catch {
        // A record that isn't JSON: the Inbox drops it too.
        continue
      }
      const found = storedReport(record, isAgentName)
      if (!found) continue
      const { row } = found
      try {
        insert.run(
          entry.id,
          entry.project_id,
          row.terminalId,
          row.agent,
          row.sessionId,
          row.kind,
          row.at,
          row.from,
          row.subject,
          row.outcome,
          row.text,
          row.pr,
          found.body,
        )
      } catch (error) {
        // Only a value the table refuses is skipped. A full disk, an I/O error or no
        // memory may have ended the transaction, and the step must not go on without it.
        if (!refusedByTable(error)) throw error
      }
    }
  },
  // The order the person saw until now: the session visited last first, those never
  // visited after them in the order they were created.
  11: `
    ALTER TABLE sessions ADD COLUMN rank INTEGER;
    UPDATE sessions SET rank = (
      SELECT ordered.place FROM (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY project_id ORDER BY visited_at IS NULL, visited_at DESC, position
        ) - 1 AS place FROM sessions
      ) AS ordered WHERE ordered.id = sessions.id
    );
  `,
  // Nothing was ever kept after a close, and every open terminal counts as having run.
  10: `
    ALTER TABLE terminals ADD COLUMN ran INTEGER NOT NULL DEFAULT 1 CHECK (ran IN (0, 1));
    CREATE TABLE closed_terminals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      agent TEXT,
      cwd TEXT NOT NULL,
      agent_reports TEXT NOT NULL,
      person_title TEXT,
      opener_title TEXT,
      murmur_title TEXT,
      own_title TEXT,
      summary TEXT,
      command TEXT,
      last_program TEXT,
      interruptions TEXT,
      closed_at REAL NOT NULL,
      closed_by TEXT,
      transcript TEXT
    ) STRICT;
    CREATE INDEX closed_terminals_project ON closed_terminals(project_id, closed_at);
  `,
  // Agents had no title of their own to give: no terminal has one.
  9: `
    ALTER TABLE terminals ADD COLUMN own_title TEXT;
  `,
  // Interruptions were kept in the runner's memory alone: no terminal has any.
  8: `
    ALTER TABLE terminals ADD COLUMN interruptions TEXT;
  `,
  // The switcher's arrangement, which the person's browser kept until now: nobody has one.
  7: `
    ALTER TABLE projects ADD COLUMN rank INTEGER;
    ALTER TABLE projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
  `,
  // Every table but the settings is made again, with foreign keys and the new names. The old
  // ones are renamed, with their indexes dropped (an index keeps its name through a rename),
  // and their rows copied by column name, parents before children, rowids kept, as they
  // order the rows. Foreign keys stay enforced throughout (a pragma can't change in a
  // transaction), so a row whose parent is gone, which version 6, with no foreign keys but
  // the items', may hold, is left behind: the runner could never show it, and copying it
  // would set the workspace aside. A window whose only item was left behind goes too, or it
  // would hold the session's one project window for good. The old tables are dropped
  // children first, so no ON DELETE CASCADE has a row to delete.
  //
  // The person's and Novadeck's messages were rows from the terminals "you" and "novadeck"
  // in threads with no row; they say who sent them instead. A person's keeps only where its
  // response names the Inbox entry it answers. Of a session's saved state, the visit and
  // rank the UI kept in it become `visited_at` (a time and its tie-break as a fraction of a
  // millisecond) where its state is a version 1 as the UI wrote it, and the state is
  // rewritten as a version 2 without them; any other state stays as it is, and the session
  // is not visited. In a SELECT list SQLite doesn't stop at a false term of an AND, and
  // json_extract throws on text that isn't JSON, so each test nests under json_valid. An
  // opener's title stays where the terminal that gave it is the one that opened this.
  6: (database, path) => {
    database.exec(`
      ALTER TABLE companion_items RENAME TO companion_items_6;
      ALTER TABLE companion_windows RENAME TO companion_windows_6;
      ALTER TABLE inbox RENAME TO inbox_6;
      ALTER TABLE messages RENAME TO messages_6;
      ALTER TABLE message_threads RENAME TO message_threads_6;
      ALTER TABLE session_handles RENAME TO session_handles_6;
      ALTER TABLE terminals RENAME TO terminals_6;
      ALTER TABLE sessions RENAME TO sessions_6;
      ALTER TABLE projects RENAME TO projects_6;
      DROP INDEX IF EXISTS sessions_project;
      DROP INDEX IF EXISTS companion_items_bar;
      DROP INDEX IF EXISTS companion_items_session;
      DROP INDEX IF EXISTS companion_windows_project;
      CREATE TABLE projects (
        position INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
        cwd TEXT NOT NULL CHECK(length(cwd) > 0)
      ) STRICT;
      CREATE TABLE sessions (
        position INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
        -- Opaque client state, such as a UI layout; null until the first save.
        client_state TEXT,
        -- When the person last visited it, in epoch milliseconds; null until they first do.
        visited_at REAL
      ) STRICT;
      CREATE INDEX sessions_project ON sessions(project_id);
      -- Every terminal, until it is closed, and what restores it after its shell is gone:
      -- kept as it changes, so a runner that is killed still leaves it behind.
      CREATE TABLE terminals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        -- Its handle in its session, a word such as moth, given once (see session_handles).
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
        -- The title the agent that opened it asked for; its handle is opened_by.
        opener_title TEXT,
        -- The title murmur last wrote for it.
        murmur_title TEXT,
        -- What its own agent said it works on, through summarize.
        summary TEXT,
        -- The handle of the terminal whose agent opened it; null otherwise.
        opened_by TEXT,
        -- The handle of its lead: the terminal whose agent opened it with a brief for the agent
        -- there, until that agent exits; null otherwise.
        led_by TEXT,
        -- The command it was opened to run at its first prompt.
        command TEXT,
        -- The program in its foreground when its shell was last seen.
        last_program TEXT,
        -- What its root agent session worked on, for agents messaging each other, as JSON.
        work TEXT,
        UNIQUE (session_id, handle),
        -- What an item's foreign key names; a save may move a terminal to another session, and
        -- its items go with it.
        UNIQUE (id, session_id)
      ) STRICT;
      -- Every handle a session ever gave its terminals, closed ones' too, so none is given twice.
      CREATE TABLE session_handles (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        handle TEXT NOT NULL,
        PRIMARY KEY (session_id, handle)
      ) STRICT;
      -- Agent messaging (dev-docs/agent-messaging.md).
      CREATE TABLE message_threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        -- Its two terminals, in the order its first message went.
        first_terminal TEXT NOT NULL,
        second_terminal TEXT NOT NULL,
        hops INTEGER NOT NULL,
        -- The hop from which its messages are held for the person, null when none is; held_for
        -- says why ('loop').
        held_from INTEGER,
        held_for TEXT CHECK (held_for IN ('loop')),
        last_at REAL NOT NULL,
        -- When the person stopped it; null if they have not, or released it since.
        stopped_at REAL,
        UNIQUE (id, project_id)
      ) STRICT;
      CREATE INDEX message_threads_project ON message_threads(project_id);
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        -- The thread between two agents it belongs to; null for the person's and Novadeck's.
        thread_id TEXT,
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
        FOREIGN KEY (thread_id, project_id) REFERENCES message_threads(id, project_id)
          ON DELETE CASCADE,
        CHECK (from_kind <> 'person' OR json_type(response, '$.askId') IS 'text'),
        CHECK ((from_kind = 'agent') = (from_terminal IS NOT NULL)),
        CHECK ((from_kind = 'agent') = (from_handle IS NOT NULL)),
        CHECK ((from_kind = 'agent') = (thread_id IS NOT NULL))
      ) STRICT;
      CREATE INDEX messages_thread ON messages(thread_id);
      CREATE INDEX messages_project ON messages(project_id);
      -- What agents put in the person's Inbox. An entry outlives its terminal, so that has no
      -- foreign key.
      CREATE TABLE inbox_entries (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        terminal_id TEXT NOT NULL,
        at REAL NOT NULL,
        record TEXT NOT NULL
      ) STRICT;
      CREATE INDEX inbox_entries_project ON inbox_entries(project_id);
      -- What agents show and the person attaches beside a terminal: pointers, never copies.
      -- Each item is held by one terminal's bar or one window, and goes with it.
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
        kind TEXT NOT NULL CHECK (kind IN ('image', 'file', 'page', 'plan', 'changes')),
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
      INSERT INTO projects (position, id, name, cwd)
      SELECT position, id, name, cwd FROM projects_6;
      INSERT INTO sessions (position, id, project_id, name, client_state, visited_at)
      SELECT position, id, project_id, name,
        CASE WHEN json_valid(state) THEN
          CASE WHEN json_extract(state, '$.version') = 1
            AND json_type(state, '$.visitedAt') IN ('integer', 'real')
            AND json_type(state, '$.rank') = 'integer'
          THEN json_set(json_remove(state, '$.visitedAt', '$.rank'), '$.version', 2)
          ELSE state END
        ELSE state END,
        CASE WHEN json_valid(state) THEN
          CASE WHEN json_extract(state, '$.version') = 1
            AND json_type(state, '$.visitedAt') IN ('integer', 'real')
            AND json_type(state, '$.rank') = 'integer'
          THEN json_extract(state, '$.visitedAt') + json_extract(state, '$.rank') / 1000.0
          END
        END
      FROM sessions_6
      WHERE project_id IN (SELECT id FROM projects);
      INSERT INTO terminals (rowid, id, session_id, handle, cwd, agent_reports, prompted_at,
        transcript, saved_at, person_title, opener_title, murmur_title, summary, opened_by,
        led_by, command, last_program, work)
      SELECT rowid, id, session_id, handle, cwd, agents, prompted_at, transcript, updated_at,
        person_title,
        CASE WHEN opened_by IS NOT NULL AND agent_titled_by IS opened_by THEN agent_title END,
        murmur_title, summary, opened_by, led_by, command, last_program, work
      FROM terminals_6
      WHERE session_id IN (SELECT id FROM sessions);
      INSERT INTO session_handles (rowid, session_id, handle)
      SELECT rowid, session_id, handle FROM session_handles_6
      WHERE session_id IN (SELECT id FROM sessions);
      INSERT INTO message_threads (rowid, id, project_id, first_terminal, second_terminal, hops,
        held_from, held_for, last_at, stopped_at)
      SELECT rowid, id, project_id, first_terminal, second_terminal, hops, held_from, held_for,
        last_at, stopped_at
      FROM message_threads_6
      WHERE project_id IN (SELECT id FROM projects);
      INSERT INTO messages (rowid, id, project_id, thread_id, hop, from_kind, from_terminal,
        from_handle, from_agent, from_agent_session, to_terminal, to_handle, to_agent,
        to_agent_session, text, sent_at, state, delivered_at, notified, stopped, from_lead,
        to_lead, response)
      SELECT rowid, id, project_id,
        CASE WHEN from_terminal IN ('you', 'novadeck') THEN NULL ELSE thread_id END,
        hop,
        CASE from_terminal WHEN 'you' THEN 'person' WHEN 'novadeck' THEN 'novadeck'
          ELSE 'agent' END,
        CASE WHEN from_terminal IN ('you', 'novadeck') THEN NULL ELSE from_terminal END,
        CASE WHEN from_terminal IN ('you', 'novadeck') THEN NULL ELSE from_handle END,
        CASE WHEN from_terminal IN ('you', 'novadeck') THEN NULL ELSE from_agent END,
        CASE WHEN from_terminal IN ('you', 'novadeck') THEN NULL ELSE from_session END,
        to_terminal, to_handle, to_agent, to_session, text, sent_at, state, delivered_at,
        notified, stopped, from_lead, to_lead, response
      FROM messages_6 m
      WHERE project_id IN (SELECT id FROM projects)
        AND CASE
          WHEN from_terminal = 'novadeck' THEN 1
          WHEN from_terminal = 'you' THEN
            CASE WHEN json_valid(response) THEN json_type(response, '$.askId') = 'text' END
          ELSE EXISTS (
            SELECT 1 FROM message_threads t WHERE t.id = m.thread_id AND t.project_id = m.project_id
          )
        END;
      INSERT INTO inbox_entries (rowid, id, project_id, terminal_id, at, record)
      SELECT rowid, id, project_id, terminal_id, at, record FROM inbox_6
      WHERE project_id IN (SELECT id FROM projects);
      INSERT INTO companion_windows (rowid, id, session_id, home, person_title, created_at)
      SELECT rowid, id, session_id, home, person_title, created_at FROM companion_windows_6
      WHERE session_id IN (SELECT id FROM sessions);
      INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key,
        kind, path, url, lines_from, lines_to, plan_agent, plan_agent_session, plan_actor,
        plan_format, name, detail, secret, shown_by, from_terminal, from_handle, version,
        open_asked, shown_at, observed_at)
      SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url,
        lines_from, lines_to, plan_agent, plan_session, plan_actor, plan_format, name, detail,
        held, shown_by, from_terminal, from_handle, version, asked, shown_at, observed_at
      FROM companion_items_6 i
      WHERE session_id IN (SELECT id FROM sessions)
        AND (terminal_id IS NULL OR EXISTS (
          SELECT 1 FROM terminals t WHERE t.id = i.terminal_id AND t.session_id = i.session_id
        ))
        AND (window_id IS NULL OR EXISTS (
          SELECT 1 FROM companion_windows w WHERE w.id = i.window_id AND w.session_id = i.session_id
        ));
      DELETE FROM companion_windows
      WHERE id NOT IN (SELECT window_id FROM companion_items WHERE window_id IS NOT NULL);
      DROP TABLE companion_items_6;
      DROP TABLE companion_windows_6;
      DROP TABLE inbox_6;
      DROP TABLE messages_6;
      DROP TABLE message_threads_6;
      DROP TABLE session_handles_6;
      DROP TABLE terminals_6;
      DROP TABLE sessions_6;
      DROP TABLE projects_6;
    `)
    // An `exec`'d pragma discards its rows, so it is asked for; any row left that
    // references what isn't there fails the step as one the workspace can't be carried by.
    const broken = database.prepare("PRAGMA foreign_key_check").all() as {
      table: string
      parent: string
    }[]
    if (broken.length > 0) {
      const [first] = broken
      throw new EarlierWorkspaceError(
        path,
        `${broken.length} rows reference a row that is gone, such as one in ${first!.table} of ${first!.parent}`,
      )
    }
  },
  // The worktrees agents work in get their ownership table; nothing is carried into it.
  13: `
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
  `,
  // A terminal names the terminal that opened it and the one that leads it by id, as a
  // handle can be given to a later terminal. A handle is unique within its session, so each
  // names exactly one terminal there. A lead or opener that has closed names none: null.
  // That an agent opened it stays as `opener_handle`, which its title's source names.
  14: `
    ALTER TABLE terminals ADD COLUMN opener_handle TEXT;
    UPDATE terminals SET
      opener_handle = opened_by,
      opened_by = (SELECT o.id FROM terminals o
        WHERE o.session_id = terminals.session_id AND o.handle = terminals.opened_by),
      led_by = (SELECT o.id FROM terminals o
        WHERE o.session_id = terminals.session_id AND o.handle = terminals.led_by);
    ALTER TABLE terminals RENAME COLUMN opened_by TO opener_terminal;
    ALTER TABLE terminals RENAME COLUMN led_by TO lead_terminal;
  `,
  // A project, not a session, gives a handle, and takes it back after its terminal is gone.
  // The terminals that exist hold their handles, even where two sessions of a project share
  // one: they are not renamed, and keep it until they close. A handle that a session gave
  // and no terminal of the project has is released: at the latest close of a terminal of the
  // project that had it (History's row, whose id is who may take it back sooner), or long ago
  // (0) where there is none, so it can be given again at once. A handle only History
  // remembers, as its session was deleted, is pooled that way too. Terminals keep the order they were listed in (the order their
  // sessions gave handles, then their rows), and their handle was given long ago (0), which
  // anything written since is later than.
  15: `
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
    ALTER TABLE terminals ADD COLUMN handle_seq INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE terminals ADD COLUMN handle_given_at REAL NOT NULL DEFAULT 0;
    UPDATE terminals SET handle_seq = (
      SELECT ordered.place FROM (
        SELECT t.id, ROW_NUMBER() OVER (ORDER BY h.rowid IS NULL, h.rowid, t.rowid) AS place
        FROM terminals t LEFT JOIN session_handles h USING (session_id, handle)
      ) AS ordered WHERE ordered.id = terminals.id
    );
    INSERT INTO project_handles (project_id, handle, given_seq, given_at, taken_at, freed_at,
      freed_by)
    SELECT given.project_id, given.handle,
      COALESCE(MIN(held.handle_seq), 0), 0, 0,
      CASE WHEN COUNT(held.id) > 0 THEN NULL ELSE COALESCE((
        SELECT MAX(c.closed_at) FROM closed_terminals c
        WHERE c.project_id = given.project_id AND c.handle = given.handle
      ), 0) END,
      CASE WHEN COUNT(held.id) > 0 THEN NULL ELSE (
        SELECT c.id FROM closed_terminals c
        WHERE c.project_id = given.project_id AND c.handle = given.handle
        ORDER BY c.closed_at DESC LIMIT 1
      ) END
    FROM (
      SELECT s.project_id, h.handle FROM session_handles h JOIN sessions s ON s.id = h.session_id
      UNION
      SELECT s.project_id, t.handle FROM terminals t JOIN sessions s ON s.id = t.session_id
      UNION
      SELECT c.project_id, c.handle FROM closed_terminals c
    ) AS given
    LEFT JOIN (
      SELECT s.project_id, t.handle, t.id, t.handle_seq
      FROM terminals t JOIN sessions s ON s.id = t.session_id
    ) AS held ON held.project_id = given.project_id AND held.handle = given.handle
    GROUP BY given.project_id, given.handle;
    DROP TABLE session_handles;
  `,
  // A table's CHECK can't change in place, so the items are rebuilt with the new kind and
  // copied by column name, rowids kept, as they order the rows. No table references them,
  // so renaming the old one points nothing at it.
  16: `
    ALTER TABLE companion_items RENAME TO companion_items_16;
    DROP INDEX IF EXISTS companion_items_bar;
    DROP INDEX IF EXISTS companion_items_session;
    CREATE TABLE companion_items (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      terminal_id TEXT,
      window_id TEXT UNIQUE,
      -- A file's resolved path, a page's pageKey, or a plan's slot, unique on one bar.
      pointer_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'file', 'page', 'plan', 'changes', 'shells')),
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
    INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at)
    SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at FROM companion_items_16;
    DROP TABLE companion_items_16;
  `,
  // A changes item may be a compare of two refs; every item there is is none.
  17: `
    ALTER TABLE companion_items ADD COLUMN compare_base TEXT;
    ALTER TABLE companion_items ADD COLUMN compare_head TEXT
      CHECK ((compare_base IS NULL) = (compare_head IS NULL));
  `,
  // An item may be a video or a recording, which the kind's CHECK must take: rebuilt as in
  // the step from 16. One shown before it is a file there, which its next show makes a video
  // or a recording.
  18: `
    ALTER TABLE companion_items RENAME TO companion_items_18;
    DROP INDEX IF EXISTS companion_items_bar;
    DROP INDEX IF EXISTS companion_items_session;
    CREATE TABLE companion_items (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      terminal_id TEXT,
      window_id TEXT UNIQUE,
      -- A file's resolved path, a page's pageKey, or a plan's slot, unique on one bar.
      pointer_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'file', 'page', 'plan', 'changes', 'shells')),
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
    INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head)
    SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head FROM companion_items_18;
    DROP TABLE companion_items_18;
  `,
  // An item may be a PDF, which the kind's CHECK must take: rebuilt as in the step from 18.
  // A PDF shown before it is a file there, which its next show makes a PDF.
  19: `
    ALTER TABLE companion_items RENAME TO companion_items_19;
    DROP INDEX IF EXISTS companion_items_bar;
    DROP INDEX IF EXISTS companion_items_session;
    CREATE TABLE companion_items (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      terminal_id TEXT,
      window_id TEXT UNIQUE,
      -- A file's resolved path, a page's pageKey, or a plan's slot, unique on one bar.
      pointer_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'pdf', 'file', 'page', 'plan', 'changes', 'shells')),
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
    INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head)
    SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head FROM companion_items_19;
    DROP TABLE companion_items_19;
  `,
  // An item may be a folder, which the kind's CHECK must take: rebuilt as in the step from 19.
  20: `
    ALTER TABLE companion_items RENAME TO companion_items_20;
    DROP INDEX IF EXISTS companion_items_bar;
    DROP INDEX IF EXISTS companion_items_session;
    CREATE TABLE companion_items (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      terminal_id TEXT,
      window_id TEXT UNIQUE,
      -- A file's resolved path, a page's pageKey, or a plan's slot, unique on one bar.
      pointer_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'pdf', 'file', 'folder', 'page', 'plan', 'changes', 'shells')),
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
    INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head)
    SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head FROM companion_items_20;
    DROP TABLE companion_items_20;
  `,
  // An item may be a 3D model, which the kind's CHECK must take: rebuilt as in the step from 19.
  // A model shown before it is a file there, which its next show makes a model.
  21: `
    ALTER TABLE companion_items RENAME TO companion_items_21;
    DROP INDEX IF EXISTS companion_items_bar;
    DROP INDEX IF EXISTS companion_items_session;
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
    INSERT INTO companion_items (rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head)
    SELECT rowid, id, session_id, terminal_id, window_id, pointer_key, kind, path, url, lines_from,
      lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name, detail, secret,
      shown_by, from_terminal, from_handle, version, open_asked, shown_at, observed_at,
      compare_base, compare_head FROM companion_items_21;
    DROP TABLE companion_items_21;
  `,
  // Each session's revision, for clients that share it: every one starts at 0.
  22: `ALTER TABLE sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;`,
  // Devices with credentials of their own: none yet.
  23: `
    CREATE TABLE devices (
      id TEXT PRIMARY KEY CHECK(length(id) = 22),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
      secret_hash BLOB NOT NULL CHECK(length(secret_hash) = 32),
      created_at REAL NOT NULL,
      last_seen_at REAL,
      -- Kept for credentials that expire, as pairing may give; none does yet.
      expires_at REAL,
      revoked_at REAL
    ) STRICT;
  `,
  // Threads keep both terminals' projects, and messages the project words of an address
  // across projects. Every thread kept so far is within one project, which becomes both of
  // its projects, and no message has project words. The two tables are made again, as a
  // message's foreign key to its thread changes; messages go first, as they reference
  // threads, and the old tables' indexes go with their names before the new ones take them.
  24: `
    ALTER TABLE messages RENAME TO messages_24;
    ALTER TABLE message_threads RENAME TO message_threads_24;
    DROP INDEX messages_thread;
    DROP INDEX messages_project;
    DROP INDEX message_threads_project;
    CREATE TABLE message_threads (
      id TEXT PRIMARY KEY,
      first_terminal TEXT NOT NULL,
      second_terminal TEXT NOT NULL,
      first_project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      second_project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      hops INTEGER NOT NULL,
      held_from INTEGER,
      held_for TEXT CHECK (held_for IN ('loop')),
      last_at REAL NOT NULL,
      stopped_at REAL
    ) STRICT;
    CREATE INDEX message_threads_first_project ON message_threads(first_project);
    CREATE INDEX message_threads_second_project ON message_threads(second_project);
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES message_threads(id) ON DELETE CASCADE,
      hop INTEGER NOT NULL,
      from_kind TEXT NOT NULL CHECK (from_kind IN ('agent', 'person', 'novadeck')),
      from_terminal TEXT,
      from_handle TEXT,
      from_agent TEXT,
      from_agent_session TEXT,
      to_terminal TEXT NOT NULL,
      to_handle TEXT NOT NULL,
      to_agent TEXT NOT NULL,
      to_agent_session TEXT,
      text TEXT NOT NULL,
      sent_at REAL NOT NULL,
      state TEXT NOT NULL,
      delivered_at REAL,
      notified INTEGER NOT NULL,
      stopped INTEGER NOT NULL,
      from_lead INTEGER NOT NULL,
      to_lead INTEGER NOT NULL,
      response TEXT,
      from_project_word TEXT,
      to_project_word TEXT,
      CHECK (from_kind <> 'person' OR json_type(response, '$.askId') IS 'text'),
      CHECK ((from_kind = 'agent') = (from_terminal IS NOT NULL)),
      CHECK ((from_kind = 'agent') = (from_handle IS NOT NULL)),
      CHECK ((from_kind = 'agent') = (thread_id IS NOT NULL)),
      CHECK ((from_project_word IS NULL) = (to_project_word IS NULL)),
      CHECK (from_project_word IS NULL OR from_kind = 'agent')
    ) STRICT;
    CREATE INDEX messages_thread ON messages(thread_id);
    CREATE INDEX messages_project ON messages(project_id);
    INSERT INTO message_threads (rowid, id, first_terminal, second_terminal, first_project,
      second_project, hops, held_from, held_for, last_at, stopped_at)
    SELECT rowid, id, first_terminal, second_terminal, project_id, project_id, hops, held_from,
      held_for, last_at, stopped_at
    FROM message_threads_24;
    INSERT INTO messages (rowid, id, project_id, thread_id, hop, from_kind, from_terminal,
      from_handle, from_agent, from_agent_session, to_terminal, to_handle, to_agent,
      to_agent_session, text, sent_at, state, delivered_at, notified, stopped, from_lead,
      to_lead, response)
    SELECT rowid, id, project_id, thread_id, hop, from_kind, from_terminal, from_handle,
      from_agent, from_agent_session, to_terminal, to_handle, to_agent, to_agent_session, text,
      sent_at, state, delivered_at, notified, stopped, from_lead, to_lead, response
    FROM messages_24;
    DROP TABLE messages_24;
    DROP TABLE message_threads_24;
  `,
  // Runners link to each other; none is linked yet.
  25: `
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
      CHECK ((url IS NULL) = (outbound IS NULL)),
      CHECK ((key_id IS NULL) = (secret_hash IS NULL)),
      -- One end dials, the other is dialled.
      CHECK ((url IS NULL) <> (key_id IS NULL))
    ) STRICT;
  `,
  // Agents message agents on linked runners. No message or thread has gone to one yet, and
  // no roster was heard.
  26: `
    ALTER TABLE links ADD COLUMN roster TEXT;
    ALTER TABLE message_threads ADD COLUMN link_thread TEXT
      CHECK (link_thread IS NULL OR length(link_thread) = 24);
    ALTER TABLE message_threads ADD COLUMN peer_runner TEXT;
    ALTER TABLE message_threads ADD COLUMN peer_project TEXT;
    ALTER TABLE message_threads ADD COLUMN peer_project_word TEXT;
    ALTER TABLE message_threads ADD COLUMN pending TEXT;
    CREATE UNIQUE INDEX message_threads_link_thread ON message_threads(link_thread);
    ALTER TABLE messages ADD COLUMN from_runner TEXT;
    ALTER TABLE messages ADD COLUMN to_runner TEXT
      CHECK (from_runner IS NULL OR to_runner IS NULL);
    ALTER TABLE messages ADD COLUMN accepted_at REAL;
    ALTER TABLE messages ADD COLUMN remote_state TEXT;
    ALTER TABLE messages ADD COLUMN remote_gone TEXT;
  `,
  // Frontends follow linked runners as devices. No device was minted at a link's asking yet,
  // and no revoke waits. The person's preferences move to a table of their own, and they and
  // the settings count as set before stamps (0, or null).
  27: `
    ALTER TABLE devices ADD COLUMN via_runner TEXT
      CHECK (via_runner IS NULL OR length(via_runner) = 36);
    ALTER TABLE devices ADD COLUMN via_device TEXT
      CHECK (via_device IS NULL OR length(via_device) = 22);
    CREATE UNIQUE INDEX devices_via ON devices(via_runner, via_device);
    ALTER TABLE links ADD COLUMN revokes TEXT;
    ALTER TABLE settings ADD COLUMN at REAL;
    CREATE TABLE preferences (
      key TEXT PRIMARY KEY,
      value TEXT,
      at REAL NOT NULL
    ) STRICT;
    INSERT INTO preferences (key, value, at)
      SELECT substr(key, 8), value, 0 FROM settings WHERE key LIKE 'person:%';
    DELETE FROM settings WHERE key LIKE 'person:%';
  `,
  28: `ALTER TABLE links ADD COLUMN removed_at REAL;`,
  // Every device kept from before is bound to no page, as it was.
  29: `ALTER TABLE devices ADD COLUMN origin TEXT
    CHECK (origin IS NULL OR length(origin) BETWEEN 1 AND 256);
  -- The phones and browsers signed in here, to tell the person of once (devices.signIns):
  -- the newest only, as many as maxDeviceSignIns; read once a frontend marks it so or its device
  -- is signed out.
  CREATE TABLE device_sign_ins (
    id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),
    device_id TEXT NOT NULL CHECK(length(device_id) = 22),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
    at REAL NOT NULL,
    read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1))
  ) STRICT;
`,
  // A device may be a phone's key: the devices table is made again, as a column's constraint
  // can't change in place, every device kept as the credential's it was.
  30: `
    ALTER TABLE devices RENAME TO devices_30;
    DROP INDEX devices_via;
    CREATE TABLE devices (
      id TEXT PRIMARY KEY CHECK(length(id) = 22),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
      secret_hash BLOB CHECK(secret_hash IS NULL OR length(secret_hash) = 32),
      created_at REAL NOT NULL,
      last_seen_at REAL,
      expires_at REAL,
      revoked_at REAL,
      via_runner TEXT CHECK (via_runner IS NULL OR length(via_runner) = 36),
      via_device TEXT CHECK (via_device IS NULL OR length(via_device) = 22),
      origin TEXT CHECK (origin IS NULL OR length(origin) BETWEEN 1 AND 256),
      public_key BLOB CHECK(public_key IS NULL OR length(public_key) = 65),
      CHECK ((secret_hash IS NULL) <> (public_key IS NULL))
    ) STRICT;
    INSERT INTO devices (id, name, secret_hash, created_at, last_seen_at, expires_at, revoked_at,
        via_runner, via_device, origin)
      SELECT id, name, secret_hash, created_at, last_seen_at, expires_at, revoked_at, via_runner,
        via_device, origin
      FROM devices_30 ORDER BY rowid;
    DROP TABLE devices_30;
    CREATE UNIQUE INDEX devices_via ON devices(via_runner, via_device);
  `,
  // The tunnel's host keys and relay, kept once it is first turned on.
  31: `
    CREATE TABLE tunnel (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      slot_key BLOB NOT NULL CHECK(length(slot_key) = 32),
      host_key BLOB NOT NULL CHECK(length(host_key) = 32),
      relay TEXT CHECK(relay IS NULL OR length(relay) BETWEEN 1 AND 2048),
      secret TEXT CHECK(secret IS NULL OR length(secret) BETWEEN 1 AND 512),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
      rebinding INTEGER NOT NULL DEFAULT 0 CHECK (rebinding IN (0, 1)),
      rebind_from TEXT CHECK(rebind_from IS NULL OR length(rebind_from) = 26),
      created_at REAL NOT NULL
    ) STRICT;
  `,
  // A secret kept from before is bound to the relay the row names. One for the default relay (a
  // server's NOVADECK_TUNNEL_URL, which may have changed since) can't be told apart, so it goes,
  // and the relay asks for it again.
  32: `
    ALTER TABLE tunnel ADD COLUMN secret_relay TEXT
      CHECK(secret_relay IS NULL OR length(secret_relay) BETWEEN 1 AND 2048);
    UPDATE tunnel SET secret_relay = relay WHERE secret IS NOT NULL AND relay IS NOT NULL;
    UPDATE tunnel SET secret = NULL WHERE relay IS NULL;
  `,
  // Preserve the saved identity before startup can mint one. It proves no key's issuer by
  // itself: old device provenance stays null until the original binding can be verified.
  33: (database) => {
    const identity = database
      .prepare("SELECT value FROM settings WHERE key = 'identity.id'")
      .get()?.value
    const issuer =
      typeof identity === "string" && z.uuid().safeParse(identity).success ? identity : null
    database.exec(`
    ALTER TABLE devices ADD COLUMN key_slot TEXT
      CHECK(key_slot IS NULL OR (length(key_slot) = 26 AND key_slot NOT GLOB '*[^a-z2-7]*'));
    ALTER TABLE devices ADD COLUMN key_epoch TEXT
      CHECK(key_epoch IS NULL OR (length(key_epoch) = 22 AND key_epoch NOT GLOB '*[^A-Za-z0-9_-]*'));
    ALTER TABLE devices ADD COLUMN paired_by TEXT CHECK(paired_by IS NULL OR length(paired_by) = 36);
    ALTER TABLE links ADD COLUMN secure_pair INTEGER NOT NULL DEFAULT 0 CHECK(secure_pair IN (0, 1));
    ALTER TABLE tunnel ADD COLUMN born INTEGER CHECK(born IS NULL OR born BETWEEN 0 AND 8640000000000000);
    ALTER TABLE tunnel ADD COLUMN founder TEXT CHECK(founder IS NULL OR length(founder) = 36);
    ALTER TABLE tunnel ADD COLUMN roster_version TEXT CHECK(roster_version IS NULL OR (length(roster_version) = 22 AND roster_version NOT GLOB '*[^A-Za-z0-9_-]*'));
    ALTER TABLE tunnel ADD COLUMN origin TEXT CHECK(origin IS NULL OR length(origin) BETWEEN 1 AND 256);
    ALTER TABLE tunnel ADD COLUMN epoch TEXT CHECK(epoch IS NULL OR (length(epoch) = 22 AND epoch NOT GLOB '*[^A-Za-z0-9_-]*'));
    ALTER TABLE tunnel ADD COLUMN next_epoch TEXT CHECK(next_epoch IS NULL OR (length(next_epoch) = 22 AND next_epoch NOT GLOB '*[^A-Za-z0-9_-]*'));
    ALTER TABLE tunnel ADD COLUMN retired TEXT CHECK(retired IS NULL OR (length(retired) = 22 AND retired NOT GLOB '*[^A-Za-z0-9_-]*'));
    ALTER TABLE tunnel ADD COLUMN legacy_issuer TEXT CHECK(legacy_issuer IS NULL OR length(legacy_issuer) = 36);
    ALTER TABLE tunnel ADD COLUMN enabled_at INTEGER NOT NULL DEFAULT 0 CHECK(enabled_at BETWEEN 0 AND 8640000000000000);
    ALTER TABLE tunnel ADD COLUMN relay_at INTEGER NOT NULL DEFAULT 0 CHECK(relay_at BETWEEN 0 AND 8640000000000000);
    ALTER TABLE tunnel ADD COLUMN rotation_pending INTEGER NOT NULL DEFAULT 0 CHECK(rotation_pending IN (0, 1));
  -- Committed membership and exclusions; a disconnected member keeps its place.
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
  -- Exact proposals, votes, decisions, fences and routed acknowledgements survive restart.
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
  -- One unresolved input version and lock holder for this runner's local pool.
  CREATE TABLE tunnel_lock (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    tx TEXT NOT NULL REFERENCES tunnel_work(tx),
    input_version TEXT NOT NULL CHECK(length(input_version) = 22 AND input_version NOT GLOB '*[^A-Za-z0-9_-]*')
  ) STRICT;
    `)
    database.prepare("UPDATE tunnel SET legacy_issuer = ? WHERE id = 1").run(issuer)
  },
  // Phones paired before the recovery build must pair again. Keep their key bytes and
  // provenance, but make this a local cleanup, never an exportable revoke. Credentials and
  // via rows stay usable. No delivery work is generated by opening the store.
  34: (database) => {
    database.exec(`
    ALTER TABLE devices ADD COLUMN key_local_only INTEGER NOT NULL DEFAULT 0
      CHECK(key_local_only IN (0, 1));
  -- Mutable per-peer delivery, separate from the immutable vote and final batches.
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
  -- Only real revocations enter this journal. Local departure cleanup stays on devices.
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
  -- Whole-batch identity and recipient; its records are frozen in separately bounded pages.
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
  -- Retained credentials and routing evidence outlive ordinary machine membership.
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
  -- Private candidates never enter a roster or a link response. Payload keeps staged slot state.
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
    `)
    database
      .prepare(`UPDATE devices SET key_local_only = 1,
      revoked_at = coalesce(revoked_at, ?)
      WHERE public_key IS NOT NULL AND via_runner IS NULL`)
      .run(Date.now())
  },
  35: `
    -- Agents' requests that wait on the person's approval (terminals/approvals.ts), kept so they
    -- outlive a restart: the request as its client was last sent it, from the terminal
    -- from_terminal, and the agent's tool call that asked (call: its type and arguments), which
    -- the runner makes again once that terminal is back. A row goes once the request is answered
    -- or taken back, and at start where its terminal closed for good.
    CREATE TABLE approvals (
      request_id TEXT PRIMARY KEY,
      from_terminal TEXT NOT NULL,
      terminal_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(length(CAST(action AS BLOB)) <= 1048576 AND json_valid(action) AND json_type(action) = 'object'),
      why TEXT,
      stage TEXT NOT NULL CHECK(stage IN ('ask', 'confirm')),
      at REAL NOT NULL,
      call TEXT NOT NULL CHECK(length(CAST(call AS BLOB)) <= 1048576 AND json_valid(call) AND json_type(call) = 'object')
    ) STRICT;
  `,
}
// SQLite's primary result codes that say a step doesn't fit the database it met, or that
// it is damaged, as against a full disk, an I/O error or a lock, after which a later start
// may well carry it: SQLITE_ERROR, SQLITE_CORRUPT, SQLITE_CONSTRAINT, SQLITE_MISMATCH,
// SQLITE_NOTADB.
const unfitCodes = new Set([1, 11, 19, 20, 26])

/**
 * Carries a database of `version` to this runner's, step by step, in the open transaction.
 * One from before the first step, or whose step doesn't fit it, is an earlier build's this
 * runner can't carry (`EarlierWorkspaceError`), which the runner sets aside rather than
 * not start; any other failure is thrown as it is, leaving it for a later start.
 */
const migrate = (database: DatabaseSync, path: string, version: number): void => {
  for (let from = version; from < schemaVersion; from += 1) {
    const step = migrations[from]
    if (step === undefined) {
      throw new EarlierWorkspaceError(
        path,
        `its schema is version ${from}, older than the oldest this build carries (6)`,
      )
    }
    try {
      if (typeof step === "string") database.exec(step)
      else step(database, path)
      database.exec(`PRAGMA user_version = ${from + 1};`)
    } catch (error) {
      const code = error instanceof Error && "errcode" in error ? Number(error.errcode) : NaN
      if (!unfitCodes.has(code & 0xff)) throw error
      throw new EarlierWorkspaceError(
        path,
        `carrying it from version ${from} failed (${(error as Error).message})`,
      )
    }
  }
}

const prepareFile = (path: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    closeSync(openSync(path, "wx", 0o600))
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error
    }
  }
  const file = statSync(path)
  if (process.platform !== "win32" && file.uid === process.getuid?.()) {
    chmodSync(path, 0o600)
  }
}

type Column = { readonly name: string; readonly type: string; readonly notnull: number }

/** Every table's columns, by table, as `PRAGMA table_info` gives them. */
const columnsOf = (database: DatabaseSync): Map<string, readonly Column[]> => {
  const tables = database
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[]
  return new Map(
    tables.map(({ name }) => [
      name,
      database
        .prepare('SELECT name, type, "notnull" FROM pragma_table_info(?)')
        .all(name) as Column[],
    ]),
  )
}

/** The tables and columns this runner writes, from a database it creates. */
const expectedColumns = (() => {
  let expected: Map<string, readonly Column[]> | undefined
  return () => {
    if (expected) return expected
    const reference = new DatabaseSync(":memory:")
    try {
      reference.exec(schema)
      expected = columnsOf(reference)
    } finally {
      reference.close()
    }
    return expected
  }
})()

const describeColumn = ({ name, type, notnull }: Column): string =>
  `${name} ${type}${notnull ? " NOT NULL" : ""}`

/**
 * How a database's tables differ from those this runner writes; undefined when they
 * don't. Tables it doesn't know are left alone. `newer` when no table lacks a column this
 * runner writes and some table has more besides, as a newer build's would, which can add
 * a column without raising the schema version; otherwise an earlier build wrote it.
 */
const schemaDifference = (
  database: DatabaseSync,
): { readonly text: string; readonly newer: boolean } | undefined => {
  const actual = columnsOf(database)
  const differences = [...expectedColumns()].flatMap(([table, columns]) => {
    const found = actual.get(table)
    if (!found) return [{ text: `it has no ${table} table`, missing: 1, extra: 0 }]
    const want = columns.map(describeColumn).toSorted()
    const have = found.map(describeColumn).toSorted()
    const missing = want.filter((column) => !have.includes(column))
    const extra = have.filter((column) => !want.includes(column))
    if (missing.length === 0 && extra.length === 0) return []
    const text = `its ${table} table differs (${[
      ...missing.map((column) => `expects ${column}`),
      ...extra.map((column) => `has ${column}`),
    ].join(", ")})`
    return [{ text, missing: missing.length, extra: extra.length }]
  })
  if (differences.length === 0) return undefined
  return {
    text: differences.map(({ text }) => text).join("; "),
    newer: differences.every(({ missing }) => missing === 0),
  }
}

/** The database was written by a newer runner, so this one must leave it alone. */
export class WorkspaceTooNewError extends Error {
  constructor() {
    super("The workspace database schema is newer than this runner supports")
    this.name = "WorkspaceTooNewError"
  }
}

/**
 * The database was written by an earlier build this runner can't carry forward: one from
 * before the first migration, whose step failed, or whose tables differ from its version's.
 * It is left as it was, and the runner sets it aside and starts a new one
 * (`setAsideWorkspace`).
 */
export class EarlierWorkspaceError extends Error {
  constructor(path: string, reason: string) {
    super(`Novadeck's workspace database at ${path} was written by an earlier build: ${reason}.`)
    this.name = "EarlierWorkspaceError"
  }
}

/**
 * Moves an earlier build's workspace database aside, with the write-ahead log and index
 * beside it, so a new one can start at `path`; the old one stays, renamed with the time,
 * for whoever wants what it held. Returns where it went.
 */
export const setAsideWorkspace = (path: string, now = new Date()): string => {
  const aside = `${path}.earlier-${now.toISOString().replace(/[:.]/g, "-")}`
  moveDatabase(path, aside)
  return aside
}

/** Moves a database, with its write-ahead log and index beside it, from `from` to `to`. */
const moveDatabase = (from: string, to: string): void => {
  for (const suffix of ["", "-wal", "-shm"])
    if (existsSync(`${from}${suffix}`)) renameSync(`${from}${suffix}`, `${to}${suffix}`)
}

/**
 * Forgets the unsealed transcripts in a snapshot, as the live database forgets them at
 * every start (`forgetUnsealed`): a copy kept for an upgrade must not hold what was never
 * masked. The pages the rows held are overwritten (`secure_delete`), so none keeps them.
 * Throws on failure, so the caller drops the copy.
 */
const forgetUnsealedCopy = (snapshot: string): void => {
  const copy = new DatabaseSync(snapshot)
  try {
    const columns = copy.prepare("PRAGMA table_info(terminals)").all()
    if (!columns.some((column) => column.name === "transcript")) return
    copy.exec("PRAGMA secure_delete = ON")
    forgetUnsealedRows(copy, sealedShape)
  } finally {
    copy.close()
  }
}

/** How many snapshots of the database from before a migration are kept. */
const snapshotsKept = 3

const snapshotName = /^workspace-v\d+-([\dTZ-]+)\.sqlite$/

/**
 * Saves the database as it is, of `version`, before a migration changes it, so an upgrade
 * can be undone by hand: one self-contained file (`VACUUM INTO` reads what the write-ahead
 * log holds too) in `snapshots/` beside it, named for the version it came from and the
 * time. The newest `snapshotsKept` stay. It can't run in a transaction, and a failure
 * (a full disk, permissions) is logged, never thrown: a runner that can't keep a copy
 * still starts and carries the workspace forward, as one without this did.
 */
const snapshotWorkspace = (
  database: DatabaseSync,
  path: string,
  version: number,
  now = new Date(),
): void => {
  try {
    const directory = join(dirname(path), "snapshots")
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const snapshot = join(
      directory,
      `workspace-v${version}-${now.toISOString().replace(/[:.]/g, "-")}.sqlite`,
    )
    // Made first, so it is only ever the person's to read.
    closeSync(openSync(snapshot, "wx", 0o600))
    try {
      database.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`)
      forgetUnsealedCopy(snapshot)
    } catch (error) {
      rmSync(snapshot, { force: true })
      throw error
    }
    const old = readdirSync(directory)
      .map((name) => ({ name, time: snapshotName.exec(name)?.[1] }))
      .filter((entry) => entry.time !== undefined)
      .toSorted((a, b) => String(b.time).localeCompare(String(a.time)))
      .slice(snapshotsKept)
    for (const { name } of old) rmSync(join(directory, name), { force: true })
  } catch (error) {
    log.error(
      "workspace.snapshot-failed",
      `Novadeck could not save a copy of its workspace database before carrying it from version ${version}`,
      { err: error instanceof Error ? error.message : String(error) },
    )
  }
}

/**
 * Creates the schema in a new database, and carries one of a lower version forward
 * (`migrate`). Refuses one written by a newer runner, by its version or by columns this
 * one doesn't know, or by an earlier build it can't carry (`EarlierWorkspaceError`),
 * changing neither.
 */
const prepareSchema = (database: DatabaseSync, path: string): void => {
  const before = database.prepare("PRAGMA user_version").get()?.user_version
  if (typeof before === "number" && before !== 0 && before < schemaVersion && path !== ":memory:") {
    snapshotWorkspace(database, path, before)
  }
  database.exec("BEGIN IMMEDIATE")
  try {
    const version = database.prepare("PRAGMA user_version").get()?.user_version
    if (typeof version !== "number" || version > schemaVersion) {
      throw new WorkspaceTooNewError()
    }
    const carried = version !== 0 && version < schemaVersion
    if (version === 0) {
      // Tables with no version are from before Novadeck kept one: no step knows them.
      if (database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table'").get())
        throw new EarlierWorkspaceError(path, "it has tables but no schema version")
      database.exec(`${schema} PRAGMA user_version = ${schemaVersion};`)
    } else if (carried) migrate(database, path, version)
    const difference = schemaDifference(database)
    // Only a database of this version can be a newer build's by its columns; one carried
    // forward from a lower version is an earlier build's whatever it holds.
    if (difference?.newer && version === schemaVersion) throw new WorkspaceTooNewError()
    if (difference) throw new EarlierWorkspaceError(path, difference.text)
    database.exec("COMMIT")
    if (carried) {
      log.info(
        "workspace.migrated",
        `Carried the workspace from version ${version} to ${schemaVersion}.`,
      )
    }
  } catch (error) {
    // SQLite ends the transaction itself after some failures, such as running out of memory.
    if (database.isTransaction) database.exec("ROLLBACK")
    throw error
  }
}

type ReportRow = {
  id: string
  project_id: string
  terminal_id: string
  agent: string
  agent_session: string
  kind: LoggedReport["kind"]
  at: number
  from_at: number | null
  subject: string | null
  outcome: LoggedReport["outcome"]
  text: string | null
  pr: string | null
}

type TerminalRow = {
  id: string
  session_id: string
  cwd: string
  agent_reports: string
  prompted_at: number | null
  transcript: string | null
  saved_at: number
  handle: string
  handle_given_at: number
  person_title: string | null
  opener_title: string | null
  opener_handle: string | null
  murmur_title: string | null
  own_title: string | null
  summary: string | null
  opener_terminal: string | null
  lead_terminal: string | null
  command: string | null
  last_program: string | null
  work: string | null
  interruptions: string | null
}

const workOf = (text: string | null): Work | null => {
  if (text === null) return null
  try {
    return JSON.parse(text) as Work
  } catch {
    return null
  }
}

type NamingRow = Pick<
  TerminalRow,
  "person_title" | "opener_title" | "murmur_title" | "own_title" | "summary"
> & { readonly opener_handle?: string | null }

const namingOf = (row: NamingRow): Naming => ({
  person: row.person_title,
  opener:
    row.opener_title !== null || row.opener_handle
      ? {
          ...(row.opener_title !== null ? { title: row.opener_title } : {}),
          ...(row.opener_handle ? { by: row.opener_handle } : {}),
        }
      : null,
  murmur: row.murmur_title !== null ? { title: row.murmur_title } : null,
  own: row.own_title !== null ? { title: row.own_title } : null,
  summary: row.summary,
})

// Only what is shaped as one, so a damaged row loses its interruptions, never its terminal.
const interruptionsOf = (text: string | null): SavedTerminal["interruptions"] => {
  if (text === null) return []
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    return value.filter(
      (each): each is SavedTerminal["interruptions"][number] =>
        typeof each === "object" &&
        each !== null &&
        typeof each.sessionId === "string" &&
        Number.isInteger(each.step) &&
        typeof each.at === "number",
    )
  } catch {
    return []
  }
}

const listed = (row: Omit<TerminalRow, "transcript" | "interruptions">): ListedTerminal => ({
  id: row.id,
  sessionId: row.session_id,
  handle: row.handle,
  handleGivenAt: row.handle_given_at,
  naming: namingOf(row),
  work: workOf(row.work),
  openedBy: row.opener_terminal,
  ledBy: row.lead_terminal,
  command: row.command === null ? null : commandOf(row.command),
  lastProgram: row.last_program,
  cwd: row.cwd,
  agents: agentsOf(row.agent_reports),
  promptedAt: row.prompted_at,
  savedAt: row.saved_at,
})

// A command kept before the rule took in more may hold what one line no longer may, which
// would fail every summary it is in: the C1 controls and marks that rule refuses now, which
// draw as nothing or as a reordering, are taken out of it. Any other is kept as it is.
const unsafeInLineAll = new RegExp(unsafeInLine.source, "g")
const commandOf = (command: string): string | null =>
  unsafeInLine.test(command) ? command.replace(unsafeInLineAll, "").trim() || null : command

const agentsOf = (text: string): SavedTerminal["agents"] => {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null ? (value as SavedTerminal["agents"]) : {}
  } catch {
    return {}
  }
}

type ClosedRow = {
  id: string
  project_id: string
  session_id: string
  handle: string
  agent: string | null
  cwd: string
  agent_reports: string
  transcript: string | null
  person_title: string | null
  opener_title: string | null
  murmur_title: string | null
  own_title: string | null
  summary: string | null
  command: string | null
  last_program: string | null
  interruptions: string | null
  closed_at: number
  closed_by: string | null
}

const closedOf = (row: Omit<ClosedRow, "transcript">): ListedClosed => ({
  id: row.id,
  projectId: row.project_id,
  sessionId: row.session_id,
  handle: row.handle,
  naming: namingOf(row),
  // An agent of a newer build this one doesn't know shows as a plain terminal.
  agent: isAgentName(row.agent) ? row.agent : null,
  lastProgram: row.last_program,
  command: row.command === null ? null : commandOf(row.command),
  cwd: row.cwd,
  agents: agentsOf(row.agent_reports),
  interruptions: interruptionsOf(row.interruptions),
  closedAt: row.closed_at,
  closedBy: row.closed_by,
})

type MessageRow = {
  id: string
  project_id: string
  thread_id: string | null
  hop: number
  from_kind: "agent" | "person" | "novadeck"
  from_terminal: string | null
  from_handle: string | null
  from_agent: string | null
  from_agent_session: string | null
  to_terminal: string
  to_handle: string
  to_agent: string
  to_agent_session: string | null
  text: string
  sent_at: number
  state: string
  delivered_at: number | null
  notified: number
  stopped: number
  from_lead: number
  to_lead: number
  response: string | null
  from_project_word: string | null
  to_project_word: string | null
  from_runner: string | null
  to_runner: string | null
  accepted_at: number | null
  remote_state: string | null
  remote_gone: string | null
}

type ThreadRow = {
  id: string
  first_terminal: string
  second_terminal: string
  first_project: string
  second_project: string
  hops: number
  held_from: number | null
  held_for: "loop" | null
  last_at: number
  stopped_at: number | null
  link_thread: string | null
  peer_runner: string | null
  peer_project: string | null
  peer_project_word: string | null
  pending: string | null
}

// The person's and Novadeck's messages carry no sender terminal or thread in the store; the
// message has them as it always did: the person's under the id of the entry it answers.
const senderOf = (row: MessageRow): Message["from"] => {
  if (row.from_kind === "person") return personSender
  if (row.from_kind === "novadeck") return novadeckSender
  return {
    kind: "agent",
    terminalId: row.from_terminal!,
    handle: row.from_handle!,
    // A newer build's harness this one doesn't know: the sender stays, unnamed.
    agent: isAgentName(row.from_agent) ? row.from_agent : null,
    sessionId: row.from_agent_session,
    ...(row.from_project_word !== null && { project: row.from_project_word }),
    ...(row.from_runner !== null && { runner: row.from_runner }),
  }
}

// Where a message handed to a linked runner stands there; a state or reason a newer build
// wrote that this one doesn't know reads as none yet.
const handedOf = (row: MessageRow): Handed => ({
  acceptedAt: row.accepted_at,
  state: messageStates.has(row.remote_state ?? "")
    ? (row.remote_state as NonNullable<Handed["state"]>)
    : null,
  gone: row.remote_gone,
})
const messageStates: ReadonlySet<string> = new Set([
  "queued",
  "leased",
  "delivered",
  "held",
  "gone",
] satisfies NonNullable<Handed["state"]>[])

const threadOf = (row: MessageRow): string => {
  if (row.from_kind === "agent") return row.thread_id!
  if (row.from_kind === "novadeck") return `t-notice-${row.id}`
  const { askId } = JSON.parse(row.response!) as { askId: string }
  return `t-${askId.replaceAll("-", "")}`
}

const kindOf = (from: Message["from"]): MessageRow["from_kind"] => from.kind

// The release and stop a thread holds for its linked runner, in order; what a newer build kept
// that this one can't read holds none.
const pendingOf = (text: string | null): ThreadLink["pending"] => {
  if (text === null) return []
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed)
      ? parsed.filter((each): each is "release" | "stop" => each === "release" || each === "stop")
      : []
  } catch {
    return []
  }
}

const messageOf = (row: MessageRow): Message => ({
  id: row.id,
  projectId: row.project_id,
  thread: threadOf(row),
  hop: row.hop,
  from: senderOf(row),
  to: {
    terminalId: row.to_terminal,
    handle: row.to_handle,
    // Checked by `messages`, which leaves out a message to an agent this build doesn't know,
    // but one handed to a linked runner, whose roster named it.
    agent: isAgentName(row.to_agent) ? row.to_agent : newer,
    sessionId: row.to_agent_session,
    ...(row.to_project_word !== null && { project: row.to_project_word }),
    ...(row.to_runner !== null && { runner: row.to_runner }),
  },
  text: row.text,
  sentAt: row.sent_at,
  state: row.state as Message["state"],
  ...(row.state === "remote" && { handed: handedOf(row) }),
  deliveredAt: row.delivered_at,
  notified: row.notified === 1,
  stopped: row.stopped === 1,
  fromLead: row.from_lead === 1,
  toLead: row.to_lead === 1,
  ...(row.response !== null && {
    response: JSON.parse(row.response) as NonNullable<Message["response"]>,
  }),
})

/** Whether SQLite refused a write for a row it references that is not there. */
const missingReference = (error: unknown): boolean =>
  (error as { errcode?: unknown } | undefined)?.errcode === 787

/** A write that references a row, failing as `code` when that row is gone. */
const referencing = <T>(code: "TERMINAL_NOT_FOUND" | "NOT_FOUND", write: () => T): T => {
  try {
    return write()
  } catch (error) {
    if (missingReference(error)) throw new DomainError(code)
    throw error
  }
}

type ItemRow = {
  id: string
  session_id: string
  terminal_id: string | null
  window_id: string | null
  pointer_key: string
  kind: ItemRecord["kind"]
  path: string | null
  url: string | null
  lines_from: number | null
  lines_to: number | null
  plan_agent: string | null
  plan_agent_session: string | null
  plan_actor: string | null
  plan_format: string | null
  name: string
  detail: string
  secret: number
  shown_by: ItemRecord["by"]
  from_terminal: string | null
  from_handle: string | null
  version: number
  open_asked: number
  shown_at: number
  observed_at: number | null
  compare_base: string | null
  compare_head: string | null
}

const itemOf = (row: ItemRow): ItemRecord => ({
  id: row.id,
  sessionId: row.session_id,
  terminalId: row.terminal_id,
  windowId: row.window_id,
  pointerKey: row.pointer_key,
  kind: row.kind,
  path: row.path,
  url: row.url,
  lines:
    row.lines_from !== null && row.lines_to !== null
      ? { from: row.lines_from, to: row.lines_to }
      : null,
  // A plan of a newer build's harness this one doesn't know reads as no plan: it shows gone.
  plan:
    isAgentName(row.plan_agent) && row.plan_agent_session !== null
      ? {
          agent: row.plan_agent,
          session: row.plan_agent_session,
          actor: row.plan_actor || null,
          format: row.plan_format === "text" ? "text" : "file",
        }
      : null,
  name: row.name,
  detail: row.detail,
  secret: row.secret === 1,
  by: row.shown_by,
  from:
    row.from_terminal !== null && row.from_handle !== null
      ? { terminalId: row.from_terminal, handle: row.from_handle }
      : null,
  version: row.version,
  openAsked: row.open_asked === 1,
  shownAt: row.shown_at,
  observedAt: row.observed_at,
  ...(row.compare_base !== null &&
    row.compare_head !== null && { compare: { base: row.compare_base, head: row.compare_head } }),
})

type WindowRow = {
  id: string
  session_id: string
  home: WindowRecord["home"]
  person_title: string | null
  item_id: string
  item_name: string
}

const windowOf = (row: WindowRow): WindowRecord => ({
  id: row.id,
  sessionId: row.session_id,
  home: row.home,
  itemId: row.item_id,
  itemName: row.item_name,
  personTitle: row.person_title,
})

// The handles in rows selected for them.
const column = (rows: unknown): string[] => (rows as { handle: string }[]).map((row) => row.handle)

// How much of a sealed-looking transcript `forgetUnsealed` matches against base64's alphabet.
const checkedChars = 1_024

// Empties every transcript in `database` that is not shaped as a sealed one, in the open
// terminals and in History; see `forgetUnsealed`. A copy of an earlier version has no History.
const forgetUnsealedRows = (
  database: DatabaseSync,
  { prefix, minChars }: { readonly prefix: string; readonly minChars: number },
): { readonly changes: number } => {
  const tables = ["terminals"]
  if (database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'closed_terminals'").get())
    tables.push("closed_terminals")
  let changes = 0
  for (const table of tables)
    changes += Number(
      database
        .prepare(
          `UPDATE ${table} SET transcript = NULL
          WHERE transcript IS NOT NULL AND NOT (
            substr(transcript, 1, ?) = ?
            AND length(transcript) >= ?
            AND (length(transcript) - ?) % 4 = 0
            AND substr(transcript, ?, ?) NOT GLOB '*[^A-Za-z0-9+/=]*'
          )`,
        )
        .run(
          prefix.length,
          prefix,
          prefix.length + minChars,
          prefix.length,
          prefix.length + 1,
          checkedChars,
        ).changes,
    )
  return { changes }
}

type ApprovalRow = {
  readonly request_id: string
  readonly from_terminal: string
  readonly terminal_id: string
  readonly session_id: string
  readonly action: string
  readonly why: string | null
  readonly stage: string
  readonly at: number
  readonly call: string
}

/** The calls that ask the person, which a kept approval makes again. */
const askingCalls: ReadonlySet<string> = new Set<KeptCall["type"]>([
  "open",
  "close",
  "lead",
  "join",
  "leave",
  "handLead",
  "takeWorktree",
])

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A kept approval as the runner reads it; undefined for one that doesn't read as one. */
const keptApprovalOf = (row: ApprovalRow): KeptApproval | undefined => {
  try {
    const action: unknown = JSON.parse(row.action)
    const call: unknown = JSON.parse(row.call)
    if (!isObject(action) || typeof action.type !== "string") return undefined
    if (!isObject(call) || !askingCalls.has(String(call.type)) || !isObject(call.request))
      return undefined
    if (row.stage !== "ask" && row.stage !== "confirm") return undefined
    return {
      requestId: row.request_id,
      from: row.from_terminal,
      terminalId: row.terminal_id,
      sessionId: row.session_id,
      action: action as unknown as ApprovalAction,
      ...(row.why !== null && { why: row.why }),
      stage: row.stage,
      at: row.at,
      call: { type: call.type as KeptCall["type"], request: call.request },
    }
  } catch {
    return undefined
  }
}

type WorktreeRow = {
  path: string
  common_dir: string
  branch: string
  base: string
  project_id: string
  terminal_id: string | null
  adopted: number
  branch_made: number
  created_at: number
}

const worktreeOf = (row: WorktreeRow): WorktreeRecord => ({
  path: row.path,
  commonDir: row.common_dir,
  branch: row.branch,
  base: row.base,
  projectId: row.project_id,
  terminalId: row.terminal_id,
  adopted: row.adopted === 1,
  branchMade: row.branch_made === 1,
  createdAt: row.created_at,
})

export class WorkspaceStore
  implements
    TerminalRecords,
    MessageRecords,
    InboxRecords,
    ItemRecords,
    ClosedRecords,
    WorktreeRecords
{
  private readonly database: DatabaseSync
  /** Prepared queries for colocated record classes; callers compose atomic writes with savepoints. */
  readonly queries: Queries
  /** The person's settings, over the same queries. */
  readonly settings: Settings
  /** The devices with credentials of their own, over the same queries. */
  readonly devices: DeviceRecords
  /** The runners this one is linked to (`links`). */
  readonly links: LinkRecords
  /** The tunnel's host keys and relay (`tunnel`). */
  readonly tunnel: TunnelRecords
  private lastSave = 0
  // The checkpoint that empties the write-ahead log after something was forgotten.
  private scrubbing: NodeJS.Timeout | undefined
  private readonly scrubMs: number

  constructor(path = ":memory:", { scrubMs = 1_000 }: { readonly scrubMs?: number } = {}) {
    this.scrubMs = scrubMs
    if (path !== ":memory:") prepareFile(path)
    this.database = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
      timeout: 5_000,
    })
    try {
      // Transcripts may hold secrets: what is deleted is overwritten, not left in free pages,
      // the tables a step forward copies and drops included.
      this.database.exec("PRAGMA secure_delete = ON")
      prepareSchema(this.database, path)
    } catch (error) {
      this.database.close()
      throw error
    }
    // Every save writes synchronously, holding up the whole runner: with a rollback
    // journal each one created, flushed and deleted a file, which took up to 3.4 s on a
    // Windows CI runner (500 saves of one test run over 50 ms, against 7 on Linux), long
    // enough for hooks to miss their deadlines. A write-ahead log appends to one file and
    // flushes only as it checkpoints: a crash loses nothing, a power cut at most the last
    // saves. SQLite gives the log and its index the database file's own permissions.
    this.database.exec("PRAGMA journal_mode = WAL")
    this.database.exec("PRAGMA synchronous = NORMAL")
    this.queries = queries(this.database)
    this.settings = new Settings(this.queries)
    this.devices = new DeviceRecords(this.queries)
    this.links = new LinkRecords(this.queries)
    this.tunnel = new TunnelRecords(this.queries)
  }

  projects(): Project[] {
    return this.queries.all`
      SELECT id, name, cwd, pinned FROM projects ORDER BY rank IS NULL, rank, position
    `.map((row) => projectOf(row as ProjectRow))
  }

  /**
   * Keeps the person's arrangement: each project's rank is its place in `order` (ids the
   * store doesn't have are ignored; projects it leaves out lose theirs and follow, in the
   * order they were added), and those in both `order` and `pinned` are pinned, at most
   * `pinLimit`, the first in `order`.
   */
  arrangeProjects(order: readonly string[], pinned: readonly string[]): void {
    const known = new Set(
      (this.queries.all`SELECT id FROM projects` as { id: string }[]).map(({ id }) => id),
    )
    const ranked = [...new Set(order)].filter((id) => known.has(id))
    const pins = new Set(pinned)
    const pinnedIds = new Set(ranked.filter((id) => pins.has(id)).slice(0, pinLimit))
    this.transaction(() => {
      void this.queries.run`UPDATE projects SET rank = NULL, pinned = 0`
      ranked.forEach((id, rank) => {
        const pin = pinnedIds.has(id) ? 1 : 0
        void this.queries.run`UPDATE projects SET rank = ${rank}, pinned = ${pin} WHERE id = ${id}`
      })
    })
  }

  /** Creates a project in an existing directory; a taken `id` is a `CONFLICT`. */
  async createProject(input: Omit<Project, "pinned">): Promise<Project> {
    if (!isAbsolute(input.cwd)) {
      throw new DomainError("INVALID_DIRECTORY", "Project directories must be absolute")
    }
    let cwd: string
    try {
      cwd = await realpath(input.cwd)
      if (!(await stat(cwd)).isDirectory()) throw new Error("Not a directory")
    } catch {
      throw new DomainError("INVALID_DIRECTORY", "Project directory does not exist")
    }
    const project = { id: input.id, name: input.name, cwd }
    if (this.queries.get`SELECT 1 FROM projects WHERE id = ${project.id}`) {
      throw new DomainError("CONFLICT", "Project id is already taken")
    }
    void this.queries
      .run`INSERT INTO projects (id, name, cwd) VALUES (${project.id}, ${project.name}, ${project.cwd})`
    return { ...project, pinned: false }
  }

  renameProject(input: { projectId: string; name: string }): Project {
    this.project(input.projectId)
    void this.queries.run`UPDATE projects SET name = ${input.name} WHERE id = ${input.projectId}`
    return this.project(input.projectId)
  }

  /**
   * Deletes the project, its sessions, what they kept of their terminals, its pool of
   * handles, its items and windows, and its agents' messages, threads and Inbox entries, all
   * at once, by their foreign keys; an unknown project is `NOT_FOUND`. Its terminals' shells
   * are the caller's to end first.
   */
  removeProject(projectId: string): void {
    this.project(projectId)
    this.forget(() => this.queries.run`DELETE FROM projects WHERE id = ${projectId}`)
  }

  project(projectId: string): Project {
    const row = this.queries.get`
      SELECT id, name, cwd, pinned FROM projects WHERE id = ${projectId}
    ` as ProjectRow | undefined
    if (!row) throw new DomainError("NOT_FOUND", "Project not found")
    return projectOf(row)
  }

  sessions(projectId: string): WorkspaceSession[] {
    this.project(projectId)
    return this.queries.all`
      SELECT id, project_id AS projectId, name, client_state AS state, visited_at AS visitedAt,
        revision
      FROM sessions WHERE project_id = ${projectId} ORDER BY rank IS NULL, rank, position
    ` as WorkspaceSession[]
  }

  /**
   * Keeps the person's arrangement of the project's sessions: each one's rank is its place
   * in `order` (ids the project doesn't have, and repeats, are ignored; sessions it leaves
   * out follow, in the order they had). An unknown project is `NOT_FOUND`.
   */
  arrangeSessions(projectId: string, order: readonly string[]): void {
    const had = this.sessions(projectId).map(({ id }) => id)
    const known = new Set(had)
    const ranked = [...new Set(order)].filter((id) => known.has(id))
    const left = new Set(ranked)
    const placed = [...ranked, ...had.filter((id) => !left.has(id))]
    this.transaction(() => {
      placed.forEach((id, rank) => {
        void this.queries
          .run`UPDATE sessions SET rank = ${rank}, revision = revision + 1 WHERE id = ${id}`
      })
    })
  }

  /**
   * Deletes the session and what it kept: its terminals' saved records, items and windows,
   * by their foreign keys; their handles rest from now (see `project_handles`). Its terminals' shells are the caller's to end first. An
   * unknown session is `NOT_FOUND`; the project's last one is a `CONFLICT`.
   */
  removeSession(sessionId: string): void {
    const { projectId } = this.session(sessionId)
    if (this.sessions(projectId).length === 1)
      throw new DomainError("CONFLICT", "A project keeps at least one session")
    this.forget(() =>
      this.transaction(() => {
        // What its terminals still hold starts to rest.
        const now = Date.now()
        for (const row of this.queries.all`
          SELECT id, handle FROM terminals WHERE session_id = ${sessionId}`) {
          const { id, handle } = row as { id: string; handle: string }
          this.free(projectId, handle, id, now)
        }
        return this.queries.run`DELETE FROM sessions WHERE id = ${sessionId}`
      }),
    )
  }

  /**
   * Creates a session in an existing project, first in its order; a taken `id` is a
   * `CONFLICT`.
   */
  createSession(input: { id: string; projectId: string; name: string }): WorkspaceSession {
    this.project(input.projectId)
    const session = { ...input, state: null, visitedAt: null, revision: 0 }
    if (this.queries.get`SELECT 1 FROM sessions WHERE id = ${session.id}`) {
      throw new DomainError("CONFLICT", "Session id is already taken")
    }
    void this.queries
      .run`INSERT INTO sessions (id, project_id, name, rank) VALUES (${session.id}, ${session.projectId}, ${session.name}, (SELECT MIN(COALESCE(MIN(rank), 0), 0) - 1 FROM sessions WHERE project_id = ${session.projectId}))`
    return session
  }

  renameSession(input: { sessionId: string; name: string }): WorkspaceSession {
    this.session(input.sessionId)
    void this.queries.run`
      UPDATE sessions SET name = ${input.name}, revision = revision + 1
      WHERE id = ${input.sessionId}`
    return this.session(input.sessionId)
  }

  /**
   * Replaces the session's client state, without interpreting it, and when it was visited;
   * resolves its new revision.
   */
  saveSession(input: { sessionId: string; state: string; visitedAt: number | null }): number {
    this.session(input.sessionId)
    void this.queries.run`
      UPDATE sessions SET client_state = ${input.state}, visited_at = ${input.visitedAt},
        revision = revision + 1
      WHERE id = ${input.sessionId}`
    return this.session(input.sessionId).revision ?? 0
  }

  /**
   * Changes the session's client state by `patch` (sessions/patch.ts), applied to the JSON it
   * holds without reading what it means, and when it was visited; resolves its new revision.
   * A patch that leaves no JSON object, or one past `maxLength`, is a `CONFLICT` and changes
   * nothing.
   */
  changeSession(input: {
    sessionId: string
    patch: SessionPatch
    visitedAt: number | null | undefined
    maxLength: number
  }): number {
    return this.transaction(() => {
      const { state, visitedAt } = this.session(input.sessionId)
      const next = patched(state, input.patch, input.maxLength)
      void this.queries.run`
        UPDATE sessions SET client_state = ${next},
          visited_at = ${input.visitedAt === undefined ? visitedAt : input.visitedAt},
          revision = revision + 1
        WHERE id = ${input.sessionId}`
      return this.session(input.sessionId).revision ?? 0
    })
  }

  /** Each session's revision, by id. */
  revisions(): Record<string, number> {
    const rows = this.queries.all`SELECT id, revision FROM sessions` as {
      id: string
      revision: number
    }[]
    return Object.fromEntries(rows.map(({ id, revision }) => [id, revision]))
  }

  session(sessionId: string): WorkspaceSession {
    const session = this.queries.get`
      SELECT id, project_id AS projectId, name, client_state AS state, visited_at AS visitedAt,
        revision
      FROM sessions WHERE id = ${sessionId}
    ` as WorkspaceSession | undefined
    if (!session) throw new DomainError("NOT_FOUND", "Session not found")
    return session
  }

  terminal(terminalId: string): SavedTerminal | undefined {
    const row = this.queries.get`
      SELECT id, session_id, cwd, agent_reports, prompted_at, transcript, saved_at, handle,
        handle_given_at, person_title, opener_title, opener_handle, murmur_title, own_title, summary,
        opener_terminal, lead_terminal, command, last_program, work, interruptions
      FROM terminals WHERE id = ${terminalId}
    ` as TerminalRow | undefined
    return (
      row && {
        ...listed(row),
        interruptions: interruptionsOf(row.interruptions),
        transcript: row.transcript,
      }
    )
  }

  // In the order their handles were given, which is the order they were asked for (creation
  // order): a terminal whose create waited longer is saved later, though it was named first.
  // A handle a project gives again puts its new terminal after the others, not in its old
  // place.
  terminals(sessionId?: string): ListedTerminal[] {
    const rows = (
      sessionId === undefined
        ? this.queries.all`
          SELECT id, session_id, cwd, agent_reports, prompted_at, saved_at, handle,
            handle_given_at, person_title, opener_title, opener_handle, murmur_title, own_title,
            summary, opener_terminal, lead_terminal, command, last_program, work
          FROM terminals ORDER BY handle_seq, rowid`
        : this.queries.all`
          SELECT id, session_id, cwd, agent_reports, prompted_at, saved_at, handle,
            handle_given_at, person_title, opener_title, opener_handle, murmur_title, own_title,
            summary, opener_terminal, lead_terminal, command, last_program, work
          FROM terminals WHERE session_id = ${sessionId} ORDER BY handle_seq, rowid`
    ) as Omit<TerminalRow, "transcript" | "interruptions">[]
    return rows.map(listed)
  }

  private projectOfSession(sessionId: string): string | undefined {
    return (
      this.queries.get`SELECT project_id FROM sessions WHERE id = ${sessionId}` as
        | { project_id: string }
        | undefined
    )?.project_id
  }

  /** Every handle the project has given, held or freed. */
  private pool(projectId: string): Map<string, PooledHandle> {
    return new Map(
      this.queries.all`
          SELECT handle, COALESCE(freed_at, taken_at) AS freed_at, freed_by
          FROM project_handles WHERE project_id = ${projectId}`.map((row) => {
        const { handle, freed_at, freed_by } = row as {
          handle: string
          freed_at: number
          freed_by: string | null
        }
        return [handle, { freedAt: freed_at, freedBy: freed_by }] as const
      }),
    )
  }

  /**
   * The handles held in a project: its terminals' (open, asleep or saved, whichever
   * session) and those the runner holds in memory, a closing terminal's too.
   */
  private held(projectId: string, holding: readonly string[] = []) {
    const rows = this.queries.all`
      SELECT t.handle FROM terminals t JOIN sessions s ON s.id = t.session_id
      WHERE s.project_id = ${projectId}`
    return new Set([...column(rows), ...holding])
  }

  /** The next sequence number of a handle given, above those of every terminal and handle. */
  private nextSeq(): number {
    const row = this.queries.get`
      SELECT MAX(
        COALESCE((SELECT MAX(given_seq) FROM project_handles), 0),
        COALESCE((SELECT MAX(handle_seq) FROM terminals), 0)
      ) + 1 AS seq` as { seq: number }
    return row.seq
  }

  /**
   * Gives the handle. To `by`, a terminal taking its own handle back (a restore, an undo),
   * it keeps when it was given: references written before it went meant this terminal. Held
   * a cooldown from now either way (`taken_at`), as a create that has not ended is.
   */
  private hold(projectId: string, handle: string, now: number, by: string | null = null): void {
    const seq = this.nextSeq()
    const own = by !== null ? 1 : 0
    void this.queries.run`
      INSERT INTO project_handles (project_id, handle, given_seq, given_at, taken_at, freed_by)
      VALUES (${projectId}, ${handle}, ${seq}, ${now}, ${now}, ${by})
      ON CONFLICT (project_id, handle) DO UPDATE SET given_seq = excluded.given_seq,
        given_at = CASE WHEN ${own} = 1 AND project_handles.freed_by IS excluded.freed_by
          THEN project_handles.given_at ELSE excluded.given_at END,
        taken_at = excluded.taken_at, freed_at = NULL, freed_by = excluded.freed_by`
  }

  giveHandle(
    sessionId: string,
    order = handleOrder(sessionId),
    { holding, now = Date.now(), cooldown = handleCooldown }: HandleOptions = {},
  ): string {
    return this.transaction(() => {
      const projectId = this.projectOfSession(sessionId)
      if (projectId === undefined) throw new DomainError("NOT_FOUND", "Session not found")
      const pool = this.pool(projectId)
      const handle = nextHandle({
        order,
        pool,
        held: this.held(projectId, holding),
        open: column(
          this.queries.all`SELECT handle FROM terminals WHERE session_id = ${sessionId}`,
        ),
        now,
        cooldown,
      })
      this.hold(projectId, handle, now)
      return handle
    })
  }

  claimHandle(
    sessionId: string,
    handle: string,
    terminalId: string,
    { holding, now = Date.now(), cooldown = handleCooldown }: HandleOptions = {},
  ): boolean {
    return this.transaction(() => {
      const projectId = this.projectOfSession(sessionId)
      if (projectId === undefined) return false
      const pool = this.pool(projectId)
      const held = this.held(projectId, holding)
      if (!claimable(handle, { pool, held, now, cooldown }, terminalId)) return false
      this.hold(projectId, handle, now, terminalId)
      return true
    })
  }

  releaseHandle(sessionId: string, handle: string, terminalId: string, now = Date.now()): void {
    const projectId = this.projectOfSession(sessionId)
    if (projectId !== undefined) this.free(projectId, handle, terminalId, now)
  }

  // A terminal freeing its handle again (its row went, then its record let go) leaves it
  // resting from the first time: the cooldown doesn't start over.
  private free(projectId: string, handle: string, terminalId: string, now: number): void {
    void this.queries.run`
      UPDATE project_handles SET freed_by = ${terminalId},
        freed_at = CASE WHEN freed_at IS NOT NULL AND freed_by IS ${terminalId}
          THEN freed_at ELSE ${now} END
      WHERE project_id = ${projectId} AND handle = ${handle}`
  }

  handleGivenAt(sessionId: string, handle: string): number | undefined {
    return (
      this.queries.get`
        SELECT p.given_at FROM project_handles p JOIN sessions s ON s.project_id = p.project_id
        WHERE s.id = ${sessionId} AND p.handle = ${handle}` as { given_at: number } | undefined
    )?.given_at
  }

  renameTerminal(terminalId: string, title: string | null): boolean {
    const result = this.queries
      .run`UPDATE terminals SET person_title = ${title} WHERE id = ${terminalId}`
    return result.changes > 0
  }

  terminalIdentity(terminalId: string): TerminalIdentity | undefined {
    const row = this.queries.get`
      SELECT handle, person_title, opener_title, opener_handle, murmur_title, own_title, summary,
        opener_terminal, lead_terminal
      FROM terminals WHERE id = ${terminalId}
    ` as (NamingRow & Pick<TerminalRow, "handle" | "opener_terminal" | "lead_terminal">) | undefined
    return (
      row && {
        handle: row.handle,
        naming: namingOf(row),
        openedBy: row.opener_terminal,
        ledBy: row.lead_terminal,
      }
    )
  }

  /**
   * Saves what restores the terminal; `transcript` is left as it is when omitted. `ran` is the
   * runner's own flag, written on insert and never lowered from 1 by a save.
   */
  saveTerminal(terminal: TerminalToSave & { readonly ran?: boolean }): void {
    const ran = terminal.ran ? 1 : 0
    const agents = JSON.stringify(terminal.agents)
    // Strictly increasing, so saves in the same millisecond still sort by recency.
    const now = Math.max(Date.now(), this.lastSave + 0.001)
    this.lastSave = now
    const { handle, naming, openedBy, ledBy, command, lastProgram } = terminal
    const { person } = naming
    const murmurTitle = naming.murmur?.title ?? null
    const { summary } = naming
    const openerTitle = naming.opener?.title ?? null
    const openerHandle = naming.opener?.by ?? null
    const ownTitle = naming.own?.title ?? null
    const work = terminal.work === null ? null : JSON.stringify(terminal.work)
    const interruptions = terminal.interruptions?.length
      ? JSON.stringify(terminal.interruptions)
      : null
    this.transaction(() => {
      const kept = this.holdsHandle(terminal.id, terminal.sessionId, handle, now)
      if (terminal.transcript === undefined)
        void this.queries.run`
        INSERT INTO terminals (id, session_id, cwd, agent_reports, prompted_at, saved_at, handle,
          handle_seq, handle_given_at, person_title, opener_title, opener_handle, murmur_title,
          own_title, summary, opener_terminal, lead_terminal, command, last_program, work,
          interruptions, ran)
        VALUES (${terminal.id}, ${terminal.sessionId}, ${terminal.cwd}, ${agents},
          ${terminal.promptedAt}, ${now}, ${handle}, ${kept.seq}, ${kept.at}, ${person},
          ${openerTitle}, ${openerHandle},
          ${murmurTitle}, ${ownTitle}, ${summary}, ${openedBy}, ${ledBy}, ${command},
          ${lastProgram}, ${work}, ${interruptions}, ${ran})
        ON CONFLICT (id) DO UPDATE SET session_id = excluded.session_id, cwd = excluded.cwd,
          agent_reports = excluded.agent_reports, prompted_at = excluded.prompted_at,
          saved_at = excluded.saved_at, handle = excluded.handle,
          handle_seq = CASE WHEN terminals.handle = excluded.handle AND
            (SELECT project_id FROM sessions WHERE id = terminals.session_id) IS
            (SELECT project_id FROM sessions WHERE id = excluded.session_id)
            THEN terminals.handle_seq ELSE excluded.handle_seq END,
          handle_given_at = CASE WHEN terminals.handle = excluded.handle AND
            (SELECT project_id FROM sessions WHERE id = terminals.session_id) IS
            (SELECT project_id FROM sessions WHERE id = excluded.session_id)
            THEN terminals.handle_given_at ELSE excluded.handle_given_at END,
          person_title = excluded.person_title, opener_title = excluded.opener_title,
          opener_handle = excluded.opener_handle,
          murmur_title = excluded.murmur_title, own_title = excluded.own_title,
          summary = excluded.summary, opener_terminal = excluded.opener_terminal,
          lead_terminal = excluded.lead_terminal, command = excluded.command,
          last_program = excluded.last_program, work = excluded.work,
          interruptions = excluded.interruptions, ran = max(ran, excluded.ran)
      `
      else
        void this.queries.run`
        INSERT INTO terminals (id, session_id, cwd, agent_reports, prompted_at, transcript, saved_at,
          handle, handle_seq, handle_given_at, person_title, opener_title, opener_handle,
          murmur_title, own_title, summary, opener_terminal, lead_terminal, command, last_program,
          work, interruptions, ran)
        VALUES (${terminal.id}, ${terminal.sessionId}, ${terminal.cwd}, ${agents},
          ${terminal.promptedAt}, ${terminal.transcript}, ${now}, ${handle}, ${kept.seq},
          ${kept.at}, ${person},
          ${openerTitle}, ${openerHandle}, ${murmurTitle}, ${ownTitle}, ${summary}, ${openedBy},
          ${ledBy},
          ${command}, ${lastProgram}, ${work}, ${interruptions}, ${ran})
        ON CONFLICT (id) DO UPDATE SET session_id = excluded.session_id, cwd = excluded.cwd,
          agent_reports = excluded.agent_reports, prompted_at = excluded.prompted_at,
          transcript = excluded.transcript, saved_at = excluded.saved_at,
          handle = excluded.handle, handle_seq = CASE WHEN terminals.handle = excluded.handle AND
            (SELECT project_id FROM sessions WHERE id = terminals.session_id) IS
            (SELECT project_id FROM sessions WHERE id = excluded.session_id)
            THEN terminals.handle_seq ELSE excluded.handle_seq END,
          handle_given_at = CASE WHEN terminals.handle = excluded.handle AND
            (SELECT project_id FROM sessions WHERE id = terminals.session_id) IS
            (SELECT project_id FROM sessions WHERE id = excluded.session_id)
            THEN terminals.handle_given_at ELSE excluded.handle_given_at END,
          person_title = excluded.person_title,
          opener_title = excluded.opener_title, opener_handle = excluded.opener_handle,
          murmur_title = excluded.murmur_title, own_title = excluded.own_title,
          summary = excluded.summary,
          opener_terminal = excluded.opener_terminal,
          lead_terminal = excluded.lead_terminal, command = excluded.command,
          last_program = excluded.last_program, work = excluded.work,
          interruptions = excluded.interruptions, ran = max(ran, excluded.ran)
      `
      if (kept.left) this.free(kept.left.projectId, kept.left.handle, terminal.id, now)
    })
  }

  /**
   * Makes the project of the session hold the handle for the terminal, a saved one's own
   * unless it moved or took another: its place in the order the handles were given and
   * when, for the row; and the handle it left, if it left one, for `saveTerminal` to free.
   * A handle no create drew (one saved directly) is given now.
   */
  private holdsHandle(terminalId: string, sessionId: string, handle: string, now: number) {
    const projectId = this.projectOfSession(sessionId)
    const had = this.queries.get`
      SELECT t.handle, s.project_id AS projectId
      FROM terminals t JOIN sessions s ON s.id = t.session_id WHERE t.id = ${terminalId}` as
      | { handle: string; projectId: string }
      | undefined
    const left = had && (had.handle !== handle || had.projectId !== projectId) ? had : undefined
    if (projectId === undefined) return { seq: 0, at: 0, left }
    const pooled = this.queries.get`
      SELECT freed_at, freed_by FROM project_handles
      WHERE project_id = ${projectId} AND handle = ${handle}` as
      | { freed_at: number | null; freed_by: string | null }
      | undefined
    // The row already holds it, or a give or claim did: nothing to take. A handle resting for
    // another terminal is refused within its cooldown (no path saves one: a create gives or
    // claims first), and given afresh after it, with a new place in the order and time.
    const holding = had !== undefined && !left
    if (!pooled) this.hold(projectId, handle, now)
    else if (pooled.freed_at !== null && !holding && pooled.freed_by !== terminalId) {
      if (now - pooled.freed_at < handleCooldown)
        throw new DomainError("CONFLICT", "That handle is resting for another terminal.")
      this.hold(projectId, handle, now)
    } else if (pooled.freed_at !== null)
      void this.queries.run`
        UPDATE project_handles SET freed_at = NULL
        WHERE project_id = ${projectId} AND handle = ${handle}`
    const row = this.queries.get`
      SELECT given_seq, given_at FROM project_handles
      WHERE project_id = ${projectId} AND handle = ${handle}` as {
      given_seq: number
      given_at: number
    }
    return { seq: row.given_seq, at: row.given_at, left }
  }

  saveTerminals(terminals: readonly (TerminalToSave & { readonly ran?: boolean })[]): void {
    this.transaction(() => {
      for (const terminal of terminals) this.saveTerminal(terminal)
    })
  }

  /** Whether a line was ever entered in the terminal; false for one not kept. */
  terminalRan(terminalId: string): boolean {
    const row = this.queries.get`SELECT ran FROM terminals WHERE id = ${terminalId}` as
      | { ran: number }
      | undefined
    return row?.ran === 1
  }

  // Its handle starts to rest as the row goes; a record still closing holds it till then.
  removeTerminal(terminalId: string): void {
    this.forget(() =>
      this.transaction(() => {
        const had = this.queries.get`
          SELECT t.handle, s.project_id AS projectId
          FROM terminals t JOIN sessions s ON s.id = t.session_id WHERE t.id = ${terminalId}` as
          | { handle: string; projectId: string }
          | undefined
        void this.queries.run`DELETE FROM terminals WHERE id = ${terminalId}`
        if (had) this.free(had.projectId, had.handle, terminalId, Date.now())
      }),
    )
  }

  forgetAgent(agent: AgentName): void {
    this.forget(() => {
      const rows = this.queries.all`SELECT id, agent_reports FROM terminals` as Pick<
        TerminalRow,
        "id" | "agent_reports"
      >[]
      for (const row of rows) {
        const { [agent]: forgotten, ...rest } = agentsOf(row.agent_reports)
        if (forgotten)
          void this.queries
            .run`UPDATE terminals SET agent_reports = ${JSON.stringify(rest)} WHERE id = ${row.id}`
      }
    })
  }

  clearTranscripts(): void {
    this.forget(() => {
      void this.queries.run`UPDATE terminals SET transcript = NULL`
      void this.queries.run`UPDATE closed_terminals SET transcript = NULL`
    })
  }

  /**
   * Forgets every transcript that is not shaped as a sealed one, `prefix` then at least
   * `minChars` characters of base64, a multiple of four: a copy saved unsealed, which may
   * hold what was never masked, must not outlive the start that finds it. Only the first
   * `checkedChars` are matched against base64's alphabet, as matching all of a full
   * transcript at every start takes about 10 ms each; plain terminal output has a space,
   * a dot or a line break long before that. Scrubbed at once when any went, not a second
   * later.
   */
  forgetUnsealed({
    prefix,
    minChars,
  }: {
    readonly prefix: string
    readonly minChars: number
  }): void {
    const result = forgetUnsealedRows(this.database, { prefix, minChars })
    if (result.changes > 0) this.scrub()
  }

  /**
   * Deletes what people saved, which may hold secrets, so that it stays nowhere but in
   * pages `secure_delete` overwrote: the write-ahead log keeps the old pages until a
   * checkpoint, so one moves the log into the database and empties it. It runs about a
   * second later, once for whatever was forgotten meanwhile, as a checkpoint flushes the
   * disk and each one would hold the runner up, and at the latest as the store closes.
   */
  private forget<T>(work: () => T): T {
    const result = work()
    this.scrubbing ??= setTimeout(() => this.scrub(), this.scrubMs)
    this.scrubbing.unref()
    return result
  }

  private scrub(): void {
    clearTimeout(this.scrubbing)
    this.scrubbing = undefined
    if (!this.database.isOpen) return
    // From a timer, nothing would catch it: a full disk's failure leaves the frames in
    // the log until the next checkpoint, SQLite's own included, and the runner running.
    try {
      this.database.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    } catch (error) {
      log.error(
        "store.scrub-failed",
        "Novadeck could not scrub deleted content from its store's log",
        {
          err: error,
        },
      )
    }
  }

  entries(): StoredEntry[] {
    const rows = this.queries.all`SELECT id, record FROM inbox_entries ORDER BY at` as {
      id: string
      record: string
    }[]
    // One unreadable row is skipped, so it can't empty every entry.
    return rows.flatMap(({ id, record }) => {
      try {
        return [JSON.parse(record) as StoredEntry]
      } catch (error) {
        log.error("inbox.read-failed", `Novadeck could not read its Inbox entry ${id}`, {
          data: { id },
          err: error,
        })
        return []
      }
    })
  }

  saveEntry(entry: StoredEntry, report?: LogWrite): void {
    if (!report) {
      this.writeEntry(entry)
      return
    }
    // The entry and its log row are saved together or not at all.
    this.transaction(() => {
      this.writeEntry(entry)
      this.writeReport(report)
    })
  }

  private writeEntry(entry: StoredEntry): void {
    void this.queries.run`INSERT INTO inbox_entries (id, project_id, terminal_id, at, record)
      VALUES (${entry.id}, ${entry.projectId}, ${entry.terminalId}, ${entry.at}, ${JSON.stringify(entry)})
      ON CONFLICT (id) DO UPDATE SET record = excluded.record`
  }

  saveEntries(entries: readonly StoredEntry[]): void {
    this.transaction(() => {
      for (const entry of entries) this.saveEntry(entry)
    })
  }

  answerEntry(entry: StoredEntry, message: Message): void {
    this.transaction(() => {
      this.saveMessage(message)
      this.saveEntry(entry)
    })
  }

  removeEntries(ids: readonly string[], reportIds: readonly string[] = []): void {
    this.forget(() =>
      this.transaction(() => {
        for (const id of ids) void this.queries.run`DELETE FROM inbox_entries WHERE id = ${id}`
        for (const id of reportIds) void this.queries.run`DELETE FROM report_log WHERE id = ${id}`
      }),
    )
  }

  /** Every log row but its body, of agents this build knows (a newer build's stay for it). */
  reports(): LoggedReport[] {
    const rows = this.queries.all`
      SELECT id, project_id, terminal_id, agent, agent_session, kind, at, from_at, subject,
        outcome, text, pr
      FROM report_log ORDER BY at` as ReportRow[]
    return rows
      .filter((row) => isAgentName(row.agent))
      .map((row) => ({
        id: row.id,
        projectId: row.project_id,
        terminalId: row.terminal_id,
        agent: row.agent as AgentName,
        sessionId: row.agent_session,
        kind: row.kind,
        at: row.at,
        from: row.from_at,
        subject: row.subject,
        outcome: row.outcome,
        text: row.text,
        pr: row.pr,
      }))
  }

  /** Saves log rows in one transaction; a row's body stays as it was where `body` is null. */
  saveReports(writes: readonly LogWrite[]): void {
    this.transaction(() => {
      for (const write of writes) this.writeReport(write)
    })
  }

  private writeReport({ row, body }: LogWrite): void {
    void this.queries.run`
      INSERT INTO report_log (id, project_id, terminal_id, agent, agent_session, kind, at,
        from_at, subject, outcome, text, pr, body)
      VALUES (${row.id}, ${row.projectId}, ${row.terminalId}, ${row.agent}, ${row.sessionId},
        ${row.kind}, ${row.at}, ${row.from}, ${row.subject}, ${row.outcome}, ${row.text},
        ${row.pr}, ${body})
      ON CONFLICT (id) DO UPDATE SET terminal_id = excluded.terminal_id,
        agent_session = excluded.agent_session, at = excluded.at, from_at = excluded.from_at,
        subject = excluded.subject, outcome = excluded.outcome, text = excluded.text,
        pr = excluded.pr, body = coalesce(excluded.body, report_log.body)`
  }

  removeReports(ids: readonly string[]): void {
    this.forget(() =>
      this.transaction(() => {
        for (const id of ids) void this.queries.run`DELETE FROM report_log WHERE id = ${id}`
      }),
    )
  }

  reportBodies(ids: readonly string[]): ReadonlyMap<string, string> {
    if (ids.length === 0) return new Map()
    const rows = this.queries.all`
      SELECT id, body FROM report_log
      WHERE body IS NOT NULL AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))` as {
      id: string
      body: string
    }[]
    return new Map(rows.map(({ id, body }) => [id, body]))
  }

  /**
   * Every message kept, but those to an agent this build doesn't know, which a newer build
   * may have sent: they stay in the store for it, and out of this build's threads.
   */
  messages(): Message[] {
    return (this.queries.all`SELECT * FROM messages ORDER BY sent_at` as MessageRow[])
      .filter((row) => isAgentName(row.to_agent) || row.to_runner !== null)
      .map(messageOf)
  }

  saveMessage(message: Message): void {
    const { from, to } = message
    const kind = kindOf(from)
    // Only an agent's has a thread and a sender of its own (see `messageOf`).
    const agent = from.kind === "agent" ? from : null
    const { handed } = message
    void this.queries.run`
      INSERT INTO messages (id, project_id, thread_id, hop, from_kind, from_terminal, from_handle,
        from_agent, from_agent_session, to_terminal, to_handle, to_agent, to_agent_session, text,
        sent_at, state, delivered_at, notified, stopped, from_lead, to_lead, response,
        from_project_word, to_project_word, from_runner, to_runner, accepted_at, remote_state,
        remote_gone)
      VALUES (${message.id}, ${message.projectId}, ${agent ? message.thread : null}, ${message.hop},
        ${kind}, ${agent ? agent.terminalId : null}, ${agent ? agent.handle : null},
        ${agent ? agent.agent : null}, ${agent ? agent.sessionId : null}, ${to.terminalId},
        ${to.handle}, ${to.agent}, ${to.sessionId}, ${message.text}, ${message.sentAt},
        ${message.state}, ${message.deliveredAt}, ${message.notified ? 1 : 0},
        ${message.stopped ? 1 : 0}, ${message.fromLead ? 1 : 0}, ${message.toLead ? 1 : 0},
        ${message.response ? JSON.stringify(message.response) : null},
        ${agent?.project ?? null}, ${agent ? (to.project ?? null) : null},
        ${agent?.runner ?? null}, ${to.runner ?? null}, ${handed?.acceptedAt ?? null},
        ${handed?.state ?? null}, ${handed?.gone ?? null})
      ON CONFLICT (id) DO UPDATE SET to_agent_session = excluded.to_agent_session, state = excluded.state,
        delivered_at = excluded.delivered_at, notified = excluded.notified,
        stopped = excluded.stopped, response = excluded.response,
        accepted_at = excluded.accepted_at, remote_state = excluded.remote_state,
        remote_gone = excluded.remote_gone
    `
  }

  removeMessages(ids: readonly string[]): void {
    this.forget(() => {
      for (const id of ids) void this.queries.run`DELETE FROM messages WHERE id = ${id}`
    })
  }

  threads(): Thread[] {
    return (this.queries.all`SELECT * FROM message_threads` as ThreadRow[]).map((row) => ({
      id: row.id,
      between: [row.first_terminal, row.second_terminal],
      projects: [row.first_project, row.second_project],
      hops: row.hops,
      heldFrom: row.held_from,
      heldFor: row.held_for,
      lastAt: row.last_at,
      stoppedAt: row.stopped_at,
      ...(row.link_thread !== null && {
        link: {
          thread: row.link_thread,
          runner: row.peer_runner ?? "",
          project: row.peer_project ?? "",
          word: row.peer_project_word ?? "",
          pending: pendingOf(row.pending),
        },
      }),
    }))
  }

  saveThread(thread: Thread): void {
    const [first, second] = thread.between
    const [firstProject, secondProject] = thread.projects
    const { link } = thread
    void this.queries.run`
      INSERT INTO message_threads (id, first_terminal, second_terminal, first_project, second_project, hops, held_from, held_for, last_at, stopped_at,
        link_thread, peer_runner, peer_project, peer_project_word, pending)
      VALUES (${thread.id}, ${first}, ${second}, ${firstProject}, ${secondProject}, ${thread.hops},
        ${thread.heldFrom}, ${thread.heldFor}, ${thread.lastAt}, ${thread.stoppedAt},
        ${link?.thread ?? null}, ${link?.runner ?? null}, ${link?.project ?? null},
        ${link?.word ?? null}, ${link && link.pending.length > 0 ? JSON.stringify(link.pending) : null})
      ON CONFLICT (id) DO UPDATE SET hops = excluded.hops, held_from = excluded.held_from,
        held_for = excluded.held_for, last_at = excluded.last_at, stopped_at = excluded.stopped_at,
        link_thread = excluded.link_thread, pending = excluded.pending
    `
  }

  removeThreads(ids: readonly string[]): void {
    this.forget(() => {
      for (const id of ids) void this.queries.run`DELETE FROM message_threads WHERE id = ${id}`
    })
  }

  messagingPaused(): boolean {
    return this.settings.messagingPaused()
  }

  pauseMessaging(paused: boolean): void {
    this.settings.pauseMessaging(paused)
  }

  /**
   * Takes murmur's title from every kept terminal, as murmur is turned off or uninstalled,
   * and from the disk; the ids it took it from.
   */
  clearMurmurTitles(): readonly string[] {
    const rows = this.forget(() => {
      void this.queries
        .run`UPDATE closed_terminals SET murmur_title = NULL WHERE murmur_title IS NOT NULL`
      return this.queries.all`
        UPDATE terminals SET murmur_title = NULL WHERE murmur_title IS NOT NULL RETURNING id
      `
    }) as { id: string }[]
    return rows.map(({ id }) => id)
  }

  insertClosed(record: ClosedRecord): void {
    const { naming } = record
    const interruptions = record.interruptions.length ? JSON.stringify(record.interruptions) : null
    void referencing("NOT_FOUND", () =>
      // A row replaced leaves its transcript in free pages and the log.
      this.forget(
        () => this.queries.run`
        INSERT OR REPLACE INTO closed_terminals (id, project_id, session_id, handle, agent, cwd,
          agent_reports, transcript, person_title, opener_title, murmur_title, own_title, summary,
          command, last_program, interruptions, closed_at, closed_by)
        VALUES (${record.id}, ${record.projectId}, ${record.sessionId}, ${record.handle},
          ${record.agent}, ${record.cwd}, ${JSON.stringify(record.agents)}, ${record.transcript},
          ${naming.person}, ${naming.opener?.title ?? null}, ${naming.murmur?.title ?? null},
          ${naming.own?.title ?? null}, ${naming.summary}, ${record.command},
          ${record.lastProgram}, ${interruptions}, ${record.closedAt}, ${record.closedBy})`,
      ),
    )
  }

  closed(projectId: string): ListedClosed[] {
    const rows = this.queries.all`
      SELECT id, project_id, session_id, handle, agent, cwd, agent_reports, person_title,
        opener_title, murmur_title, own_title, summary, command, last_program, interruptions,
        closed_at, closed_by
      FROM closed_terminals WHERE project_id = ${projectId}
      ORDER BY closed_at DESC, rowid DESC`
    return (rows as Omit<ClosedRow, "transcript">[]).map(closedOf)
  }

  /** The folders of the terminals in History that an agent ran in, of every project. */
  closedAgentFolders(): string[] {
    const rows = this.queries.all`
      SELECT DISTINCT cwd FROM closed_terminals WHERE agent IS NOT NULL` as { cwd: string }[]
    return rows.map(({ cwd }) => cwd)
  }

  closedTerminal(id: string): ClosedRecord | undefined {
    const row = this.queries.get`SELECT * FROM closed_terminals WHERE id = ${id}` as
      | ClosedRow
      | undefined
    return row && { ...closedOf(row), transcript: row.transcript }
  }

  removeClosed(id: string): boolean {
    return (
      this.forget(() => this.queries.run`DELETE FROM closed_terminals WHERE id = ${id}`).changes > 0
    )
  }

  pruneClosed(before: number): string[] {
    const rows = this.forget(
      () => this.queries.all`DELETE FROM closed_terminals WHERE closed_at < ${before} RETURNING id`,
    ) as { id: string }[]
    return rows.map(({ id }) => id)
  }

  insertWorktree(record: WorktreeRecord): void {
    void referencing(
      "NOT_FOUND",
      () =>
        this.queries.run`
        INSERT INTO worktrees (path, common_dir, branch, base, project_id, terminal_id,
          adopted, branch_made, created_at)
        VALUES (${record.path}, ${record.commonDir}, ${record.branch}, ${record.base},
          ${record.projectId}, ${record.terminalId}, ${record.adopted ? 1 : 0}, ${record.branchMade ? 1 : 0},
          ${record.createdAt})`,
    )
  }

  setWorktreeOwner(path: string, terminalId: string): boolean {
    return (
      this.queries.run`UPDATE worktrees SET terminal_id = ${terminalId} WHERE path = ${path}`
        .changes > 0
    )
  }

  orphanWorktree(path: string): boolean {
    return (
      this.queries.run`UPDATE worktrees SET terminal_id = NULL WHERE path = ${path}`.changes > 0
    )
  }

  worktreesOfProject(projectId: string): WorktreeRecord[] {
    const rows = this.queries.all`
      SELECT * FROM worktrees WHERE project_id = ${projectId} ORDER BY created_at, rowid`
    return (rows as WorktreeRow[]).map(worktreeOf)
  }

  worktreesOfTerminal(terminalId: string): WorktreeRecord[] {
    const rows = this.queries.all`
      SELECT * FROM worktrees WHERE terminal_id = ${terminalId} ORDER BY created_at, rowid`
    return (rows as WorktreeRow[]).map(worktreeOf)
  }

  /**
   * The approvals kept, oldest first. Those whose asking terminal closed for good go first, and
   * one that doesn't read as a request any more is let go.
   */
  keptApprovals(): KeptApproval[] {
    void this.queries
      .run`DELETE FROM approvals WHERE from_terminal NOT IN (SELECT id FROM terminals)`
    const rows = this.queries.all`SELECT * FROM approvals ORDER BY at, rowid` as ApprovalRow[]
    const kept: KeptApproval[] = []
    for (const row of rows) {
      const approval = keptApprovalOf(row)
      if (approval) kept.push(approval)
      else void this.queries.run`DELETE FROM approvals WHERE request_id = ${row.request_id}`
    }
    return kept
  }

  keepApproval(approval: KeptApproval): void {
    const { requestId, from, terminalId, sessionId, stage, at } = approval
    const action = JSON.stringify(approval.action)
    const call = JSON.stringify(approval.call)
    const why = approval.why ?? null
    void this.queries.run`
      INSERT INTO approvals (request_id, from_terminal, terminal_id, session_id, action, why,
        stage, at, call)
      VALUES (${requestId}, ${from}, ${terminalId}, ${sessionId}, ${action}, ${why}, ${stage},
        ${at}, ${call})
      ON CONFLICT (request_id) DO UPDATE SET why = excluded.why, stage = excluded.stage`
  }

  dropApproval(requestId: string): void {
    void this.queries.run`DELETE FROM approvals WHERE request_id = ${requestId}`
  }

  worktrees(): WorktreeRecord[] {
    const rows = this.queries.all`SELECT * FROM worktrees ORDER BY created_at, rowid`
    return (rows as WorktreeRow[]).map(worktreeOf)
  }

  /** Whether a terminal is saved, or kept in History: a worktree it owns still has an owner. */
  terminalExists(terminalId: string): boolean {
    return (
      this.queries.get`SELECT 1 AS found FROM terminals WHERE id = ${terminalId}` !== undefined ||
      this.queries.get`SELECT 1 AS found FROM closed_terminals WHERE id = ${terminalId}` !==
        undefined
    )
  }

  /** Whether a terminal is closed into History (and not yet pruned or restored). */
  closedExists(terminalId: string): boolean {
    return (
      this.queries.get`SELECT 1 AS found FROM closed_terminals WHERE id = ${terminalId}` !==
      undefined
    )
  }

  worktree(path: string): WorktreeRecord | undefined {
    const row = this.queries.get`SELECT * FROM worktrees WHERE path = ${path}` as
      | WorktreeRow
      | undefined
    return row && worktreeOf(row)
  }

  removeWorktree(path: string): boolean {
    return this.queries.run`DELETE FROM worktrees WHERE path = ${path}`.changes > 0
  }

  item(itemId: string): ItemRecord | undefined {
    const row = this.queries.get`SELECT * FROM companion_items WHERE id = ${itemId}` as
      | ItemRow
      | undefined
    return row && itemOf(row)
  }

  items(sessionId?: string): ItemRecord[] {
    const rows =
      sessionId === undefined
        ? this.queries.all`SELECT * FROM companion_items ORDER BY shown_at, rowid`
        : this.queries.all`
          SELECT * FROM companion_items WHERE session_id = ${sessionId} ORDER BY shown_at, rowid`
    return (rows as ItemRow[]).map(itemOf)
  }

  barItems(terminalId: string): ItemRecord[] {
    const rows = this.queries.all`
      SELECT * FROM companion_items WHERE terminal_id = ${terminalId} ORDER BY shown_at, rowid`
    return (rows as ItemRow[]).map(itemOf)
  }

  itemsAt(sessionId: string, pointerKey: string): ItemRecord[] {
    const rows = this.queries.all`
      SELECT * FROM companion_items WHERE session_id = ${sessionId} AND pointer_key = ${pointerKey}
      ORDER BY shown_at, rowid`
    return (rows as ItemRow[]).map(itemOf)
  }

  window(windowId: string): WindowRecord | undefined {
    const row = this.queries.get`
      SELECT w.id, w.session_id, w.home, w.person_title, i.id AS item_id, i.name AS item_name
      FROM companion_windows w JOIN companion_items i ON i.window_id = w.id
      WHERE w.id = ${windowId}
    ` as WindowRow | undefined
    return row && windowOf(row)
  }

  windows(sessionId?: string): WindowRecord[] {
    const rows =
      sessionId === undefined
        ? this.queries.all`
          SELECT w.id, w.session_id, w.home, w.person_title, i.id AS item_id, i.name AS item_name
          FROM companion_windows w JOIN companion_items i ON i.window_id = w.id
          ORDER BY w.created_at, w.rowid`
        : this.queries.all`
          SELECT w.id, w.session_id, w.home, w.person_title, i.id AS item_id, i.name AS item_name
          FROM companion_windows w JOIN companion_items i ON i.window_id = w.id
          WHERE w.session_id = ${sessionId} ORDER BY w.created_at, w.rowid`
    return (rows as WindowRow[]).map(windowOf)
  }

  /** Adds or changes an item; TERMINAL_NOT_FOUND when its terminal or session is gone. */
  saveItem(item: ItemRecord): void {
    const { plan, lines, from, compare } = item
    referencing(
      "TERMINAL_NOT_FOUND",
      () => this.queries.run`
      INSERT INTO companion_items (id, session_id, terminal_id, window_id, pointer_key, kind, path,
        url, lines_from, lines_to, plan_agent, plan_agent_session, plan_actor, plan_format, name,
        detail, secret, shown_by, from_terminal, from_handle, version, open_asked, shown_at,
        observed_at, compare_base, compare_head)
      VALUES (${item.id}, ${item.sessionId}, ${item.terminalId}, ${item.windowId},
        ${item.pointerKey}, ${item.kind}, ${item.path}, ${item.url}, ${lines?.from ?? null},
        ${lines?.to ?? null}, ${plan?.agent ?? null}, ${plan?.session ?? null},
        ${plan ? (plan.actor ?? "") : null}, ${plan?.format ?? null}, ${item.name},
        ${item.detail}, ${item.secret ? 1 : 0}, ${item.by}, ${from?.terminalId ?? null}, ${from?.handle ?? null},
        ${item.version}, ${item.openAsked ? 1 : 0}, ${item.shownAt}, ${item.observedAt},
        ${compare?.base ?? null}, ${compare?.head ?? null})
      ON CONFLICT (id) DO UPDATE SET terminal_id = excluded.terminal_id,
        window_id = excluded.window_id, pointer_key = excluded.pointer_key, kind = excluded.kind,
        path = excluded.path, url = excluded.url, lines_from = excluded.lines_from,
        lines_to = excluded.lines_to, plan_agent = excluded.plan_agent,
        plan_agent_session = excluded.plan_agent_session, plan_actor = excluded.plan_actor,
        plan_format = excluded.plan_format, name = excluded.name, detail = excluded.detail,
        secret = excluded.secret, shown_by = excluded.shown_by,
        from_terminal = excluded.from_terminal, from_handle = excluded.from_handle,
        version = excluded.version, open_asked = excluded.open_asked, shown_at = excluded.shown_at,
        observed_at = excluded.observed_at, compare_base = excluded.compare_base,
        compare_head = excluded.compare_head
    `,
    )
  }

  /** TERMINAL_NOT_FOUND when the terminal is not kept. */
  dockItem(itemId: string, terminalId: string): Placed {
    // An item docked where one with its pointer was replaces it, deleting its content.
    return this.forget(() =>
      this.transaction(() => {
        const item = this.item(itemId)
        if (!item) throw new DomainError("NOT_FOUND", "Item not found")
        const left = item.windowId === null ? undefined : this.window(item.windowId)
        const row = this.queries.get`
        SELECT * FROM companion_items
        WHERE terminal_id = ${terminalId} AND pointer_key = ${item.pointerKey} AND id <> ${itemId}
      ` as ItemRow | undefined
        if (row) void this.queries.run`DELETE FROM companion_items WHERE id = ${row.id}`
        referencing(
          "TERMINAL_NOT_FOUND",
          () => this.queries.run`
          UPDATE companion_items SET terminal_id = ${terminalId}, window_id = NULL
          WHERE id = ${itemId}`,
        )
        if (left) void this.queries.run`DELETE FROM companion_windows WHERE id = ${left.id}`
        return { item: this.item(itemId)!, left, replaced: row && itemOf(row) }
      }),
    )
  }

  undockItem(itemId: string, window: { readonly id: string; readonly createdAt: number }): Placed {
    return this.transaction(() => {
      const item = this.item(itemId)
      if (!item) throw new DomainError("NOT_FOUND", "Item not found")
      if (this.queries.get`SELECT 1 FROM companion_windows WHERE id = ${window.id}`)
        throw new DomainError("CONFLICT", "Window id is already taken")
      const left = item.windowId === null ? undefined : this.window(item.windowId)
      // Its session gone, so is the item.
      referencing(
        "NOT_FOUND",
        () => this.queries.run`
          INSERT INTO companion_windows (id, session_id, home, created_at)
          VALUES (${window.id}, ${item.sessionId}, 'undocked', ${window.createdAt})`,
      )
      void this.queries.run`
        UPDATE companion_items SET terminal_id = NULL, window_id = ${window.id} WHERE id = ${itemId}`
      if (left) void this.queries.run`DELETE FROM companion_windows WHERE id = ${left.id}`
      return { item: this.item(itemId)!, left, replaced: undefined }
    })
  }

  /**
   * Makes a session's project window and the item it holds, together or not at all.
   * NOT_FOUND when its session is gone, CONFLICT when the window id is taken or the session
   * has a project window already.
   */
  addProjectItem(
    window: { readonly id: string; readonly createdAt: number },
    item: ItemRecord,
  ): void {
    this.transaction(() => {
      try {
        referencing(
          "NOT_FOUND",
          () => this.queries.run`
            INSERT INTO companion_windows (id, session_id, home, created_at)
            VALUES (${window.id}, ${item.sessionId}, 'project', ${window.createdAt})`,
        )
      } catch (error) {
        // SQLITE_CONSTRAINT_PRIMARYKEY, or _UNIQUE for the one project window of a session.
        const code = (error as { errcode?: unknown } | undefined)?.errcode
        if (code === 1555 || code === 2067)
          throw new DomainError("CONFLICT", "The window already exists")
        throw error
      }
      this.saveItem(item)
    })
  }

  removeItem(itemId: string): { item: ItemRecord; window: WindowRecord | undefined } | undefined {
    return this.forget(() =>
      this.transaction(() => {
        const item = this.item(itemId)
        if (!item) return undefined
        const window = item.windowId === null ? undefined : this.window(item.windowId)
        // A window goes with its item, which its own deletion takes along.
        if (window) void this.queries.run`DELETE FROM companion_windows WHERE id = ${window.id}`
        else void this.queries.run`DELETE FROM companion_items WHERE id = ${itemId}`
        return { item, window }
      }),
    )
  }

  renameWindow(windowId: string, title: string | null): boolean {
    const result = this.queries
      .run`UPDATE companion_windows SET person_title = ${title} WHERE id = ${windowId}`
    return result.changes > 0
  }

  /** Runs `work` as one transaction, undone whole when it throws (or as part of the one running). */
  private transaction<T>(work: () => T): T {
    // Inside one already: it ends with the outer one.
    if (this.database.isTransaction) return work()
    this.database.exec("BEGIN IMMEDIATE")
    try {
      const result = work()
      this.database.exec("COMMIT")
      return result
    } catch (error) {
      // SQLite ends the transaction itself after some failures, such as a full disk; its
      // own error is the one to tell, not that nothing was left to roll back.
      if (this.database.isTransaction) this.database.exec("ROLLBACK")
      throw error
    }
  }

  close(): void {
    // What was forgotten leaves the log before the store goes.
    if (this.scrubbing) this.scrub()
    if (this.database.isOpen) this.database.close()
  }
}
