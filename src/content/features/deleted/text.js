/**
 * Deleted-notice wording and classification.
 *
 * Kept separate from the feature so the multilingual phrase lists and the
 * text-cleaning rules can be read and maintained without scrolling past the
 * recovery state machine.
 */
(function (NS) {
  "use strict";

  /* -------------------------------------------------------------------------
     Localised "deleted" notices.

     The entries below are NOT user-facing text, so they intentionally stay in
     their own language: WhatsApp renders the notice in the user's display
     language, and these strings exist only to be matched against the DOM.
     Translating them into English would break detection for those users. This
     is the only non-English content in the project.

     WhatsApp renders the notice in the user's display language, so detection has
     to be multilingual. If a language is missing, the popup accepts a custom
     regex (advanced settings) rather than leaving the feature silently dead.
     ---------------------------------------------------------------------- */

  const INCOMING_DELETED = [
    // en
    "this message was deleted",
    "this message was removed",
    // it
    "questo messaggio è stato eliminato",
    "questo messaggio è stato rimosso",
    // es
    "este mensaje se eliminó",
    "este mensaje ha sido eliminado",
    // fr
    "ce message a été supprimé",
    "ce message a été révoqué",
    // de
    "diese nachricht wurde gelöscht",
    // pt
    "esta mensagem foi apagada",
    "esta mensagem foi eliminada",
    // nl
    "dit bericht is verwijderd",
    // ru
    "сообщение удалено",
    // pl
    "ta wiadomość została usunięta",
    // tr
    "bu mesaj silindi",
    // id / ms
    "pesan ini telah dihapus",
    "mesej ini telah dipadam",
    // th
    "ข้อความนี้ถูกลบ",
    // vi
    "tin nhắn này đã bị xóa",
    // ja
    "このメッセージは削除されました",
    // ko
    "이 메시지가 삭제되었습니다",
    // zh
    "此消息已删除",
    "此訊息已被刪除",
    // ar
    "تم حذف هذه الرسالة",
    // he
    "הודעה זו נמחקה",
    // el
    "αυτό το μήνυμα διαγράφηκε",
    // ro
    "acest mesaj a fost șters",
    // cs
    "tato zpráva byla smazána",
    // hu
    "ez az üzenet törölve lett",
    // sv / da / nb / fi
    "det här meddelandet har tagits bort",
    "denne besked er blevet slettet",
    "denne meldingen ble slettet",
    "tämä viesti on poistettu",
    // bg
    "това съобщение е изтрито",
    // hi
    "यह संदेश हटा दिया गया",
    // uk
    "повідомлення видалено",
    // sk / sl / hr
    "táto správa bola odstránená",
    "to sporočilo je bilo izbrisano",
    "ova poruka je izbrisana",
  ];

  const OUTGOING_DELETED = [
    "you deleted this message",
    "hai eliminato questo messaggio",
    "has eliminado este mensaje",
    "eliminaste este mensaje",
    "vous avez supprimé ce message",
    "du hast diese nachricht gelöscht",
    "você apagou esta mensagem",
    "you removed this message",
    "je hebt dit bericht verwijderd",
    "вы удалили это сообщение",
    "usunąłeś tę wiadomość",
    "bu mesajı sildiniz",
    "anda menghapus pesan ini",
    "you have deleted this message",
    "你删除了此消息",
    "你刪除了此訊息",
  ];

  /**
   * Meta's own takedown. The content never reached this client, so it is not
   * recoverable and showing a recovered placeholder would be a lie.
   */
  const MODERATION = [
    "reported",
    "señalado",
    "segnalato",
    "signalée",
    "gemeldet",
    "denunciada",
    "complaint",
  ];

  /* A moderation word alone is not a notice: "I reported the bug" is an ordinary
     message. Meta's takedown always also says the content was deleted/removed/
     unavailable, so require that wording too before dropping the row. */
  const DELETION_WORDING =
    /(deleted|removed|unavailable|eliminat|rimoss|supprim|révoqu|revoqu|gelöscht|geloescht|apagad|eliminad|verwijderd|удал|usuni|silin|dihapus|dipadam|ลบ|xóa|削除|삭제|删除|刪除|حذف|נמחק|διαγράφ|șters|sters|smazán|töröl|borttag|slettet|poistettu|изтрито|हटा|видалено|odstránen|izbrisan)/i;

  function looksLikeModeration(t) {
    return matchesAny(t, MODERATION) && DELETION_WORDING.test(t);
  }

  let customRe = null;
  let lastPattern = "";

  function buildCustom(pattern) {
    customRe = null;
    lastPattern = pattern || "";
    const p = (pattern || "").trim();
    if (!p) return;
    try {
      customRe = new RegExp(p, "i");
    } catch (err) {
      NS.warn("invalid custom regex for deleted messages", err);
    }
  }

  function normalise(str) {
    return String(str || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function matchesAny(haystack, list) {
    for (const phrase of list) {
      if (haystack.includes(phrase)) return true;
    }
    return false;
  }

  /**
   * @returns {'incoming'|'outgoing'|'moderation'|null}
   */
  function classify(rowText) {
    const t = normalise(rowText);
    if (!t) return null;

    if (looksLikeModeration(t)) return "moderation";
    if (matchesAny(t, OUTGOING_DELETED)) return "outgoing";
    if (matchesAny(t, INCOMING_DELETED)) return "incoming";

    if (customRe && customRe.test(rowText)) return "incoming";
    return null;
  }

  /** Strip the trailing timestamp and any "Delivered/Read" words from innerText. */
  function cleanText(raw) {
    let t = String(raw || "");
    t = t.replace(/\u00a0/g, " ");
    /* The full-row fallback can append the timestamp and, for outgoing
       messages, a receipt word. Strip them only as a pair: a message that
       genuinely ends in "sent" (and has no timestamp after it) is kept. */
    t = t.replace(
      /\d{1,2}:\d{2}\s?(?:AM|PM)?\s*(?:\b(?:delivered|read|sent|inviat[oa]|entregue|zugestellt)\b\s*)?$/i,
      ""
    );
    t = t.replace(/\s+/g, " ").trim();
    return t;
  }

  NS.deletedText = {
    classify,
    cleanText,
    buildCustom,
    lastPattern: () => lastPattern,
    normalise,
    matchesAny,
    looksLikeModeration,
  };
})(window.WAT);
