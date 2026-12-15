# ADR-0032: A line for each of the last 7 days on the homepage

- Status: Accepted
- Date: 2026-12-16

Amends the "Homepage" part of [ADR-0031](0031-day-page-layout-g.md) ("one row of compact date links").

## Context

After ADR-0031, the homepage showed the last 7 days as one row of short date links under the "In the last 7 days" paragraph. Readers found the recent days hard to see. The owner asked for more weight on the latest days with full data, as well as the newest day (2026-12-16).

The first plan put each day's short finding beside its date and joined runs of days with the same finding (`groupRecentDays`). With the November 2026 data, five of the seven days had the same finding ("Reserve prices: one of the highest"), so the week became two lines. The day headlines differ by their numbers.

## Decision

- "In the last 7 days" is a list with one row for each day: a short date link, then one line from `weekLines`. Days are not grouped.
- `weekLines` gives each day:
  1. its first flagged stretch (`episodeHeadline`), in one sentence, when it has one;
  2. otherwise the figure that ranks best against the other days in the list: the highest half-hour price at Ōtāhuhu, the lowest half-hour price at Ōtāhuhu, Haywards or Benmore, or the highest wind generation. Ties go in that order. A first place adds "the highest this week", "the lowest this week" or "the most this week";
  3. its `dayBeats` headline when it has none of these figures.
- A first place belongs to the day that holds it, even when that day shows a flagged stretch instead. No other day claims it.
- The incomplete-day mark stays.
- When a newer, incomplete day sits above the lead day, the lead day's row says "(shown above)".
- When generation numbers are late for the lead day, the latest day with generation numbers gets its own row above the list, labelled "Latest day with generation numbers", with its `dayBeats` headline. The muted note under the write-up keeps only its sentence.
- The AI texts stay where ADR-0031 put them: the lead day's write-up and the "In the last 7 days" paragraph (owner, 2026-12-16).

## Rationale

- The `dayBeats` headline picks from four fixed patterns and does not look at other days. In November 2026 the Benmore–Ōtāhuhu gap pattern won five days in a row, so five rows read alike. Ranking against the week brings out the day's own standout: a flagged stretch, the week's highest price, the cheapest half-hour, the most wind.
- The week list is the only place that sees several days at once, so the ranking lives there (`site/src/lib/market-conditions.ts`). Changing the `dayBeats` headline rule would change every day page and the AI day package.
- The owner chose not to put an AI write-up in each row. Only days with a write-up would get one, and the rows would get long.
- Sparkline cards for each day would add a new SVG renderer. A separate card for the latest full day would usually repeat the lead, because the lead day is normally complete.

## Consequences

- A row can show a figure that is not a first place, with no comparison word, when the day holds no first place.
- The late-generation row still uses the `dayBeats` headline, because it sits outside the 7-day ranking.
- `groupRecentDays` and the `lead` field of `recentDays` stay unused by pages.
