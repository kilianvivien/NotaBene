# 2.1.0: where we are

Last updated 2026-12-24. Branch `claude/confident-turing-2k4i3b`, started from
2.0.1. Working note: delete it before the release. The plan itself is
`docs/plan.md` §2.1 (local, not in git). Its checkboxes are not updated yet.

The version is still 2.0.1. At `fd4cdf7`, type check, lint, format, 1,949 unit
tests and 65 browser tests pass. The full Rust workspace passed just before the
last indexing change (`settle`). Only the `semantic` tests ran after it.

## Done

| Step | What                                                                    | Commit               |
| ---- | ----------------------------------------------------------------------- | -------------------- |
| 1    | Format-only commits                                                     | `b6d561e`, `9cdf08d` |
| 2    | Lazy dialogs, graph and PDF viewer; an autosave updates one row         | `880e297`            |
| 2    | Word count at most a second behind; the meaning index waits for a pause | `fd4cdf7`            |
| 3    | Warm query helper, cached vectors, spelling suggestions                 | `22aea57`            |
| 3    | Search says how many notes are still being read                         | `fd4cdf7`            |
| 4    | Ask cites passages; follow-ups keep their context                       | `fe8cff8`            |
| 5    | Hosted transcription three windows at once; words from the slides       | `7dbfc28`            |
| 5    | Hosted review two windows at once; findings shown as they land          | `108eba2`            |
| 7    | Refused suggestions stay away; list in Settings → Data & Storage        | `b806c23`            |

How each part works, and what not to break, is in `CLAUDE.md` under "Faster and
cleverer notes (2.1)".

**Measured, in Chromium on Linux only.** Launch about 12 % faster (4× CPU
throttle, empty library). Typing in a 30,000-word note 34.5 → 31.5 ms median
per key (dev build, one run each, automation overhead included). Neither
belongs in the release notes. `WordCompletion` and `LectureAnchors` cost almost
nothing in that profile.

## Next, no Mac and no paid calls

1. Step 7: offer a transcript word that keeps being corrected as a course term.
2. Step 5: drop review points the note already covers, through the meaning
   index. The logic can be tested here, the real sentence model cannot.
3. Step 4: check that every AI wait shows its stage and Stop.
4. Step 8: one-line reasons in one style, focus after menu actions, French
   dialogs at narrow width.
5. Steps 1 and 3: synthetic French and English test sets, split into
   development and held halves. Never tune on the held half.

## Needs paid model runs (estimate and ask first)

- Do models follow the citation rule in Ask?
- Prompt caching (step 4): the saving has to be read from reported usage.
- Step 6: a cheaper _Prepare exam_, only the tool definitions a plan can use,
  clearer refusals. Check task success before and after with `pnpm eval:agent`.

## Needs the owner

- At least 40 real questions, half in French, and three lectures. Not in git.
- Confirm the targets in §2.1 once there is a baseline.
- Whether the TypeScript agent loop can go (step 6).

## Needs the Mac

- Speed table, 2.0.1 against this branch, protocols in plan §9.2. Use the
  `v2.0.1` tag for "before", and disposable fixtures only.
- The warm query helper: it has never run. Its Rust logic is unit-tested.
- Cut-offs relative to the library, in place of 0.95 (French) and 0.55 / 0.42
  (English) in `store/src/db/semantic/search.rs`; then the language of short
  passages, and `MEANING_SHARE`.
- Launch, autosave, lazy dialogs and _still being read_ seen in the real app.
- The duplicated completion suffix, the quiet microphone start, live text.

Worth knowing before measuring:

- 2.0.1 has no `notabene-native-launch` entry, and its integrity check ran
  before the window opened. `notabene-restore-paint` alone would miss that
  gain. For both builds, note the clock just before launching and compute
  `performance.timeOrigin + restore-paint − clock`.
- `tauri` is built without its `devtools` feature, so a release build probably
  needs it added for Web Inspector. Do the same for both builds.
- A test build with the normal identifier opens the owner's own library. Give
  it another one (`app.notabene.desktop` in `tauri.conf.json`). The Keychain
  service name is a constant in `settings.rs`, so keys would still be shared.

## Before the release

Update `docs/plan.md`, write the release notes from Mac figures only, and bump
the version in `package.json`, `tauri.conf.json`, `Cargo.toml` and the
`notabene` entry of `Cargo.lock` together.
