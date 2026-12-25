/**
 * Feature: deleted-message recovery.
 *
 * HOW IT WORKS
 * WhatsApp renders every message row with a `data-id`. When the other person
 * deletes a message, React removes that row and puts a "this message was deleted"
 * notice in the same slot. We keep a local, in-memory cache of the text we saw
 * for each `data-id` while it was still visible, and when a notice appears in a
 * slot we watched a message leave, we substitute the remembered text back in.
 *
 * IDENTITY — WHY THERE IS NO GUESSING ANY MORE
 * The identity of a recovered message has to be *exact*, because a wrong recovery
 * is worse than no recovery: it shows one message's text inside another message's
 * bubble, in a chat the user never deleted anything in. So there are only two
 * ways a notice is allowed to claim a cached message:
 *
 *   1. KEY — the notice still carries the deleted message's own `data-id`
 *      (WhatsApp keeps it: a revoke re-renders the same message id).
 *   2. SLOT — the notice appeared in the exact slot a message we had cached just
 *      vacated. "Slot" is the pair of data-ids flanking the row, taken from the
 *      sequence of ids we saw in the previous pass. That pair is an exact
 *      identity for "the message that used to live here", and unlike `offsetTop`
 *      it does not move when history loads above the row.
 *
 * Both are exact. There is no offset arithmetic and no "closest remembered
 * message" fallback any more: the previous build had one, and it produced the
 * two worst bugs this feature can have — it happily matched a message that was
 * still sitting there, intact, one bubble away (painting "deleted" on a message
 * nobody had deleted yet), and it matched across chats whenever the header name
 * and the message log disagreed for a moment during a chat switch.
 *
 * A notice whose slot we never watched is a *historical* deletion — it was
 * already deleted before the extension saw the chat, or the tab was reloaded.
 * There is nothing to recover, so it is counted and otherwise left alone.
 *
 * THE "STILL ON SCREEN" RULE
 * Before any claim is accepted, the candidate message id is looked up in the
 * live row list. If that id is currently rendered as an intact message, the
 * claim is refused: a message that is on screen, in this chat, has not been
 * deleted. This is what makes the premature-restore class of bug impossible
 * rather than merely unlikely.
 *
 * PRIVACY
 * The cache never leaves the browser. It is held in a JS Map, and at most
 * persisted to `chrome.storage.session`, which Chrome/Firefox keep in memory for
 * the browsing session and discard on exit. Nothing is written to `local` or
 * `sync`, and nothing is ever sent anywhere. Users can wipe it from the popup.
 * Only the plain fields are persisted — never the slot bookkeeping, which is
 * only meaningful inside the layout it was measured in.
 *
 * IMPORTANT: a message deleted by Meta for policy reasons ("...because it was
 * reported") was never delivered to this client, so there is nothing to recover.
 * Those are deliberately ignored.
 */
