// SPDX-License-Identifier: MIT

export const MAX_NOTE_CHARACTERS = 1000;

// The entry is 24em wide. This conservative visual-width budget fits roughly
// 44 Latin characters or 22 full-width CJK characters in the Shell font.
const DEFAULT_LINE_CAPACITY = 44;
const OMISSION = '...';

export function limitNoteText(value) {
    const text = typeof value === 'string' ? value : '';
    return Array.from(text).slice(0, MAX_NOTE_CHARACTERS).join('');
}

export function hasNoteContent(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function characterWidth(character) {
    if (character === '\t')
        return 4;

    if (/\p{Mark}/u.test(character))
        return 0;

    const codePoint = character.codePointAt(0);
    const isWide =
        codePoint >= 0x1100 && (
            codePoint <= 0x115f ||
            codePoint === 0x2329 ||
            codePoint === 0x232a ||
            (codePoint >= 0x2e80 && codePoint <= 0xa4cf &&
                codePoint !== 0x303f) ||
            (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
            (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
            (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
            (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
            (codePoint >= 0xff00 && codePoint <= 0xff60) ||
            (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
            (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
            (codePoint >= 0x20000 && codePoint <= 0x3fffd)
        );

    return isWide ? 2 : 1;
}

function wrapVisualLines(text, lineCapacity) {
    const lines = [];
    let line = '';
    let width = 0;

    for (const character of text) {
        if (character === '\r')
            continue;

        if (character === '\n') {
            lines.push(line);
            line = '';
            width = 0;
            continue;
        }

        const nextWidth = characterWidth(character);
        if (line && width + nextWidth > lineCapacity) {
            lines.push(line);
            line = '';
            width = 0;
        }

        line += character;
        width += nextWidth;
    }

    lines.push(line);
    return lines;
}

function takeStart(text, widthLimit) {
    let result = '';
    let width = 0;

    for (const character of text) {
        const nextWidth = characterWidth(character);
        if (width + nextWidth > widthLimit)
            break;

        result += character;
        width += nextWidth;
    }

    return result;
}

function takeEnd(text, widthLimit) {
    const characters = Array.from(text);
    let result = '';
    let width = 0;

    for (let index = characters.length - 1; index >= 0; index--) {
        const character = characters[index];
        const nextWidth = characterWidth(character);
        if (width + nextWidth > widthLimit)
            break;

        result = character + result;
        width += nextWidth;
    }

    return result;
}

/**
 * Returns at most two display lines without changing the underlying note.
 *
 * Notes that already fit are returned verbatim. Longer notes show the first
 * and last visual lines, with three literal dots at the hidden boundaries.
 */
export function compactNoteText(
    value,
    lineCapacity = DEFAULT_LINE_CAPACITY
) {
    const text = typeof value === 'string' ? value : '';
    const lines = wrapVisualLines(text, lineCapacity);
    if (lines.length <= 2)
        return text;

    const contentWidth = Math.max(0, lineCapacity - OMISSION.length);
    const first = takeStart(lines[0], contentWidth);
    const last = takeEnd(lines.at(-1), contentWidth);
    return `${first}${OMISSION}\n${OMISSION}${last}`;
}
