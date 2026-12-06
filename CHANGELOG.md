# Changelog

Every push gets an entry here, newest first. The version is the one shown small on the join screen.

## 1.1.0 · December 6, 2026 · commit `9fffd1b`

From the first playtest.
- Plays like real bingo now: everyone gets a different card from a bigger pool (48 squares a round),
  so about half the calls are on your card and some are on nobody's.
- A fresh card every round, with no square repeated between rounds. Each round is played at one heat
  (the night still warms up to the top heat). The deck doubled to about 70 squares per heat, and no
  square appears at two heats.
- Dares have their own list for each heat; X-rated ones are explicit.
- Partners: automatic for two; with more, pick in the lobby, tap two players on the big screen, or
  shuffle. Unpicked players are paired at random and an odd one out makes a three. Your partner
  shows at the top of your phone and on the big screen's cards.
- "Nobody has this one" now says so, with a 5-second countdown bar (it was 3.5 seconds and easy to
  miss), on phones too. The round intro and round end show their countdowns as well.
- No more "I'm 18" checkbox. "Start a game on this phone" is its own panel, so a phones-only night
  is easy to find.
- Polish: even spacing between every panel on the phone and big screen, long squares shrink to fit,
  the big screen fits four cards above its bottom bar, and the lobby shows partners.
- `npm test`: 81 checks.

## 1.0.0 · December 6, 2026 · commit `d66bda3`

First version.
- An 18+ bingo night for couples: confessions and things to do together instead of numbers, four
  heat levels from Flirty to X-rated, a night that warms up round by round, dares for anything
  you've never done, the bottle for three or more, prizes for the winner, Pass always free, and
  "cool it down" for anyone at any time.
- Big screen optional: phones alone work, and players without a phone can sit at the big screen.
- Behind a PIN that lives only on Render (`SPICY_PIN`), never in the code. A room's QR code lets a
  partner in without it. The Game Night hub can check the PIN and hand people over.
- Same join flow, reconnect and restart survival as the other games.
- `npm test`: 64 checks.
