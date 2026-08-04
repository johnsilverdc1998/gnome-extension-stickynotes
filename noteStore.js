// SPDX-License-Identifier: MIT

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    hasNoteContent,
    limitNoteText,
} from './textUtils.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(
    Gio.File.prototype,
    'replace_contents_bytes_async',
    'replace_contents_finish'
);

const DATA_VERSION = 1;
const DATA_FILENAME = 'notes.json';

function nowIso() {
    return new Date().toISOString();
}

function newDocument() {
    return {
        version: DATA_VERSION,
        active: [],
        archive: [],
    };
}

function normalizeText(value) {
    return typeof value === 'string' ? value : '';
}

function normalizeActiveNote(value) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string')
        return null;

    const createdAt = typeof value.createdAt === 'string'
        ? value.createdAt
        : nowIso();
    const updatedAt = typeof value.updatedAt === 'string'
        ? value.updatedAt
        : createdAt;

    return {
        id: value.id,
        text: normalizeText(value.text),
        createdAt,
        updatedAt,
    };
}

function normalizeArchivedNote(value) {
    const note = normalizeActiveNote(value);
    if (!note)
        return null;

    return {
        ...note,
        archivedAt: typeof value.archivedAt === 'string'
            ? value.archivedAt
            : note.updatedAt,
        archiveReason: value.archiveReason === 'startup' ? 'startup' : 'user',
    };
}

function normalizeDocument(value) {
    if (!value || typeof value !== 'object')
        throw new Error('The notes data is not a JSON object');

    if (value.version !== DATA_VERSION)
        throw new Error(`Unsupported notes data version: ${value.version}`);

    const active = Array.isArray(value.active)
        ? value.active.map(normalizeActiveNote).filter(Boolean)
        : [];
    const archive = Array.isArray(value.archive)
        ? value.archive.map(normalizeArchivedNote).filter(Boolean)
        : [];

    return {
        version: DATA_VERSION,
        active,
        archive,
    };
}

/**
 * A small versioned JSON repository for user content.
 *
 * Writes are serialized and use Gio.File.replace_contents_bytes_async(), so a
 * complete old or new document remains on disk if GNOME Shell is interrupted.
 */
export class NoteStore {
    constructor(params = {}) {
        this._dataDir = params.dataDir ??
            GLib.build_filenamev([
                GLib.get_user_data_dir(),
                'stickynotes@johnsilver.local',
            ]);
        this._now = params.now ?? nowIso;
        this._newId = params.newId ?? (() => GLib.uuid_string_random());
        this._file = Gio.File.new_for_path(
            GLib.build_filenamev([this._dataDir, DATA_FILENAME])
        );
        this._document = newDocument();
        this._loaded = false;
        this._writeQueue = Promise.resolve();
    }

    get dataPath() {
        return this._file.get_path();
    }

    get notes() {
        return this._document.active.map(note => ({...note}));
    }

    get archivedCount() {
        return this._document.archive.length;
    }

    async load() {
        try {
            const [contents] = await this._file.load_contents_async(null);
            const json = new TextDecoder('utf-8').decode(contents);
            this._document = normalizeDocument(JSON.parse(json));
        } catch (error) {
            if (!error.matches?.(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND))
                throw error;

            this._document = newDocument();
        }

        this._loaded = true;
        return this.snapshot();
    }

    /**
     * Loads the repository and moves every active note to the local archive.
     * Calling this once from Extension.enable() implements startup archiving.
     */
    async loadAndArchiveOnStartup() {
        await this.load();

        const archivedAt = this._now();
        const count = this._document.active.length;
        const archived = this._document.active.map(note => ({
            ...note,
            archivedAt,
            archiveReason: 'startup',
        }));

        this._document.archive.push(...archived);
        this._document.active = [];
        await this.save();

        return count;
    }

    createNote() {
        this._assertLoaded();

        const timestamp = this._now();
        const note = {
            id: this._newId(),
            text: '',
            createdAt: timestamp,
            updatedAt: timestamp,
        };

        this._document.active.push(note);
        return {...note};
    }

    updateNote(id, text) {
        this._assertLoaded();

        const note = this._document.active.find(candidate => candidate.id === id);
        if (!note)
            return false;

        const normalized = limitNoteText(text);
        if (note.text === normalized)
            return false;

        note.text = normalized;
        note.updatedAt = this._now();
        return true;
    }

    discardEmptyNote(id) {
        this._assertLoaded();

        const index = this._document.active.findIndex(note => note.id === id);
        if (index === -1 || hasNoteContent(this._document.active[index].text))
            return false;

        this._document.active.splice(index, 1);
        return true;
    }

    archiveNote(id) {
        this._assertLoaded();

        const index = this._document.active.findIndex(note => note.id === id);
        if (index === -1)
            return false;

        const [note] = this._document.active.splice(index, 1);
        this._document.archive.push({
            ...note,
            archivedAt: this._now(),
            archiveReason: 'user',
        });
        return true;
    }

    snapshot() {
        return JSON.parse(JSON.stringify(this._document));
    }

    save(params = {}) {
        this._assertLoaded();

        // Empty notes loaded from older releases are valid user content. Only
        // empty notes explicitly identified by the UI as new drafts are left
        // out of a write.
        const draftNoteIds = new Set(params.draftNoteIds ?? []);
        const persistedDocument = {
            ...this._document,
            active: this._document.active.filter(note =>
                hasNoteContent(note.text) || !draftNoteIds.has(note.id)),
        };
        const contents = `${JSON.stringify(persistedDocument, null, 2)}\n`;
        const write = this._writeQueue
            .catch(() => {
                // A later edit should still get a chance to persist.
            })
            .then(() => this._write(contents));

        this._writeQueue = write;
        return write;
    }

    flush() {
        return this._writeQueue;
    }

    _assertLoaded() {
        if (!this._loaded)
            throw new Error('NoteStore must be loaded before use');
    }

    async _write(contents) {
        if (GLib.mkdir_with_parents(this._dataDir, 0o700) !== 0)
            throw new Error(`Unable to create data directory: ${this._dataDir}`);

        const bytes = new GLib.Bytes(new TextEncoder().encode(contents));
        await this._file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.PRIVATE |
                Gio.FileCreateFlags.REPLACE_DESTINATION,
            null
        );
    }
}
