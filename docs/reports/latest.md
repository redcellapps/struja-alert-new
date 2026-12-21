# Phase 1 gate: parser misses fixed, review screen, re-measurement on everything collected (2026-12-21)

Branch `main`. Nothing from the widget (`wip/widget`) is in this step. The commit of this step is listed under "Pushed" below.

## 1. Measurement

Read from the `fixtures-collect` branch into a folder outside the repo (`EDS_EXTRA_DIR`, see below), 120 snapshots, 22 Oct to 21 Dec. Nothing was copied into `fixtures/eds/`.

|                               | before the fixes | after            |
| ----------------------------- | ---------------- | ---------------- |
| in-scope street segments      | 330              | **316**          |
| in-scope village segments     | 12               | 27               |
| resolved automatically        | 293 (88.8 %)     | **302 (95.6 %)** |
| ambiguous (all told "Moguće") | 8                | 5                |
| unresolved                    | 29               | 9                |
| confirmed by review           | 10               | 10               |

Your 23 Nov figure (194 segments, 90.2 %) and these are not the same sample: four more weeks of pages. The 15 segments that moved from the street column to the village column ("делови Мрамора", "део Трупала", "део Јелашнице", "делови Чамурлије", the genitive Матејевац/Међурово names, ...) are why the street count fell and the village count rose.

**Read this honestly.** The verdict is still `INSUFFICIENT_SAMPLE`: 10 confirmed of the 200 needed. The 95.6 % is the share that got an automatic answer, not a share that is right; precision (8/8, lower bound 67.6 %) rests on 8 reviewed rows. And the parser was tuned on these very rows, so the rate is not an independent test: it shows the listed misses are gone, nothing more. The gate can only be judged after about 190 more reviews with the new screen.

## 2. Parser fixes (all with a regression test on the real rows: `packages/parser/test/dec-misses.test.ts`, 11 tests)

- **Settlement names in the genitive** (Доњег/Горњег Матејевца, Доњег/Горњег Међурова, Кнез Села): the case generator now makes `-eg/-em` forms for soft adjective stems (донји → доњег, доње → доњег) and, besides inflecting every word, also the form where only the last word is inflected ("Кнез Села", a first word that stays as it is). Result: village `Доњи Матејевац`, `Горњи Матејевац`, `Доње Међурово`, `Горње Међурово`, `Кнез Село`.
- **Коломаце**: not in OSM (no place node). Added to the hand-kept list `packages/parser/data/settlements.ts` as a `locality` of Пантелеј, no coordinates, like Бојанине воде. **The municipality is my assumption** (the row is Пантелеј, next to the Matejevac villages): please confirm or correct.
- **"Ђорђа Стаменковића у Доњој Врежини"**: the segment is cut at "у <Settlement>"; the street is looked up and the settlement is kept as a hint that chooses between streets of one name (checked in every case form). Same for "Владимира Паскаљевића у Нишкој Бањи" and "Винтерове у Насељу 9. Мај".
- **"Доњи Комрен - делови улица Младости"**: the settlement before the dash is the hint, the street is Младости of Доњи Комрен. **"Победе (Габровац)"**: a capitalised word in brackets that is not a house number is the settlement hint (it now places Победе in Габровац).
- **"Синдикални станови - Дурлан (4)"**: when the whole is no street and each half is, they are two segments, the number goes to Дурлан. "Зорана Радосављевића – Чупе" (one name) is left alone, with a test.
- **"Горичке улице"** (and "Борске/Бохињске улице"): a trailing "улице" is dropped by the heuristic step.
- **Numbers**: "Кованлучке трећи прилаз" is `Кованлучка 3. прилаз`, "Габровачког пута 2.део" is `Габровачки пут 2. део`: forms where only the words before the first number are inflected.
- **Лепеничке** (why it stayed unresolved): the street Лепеничка scored 0.99, but two other streets (Гетеова, Царице Милице, both Доња Врежина) carry "Лепеничка" as an old or alternative OSM name, so they scored 1.0 on similarity and 0.91 overall, less than the 0.1 margin behind. A street that has the name as its own name now beats streets that only had it as an alt/old name. Side effect to know: an outage written with a street's _old_ name still finds that street unless another street has that name as its own.
- **Мрамора**: street guesses (fuzzy, scored, placed, ambiguous) now give way to a settlement the text equals exactly in some case form; a street whose own name is the text always wins. "Мрамора" is the village Мрамор.
- **Found on the way:** `buildLabels` matched resolutions to segments by position. With a segment that splits in two (above), every later proposal in the row moved one place (Живорада Костића Моравца came out as Дурлан). It now follows the resolutions; regression test in `scripts/test/labels.test.ts`. The server already used the resolutions directly.

