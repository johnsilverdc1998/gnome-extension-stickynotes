// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {NoteStore} from '../noteStore.js';
import {
    compactNoteText,
    hasNoteContent,
    limitNoteText,
    MAX_NOTE_CHARACTERS,
} from '../textUtils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const dataDir = GLib.dir_make_tmp('sticky-notes-test-XXXXXX');
let timestampIndex = 0;
let idIndex = 0;
const options = {
    dataDir,
    now: () => new Date(Date.UTC(
        2026, 0, 1, 0, 0, timestampIndex++
    )).toISOString(),
    newId: () => `note-${++idIndex}`,
};

try {
    assert(Array.from(limitNoteText('😀'.repeat(1001))).length ===
        MAX_NOTE_CHARACTERS,
    'the character limit should count Unicode code points');
    assert(limitNoteText(`${'a'.repeat(MAX_NOTE_CHARACTERS)}tail`) ===
        'a'.repeat(MAX_NOTE_CHARACTERS),
    'an oversized paste should retain its first 1,000 characters');
    assert(!hasNoteContent(' \n\t') && hasNoteContent('记一件事'),
        'only non-whitespace text should count as note content');
    assert(compactNoteText('first\nsecond') === 'first\nsecond',
        'content that fits in two lines should remain unchanged');
    assert(compactNoteText('first\nmiddle\nlast') ===
        'first...\n...last',
    'overflow should retain the first and last lines');
    const compactLongLine = compactNoteText('a'.repeat(100));
    assert(compactLongLine.split('\n').length === 2 &&
        compactLongLine.split('\n')[0].endsWith('...') &&
        compactLongLine.split('\n')[1].startsWith('...'),
    'a wrapped long line should use boundary omissions');

    const first = new NoteStore(options);
    assert(await first.loadAndArchiveOnStartup() === 0,
        'a new store should archive nothing');
    const emptyDraft = first.createNote();
    assert(first.updateNote(emptyDraft.id, ' \n\t'),
        'a whitespace-only draft should still update in memory');
    await first.save();

    const emptyReload = new NoteStore(options);
    const emptyDocument = await emptyReload.load();
    assert(emptyDocument.active.length === 1,
        'an existing empty note should remain available for editing');
    assert(emptyReload.updateNote(emptyDraft.id, 'filled later'),
        'an existing empty note should be editable after loading');

    await first.save({draftNoteIds: [emptyDraft.id]});
    const draftReload = new NoteStore(options);
    const draftDocument = await draftReload.load();
    assert(draftDocument.active.length === 0,
        'an empty note identified as a new draft should not persist');
    assert(first.discardEmptyNote(emptyDraft.id),
        'an empty draft should be discarded without archiving');
    assert(first.archivedCount === 0,
        'discarding an empty draft should not add an archive record');

    const note = first.createNote();
    assert(first.updateNote(note.id, 'remember this'),
        'an existing note should update');
    assert(!first.discardEmptyNote(note.id),
        'a note with content must not be discarded as an empty draft');
    await first.save();

    const second = new NoteStore(options);
    assert(await second.loadAndArchiveOnStartup() === 1,
        'startup should archive every active note');
    assert(second.notes.length === 0,
        'startup should leave no active notes');
    assert(second.archivedCount === 1,
        'the startup archive should remain local');

    const next = second.createNote();
    second.updateNote(next.id, 'archive with delete');
    assert(second.archiveNote(next.id),
        'delete should move an active note to the archive');
    await second.save();

    const third = new NoteStore(options);
    const document = await third.load();
    assert(document.active.length === 0,
        'a user-archived note must not remain active');
    assert(document.archive.length === 2,
        'both startup and user archives must persist');
    assert(document.archive[0].archiveReason === 'startup',
        'startup archives should record their reason');
    assert(document.archive[1].archiveReason === 'user',
        'delete archives should record their reason');

    const queued = third.createNote();
    third.updateNote(queued.id, 'x'.repeat(MAX_NOTE_CHARACTERS + 1));
    assert(Array.from(third.notes[0].text).length === MAX_NOTE_CHARACTERS,
        'the store should reject text beyond the character limit');
    third.updateNote(queued.id, 'first queued value');
    const firstWrite = third.save();
    third.updateNote(queued.id, 'latest queued value');
    const secondWrite = third.save();
    await Promise.all([firstWrite, secondWrite]);

    const fourth = new NoteStore(options);
    const queuedDocument = await fourth.load();
    assert(queuedDocument.active[0].text === 'latest queued value',
        'serialized writes should preserve the newest edit');

    const info = Gio.File.new_for_path(fourth.dataPath).query_info(
        'unix::mode',
        Gio.FileQueryInfoFlags.NONE,
        null
    );
    assert((info.get_attribute_uint32('unix::mode') & 0o777) === 0o600,
        'the local data file should be private');

    print('store.test.js: all assertions passed');
} finally {
    const file = Gio.File.new_for_path(
        GLib.build_filenamev([dataDir, 'notes.json'])
    );
    if (file.query_exists(null))
        file.delete(null);

    Gio.File.new_for_path(dataDir).delete(null);
}
