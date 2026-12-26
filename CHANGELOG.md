# Changelog

Every release lists what changed. The section of a tag (`vX.Y.Z`) becomes the GitHub release notes automatically.

## 0.105.25

- Android start screen: menu buttons are pill-shaped instead of square, and the icons — including the band's own cloud logo — sit neatly at the start of the label.
- The screen-lock button sits in the top-right corner on phones as well; it used to land in the bottom-left.
- Wider player: the dock stretches across wide screens instead of stopping at 1180px, and the phone player drops its width cap and side padding, so the song takes the full width it has.
- Scores on tabs always use the treble clef now. Low parts used to switch to the bass clef (a piano part could even show a grand staff); everything is on one treble staff.

## 0.105.24

- "Hear here" on phones holds the room's timing. It starts at the right spot after a slow load, corrects small drift by a slight change of speed instead of audible jumps, follows every seek of the host, and keeps the room's sound after a short Wi-Fi drop.
- "Hear here" loads only the stems you hear, one at a time, and drops the old song first, so long songs need much less of the phone's memory. A stem you unmute later joins in time.
- Android: "Hear here" takes the song from the copy kept on the phone, or from the band cloud when it is there. That is a much smaller download than the host's files and spares the rehearsal Wi-Fi. Anything missing still comes from the host.
- The song's title moved from the player to the top bar. Click it to go to the top of the page.
- Mac: the Play key (F8) no longer freezes the window. Keyboard tools can ask and drive the player at `/api/media` on this computer.
- M mutes and unmutes. fn+F switches full screen on the Mac.
- Mac app: a start-up step crashed, which kept the menu bar icon away and could drop a link that started the app.

## 0.105.23

- Android app now checks for updates right away when connecting to a newer host (without waiting for the 6-hour cooldown) and shows any ready update card once connected; tapping the version label no longer shows a spurious "Checking for updates" toast when an update is already ready or downloading.

## 0.105.22

- Volume mixer now ranges from 0% to 200% with a perceptual gain curve (smoother quiet range, wider boost above 100%), 1% steps on phone and mini-player, double-click to reset to 100% on desktop, and faster gain/remote response.

## 0.105.21

- Screen lock now shows a semi-transparent lock icon in the top-right corner instead of a text button, with an unlocking progress bar directly underneath while held.

## 0.105.20

- iPhone and iPad without the app: open the band link in Safari, tap Share, then "Add to Home Screen". Prismix gets its own icon and opens full screen. The phone page shows how, and offers the same in Android browsers.
- Dragging a song onto another playlist adds it there and keeps it in the playlist it came from. Dropping it on "Library (take out)" still takes it out.
- The next and previous song buttons unfold to the whole name under the pointer, in narrow windows too.
- Song times are no longer pushed out of the mini-playlist by long names.
- A GitHub logo beside the version replaces the Project row and the Release notes button.

## 0.105.19

- Lyrics timed from the vocals no longer light up early: humming, ad-libs and other sounds between two lines used to pull the next line's first word to them, and a last word could stretch over a whole solo. Songs already in the library are timed again by themselves, once.
- Without singing, the player bar shows the chords from the current one on, the countdown, and the next line of the lyrics in grey. On the phone the chords of a pause and its countdown share one row.
- Lyrics are compact again. Lines no longer keep the height of a chord chart that is not on screen, a chord no longer pushes the letters of a word apart, and the text size follows the width of the lyrics block.
- Ctrl+scroll (Cmd+scroll on a Mac) changes the page scale. On the band page it changes the text size.
- Phone in landscape: a shorter header with the artist, smaller buttons that leave more room for the song, and nothing cut off in the playback rail. The top of the join screen is no longer cut off.
- The song being played is named in the player bar, the window title, the phone header and the system's media controls by its own name and artist, without "Official Video" and the like. Long titles take two lines on the phone.

## 0.105.18

- The app opens straight to the library. A band joined last time is looked for in the background, at its old address and across the network, and a pop-up offers to connect when a host is found. The "Could not reach…" message and the wait before the menu are gone.
- Click the app version to check for updates, on the computer and on the phone. Settings also link to the project on GitHub. A check made without internet now says so instead of "latest version".
- Updates are announced while joined to a LAN host too: the computer shows a card on the band page, and on Android an update and a found host can be offered at the same time. A failed check on Android no longer blocks the next one for six hours.
- The Android start screen has a symbol on every button, and the band cloud button carries the band's logo.
- The tabs toolbar is grouped into blocks (instrument, part, way of writing, editing, size), each with its own colour and a symbol on every button. "Piano score" is now a Tab | Score switch for guitar and bass; keys, voices and other parts are always a score at sounding pitch. Tabs have their own symbol everywhere.
- Chord names above tabs and scores are coloured by the circle of fifths, like the chords elsewhere. In scores, notes written with a sharp or a flat take the colour of their pitch; naturals and tab numbers stay as they were.
- Picking another part after scrolling the tab by hand follows the playback again.
- The top bar shows the previous and next songs of a playlist with their covers, and the playlist button opens a short list with a way to the full one.

## 0.105.17

- Pick several song parts at once: Shift-click takes every part from the first one to the one clicked, Cmd/Ctrl-click adds or removes a single part. The menu then loops or skips them together. Looping a part the playhead is not in now jumps to it.
- Stretches without music are skipped by default: what SponsorBlock marks as not music, and silence longer than 2 seconds at the start or end. Your own skips replace the default ones, and clearing them all is remembered. The band cloud web player only follows skips set by hand. The deployed `server/bandauth.py` should be updated so other devices also remember "skip nothing".
- Playlists show how long each song plays without its skipped stretches, and the total for the whole list.
- Pressing play after scrubbing back to the start gives the count-in again. It used to need the playhead at exactly 0:00. When the opening is skipped, the count leads into the first bar that is played, and clicking the very start of the seek bar works there too.
- Tab buttons carry the symbol of their instrument, on the computer and on the phone.
- Cloud state no longer takes the accent colour: grey says where a song is, green that it is in the cloud, amber that something is off.
- Playlist rows no longer show the instrument symbols.

## 0.105.16

- Previous song, next song and the playlist moved to the top bar, so they stay in reach wherever the page is scrolled. A song opened from a playlist also has a button back to that playlist there.
- Skipped stretches always cover whole bars: both borders sit on bar lines, however the stretch was marked. Drag a border to resize it or the block itself to move it, on the seek bar or over the stems; the song time and bar number show above the border while it moves. Dragging no longer stops after the first step.
- Skips sync through the band cloud more reliably. A change made on one device no longer overwrites what another one changed, uploading a song or a tab keeps the shared skips, and an edit made just before leaving the song is sent. A song that is open and paused picks up new skips within a minute, or when the window comes back.
- Phones playing on their own and the band cloud web player now jump over the skipped stretches too. The deployed `server/web/` must be updated for the web player.
- Chords above the lyrics are the default. A layout you already chose is kept.
- The Stage lock button is off by default; turn it on in Settings → Display. While the lock is on, the button is always shown.
- The volume icon is coloured while the sound is on and grey when it is off.

## 0.105.15

- Fixed the Band cloud button showing a stray square beside the band logo when signed in (`[data-i=""]` no longer draws a mask box), and added symbols for the remaining desktop and mobile buttons (lock, notes, piano score, pause, play, tuner, sync, download, and mobile tabs/links).
- Made the Windows Firewall check require allow rules that cover both Private and Public Wi-Fi profiles and all protocols (TCP + UDP), so a Private-only or protocol-restricted rule no longer hides the firewall setup prompt when Windows is still unreachable on LAN.
- Enabled the Piano score toggle on mobile and desktop for all non-drum tab parts, with a dedicated toolbar button on the mobile view.

## 0.105.14

- The band cloud web player now shows and plays a shared playlist's songs in the playlist's own order — the same order on every device. The cloud server sends a guest's playlist songs in playlist order and marks the list as ordered, and the player keeps that order instead of sorting by artist and title. The deployed `server/bandauth.py` and `server/web/` must be updated to get this.

## 0.105.13

- The lyric line being sung and the tab or chord row being played now stay in the middle of their panes, from the first bar to the last. With a page scale other than 100% (Ctrl +/−) on Windows they used to drift off screen as the song went on; classic tabs could do so at any scale.
- Pressing play brings lyrics and tabs into view when the page is scrolled past them or the window is short. Scroll elsewhere on the page and it stays there until you press play or Follow.
- After you scroll lyrics, chords or tabs by hand while playing, following comes back in 6 seconds in all of them.
- Clicking a bar in the notation picks the right bar at any page scale.

## 0.105.12

- Lyrics, chords and tabs no longer move by themselves on pause: after you scroll, they stay there until you press play, seek or press Follow.
- Joining another computer (Band → Join a computer) finds hosts even when the router, a VPN or Windows drops the network announcements, and a system proxy no longer gets in the way of the connection.
- Windows: the firewall check works in every system language and also clears a "block" rule left by a dismissed Windows prompt.

## 0.105.11

- The main volume no longer changes the metronome or the count-in: the click has its own volume, and stays audible when the song is muted.
- Guitar and bass tabs have a "Piano score" button (computer and phone): the same part as piano notation, on two staves when both hands play, in the key the song is playing in. Capo and guitar tuning do not affect it.

## 0.105.10

- Fixed lyrics auto-follow: mouse-wheel scrolling over the lyrics pane now pauses auto-follow for 6 seconds instead of permanently, and side-by-side lockstep following now tracks the live lit line directly instead of a cached position map.

## 0.105.9

- Clamped the mix settings popover, metronome popover, floating popups, and dialogs to the viewport height with vertical scrolling so controls never clip off-screen.

## 0.105.8

- Windows now checks Windows Firewall inbound and outbound rules for Prismix (both during installation and at runtime via the setup bar) and adds them with one click so Prismix can host rehearsals and connect to other hosts as a client.

## 0.105.7

- Any skipped stretch — including one created from a song section — can now be adjusted manually: drag its left or right edge directly on the seek bar, or edit its start/end times in the ⋯ popover.

## 0.105.6

- The "Add to playlist" picker now displays each playlist's cover image alongside its name.

## 0.105.5

- Right-clicking any section block (Chorus, Verse, Bridge, …) above the seek bar opens a menu to loop or skip that section, and any number of sections can be skipped. Skipped sections and stretches are greyed out, and the long section list was removed from the ⋯ popover.

## 0.105.4

