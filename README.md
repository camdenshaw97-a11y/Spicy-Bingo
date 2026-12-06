# Spicy Bingo

An 18+ bingo night for couples (and braver groups). It plays like real bingo, except the caller
draws squares instead of numbers: half are confessions ("Made out with a cougar"), half are things
to do together ("Neck kisses"). If a called square is on your card you daub it with a kiss: own up
("I have made out with a cougar") or do the thing with your partner. Never done it? Take a dare
instead. Line up the round's pattern and you win a prize your partner delivers.

Built the same way as the rest of the Game Night collection: one Node server, a big-screen page, a
phone page, a 4-letter code or QR to join, reconnect, and a game that survives a server restart.

## The PIN

The whole game sits behind a PIN, and the PIN is **never in this repo**. It comes from the
`SPICY_PIN` setting (an environment variable) on the Render service. Until it is set, every page
shows "not set up yet" and nothing opens.

- Enter the PIN once on a device and it stays unlocked for 30 days. Changing the PIN on Render
  locks every device out again.
- Scanning a room's QR code lets a phone into **that room only**, without the PIN (so your partner
  doesn't need it). It can't open the big screen or start rooms.
- Eight wrong tries from one address wait ten minutes.
- The Game Night hub has a hidden lock: its PIN pad asks this server to check the PIN and then hands
  the visitor over with a two-minute ticket. Visiting `/lock` forgets the PIN on that device.

## Running it

```
npm install
SPICY_PIN=1234 npm start   # http://localhost:3000 (phones) and http://localhost:3000/tv (big screen)
npm test                   # plays scripted nights against a real server, about 30 s
```

On Render: a free Node web service from this repo, build `npm install`, start `node server.js`
(there's a `render.yaml`), plus the `SPICY_PIN` environment variable.

## How it plays

- **2 to 8 players.** Each on their own phone, or sitting at the big screen ("Add a player on this
  screen"). A big screen is optional: a phone can start the night and run it.
- **Heat:** Flirty 😘, Steamy 💋, Spicy 🌶️, X-rated 🔥. You pick the top heat; the night warms up
  to it round by round (three rounds at X-rated go Flirty, then Steamy to Spicy, then Spicy to
  X-rated), and inside a round the milder squares tend to come out first.
- **Rounds:** one, three or five, each with a pattern (Any Line, Four Corners, The Heart, The X, Two
  Lines…). Each round deals fresh cards from 36 squares, half confessions and half actions.
- **A confession** asks only the player who has it: "I have" (daub), "Never. Dare me" (a dare from
  the same heat, done with your partner, then daub) or Pass.
- **An action** is done with your partner. With three or more the bottle spins to pick who. If you
  both have it, you do it once and both daub. Actions with a time on them have a timer.
- **Pass is always free**, and anyone can **cool it down**: the heat drops one level for the rest of
  the night, nobody is told who asked, and squares above it are iced over (daubed) so nobody loses
  a line.
- **Bingo** is spotted for you. The winner picks one of three prizes; their partner delivers.
- **Next square** when someone taps Next (space bar on the big screen), or automatically.
- Awards at the end: Open Book, Daredevil, Hands On.

## Files

- `server.js`: rooms, the PIN, dealing, the calls, answers, bingo, prizes, restart survival.
- `deck.js`: every square and prize, by heat. Server-side only; screens only ever see the squares of
  their own game. Edit freely: one line per square.
- `spicy.js`: rules shared with the pages (heats, patterns, colours, faces).
- `tv.html`, `index.html`, `lock.html`, `common.js`, `style.css`: the big screen, the phone, the PIN
  page, and what they share.
- `test/play.js`: the test suite.
