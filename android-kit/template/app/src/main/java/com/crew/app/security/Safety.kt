// SECURITY FILE. Do not edit. One rule: never an Allow for text the person cannot see completely.
package com.crew.app.security

object Safety {
    /** No characters that hide or reorder what is read. */
    fun plain(text: String): Boolean = text.all { c ->
        c == '\n' || c == '\t' || (!Character.isISOControl(c) && Character.getType(c) != Character.FORMAT.toInt())
    }

    /**
     * `seenAll`: the UI showed the whole text, no line limit, and if it scrolls the end was on screen.
     * `live`: the computer answered just now, this is not saved or old data.
     */
    fun mayAllow(detail: String, truncated: Boolean, hasQuestions: Boolean, seenAll: Boolean, live: Boolean): Boolean =
        live && seenAll && !truncated && !hasQuestions && detail.isNotBlank() && plain(detail)
}