- Skipped stretches (and the rest of a song's playing setup) now really travel through the band cloud. The cloud server rebuilt every song manifest from a whitelist and dropped the setup field, so nothing a song was played with — key, tuning, or the new skips — survived the trip. The server now validates and keeps it, already-downloaded songs take the cloud copy when opening (a locally changed copy wins and is shared back instead), and the deployed `server/bandauth.py` must be updated to get this.

## 0.105.3

- Stretches of a song can be marked to be skipped during playback: with From / To here at the playhead (in the ⋯ popover next to Loop), by Shift-dragging on the seek bar, or by skipping a whole section — each chorus, verse or bridge — from the list there. Skipped stretches are hatched on the seek bar and over the stems, any number of them, and can be removed one by one. The transport and mini-player clocks show the edited timeline (total and position with the skipped stretches subtracted; the full length stays in the tooltip).
- Skips are part of the song's playing setup, so they travel with the song to the band cloud, like key and tuning.

## 0.105.2

- A song can be put into a playlist from more places: the + button on a Recently opened tile, an "Add to playlist" button on the song page, and a right-click menu on the main page (open, add to playlist, remove from library) for both library cards and recent tiles.

## 0.105.1

Re-release of 0.105.0, whose build stopped at a JavaScript test after the cloud button gained its symbol. Nothing else changed.

- Pasting a band cloud invite link or join code into "I join a computer" signs in to the band cloud; pasting a local rehearsal host or link into the band cloud sign-in connects to that computer instead. The Android app routes the same way.
- Main menu buttons carry symbols (upload, playlists, band cloud, band). In the player, the previous song sits at the top left and the next song at the top right, with a compact playlist in the middle that opens as a floating list.
- The current lyrics line stays in the middle of the visible pane on every platform, including Windows: the pane keeps half a screen of space at both ends, and the line re-centers after a resize or page scroll.

## 0.104.2

- Signed-in desktops check shared songs for more detailed vocal splits at startup and every two minutes. Reopen an already playing song to hear the new parts.
- Compatible Windows and Mac installations can download signed application patches before full installers finish. A verified download survives an ordinary quit.

## 0.104.1

- Removed Chart PDF export and its bundled PDF library.
- Long lyrics and chord groups wrap in narrow panes. Active lines keep their size, and section markers stay inside chart cells.
- Reduced layout work when aligning chords with lyrics.
- Updated FastAPI to 0.168.4 and Uvicorn to 0.58.0.

## 0.104.0

- Upcoming chords show their names without a bar countdown on each chord.
- Vocal splits sync with songs already in the cloud. Use Sync with cloud to pick up the new parts on another computer.
- Starting from the beginning now gives one bar of clicks by default. Resuming skips the count-in. Without a beat grid, the fallback is 4/4 at 120 BPM.
- Stage lock protects playback from connected controllers. Lock this screen blocks accidental touches on an individual device. Hold for 1.5 seconds to unlock.
- Android tablets automatically show the library beside the player when space allows and adapt on rotation or window resizing.

## 0.103.1

Fingering stays beside the lyrics and chords on narrower desktop windows. Ctrl+Minus (Cmd+Minus on Mac) now goes down to 40%. Prismix includes a Cyrillic font for Russian text.

**Sync with cloud** adds missing playlist songs to your library. Synced songs skip automatic analysis, harmony detection and playlist processing. You can still run analysis or split vocals manually.

## 0.103.0

Open a playlist and choose **Download playlist** to save just its missing songs from the band cloud. Prismix skips local songs and reports unavailable tracks.

Cloud downloads now repair incomplete library folders, retry temporary Windows file locks and use less memory when building waveforms. Failed downloads show the error instead of reporting a publishing failure.

## 0.102.0

Desktop builds can now install signed application updates on restart without replacing the bundled audio libraries. This first release requires the full installer. Runtime changes still use the normal installer.

## 0.101.8

A song that finishes processing, or downloading from the band cloud, no longer opens by itself while another song is open (playing, paused or loading) or a band cloud song is playing. A quiet notice says it is ready in the library.

Also new since 0.101.5, as 0.101.6 and 0.101.7 were never published:

- Count-in: "Count-in bar before play" in the metronome's menu counts one bar at the song's tempo before the music starts. Off by default.
- Playlist songs that are already in the band cloud show "In cloud" and download when opened, instead of being split again.
- Ctrl and +/− (⌘ on a Mac) change the size of the whole page; Ctrl+0 resets it.
- The player takes less room, so lyrics, chords and tabs get more of the window.

## 0.101.5

The phone page has quick mixes in Playback & stems, the same as the computer: All, No vocals, Vocals only, No lead vocal / Lead only, No drums, No bass, and a pair for each singer of a duet (No male voice, Female voice only, and so on). They shape the phone's own sound in Hear here and Solo, and the host's in Room only. The singers' stems now carry the singer icon. Stems you recorded already showed on the phone with their mute, solo and volume; recording and deleting stay on the computer, because phones on the network are read-only by design.

## 0.101.4

A song checked for two singers and found to have one (a single voice with some backing, like Кухни) remembers it: "Split by singer" is no longer offered again, and the message says what was found.

## 0.101.3

Fixed the Stems view of a song split by singer (or with any recorded stem): its mixer failed to build and showed no waveforms, because the quick-mix buttons for each singer were not known to the code that lights them. The waveforms are also drawn when a hidden Stems pane is opened, not only when the window is resized.

## 0.101.2

The singer split follows a duet note by note. Where the lead passes between the two voices inside one long stretch (the man and the woman trading or doubling lines an octave apart with no silence between them), 0.101.1 kept the whole stretch with one singer. A phrase now ends wherever the pitch jumps, and what the separation leaks into the quieter output (a ghost of the other voice) is no longer taken for singing. Songs split by singer with the earlier version are offered "Split by singer" again.

## 0.101.1

The duet check is tuned on a real duet (Обстоятельства - Маяк), which 0.101.0 missed: the timbre test is now made on the spectral envelope's middle coefficients only (the first, the spectral tilt, is bent by the separation itself and drowned the difference between the voices), and a singer needs at least 15% of the singing to count, which keeps a few mis-tracked phrases from becoming a second voice. Маяк now splits into a male voice and a female voice.

## 0.101.0

Duets are split by who sings. The lead/backing model labels a voice by how loud it is, so in a duet the lead passes from the man to the woman and back and each singer's lines landed in both stems. Prismix now cuts both outputs into sung phrases, tells the singers apart by register and by timbre (the spectral envelope between a voice's harmonics, which follows the throat and not the note), and puts every phrase on its singer's stem wherever the model had left it: "vocals male" and "vocals female" (or "vocals low" and "vocals high" when the registers do not say), adding up to exactly the original vocal. One person overdubbing their own harmony has one timbre, so it is never taken for a duet and keeps the lead/backing split. The harmony check looks for a duet too, so songs with two singers are offered "Split duet"; a song already cut into lead and backing gets "Split by singer"; the mixer gets "No male voice", "Female voice only" and the like.

Record your own stem. In the sources dialog, choose Voice or Instrument (microphone), or Keys, Guitar or Bass (MIDI), press Record and play along. A microphone take is laid on the song's timeline (the song's vocal stems go silent while you sing, and a delay field lines up an interface that reports its latency wrongly) and becomes a stem called "name (rec)". A MIDI take becomes a stem too, sounded by a simple built-in synthesiser, as well as the editable part in the Tabs view. Your stems are shared to the band cloud with the song (no cloud update needed), stay with the song through a re-split, show on phones and the web player, and have a delete button in the mixer; the stems the separation made cannot be deleted.

YouTube's auto-generated "Artist - Topic" channels are shown and tagged as just the artist, including the localized and look-alike spellings (Торіс, Тема).

## 0.100.0

Every vocal job now goes through the processing queue. Pressing Split vocals or Split harmony, checking a song for a second voice, writing notation, and the background harmony pass all appear in the queue with their own progress, wait behind songs you asked for, and can be cancelled; the button follows its job and the stems reload when it finishes.

A playlist can be shared on its own. On a playlist page, Share (shown when you are signed in to the band cloud) makes a link, or a one-time code, that opens that playlist only. Songs not in the cloud yet are uploaded first. The person can play the playlist's songs and change stems, tempo and key for themselves, on the computer, the web player and the phone browser, but sees nothing else in the cloud and can upload, delete or invite no one. Songs added to the playlist later reach them; songs removed from it disappear. This needs the cloud server updated (the `server/` folder: new bandauth.py and Caddyfile): against an older cloud, Share refuses instead of handing out a link to everything. The Android app has no guest view yet.

## 0.99.0

Splitting the vocals is off by default and only offered where there is something to split. Before a song is split, Prismix listens to its loudest stretches for a second voice with a melody of its own (not an octave or unison double of the lead, and not separation bleed). A song found to have one gets a highlighted "Split harmony" button above the stems; a song found to have a single voice gets no button at all; a song not checked yet keeps a plain "Split vocals" button. Settings, Stems, has a Harmony choice: Off (default), Detect (songs are checked in the background and the ones with harmony are listed) or Detect + split (those are also split). "Songs with harmony" lists the songs found and splits the ticked ones in one go, and a playlist page has a "Split harmony" button that does the same for the whole playlist, checking each song first. Writing vocal and guitar notation is its own switch now. The old "Upgrade library on start" switch is gone: with Harmony on, the background pass simply runs.

The Mac app no longer forgets the microphone choice at every update. Its ad-hoc signature now names the app by identifier instead of by the hash of its code, which changed with every build. The first update to this version may ask once more; after that it stays allowed.

## 0.98.0

Settings and buttons redone. Settings is now one drawer on the right (a full-height sheet on a small window) with four folded sections: Stems, Display, Files & devices and About. Each row is a label and one control; the long explanations moved behind "About this engine" and hover tips. Stems has a new Vocal detail choice (Whole vocal, Lead + backing, or Lead + backing + notation) and a switch, on by default, that works through the songs already in your library in the background whenever Prismix starts: it splits their vocals and, at the top level, writes vocal and guitar notation. It waits until the song queue is empty, shows what it is doing, and skips songs with a single voice for good. On a computer with only a processor it starts off, because each song takes minutes there.

Every text button now carries a symbol that says what it does (split, upload, download, sign in, copy, delete, and so on), on the computer and on the phone, including the Lyrics, Chords, Tabs and Stems toggles. The phone gets labelled header buttons (Notes, Mix, Songs, More), a dock that no longer cuts off tempo and key, and a Playback sheet about half as tall: each stepper is one line with its value under the name. Stems called "vocals lead" and "vocals backing" no longer show an underscore.

## 0.97.0

Lead and rhythm guitar. When Prismix writes the guitar out from the recording, it now makes two parts if the playing really has both: "Lead guitar" (single-note lines) and "Rhythm guitar" (strums and chords), each in the guitar tab picker. A bar that is mostly chords is rhythm all through; elsewhere chords are rhythm and single notes are lead. If the guitar is only one of the two, you still get one Guitar part. This works from the notes, not from the sound: no open model can pull two guitars apart in the audio yet, so there is still a single guitar stem, and both parts light up while it is audible. Published tabs that carry several guitar parts already showed each of them.

## 0.96.0

Vocal scores. "Transcribe" in the tab sources now also writes the singing out from the recording: the lead line from the lead-vocal stem (or the whole vocal stem when the vocals were not split) and, when the backing was split, up to three backing voices as separate parts (Backing voice 1, 2, 3, highest first). They appear under a new Vocals button in the tab view, on a staff like the keys, marked as machine transcriptions. Each sung part lights up only while its own stem is audible: the lead part with the lead stem, the backing parts with the backing stem. The backing voices are an approximation: no open model separates sung harmony parts, so the notes of the backing are shared between voices by pitch rank, and a part can swap voices where the lines cross.

## 0.95.0

