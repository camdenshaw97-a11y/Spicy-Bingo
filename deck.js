'use strict';
/*
 * The squares. Kept on the server: a screen only ever sees the squares of the game it is in.
 *
 *   c  a confession. The card says "Made out with a cougar"; a player who has it says
 *      "I have made out with a cougar" to daub it. Write them as things you have done.
 *   a  an action the players do together. The card shows the short name; the screen shows
 *      what to do. An optional number of seconds puts a timer on it.
 *
 * Heat: 1 Flirty, 2 Steamy, 3 Spicy, 4 X-rated. Each heat needs at least 18 of each kind so a
 * round played at one heat still has 36 squares to call.
 *
 * Every line below is: heat | kind | card text | what to do (actions) | seconds (optional)
 */
const SQUARES = `
1|c|Kissed someone on a first date
1|c|Had a crush on a teacher
1|c|Sent a flirty text to the wrong person
1|c|Lied about my age to impress someone
1|c|Been on a blind date
1|c|Kissed someone in the rain
1|c|Slow-danced with a stranger
1|c|Had a crush on a friend's sibling
1|c|Stalked an ex on social media
1|c|Used a cheesy pickup line that worked
1|c|Kissed someone at midnight on New Year's
1|c|Gone skinny dipping
1|c|Practised kissing on my hand
1|c|Had a celebrity crush for years
1|c|Written a love letter
1|c|Kissed someone I'd just met
1|c|Flirted my way out of trouble
1|c|Had a holiday fling
1|c|Been caught checking someone out
1|c|Had a crush on a coworker
1|c|Gone on two dates in one day
1|a|Forehead kiss|Kiss your partner on the forehead, slow and sweet.
1|a|Eye contact|Hold hands and look into each other's eyes. No laughing.|20
1|a|Hand kiss|Kiss your partner's hand like royalty.
1|a|Compliments|Tell your partner three things you find attractive about them.
1|a|Slow dance|Slow-dance together. Humming is allowed.|30
1|a|Nose rub|Rub noses, then steal a kiss.
1|a|Cheek kisses|Kiss both of your partner's cheeks.
1|a|Shoulder rub|Rub your partner's shoulders.|30
1|a|Hair play|Run your fingers through your partner's hair.|30
1|a|Pickup line|Use your best pickup line on your partner. They rate it out of ten.
1|a|Long hug|Hug, properly, and don't let go first.|15
1|a|Lap sit|Sit on your partner's lap until the next square.
1|a|Wink|Give your partner your sexiest wink. Then do it better.
1|a|Whisper|Whisper something sweet in your partner's ear.
1|a|First kiss|Recreate your first kiss with your partner.
1|a|Three pecks|Three quick kisses on the lips.
1|a|Hand massage|Massage your partner's hand.|30
1|a|Feed them|Feed your partner a bite or a sip of something.
1|a|Jawline|Trace your fingertip along your partner's jaw, then kiss where it stops.
1|a|Spoon|Spoon. You pick who's the big spoon.|20
2|c|Made out with a cougar
2|c|Made out in a car
2|c|Made out in a movie theatre
2|c|Hooked up at a wedding
2|c|Kissed someone of the same sex
2|c|Kissed two people in one night
2|c|Had a friend with benefits
2|c|Been walked in on making out
2|c|Had a one-night stand
2|c|Gone home with someone from a bar
2|c|Had a sex dream about a coworker
2|c|Made out with someone much older than me
2|c|Kissed a stranger on a dare
2|c|Played strip poker
2|c|Played spin the bottle
2|c|Hooked up with an ex
2|c|Had a hickey I had to hide
2|c|Danced on a bar
2|c|Flirted with someone while on a date with someone else
2|c|Snuck someone into my room
2|c|Had a crush on my partner's friend
2|a|Neck kisses|Kiss your partner's neck, slowly.|20
2|a|Make out|Make out. Hands wherever they're welcome.|30
2|a|Ear nibble|Nibble your partner's earlobe.
2|a|Straddle|Sit on your partner's lap, facing them, until the next square.
2|a|Lose a layer|Your partner takes off one item of your clothing. Their pick.
2|a|Collarbone|Kiss along your partner's collarbone.
2|a|Guess where|Your partner closes their eyes. Kiss them somewhere; they guess where it'll be next.
2|a|Lip bite|Kiss your partner and gently bite their bottom lip.
2|a|Back scratch|Scratch your partner's back under their shirt.|30
2|a|Guide my hands|Your partner guides your hands anywhere above the waist.|20
2|a|Pinned|Pin your partner's wrists above their head and kiss them.
2|a|Almost|Breathe on your partner's neck without touching.|15
2|a|Inner thigh|Rest your hand on your partner's inner thigh until the next square.
2|a|Sexy voice|Tell your partner what you want to do to them later, in your sexiest voice.
2|a|Somewhere new|Kiss your partner somewhere you've never kissed them before.
2|a|Ice|Run an ice cube (or a cold fingertip) down your partner's spine.
2|a|Wall kiss|Back your partner up against a wall and kiss them.
2|a|Grab|Grab your partner's butt. Commit to it.
2|a|Wrist to shoulder|Kiss from your partner's wrist all the way up to their shoulder.
2|a|Earlobe whisper|Whisper your favourite thing about your partner's body in their ear.
3|c|Sent a nude
3|c|Had sex in a car
3|c|Had sex outdoors
3|c|Been tied up
3|c|Used a sex toy with a partner
3|c|Faked an orgasm
3|c|Had sex at a party
3|c|Had sex at my parents' house
3|c|Joined the mile-high club
3|c|Been caught having sex
3|c|Had sex in a pool or hot tub
3|c|Had shower sex
3|c|Had sex with someone I met that day
3|c|Watched porn with a partner
3|c|Role-played in the bedroom
3|c|Sexted someone during work
3|c|Had sex in a public bathroom
3|c|Had sex more than three times in one day
3|c|Been spanked and liked it
3|c|Gone commando on a date
3|c|Hooked up with someone at work
3|a|Lap dance|Give your partner a lap dance. No hands for them.|45
3|a|Strip one|Take off one item of your clothing, slowly, while your partner watches.
3|a|Undress them|Take off one item of your partner's clothing. Teeth if you can.
3|a|Belly kisses|Kiss your partner's stomach, starting just below the belly button.
3|a|Thigh kisses|Kiss your partner's inner thighs.|20
3|a|Spank|Give your partner a playful spank. They tell you how hard.
3|a|Grind|Straddle your partner and grind, slowly.|30
3|a|Explore|Slip your hands under your partner's clothes and explore.|30
3|a|Blindfold|Your partner closes their eyes. Touch them anywhere; they guess what you're using.|30
3|a|Secret fantasy|Whisper a fantasy you've never told your partner.
3|a|Nipples|Kiss, lick or tease your partner's nipples.|20
3|a|Topless massage|Give your partner a topless back massage.|60
3|a|Hickey|Leave a hickey somewhere only the two of you will see.
3|a|Dirty talk|Tell your partner exactly what you'd do to them right now. Details count.
3|a|Lick a line|Lick a line from your partner's collarbone to their ear.
3|a|Over the top|Touch your partner over their underwear.|20
3|a|Show me|Show your partner how you like to be touched, on yourself.|20
3|a|Hands behind|Your partner holds your wrists behind you and kisses wherever they like.|30
3|a|Moan|Moan your partner's name like you mean it.
3|a|Below the belt|Kiss your partner below the waistband, over their clothes.
3|a|Underwear only|Strip to your underwear and stay that way.
4|c|Had a threesome
4|c|Recorded myself having sex
4|c|Had sex somewhere we could have been seen
4|c|Been to a sex club or a swingers party
4|c|Worn a toy in public
4|c|Had sex with two different people in one day
4|c|Tried anal
4|c|Had sex with someone watching
4|c|Sent a video of myself
4|c|Had video sex
4|c|Had sex in a changing room
4|c|Had sex on a beach
4|c|Come more than three times in one night
4|c|Gone down on someone in public
4|c|Had sex in a moving vehicle
4|c|Had a sex-only relationship
4|c|Hooked up with an ex's friend
4|c|Been tied to a bed
4|c|Had sex in my partner's childhood bedroom
4|c|Swallowed
4|c|Had sex in the office after hours
4|a|Naked|Both of you take everything off, and stay that way.
4|a|Go down|Go down on your partner.|60
4|a|Receive|Your partner goes down on you.|60
4|a|69|Sixty-nine.|60
4|a|Hands only|Use only your hands on your partner.|60
4|a|Toy time|Bring out a toy (or improvise). Your partner decides where it goes.|60
4|a|Their position|Have sex in a position your partner picks.|60
4|a|Edge|Bring your partner right to the edge, then stop.|90
4|a|Full strip|Strip completely while your partner watches.|60
4|a|Lick it|Lick your partner anywhere they point.|30
4|a|Body shot|Take a shot (or a sip) off your partner's naked body.
4|a|Your toy|Hold your partner's hands down and do whatever you want.|60
4|a|Watch me|Touch yourself while your partner watches.|60
4|a|Copy me|Your partner touches themselves; you copy every move on them.|45
4|a|Ride|Ride your partner.|60
4|a|From behind|From behind, toy or no toy.|60
4|a|Tongue only|Use only your tongue, anywhere.|45
4|a|Quickie|A quickie. The clock is running.|120
4|a|Your call|Name anything. Your partner says yes or picks something else.
4|a|Best ever|Describe the best sex you've had with your partner, then start recreating it.
4|a|Hair pull|Pull your partner's hair, gently, while you kiss them wherever you like.
`;

