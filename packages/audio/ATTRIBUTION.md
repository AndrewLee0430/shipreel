# packages/audio — attribution and license record

Every file in `library/` is dedicated to the public domain under **CC0 1.0** (https://creativecommons.org/publicdomain/zero/1.0/). CC0 needs no credit, so ShipReel users may use generated videos commercially without attribution (PRD F-9 v1.7, ARCHITECTURE ADR 22). This file records where each file came from anyway, so the license can be re-checked.

- The public repository keeps 3 of the 24 tracks collected (H11, founder 2026-11-16; see "Known doubts"); the other 21 were removed with their files, and their provenance stays in the development history. Collected 2026-10-14 (10 tracks, the SFX) and 2026-10-21 (14 tracks, Q2) from OpenGameArt.org. Each file's own page shows **CC0 as its only license** (the page links only to the CC0 1.0 deed). This was checked on the page HTML, not through the site search filter, and re-checked for all 14 pages before the files were committed (2026-10-14); the 13 Q2 pages (14 tracks) were checked the same way on 2026-10-21, submitter = author on each.
- The committed files are the downloads byte for byte. `library.json` holds the full SHA-256, size, download URL and the quoted license evidence for each file; `pnpm --filter @shipreel/audio analyze-library` refuses to run if a file no longer matches its recorded hash.
- A file with incomplete license information must not be added: `library.json` is validated on load (license id, deed URL, evidence, source page, author, hash), and the package tests check every file against it and against this table.

## Music (3 tracks, 12.6 MB; the SFX add 0.3 MB)

| File | Title | Author | Duration | Source | License | SHA-256 |
|---|---|---|---|---|---|---|
| `music/fupi_slampe-synthwave-house.ogg` | Slampe - Synthwave House | Fupi | 154.4 s | [page](https://opengameart.org/content/slampe-synthwave-house) | CC0 1.0 | `9953b5f9a16c7a6b…` |
| `music/holizna_advertisements.mp3` | Advertisements | HoliznaCC0 (Holizna) | 183.2 s | [page](https://opengameart.org/content/chillout-instrumentals-collection) | CC0 1.0 | `a64f13ec7490732c…` |
| `music/of-far-different-nature_funky-house.mp3` | Funky House | Of Far Different Nature | 68.7 s | [page](https://opengameart.org/content/funky-house) | CC0 1.0 | `2dac2b9ef09a6ec7…` |

## Sound effects (8 files)

| File | Title | Author | Role | Source | License | SHA-256 |
|---|---|---|---|---|---|---|
| `sfx/kenney_click_001.ogg` | click_001 (Interface Sounds) | Kenney | click | [page](https://opengameart.org/content/interface-sounds) | CC0 1.0 | `ccfb7fa0cccdd9fa…` |
| `sfx/kenney_select_002.ogg` | select_002 (Interface Sounds) | Kenney | click | [page](https://opengameart.org/content/interface-sounds) | CC0 1.0 | `4cc6ac5341b9b2c8…` |
| `sfx/kenney-ui_click1.wav` | click1 (UI SFX Set) | Kenney (Kenney Vleugels) | click | [page](https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks) | CC0 1.0 | `359c8c98ecd48368…` |
| `sfx/kenney_maximize_002_whoosh-in.ogg` | maximize_002 (Interface Sounds) | Kenney | whoosh | [page](https://opengameart.org/content/interface-sounds) | CC0 1.0 | `cc51162cb4506158…` |
| `sfx/kenney_minimize_002_whoosh-out.ogg` | minimize_002 (Interface Sounds) | Kenney | whoosh | [page](https://opengameart.org/content/interface-sounds) | CC0 1.0 | `670e47846dc003fe…` |
| `sfx/fupi_erase-whoosh.wav` | Erase / Escape | Fupi | whoosh | [page](https://opengameart.org/content/erase-escape) | CC0 1.0 | `9ba3844a664b12b3…` |
| `sfx/wubitog_pop1.ogg` | pop1 (3 Pop Sounds) | wubitog (Arrall Austin) | pop | [page](https://opengameart.org/content/3-pop-sounds) | CC0 1.0 | `e8ef22564c704a6f…` |
| `sfx/trezegames_pop_p_2.ogg` | p_2 (Pop effect sounds) | trezegames | pop | [page](https://opengameart.org/content/pop-effect-sounds) | CC0 1.0 | `191935b3c7a1ec3b…` |

Kenney files come from the "Kenney" account on OpenGameArt (kenney.nl reset every connection on 2026-10-14); the Kenney pack's own License.txt reads "License: (Creative Commons Zero, CC0)". Holizna's track is from the "Chillout Instrumentals" collection; the artist's Bandcamp also states the archive is dedicated to CC0 ("you are not required to credit me either").

## Mood pools (UX3)

Each track carries `energy: upbeat | calm` in `library.json` for the music chip (`--music calm|upbeat`). All three are from the ten the founder accepted by ear on 2026-10-20 (H11). Calm 1: Advertisements. Upbeat 2: Slampe - Synthwave House, Funky House. `energyRank` keeps their order from the full library (9, 15, 22 of 24), renumbered 1–3: Advertisements 1, Slampe 2, Funky House 3.

## Known doubts (for the one-time pre-launch review, PRD F-9)

- CC0 on OpenGameArt is the uploader's own declaration. For the music, the artist names in the file tags match the uploaders. Candidates whose tags named a different artist, or whose uploader disclaimed authorship, were left out.
- Some countries may not recognise a public-domain dedication of a sound recording in full, and CC0 tracks are sometimes wrongly claimed by YouTube Content ID; keep this record and `library.json` as proof of the license.
- Nothing was listened to during collection; moods come from page tags, tempo and drops from `analyze-library`. The founder listened to the three kept tracks (2026-10-20, with the first ten collected).
- Q2 picks skip anything uploaded in 2024 or later (unlabelled AI generation cannot be ruled out), WAV-only files (the library keeps downloads byte for byte), packs with mixed authors, pages that name another artist ("I did not make this", "ordered from Fiverr") and multi-license pages (OGA-BY + CC0).
- H11 review (founder, 2026-11-16): the three tracks kept for the public repository are Advertisements (HoliznaCC0), Slampe - Synthwave House (Fupi) and Funky House (Of Far Different Nature). Their source pages were fetched again on 2026-11-16: each links only to the CC0 1.0 deed, the page author matches the author recorded here, and the files match their SHA-256. The Holizna "Chillout Instrumentals" page is dated 2024-04-11, later than the cut-off the Q2 picks used (2024 or later skipped because unlabelled AI generation cannot be ruled out). The founder accepted it: Holizna is an established CC0 artist and the dedication has a second source, the artist's own Bandcamp page (quoted in `library.json`).

Excluded on purpose: freepd.com (site closed), Free Music Archive (login needed), Loyalty Freak Music / Komiku (CC0, but the artist's FAQ restricts AI training and distribution), tracks with tag or authorship doubts, multi-license packs, and anything CC-BY, "royalty free" or "Pixabay license".