(function (NS) {
  "use strict";

  const tr = (key, fallback, substitutions) => NS.i18n.t(key, fallback, substitutions);
  const D = NS.deletedText;
  const classify = D.classify;
  const cleanText = D.cleanText;
  const R = NS.deletedRows;
  const rowId = R.rowId;
  const rowText = R.rowText;
  const rowDirection = R.rowDirection;
  const rowKey = R.rowKey;
  const tokenShape = R.tokenShape;
  const idsOf = R.idsOf;
  const currentRows = R.currentRows;
  const slotOf = R.slotOf;
  const slotAt = R.slotAt;
  const reattach = R.reattach;

  /* ---- state -------------------------------------------------------------- */

  /** data-id -> entry */
  const cache = new Map();
  /**
   * row element -> the data-id it was last indexed under.
   *
   * A WeakMap, not a Set of rows. WhatsApp virtualises the message log and
   * recycles row *elements* between messages, so "this row has been seen" is not
   * a fact about the element — it is a fact about the element plus its current
   * data-id. Comparing the id is what makes the pass correct when the list
   * recycles, and it also means a recycled row can never inherit the cache
   * bookkeeping of the message it used to be.
   */
  const indexedId = new WeakMap();
  /** Rows whose contents changed since we last looked. */
  const recheck = new Set();
  /**
   * Notices waiting out the debounce: row -> {t, slot}.
   *
   * The slot travels with the entry because by the time the debounce matures the
   * row may be detached, and a detached row cannot have its neighbours read off
   * the log any more. It is the notice's real identity throughout, so the debounce
   * used to hold a separate set of queued `data-id`s: two *different* deletion
   * notices that share a `data-id` (which is what WhatsApp renders for them) then
   * collided, and whichever was not first was dropped and never reconsidered.
   */
  const pendingNotices = new Map();
  /**
   * slot -> {key, chatKey} for a message this session has already recovered.
   *
   * Two jobs. A re-rendered notice row finds its own block again through it, and
   * so does a log that was unmounted and rebuilt — switching chats throws the
   * whole conversation away and the row that has to be repaired may come back
   * with different neighbours than the ones it left with.
   *
   * The chat travels with the record because the slot string does not. "A|B" in
   * one conversation and "A|B" in the next are unrelated positions, and a record
   * that could be picked up across chats would both repair the wrong row and be
   * dropped when an unrelated row happened to claim its slot.
   */
  const restoredNotices = new Map();
  /**
   * Cache key -> {tries, row} for media that was not readable on the first attempt.
   *
   * Its own map rather than a flag on the entry: the retry needs the *row*, which
   * is DOM state and does not belong in the persisted entry, and a message whose
   * bytes never arrive has to stop being retried without losing its text.
   */
  const pendingMedia = new Map();
  /** Attempts before a media capture is given up on. */
  const MEDIA_TRIES = 6;

  /* ---- counters ----------------------------------------------------------- */

  let noticesSeen = 0;
  /** Notices for a message this session never watched: nothing to recover. */
  let historical = 0;
  let keyHits = 0;
  let slotTries = 0;
  let slotHits = 0;
  /** Claims refused because the message was still on screen, intact. */
  let liveRefused = 0;
  /** Claims refused because the entry belongs to a different chat. */
  let wrongChatRefused = 0;
  /** Claims refused because we cannot prove which chat either side is in. */
  let noChatRefused = 0;
  let directionRefused = 0;
  let unmatched = 0;
  let outgoingFiltered = 0;
  /** Rows that were Meta takedowns, not recoverable deletions. */
  let moderationSkipped = 0;
  let substitutionFailures = 0;
  let detachedRows = 0;
  /** Recovered blocks React deleted and we put back. */
  let repairs = 0;
  /* ---- why a notice found nothing ------------------------------------------
     "slot-matched 0/87" on its own cannot be read: the pairing can fail before the
     sequence is ever consulted (no token on the row), or after it (no pairing
     recorded, or a pairing pointing at a message never cached). Those are three
     unrelated bugs and they need three unrelated fixes, so each one is counted
     separately and the shape of the last notice's token is reported alongside. */

  /** Notice rows whose data-id is missing entirely. */
  let noToken = 0;
  /** No pairing was on the books for this notice's token. */
  let noHint = 0;
  /** A pairing existed but the message it names was never cached. */
  let noCache = 0;
  /** Shape of the most recent notice token: "true_", "false_", "other:status_". */
  let lastNoticeShape = "—";
  /** How many distinct notice token shapes have been seen. */
  const noticeShapes = new Set();
  /**
   * Notice tokens, counted only. The values stay in memory and are never reported:
   * what matters is whether the same value came back, because a token shared by
   * every notice cannot address a notice — and that is what made a whole log of
   * deletions collapse into a single unusable pairing.
   */
  const noticeTokens = new Map();
  /** Notices whose token had already been used by another notice. */
  let sharedNoticeIds = 0;
  /** Media that only became readable on a retry. */
  let mediaCaptured = 0;
  /** Media whose bytes never became readable while the row was on screen. */
  let mediaGaveUp = 0;

  /* ---- slot bookkeeping ----------------------------------------------------
     All of it lives in core/row-sequence.js: the identity rules are the part of
     this feature that has to be right, and keeping them DOM-free is what makes
     them testable. Here we only feed it the id sequence and ask it what arrived
     in a slot a remembered message just left. */

  const sequence = NS.rowSeq.create();
  const render = NS.deletedRender.create({ cache, restoredNotices });
  const { alreadyRestored, restoredKey, revertRow, substitute, revertAll } = render;
  const indicator = NS.deletedIndicator;
  const store = NS.deletedStore.create({ cache });
  let overlayRetryTimer = null;

  /* ---- indexing pass ------------------------------------------------------ */

  /**
   * Remember a message we can still see.
   *
   * `data-id` is globally unique, so an entry's chat identity is written once
   * and never reassigned. Rewriting it was how a message ended up labelled with
   * — and later restored into — the wrong chat: during a switch the header name
   * changes before the message log does, so any "refresh" of chat identity reads
   * the *new* chat's name for rows that still hold the *old* chat's messages.
   */
  function remember(row, mid, text, settings, chat) {
    const direction = rowDirection(row);
    const key = rowKey(row, text, direction);
    const hasMedia = NS.media ? NS.media.present(row) : !!row.querySelector("img, video, audio");
    const chatKey = chat && chat.key && chat.key !== "__unknown__" ? chat.key : null;
    const chatLabel = chat ? chat.label : null;

    const prev = cache.get(key);
    if (!prev) {
      cache.set(key, {
        key,
        text,
        at: Date.now(),
        direction,
        chat: chatLabel,
        chatKey,
        meta: { hasMedia },
        restoredAt: null,
      });
      trimCache(settings);
    } else {
      /* Same id, so the message is the same message. Refresh only what can
         legitimately change while it is on screen. */
      if (prev.text !== text) prev.text = text;
      if (prev.direction !== direction) prev.direction = direction;
      if (prev.chatKey === undefined || prev.chatKey === null) {
        prev.chatKey = chatKey;
        prev.chat = chatLabel;
      }
      if (prev.restoredAt === undefined) prev.restoredAt = null;
    }
    store.schedulePersist(settings);

    /* Media bytes are grabbed while the row is still intact. WhatsApp revokes
       the blob URL as soon as the message is deleted, so this is the only
       moment the photo or audio is readable. Fire-and-forget: text caching
       must not block on bytes.

       A miss is not a "no media here": thumbnails load lazily and documents only
       get a URL when opened, so a first pass over a photo that has not decoded yet
       would find no source and — because the row is not re-indexed afterwards —
       never look again. The row is parked and retried on later passes while it is
       still on screen. */
    if (!NS.media) return;
    if (!hasMedia) return;
    if (settings && settings.deleted.cacheMedia === false) return;
    NS.media.capture(key, row, settings).then((res) => {
      if (res && res.ok) {
        pendingMedia.delete(key);
        mediaCaptured += 1;
        return;
      }
      if (res && res.already) {
        pendingMedia.delete(key);
        return;
      }
      const state = pendingMedia.get(key);
      const tries = state ? state.tries + 1 : 1;
      if (tries >= MEDIA_TRIES) {
        pendingMedia.delete(key);
        mediaGaveUp += 1;
        return;
      }
      pendingMedia.set(key, { tries, row });
    });
  }

  /**
   * Retry media capture for rows still on screen whose bytes were not readable yet.
   *
   * Bounded on purpose: a message with a broken thumbnail, or an attachment that
   * was never opened, would otherwise be re-fetched on every pass for as long as it
   * stays in the log — a busy loop against the blob store for a result that will
   * never arrive.
   */
  function retryMedia(rows, settings) {
    if (!NS.media || !pendingMedia.size) return;
    if (settings && settings.deleted.cacheMedia === false) {
      pendingMedia.clear();
      return;
    }
    for (const [key, state] of Array.from(pendingMedia)) {
      if (state.tries >= MEDIA_TRIES) {
        pendingMedia.delete(key);
        continue;
      }
      /* The stored row is used while it is still connected; React remounts rows on
         scroll, so fall back to the current row carrying the same id. */
      let row = state.row;
      if (!row || !row.isConnected) row = rows.find((r) => rowId(r) === key) || null;
      if (!row) continue;
      NS.media.capture(key, row, settings).then((res) => {
        if (res && res.ok) {
          pendingMedia.delete(key);
          mediaCaptured += 1;
        } else if (res && res.already) {
          pendingMedia.delete(key);
        } else {
          pendingMedia.set(key, { tries: state.tries + 1, row });
        }
      });
    }
  }


  /**
   * @param before  Id of the row above, `null` at the top of the log.
   * @param after   Id of the row below, `null` at the bottom.
   *
   * The neighbours are passed in rather than looked up: `indexRow` runs from the
   * indexing loop, and reading the list back out of here meant reaching for a
   * variable that only exists in the loop's scope. The diff cannot tell a deletion
   * from any other in-place replacement, so the caller has to say "this row is an
   * ordinary message" once it knows.
   */
  function indexRow(row, settings, chat, before, after) {
const mid = rowId(row);
      indexedId.set(row, mid || "");

      const rawText = rowText(row);
      const verdict = classify(rawText);

      if (verdict === "moderation") {
        moderationSkipped += 1;
        return;
      }

      if (verdict === null) {
        /* An ordinary message now occupies this slot, so whatever the diff paired
           here was not a deletion — it was this message arriving. Withdrawn before
           anything else, because a pairing left behind would still be claimable by an
           unrelated notice for the next two minutes. */
        sequence.forgetSlot(before, after);
        const slot = slotOf(before, after);

        /* Media is computed before the text gate on purpose: a photo with no
           caption reads as empty text, and an empty-text gate used to drop the
           whole row — so the photo message never reached remember() and its bytes
           were never captured. A row that carries media is a real message, not a
           log in transit, whatever its text looks like. */
        const hasMedia = NS.media ? NS.media.present(row) : !!row.querySelector("img, video, audio");

      /* A row we recovered into reads as intact: the notice is hidden and our
         copy is the visible text. Re-indexing from that would overwrite the
         entry's text with our own rendering of it, so an intact-looking row that
         still holds a notice is left completely alone. */
      if (alreadyRestored(row)) return;

      /* A row that says nothing is a log in transit, not a message that came
         back. Switching chats unmounts and rebuilds the conversation, and the
         rebuild passes through rows React has not painted yet; reading those as
         "the original message is visible again" dropped the repair record, and
         once it was gone the notice found nothing to recover on every later
         visit to the chat. A row that already proved it carries media is real,
         so only the both-empty case is treated as in transit. */
      if (!cleanText(rawText) && !hasMedia) return;

      /* Back to intact (a cancelled delete preview, or a reverted render):
         take our substitution off and free the entry for the real deletion.

         Addressed by chat as well as slot. The slot string is only unique inside
         one conversation, so a bare lookup could find another chat's record for
         the same pair of ids and destroy a recovery this row knows nothing
         about. */
      const recordKey = restoredKey(chat && chat.key, slot);
      if (restoredNotices.has(recordKey)) {
        restoredNotices.delete(recordKey);
        revertRow(row);
      } else if (row.hasAttribute("data-wat-recovered-from")) {
        revertRow(row);
      }

      const text = cleanText(rawText);
      /* Media-only messages have no text to store, but their bytes are worth
         keeping, so they get an entry too. `hasMedia` was computed above, before
         the text gate, so photo rows with no caption are not dropped. */
      if (text || hasMedia) remember(row, mid, text, settings, chat);
      return;
    }

    // verdict is 'incoming' or 'outgoing' → this row is now a deletion notice.

    /* React re-rendered the row and threw our block away. Put it back rather
       than treating the row as a fresh notice: this is the same recovery, and
       leaving it bare is what makes a restored message "disappear" a second
       after it appeared. */
    const slot = slotOf(before, after);
    if (!alreadyRestored(row)) {
      const recordKey = restoredKey(chat && chat.key, slot);
      const rec = restoredNotices.get(recordKey);
      if (rec) {
        const entry = cache.get(rec.key);
        if (entry && substitute(row, entry, slot, chat && chat.key)) {
          repairs += 1;
          return;
        }
        restoredNotices.delete(recordKey);
      }
    }

    /* Debounce: WhatsApp shows a transient "delete preview" when the delete
       menu is open, before the user confirms. Only process notices that persist
       for >500ms.
       IMPORTANT: keep the original timestamp — the row is not yet indexed as
       seen, so indexRow runs on every apply cycle and re-setting the timer here
       would prevent the notice from ever maturing.
       A remounted twin of an already-tracked notice (same data-id, new
       element) is not counted and not re-timed: processing re-resolves by
       data-id, so the live element is substituted either way. */
    if (pendingNotices.has(row)) return;
    pendingNotices.set(row, { t: Date.now(), slot, token: mid });
    noticesSeen += 1;
    /* apply() only runs after a DOM mutation; if WhatsApp goes quiet the
       debounce would never mature. Guarantee a processing pass at +550ms. */
    setTimeout(() => {
      try {
        NS.watcher.requestApply("deleted-notice-debounce");
      } catch (_) {}
    }, 550);
  }

  /**
   * Is a modal dialog or menu on screen?
   *
   * WhatsApp shows a transient "delete preview" (the row already reads as a
   * notice) while the delete menu / confirmation dialog is open, before the
   * user confirms. While any overlay is painted the notices simply stay
   * pending; the next apply pass (menus mutate the DOM on close) matures them.
   */
  function overlayOpen() {
    try {
      for (const sel of ['[role="dialog"]', '[role="menu"]', '[aria-modal="true"]']) {
        for (const el of document.querySelectorAll(sel)) {
          if (el.getClientRects().length > 0) return true;
        }
      }
    } catch (_) {
      /* cannot probe — process normally */
    }
    return false;
  }

  /**
   * Is this message id currently rendered as an intact message?
   *
   * The last line of defence against every wrong-recovery bug: a message that
   * is on screen, whole, has not been deleted. Checked against the live rows at
   * claim time rather than against a cached flag, because "intact" is a property
   * of the DOM right now, not something we get to remember.
   */
  function isOnScreenIntact(rows, key) {
    if (!key) return false;
    for (const row of rows) {
      if (rowId(row) !== key) continue;
      const verdict = classify(rowText(row));
      return verdict !== "incoming" && verdict !== "outgoing" && verdict !== "moderation";
    }
    return false;
  }

  /**
   * Decide which remembered message, if any, this notice is allowed to claim.
   *
   * Three outcomes, and they are not the same thing:
   *   - `{entry, via}` — recovered.
   *   - `{refused: true}` — there *was* a candidate and it failed a gate. Counted
   *     as unmatched, because something is wrong and the number should show it.
   *   - `null` — nothing to claim at all: a notice from before this tab saw the
   *     chat. Counted as historical, which is not a failure.
   *
   * It has to say which, rather than the caller asking separately: the slot lookup
   * consumes the pairing, so a second question would consume the answer before
   * `claim()` ever saw it.
   *
   * @returns {{entry:object, via:string}|{refused:true}|null}
   */
  function claim(rows, row, noticeId, chat, verdict) {
    let entry = null;
    let via = null;

    /* 1. KEY — the notice kept the deleted message's own id. */
    if (noticeId) {
      entry = cache.get(noticeId) || null;
      if (entry) via = "key";
    }

    /* 2. SLOT — the notice took over the exact place a cached message left.

       Addressed by the ids on either side of the row, never by the row's own
       `data-id`. That attribute is not an identity: WhatsApp renders every
       "message deleted" placeholder with the same non-message value, so a
       token-keyed pairing had all of them overwrite one another and only the last
       deletion in a batch was ever recoverable (`no-pairing 105`, `pairs-open 1`).
       The pair of ids around the position is unique per row, is what the diff
       already records when a message leaves, and does not depend on what the
       incoming row happens to be called. */
    if (!entry) {
      slotTries += 1;
      if (!noticeId) noToken += 1;

      const at = rows.indexOf(row);
      if (at < 0) {
        noHint += 1;
        return null;
      }

      const before = at > 0 ? rows[at - 1] : null;
      const after = at < rows.length - 1 ? rows[at + 1] : null;
      const replacedId = sequence.claimableBySlot(
        before ? rowId(before) : null,
        after ? rowId(after) : null
      );
      if (!replacedId) {
        noHint += 1;
        return null;
      }

      entry = cache.get(replacedId);
      if (!entry) {
        noCache += 1;
        return null;
      }
      via = "slot";
    }

    /* Gates apply to BOTH paths. The key path used to return before these checks,
       which allowed a message to be restored into a different conversation (or a
       row that was still intact) whenever WhatsApp reused the id. */
    /* Same chat, on the key. Without a real chat identity there is no way to
       prove the message came from the conversation on screen, and a recovery
       that cannot prove where it belongs does not happen.

       Counted apart from a genuine cross-chat refusal: "the entry has no chat
       identity" and "the entry belongs to a different chat" are different bugs —
       the first is a stale cache, the second is a chat switch racing the header —
       and lumping them together is what made a `wrong-chat 1` unreadable. */
    if (!chat || !chat.key || chat.key === "__unknown__") {
      noChatRefused += 1;
      return { refused: true };
    }
    if (!entry.chatKey) {
      noChatRefused += 1;
      return { refused: true };
    }
    if (entry.chatKey !== chat.key) {
      wrongChatRefused += 1;
      return { refused: true };
    }

    if (isOnScreenIntact(rows, entry.key)) {
      liveRefused += 1;
      return { refused: true };
    }

    /* Both directions known and different means we are looking at somebody
       else's deletion notice than the one we watched. */
    if (
      entry.direction &&
      entry.direction !== "unknown" &&
      verdict &&
      entry.direction !== verdict
    ) {
      directionRefused += 1;
      return { refused: true };
    }

    if (via === "key") keyHits += 1;
    else slotHits += 1;
    return { entry, via };
  }

  /**
   * Put the recovered block back on every row that has lost it.
   *
   * The indexing loop only looks at rows that changed since the last pass, which
   * is right for ordinary messages and wrong for repair: a row React re-rendered,
   * or a whole log that was unmounted and rebuilt because the user switched
   * conversations and came back, is *new* — the watcher never reported it as a
   * change to anything this feature was tracking, and its `data-id` has not
   * changed either, so the loop skips it and the block never comes back. That is
   * the "the messages disappear when I change chat" failure: the recovery is
   * still in the cache, the record of where it belongs is still in memory, and
   * nothing ever looks at the row again.
   *
   * So repair walks every row on every pass and asks one question: is this row
   * at the position a recovered message used to occupy? The recorded neighbours
   * are from when the message was first recovered and may since have changed —
   * history loads above, a new message lands below, or the placeholder id is
   * shared with the next notice — so a row qualifies when both neighbours agree,
   * and also when only one does and the other is simply not on screen any more
   * (a message nobody has loaded cannot contradict anything). Two rows fitting,
   * or a rendered neighbour that still differs, refuses: a wrong recovery paints
   * one message inside another's bubble, and a missing one is a message the user
   * has already read.
   */
  function repairPass(rows, chat) {
    if (!restoredNotices.size || !rows.length) return;
    if (!chat || !chat.key || chat.key === "__unknown__") return;

    const ids = idsOf(rows);
    const rendered = new Set();
    for (const id of ids) if (id) rendered.add(id);

    for (const recordKey of Array.from(restoredNotices.keys())) {
      const rec = restoredNotices.get(recordKey);
      if (!rec || rec.chatKey !== chat.key) continue;

      const entry = cache.get(rec.key);
      if (!entry) {
        restoredNotices.delete(recordKey);
        continue;
      }

      const at = findSlotRow(rows, ids, rendered, rec.slot);
      if (at < 0) continue;

      const row = rows[at];
      if (alreadyRestored(row)) continue;
      const rowVerdict = classify(rowText(row));
      if (rowVerdict !== "incoming" && rowVerdict !== "outgoing") continue;
      /* Never paint over a message that is on screen and whole. */
      if (isOnScreenIntact(rows, entry.key)) continue;

      const rowSlot = slotAt(rows, at);
      if (substitute(row, entry, rowSlot, chat.key)) {
        /* The neighbours moved, so the record moves with them: the next pass
           must be able to find this row by an exact match again. */
        if (rowSlot !== rec.slot) restoredNotices.delete(recordKey);
        pendingNotices.delete(row);
        repairs += 1;
      }
    }
  }

  /**
   * The row at `slot`, or -1 when the position is not identifiable.
   *
   * Exact first, because the pair of neighbours is the identity. A one-sided
   * match is accepted only when the neighbour it could not confirm is not in the
   * log at all — that neighbour is then history nobody has loaded, or a message
   * further down the conversation, and either way it is not evidence against
   * this row.
   */
  function findSlotRow(rows, ids, rendered, slot) {
    const at = String(slot).indexOf("|");
    const norm = (s) => (s === "null" || s === "undefined" || s === "" ? null : s);
    const prev = at < 0 ? null : norm(slot.slice(0, at));
    const next = at < 0 ? null : norm(slot.slice(at + 1));

    const exact = [];
    const soft = [];
    for (let i = 0; i < rows.length; i++) {
      const p = i > 0 ? ids[i - 1] : null;
      const n = i < ids.length - 1 ? ids[i + 1] : null;
      if (p === prev && n === next) {
        exact.push(i);
        continue;
      }
      if (prev && p === prev && !rendered.has(next)) soft.push(i);
      else if (next && n === next && !rendered.has(prev)) soft.push(i);
    }
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return -1;
    if (soft.length === 1) return soft[0];
    return -1;
  }

  function processNotices(settings) {
    const now = Date.now();
    const ready = [];
    for (const [pendingRow, rec] of pendingNotices) {
      if (now - rec.t >= 500) ready.push([pendingRow, rec.slot, rec.token]);
    }
    if (!ready.length) return;

    if (overlayOpen()) {
      /* One chained retry, not one per mutation: the notice keeps waiting
         while the overlay is painted and matures right after it closes. */
      if (!overlayRetryTimer) {
        overlayRetryTimer = setTimeout(() => {
          overlayRetryTimer = null;
          try {
            NS.watcher.requestApply("deleted-overlay-retry");
          } catch (_) {}
        }, 550);
      }
      return;
    }

    const rows = currentRows();
    const chat = NS.chat.identify();

    for (const [pendingRow, queuedSlot, queuedToken] of ready) {
      pendingNotices.delete(pendingRow);

      /* React often replaces the row element when a message turns into a
         notice. The stored handle may therefore be detached by the time the
         debounce matures — re-resolve it, or we would substitute into a ghost
         that is no longer on screen. */
      let row = pendingRow;
      if (!row.isConnected) {
        detachedRows += 1;
        row = reattach(rows, queuedSlot, queuedToken);
        if (!row) continue;
      }

      /* Re-verify it's still a notice (not a reverted preview). */
      const stillText = rowText(row);
      const stillVerdict = classify(stillText);
      if (stillVerdict !== "incoming" && stillVerdict !== "outgoing") continue;

      /* Whose message this was is a property of the row, not of the wording.
         Both notices are written from the reader's side — "you deleted this
         message" for yours, "this message was deleted" for theirs — but the
         wording is a translation of a UI string and it is the *side of the
         bubble* that decides whose deletion it is. The wording is only consulted
         when the row itself cannot say (no geometry, no marker classes), which
         is the same order the direction was recorded in when the message was
         still intact. */
      const rowDir = rowDirection(row);
      const direction = rowDir !== "unknown" ? rowDir : stillVerdict;

      if (settings.deleted.onlyIncoming && direction === "outgoing") {
        outgoingFiltered += 1;
        continue;
      }

      const noticeId = rowId(row);
      /* Recorded here rather than inside claim(): by the time claim() returns it
         has already counted its own refusal reason, and a notice whose data-id is
         not a message id is the single most useful thing a report can say. */
      lastNoticeShape = tokenShape(noticeId);
      noticeShapes.add(lastNoticeShape);
      if (noticeId) {
        if (noticeTokens.size > 2000) noticeTokens.clear();
        const repeats = noticeTokens.get(noticeId) || 0;
        noticeTokens.set(noticeId, repeats + 1);
        if (repeats) sharedNoticeIds += 1;
      }

      const found = claim(rows, row, noticeId, chat, direction);
      if (!found) {
        historical += 1;
        continue;
      }
      if (found.refused) {
        unmatched += 1;
        continue;
      }

      const entry = found.entry;
      const slot = slotAt(rows, rows.indexOf(row));
      const record = restoredNotices.get(restoredKey(chat && chat.key, slot));
      if (entry.restoredAt && record && record.key === entry.key) continue;
      if (entry.text && entry.text === cleanText(stillText)) continue;
      if (alreadyRestored(row)) continue;

      if (substitute(row, entry, slot, chat && chat.key)) {
        NS.log("restored a deleted message for", entry.key, "via", found.via);
      } else {
        unmatched += 1;
        substitutionFailures += 1;
      }
    }
  }

  /**
   * Carry cache entries written by older builds — keyed by the contact display
   * name — over to the stable JID now that the DOM exposes one. The match is
   * deliberately narrow: only a non-JID key equal to the open chat's current
   * label is migrated, and only for entries that have not already been tied to
   * a JID. A renamed contact simply does not match, which loses recall but never
   * restores a message into the wrong conversation.
   */
  function migrateChatKeys(chat, settings) {
    if (!chat || !chat.jid || !chat.key || !chat.label) return;
    const target = NS.chat.isJid(chat.key) ? chat.key : chat.jid;
    const labelNorm = NS.util.normaliseLabel(chat.label);
    if (!labelNorm) return;
    let changed = false;
    for (const entry of cache.values()) {
      if (!entry || !entry.chatKey) continue;
      if (NS.chat.isJid(entry.chatKey)) continue;
      if (NS.util.normaliseLabel(entry.chatKey) !== labelNorm) continue;
      entry.chatKey = target;
      changed = true;
    }
    for (const [recordKey, record] of Array.from(restoredNotices)) {
      if (!record || !record.chatKey) continue;
      if (NS.chat.isJid(record.chatKey)) continue;
      if (NS.util.normaliseLabel(record.chatKey) !== labelNorm) continue;
      const slot = String(recordKey).split("\u0000").slice(1).join("\u0000");
      restoredNotices.delete(recordKey);
      record.chatKey = target;
      restoredNotices.set(restoredKey(target, slot), record);
      changed = true;
    }
    if (changed && settings) store.schedulePersist(settings);
  }

  function trimCache(settings) {
    const max = settings.deleted.maxCached || 2000;
    while (cache.size > max) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  /* ---- feature registration ---------------------------------------------- */

  NS.features.register("deleted-messages", {
    name: tr("feature_deleted_name", "Deleted message recovery"),
    description: tr(
      "feature_deleted_desc",
      "Remembers the text of messages you have read and restores it when they are deleted. Local only."
    ),

    init(settings) {
      D.buildCustom(settings.deleted.customPattern);
      store.restoreFromSession(settings);

      NS.watcher.onMutations((records) => {
        for (const rec of records) {
          if (rec.type === "characterData") {
            const parent = rec.target && rec.target.parentElement;
            if (!parent) continue;
            const row = parent.closest && parent.closest("[data-id]");
            if (row) recheck.add(row);
            continue;
          }
          if (!rec.target || !rec.target.closest) continue;
          /* Never feed our own writes back into recheck: substitute() and
             revertRow() mutate rows, and re-indexing a row because WE changed
             it is what turns a one-shot restore into a loop. */
          if (rec.type === "attributes" && rec.attributeName === "data-wat-recovered-from") {
            continue;
          }
          let ours = false;
          for (const added of rec.addedNodes || []) {
            if (
              added.nodeType === 1 &&
              added.matches &&
              (added.matches("[data-wat-recovered]") || added.matches("[data-wat-indicator]"))
            ) {
              ours = true;
              break;
            }
          }
          if (ours) continue;
          const row = rec.target.closest("[data-id]");
          if (row) {
            recheck.add(row);
            continue;
          }
          for (const added of rec.addedNodes || []) {
            if (!added.querySelectorAll) continue;
            for (const r of added.querySelectorAll("[data-id]")) recheck.add(r);
            if (added.matches && added.matches("[data-id]")) recheck.add(added);
          }
        }
      });
    },

    apply(settings) {
      if (!settings.deleted.enabled) {
        /* The mutation listener stays registered while the feature is off, so
           drop the rows it queued; otherwise the Set grows with every message
           and keeps detached row elements alive. */
        recheck.clear();
        pendingNotices.clear();
        pendingMedia.clear();
        try {
          revertAll();
        } catch (err) {
          NS.warn("deleted-messages stage revert threw", err);
        }
        try {
          indicator.remove();
        } catch (err) {
          NS.warn("deleted-messages stage removeIndicator threw", err);
        }
        return;
      }
      if (settings.deleted.customPattern !== D.lastPattern()) {
        D.buildCustom(settings.deleted.customPattern);
      }

      /* Each stage is isolated so a DOMException names itself instead of the
         whole feature. WhatsApp re-renders mid-pass often enough that a stale
         reference can surface here as `apply failed` with no way to know where. */
      const step = (name, fn, fallback) => {
        try {
          return fn();
        } catch (err) {
          NS.warn("deleted-messages stage " + name + " threw", err);
          return fallback;
        }
      };

      const rows = step("rows", () => currentRows(), []);
      const chat = step("chat", () => NS.chat.identify(), null);

      step("migrate", () => migrateChatKeys(chat, settings));

      /* Before indexing: the diff has to see the rows as they are now, and it is
         what turns "a message left this slot" into a usable identity. */
      step("sequence", () => sequence.update(idsOf(rows), chat ? chat.key : null));

      step("index", () => {
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const id = rowId(row) || "";
          if (!recheck.has(row) && indexedId.get(row) === id) continue;
          indexRow(
            row,
            settings,
            chat,
            i > 0 ? rowId(rows[i - 1]) : null,
            rowId(rows[i + 1])
          );
        }
        recheck.clear();
      });

      step("repair", () => repairPass(rows, chat));
      step("media", () => retryMedia(rows, settings));
      step("notices", () => processNotices(settings));
      step("indicator", () => indicator.render(settings));
    },
  });

  /* ---- public API, used by the popup ------------------------------------- */

  NS.deleted = {
    /** Everything we recovered, newest first. */
    list() {
      return Array.from(cache.values())
        .filter((e) => e.restoredAt)
        .sort((a, b) => b.restoredAt - a.restoredAt)
        .map((e) => ({
          text: e.text,
          direction: e.direction,
          chat: e.chat,
          at: e.at,
          restoredAt: e.restoredAt,
        }));
    },

    /** Cache size, shown in the popup. */
    cachedCount() {
      return cache.size;
    },

    recoveredCount() {
      /* Read from the DOM, not from `restoredAt`: React deletes the block it did
         not create whenever it re-renders the row, and the honest answer to "how
         many recovered messages are on screen" is what is actually on screen. */
      try {
        return document.querySelectorAll("[data-wat-recovered]").length;
      } catch (_) {
        return 0;
      }
    },

    clear() {
      cache.clear();
      pendingNotices.clear();
      restoredNotices.clear();
      recheck.clear();
      sequence.clear();
      noticesSeen = 0;
      historical = 0;
      keyHits = 0;
      slotTries = 0;
      slotHits = 0;
      liveRefused = 0;
      wrongChatRefused = 0;
      noChatRefused = 0;
      directionRefused = 0;
      unmatched = 0;
      outgoingFiltered = 0;
      moderationSkipped = 0;
      substitutionFailures = 0;
      detachedRows = 0;
      repairs = 0;
      noToken = 0;
      noHint = 0;
      noCache = 0;
      lastNoticeShape = "—";
      noticeShapes.clear();
      noticeTokens.clear();
      sharedNoticeIds = 0;
      pendingMedia.clear();
      mediaCaptured = 0;
      mediaGaveUp = 0;
      revertAll();
      indicator.remove();
      try {
        chrome.storage.session.remove("watDeletedCache");
      } catch (_) {
        /* ignore */
      }
      NS.watcher.requestApply("deleted-clear");
    },

    /** Notices seen that we could not tie back to a cached message. */
    unmatchedCount() {
      return unmatched;
    },

    /**
     * Per-stage counters.
     *
     * Recovery is a three-step chain (key → slot → substitute) and "nothing
     * happens" is the same symptom at every step, so the report shows each stage
     * separately. Read it as: notices = detection worked, historical = those
     * notices were already deleted before we saw them (correctly ignored),
     * key/slot = identity matched, live-refused = we had a candidate but it was
     * still on screen (the guard working), restored = substitution worked.
     */
    stats() {
      return {
        cached: cache.size,
        restored: Array.from(cache.values()).filter((e) => e.restoredAt).length,
        notices: noticesSeen,
        historical,
        key: keyHits,
        slot: slotHits,
        slotTries,
        liveRefused,
        wrongChatRefused,
        noChatRefused,
        directionRefused,
        unmatched,
        outgoingFiltered,
        moderationSkipped,
        substitutionFailures,
        detachedRows,
        repairs,
        pendingHints: sequence.pending(),
        noToken,
        noHint,
        noCache,
        mediaCaptured,
        mediaGaveUp,
        mediaPending: pendingMedia.size,
        noticeShape: lastNoticeShape,
        noticeShapes: Array.from(noticeShapes).join(","),
        noticeTokens: noticeTokens.size,
        sharedNoticeIds,
        directionKnown: Array.from(cache.values()).filter((e) => e.direction !== "unknown")
          .length,
        chatKnown: Array.from(cache.values()).filter((e) => e.chatKey).length,
      };
    },

    asText() {
      const rows = this.list();
      if (!rows.length) return "";
      return rows
        .map((r) => {
          const d = new Date(r.at);
          const when = Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
          const who =
            r.direction === "outgoing"
              ? tr("content_export_me", "Me")
              : r.chat || tr("content_export_chat", "Chat");
          return `[${when}] ${who}: ${r.text}`;
        })
        .join("\n");
    },
  };

})(window.WAT);
