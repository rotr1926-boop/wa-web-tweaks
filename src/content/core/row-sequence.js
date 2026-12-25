/**
 * Row-sequence bookkeeping: which message left which slot.
 *
 * This is the identity mechanism behind deleted-message recovery, and it is pure
 * logic — no DOM, no settings, no timers — because it is the part that has to be
 * right. Given the sequence of message `data-id`s rendered in the log on one
 * pass and the sequence from the pass before, it works out which ids *left* and
 * which ids *arrived*, and pairs an arriving notice with the message that left
 * its exact position.
 *
 * WHY A SEQUENCE AND NOT A POSITION
 * `offsetTop` was the previous approach and it is unusable: it moves when older
 * history loads above the row, it moves when *we* insert a recovered block
 * underneath it, and it survives a reload in `storage.session` while the layout
 * it was measured in does not. The id sequence moves for exactly one reason —
 * a row was added or removed — so "this id is gone and this id is where it was"
 * is an identity, not an estimate.
 *
 * WHY IT IS DELIBERATELY CONSERVATIVE
 * The log also changes for reasons that have nothing to do with deletion:
 * scrolling slides the rendered window, new messages append, older history
 * prepends, and a virtualised list remounts rows. None of those may produce a
 * pairing, because a pairing that turns out to be wrong paints one message's
 * text inside another message's bubble. The rules that keep it honest:
 *
 *   - pair only inside the aligned changed run, one to one, so a run of
 *     deletions lines up instead of shifting everything after the first;
 *   - never pair an id that was already in the log, which is what a scrolled
 *     window looks like;
 *   - refuse a wholesale replacement of the list rather than invent identities
 *     across two unrelated conversations;
 *   - keep a vacated slot claimable for a few seconds only, so a slot refilled
 *     later by an unrelated message is not read as a deletion.
 *
 * Anything that survives all of that is either a real deletion or nothing worth
 * recovering, and "nothing worth recovering" is the correct answer for a notice
 * that predates anything this session ever saw.
 */
