/**
 * Row-sequence tests.
 *
 * Drives the real core/row-sequence.js (loaded with a stub `window`) over the row
 * shapes WhatsApp Web actually produces. The point is not the happy path — it is
 * that scrolling, history loading and new messages must never produce a pairing,
 * because a pairing that turns out to be wrong is what paints one message's text
 * inside another message's bubble.
 *
 * Assertions are written as "what would a notice in this slot claim?", not as the
 * tracker's internal keys: the mechanism is expected to change, the guarantee is
 * not.
 *
 *   node tools/row-sequence.test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
globalThis.window = { WAT: {} };
// eslint-disable-next-line no-eval
(0, eval)(readFileSync(join(here, "../src/content/core/row-sequence.js"), "utf8"));
const { rowSeq } = globalThis.window.WAT;

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(
    `${ok ? "pass" : "FAIL"}  ${name.padEnd(36)} ${
      ok ? JSON.stringify(got) : `${JSON.stringify(got)} (want ${JSON.stringify(want)})`
    }`
  );
};

/** Drive a tracker through a list of row-id sequences, 100ms apart. */
function run(steps, chat = "chat") {
  const seq = rowSeq.create();
  steps.forEach((ids, i) => seq.update(ids, chat, 1000 + i * 100));
  return seq;
}

/** What a notice row sitting between `prev` and `next` would claim. */
const claim = (seq, prev, next, at = 1200) => seq.claimableBySlot(prev, next, at);

/** Every pairing still on the books — used only to assert "nothing paired". */
const none = (seq) => (seq.hints().length === 0 ? "none" : seq.hints());

/* ---- a deletion must be found ------------------------------------------- */
{
  const seq = run([["A", "B", "X"], ["A", "B", "N"]]);
  check("delete the newest message", claim(seq, "B", null), "X");
}
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "N", "C"]]);
  check("delete in the middle", claim(seq, "B", "C"), "X");
}
{
  const seq = run([["X", "B", "C"], ["N", "B", "C"]]);
  check("delete the oldest message", claim(seq, null, "B"), "X");
}
{
  const seq = run([["X"], ["N"]]);
  check("delete the only message", claim(seq, null, null), "X");
}
{
  /* A run of deletions has to line up one to one — if the first one shifted
     everything after it, three deletions would produce two wrong recoveries. */
  const seq = run([
    ["A", "B", "X", "Y", "Z", "C"],
    ["A", "B", "N", "M", "O", "C"],
  ]);
  check("delete a run of three (first)", claim(seq, "B", "M"), "X");
  check("delete a run of three (second)", claim(seq, "N", "O"), "Y");
  check("delete a run of three (third)", claim(seq, "M", "C"), "Z");
}
{
  /* Deleting a message and receiving one at the same time must not confuse the
     two: the deletion keeps its own slot. */
  const seq = run([
    ["A", "B", "X"],
    ["A", "B", "N", "Y"],
  ]);
  check("delete while a message arrives", claim(seq, "B", "Y"), "X");
  check("…and the new message claims nothing", none(seq), "none");
}

/* ---- notices that all share one id ---------------------------------------
   This is the shape that broke recovery in the field. WhatsApp renders every
   "message deleted" placeholder with the same non-message data-id, so:
     - every notice arriving after the first looks to the diff like an id that was
       already in the log, which switches the run to "this is a scroll", and
     - keying the pairing by that id made every notice overwrite the last one's.

   Pairings are therefore addressed by the ids on either side of the row. Three
   deletions in three different places must each resolve, and resolve to their own
   message. */
{
  const NOTICE = "notice";
  const seq = run([
    ["A", "B", "X", "C", "Y", "D"],
    ["A", "B", NOTICE, "C", "Y", "D"],
  ]);
  check("shared notice id: first deletion", claim(seq, "B", "C"), "X");
}
{
  const NOTICE = "notice";
  const seq = run([
    ["A", "B", NOTICE, "C", "Y", "D"],
    ["A", "B", NOTICE, "C", NOTICE, "D"],
  ]);
  check("shared notice id: later deletion", claim(seq, "C", "D"), "Y");
}
{
  const NOTICE = "notice";
  const seq = run([
    ["A", "B", NOTICE, "C", "Y", "D"],
    ["A", "B", NOTICE, "C", NOTICE, "D"],
  ]);
  /* The first notice must not be able to claim the second one's message: they
     share an id, and only their positions tell them apart. */
  check("shared notice id: no cross-talk", claim(seq, "B", "C"), null);
}
{
  const NOTICE = "notice";
  const seq = run([
    ["A", "B", "X", "C", "Y", "D"],
    ["A", "B", NOTICE, "C", "Y", "D"],
  ]);
  check("shared notice id claims once", claim(seq, "B", "C"), "X");
  check("shared notice id consumed on read", claim(seq, "B", "C"), null);
}