// What the round's winner can claim. The winner picks one of three; their partner (or whoever the
// bottle lands on) delivers.
const PRIZES = `
1|A five-minute back massage
1|Your partner makes you a drink
1|You pick the next song, and your partner dances to it
1|Breakfast in bed, owed
1|A kiss anywhere you choose (above the waist)
1|Your partner tells you their favourite memory of you
2|A two-minute make-out, your rules
2|Your partner loses one item of clothing
2|Your partner kisses you anywhere you point, three times
2|Five minutes of your partner's hands wherever you want them (above the waist)
2|A slow neck massage that ends in kisses
2|Your partner does a striptease of one item
3|A full lap dance
3|A topless massage, five minutes
3|Your partner strips down to their underwear
3|Your partner does whatever you whisper, within your limits
3|Your partner kisses every inch you point to, for two minutes
3|Your partner is blindfolded for the next round
4|Oral, as long as you like
4|Your partner is yours for five minutes, no saying no to kisses
4|Choose the position for later tonight
4|Your partner gets you off however you ask
4|A toy of your choice, used on you by your partner
4|Your partner stays naked for the rest of the night
`;

function parse() {
  const squares = [];
  let n = 0;
  for (const line of SQUARES.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const [h, kind, card, todo, secs] = t.split('|');
    n++;
    squares.push({ id: n, heat: Number(h), kind, card, todo: todo || '', secs: Number(secs) || 0 });
  }
  const prizes = [];
  for (const line of PRIZES.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const [h, text] = t.split('|');
    prizes.push({ id: prizes.length + 1, heat: Number(h), text });
  }
  return { squares, prizes };
}
const { squares, prizes } = parse();
const byId = new Map(squares.map(s => [s.id, s]));

// "Made out with a cougar" → "I have made out with a cougar".
function sayOf(sq) {
  if (sq.kind !== 'c') return '';
  const t = sq.card;
  const first = /^I\b/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1);
  return 'I have ' + first;
}

module.exports = { squares, prizes, byId, sayOf };
