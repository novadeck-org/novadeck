# The tour's narration: Nyx's voice-over

Every line the tour's caption box letters, as Nyx says it. Each line is one take, and the
caption shows the same words she says. `src/narration.test.ts` keeps this list and the tour's
code the same: a new or changed line comes here too, and gets a new take. How her lines are
written is in [VOICE.md](../../VOICE.md), "The tour".

## Making the takes

- **Her voice:** the saved Nyx voice from the owner's skits, in the owner's ElevenLabs Voices
  library (runner-skits, `skits/chirp/assets/voice/README.md`, has its ID and how it was made).
  Use the saved voice for every take: designing it again from the prompt makes a different voice.
- **The model:** Eleven v3, with its audio tags. Paste each take's text below as it stands: the
  tags in brackets say how she says it, and the words after them are the caption's, word for
  word. Don't change the words in ElevenLabs: change them here and in the code, or the caption
  and her voice say different things.
- **The plan:** Starter or above (it carries the commercial licence). MP3, 44.1 kHz.
- **The jokes:** lines marked ★ are the jokes. Make two or three takes of each, since the
  delivery makes or breaks them, and keep the best.
- **Files:** one file per line, named for its key: `start.mp3`, `files.cue.mp3`. Put them all
  in one folder, then run `node scripts/tour-voice/takes.ts <folder>`. It trims the silence
  around each take, brings them all to one loudness, and writes them to `src/voice/`, where the
  tour plays them. It also lists the lines with no take yet, files that match no line, and takes
  longer than their box stays on screen. A line with no take is shown and not spoken.
- **Length:** short and clipped, as in the skits, and under about 4 s. A newer box waits for her
  to finish the line she's on, so a long take holds the next beat back: a cue whose subject is
  already on screen, or a step the agents have moved past. `start` and `finish` show for 4 s; the
  other boxes stay until the person or the agents move on.
- **Pauses:** her full stops are the pauses. Don't add `...` or a pause tag: the caption
  doesn't have one.
- **The voice:** General American, never British. If a take drifts, record it again rather
  than fixing it in the edit.

A cue and its line can play back to back: the cue while the person goes to look, the line once
it's there. So a cue never says what its line says. Only the lines are spoken. The note under
the box (what to press, and where) stays text.

## The story

- [x] `start`: `[smug, offhand] That's your agent. It does the work. [smug] I talk.` ★
- [x] `run`: `[flat] It wants to run the game. [pointed] The yes is yours.`
- [x] `page.cue`: `[impatient] Your game's running. Go look.`
- [x] `page`: `[casual] Just the kit's showcase for now. [smug] Your game replaces it.`
- [x] `team.cue`: `[curious] New agents just opened. Take a look.`
- [x] `team`: `[proud] It hired its own team. [smug] One agent per part.`
- [x] `talk.cue`: `[suspicious] They're talking. Go listen.`
- [x] `talk`: `[impressed] They're talking to each other. [smug] No meeting needed.` ★
- [x] `ask`: `[curious] Your call. What game? [teasing] Make it a good one.`
- [x] `mate-ask`: `[curious] One of them waits on you. [smug] The rest keep working.`
- [x] `files.cue`: `[bored, bratty] Open your Files. I'll wait.` ★
- [x] `files`: `[quietly impressed] See the files blink? That's an agent, writing.`
- [x] `diff.cue`: `[teasing] The code's in. Want to read it?`
- [x] `diff`: `[smug] Every line it wrote. Nothing hidden.`
- [x] `first`: `[proud] First versions are in. [smug] Watch your page change.`
- [x] `test.cue`: `[curious] Another agent just joined. Go see.`
- [x] `test`: `[smug] A playtester. [teasing] It breaks your game before you do.` ★
- [x] `steer`: `[smug] It plays. [teasing] Now say what it becomes.`
- [x] `polish`: `[proud] Your call's in. [smug] Watch it grow.`
- [x] `finish`: `[casual] They're finishing it. [smug] Almost yours.`
- [x] `play.cue`: `[excited, hiding it] Your game's done. Go open it.`
- [x] `play`: `[proud] A whole team, one game. [warm] Go play.`
- [x] `closing`: `[warm] It's yours now, choomie. [teasing] Don't break it.` ★

A line marked `[ ]` has no take yet and shows as text until one is recorded. Once a take is in
`src/voice/`, tick the box and take its key out of `awaiting` in `src/voice.test.ts`.

## Off the story

What she says while something outside the story holds the tour up.

- [x] `screen`: `[impatient] It wants an answer first. [pointed] From you.`
- [x] `team-screen`: `[impatient] A teammate wants an answer first. [pointed] From you.`
- [x] `question`: `[curious] A teammate has a question for you.`
- [x] `permission`: `[serious for once] It's asking your permission. Read it first.`
- [x] `ended`: `[flat] Your agent stopped. [offended] Ugh. Rude.` ★
- [ ] `spent`: `[flat] Out of model time. [warm] The game's still yours.`
- [x] `left`: `[puzzled] What? It didn't even start.`
- [x] `left.team`: `[flat, unimpressed] A teammate quit.`

The act wipes ("Act 2, Your call") aren't spoken.

## Retired takes

Recorded for beats the tour no longer plays, removed from `src/voice/` with the team redesign
(git history keeps their files). Bring one back from there, under its key, if its beat returns.

- `shape.cue`: `[casual] Its first model's done. Have a look.` (the arena kit builds its
  characters in code: no model beat, 11-29)
- `shape`: `[proud] A model, made from nothing. [bossy] Go on. Spin it.`
- `play-model.cue`: `[excited, hiding it] Your model's done. Go open it.`
- `play-model`: `[proud] A whole team, one model. [warm] Yours.`
- `run`, as it was: `[flat] It wants to run the game. [sighs] Fine. Say yes.`
- `team.cue`, as it was: `[suspicious] New agents? Go find them.`
- `team`, as it was: `[impressed] Look. It hired its own help. [offended] Without asking me?`
- `page`, as it was: `[deadpan] There. Just a showcase. [dismissive] Wait for yours.`
- `talk`, as it was: `[smug] Agent to agent. [pointed] Not through me.`
- `finish`, as it was: `[relaxed] They're finishing it. [smug] Relax.`
- `question`, as it was: `[flat] A teammate has a question. [mock offended] Huh? For you, not me.` (rewritten with the owner, 11-28: she never grants the person's yes, never sounds surprised that Novadeck works, never guesses their mood, and adds no aside that says nothing)
- `closing`, as it was: `[warm] It's yours now. [teasing] Don't break it.` (the owner's one cyberpunk word, 11-28)
- `polish`, as it was: `[smug] Polishing now. [proud] See it change again.` (the team now builds
  the person's direction, not a polish of its own)
- `play`, as it was: `[proud] Three agents, one game. [warm] Go play.` (the team is four now)
- `play-model`, as it was: `[proud] Three agents, one model. [warm] Yours.`
- `page`, as it was: `[deadpan] There. Nothing in it yet. [dismissive] Give it time.` (the seed page
  now opens on a showcase)

## How the tour plays them

`src/voice.ts` plays a line's take as its caption box shows, cues included. While she's saying it,
the stage keeps that box and what it marks on screen, so a newer beat (the cue's subject come, the
next step, a teammate's question) waits for her to finish rather than cut her off mid-line; a take
that never ends lets go after 6 s. A box drawn again for the same line doesn't say it twice. She stops while the person is in another project, and when the tour
ends. The Narration button beside End tour turns her off or on, and the choice is kept for every
tour after.