The vocals can be split into the lead singer and the backing voices. On a split song, press "Split lead & backing vocals" above the stems: after a minute or two the vocal stem is replaced by "vocals lead" and "vocals backing", each with its own mute, solo and volume, and two new quick mixes (No lead vocal, Lead only) for singing the melody over the harmony or learning the harmony alone. The first run downloads a ~600 MB model (anvuew's karaoke BS-RoFormer, GPL-3.0, fetched from Hugging Face and not bundled); lyrics and transcription keep using the whole vocal. A song with only one voice is left as it is and says so. Splitting the backing into single voices is not possible with any open model yet; vocal scores are the next step.

The tab buttons now follow what you hear: the instrument whose notes are playing lights up only while its stem is audible, so muting the guitar stem puts the guitar tab out, and a song split without a guitar stem follows the "other" stem.

## 0.94.2

The Mac build runs on macos-15 (macos-14 is no longer offered by GitHub, which left 0.94.1 without a Mac app). Nothing else changed since 0.94.1.

## 0.94.1

The phone's metronome moved out of the player bar, where it crowded the other buttons, into Tempo & key: the on/off switch and the volume sit right under Tempo, and the Tempo & key button blinks with the beat. The Mac build now runs on an Apple Silicon pool that has capacity, so 0.94.0's changes ship in this release.

## 0.94.0

Four changes for playing with phones around. The metronome volume is on the phone's main screen: press and hold the metronome button for a volume slider, tap it to switch the click on or off; the click now starts at a gentler 35% (the loudest setting is as loud as before). Buttons are larger and further apart in the player bar and the sheets. A song that finishes splitting no longer opens on top of what is playing: you get a quiet note that it is in the library and it opens by itself only when nothing is playing. And a phone, or a computer joined to a host, can find new songs (Songs, then Find) and send them to the host, which prepares them in the background at its default quality; the host shows who asked in its queue and gets a notification when each one is ready.

## 0.93.1

The metronome is louder. The volume slider now goes about 8 dB higher at every position, and the loudest settings are rounded off instead of crackling, so the click cuts through a full mix on the computer and the phone.

## 0.93.0

The metronome is on the phone too. A metronome button sits beside the volume, and Playback & stems has the full set: on or off, volume, click sound, accent on the first beat of each bar and the half beats. In Room only it drives the metronome of the computer playing the song, and the computer's own button follows what a phone changes; in Hear here and Solo it clicks on the phone itself, on the song's beats at any tempo or key.

## 0.92.0

The Android app now updates itself. It looks for a newer release a few times a day, downloads the APK in the background and, when it is ready, shows a card at the bottom: Install or Later. Install hands the file to Android, which replaces the app in place and keeps your songs and settings (on Android 12 and newer a repeat update needs no extra confirmation). Only the project's own release file is fetched, its checksum is checked, and it is offered only when it is signed with the same key as the installed app, so a build from another source is never pushed over yours. The first time, Android may ask you to allow Prismix to install apps. The iPhone app keeps updating through AltStore or SideStore, which refresh it from the release feed.

## 0.91.0

The phone app gets landscape, fingerings and drum patterns. Rotate the phone and the song takes the left side while a rail on the right holds the chord fingerings, position, play and tempo, clear of the notch. Chord fingerings are always in view: the chord now (large) and the next three, as guitar diagrams, or as a two-octave piano keyboard for the Keys part or by choice in Settings, and the Chords tab opens with every chord of the song as a diagram (tap one for a big diagram and another way to play it). Drums use the same pattern view as the computer: a repeated pattern is shown once under a bar countdown, the next one appears dimmed a few bars before it starts, with a Scroll switch for the whole chart. Russian text on the phone is drawn with standard font weights and no tight letter spacing, so Cyrillic no longer falls back to a mismatched font.

## 0.90.0

Calmer studio. Stems start hidden, so the lyrics and chords are the first thing you see, and the page no longer scrolls past the bottom of the lowest block. While a song plays, the lyrics and the current chord come back into view a few seconds after you stop scrolling, so they never stay lost. Piano chord fingerings now show two octaves (C4 to B5) without the left-hand bass note.

## 0.89.1

The release build no longer gets stuck. 0.88.0 and 0.89.0 were never published because GitHub had no free Apple Silicon runner for the iPhone build and the whole release waited on it. The iPhone app now builds on a different runner pool, and a missing iPhone build can no longer block the Windows, Mac and Android release. Everything from 0.88.0 and 0.89.0 (chord fingerings to choose, the split engine that fits the computer) is in this release.

## 0.89.0

Stem splitting now fits the computer. On first start Prismix checks the machine (graphics card or Apple chip, processor cores, memory) and picks how songs are split by default: Deep (6 stems, every window averaged four times) on a fast graphics card, Balanced (6 stems, one pass) on a typical Mac or PC, Light (4 stems, quickest, easy on memory) on a small or older computer, and never the 6-stem model when memory is too short for it. Auto takes the best choice that splits a typical song in about eight minutes at most, and it learns the real speed of the computer as songs are split.

Settings has a new "Split engine" choice: Auto (recommended) or Deep, Balanced, Light by hand. It shows the detected chip, cores and memory, why Auto picked what it did, what each choice means, and about how long a song takes on this computer. The Default button in the split window, the queue labels and "Upgrade library to Default" follow the choice, and upgrading never replaces a better split with a lighter one.

## 0.88.0

Chord fingerings are now the ones a guitarist would actually pick. The default shape for every chord is the most convenient full one, not a simplified one: the classic open chords (C, D, E, G, A, Am, Em, E7, G7, C7, Fmaj7...), the E and A barre shapes where no open chord exists (F, Bm, Gm, B♭...), the root in the bass, no stray open strings high on the neck. Before, some chords came out as odd high-fret shapes.

Click a chord to choose how to play it. A window offers the other ways, the most convenient first; tap one and it is used for that chord in every song and key, and remembered after a restart ("Use the suggested one" undoes it). On the computer it works from the chord diagrams and from the chord now playing; on the phone, tap any chord in the lyrics, the chart or the tab to see its fingering, and tap the diagram to choose another way (the phone's capo is taken into account).

Your name and part are remembered when you join a rehearsal. The computer's window and the phone apps no longer ask for them again on the next start or on another computer; the name is prefilled and a returning player goes straight in.

The app opens the way you last played, not the main menu. On the computer, a band you had joined is reopened at start; on Android the last host, the band cloud or the saved songs is reopened. Only if that cannot be reached (host off, no network, cloud down) does the main menu show.

## 0.87.2

"Keep voices natural when transposing" is now off by default. With it on, changing the key could make the stems sound smeared and messy; it is still one switch away for songs where a voice needs it. Songs that already saved the switch as on keep it on.

## 0.87.1

Chord sheets for Russian songs are found again. A song whose channel is written in Latin letters (Leonid Agutin) was rejected because amdm.ru and Ultimate Guitar list it in Cyrillic (Леонид Агутин); artists are now compared across both spellings, a near-exact title is enough when the name cannot be compared, and when searching "artist title" finds nothing the title alone and then the artist alone are tried.

## 0.87.0

The tab no longer follows the capo by default: set a capo and the chord names and shapes change, while the tab keeps its written frets. A new "Tab follows capo" switch (next to the capo choice on the computer, under Capo on the phone) brings back the old behaviour, where the tab shows the shapes to play with the capo on. The key and tuning still move the tab as before.

## 0.86.0

Chord fingerings for piano. Settings has a new "Chord fingering" choice, Guitar or Piano, and the same switch sits at the top of the Fingering panel; picking Piano shows the panel at once. Each chord is a keyboard with the keys to press and the finger on every one (1 is the thumb): the right hand plays the chord, the left hand its root an octave below, in blue. Fingers follow the classic rule, 1-3-5 for a triad and 1-2-5 when its top interval is a fourth, 1-2-3-5 for a seventh chord. With Smooth inversions on (the default) each chord takes the inversion nearest the one before it, so the hand barely moves from C to Am to F to G; off, every chord is in root position. Left-hand bass and Simpler chords can be switched off, and clicking a chord under All chords steps through its inversions. The now-and-next pair and the hover and tap tip draw the keyboard too. A piano plays the chords as they sound, so the capo and guitar tuning do not change its names or shapes; the guitar view is as before, and the panel for a piano shows whatever tab is on screen.

## 0.85.0

The phone page has its own capo: a Capo control (frets 1 to 7) next to the key controls changes the chord names and the tab shapes on that phone only, never on the computer, and each song keeps its own capo on the phone. The computer's capo is also kept per song now; it used to be one setting for every song.

Songs no longer inherit each other's settings: opening a song starts it from its own saved speed, key, fine tuning and capo, or from the plain song when it has none, instead of keeping whatever the previous song was set to.

Windows: the app has no console, so anything that printed (download progress, library warnings) or started a helper program (ffmpeg) could fail with "handle is invalid" or flash a window. Output now goes to a log file in the app's data folder, helpers start without stdin or a window, and the process exits when the window closes instead of lingering. The native bridge no longer holds the window object, which could send the Windows web view round in circles at start. The log now names the web view in use.

## 0.84.0

Signing in to the band cloud no longer needs a long link: a member can type a short join code (like K7M2-QX9P) instead. Any signed-in member makes one with "Make a code" on the computer or in the Android app, or the admin with `bandctl add-code`; a code works once, for a week, and the cloud stores it only hashed. The computer, the Android app and the web player all accept a code or a link in the same field. This needs the cloud server updated (`bandauth.py` and the Caddyfile route for `/api/v1/redeem`); links keep working on both old and new servers.

Clicking a member link on Windows now reaches the app that is already open instead of starting a second copy: the new launch hands the link over and quits, and the open window signs in, reloads and comes to the front. A link that arrives while the page is still loading waits for it. The join page waits longer for the browser's "Open Prismix?" question before falling back to the web player.

Windows fixes: text files (titles, lyrics, playlists, tab data, the cloud copy of a song) were written and read in the system's code page, which broke Russian titles and made the band cloud sync fail quietly; they are now always UTF-8. Signing in to the cloud now brings the band's playlists at once (and on every start), where before they appeared only after a second load. Starting a library song now stops a cloud song that is still playing, and starting a cloud song pauses the library player. The interface font list gains more families that have Cyrillic, and the web files are served with fixed MIME types, so a registry entry cannot turn the page's scripts into plain text.

## 0.83.2

The countdown over an instrumental stretch no longer jumps: its number now changes only on the song's beats, like the metronome (seconds are read on a beat, then 4, 3, 2, 1 on the last bar), with a gentler pulse. The ♪ row keeps its size and its counter slot whether lit or not, so the lyrics no longer shift when a pause starts or ends. The same on the phone page.

## 0.83.1

The countdown over an instrumental stretch now follows the song's beats: it counts seconds until the last bar before the next line, then counts 4, 3, 2, 1 with each number landing on its beat (the same beats the metronome clicks on) and a small pulse. The release build is fixed too: a lint error in a test had been failing the checks since 0.82.1, so 0.82.1 to 0.83.0 never produced downloads; this release builds them.

## 0.83.0

Stretches without singing are now shown as such. When the vocals pause for four seconds or more (the intro, an instrumental between verses, a solo), the lyrics let go of the line that was sung before it and light a ♪ row instead, with a countdown in seconds to the next line, so you know when to come in. The ♪ row is tinted with the accent colour while it plays. The same on the phone page.

## 0.82.3

Drums on the phone page are written on the same five-line drum staff as on the desktop (noteheads, crosses for cymbals, stems, beams and rests), instead of the four-lane sketch of dots and crosses the phone drew before. A drum bar gets a row to itself on a narrow screen so the notes do not crowd.

## 0.82.2

Lyrics are found for songs whose YouTube title spells "й" or "ё" as a letter plus a combining mark (Король и Шут - Проклятый старый дом was one): the title is now normalised before it is looked up, so the published synced lyrics are used instead of words recognised from the audio. Release tags written after the name, like "HD Remastered" or "Official Video 4K", are also dropped from the title, and songs that were recognised from audio get another look for published lyrics.

## 0.82.1

Changing the key now moves the notation in the tab block: the fret numbers (or, for keys, the notes) are written in the key you are reading in, with the capo and tuning taken into account, the same shapes the chord names show. Frets stay on the neck, between 0 and 24, by taking an octave off or on. The phone page does the same.

## 0.82.0

The tab notation is readable again on the dark theme: staff lines, fret numbers and note heads were drawn in a colour no theme defined, which came out black on the dark background; they now follow the theme's text colour and redraw when the theme or the system light/dark setting changes. The phone page now draws the same notation as the desktop (alphaTab tab staff for guitar and bass, standard staff for keys) instead of the old bar boxes, with the playhead following the song, chord names over the bars, and a tap on a bar jumping to it. Drums and parts alphaTab cannot read keep the classic bars.

## 0.81.0

Switching between instruments in the tab block no longer throws the page up to the stems: the scroll position is held while the part is redrawn, until you scroll yourself. And when you scroll down to the lyrics and chords and stop with the block mostly in view, the page now eases the last bit so the whole block is visible. It is gentle: it only finishes the move you were making, only when most of the block is already on screen and the step is short, never while you are still scrolling or holding the screen, and never against a scroll in the other direction.

## 0.80.3

Clicking the speaker button in the player now switches the sound off, and clicking it again brings the volume back to the level it had; before, the button did nothing unless you dragged the slider in its popover. The button dims while the sound is off.

## 0.80.2

The metronome no longer drifts off the beat or plays an uneven rhythm. Its clicks were placed by a timer on the page's main thread, a fraction of a second ahead; whenever the page was busy (drawing, scrolling, the notation) a click came late and the next ones bunched up behind it, so a steady 0.52 s beat turned into 0.65 s and 0.35 s. The clicks are now made in an AudioWorklet on the audio thread: it is told where the song is heard (position, audio time, speed, loop) and puts each click on the exact sample its beat falls on, so nothing on the page can move one. With the page deliberately stalled for 170 ms every second, the spacing now stays at 0.51 s (within 2 ms). A test checks the sample positions at several speeds, block sizes and through a loop.

## 0.80.1

The notation view no longer writes "TAB" at the start of every line. Parts that alphaTab could not read, such as the "Lead 2 (sawtooth)" synth part of Noize MC - Вселенная бесконечна?, now draw: a section name written right before a note named like a letter (A4) swallowed the note, and a tie on a staff with pitches is not valid. Every part of every song in the library was checked and reads. When a part still cannot be read, only that part falls back to the classic view for the session, where before the whole app was switched to it for good.

## 0.80.0

Chord sheets are now also searched on amdm.ru (the largest Russian-language collection) and Ultimate Guitar, not only Songsterr. Songsterr is asked first; when it has no sheet, or one that fits the detected chords loosely, the other sites are searched with the same title and artist readings, every candidate is aligned with the detected chords, and the best fit is kept and named in the Chords header (for example "Noize MC - Вселенная бесконечна · amdm.ru"). Songs that earlier found nothing are searched again the next time the app prepares songs. A link to an amdm.ru or Ultimate Guitar page can be pasted as a source too.

## 0.79.1

The page no longer jumps while you play. Fitting the lyrics and chords panes measured them by shrinking them for an instant, which shortened the page and made the browser pull the scroll position up, cutting the window in half; and the room kept for the player followed it as the sung line and the chords ahead came and went, so everything above shifted. The panes are now measured as they are, and the room for the player only grows. The queue and "Preparing songs" boxes no longer float over the player: one small button in the top bar shows the progress and opens them in a popover, and the update notices come in at the top.

## 0.79.0

A metronome in the player (the metronome button beside the volume). It clicks on the song's own beats, found by the analysis, so it follows the pace and every tempo drift of the recording; the first beat of each bar is accented, and a click on the half beats is optional. It stays locked to the stems when you change the speed or the key, seek or loop, because the clicks are placed on the same audio clock as the stems, a fraction of a second ahead, by a scheduler a hidden tab does not slow down. The tracker's beat times are smoothed to a steady grid (never more than 40 ms from where the beat was heard) so the click track is even, and a sudden tempo change is followed, not rounded off. The button blinks with the beat. Volume, sound (click, wood, beep) and options are saved.

## 0.78.3

Bars are now counted from the detected downbeats instead of one fixed beat phase. Songs with a bar of five (or three) beats, or a downbeat the tracker dropped or invented, used to get every bar after that point one beat off, so the same chord appeared split between two bars. On a sample of songs the share of chord changes that land on a bar start rose from about 0.55 to 0.95 (Noize MC), from 0.37 to 0.89 (Океан Ельзи), and similar for others, and no song got worse. Every song is re-analysed once in the background (the "Preparing songs" panel); a tab you have keeps its notes and is laid on the new bars, and the online chord sheet is looked up again.

## 0.78.2

The lyrics, chords and tabs panes are now sized to the screen: what sits around them (the top bar, their own header, the player at the bottom) is measured and they take the rest, so a whole pane is in view at once instead of running under the player. The top of the song page is tighter, so the mixer starts higher. In the notation view a chord that carries on over a barline is named once, where it starts, instead of again over every bar.

## 0.78.1

Fixes the release build of 0.78.0, which stopped at its first step: the MIDI library has no ready-made package for Python 3.13 and newer, so building the apps on 3.14 needed compilers the build machines lack. The apps are built on Python 3.12 again; running Prismix from source on 3.14 still works. It also carries 0.78.0's changes: the packed `kernels` library the speech model needs (without it the desktop app failed its start-up check after the library updates), current Android build tools and QR library, and current versions of the release workflow's actions.

## 0.77.0

The Tabs view now draws guitar, bass and keys with alphaTab, the open-source notation engine behind many tab sites: real rhythm (stems, beams, rests, dotted notes, time signatures), hammer-ons and pull-offs, slides, palm mutes, dead notes, section names, tempo, tuning and the chords over each bar, in the light and dark themes. The playing bar gets a cursor, the view scrolls with the song and with the lyrics, and a click on a bar seeks there. Drums, and the fret editor (Edit), keep the compact classic view, and a Classic / Notation button switches any part between the two. Soundslice, recorded and imported parts all go through the same drawing. alphaTab shows a small "♪ alphaTab.net" credit above the score, as its terms ask.

## 0.76.0

A list from your Soundslice account can be imported as a playlist: paste its link (or `soundslice:<id>`) in Playlists. Each slice is matched to a YouTube recording, the playlist is made and its songs queued, and each song gets its own slice's notation as soon as it has been analysed. Every library is updated to its latest version (torch 2.15, transformers 5.27, yt-dlp 2026.12.12, pyobjc 13, scikit-learn 1.10 and others); a split of the same clip with both models, the beats and the chroma came out identical before and after.

## 0.75.0

Connect your Soundslice account (Song sources, with an API key from a Teacher or Licensing plan): Prismix lists the account's slices, ranks the ones that look like the open song, and adds the chosen one beside the existing tab, from the slice's own Guitar Pro or MusicXML file, or Soundslice's MusicXML export for a scanned or edited slice. The key stays in a file only you can read. Record a part: with a MIDI keyboard or MIDI guitar plugged in, press Record, play along with the song, and the take becomes a part of its own on the song's bars, shared through the band cloud like an imported file. Keys and other pitched parts get a piano roll (Edit notes) to add or remove notes; guitar and bass use the fret editor as before. Also updated FastAPI, httpx, cryptography, pydantic, librosa, huggingface-hub and other libraries to their latest versions.

## 0.74.0

A playlist imported from YouTube or Spotify now keeps the cover it has there, and you can set your own: a Cover button on the playlist page takes any picture (kept small and synced to your other devices and the band cloud), Reset cover goes back. The processing queue marks a split that is not in the Default mode, such as Fast, with an orange tag and edge, and the dock turns orange while one is waiting. A key change no longer lets the original key leak out: while the new key is being prepared the stems go quiet instead of playing the old pitch and then jumping, a phone that repeats the host's loop no longer restarts the sound every couple of seconds, and if the key cannot be prepared the key resets to the original in the display too. A new test keeps the stretch engine honest through pauses, seeks, tempo changes and loops.

## 0.73.2

Lyrics for a streaming release titled like "Маяк (Live At Resonant Arts)" no longer come from a different song with the same name. The release tag in brackets is dropped from the asked title, so the real artist's entry is found, and a title-only match by an unrelated artist is now kept only when the words sung in the recording agree with it.

## 0.73.1

The Tab button is back on the phone page the apps open from a host: since 0.69.1 a script error hid it for every song, even ones with a tab. On the main page at phone width, the Lyrics / Chords / Tabs switch from 0.71.0 now appears once a song loads, and lists Tabs as soon as the tab arrives. The band cloud page needs no update beyond 0.70.0's, and the cloud's sign-in check now also refuses a member on the old Android 0.70.1 probe.

## 0.73.0

Two split modes with their own buttons in the split dialog: Default (6 stems, always the best quality) and Fast (4 stems, always the quickest pass). The separate stems and quality menus are gone; each mode runs at its own quality, and the dialog shows the time and size for the one picked. Default is now chosen on every computer, including one without a GPU, where it is slow. In Settings, "Library quality" counts the songs that have no Default split, lists them on hover, and splits them in Default mode with one button; their existing stems stay playable.

## 0.72.0

New splits now use BS-RoFormer, the best separation model Prismix has, by default: six stems (guitar and piano included) with far less bleed and fewer swishy artifacts than the Demucs split used before, at High quality. A computer with no GPU or Apple chip keeps the faster Demucs split at Standard, since the new model would take too long there; the choice in the quality menu still wins, and songs already split open as before. On the phone, every stem in the mixer now has its own symbol (voice, drums, bass, guitar, keys, other).

## 0.71.0

On a phone, the main page now shows Lyrics, Chords and Tabs one at a time: a switch under the stems picks which, stays at the top of the screen while you scroll, and remembers your choice. The chosen view fills the width, so the tab no longer sits below the lyrics out of sight, and the crowded Tabs header drops its title and eye buttons. A view appears only when the song has it. Wider screens are unchanged.

## 0.70.2

Signing in to the band cloud on Android works again. Since members were allowed to publish, the app could no longer tell a member invite from the admin token and turned every invite away with "That is the admin token", so a link you shared did nothing on a phone. It now asks the cloud's join check instead, which writes nothing. No cloud server update is needed.

## 0.70.1

The phone page now opens a song with its fullest split: a song that has both the 4-stem and the 6-stem version plays the 6-stem one, so the phone mixer lists every stem (guitar and piano included) instead of only four. The playlist and library lists on the phone pick the same version.

## 0.70.0

The band cloud web page (the one opened in Safari or added to the Home Screen) now shows Lyrics, Chords and Tab under the player, the same data the app has. The line or bar being played is marked and kept in view, the tab has a picker for its parts (guitar, bass, drums), and a view appears only for what the song has. Deploy the updated `server/web` files to the cloud server to get it.

## 0.69.7

Clicking the words in the player scrolls the lyrics and the chords to that moment and keeps them together, the same as Follow. A part keeps the name it was given: a part called аутро stays аутро, and the same for any other part. Changing the key no longer slips back to the original pitch.

## 0.69.6

Fixes the release build, which kept failing a band cloud server test: after refusing an unauthorised write the server closed the connection without saying so, so a client that reused it could hit the closed socket. The server now announces that it is closing. This release also carries everything from 0.69.5 (first-run setup buttons for permissions, minor keys keep their case), whose build stopped at that test.

## 0.69.5

A first-run setup: the Android app and the macOS app now show what they still need allowed, one button per item. On Android that is the microphone, camera, notifications and background playback, with an "Allow everything" button that asks for all the runtime permissions in one dialog and then the battery exemption; a permission Android will not ask about again opens this app's own settings page. On macOS it is the microphone (a system dialog, or the right System Settings page when it was refused) and, if macOS is still holding the app back as an internet download, a button to Privacy & Security. Each list is read from the system every time, so what is already allowed never shows, and with nothing left the buttons and the setup bar disappear. The key in the player keeps its case: a minor key reads "Am" again, not "AM".

## 0.69.4

The Drummer "Follow" button works again: it shared its id with the "follow playback" button, so a click went to the wrong one. It now lives in the ⋯ menu as "Follow a live drummer", and besides a MIDI kit it can listen through the microphone: it takes the stems' own sound out of what the microphone hears and picks the drummer's hits out of what is left, so the band keeps up with a drummer who rushes or drags; four clicks of sticks while stopped still start the stems at his tempo. Auto uses a MIDI kit when one is plugged in, else the microphone. Themes are just dark and light now (the Auto option is gone; a first run starts from the system's setting). Imported tab files are labelled by who made them and in what format (for example "by Valeriy · MusicXML") instead of a long file name, with the file's own details in a tooltip; a folder import now tags its parts the same way.

## 0.69.3

Songs imported twice by different routes (a folder first, then the same file by hand) no longer show two sets of the same tabs: a copy that only repeats another part is dropped, the fuller one stays, and parts you edited are never touched. Existing duplicates are cleaned up the next time the song's tab opens. In the light theme the chord diagrams are plain white again. The glow that follows the playhead no longer leaves boxes around the fret numbers during playback.

## 0.69.2

Imported tab files now travel with the song. A tab imported from a file, a Soundslice slice or a folder is sent to the song's cloud copy, and a computer that has the song already picks up tabs imported elsewhere when it opens the tab. The phone app shows the imported tab first and names where each part comes from (your file, Soundslice, Songsterr, Prismix); the other tabs stay in the picker. This works in cloud and LAN modes, and a song saved offline on Android refreshes its tab from the host.

Tab edits now sync through the band cloud like imports do: edit a part and, a few seconds after you stop, the song's cloud copy follows; other computers pick it up when they open the tab, and phones in cloud or LAN mode show it. Prismix keeps track of what each computer last agreed on, so a device with no changes of its own simply follows, while work that the cloud has not seen is never overwritten. Tabs you imported or edited that are shared this way are highlighted: a "synced" chip next to the tab's credit, a cloud mark in the part list and an accent mark on the instrument buttons, on the desktop and on the phone.

This release also carries 0.69.1, whose build was cancelled, and replaces a 0.70.0 tag that was withdrawn.

## 0.69.0

Importing the same tab file again no longer piles up copies: if every part is already there Prismix says so and adds nothing (and tidies copies left by earlier imports); if the file changed, it is imported and flagged as a newer version of the one already imported. The search field now drops its results down on every page, including the stems page, as you type: your own songs first and instantly, forgiving typos and accents, then YouTube; arrow keys, Enter and Escape work. Highlights use softer, theme-aware colours (the current chord, chord diagrams and chord text always keep readable contrast), and tab digits no longer show a box around them when a bar is hovered or highlighted.

## 0.68.1

Fixes the release build, which stopped at a lint check in the tab fingering code since 0.67.2. No change in behaviour; this release also carries everything from 0.67.2 and 0.68.0.

## 0.68.0

New rehearsal mode, "Follow" in the dock: with the drum stem muted, the stems adapt their tempo to a live drummer on an electronic kit (MIDI), so the band no longer splits from a drummer who rushes or drags; the sound keeps its pitch. Click four sticks while the stems are stopped to start them at the drummer's tempo on his downbeat; "Set in sync" trims out the kit and speaker latency. Pick the kit in the dock; microphone and phone support come next.

## 0.67.2

String letters in the tab view now sit exactly against their strings at every zoom level. "Check tab against the recording" no longer breaks on tabs with technique marks, also checks drums, restricts each stem to its own instrument while listening, and judges bars against the song's own level; an instrument whose stem is too unlike the tab to judge is reported as such instead of being flagged bar by bar. The test suite no longer touches the real band-cloud sign-in.

## 0.67.1

A small secret for every 0.67.x and 0.69.x release: hold Shift and click the version label.

## 0.67.0

New "Check tab against the recording" in Song sources: each instrument's stem is transcribed and compared bar by bar with the published tab, so covers and mashups keep the tab where it is right. Differing bars are flagged, and the recording's own notes for them are added as a separate part marked auto. Machine fingering now keeps the hand in one playable position (beam search over hand movement) and follows where the published tab held it.

## 0.66.0

Importing a Soundslice link or a score file now adds its parts beside the song's existing tab instead of replacing it, lined up with the recording bar by bar. Parts are labelled by source (Songsterr, Soundslice, your file name) in the instrument lists and under the tab, and after an import a message says what was added and the new part opens. Importing the same file again replaces its earlier parts.

## 0.65.0

Tab buttons now follow when each instrument really sounds, by time rather than by bar, so short silences switch the highlight off. Parts hidden in a same-instrument dropdown get a dot in the list while they sound, and the dropdown lights up too. Search finds library songs regardless of punctuation and also by the matched video name.

## 0.64.0

In the tab view, the instrument buttons light up for the instruments that are playing in the current bar, even when their tab isn't the one shown. String letters now sit exactly in front of their strings.

## 0.63.0

Search runs as you type, and songs you already have in the library show up first; click one to open it.

## 0.62.4

Minor keys are written short everywhere (Gm instead of G minor).

## 0.62.3

The desktop "Key" label now shows the song's exact key (for example "A minor") and follows the key changer.

## 0.62.2

Tempo has no slider any more, on the desktop dock and the phone remote: just −/+ and the percentage. The desktop "Tempo" label now shows the song's current BPM, which follows the percentage as you change it.

## 0.62.1

The phone remote no longer has the back 5 s and forward 5 s buttons. Tap the seek bar to jump.

## 0.62.0

The desktop tempo slider now opens upward as a vertical slider on hover, the same as the master volume, so the dock row is shorter.

## 0.61.1

Android: while the remote page is open, the phone's volume buttons move the song's master volume (6% a step, shown in the volume popover) instead of the system volume. In Room only mode they control the host's master volume.

## 0.61.0

Android: the hardware volume buttons now change the media volume like in Spotify, and the tuner finds the microphone (the app now declares the audio-settings permission WebView needs for capture). The master volume slider is redesigned as a slim filled pill on desktop and phone. Tuner string tones are now a plucked-string model with natural overtones and decay instead of a plain synthesized wave; the tuning fork stays a pure tone.

## 0.60.2

The key and chord key changers no longer have a slider: just the − and + buttons, the number and reset, on the desktop dock and the phone remote. Tempo keeps its slider.

## 0.60.1

The chord key and its lock moved from the player dock into the chords/tabs block, next to capo and tuning, so the dock keeps everything on one line with the master volume.

## 0.60.0

The master volume now sits on the main player: hover (or tap) the speaker to open a tall slider, on the desktop dock and on the phone remote. A lock beside the new Chords key control decides what moves the chords and tabs: locked (the default) they follow the key, unlocked only the Chords key moves them and the key changer leaves them alone. The lock is saved per song and shared with the band.

## 0.59.1

Re-release of 0.59.0, whose build stopped at a lint error in the new cloud server code. Nothing else changed: member links can be issued from the desktop and Android apps.

## 0.59.0

Anyone signed in to the band cloud can now make a member link for somebody else: "Copy a member link" in the desktop cloud dialog, "Invite someone" on the Android cloud screen. Links give play and publish rights, never delete, and issuing is limited per person per hour. Opening the admin token as a join link now says so instead of failing silently. The cloud server's code now lives in the `server/` folder (no tokens or data).

## 0.58.1

A Chordify page that answers with a bot check is no longer remembered as "this song has no chords", so it is asked again later instead of staying empty forever.

## 0.58.0

Max quality is now a ★ in front of the stems label on a library card instead of a separate badge for every stem set. Online chord sheets are looked up much more reliably: a "feat." credit no longer hides the song, a title-only search is tried when the artist is credited differently, and sheets are fetched in the background for every song, not only when you open it. When no sheet exists, the chords header now says "detected from the audio · no online sheet found". Most Russian-language songs have no sheet on Songsterr, so they still use detected chords.

## 0.57.0

Songs now show the quality their stems were split at: a highlighted "★ Max" mark on the library card for Max, and a plain Fast, Standard or High mark for the rest. The band cloud upload button says whether the stems it sends are Max, and the quality is saved with the cloud copy.

## 0.56.1

Updating now always goes straight to the newest release. When the Homebrew tap lags behind (or several releases shipped in a row), the app installs the release itself instead of stopping at the next version in line, and the tap updates no longer run in parallel.

## 0.56.0

The app version now shows under "This device" in the phone's Controls sheet, on both Android and iOS. It is read from the installed app, so it always matches the build you are running.

## 0.55.0

The phone no longer has a Delete button inside a playlist; playlists are deleted on the desktop app. The back button in a playlist is now just an arrow, without the word "Playlists".

## 0.54.0

The phone now opens the Playlists tab first, with Songs second. Songs are sorted A to Z by default, and a selector next to the search box switches to Last added; the choice is remembered.

## 0.53.0

The phone no longer has buttons to remove songs from a playlist or move them up and down, which freed space in the song rows. Playlist contents and order are set on the desktop app only.

## 0.52.0

The split settings moved out of the top bar into a popup that opens when you press Split: what to prepare (stems and chords, stems only, chords only), the number of stems and the quality level with its size details. Settings now holds just "Reprocess all", and the button shows exactly how many songs are below Max.

## 0.51.3

Playlists on the phone now fit any screen width: the header buttons and the song rows wrap and shrink instead of running off the edge.

## 0.51.2

The "Reprocess all" button moved into the collapsed "Levels and file size" block in Settings, so the quality section stays short.

## 0.51.1

The build of 0.51.0 stopped on a code style check, so it was never published; this release carries everything from 0.51.0 (Reprocess all, the playlist cloud button, the collapsed quality details).

## 0.51.0

Settings has a "Reprocess all" button that splits every song in your library again at Max quality (songs already at Max are skipped; it shows the total time first and queues the work). The quality levels and file size details now sit in a collapsed block. Playlists get a cloud button: it uploads the songs of the playlist that the band cloud lacks, and once all of them are there the playlist says so. The playlist list itself reaches the phone only when the cloud server can store playlists; until then the chip says "Songs in the cloud".

## 0.50.4

The stem quality panel now states the file format (FLAC, 16-bit, 44.1 kHz, lossless), the size per stem and in total, and why higher levels sound better (more model passes; same file size, only longer processing). Playlists show a band cloud chip on desktop: synced, offline, or "cloud too old" when the cloud server has no playlist endpoint yet, which is why a playlist does not reach the phone.

## 0.50.3

The vocal stem now starts muted on every device (computer, phone, band cloud and offline modes) for songs without a saved mix; a mix you saved keeps its choice. On phones the search field in the top bar is roomier, with a shorter hint and a smaller Split button, so it no longer gets squeezed.

## 0.50.2

Songsterr tab parts are named by their instrument ("Alto Sax") instead of the musician's name ("Jesse Rutherford"). Tabs downloaded earlier are fetched again once, so they pick up the instrument names.

## 0.50.1

The fingering panel now stays when only the chords above the lyrics are shown (Chords block hidden); it can still be hidden by hand. Bars before the music starts are dimmed less, so the first bars no longer look dark. Switching a song to 6 stems keeps you in the song while it processes instead of sending you to the main page. The chords now name their source too: the online sheet and site it came from, or "detected from the audio".

## 0.50.0

Running apps now notice a new release while you work: the page asks every ten minutes and the app itself checks GitHub every hour with a conditional request, so an unchanged answer costs no rate limit. Stem quality in Settings now also shows how clean each level is (four dots), what it does to the result (bleed between stems, artifacts) and the passes and overlap behind it, not just the time.

## 0.49.0

Share is now one button that opens a small window: pick the song or the current moment, see the link, and copy it, so the separate "At this moment" button is gone. Stem quality in Settings shows every level with its time next to a bar and how many times slower than Standard it is, plus what the selected level does. In the player, the side menu now opens above the playback bar, so Settings and the other buttons can be reached. After an update the app now really reopens itself on macOS instead of only quitting. Songs whose lyrics were recognised from the audio get another look at Genius, so "Красота" by Марія Чайковська now shows the published words.

## 0.48.2

Release 0.48.1 never built because a lint error in its Genius search test stopped the pipeline; the test is fixed, so the Cyrillic-artist lyrics lookup from 0.48.1 now ships in this release.

## 0.48.1

Lyrics are now found for songs with Cyrillic or otherwise non-Latin artist names, such as "Марія Чайковська - Красота [feat. Би-2]". Genius slugs are Latin-only, so the guessed page address never matched and the web-search fallback is often blocked; the lookup now uses Genius's own search, by title and artist first, and by the sung lines when the title leads nowhere.

## 0.48.0

The tab bar being played is now a glowing playhead with a soft trail and an accent bar number, instead of a boxed highlight. Chords in instrumental breaks are shown in the lyrics when chords are placed above them, and the lyrics follow the chords through a break instead of jumping across it.

## 0.47.0

Playlists are now kept in the band cloud, so the desktop app and the phone see the same ones: they sync on start and after every change, newest edit wins per playlist, and a deleted playlist stays deleted on every device. The cloud server must serve `GET`/`PUT /api/v1/playlists.json` (`{"playlists": [...], "rev": "..."}`, `If-Match` on write, 412 on a conflict, 404 on an older cloud, which is ignored quietly). Tabs are laid out more cleanly, with fewer overlapping symbols.

## 0.46.1

The Mac and Windows app no longer freezes when a prismix:// link (a band invite or a song) is opened: macOS delivers the link on the window's own thread, and signing in there blocked it for good. Playlists are back on the phone in the app's band-cloud and offline modes: the Playlists tab was hidden there. With no host, they are kept on the phone, and can be created, renamed, filled, reordered and deleted like the host's.

## 0.46.0

New step-by-step guide for installing Prismix on iPhone and iPad, written for people who have never sideloaded: what to download on a Mac or Windows PC, which switches to turn on in iOS, how to add the Prismix source, how it renews itself, and fixes for the usual snags. It is linked from the install page, the Mobile app QR dialog, the README and the release notes.

## 0.45.0

Prismix now has an iPhone and iPad app. It finds your computer on the Wi-Fi (or scans its QR code), shows the phone page with lock-screen controls and background audio, and on iPad keeps the song list beside the player; the same split layout appears on Android tablets. It is free to install: add the Prismix source in AltStore or SideStore and it signs the app with your own Apple ID. Settings has a new Mobile app entry with one QR code that sends Android phones to the APK and iPhones and iPads to the AltStore install.

## 0.44.0

New Tuner in the sidebar, the bottom bar and the phone's Controls: it listens to your instrument and shows the note and how many cents off it is, for guitar (all the usual tunings, following the song's), bass, ukulele and violin, with an adjustable A4. A Tone tab plays a tuning fork or any open string as a reference; it works in the desktop app and in the Android app, which now asks for the microphone. Also updates FastAPI, Starlette, Pydantic, pytest and ruff.

## 0.43.0

Songs can now import a Guitar Pro (.gp) or MusicXML file as their tab from the Sources dialog; it is aligned to the lyrics like any other tab. Tabs also show strum arrows with ovals, palm-mute brackets that run across bars, chord names and time signatures taken from the file, and repeats and endings are unrolled into the played bars.

## 0.42.0

New Stem quality setting (Fast, Standard, High, Max) sets how thoroughly new songs are separated: higher levels average more passes for cleaner stems with less bleed, at the cost of time. Stems are already lossless FLAC, so file size is the same at every level; the setting shows the estimated time per level and the size for this computer, and switches to measured speeds after your first splits.

## 0.41.0

Tapping a band invite link no longer freezes the Android app: it shows "Signing in…" at once, a second request can no longer drop the first, a failed sign-in always ends in a message, a used link is not replayed on relaunch, and links inside the app never navigate it away from the player. Starting playback on the phone now takes audio focus, so Spotify, YouTube and other apps pause, and Prismix pauses if another app takes over. The open-link page opens Prismix when it is installed and otherwise offers the APK (on Android Chrome it goes there by itself); it also handles invite links.

## 0.40.0

Playlists can now be managed from the phone while it is connected to a computer: create one by name, rename it, add songs from the library, reorder them, remove songs, or delete it. The computer allows these edits (and only these) from phones on the network; importing by link and deleting songs stay on the computer. Offline and band-cloud modes still show no playlists.

## 0.39.0

Covers now appear at once: pictures are saved at a size that fits the screen (older ones are slimmed in the background), the first screenful loads eagerly, and each cover fades in over a quiet placeholder instead of showing the empty-image glyph, on desktop, the web remote and the Android app. A song dragged to a playlist now carries its cover along. Downloaded audio defaults to the best quality: the original stream with title, artist and cover embedded (Opus or AAC, no re-encode) and mixes default to FLAC; "Official Audio", "Official Video", "Topic" and similar tails are gone from tags and file names, which read "Artist - Title".

## 0.38.2

On the phone, the Tab view no longer disappears after you open a song that has no tab: the view you chose is restored for the next song, instead of staying on Lyrics until the page is reloaded.

## 0.38.1

Share no longer freezes the desktop app: the link is copied without a blocking prompt, the button flashes on click, and a failed copy shows the link in a notice. In the tab picker a lone "Other" instrument now carries its own name, and several of them get a dropdown to pick each one.

## 0.38.0

Songs processed by an older release are now brought up to date in the background: each cached result (chords, lyrics, tabs) carries the schema it was made with, and when a release changes one, that result is redone after the app starts, a song at a time, without touching your tab edits. Songs already in the cloud are sent again once upgraded; stems are never re-separated.

## 0.37.0

Auto-transcription now signs you in to Hugging Face from inside the app: press "Sign in", confirm the shown code in the browser, and the model downloads, with no token to copy and no terminal. The model's license still has to be accepted once on its Hugging Face page, which the dialog links to.

## 0.36.1

The downloadable apps now include the auto-transcription model code and the Guitar Pro / MIDI readers; 0.35.0 and 0.36.0 builds were made without them, so those features only worked from source. The build checks at startup that they load.

## 0.36.0

Pick a folder of Guitar Pro (.gp3–.gp5), MusicXML or MIDI files you already have (Settings → Tab files) and the app matches them to your songs by name, keeping only files that fit the recording bar by bar. Missing drums are now also written from the drum stem when you transcribe missing instruments; this is onset-only (which drum, when) and made by the app, so check it by ear.

## 0.35.0

Instruments that no published tab covers can now be written out from the recording itself: the separated stems are transcribed by the open MuScriptor model and laid on the recording's own bar grid, so they line up with the chords and the player. These parts are labelled as made by the app and are less exact than a published tab. It needs the optional `autotab` extra and a free Hugging Face login with the model license accepted (the weights are non-commercial); the button is in the song's sources dialog.

## 0.34.0

Tab lookup is now cover-aware: when a track looks like a cover, the original named in its description, tags or title is searched on Songsterr too, and it still has to fit the recording bar by bar, in the recording's key. Bars where the tab disagrees with the chords heard in the recording are outlined with a dotted amber border, so a cover that changes the harmony is visible at a glance and the detected chords above the bar remain the reference.

## 0.33.0

The system player (phone notification bar, Mac Now Playing and media keys such as F8) now shows the song cover and can be controlled with play/pause and skip keys. On the phone app Back closes an open popup such as Settings first instead of jumping to the connection page, and Settings gains a "Hosts & band cloud" entry. Share now copies an https link that chats make clickable and that opens the song in the app; a prismix:// or share link pasted into the search box opens the song too. Signing out of the band cloud asks for confirmation, and the player header is tighter so lyrics and chords get more room.

## 0.32.3

Opening a song now shows real loading progress: the bar used to jump to 100% at once when the server sent no file size (typical for phones joined to a host). It now counts fetched and decoded stems and only fills when they are ready. Song covers on the phone page load more reliably: a failed cover is retried, then falls back to the YouTube thumbnail, and covers are cached for an hour instead of being re-checked on every scroll.

## 0.32.2

The "Updating Prismix" popup is now a small card in the bottom corner and no longer blocks the screen. In the desktop sidebar, Settings sits right under the last button and opens inline, with no duplicate title, close button or extra background, so the player gets more room. The white background in the fingering panel now covers only the chord diagram, not the whole panel. A drum part with a single bar now shows a red countdown number instead of yellow. The percussion clef column left of the drum bars is gone, as it carried no information.

## 0.32.1

Opening a song hung on "Loading stems…" forever: the mixer's small stem list, added in 0.28.0, read volumes from stems that had not loaded yet and threw before loading began. It now starts at full volume and loads normally. Settings in the desktop sidebar now unfolds upward inside the sidebar instead of opening as a floating panel beside it.

## 0.32.0

Installing an update now shows an "Updating Prismix" popup with a pulsing icon, a progress bar and what is happening (downloading, installing, restarting) from the moment you click, so it is clear it started. The restart buttons are renamed "Install update", since Prismix restarts by itself afterwards.

## 0.31.0

Settings has a "Check for updates" button, and the app now looks for a new release when it opens and again whenever its window comes back after 30 minutes or more, instead of only once at launch. Stems could stop processing because the phone/LAN servers started a second copy of the job queue on their own thread; they no longer do, so splitting works again after a restart. The scroll magnet from 0.30.0 is gone (it grabbed ordinary scrolling), the filled cloud on synced songs is white, and "at this moment" is now its own Share button.

## 0.30.3

The Settings panel on desktop now opens by growing upward from the bottom of the sidebar instead of appearing at once, and honours reduced motion.

## 0.30.2

The release build of 0.29.0 to 0.30.1 stopped at a lint error in the new Chordify reader; this version fixes it and carries everything from those releases (ranked tab choice, compact player with the scroll magnet, no more answering for other local apps).

## 0.30.1

Prismix no longer answers for other local apps. Its bare-name ports 80 and 443 (for `https://prismix.local/`) were open on every interface, so `https://nsgen.localhost/` on the same computer landed in Prismix. They now listen on the Wi-Fi address only, following it when it changes, and any request for a `*.localhost` name other than `stems.localhost` is refused. Restart Prismix to release the old listeners.

## 0.30.0

The player is more compact: smaller margins and padding around the header and the blocks, so more of the lyrics, chords and tabs fits on screen. Scrolling down from the stems now settles the lyrics, chords and tabs row so it fills the screen above the dock. The pull is gentle and only works near that position, so a deliberate scroll is never blocked, and it is off when the system asks for reduced motion.

## 0.29.0

Tabs are now chosen, not just accepted: every Songsterr candidate is fitted to the recording and ranked, and the best one becomes the template that is aligned and gap-filled. The ranking weighs the bar fit, whether the artist matches the track, whether the tab had to be transposed, and how well it sticks to the chords Chordify lists for the same video (only its public page summary is read). A tab by a different artist in another key with a loose fit is now rejected, which fixes a wrong "Рондо" tab being picked for a Сироткин track. Tracks checked earlier keep their old result until the tab search is re-run.

## 0.28.0

The player's three-dots menu now starts with a small stem mixer: mute, solo and volume for every stem, in step with the big mixer above. Songsterr tabs counted at half the app's tempo (bars twice as long as the recording's) are now recognised as well, next to the double-tempo ones from 0.27.1, and the layout that explains the recording's bars best is chosen. Saved stem volumes now also show on the big mixer's sliders when a song is opened.

## 0.27.1

Songsterr tabs written at double the tempo the app measures (133 BPM against 66.7, so every tab bar is half a recording bar) are no longer rejected. Their bars are merged in pairs so they line up with the recording bar for bar, and the tab then plays and follows like any other. Songs that were already checked and recorded as having no tab need a new tab search to pick this up.

## 0.27.0

New Share button in the player copies a `prismix://song/…` link to the song, and "at this moment" makes it open at the current position, so the lyrics, chords and tabs land in the same place. Opening the link in the desktop app goes straight to that song and, if it isn't in the library, downloads it from the band cloud first. Android doesn't open these links yet.

## 0.26.1

Settings works again on the desktop layout: it opens beside the left rail, bottom-aligned with the Settings button, and the player bar no longer covers that button. The empty space above the first lyric line and the first chord bar is gone. In the chord panel the current and next fingerings are white cards with the chord name above the diagram, in the chord's colour.

## 0.26.0

Spotify links now find the right YouTube video more reliably: if the first search isn't a convincing match, other searches are tried, and the artist's own channel and the song's length count for more. Songs added from Spotify also remember Spotify's artist and title, so lyrics and chords are looked up by the real song name even when the video's own title is messy. Songs already matched before this update keep their old match.

## 0.25.0

The big drum countdown now changes colour with the pattern: green on the first bar, through yellow, to red on the last one. A pattern that is only one bar long just shows a plain 1.

## 0.24.0

Songs on the main page and in playlists now show a small icon for each instrument that has a tab (guitar, bass, keys, drums, other). Several parts of one instrument, like lead and rhythm guitar, show a single icon.

## 0.23.0

The studio (stems) page now has the same left navigation rail as the main page. Moving a sticker no longer fails silently: if the host can't save it you get the reason, and stickers can be dragged by touch. A "Method Not Allowed" on deleting or moving a sticker means the running host is an older build, so restart it.

## 0.22.1

Selecting a drum tab now opens the lyrics side by side with the tab instead of with chords above the words, since drums have no chords. Your saved layout comes back on other instruments, and a manual switch while on drums only lasts until you leave them.

## 0.22.0

Lyrics and tabs now scroll like a teleprompter: the line or bar row being played always sits at one fixed spot with the next lines visible below it, and when the next one's time comes the text eases up so it takes that spot, instead of drifting continuously. Lyrics and tabs share the same spot and move together; the same applies to lyrics alone and tabs alone.

## 0.21.0

Guitar and bass tabs now follow playback exactly: bar positions were measured wrongly under the pane's zoom, and the lyric and tab panes anchored at different screen heights. Switching Guitar, Bass or Drums jumps straight to the bar playing now. Drum patterns detect cycles of 1, 2, 3, 4, 6 or 8 bars and show a single large bars-left number with no extra wording.

## 0.20.0

- Drum tabs show each repeated pattern once with a sweeping line and a bars-left countdown; a few bars before it changes the next pattern appears dimmed below and replaces it on time. Nothing scrolls. The Scroll button brings the full chart back.
- Chord names no longer appear on drum bars, and the dock's upcoming-chords strip is hidden while a tab is on screen.
- The lyrics column is narrower by default, ignoring very long lines when sizing it.
- The Playlists button is gone from the desktop top bar (the Playlists block on the main page stays) and the band logo in the sidebar keeps its proportions.

## 0.19.0

- The desktop sidebar is a slim icon rail that opens on hover, shows the band avatar once you are signed in to the cloud, and drops the Library and Playlists items.
- Stickers are saved and deleted over HTTP, so "Not connected" is gone; the cross button is removed and stickers still drag to any lyric, chord or tab bar.
- Lyrics for titles like "Artist - и Guest - Song" now try each part on its own, and looped Whisper output is discarded; the player dock keeps a fixed height.
- Drum tabs scroll with the lyrics and line up with their lines again; the paged view is now opt-in through the Pages button.

## 0.18.0

- Desktop gets a left sidebar (Library, Upload, Playlists, Band cloud, Band, Settings) with the search bar left on top; phones keep the bottom bar.
- The library can switch between cards and a compact list, and a Recently opened shelf sits above it.

## 0.17.0

- Drums show one page of eight bars at a time with a "bars left" countdown and the next page dimmed below; a Scroll/Pages button switches back to the scrolling chart.
- The macOS app now publishes Now Playing (Control Center, media keys, lock screen) and obeys play, pause, skip and seeking from it.

## 0.16.0

- Lyrics: every recognised word is checked against English and Russian dictionaries (misspellings repaired, invented lines dropped), and when nothing is found by title the recognised words are matched against lyrics already in the library and a web search, so covers and odd uploads get the real, timed text.
- Tabs follow playback continuously instead of jumping, and the follow position is measured in the visible area, so the current bar no longer hides under the player dock.
- Mini player controls react instantly and the popover no longer reloads on every open.
- Media controls: the background audio now carries an inaudible signal so Firefox/Zen and WebKit list Prismix in their media controls.

## 0.15.0

- Stickers can be dragged to a new moment, deleted with a × on the sticker, and are readable on an opaque card.
- Fingering is only for string instruments with a fretboard (not bass, drums or keys), has its own show/hide button, is larger, and its settings are open in the panel. The player strip no longer shows fingering, the chord grid no longer highlights it, and "Next" is no longer printed on the next chord.
- Cloud: songs not in your library show their cover (with a fallback to the video thumbnail), and any cloud song can be deleted after a confirmation.
- Tabs: fixed a crash while fitting tabs to a recording when notes carry technique flags, which left some songs without tabs.
- Lyrics: "(unofficial)", "(audio)" and similar tags no longer break the lookup, audio-only results are retried once, speech recognition uses Whisper large-v3-turbo (about 1.6 GB, downloaded on first use), and impossible words are dropped.
- With synced lyrics, tab and drum bars share a row with the lyric line they are played under, so both scroll together.

## 0.14.0

- New "Play on" button (like Cast or Spotify Connect, no Spotify account needed): send Prismix's sound to another output on this computer (speakers, AirPlay, Bluetooth) or to a phone connected through Band. The choice is remembered.
- The accent colour follows the cover of the open song, in both themes.
- On phones: a bottom navigation bar (Library, Upload, Playlists, Cloud, Band) and a swipe-down handle to leave the studio; the mini player sits above the bar.
- Top bar fits at any desktop width; buttons no longer stack or get cut off.
- Library covers that were missing (a certificate error while downloading them) are fetched again on startup.

## 0.13.0

- The menu-bar mini player shows the song cover; Now Playing, the media overlay and Android already do.
- New look: deep zinc-950 dark theme by default (cards #18181b), with a refreshed light theme; frosted-glass top bar, controls and mini player. The theme still follows Settings → Theme.
- The cloud badge on covers and list rows is readable on any cover in both themes.
- The song keeps playing when you go back to the library; a mini player at the bottom shows it with play/pause, time and a way back, or stop it with ✕.
- Chord fingerings are three blocks: now and next (also shown in the chord strip above the controls), all chords, and settings. Point at any chord (tap on a phone) to see its fingering; both can be switched off in Settings. The tuning and chord-key dropdowns are readable and fit the block.
- Lyrics, chords and tab panes are taller and size themselves to the screen above the controls, so the line being sung is never hidden under them.

- "Restart to update" really restarts the app and is a proper button; it is enabled only when nothing is processing. When an update is ready, a pop-up and a macOS banner (with the app icon and a Restart Now action) appear.
- "Preparing songs" no longer starts over on every launch: songs that could not be completed are retried at most once a day. The pop-up is semi-transparent until hovered, opens a list of the songs being prepared (each one a link) and uses the app icon.
- The cloud screen is headed "TigerKiss cloud" instead of "not on this computer".
- The "Stickers" button is now "Notes". Notes gain Play and Pause symbols and a third visibility option, "Show on hover" (next to "Show on tap" and "Always show").

## 0.12.0

- The Android app names the band cloud after the band and shows its logo ("TigerKiss cloud"), in the player header and on the cloud screens; unknown clouds stay "Band cloud".
- While the band cloud is open, the app now watches the Wi-Fi for a Prismix computer. When one appears it offers to join it with a card over the player, or, if the app is in the background, a notification with a Connect button. "Not now" is remembered until the app is closed.
- Stems you have muted (or that a solo silences) no longer use CPU while tempo or key is changed, so the phone lags less with many stems; they start again, in sync, when un-muted.
- The Drums role now really opens the tab view by default (songs without a tab still open on lyrics).

## 0.11.0

- Smoother playback on phones and laptops. At normal tempo and key the stems now play directly, with no time-stretch processing (the heavy part that made phones lag); the stretch engine and its memory are only used while tempo or key is changed.
- Following the host no longer jumps around: sync only re-seeks after real drift (over 120 ms, twice in a row).
- The Android app keeps cloud stems on the phone after the first download (up to 1.5 GB, oldest songs dropped first), so a song opens instantly the next time.

## 0.10.0

- Phone page: picking a song shows a loading bar with progress while its audio downloads, so it no longer looks stuck.
- Phone page: sound is more stable. Overlapping downloads are merged, a stale player can no longer replace a new one, and a suspended audio engine is woken up or reported instead of silently "playing".
- Tempo, key and chord key moved next to the stems in one Playback & stems panel.
- Stems get "M" (mute) and "S" (solo) buttons, as on the desktop; they name their action (Mute/Unmute, Solo/Unsolo) for screen readers and work on the host in Follow mode and on the phone otherwise.
- Drum tabs now show (hi-hat/cymbals, toms, snare, kick lanes); the Drums role opens them by default.
- Tab, chord and lyric views keep the playing row, with its lyrics, in view instead of drifting to the bottom of the screen.

## 0.9.4

- The Android app is now just "Prismix": its name on the phone, its title screen and the release file (`Prismix.apk`, was `Prismix-Band.apk`). It installs over the old one and keeps its settings.

## 0.9.3

- Releases made in quick succession no longer queue up: starting a new build cancels the one still running for the previous version.

## 0.9.2

- The Follow button no longer lingers on the main page after leaving a song, and it now appears while a song is paused when you scroll the lyrics or chords away. Its icon is centered in the button.

## 0.9.1

- Notices that are not errors ("Added to …", "Moved to …", sync done) are no longer red: successes are green, hints are neutral, and both fade after a few seconds. Red stays for errors.

## 0.9.0

- Updating shows overall progress in Settings: a percentage, a progress bar and a short live note (download size and speed, refreshing Homebrew, installing, restarting).
- The queue shows the song's real name instead of a YouTube id while it waits.
- Dropdowns and text fields share one modern look everywhere, including the chord key, capo and tuning pickers that were unstyled.
- Tapping ⌘ alone opens the shortcut sheet; combos such as ⌘⇧S, even ones the system handles itself, no longer trigger it.

## 0.8.0

- macOS menu-bar mini player: an icon in the menu bar opens a popover with play/pause, seek, per-stem volume, mute and solo, master volume, tempo and key switchers, and the current BPM and key. It drives the song playing in the main window.
- The phone app shows the song's BPM (at the current tempo) in the player bar.
- Fixed per-stem volume sliders on a phone in Follow mode: the host ignored those commands.

## 0.7.0

- Updates install themselves: the app downloads a new release in the background and, once nothing is running, shows a native macOS alert with a Restart Now button (Settings offers the same on every platform). It never restarts by itself, and refuses while songs are being split or prepared or the Band cloud is syncing.
- The processing queue is now a small dock in the corner showing the running song, expandable to the whole queue. Starting a second song no longer hides the first one's progress.
- Fixed "No such file or directory … bs_models.json" in the packaged app: the separation model's data files are now bundled. A model that cannot load now gives a readable error.

## 0.6.1

- Guitar tunings: pick Drop D, half or whole step down, Drop C, DADGAD or an open tuning (or the one the song's tab uses) and the chord diagrams and names follow it. Prismix says in plain words how to fret a down-tuned guitar and suggests a tuning when it makes the chords easier.
- The key you set for a song (audio key, chords-only shift, guitar tuning) is saved with the song and shared through the Band cloud, so everybody opens it the same way. The cloud server must keep the new `setup` field of the song manifest.
- Uploaded files can be renamed by clicking the title. "(Караоке)" is no longer part of song titles.
- Lighter on memory: the separation, lyrics and alignment models are released when the queue is empty.

## 0.6.0

- Tag cut without its version bump; 0.6.1 is the same code, properly versioned.

## 0.5.0

- Dragging a song into a playlist moves the whole card (it lifts off as a tilted ghost, and playlists pulse as drop targets), not just the cover.
- Cloud markers: a song not in the cloud has an always-visible Upload button; one that is shows a white cloud on hover. Playlist rows carry the same markers, with Download for songs that are only in the cloud.
- "Sync" button above the library uploads what the cloud lacks and downloads what this computer lacks; a song already in the library is never downloaded or overwritten.

## 0.4.0

- The in-app update goes through Homebrew when brew installed Prismix (`brew update`, then upgrade of the prismix cask only), so brew's records stay correct; it retries once if another brew holds the lock and falls back to the release download if brew fails. Other installs update from the GitHub release as before.

## 0.3.0

- Cloud and library are one list: every song shows a cloud badge (outlined with an arrow = not uploaded yet, click to upload; filled = in the cloud). Songs only in the cloud sit in their own section; Download turns one into a normal library song with stems, lyrics and tab, no reprocessing.
- A cloud that has a registered band (TigerKiss) shows the band's name and logo in the app; other clouds stay "Band cloud".
- Android: a band cloud invite link opens the app and signs in, instead of the browser chooser (needs the cloud site to publish its app-link file).

## 0.1.0

- Processing a song can be cancelled: a Cancel button on the progress card and on every waiting or running row in the queue.
- Uploading to Band Cloud can be cancelled with a ✕ next to the upload button. Files already sent stay invisible until a song's commit.

## 0.0.51

- Band Cloud: one kind of link for everyone. Paste the invite link in the desktop app (no address or admin token field) and you can play and publish. Removing a song for everyone stays with the cloud admin.
- Clicking the link on a computer opens the Prismix app and signs it in, or the web player when the app is not installed.

## 0.0.50

- Homebrew: the cask uses the current `postflight_steps` form, so `brew install --cask prismix` no longer prints the deprecated `postflight` warning.

## 0.0.49

- Android: the Band Cloud screen is the app's own player now, with the same lyrics, chords, tab, mixer, tempo and key, fed from the cloud. Publishing also uploads the song's structure, lyrics and tab so members see them.
- Android: the invite link opens the app and signs in on its own. If the phone keeps the link in the browser, the web player opens instead.

## 0.0.48

- Android: Band Cloud sign-in is one field now. Paste the invite link; it already carries the cloud address and the token, so nothing else is asked.

## 0.0.47

- Tabs: bars where the recording plays but the tab rests (an instrument dropping out mid-song, a tab that stops early or skips a repeated section) are now filled from the tab's own bars that match the recording's chords almost exactly. Filled bars have a dashed outline; anything without a close match stays empty.
- Android: a build can carry an encrypted read-only Band Cloud invite from a local, untracked file, so the app signs in on first launch. The public release build contains none.

## 0.0.46

- Fixed the Settings button doing nothing in the desktop app: the panel no longer depends on the browser popover feature, and closes on an outside click or Esc.

## 0.0.45

- Band Cloud: sign in with the admin token on the computer to publish a processed song to your private band cloud, and see the cloud library beside the local one. The Android app has a new Band Cloud section: paste a member invite link, then browse, stream with seeking and download. The LAN connection page is unchanged.
- Stickers: pin a symbol and an optional comment to a moment of the song, from the computer or a phone. It appears on the lyrics, chords and tab for the whole band, and the comment is either always visible or shown on tap.

## 0.0.44

- Score fixes: the key signature now follows the notes (no more sharps over flat songs), staff lines run through the clef column, flags are curved, and rests keep clear of stems. Tabs open larger and have A− / A+ buttons to change their size. The Video button is gone from the bottom bar. Lyrics light up a little earlier to cover output latency.

## 0.0.43

- Keys and other pitched instruments now show as staff notation (treble and bass clefs, key signature, stems, beams, rests, ties) instead of numbered tab. Drums are a new part and show as a percussion score. Numbered tab stays for guitar and bass only. Cached tabs refresh once to add the drum parts.

## 0.0.42

- Chords above the lyrics: a line that begins over a chord that started earlier now shows that chord (dimmed) instead of leaving the first words bare. Settings open as a small panel under their button, with no dimming or blur of the page. The tab instrument picker is Guitar, Bass, Keys and Others, each with a dropdown of its parts by name. Notes (flats or sharps) stay a per-device setting. `scripts/build-mac.sh --install` builds and installs the Mac app locally.

## 0.0.41

- Tabs now look like printed tab: every bar of the tab in its own order (none dropped when the recording match skips one), section names, tempo, rhythm stems and beams, ties, slides, hammer-ons, dead notes and let-ring brackets, with bars sized to their content. Cached tabs refresh once to pick this up. The background-fetch panel no longer covers the player.

## 0.0.40

- Chords, lyrics and tabs are now fetched in the background for every library song that lacks them, so songs open with everything ready. A translucent panel shows the progress and hides itself when all is done.

## 0.0.39

- Fixes 0.0.38, where the page stopped starting: Settings did nothing and the library never finished loading.

## 0.0.38

- Android app: only local-network addresses are joined, so a link or QR from elsewhere cannot point it at the internet. It re-searches when Wi-Fi returns and the host is gone, and a name that nobody answers to now ends in "not found" instead of searching forever.
- Android app: the notification and battery prompts are asked once instead of on every media update, the cover no longer reloads every few seconds, and the connect screens scroll, with rounded buttons that react to touch.
- Band links reconnect on their own with backoff, notice a dead Wi-Fi within seconds, and retry the moment the network or the tab comes back. The phone link, QR and mDNS name follow the computer when its address changes.
- A stalled phone no longer freezes updates for the rest of the band. Another website can no longer drive this computer's API or its band socket.
- Joining a computer gives clearer errors and cannot be double-submitted; buttons have disabled, touch and hover-less states, and dialogs animate in.

## 0.0.37

- Settings no longer says Up to date when a newer release exists; the update check ignores the rolling master build.

## 0.0.36

- A Notes setting (Auto, Flats, Sharps) in the app and on phones decides how chords and keys are spelled; Auto follows the key.

## 0.0.35

- The chord header links to the exact page the chords were matched to, with its artist and title.

## 0.0.34

- Chords and tab can be read in another key without moving the audio (Chord key, on the computer and on phones).
- A tab found for another key than the audio (a karaoke cut, a lowered cover) is now matched and shifted to the audio's key.
- Changes to tempo, key, chord key and song show for everyone, with who made them.

## 0.0.33

- A Queue button on the host opens the processing queue: the song being prepared with its progress, the ones waiting in order, and the latest finished. A waiting song has a Run next button that pauses the current one and starts it first.

## 0.0.32

- Hear here on a phone now makes the phone play and the computer go quiet. In the Band dialog the computer can pick which device plays the sound: itself or any connected phone. Phone sound errors now show a message instead of failing silently, and a phone wakes its audio on the next touch.

## 0.0.31

- Settings moved behind a gear button (theme, shortcuts, version and update), and Band and Join are now one Band dialog with two tabs. Clicking a queued song in a playlist now processes it right away: the song being processed pauses and continues after it.

## 0.0.29

- The desktop app updates itself: when a newer release exists, click the update link and Prismix downloads it, replaces itself and reopens. Versions before this one need one manual update first.

## 0.0.28

- A phone in Hear here mode can play the room's sound while the host goes silent. The phone's tempo and key controls now show the song's BPM and key name, the master volume shows a percentage, and tab chord names no longer overlap.

## 0.0.27

- `prismix` in the terminal now offers band mode by default, so the Band panel shows its QR code in the browser version too. Add `--no-share` to keep it local.

## 0.0.26

- A desktop can join another desktop's band: click Join, pick a host found on the network (or type its name or address), and the window shows that host's library and follows its player like a phone does. Leave from Controls, Joined host. The host's certificate is trusted for that session only, and a PIN or view-only lock set on the host applies.

## 0.0.25

- The app checks GitHub for a newer release and shows Update to vX.Y.Z next to the version label; it downloads the installer for your system, or opens the release page where there is none.

## 0.0.24

- Offline mode in the Android app: tap Save next to a song (or Save all in a playlist) while connected, and its stems, lyrics, chords and tab are kept on the phone. Without the host, the app offers Play saved songs, which opens the same page in Solo with the saved songs only, so the band can rehearse anywhere. Tap Saved, then Remove?, to free the space. The menu's Offline switch, Keep every song I open, saves each song as you open it.

## 0.0.23

- Songsterr and Soundslice tabs now keep every instrument of a song: all guitars, basses, keys and other parts, each switchable (instrument buttons, then 1/2/3 within one). Cached tabs refresh on their own.
- Tabs can be edited in place: Edit, click a spot on the staff, type a fret, arrows move, Backspace deletes, Undo. Edits save automatically per part, survive re-downloads, and Original restores the downloaded tab.
- The phone shows the same instrument and part pickers.

## 0.0.22

- Desktop app and `uv run prismix` now share one library and one set of playlists (the per-user app folder), so a song split in one is already there in the other. Existing `./data` libraries are merged into it.
- The phone's Stem volumes dialog controls the host's stems in Follow mode (volume, mute, reset); in Hear here and Solo it still shapes only the phone's own sound.
- The phone's position bar follows your finger and seeks once on release instead of jumping back mid-drag. Tapping a lyric line or bar seeks in every mode, not only Solo.

## 0.0.21

- Mashup covers: the new Sources button in the lyrics header names the song the words come from and the song the chords come from. Lyrics are fetched for the first and laid onto these vocals, online chords for the second are matched in any key, and wherever the recording goes its own way the detected chords stay.
- Tabs from Soundslice: paste the link of a public slice in the Sources dialog and its guitar and bass tab is matched to the recording's bars like a Songsterr one; a slice that is not this recording is refused.

## 0.0.20

- Lyrics and chords stay level on songs whose synced words stretch across an instrumental: a line is no longer held for tens of seconds, and a long run of bars next to one line scrolls on its own instead of pushing the text out of view.
- Scrollbars in the lyrics, chords and tab panes are hidden and appear only while you scroll by hand.

## 0.0.19

- Removed the "Chords aligned with … / agrees / differs / Use tab chords" strip under the chords. Online chords still apply in the background.
- A chord that carries on from the previous line is no longer repeated at the start of the next one. Chords above the lyrics now take their own space, so chords never overlap each other or the words.

## 0.0.18

- Instrumental stretches show a small ♪ in the lyrics instead of a tall empty gap: the lyrics wait on the note while the chords keep scrolling.
- Removed the Reanalyze button, the bar count and the "Check against online chords" button; online chords are matched automatically. The Follow playback button is now a small icon.

## 0.0.17

- Playlist tags have their own colors: amber for queued, blue for processing, gray for not split yet.
- Chord fingerings now sit in the same row as the chords. A divider between lyrics and chords resizes both (double-click for automatic), and by default the lyrics column widens so long lines fit. The Music and Lyrics jump buttons are gone from the player.

## 0.0.16

- Playlist dragging rebuilt: a copy of the song follows the pointer, the others make room live, and dropping on another playlist or Library works from anywhere on the row. Fixes songs not moving at all.
- Fix: the playlist status refresh crashed once a song turned ready, so progress stopped updating. Songs waiting in the queue now say "Queued".

## 0.0.15

- Fix: the playlist drag styles (grip, dragged row, drop targets, song numbers) had been lost from the stylesheet in 0.0.10, so dragging looked broken. Restored, and the dragged row now lifts with a shadow while the cover no longer drags on its own.
- Prepared songs in a playlist show a green dot instead of a "Ready" label.

## 0.0.14

- Playlist songs move only by dragging, and you can grab a song anywhere on its row (not just the grip); the ⇄ move button is gone.
- Starting a song from a playlist is now obvious: the row says "Starting…" then shows progress, and the progress card stays pinned at the top with a short highlight.

## 0.0.13

- Clicking a not-yet-processed song in a playlist now processes just that song, instead of asking you to use Process all.

## 0.0.12

- Library and player covers fall back to the YouTube thumbnail when the saved cover file is missing, instead of showing a broken image.

## 0.0.11

- The lyrics layout button now names what a click does ("Chords above" / "Side by side") instead of the current state.

## 0.0.10

- Tabs now share the Chords column beside the lyrics: a Chords | Tabs switch swaps them, bars align with the lyrics, each bar shows its chord, and strings are labelled with note names.
- New "Follow playback" button (key F) appears when the lyrics, chords or tabs are scrolled away from the playing position; manual scrolling now holds until you press it, seek or play.
- Calmer player: chord pills no longer overlap the lyric line and the dock is tighter.

## 0.0.9

- Playlist songs move freely: drag a row by its grip to any position (the page scrolls at the edges), drop it on another playlist or on "Library" shown while dragging, or use the new ⇄ button to move it to the top, bottom, another playlist or back to the library.
- Library cards can be dragged onto a playlist card to add the song there.

## 0.0.8

- Chord fingerings moved to a page side bar outside the Chords block, so the chord grid keeps its width.
- Chords found online (Songsterr) are looked up automatically and used by default; the detected chords remain the fallback.
- Guitar and bass tablature has its own Tabs block in the desktop UI, following playback and seekable by bar.
- Playlist previews (Spotify and YouTube) are numbered, and saved playlists have a three-stripe grip to drag songs into a new order (Alt+Up/Down from the keyboard).

## 0.0.7

- Pasting a Spotify playlist works on machines without system root certificates (the desktop builds), and matching a playlist's songs to YouTube no longer fails when several searches run at once.
- Every link Prismix opens goes to the Zen browser when it is installed, otherwise to the default one.
- Chord fingering diagrams sit in a side bar next to the bars, so they stay in view while the chords scroll.
- Light theme: song-part labels, the section strip and dimmed lyrics are readable on white.
- The lyrics header shows only a quiet gray Genius link instead of the long status line.
- Android release APKs are signed with one fixed key, so each update installs over the last. Desktop builds stay unsigned (paid); `packaging/SIGNING.md` lists the free options.

## 0.0.6

- Spotify links work like YouTube ones: paste a track to split it, or an album, playlist or artist link to open it in Playlists and save or process all. Each song is matched to a YouTube video by length and name; nothing is downloaded from Spotify (up to 100 songs per list).
- The Android app reaches the host even with a VPN or per-app proxy on the phone (for example Cloudflare WARP): its traffic is pinned to the Wi-Fi network.
- The Android app takes a host by name (`prismix.local`) as well as by address, and shows "Connecting…" until the page is there instead of a black screen. A host that moved is found again.

## 0.0.5

- With several hosts on the network the Band app lists all of them, showing which ones it has joined before and when; a single host is still joined directly.
- Each host has a name you can change in its Band panel, by default "User · computer", and phones see that name.
- The screen stays on while music plays (the app and the phone browser) and is released when playback stops.

## 0.0.4

- Phones open `https://prismix.local/` with nothing to add: the host also listens on 443 (and redirects plain http), keeping 8443 for the Android app.
- Landscape on the phone gives the song more room: slimmer header and a one-row player.
- The phone no longer reuses an old copy of the library list, so songs added in the browser show up in the app too.
- Model names are clearer ("4 stems" and "6 stems · Deep"), and a failed job says what went wrong instead of a generic message.

## 0.0.3

- Songs get a Tab view on the phone: the best matching guitar and bass tab from Songsterr, checked bar by bar against the recording and shown with lyrics and chords. Songs without a trustworthy match have no tab.
- Chords sit on the letter where the strum starts, not just on the syllable.

## 0.0.2

- The phone has a Stem volumes screen: a level and a mute per stem for the sound played on that phone.
- Buttons on the phone respond to a tap with a ripple and a short vibration.
- The Android app can save the original audio, or every stem as its own file, to Music/Prismix as M4A.
- Exported and saved audio carries the cover, title, artist, album, year and genre from the iTunes catalogue (the YouTube title and a square thumbnail when nothing matches), in MP3, M4A and FLAC.

## 0.0.1

- Stem separation, a synced lyrics and chord studio, and Band mode: phones on the same network follow or drive the host's player.
- Playlists: add songs from the library to a new or existing playlist, or paste a YouTube playlist link (or pick one from a channel) to save it and split every song in it. Playlists show on the main page and on the phone, and you can switch songs inside one.
- Lyrics on the phone are highlighted continuously and scroll with a damped glide instead of jumping.
- The Android app shows the song in the system media controls, keeps playing and syncing with the screen off, and asks once to be exempt from battery saving.
- The Android app can scan the host's QR code.