/* ---- the log changing for reasons unrelated to deletion ------------------ */
{
  const seq = run([["A", "B", "C"], ["H1", "H2", "A", "B", "C"]]);
  check("history loads above", none(seq), "none");
}
{
  const seq = run([["A", "B", "C"], ["A", "B", "C", "D"]]);
  check("new incoming message", none(seq), "none");
}
{
  const seq = run([["A", "B", "C", "D"], ["C", "D"]]);
  check("scroll forward", none(seq), "none");
}
{
  const seq = run([["A", "B"], ["B", "A"]]);
  check("scroll backward", none(seq), "none");
}
{
  const seq = run([
    ["A", "B", "C", "D", "E", "F"],
    ["C", "D", "E"],
  ]);
  check("scroll to a short window", none(seq), "none");
}
{
  const seq = run([["A", "B", "C"], ["A", "B", "C"]]);
  check("nothing changed", none(seq), "none");
}
{
  const seq = run([["A", "B", "C"], []]);
  check("conversation closed", none(seq), "none");
}
{
  const seq = run([[], ["A", "B", "C"]]);
  check("conversation opened", none(seq), "none");
}
{
  /* A list that is replaced wholesale is a chat switch the header did not report,
     not forty deletions. */
  const seq = run([
    Array.from({ length: 40 }, (_, i) => "old" + i),
    Array.from({ length: 40 }, (_, i) => "new" + i),
  ]);
  check("wholesale swap", none(seq), "none");
}

/* ---- React splitting a deletion across two commits ----------------------- */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "C"], ["A", "B", "N", "C"]]);
  check("removal and notice in two commits", claim(seq, "B", "C"), "X");
}
{
  /* The same, with the notice reusing an id already in the log — which is every
     deletion after the first in a chat with older ones. */
  const seq = run([
    ["A", "B", "notice", "C"],
    ["A", "B", "X", "C"],
    ["A", "B", "notice", "C"],
  ]);
  check("shared id, removal and notice split", claim(seq, "B", "C"), "X");
}

/* ---- a vacancy is not a pairing until something fills it ----------------- */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "C"]]);
  /* Nothing arrived, so nothing was ever a deletion: the log scrolled or a message
     was removed without a notice, and no notice may claim it. */
  check("empty vacancy claims nothing", claim(seq, "B", "C"), null);
}
/* A message arriving into the exact neighbours a departure left is
   indistinguishable from a deletion at the diff level — same shape, same run. The
   tracker therefore does pair it, and the caller withdraws the claim once it has
   classified the row as an ordinary message (indexRow -> forgetSlot). Both halves
   are asserted here, because both are load-bearing: without the pairing nothing
   recovers, and without the withdrawal a new message leaves a claimable slot
   behind that an unrelated notice can take. */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "M", "C"]]);
  check("in-place replacement is paired", claim(seq, "B", "C"), "X");
}
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "M", "C"]]);
  seq.forgetSlot("B", "C");
  check("withdrawing an ordinary message", claim(seq, "B", "C"), null);
}
{
  /* The withdrawal addresses one slot only. */
  const seq = run([
    ["A", "B", "X", "C"],
    ["A", "B", "N", "C"],
  ]);
  seq.forgetSlot("B", "C");
  check("withdrawal does not touch other slots", none(seq), "none");
}
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "C"]]);
  check(
    "vacancy expires",
    claim(seq, "B", "C", 1100 + rowSeq.SLOT_TTL_MS + 1),
    null
  );
}

/* ---- notice rows with no id at all -------------------------------------- */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", null, "C"]]);
  check("id-less notice", claim(seq, "B", "C"), "X");
}
{
  const seq = run([["A", "B", "X"], ["A", "B", null]]);
  check("id-less notice at the end of the log", claim(seq, "B", null), "X");
}
{
  const seq = run([["X", "B", "C"], [null, "B", "C"]]);
  check("id-less notice at the start of the log", claim(seq, null, "B"), "X");
}

/* ---- wrong slots must not claim ----------------------------------------- */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "N", "C"]]);
  check("a neighbouring slot claims nothing", claim(seq, "A", "B"), null);
}
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "N", "C"]]);
  check("claiming nothing at all", claim(seq, null, null), null);
}

/* ---- switching chat invalidates everything ------------------------------ */
{
  const seq = rowSeq.create();
  seq.update(["A", "B", "X"], "chat-one", 1000);
  seq.update(["A", "B", "N"], "chat-two", 1100);
  check("switching chat forgets pairs", none(seq), "none");
}

/* ---- a pairing does not outlive its window ------------------------------ */
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "N", "C"]]);
  check("pairing is claimable when fresh", claim(seq, "B", "C", 1200), "X");
}
{
  const seq = run([["A", "B", "X", "C"], ["A", "B", "N", "C"]]);
  check(
    "pairing expires",
    claim(seq, "B", "C", 1100 + rowSeq.HINT_TTL_MS + 1),
    null
  );
}

console.log(failed ? `\n${failed} failing` : "\nall good");
process.exit(failed ? 1 : 0);
