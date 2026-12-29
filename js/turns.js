// Turns the two live translation streams into one conversation.
//
// Two sessions hear the same microphone. The one that translates into your
// language stays quiet while you speak it, and the other does the reverse, so
// whichever one produces output tells us who is talking.

import { same } from './languages.js';

const PAUSE = 2600;

export class TurnLog {
  constructor(mine, theirs) {
    this.sides = [mine, theirs];
    this.turns = [];
    this.heard = { [mine]: '', [theirs]: '' };
  }

  // `target` is the language the session translates into.
  input(target, text, lang) {
    if (lang && same(lang, target)) return;
    const open = this.open(target);
    if (open) open.o += text;
    else this.heard[target] += text;
  }

  output(target, text, now) {
    let turn = this.open(target);
    if (!turn || now - turn.at > PAUSE) {
      if (turn) turn.closed = true;
      for (const t of this.turns) t.closed = true;
      turn = { to: target, from: this.sides.find((s) => s !== target), o: this.heard[target], t: '', at: now, closed: false };
      this.turns.push(turn);
      this.heard[target] = '';
      // Whatever the other session thought it heard belonged to this speaker.
      this.heard[turn.from] = '';
    }
    turn.t += text;
    turn.at = now;
    return turn;
  }

  open(target) {
    const last = this.turns.at(-1);
    return last && !last.closed && last.to === target ? last : null;
  }

  // Called on a timer so a new sentence after a pause starts a new turn.
  settle(now) {
    const last = this.turns.at(-1);
    if (last && now - last.at > PAUSE) last.closed = true;
  }

  pairs() {
    return this.turns
      .map((t) => ({ from: t.from, to: t.to, o: t.o.trim(), t: t.t.trim() }))
      .filter((t) => t.t);
  }
}