Changes you may want to look at in `fixtures/labels.csv` (diff against the sheet before): 33 in-scope rows changed their proposal or their kind compared with the sheet built before the fixes (15 of them from street to village); I read the list, no change looked wrong.

## 3. What is still unresolved (14 of 316)

Not parser problems, mostly:

- **Not in the OSM snapshots** (the gazetteer has no such street or place): Стружишта (2 rows, seen 25 times), Ботаничке (2 rows, Нишка бања), Рибарске. These need the gazetteer or an alias with a place, not code.
- **"Косовке девојке са првим, другим и трећим прилазом"**: the comma list splits it into "Косовке девојке са првим", "другим", "трећим прилазом"; the words belong to the street. A split rule for "<street> са првим, другим и трећим прилазом" is the fix; I did not do it (3 rows, seen 3 times).
- **"Булевара Св. Цара Константина"**: `Св.` expands to the nominative "свети", the street has the genitive "Светог". Needs a case-blind comparison for that word.
- **Ambiguous by design (5)**: Горњоматејевачке, Студеничке (you reviewed these as ambiguous), Зорана Радосављевића – Чупе (Пантелеј or Доња Врежина), 7. Јула (Поповац or Хум), Игманске улице (Палилула or Габровац). All candidates are told "Moguće".

## 4. The review screen

`pnpm --filter @struja/scripts review-labels [--by Name] [--port 4173] [--open]`, then open the printed address. One segment at a time: the raw segment highlighted in its whole EDS cell, the ladder's proposal with its step and score, the candidates numbered. Keys: `c` correct, `1`–`9` another candidate, `w` wrong (type the right street, Enter), `n` no street, `s` skip, `u` undo. It writes `confirmed`/`notes` into `fixtures/labels.csv` at each answer ("reviewed by Milan <date>"; `--by` changes the name) and shows "N of 200 confirmed" (the gate's own count: in-scope street segments). Weakest answers come first (unresolved, ambiguous, scored, fuzzy, heuristic, then placed/form, then exact). Village rows are in the queue too and are not counted for the gate. Starts in about 20 s (it reads the saved pages). Tested: state, answer and undo through the HTTP interface (the file was identical afterwards) and the page script parses; I did not click through it in a browser.

To rebuild the sheet on everything collected (as CI does, without touching `fixtures/eds/`):

```
git fetch origin fixtures-collect
git archive origin/fixtures-collect eds | tar -x -C <folder outside the repo>
EDS_EXTRA_DIR=<folder>/eds pnpm --filter @struja/scripts label-sample
EDS_EXTRA_DIR=<folder>/eds pnpm --filter @struja/scripts review-labels
```

`fixtures/labels.csv` now has 1,230 distinct segments (was 280) and `aliases.json` 106 entries (was 21); 306 in-scope street rows wait for review, your 10 reviews are kept.

## 5. Collector issue

Issue #1 ("too few EDS fixtures on 2026-12-01") is **closed with a note**. It had been commented on for 1, 3, 9, 11, 14 and 15 Dec; the cause is the late or missing GitHub scheduled runs, not the collector. 22 Oct to 21 Dec: 56 days, 18 with three slots, 26 with two, 12 with one. The watchdog keeps running and opens a new issue if a day falls below two again. **Decision for you (optional):** an external trigger calling `workflow_dispatch` would lift the one-slot days; one slot a day is enough for the gate.

## 6. Checks

`pnpm lint` 0 warnings · `pnpm typecheck` green · `pnpm test` exit 0: parser **190** (+11 new, +1 changed, 3 todo), scripts **69** (+1), server 279, shared 23, mobile 24 (+6 live skipped). Docker was started for the server tests.

Files: `packages/parser/src/{forms,resolve,row,split}.ts`, `packages/parser/data/settlements.ts`, `packages/parser/test/dec-misses.test.ts`, `scripts/src/{review-labels,label-sample}.ts`, `scripts/src/labels/build.ts`, `scripts/package.json`, `fixtures/labels.csv`, `packages/parser/data/aliases.json`, `CLAUDE.md` (the two new commands).

## 7. Pushed / not pushed

Committed and pushed to `main` as one commit (you approved it for step A). The widget stays on `wip/widget` (`0bd1942`) untouched; step B has **not** started.

## Decisions needed

1. Коломаце: a locality of Пантелеј, yes or no.
2. Review the sheet: about 190 more confirmed street segments are needed before the gate can pass or fail.
3. Whether to fix the three small things in section 3 (the "са првим, другим и трећим прилазом" list, `Св.` in the genitive; Стружишта/Ботаничка/Рибарска need the gazetteer).
4. Optional: the external collector trigger.
5. OK for step B (the widget).
