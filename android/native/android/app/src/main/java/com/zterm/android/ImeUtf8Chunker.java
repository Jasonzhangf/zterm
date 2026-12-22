package com.zterm.android;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Pure UTF-8 chunking operator for IME committed-text emission. This is a
 * boundary-safe encoding primitive (not a policy decision); callers choose
 * whether to emit through their policy table.
 */
final class ImeUtf8Chunker {
    private ImeUtf8Chunker() {}

    static List<String> split(String text, int maxBytes) {
        if (maxBytes < 4) {
            throw new IllegalArgumentException("terminal input chunk size must be at least 4 UTF-8 bytes");
        }
        if (text.isEmpty()) {
            return Collections.emptyList();
        }
        List<String> chunks = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        int currentBytes = 0;
        for (int index = 0; index < text.length();) {
            int codePoint = text.codePointAt(index);
            String codePointText = new String(Character.toChars(codePoint));
            int codePointBytes = codePointText.getBytes(StandardCharsets.UTF_8).length;
            if (currentBytes > 0 && currentBytes + codePointBytes > maxBytes) {
                chunks.add(current.toString());
                current.setLength(0);
                currentBytes = 0;
            }
            current.append(codePointText);
            currentBytes += codePointBytes;
            index += Character.charCount(codePoint);
        }
        if (current.length() > 0) {
            chunks.add(current.toString());
        }
        return chunks;
    }
}
