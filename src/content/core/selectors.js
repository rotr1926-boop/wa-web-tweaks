/**
 * Single source of truth for every DOM selector the extension relies on.
 *
 * DESIGN RULE — read before adding a selector:
 *
 * WhatsApp Web ships generated CSS class names (`._3q2s`, `._19e3`, `._1l12d`, ...)
 * which are re-generated on every release. A selector that uses them breaks when
 * WhatsApp deploys, with no warning. NEVER add a class that starts with `_`.
 *
 * Allowed: `data-*`, `aria-*`, `role`, `id`, tag names, and structural selectors.
 *
 * Every entry can have multiple candidate selectors: we try them in order and use
 * the first that matches. WhatsApp changes its markup across variants (web,
 * desktop app, A/B tests, light/dark), so a fallback chain is the difference
 * between "works" and "broken for 30% of users".
 */
(function (NS) {
  "use strict";

  NS.S = {
    /** Root of the whole React app. Used as the single MutationObserver target. */
    appRoot: ["#app", "body > div:first-child"],

    /** The dark-mode class WhatsApp toggles on <html>. */
    darkRoot: [".dark", "html.dark"],

    /** Left sidebar: the chat list pane (2026 builds id it `pane-side`). */
    side: ["#pane-side", "#side", '[aria-label="Chat list"]', '[data-tab="10"]'],

    /** Right pane: the open conversation. */
    main: ["#main", '[aria-label="Chat"]', "main"],

    /** A single row in the chat list (virtualized FlatList rows or legacy rows). */
    chatRow: [
      '#pane-side [data-testid^="list-item-"]',
      "#pane-side [role='row']",
      "#pane-side [role='listitem']",
      "#side [role='listitem']",
      "#side [role='list'] > div",
      '#side [data-list-item="true"]',
      "#side li",
    ],

    /**
     * Individual message rows inside the open conversation.
     * WhatsApp puts the message id in `data-id` on these; that attribute is also
     * our stable key for the deleted-message recovery feature.
     */
    messageRow: [
      "#main [data-id]",
      '#main [role="listitem"][data-id]',
      "#main div[data-id]",
    ],

    /** Incoming vs outgoing bubbles, used to tell them apart. */
    incomingBubble: ["#main .message-in", '#main [data-id] .message-in'],
    outgoingBubble: ["#main .message-out", '#main [data-id] .message-out'],

    /** The element holding the actual text of a message. */
    messageText: [
      "#main .message-in .text",
      "#main .message-out .text",
      "#main span.copyable-text",
      "#main [dir]",
    ],

    /** Timestamp / metadata row at the bottom of a bubble. */
    messageMeta: [
      "#main .message-in .date",
      "#main .message-out .date",
      "#main [data-icon='clock']",
    ],

    /** The header of the conversation pane (contact name + avatar). */
    conversationHeader: [
      "#main header",
      '[data-testid="conversation-header"]',
      '#main [aria-label="Chat header"]',
      "#main [role='banner']",
    ],

    /** Element carrying the contact display name in the conversation header.
        Headings FIRST: WhatsApp also paints static UI labels ("Profile details",
        "Back", ...) into `span[title]` elements that sort before the real name in
        DOM order. A title-bearing span used to win over the actual contact name,
        keying everything to one shared label. The name usually sits in the h1/h2. */
    contactName: [
      '[data-testid="conversation-info-header-chat-title"]',
      "#main header h1",
      "#main header h2",
      "#main header span[title]",
      "#main header [title]",
    ],

    /**
     * The element the custom chat background is painted on.
     *
     * In current WhatsApp Web `#main` is the conversation panel wrapper
     * (`data-testid="conversation-panel-wrapper"`) and is the real wallpaper
     * container: WhatsApp sets its background colour for solid wallpapers and
     * stacks stock-wallpaper layers and the doodle overlay INSIDE it. The
     * `[data-testid^="conversation-background"]` element is only the doodle
     * overlay (a masked, low-opacity texture), so painting an image there
     * leaves it masked into doodle shapes and practically invisible — that was
     * the "wallpaper does not apply" bug.
     *
     * Older builds painted the wallpaper on `data-asset-chat-background-*`
     * elements; those stay as fallbacks after `#main`.
     */
    chatBackground: [
      '[data-testid="conversation-panel-wrapper"]',
      "#main",
      "[data-asset-chat-background-light]",
      "[data-asset-chat-background-dark]",
      "[data-asset-chat-background-beige]",
      "[data-asset-chat-background]",
      '[data-testid^="conversation-background"]',
    ],

    /** WhatsApp's own wallpaper layers inside the pane, to suppress on a custom background. */
    chatWallpaper: [
      '[data-testid^="conversation-background"]',
      '[data-testid^="stock-wallpaper"]',
      "[data-asset-wallpaper]",
      "[data-asset-chat-background-light]",
      "[data-asset-chat-background-dark]",
      "[data-asset-chat-background-beige]",
      "[data-asset-chat-background]",
    ],

    /** Scrollable message container. */
    messageScroll: [
      "#main [role='log']",
      "#main div[tabindex]",
      "#main section",
    ],

    /** The QR-code login screen, so we can skip work while logged out. */
    loginScreen: ["#initial_startup", "#app [class*='landing']"],
  };

  /**
   * Runs a candidate list through querySelector and returns the first hit.
   * @param {string[]} candidates
   * @param {ParentNode} [root]
   * @returns {Element|null}
   */
  NS.S.pick = function (candidates, root) {
    const scope = root || document;
    for (const sel of candidates) {
      try {
        const found = scope.querySelector(sel);
        if (found) return found;
      } catch (_) {
        /* invalid selector for this DOM state; try the next candidate */
      }
    }
    return null;
  };

  /**
   * Which candidate in a chain produced the element pick() returned.
   *
   * When a feature "does not work", the actionable question is usually not "did it
   * find something" but "which fallback did it land on, and is that still the right
   * one". Falling back to `#main`, for instance, means the real target was missed.
   *
   * @param {string[]} candidates
   * @param {Element} el the element pick() returned
   * @returns {string|null} the matching selector, or null if el is not a match
   */
  NS.S.whichSelector = function (candidates, el) {
    if (!el) return null;
    for (const sel of candidates) {
      try {
        if (el.matches(sel)) return sel;
      } catch (_) {
        /* invalid selector for this DOM state; try the next candidate */
      }
    }
    return null;
  };

  /** Like pick() but returns every match across all candidates, de-duplicated. */
  NS.S.pickAll = function (candidates, root) {
    const scope = root || document;
    const out = new Set();
    for (const sel of candidates) {
      let found;
      try {
        found = scope.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of found) out.add(el);
      if (out.size) break; // first candidate that matches anything wins
    }
    return Array.from(out);
  };

  /**
   * Message rows, with nested matches dropped.
   *
   * `#main [data-id]` also matches elements *inside* a message row when
   * WhatsApp puts `data-id` on both the row and a child. Those twins share the
   * same message id, sit at a different offsetTop, and have different siblings —
   * so using them as "rows" corrupts both position and neighbour matching.
   * querySelectorAll returns document order (outer before inner), so keeping
   * only elements not contained by an already-kept one yields one row per
   * message.
   */
  NS.S.messageRows = function (root) {
    const all = NS.S.pickAll(NS.S.messageRow, root);
    const out = [];
    for (const el of all) {
      let nested = false;
      for (const kept of out) {
        if (kept.contains(el)) {
          nested = true;
          break;
        }
      }
      if (!nested) out.push(el);
    }
    return out;
  };
})(window.WAT);