(function (NS) {
  "use strict";

  /**
   * How long a vacated slot stays claimable. Long enough to cover React
   * splitting "remove the row" and "insert the notice" into two commits, short
   * enough that a slot refilled much later (a new message arriving at the end of
   * the log) is not mistaken for a deletion.
   */
  const SLOT_TTL_MS = 4000;
  /** How long a pairing survives waiting for its notice to mature. */
  const HINT_TTL_MS = 120000;
  /**
   * Longest run of ids paired across before deciding the list was replaced
   * wholesale. Deleting 25 messages in one gesture is not a thing; switching to
   * a chat whose header reads the same is.
   */
  const MAX_PAIRING = 24;

  /**
   * Split two sequences into the unchanged prefix, the unchanged suffix, and
   * whatever sits between them.
   *
   * The log only grows at its ends — history prepends, new messages append — so a
   * deletion shows up as a short changed run in the middle, and everything
   * outside that run is an anchor proving both sequences describe the same
   * conversation.
   */
  function aligned(a, b) {
    const max = Math.min(a.length, b.length);
    let head = 0;
    while (head < max && a[head] === b[head]) head++;
    let tail = 0;
    const room = max - head;
    while (tail < room && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    return { head, tail };
  }

  /** Identity of the position at `i`: the ids on either side of it. */
  function slotKey(ids, i) {
    const prev = i > 0 ? ids[i - 1] : null;
    const next = i < ids.length - 1 ? ids[i + 1] : null;
    return slotOf(prev, next);
  }

  /** Same identity, addressed directly by its two neighbours. */
  function slotOf(prevId, nextId) {
    return String(prevId) + "|" + String(nextId);
  }

  /** Is this id still in the rendered sequence? */
  function isRendered(ids, id) {
    if (!id) return false;
    for (const cur of ids) if (cur === id) return true;
    return false;
  }

  NS.rowSeq = {
    SLOT_TTL_MS,
    HINT_TTL_MS,
    MAX_PAIRING,
    aligned,
    slotKey,
    slotOf,

    /**
     * One tracker per open conversation. `update()` returns the tracker so a
     * caller can hold it; all state lives in the closure.
     *
     * @returns {{
     *   update(ids: (string|null)[], chatKey: string|null, now?: number): void,
     *   claimableBySlot(prevId: string|null, nextId: string|null, now?: number): string|null,
     *   hints(): Array<{slot:string, replacedId:string}>,
     *   forgetSlot(prevId: string|null, nextId: string|null): void,
     *   pending(): number,
     *   clear(): void,
     * }}
     */
    create() {
      /** Message ids in the log, in DOM order, as of the previous pass. */
      let prevIds = null;
      /** Chat this sequence belongs to. */
      let owner = null;
      /** "prevId|nextId" -> { id, at } for messages that just left the log. */
      const retired = new Map();
      /**
       * "prevId|nextId" -> { id, at } for slots where an arrival was paired with a
       * departure.
       *
       * Keyed by the slot, never by the arriving id. The deletion notice row's
       * `data-id` is not unique — WhatsApp gives every "message deleted" placeholder
       * the same non-message value, and `notice-id other` in the diagnostics is that
       * value showing up. Keyed by token, every notice overwrote the last one's
       * entry, which is why a run of deletions produced exactly one pairing
       * (`pairs-open 1`, `no-pairing 105`) and every notice after the first found
       * nothing. The pair of ids around the position is unique per row and does not
       * depend on what the row is called.
       */
      const pairs = new Map();

      function clear() {
        prevIds = null;
        retired.clear();
        pairs.clear();
      }

      function update(ids, chatKey, now = Date.now()) {
        if (chatKey !== owner) {
          clear();
          owner = chatKey;
          prevIds = ids;
          return;
        }
        if (!prevIds) {
          prevIds = ids;
          return;
        }

        const { head, tail } = aligned(prevIds, ids);
        const rStart = head;
        const rEnd = prevIds.length - tail;
        const iStart = head;
        const iEnd = ids.length - tail;

        /* Wholesale replacement: a chat switch the header did not report, or the
           log being torn down and rebuilt. Pairing positions across two
           unrelated lists would invent identities, so start the sequence again. */
        if (rEnd - rStart > MAX_PAIRING || iEnd - iStart > MAX_PAIRING) {
          prevIds = ids;
          return;
        }

        /* Ids that were already in the log. Scrolling slides the rendered window,
           so the alignment sees a run of "changes" in which every arriving id is
           really an old one that moved. When *any* arrival in the run is one of
           them, the run is describing a shift, not a substitution: positions no
           longer line up one to one, and pairing them would hand every notice a
           message from the wrong place. Such a run gets no positional pairing.

           Note this fires constantly and correctly for deletions too, now that
           notices share one id: the notice arriving in slot 3 is "already present"
           because slot 1 holds the same value. That is why the retirement pool
           below, not the positional match, is what resolves those. */
        const wasPresent = new Set(prevIds);
        let shifted = false;
        for (let j = iStart; j < iEnd; j++) {
          if (ids[j] && wasPresent.has(ids[j])) {
            shifted = true;
            break;
          }
        }

        /* Ids that just left, remembered by their flanking ids so a React commit
           that removes the row and inserts the notice in two steps still
           resolves. Collected whether or not the run can be paired: the pool is
           what rescues the shifted case. */
        for (let i = rStart; i < rEnd; i++) {
          const gone = prevIds[i];
          if (gone) retired.set(slotKey(prevIds, i), { id: gone, at: now });
        }

        for (let j = iStart; j < iEnd; j++) {
          /* A null birth is a row with no `data-id` at all. It is still an arrival
             occupying a slot, and deletion notices are among them — skipping them
             outright is how a notice row the build renders without an id became
             permanently unrecoverable. There is no token to reason about, so such a
             row can only be matched through its neighbours. */
          const born = ids[j];
          const key = slotKey(ids, j);

          if (!shifted) {
            /* Bounded on purpose. When one side of the changed run is empty —
               history arriving above, or a removal whose notice has not landed
               yet — an unbounded index would read into the part of the previous
               sequence that did *not* change and pair the arrival with a message
               that is still sitting right there. */
            const gi = rStart + (j - iStart);
            if (gi < rEnd) {
              const gone = prevIds[gi];
              if (gone) {
                pairs.set(key, { id: gone, at: now });
                retired.delete(key);
                continue;
              }
            }
          }

          /* An arrival with nothing to line up against positionally: React split
             the removal and the notice across two commits, or the run was a shift
             because the notice reuses an id that is already in the log. Only the
             retirement pool knows what left this exact position, and only while it
             is still fresh.

             Skipped when the "departed" id is still rendered: a scrolled window
             retires the ids it scrolled past and then immediately re-renders some
             of them at other positions, so the pool holds pairs that are pure
             artefacts of sliding. That produced a pairing for every scroll — and a
             pairing that is wrong is the one thing this must never emit. */
          const vacancy = retired.get(key);
          if (vacancy && now - vacancy.at <= SLOT_TTL_MS && !isRendered(ids, vacancy.id)) {
            pairs.set(key, { id: vacancy.id, at: now });
            retired.delete(key);
          }
        }

        prevIds = ids;

        for (const [slot, pair] of pairs) {
          if (now - pair.at > HINT_TTL_MS) pairs.delete(slot);
        }
        for (const [slot, gone] of retired) {
          if (now - gone.at > SLOT_TTL_MS) retired.delete(slot);
        }
      }

      return {
        update,

        /**
         * The message that left this slot, addressed by the ids on either side.
         *
         * Consuming: a pairing that has been looked up has been acted on, and a
         * slot must not be able to hand out a second message later. The row that
         * filled it is on screen and intact by then, so the live-row check in the
         * feature would refuse it anyway — this just stops the slot from being
         * re-claimable at all.
         */
        claimableBySlot(prevId, nextId, now = Date.now()) {
          const key = slotOf(prevId, nextId);
          if (!key) return null;
          const pair = pairs.get(key);
          if (!pair) return null;
          if (now - pair.at > HINT_TTL_MS) {
            pairs.delete(key);
            return null;
          }
          pairs.delete(key);
          return pair.id;
        },

        /** Every pairing still on the books. Diagnostics only. */
        hints() {
          return Array.from(pairs, ([slot, pair]) => ({
            slot,
            replacedId: pair.id,
          }));
        },

        /**
         * Drop the pairing for a slot that turned out to hold an ordinary message.
         *
         * The diff cannot tell a deletion from any other in-place replacement: a
         * message taking the exact neighbours a departed message left looks
         * identical to it. Only the caller knows what the row actually is, so once
         * it has classified the row as an ordinary message it withdraws the claim.
         *
         * Without this, sending a new message would leave a pairing naming whatever
         * used to sit at that position, waiting to be claimed by an unrelated notice
         * for the next two minutes.
         */
        forgetSlot(prevId, nextId) {
          pairs.delete(slotOf(prevId, nextId));
        },

        pending() {
          return pairs.size;
        },

        clear,
      };
    },
  };
})(typeof window !== "undefined" ? window.WAT : globalThis.WAT);