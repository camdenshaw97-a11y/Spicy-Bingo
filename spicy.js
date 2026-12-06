/*
 * The rules of Spicy Bingo that the server and the pages share: the heat levels, how a card is
 * laid out, the winning patterns and how to check a card against them, the players' colours and
 * faces. The squares themselves live on the server (deck.js) and only reach a screen once the
 * PIN has been given. Works in Node and in the browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Spicy = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HEATS = [
    null,
    { n: 1, name: 'Flirty', emoji: '😘', about: 'Sweet and teasing. Kisses, compliments, first-date stories.', color: '#ff9eb8' },
    { n: 2, name: 'Steamy', emoji: '💋', about: 'Making out, wandering hands, the stories you don’t tell your mum.', color: '#ff5c8a' },
    { n: 3, name: 'Spicy', emoji: '🌶️', about: 'Clothes come off. Lap dances, blindfolds, the confessions get real.', color: '#ff2e4d' },
    { n: 4, name: 'X-rated', emoji: '🔥', about: 'Anything goes between you. Fully explicit.', color: '#d9001b' }
  ];
  var FREE = 12;   // the centre square of every card

  function sq(r, c) { return r * 5 + c; }
  var ROWS = [], COLS = [], DIAG1 = [], DIAG2 = [];
  for (var r = 0; r < 5; r++) { var row = [], col = []; for (var c = 0; c < 5; c++) { row.push(sq(r, c)); col.push(sq(c, r)); } ROWS.push(row); COLS.push(col); DIAG1.push(sq(r, r)); DIAG2.push(sq(r, 4 - r)); }
  var LINES = ROWS.concat(COLS, [DIAG1, DIAG2]);
  var CORNERS = [sq(0, 0), sq(0, 4), sq(4, 0), sq(4, 4)];
  var X = DIAG1.concat(DIAG2.filter(function (s) { return DIAG1.indexOf(s) < 0; }));
  var PLUS = ROWS[2].concat(COLS[2].filter(function (s) { return ROWS[2].indexOf(s) < 0; }));
  var T = ROWS[0].concat(COLS[2].filter(function (s) { return ROWS[0].indexOf(s) < 0; }));
  var DIAMOND = [sq(0, 2), sq(1, 1), sq(1, 3), sq(2, 0), sq(2, 4), sq(3, 1), sq(3, 3), sq(4, 2), sq(2, 2)];
  var STAMPS = [[sq(0, 0), sq(0, 1), sq(1, 0), sq(1, 1)], [sq(0, 3), sq(0, 4), sq(1, 3), sq(1, 4)], [sq(3, 0), sq(3, 1), sq(4, 0), sq(4, 1)], [sq(3, 3), sq(3, 4), sq(4, 3), sq(4, 4)]];
  var HEART = [sq(0, 1), sq(0, 3), sq(1, 0), sq(1, 2), sq(1, 4), sq(2, 0), sq(2, 4), sq(3, 1), sq(3, 3), sq(4, 2)];

  var PATTERNS = [
    { id: 'line', name: 'Any Line', about: 'Five in a row: across, down or corner to corner.', ways: LINES, demo: ROWS[1] },
    { id: 'corners', name: 'Four Corners', about: 'The four corner squares.', ways: [CORNERS], demo: CORNERS },
    { id: 'stamp', name: 'Postage Stamp', about: 'A two-by-two block in any corner.', ways: STAMPS, demo: STAMPS[1] },
    { id: 'heart', name: 'The Heart', about: 'A heart around the free kiss.', ways: [HEART], demo: HEART },
    { id: 'x', name: 'The X', about: 'Both diagonals, corner to corner.', ways: [X], demo: X },
    { id: 'plus', name: 'The Plus', about: 'The middle row and the middle column.', ways: [PLUS], demo: PLUS },
    { id: 't', name: 'Letter T', about: 'The top row and the middle column.', ways: [T], demo: T },
    { id: 'diamond', name: 'Diamond', about: 'A diamond around the free kiss.', ways: [DIAMOND], demo: DIAMOND },
    { id: 'two', name: 'Two Lines', about: 'Any two complete lines.', ways: null, demo: ROWS[0].concat(COLS[4].filter(function (s) { return ROWS[0].indexOf(s) < 0; })) }
  ];
  function patternById(id) { for (var k = 0; k < PATTERNS.length; k++) if (PATTERNS[k].id === id) return PATTERNS[k]; return null; }

  // How far a card is from the pattern, given which squares are marked (marked[12] is always true).
  function distance(pattern, marked) {
    var best = null;
    if (pattern.id === 'two') {
      for (var a = 0; a < LINES.length; a++) for (var b = a + 1; b < LINES.length; b++) {
        var union = LINES[a].concat(LINES[b].filter(function (s) { return LINES[a].indexOf(s) < 0; }));
        var miss = union.filter(function (s) { return !marked[s]; });
        if (!best || miss.length < best.away) best = { away: miss.length, way: union, missing: miss };
      }
      return best;
    }
    for (var w = 0; w < pattern.ways.length; w++) {
      var m = pattern.ways[w].filter(function (s) { return !marked[s]; });
      if (!best || m.length < best.away) best = { away: m.length, way: pattern.ways[w], missing: m };
      if (!m.length) break;
    }
    return best;
  }

  // The heat each round is played at. The night warms up and finishes at its top heat; a heat
  // comes up at most twice, so a night has at most two rounds per heat level (Flirty: two).
  function maxRounds(top) { return Math.max(1, 2 * top); }
  function schedule(rounds, top) {
    var n = Math.max(1, Math.min(rounds, maxRounds(top))), out = [];
    for (var i = 0; i < n; i++) out.push(Math.max(1, Math.min(top, Math.ceil(top * (i + 1) / n))));
    return out;
  }

  var PALETTE = [
    { c1: '#ff5d8f', c2: '#b8154b' }, { c1: '#4fd1ff', c2: '#0b7fb3' }, { c1: '#ffd166', c2: '#c98a05' }, { c1: '#7ef09a', c2: '#1f8a46' },
    { c1: '#c792ff', c2: '#6b2fc9' }, { c1: '#ff9f5a', c2: '#c25414' }, { c1: '#5affe0', c2: '#0f9c86' }, { c1: '#ff7ab8', c2: '#9a1f5c' }
  ];
  var FACES = ['😈', '😇', '🍑', '🍒', '🌶️', '🔥', '💋', '🦊', '🐍', '🦄', '🍓', '🍆', '🌹', '🖤', '⭐', '🐯'];

  return {
    HEATS: HEATS, FREE: FREE, PATTERNS: PATTERNS, patternById: patternById, distance: distance, schedule: schedule, maxRounds: maxRounds,
    PALETTE: PALETTE, FACES: FACES
  };
});
