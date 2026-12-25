/**
 * The tiny "recovery is active / N recovered" indicator in the chat header.
 *
 * Extracted from the recovery feature because it is pure presentation: it only
 * reads the DOM count of recovered blocks and re-inserts itself when React
 * rebuilds the header.
 */
(function (NS) {
  "use strict";

  const tr = (key, fallback, substitutions) => NS.i18n.t(key, fallback, substitutions);

  /* ---- indicator -----------------------------------------------------------
     An earlier version injected a full "recovery on / No deleted messages in this
     chat" block into the message log. WhatsApp lays that log out with
     `flex-direction: column-reverse`, so an appended child renders at the visual
     *top* of the scroll area, directly under the contact name — it read as an
     intrusive banner sitting on top of the header. The next version floated it in
     the bottom-right corner, clear of everything but also clear of the controls:
     the one thing you want visible about a background feature is whether it is
     doing anything, and that is a question the header answers.

     So it lives in the conversation header now, as the leftmost of the buttons
     WhatsApp already keeps there — beside the search field and the menu, where a
     status indicator belongs and where nothing has to be read twice. */

  const INDICATOR_ICON =
    '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 5V2L7.5 6.5 12 11V7.5a4.5 4.5 0 1 1-4.5 4.5H5A7 7 0 1 0 12 5z"/>' +
    "</svg>";

  /** Deepest element containing both nodes, or null. */
  function commonAncestor(a, b) {
    let node = a;
    while (node && !node.contains(b)) node = node.parentElement;
    return node;
  }

  /**
   * The header's button group, and the node ours goes before.
   *
   * Resolved rather than assumed. WhatsApp splits the header into a left group
   * (avatar, name) and a right group (search, menu, calls), and the split has
   * moved between builds — so the group is found as the nearest common ancestor of
   * the two right-most buttons rather than by index or class name. Index and class
   * name are how the button ends up on top of the contact name, which is where it
   * was before.
   *
   * @returns {{host: Element, before: Element|null}|null}
   */
  function indicatorSlot() {
    const header = NS.S.pick(NS.S.conversationHeader);
    if (!header) return null;

    /* WhatsApp marks its own header controls as button or role=button; ours is
       excluded so it can never be used as its own reference point. */
    const buttons = Array.from(
      header.querySelectorAll('button, [role="button"]')
    ).filter((b) => !b.closest("[data-wat-indicator]"));

    if (!buttons.length) return { host: header, before: null };

    /* Two or more controls: the group is what the last two have in common. Taking
       the *last* ones matters because the avatar is a role=button too, so the
       first match is not the start of the right-hand group. */
    if (buttons.length >= 2) {
      const host = commonAncestor(buttons[buttons.length - 2], buttons[buttons.length - 1]);
      if (host && host !== header) {
        /* "Leftmost" means before the left-most button of the group, not before
           the group's first child: WhatsApp wraps those controls in decorative
           elements and inserting ahead of those would sit outside the buttons
           without looking like one. */
        const before = buttons[buttons.length - 2];
        return { host, before: host.contains(before) ? before : null };
      }
    }

    /* A single control, or a group we could not isolate: sit right before the last
       one rather than guessing a container. */
    const before = buttons[buttons.length - 1];
    return { host: before.parentElement || header, before };
  }

  /**
   * Copy WhatsApp's own classes onto the indicator.
   *
   * The alternative is restating its button metrics in our stylesheet, which then
   * has to be re-tuned for every build that changes a padding. Adopting the class
   * of the control next door makes the indicator inherit whatever that build calls
   * "a header icon button", hover included.
   */
  function adoptHeaderLook(node, reference) {
    if (!reference || !reference.className) return;
    const ours = Array.from(node.classList);
    const theirs = Array.from(reference.classList);
    if (theirs.length && String(node.dataset.watLook) !== theirs.join(" ")) {
      node.dataset.watLook = theirs.join(" ");
      node.classList.remove(...ours.filter((c) => !c.startsWith("wat-")));
      node.classList.add(...theirs);
    }
  }

  function renderIndicator(settings) {
    const existing = document.querySelector("[data-wat-indicator]");

    if (!settings.deleted.enabled || !NS.chat.hasOpenConversation()) {
      if (existing) existing.remove();
      return;
    }

    const slot = indicatorSlot();
    if (!slot) {
      if (existing) existing.remove();
      return;
    }

    const count = document.querySelectorAll("[data-wat-recovered]").length;

    let node = existing;
    if (!node) {
      node = document.createElement("button");
      node.setAttribute("type", "button");
      node.setAttribute("data-wat-indicator", "1");
      const activeLabel = tr("content_indicator_active", "Deleted-message recovery is active");
      node.setAttribute("aria-label", activeLabel);
      node.title = activeLabel;
      // Static markup only, no recovered text involved.
      node.innerHTML = INDICATOR_ICON;
    }
    /* Ours last, so it wins over any adopted class that sets a colour. */
    node.className = "wat-indicator";
    adoptHeaderLook(node, slot.before);

    /* Re-inserted whenever it is not exactly where it belongs: React re-renders
       the header on every chat switch and drops anything it did not create, so
       holding a reference is not enough — the position has to be re-asserted. */
    if (node.parentNode !== slot.host || node.nextSibling !== slot.before) {
      /* The reference button is re-resolved each pass, but React can still swap
         it out between the resolution and the insert — a stale insert target is
         the classic NotFoundError here. Falling back to append still lands the
         indicator inside the header, just not at the exact spot. */
      try {
        slot.host.insertBefore(node, slot.before);
      } catch (_) {
        slot.host.appendChild(node);
      }
    }

    node.classList.toggle("wat-indicator--active", count > 0);

    let badge = node.querySelector(".wat-indicator__badge");
    if (count > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "wat-indicator__badge";
        node.appendChild(badge);
      }
      badge.textContent = count > 99 ? "99+" : String(count);
    } else if (badge) {
      badge.remove();
    }
  }

  function removeIndicator() {
    for (const node of Array.from(document.querySelectorAll("[data-wat-indicator]"))) {
      node.remove();
    }
  }

  NS.deletedIndicator = {
    render: renderIndicator,
    remove: removeIndicator,
  };
})(window.WAT);
